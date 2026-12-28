//! 2.0 使用自己的目录指针。排队到下次启动再复制，此时采集、数据库及桌宠均未启动。
use crate::settings::Shared;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use tauri::State;
type Result<T> = std::result::Result<T, String>;

#[derive(Default, serde::Deserialize, Serialize)]
pub struct Location {
    current: PathBuf,
    pending: Option<PathBuf>,
    error: String,
}
fn pointer() -> Result<PathBuf> {
    Ok(dirs::data_dir()
        .ok_or("用户目录不可用")?
        .join("TokenSpider/location-v2.json"))
}
fn save(path: &Path, state: &Location) -> Result<()> {
    let data = serde_json::to_vec_pretty(state).map_err(|_| "无法编码目录信息")?;
    fs::create_dir_all(path.parent().ok_or("目录位置无效")?).map_err(|_| "无法创建用户目录")?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, data)
        .and_then(|_| fs::rename(temp, path))
        .map_err(|_| "无法保存目录设置".into())
}
fn load(path: &Path, default: &Path) -> Result<Location> {
    if !path.exists() {
        return Ok(Location {
            current: default.into(),
            ..Default::default()
        });
    }
    let state: Location = serde_json::from_slice(&fs::read(path).map_err(|_| "无法读取目录信息")?)
        .map_err(|_| "已保存的数据目录配置损坏")?;
    if !state.current.is_absolute() {
        return Err("已保存的目录位置无效".into());
    }
    Ok(state)
}
fn check_target(old: &Path, new: &Path) -> Result<()> {
    if !new.is_absolute() || new.parent().is_none() || !new.is_dir() {
        return Err("请选择空文件夹".into());
    }
    let src = fs::canonicalize(old).map_err(|_| "无法读取原数据目录")?;
    let target = fs::canonicalize(new).map_err(|_| "无法读取目标目录")?;
    if src.starts_with(&target) || target.starts_with(&src) || new.ancestors().any(linked) {
        return Err("目标目录必须独立且不能包含链接".into());
    }
    if fs::read_dir(&target)
        .map_err(|_| "无法读取目标目录")?
        .next()
        .is_some()
    {
        return Err("目标目录不为空".into());
    }
    tempfile::tempfile_in(new).map_err(|_| "目标目录不可写")?;
    Ok(())
}
fn linked(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 != 0)
}
fn copy_database(source: &Path, dest: &Path) -> Result<()> {
    // 使用 SQLite 快照保留 WAL 中尚未合并的变更，不能直接复制正在变动的数据库文件。
    let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "原数据库不可读")?;
    db.execute_batch("PRAGMA trusted_schema=OFF")
        .map_err(|_| "数据库初始化失败")?;
    db.execute("VACUUM INTO ?", [dest.to_string_lossy()])
        .map_err(|_| "无法创建数据库快照")?;
    let check = Connection::open_with_flags(dest, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|db| db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)))
        .map_err(|_| "无法校验数据库")?;
    if check != "ok" {
        return Err("数据库完整性校验失败".into());
    }
    Ok(())
}
fn migrate(src: &Path, dest: &Path) -> Result<()> {
    check_target(src, dest)?;
    let parent = dest.parent().ok_or("目标目录无效")?;
    let stage = tempfile::tempdir_in(parent).map_err(|_| "无法创建迁移临时目录")?;
    for name in [
        "tokenmeter-v2.json",
        crate::background::FILE_NAME,
        "usage.db",
        "monitor-v2.db",
        "reset-notices-v2.json",
        "cc-switch-bridge.json",
        "vpet",
        "extensions/vpet",
    ] {
        let from = src.join(name);
        if !from.exists() {
            continue;
        }
        for item in walkdir::WalkDir::new(&from).follow_root_links(false) {
            let entry = item.map_err(|_| "原目录存在不可读文件")?;
            let path = entry.path();
            if path.ancestors().take_while(|p| *p != src).any(linked) {
                return Err("不支持迁移链接文件".into());
            }
            let target = stage
                .path()
                .join(path.strip_prefix(src).map_err(|_| "路径越界")?);
            if path.is_dir() {
                fs::create_dir_all(&target).map_err(|_| "无法创建迁移目录")?;
            } else if matches!(name, "usage.db" | "monitor-v2.db") {
                copy_database(path, &target)?;
            } else {
                fs::copy(path, &target).map_err(|_| "无法复制应用数据")?;
            }
        }
    }
    let settings =
        fs::read(stage.path().join("tokenmeter-v2.json")).map_err(|_| "新版设置不存在")?;
    serde_json::from_slice::<crate::settings::Config>(&settings)
        .map_err(|_| "配置完整性校验失败")?;
    // 发布前再次以 remove_dir 确认目标仍为空。迁移失败时始终保留源目录。
    fs::remove_dir(dest).map_err(|_| "目标目录已被占用")?;
    if fs::rename(stage.path(), dest).is_err() {
        let _ = fs::create_dir(dest);
        return Err("无法切换数据目录".into());
    }
    Ok(())
}
pub fn resolve(default: PathBuf) -> Result<PathBuf> {
    let path = pointer()?;
    let mut location = load(&path, &default)?;
    if let Some(dest) = location.pending.take() {
        match migrate(&location.current, &dest) {
            Ok(()) => {
                location.error.clear();
                location.current = dest
            }
            Err(e) => location.error = e,
        }
        save(&path, &location)?;
    }
    Ok(location.current)
}
#[tauri::command]
pub fn data_location(store: State<Shared>) -> Result<Location> {
    load(&pointer()?, &store.dir)
}
#[tauri::command]
pub fn move_data(
    store: State<Shared>,
    target: Option<PathBuf>,
    restore_default: Option<bool>,
) -> Result<Location> {
    let target = if restore_default.unwrap_or(false) {
        // 恢复安装目录也走原来的复制和空目录检查，不能覆盖以前保留的配置或账单。
        let root = std::env::current_exe().map_err(|_| "无法定位程序")?;
        let dir = root.parent().ok_or("目录位置无效")?.join("data");
        if dir == store.dir {
            None
        } else {
            if !dir.exists() {
                fs::create_dir(&dir).map_err(|_| "目标目录不可写")?;
            }
            Some(dir)
        }
    } else {
        target
    };
    if let Some(dir) = &target {
        check_target(&store.dir, dir)?
    }
    let location = Location {
        current: store.dir.clone(),
        pending: target,
        error: String::new(),
    };
    save(&pointer()?, &location)?;
    Ok(location)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_original_and_unmerged_database() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("old");
        let target = tmp.path().join("new");
        fs::create_dir(&dir).unwrap();
        fs::create_dir(&target).unwrap();
        let db = Connection::open(dir.join("usage.db")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE t(n);INSERT INTO t VALUES(7);")
            .unwrap();
        let monitor = crate::history::open(&dir).unwrap();
        monitor
            .execute_batch(
                "PRAGMA journal_mode=WAL;
            INSERT INTO codex_days VALUES('scope','s','2024-02-29',1200,1);
            INSERT INTO history_exclusions VALUES('2024-02-01','2024-02-10');
            INSERT INTO quota_runs VALUES('k','5h','2024-02-29',1,2,70,9900,300,'%',60,0);",
            )
            .unwrap();
        let file = dir.join("tokenmeter-v2.json");
        fs::write(
            &file,
            serde_json::to_vec(&crate::settings::Config::default()).unwrap(),
        )
        .unwrap();
        migrate(&dir, &target).unwrap();
        assert!(file.is_file());
        let moved = crate::history::open(&target).unwrap();
        for table in ["codex_days", "history_exclusions", "quota_runs"] {
            let count = format!("SELECT COUNT(*) FROM {table}");
            for database in [&monitor, &moved] {
                assert_eq!(
                    database
                        .query_row(&count, [], |r| r.get::<_, usize>(0))
                        .unwrap(),
                    1
                );
            }
        }
        moved.execute("DELETE FROM codex_days", []).unwrap();
        assert_eq!(
            monitor
                .query_row("SELECT tokens FROM codex_days", [], |r| r.get::<_, u64>(0))
                .unwrap(),
            1200
        );
        let copy = Connection::open(target.join("usage.db")).unwrap();
        assert_eq!(
            copy.query_row("SELECT n FROM t", [], |r| r.get::<_, u32>(0))
                .unwrap(),
            7
        );
        assert!(migrate(&dir, &target).is_err());
        assert!(check_target(&dir, tmp.path()).is_err());
    }
}
