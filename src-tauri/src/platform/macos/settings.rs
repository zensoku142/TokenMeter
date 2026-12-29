//! macOS 本地设置和原子保存。
use crate::{dashboard, usage};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Mutex};

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefs {
    pub roots: BTreeMap<String, PathBuf>,
    pub disabled_clients: Vec<String>,
    pub codex_archive: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            roots: usage::sources::default_roots(),
            disabled_clients: Vec::new(),
            codex_archive: true,
        }
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub model_prices: usage::pricing::Prices,
    pub prefs: Prefs,
    pub dashboard: dashboard::Options,
    pub reduce_motion: String,
}

pub type Shared = Arc<Store>;

pub(crate) fn instance_lock(dir: &std::path::Path) -> std::io::Result<Option<fs::File>> {
    use std::fs::TryLockError;
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("tokenmeter.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

#[test]
fn same_directory_allows_only_one_sync_writer() {
    let dir = tempfile::tempdir().unwrap();
    let held = instance_lock(dir.path()).unwrap().unwrap();
    assert!(instance_lock(dir.path()).unwrap().is_none());
    drop(held);
    assert!(instance_lock(dir.path()).unwrap().is_some());
}

pub struct Store {
    pub dir: PathBuf,
    pub config: Mutex<Config>,
}

impl Store {
    pub fn open() -> Result<Shared, String> {
        let dir = dirs::data_local_dir()
            .ok_or("找不到应用目录")?
            .join("TokenMeter");
        fs::create_dir_all(&dir).map_err(|_| "无法创建应用目录")?;
        let config = match fs::read(dir.join("tokenmeter-v2.json")) {
            Ok(data) => serde_json::from_slice(&data).map_err(|_| "无法读取本机设置")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Config::default(),
            Err(_) => return Err("无法打开本机设置".into()),
        };
        Ok(Arc::new(Self {
            dir,
            config: Mutex::new(config),
        }))
    }

    pub fn snapshot(&self) -> Config {
        self.config.lock().unwrap().clone()
    }

    pub fn update(&self, edit: impl FnOnce(&mut Config)) -> Result<(), String> {
        let mut state = self.config.lock().map_err(|_| "设置不可用")?;
        let mut next = state.clone();
        edit(&mut next);
        let file = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| "无法保存设置")?;
        serde_json::to_writer(file.as_file(), &next).map_err(|_| "无法保存设置")?;
        file.persist(self.dir.join("tokenmeter-v2.json"))
            .map_err(|_| "无法保存设置")?;
        *state = next;
        Ok(())
    }

    pub fn save_prices(&self, prices: usage::pricing::Prices) -> Result<(), String> {
        self.update(|c| c.model_prices = prices)
    }
}
