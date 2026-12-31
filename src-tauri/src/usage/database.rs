use super::*;
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub(super) fn read(provider: &str, path: &Path, source: &mut Source) -> Result<(), ()> {
    // 旧读取器回退时同样不能在用户工具目录新建 SQLite 旁文件。
    let db = open_readonly(path, true)?;
    if provider == "zcode" {
        zcode(&db, source)
    } else {
        antigravity(&db, source)
    }
    .map_err(|_| ())
}

#[cfg(target_os = "macos")]
fn mac_database_path(path: &Path) -> PathBuf {
    // Darwin 的临时目录可经 /var 或 /tmp 指向 /private。SQLite 的 NOFOLLOW
    // 会检查每级目录。只展开系统根别名，用户目录、数据库及旁文件仍逐级拒绝链接。
    for (alias, physical) in [("/var", "/private/var"), ("/tmp", "/private/tmp")] {
        if let Ok(relative) = path.strip_prefix(alias) {
            if fs::canonicalize(alias).is_ok_and(|p| p == Path::new(physical)) {
                return Path::new(physical).join(relative);
            }
        }
    }
    path.to_path_buf()
}

pub(super) fn open_readonly(path: &Path, avoid_sidecars: bool) -> Result<Connection, ()> {
    #[cfg(target_os = "macos")]
    let resolved = mac_database_path(path);
    #[cfg(target_os = "macos")]
    let path = resolved.as_path();
    let mut url = tauri::Url::from_file_path(path)?;
    url.set_query(Some("mode=ro"));
    let sidecar = |suffix: &str| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    };
    let shm = sidecar("-shm");
    let wal = sidecar("-wal");
    // 只读打开仍会跟随 SQLite 的旁文件，拒绝被换成重解析点的清单项。
    if [path, &shm, &wal]
        .iter()
        .any(|p| fs::symlink_metadata(p).is_ok_and(|m| crate::log_file::linked(&m)))
    {
        return Err(());
    }
    if avoid_sidecars && !shm.exists() {
        // 无共享内存时禁止 SQLite 创建旁文件，有未合并的 WAL 就等客户端提交。
        if fs::metadata(wal).is_ok_and(|m| m.len() > 0) {
            return Err(());
        }
        url.set_query(Some("mode=ro&immutable=1"));
    }
    let db = Connection::open_with_flags(
        url.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|_| ())?;
    db.busy_timeout(Duration::from_millis(250))
        .map_err(|_| ())?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")
        .map_err(|_| ())?;
    Ok(db)
}

fn zcode(db: &Connection, source: &mut Source) -> rusqlite::Result<()> {
    let mut query=db.prepare("SELECT CAST(m.id AS TEXT),s.directory,m.model_id,m.started_at,
        m.input_tokens,m.output_tokens,m.cache_read_input_tokens,m.cache_creation_input_tokens,m.computed_total_tokens,CAST(s.id AS TEXT)
        FROM model_usage m JOIN session s ON s.id=m.session_id
        WHERE m.status='completed' AND m.computed_total_tokens>0")?;
    let values = query.query_map([], |r| {
        let dir = r.get::<_, Option<String>>(1)?.unwrap_or_default();
        let session = r.get::<_, String>(9)?;
        Ok((
            r.get::<_, String>(0)?,
            Row {
                provider: "zcode".into(),
                session_tag: session_tag(&session),
                session_key: collector::session_key("zcode", &session).into(),
                project: project(&dir),
                project_key: collector::project_key(&dir).into(),
                model: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                at: r.get(3)?,
                input: r.get(4)?,
                output: r.get(5)?,
                read: r.get(6)?,
                write: r.get(7)?,
                total: r.get(8)?,
                ..Default::default()
            },
        ))
    })?;
    for result in values {
        match result {
            // ZCode 沿用旧版非负毫秒时间戳约束，Chrono 本身也接受负值。
            Ok((id, row)) if row.at >= 0 && DateTime::from_timestamp_millis(row.at).is_some() => {
                source.put(id, row)
            }
            _ => source.errors += 1,
        }
    }
    Ok(())
}

// 只定位时间和用量字段。借用原始切片，跳过工具及消息内容，不持久化 protobuf。
pub(super) fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let (&b, rest) = bytes.split_first()?;
        *bytes = rest;
        if shift == 63 && b > 1 {
            return None;
        }
        value |= u64::from(b & 127) << shift;
        if b < 128 {
            return Some(value);
        }
    }
    None
}
enum Field<'a> {
    Int(u64),
    Bytes(&'a [u8]),
    Fixed,
    Missing,
}
fn field(mut bytes: &[u8], key: u64) -> Option<Field<'_>> {
    while !bytes.is_empty() {
        let tag = varint(&mut bytes)?;
        if tag >> 3 == 0 {
            return None;
        }
        let value = match tag & 7 {
            0 => Field::Int(varint(&mut bytes)?),
            2 => {
                let len = usize::try_from(varint(&mut bytes)?).ok()?;
                let (value, rest) = bytes.split_at_checked(len)?;
                bytes = rest;
                Field::Bytes(value)
            }
            1 | 5 => {
                let len = if tag & 7 == 1 { 8 } else { 4 };
                bytes = bytes.get(len..)?;
                Field::Fixed
            }
            _ => return None,
        };
        if tag >> 3 == key {
            return Some(value);
        }
    }
    Some(Field::Missing)
}
pub(super) fn bytes(data: &[u8], key: u64) -> Option<&[u8]> {
    if let Field::Bytes(b) = field(data, key)? {
        Some(b)
    } else {
        None
    }
}
pub(super) fn number(data: &[u8], key: u64, missing: Option<u64>) -> Option<u64> {
    match field(data, key)? {
        Field::Int(v) if v < 1 << 53 => Some(v),
        Field::Missing => missing,
        _ => None,
    }
}
fn generation(data: &[u8], times: &HashMap<u64, u64>, fallback: String) -> Option<(String, Row)> {
    let chat = bytes(data, 1)?;
    let usage = bytes(chat, 4)?;
    // 仅缺省的用量分项补零。损坏或越界的分项会使整条读数失效。
    let count = |key| number(usage, key, Some(0));
    let read = count(5)?;
    let write = count(4)?;
    let input = count(2)? + read + write;
    let output = match count(3)? {
        0 => count(9)? + count(10)?,
        total => total,
    };
    let seconds = match field(data, 2) {
        Some(Field::Int(key)) => times.get(&key).copied(),
        Some(Field::Bytes(mut packed)) => {
            std::iter::from_fn(|| varint(&mut packed)).find_map(|k| times.get(&k).copied())
        }
        _ => None,
    }
    .or_else(|| number(bytes(bytes(chat, 9)?, 4)?, 1, None))?;
    let at = DateTime::from_timestamp(seconds as i64, 0)?.timestamp_millis();
    let model = bytes(chat, 19)
        .or_else(|| bytes(chat, 21))
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|s| {
            s.len() <= 128
                && s.chars()
                    .all(|c| c.is_alphanumeric() || " .:/()+-_".contains(c))
        })
        .unwrap_or("unknown")
        .to_owned();
    let id = bytes(usage, 11)
        .filter(|s| !s.is_empty())
        .map(|s| format!("{:x}", Sha256::digest(s)))
        .unwrap_or(fallback);
    Some((
        id,
        Row {
            at,
            provider: "antigravity".into(),
            model,
            input,
            output,
            read,
            write,
            total: input + output,
            ..Default::default()
        },
    ))
}

fn antigravity(db: &Connection, source: &mut Source) -> rusqlite::Result<()> {
    let mut times = HashMap::new();
    let mut query = db.prepare("SELECT idx,metadata FROM steps WHERE length(metadata)<=1048576")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        // 借用当前行的 BLOB，只隔离列类型异常的行。查询失败仍由 rows.next() 上报。
        let (Ok(idx), Ok(data)) = (row.get::<_, u64>(0), row.get_ref(1)?.as_blob()) else {
            source.errors += 1;
            continue;
        };
        if let Some(seconds) = bytes(data, 1).and_then(|b| number(b, 1, None)) {
            times.insert(idx, seconds);
        }
    }
    let mut query = db.prepare("SELECT idx,data FROM gen_metadata WHERE length(data)<=16777216")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let (Ok(idx), Ok(data)) = (row.get::<_, i64>(0), row.get_ref(1)?.as_blob()) else {
            source.errors += 1;
            continue;
        };
        let fallback = format!("{}:{idx}", source.session);
        if let Some((event, usage)) = generation(data, &times, fallback) {
            source.put(event, usage);
        } else {
            source.errors += 1
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_temp_database_accepts_system_alias_only() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let path = dir.path().join("测试 #1.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE samples(n); INSERT INTO samples VALUES(17);")
            .unwrap();
        drop(db);
        let db = open_readonly(&path, true).unwrap();
        let value: i64 = db
            .query_row("SELECT n FROM samples", [], |r| r.get(0))
            .unwrap();
        assert_eq!(value, 17);
        assert!(db.execute_batch("DELETE FROM samples").is_err());
        drop(db);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        let link = dir.path().join("link");
        symlink(dir.path(), &link).unwrap();
        assert!(open_readonly(&link.join("测试 #1.db"), true).is_err());
        let main_link = dir.path().join("link.db");
        symlink(&path, &main_link).unwrap();
        assert!(open_readonly(&main_link, true).is_err());
        for ext in ["db-wal", "db-shm"] {
            let sidecar = path.with_extension(ext);
            symlink(&path, &sidecar).unwrap();
            assert!(open_readonly(&path, true).is_err());
            fs::remove_file(sidecar).unwrap();
        }
    }

    #[test]
    fn antigravity_bad_rows_do_not_hide_valid_requests() {
        let db = Connection::open_in_memory().unwrap();
        // 前一条使用直接步骤索引，后一条使用打包索引和两个输出分项（2 + 5）。
        db.execute_batch(
            "CREATE TABLE steps(idx,metadata);
             INSERT INTO steps VALUES (1,x'0A020864'), ('bad',x'0A020864'), (2,'bad');
             CREATE TABLE gen_metadata(idx,data);
             INSERT INTO gen_metadata VALUES
               (1,x'0A042202100A1001'), ('bad',x'0A04220210051001'), (2,'bad'),
               (3,x'0A0622044802500512020201');",
        )
        .unwrap();
        let mut source = Source::default();
        antigravity(&db, &mut source).unwrap();
        assert_eq!(source.events.len(), 2);
        assert_eq!(source.events[":1"].total, 10);
        assert_eq!(source.events[":3"].total, 7);
        assert_eq!(source.errors, 4);
    }

    #[test]
    fn antigravity_rejects_invalid_counts_instead_of_substituting_zero() {
        let times = HashMap::from([(1, 100)]);
        for field in [2, 3, 4, 5, 9, 10] {
            let tag = field << 3;
            for bad in [
                vec![tag, 128],   // 截断
                vec![tag | 2, 0], // 错误类型
                vec![tag | 5, 0, 0, 0, 0],
                vec![tag, 128, 128, 128, 128, 128, 128, 128, 16], // 2^53
            ] {
                // 保留另一项非零用量，错误地把坏字段当成缺省值就会产生一条部分读数。
                let n = bad.len() as u8 + 2;
                let other = if field == 2 { 32 } else { 16 };
                let mut data = vec![10, n + 2, 34, n, other, 1];
                data.extend(bad);
                data.extend([16, 1]);
                assert!(
                    generation(&data, &times, String::new()).is_none(),
                    "{data:?}"
                );
            }
        }
    }

    #[test]
    fn zcode_wal_updates_keep_only_valid_completed_requests() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cli/db/db.sqlite");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE session(id,directory);
             INSERT INTO session VALUES ('s','project');
             CREATE TABLE model_usage(id INTEGER PRIMARY KEY,session_id,model_id,started_at,input_tokens,
               output_tokens,cache_read_input_tokens,cache_creation_input_tokens,
               computed_total_tokens,status);",
        )
        .unwrap();
        let mut scanner = Scanner::default();
        let roots = BTreeMap::from([("zcode".into(), dir.path().into())]);
        scanner.scan(&roots);
        assert!(scanner.rows.is_empty());
        for n in 1i64..=3 {
            for status in ["completed", "error"] {
                for stamp in [1_700_000_000_000, -1, i64::MAX] {
                    for input in [n, -1] {
                        db.execute(
                            "INSERT INTO model_usage VALUES(NULL,'s','m',?1,?2,0,0,0,?3,?4)",
                            (stamp, input, n, status),
                        )
                        .unwrap();
                    }
                }
            }
            scanner.scan(&roots);
            assert_eq!(scanner.rows.len(), n as usize);
            assert_eq!(scanner.errors, 5 * n as usize);
            assert_eq!(
                scanner.rows.iter().map(|r| r.total).sum::<u64>(),
                (n * (n + 1) / 2) as u64
            );
        }
    }
}
