//! 只遍历用户启用的日志目录。文件清单和尾行状态共同决定上一份结果能否复用。
use super::*;
pub(in crate::usage) fn folders(client: &str, root: &Path) -> Vec<PathBuf> {
    match client {
        "codex" => vec![root.join("sessions"), root.join("archived_sessions")],
        "claude" | "workbuddy" => vec![root.join("projects")],
        "gemini" => vec![root.join("tmp")],
        "antigravity" => [
            "antigravity",
            "antigravity-ide",
            "antigravity-insiders",
            "antigravity-cli",
            "antigravity-acp",
        ]
        .map(|name| root.join(name).join("conversations"))
        .to_vec(),
        "opencode" => vec![root.to_owned(), root.join("storage/message")],
        "zcode" => {
            let db = root.join("cli/db");
            vec![
                if db.join("db.sqlite").is_file() {
                    db
                } else {
                    root.join("db")
                },
                root.join("projects"),
            ]
        }
        "dsh" => vec![root.join("sessions")],
        _ => vec![],
    }
}

pub(super) fn inventory(
    client: &str,
    dirs: &[PathBuf],
) -> Result<BTreeMap<PathBuf, (u64, SystemTime)>> {
    let mut files = BTreeMap::new();
    let mut logs = Vec::new();
    for (index, dir) in dirs.iter().enumerate() {
        if !dir.exists() {
            continue;
        }
        if sqlite_snapshot::database_dir(client, index) {
            sqlite_snapshot::inventory(client, dir, &mut files)?;
            continue;
        }
        for item in WalkDir::new(dir).follow_root_links(false) {
            let item = item.map_err(|_| "日志目录不可读")?;
            if !item.file_type().is_file() {
                continue;
            }
            let path = item.path();
            let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
            if client == "workbuddy" && ext != "jsonl" {
                continue;
            }
            if !matches!(ext, "jsonl" | "zst" | "zstd" | "json" | "db" | "db-wal") {
                continue;
            }
            if ext == "jsonl" {
                logs.push(item.into_path());
                continue;
            }
            let meta = item.metadata().map_err(|_| "日志文件不可读")?;
            files.insert(
                path.to_owned(),
                (meta.len(), meta.modified().map_err(|_| "文件时间不可读")?),
            );
        }
    }
    let stamps = jsonl_stamps(&logs)?;
    files.extend(logs.into_iter().zip(stamps));
    Ok(files)
}

fn jsonl_stamp(path: &Path) -> Result<(u64, SystemTime)> {
    // 长度和修改时间相同也可能是未写完的替换文件。用同一只读句柄确认长度和末尾换行。
    let (mut file, meta) = open_log(path)?;
    if meta.len() > 0 {
        let mut last = [0u8; 1];
        file.seek(SeekFrom::Start(meta.len() - 1))
            .and_then(|_| file.read_exact(&mut last))
            .map_err(|_| "尾行不可读")?;
        if last[0] != b'\n' {
            return Err("日志尾行尚未写完");
        }
    }
    Ok((meta.len(), meta.modified().map_err(|_| "文件时间不可读")?))
}

fn jsonl_stamps(logs: &[PathBuf]) -> Result<Vec<(u64, SystemTime)>> {
    let check = |chunk: &[PathBuf]| {
        chunk
            .iter()
            .map(|path| jsonl_stamp(path))
            .collect::<Result<Vec<_>>>()
    };
    // Windows 大目录逐个打开文件成本高。每批至少约 256 个文件，保留一半并行度给同时采集的来源。
    if !cfg!(windows) || logs.len() < 512 {
        return check(logs);
    }
    let workers = (std::thread::available_parallelism().map_or(1, usize::from) / 2).clamp(1, 4);
    if workers == 1 {
        return check(logs);
    }
    let mut chunks = logs.chunks(logs.len().div_ceil(workers).max(256));
    let first = chunks.next().unwrap();
    std::thread::scope(|scope| {
        let jobs = chunks
            .map(|chunk| {
                let job = std::thread::Builder::new().spawn_scoped(scope, move || check(chunk));
                (chunk, job)
            })
            .collect::<Vec<_>>();
        let mut stamps = check(first)?;
        for (chunk, job) in jobs {
            // 保持原始路径次序，线程创建失败时仍逐个核查，不跳过任何尾行。
            let batch = match job {
                Ok(handle) => handle.join().map_err(|_| "日志文件不可读")?,
                Err(_) => check(chunk),
            };
            stamps.extend(batch?);
        }
        Ok(stamps)
    })
}

// 一个读取缓冲区能容纳的旧内容完整核对，避免两端不变的中段改写被当成纯追加。
// 大日志仍按只追加处理，抽查首尾，限制每次刷新为核对旧内容所做的 I/O。
pub(in crate::usage) fn boundary(file: &mut File, size: u64) -> std::io::Result<[u8; 32]> {
    file.rewind()?;
    if size <= 64 * 1024 {
        let mut buf = vec![0; size as usize];
        file.read_exact(&mut buf)?;
        return Ok(Sha256::digest(buf).into());
    }
    let mut buf = [0; 2048];
    file.read_exact(&mut buf[..1024])?;
    file.seek(SeekFrom::Start(size - 1024))?;
    file.read_exact(&mut buf[1024..])?;
    Ok(Sha256::digest(buf).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batched_log_checks_keep_path_order_and_reject_unfinished_tails() {
        let dir = tempfile::tempdir().unwrap();
        let paths = (0..7)
            .map(|i| {
                let p = dir.path().join(format!("{i}.jsonl"));
                fs::write(&p, format!("{}\n", " ".repeat(i))).unwrap();
                p
            })
            .collect::<Vec<_>>();
        let logs = paths.iter().cycle().take(1027).cloned().collect::<Vec<_>>();
        let stamps = jsonl_stamps(&logs).unwrap();
        assert_eq!(stamps.len(), logs.len());
        for (i, stamp) in stamps.iter().enumerate() {
            assert_eq!(stamp.0, 1 + i as u64 % 7);
        }
        let last = dir.path().join("pending.jsonl");
        fs::write(&last, b"{").unwrap();
        let mut incomplete = logs;
        *incomplete.last_mut().unwrap() = last;
        assert_eq!(jsonl_stamps(&incomplete).unwrap_err(), "日志尾行尚未写完");
    }

    #[test]
    fn inventory_rejects_partial_lines_even_with_a_restored_timestamp() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let roots = vec![dir.path().to_owned()];
        let path = dir.path().join("live.jsonl");
        let mut file = File::create(&path).unwrap();
        for chunk in ["", "{", "}\n", "{}", "\r", "\n", "{}\n"] {
            file.write_all(chunk.as_bytes()).unwrap();
            let result = inventory("codex", &roots);
            if chunk.is_empty() || chunk.ends_with('\n') {
                assert_eq!(result.unwrap()[&path].0, file.metadata().unwrap().len());
            } else {
                assert_eq!(result, Err("日志尾行尚未写完"));
            }
        }
        let meta = file.metadata().unwrap();
        file.seek(SeekFrom::End(-1)).unwrap();
        file.write_all(b" ").unwrap();
        file.set_modified(meta.modified().unwrap()).unwrap();
        drop(file);
        assert_eq!(inventory("codex", &roots), Err("日志尾行尚未写完"));
    }
}
