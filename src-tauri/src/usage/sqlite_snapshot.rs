//! SQLite 即使只读打开也可能在原目录新建 WAL 旁文件。仅在一次 CLI 查询期间保留副本。
use super::*;
use std::os::windows::fs::MetadataExt;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

type Stamps = BTreeMap<PathBuf, (u64, SystemTime)>;
const CHANGED: &str = "数据库正在更新";

// OpenCode、ZCode 的第二个目录分别是旧消息文件和项目日志，不能递归扫描整个应用数据目录。
pub(super) fn database_dir(client: &str, index: usize) -> bool {
    client == "antigravity-cli" || (index == 0 && matches!(client, "opencode" | "zcode"))
}

pub(super) fn inventory(client: &str, dir: &Path, stamps: &mut Stamps) -> Result<()> {
    if !crate::tasks::activity::plain_dir(dir) {
        return Err("数据库目录不可用");
    }
    for item in fs::read_dir(dir).map_err(|_| "数据库目录不可读")? {
        let item = item.map_err(|_| CHANGED)?;
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        let matches = match client {
            "opencode" => name.starts_with("opencode") && name.ends_with(".db"),
            "zcode" => name == "db.sqlite",
            _ => name.ends_with(".db"),
        };
        if !matches || !item.file_type().map_err(|_| CHANGED)?.is_file() {
            continue;
        }
        for file in [item.path(), dir.join(format!("{name}-wal"))] {
            let meta = match fs::symlink_metadata(&file) {
                Ok(meta) => meta,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(CHANGED),
            };
            if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err("数据库文件不可用");
            }
            stamps.insert(file, (meta.len(), meta.modified().map_err(|_| CHANGED)?));
        }
    }
    Ok(())
}

pub(super) fn stage(
    client: &str,
    dirs: &[PathBuf],
    scanned: Option<&Stamps>,
) -> Result<Option<TempDir>> {
    if !database_dir(client, 0) {
        return Ok(None);
    }
    let fresh;
    let stamps = match scanned {
        Some(stamps) => stamps,
        None => {
            fresh = super::inventory(client, dirs)?;
            &fresh
        }
    };
    let home = tempfile::tempdir().map_err(|_| "数据库临时目录不可用")?;
    let target = home.path().join(match client {
        "zcode" => ".zcode/cli/db",
        "opencode" => "opencode",
        _ => "antigravity",
    });
    let mut db_paths = Vec::new();
    for (path, &(size, modified)) in stamps {
        let Some(i) = dirs.iter().position(|dir| path.parent() == Some(dir)) else {
            continue;
        };
        if !database_dir(client, i) || size == 0 {
            continue;
        }
        let folder = if client == "antigravity-cli" {
            target.join(i.to_string())
        } else {
            target.clone()
        };
        fs::create_dir_all(&folder).map_err(|_| "数据库临时目录不可用")?;
        let dest = folder.join(path.file_name().ok_or(INVALID)?);
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| CHANGED)?;
        let meta = file.metadata().map_err(|_| CHANGED)?;
        if !meta.is_file()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || meta.len() != size
            || meta.modified().ok() != Some(modified)
        {
            return Err(CHANGED);
        }
        let mut out = File::create(&dest).map_err(|_| "数据库副本不可写")?;
        if std::io::copy(&mut file.take(size), &mut out).map_err(|_| "数据库复制失败")? != size
        {
            return Err(CHANGED);
        }
        if path
            .extension()
            .is_some_and(|ext| ext == "db" || ext == "sqlite")
        {
            db_paths.push(dest);
        }
    }
    // 整组完成后再比对，避免复制期间发生检查点或 WAL 轮换，拼出错误读数。
    if super::inventory(client, dirs)? != *stamps {
        return Err(CHANGED);
    }
    if matches!(client, "antigravity-cli" | "zcode") {
        for path in &db_paths {
            let db = database::open_readonly(path, false).map_err(|_| "数据库不可读")?;
            if client == "zcode" {
                // 旧库缺少这些列时 CLI 会静默返回零，交给原有的已完成请求读取器。
                db.prepare("SELECT m.turn_id,m.agent,m.mode,s.path FROM model_usage m LEFT JOIN session s ON s.id=m.session_id LIMIT 0")
                    .map_err(|_| "旧版用量库")?;
            } else {
                // 缺 step_type 时定制版会把生成时间误定为副本的修改日。
                db.prepare("SELECT step_type FROM steps LIMIT 0")
                    .map_err(|_| "数据库缺少步骤时间关联")?;
            }
        }
    }
    // 定制版只在固定的 .zcode/cli/db 中识别 SQLite，OpenCode 则必须单列 opencodeDbPaths。
    let settings = match client {
        "opencode" => {
            serde_json::json!({"opencodeDbPaths": db_paths, "extraScanPaths": {"opencode": &dirs[1..]}})
        }
        "zcode" => serde_json::json!({"extraScanPaths": {"zcode": &dirs[1..]}}),
        _ => serde_json::json!({"extraScanPaths": {(client): [target]}}),
    };
    write_settings(home.path(), settings)?;
    Ok(Some(home))
}
