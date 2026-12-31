mod cache;

use crate::{
    monitor::{SharedMonitor, Status},
    settings::{Config, Shared},
    updates,
};
use semver::Version;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

const HOST: &str = "TokenMeter.Pet.exe";
const ROLES: [&str; 3] = ["vpet", "whale", "bailong"];
type Result<T> = std::result::Result<T, String>;
fn folder(role: &str) -> &str {
    if role == "vpet" {
        "vup"
    } else {
        role
    }
}
fn manifest(root: &Path) -> Option<Value> {
    let data = crate::providers::read(root.join("extension.json"), 1024 * 1024).ok()?;
    let version = Version::parse(updates::VERSION).ok()?;
    // 从 0.71.0 起按发布次数编号。旧桌宠的 1.x / 2.x 边界仍按改号前的兼容版本判断。
    let meets = |bound: &str| -> Option<bool> {
        let bound = Version::parse(bound).ok()?;
        if version.major == 0 && version.minor >= 71 && matches!(bound.major, 1 | 2) {
            return Some(Version::new(2, 2, 1) >= bound);
        }
        Some(version >= bound)
    };
    if data["protocol"] != 1 || data["platform"] != "win-x64" {
        return None;
    }
    if let Some(min) = data["min_app_version"].as_str() {
        if !meets(min)? {
            return None;
        }
    }
    if let Some(max) = data["max_app_version"].as_str() {
        if meets(max)? {
            return None;
        }
    }
    if ![
        HOST,
        "TokenMeter.Pet.dll",
        "TokenMeter.Pet.deps.json",
        "TokenMeter.Pet.runtimeconfig.json",
        "VPet-Simulator.Core.dll",
    ]
    .iter()
    .all(|f| root.join(f).is_file())
    {
        return None;
    }
    Some(data)
}
fn installed(root: &Path) -> Vec<String> {
    if manifest(root).is_none() {
        return vec![];
    }
    let resources = root.join("resources/pet");
    ROLES
        .into_iter()
        .filter(|role| {
            let role = folder(role);
            resources.join(format!("{role}.lps")).is_file() && resources.join(role).is_dir()
        })
        .map(String::from)
        .collect()
}
fn payload(dir: &Path) -> PathBuf {
    dir.join("extensions/vpet")
}
fn linked(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 != 0)
}
fn validate_path(path: &Path) -> Result<()> {
    if path.ancestors().any(linked) {
        return Err("桌宠目录包含链接，已停止操作".into());
    }
    Ok(())
}
fn extract(archive: &Path, dest: &Path) -> Result<()> {
    let file = fs::File::open(archive).map_err(|_| "无法打开桌宠压缩包")?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "无效的桌宠压缩包")?;
    let mut bytes = 0u64;
    if zip.len() > 100000 {
        return Err("文件数量超限".into());
    }
    for index in 0..zip.len() {
        let mut item = zip.by_index(index).map_err(|_| "桌宠文件损坏")?;
        let name = item.enclosed_name().ok_or("桌宠文件路径错误")?;
        // Windows 还需排除 NTFS 数据流和链接，解压仅面向全新的暂存目录。
        if item.is_symlink()
            || item.name().map_err(|_| "桌宠文件路径错误")?.contains(':')
            || name
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err("不支持的桌宠文件路径".into());
        }
        if item.is_dir() {
            continue;
        }
        bytes = bytes.saturating_add(item.size());
        if bytes > 3 * 1024 * 1024 * 1024 {
            return Err("解压大小超限".into());
        }
        let path = dest.join(name);
        fs::create_dir_all(path.parent().unwrap()).map_err(|_| "无法创建扩展目录")?;
        let mut out = fs::File::create_new(path).map_err(|_| "扩展内存在重复文件")?;
        let len = item.size();
        if std::io::copy(&mut item.by_ref().take(len + 1), &mut out).map_err(|_| "桌宠资源损坏")?
            != len
        {
            return Err("桌宠文件大小错误".into());
        }
    }
    Ok(())
}
fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    for item in walkdir::WalkDir::new(from).follow_root_links(false) {
        let entry = item.map_err(|_| "无法读取原桌宠")?;
        let path = entry.path();
        if linked(path) {
            return Err("原桌宠含链接，无法安全复制".into());
        }
        let dst = to.join(path.strip_prefix(from).map_err(|_| "无效资源路径")?);
        if entry.file_type().is_dir() {
            fs::create_dir_all(dst).map_err(|_| "无法创建资源目录")?;
        } else {
            fs::copy(path, dst).map_err(|_| "无法复制已安装资源")?;
        }
    }
    Ok(())
}
fn replace(dir: &Path, stage: &Path, remove_all: bool) -> Result<()> {
    let root = payload(dir);
    let backup = root.with_file_name(".vpet-previous");
    validate_path(&root)?;
    validate_path(&backup)?;
    if backup.exists() {
        return Err("上次桌宠更新未完成，请重启".into());
    }
    if root.exists() {
        fs::rename(&root, &backup).map_err(|_| "桌宠文件被占用，请稍后重试")?;
    }
    if !remove_all && fs::rename(stage, &root).is_err() {
        if backup.exists() {
            let _ = fs::rename(&backup, &root);
        }
        return Err("切换桌宠版本失败".into());
    }
    if backup.exists() {
        fs::remove_dir_all(&backup).map_err(|_| "桌宠已切换，清理旧文件失败")?
    }
    Ok(())
}
fn change(app: &AppHandle, dir: &Path, role: &str, remove: bool, preview: bool) -> Result<()> {
    if !ROLES.contains(&role) {
        return Err("未知角色".into());
    }
    let root = payload(dir);
    validate_path(&root)?;
    if root.exists() && manifest(&root).is_none() {
        return Err("原桌宠目录异常，已保留原文件".into());
    }
    let parent = root.parent().unwrap();
    fs::create_dir_all(parent).map_err(|_| "无法创建扩展目录")?;
    let temp = tempfile::tempdir_in(parent).map_err(|_| "无法暂存桌宠")?;
    let stage = temp.path().join("stage");
    let mut roles = installed(&root);
    if remove {
        if !roles.iter().any(|r| r == role) {
            return Err("尚未安装这个角色".into());
        }
        roles.retain(|r| r != role);
        if roles.is_empty() {
            return replace(dir, &stage, true);
        }
        copy_tree(&root, &stage)?;
        let path = stage.join("resources/pet").join(folder(role));
        fs::remove_file(path.with_extension("lps"))
            .and_then(|_| fs::remove_dir_all(path))
            .map_err(|_| "无法移除角色")?;
    } else {
        let (zip, version) = updates::pet_download(app, temp.path(), folder(role), preview)?;
        extract(&zip, &stage)?;
        let info = manifest(&stage).ok_or("桌宠版本不兼容")?;
        if info["version"] != version.to_string() || !installed(&stage).iter().any(|v| v == role) {
            return Err("桌宠资源不完整".into());
        }
        // 同版本的其它角色保留原资源。跨版本需逐个核对同一发布批次，不能混用宿主和旧动画。
        for other in roles.iter().filter(|r| r.as_str() != role) {
            let key = folder(other);
            let source = if manifest(&root).is_some_and(|m| m["version"] == info["version"]) {
                root.clone()
            } else {
                let (zip, other_version) = updates::pet_download(app, temp.path(), key, preview)?;
                if other_version != version {
                    return Err("下载期间桌宠版本变化，请重试".into());
                }
                let other_stage = temp.path().join(key);
                extract(&zip, &other_stage)?;
                other_stage
            };
            let from = source.join("resources/pet").join(key);
            let to = stage.join("resources/pet").join(key);
            copy_tree(&from, &to)?;
            fs::copy(from.with_extension("lps"), to.with_extension("lps"))
                .map_err(|_| "无法保留其他角色")?;
        }
        if !roles.iter().any(|r| r == role) {
            roles.push(role.into())
        }
    }
    let mut info = manifest(&stage).ok_or("桌宠安装包不完整")?;
    info["installed_characters"] = json!(roles.iter().map(|r| folder(r)).collect::<Vec<_>>());
    fs::write(stage.join("extension.json"), info.to_string()).map_err(|_| "无法写入扩展清单")?;
    replace(dir, &stage, false)
}

struct Instance {
    process: Child,
    rx: mpsc::Receiver<Value>,
    ready: bool,
    started: Instant,
    source: String,
    path: PathBuf,
    last: String,
    balance_scope: String,
    menu: String,
}
impl Instance {
    fn spawn(dir: &Path, role: &str, slot: usize) -> Result<Self> {
        let root = payload(dir);
        validate_path(&root)?;
        if !installed(&root).iter().any(|v| v == role) {
            return Err("请先安装桌宠角色".into());
        }
        let path = if slot == 0 {
            dir.join("vpet")
        } else {
            dir.join("vpet/instances").join(format!("{role}-{slot}"))
        };
        fs::create_dir_all(&path).map_err(|_| "桌宠数据目录不可用")?;
        let mut command = Command::new(root.join(HOST));
        command
            .current_dir(&root)
            .arg("--data-dir")
            .arg(&path)
            .arg("--parent-pid")
            .arg(std::process::id().to_string());
        if slot == 0 {
            // 主实例由布局选择角色，保留托盘菜单切换能力；仅额外实例固定角色和编号。
            let layout_path = path.join("layout.json");
            let mut layout =
                crate::providers::read(layout_path.clone(), 1048576).unwrap_or_else(|_| json!({}));
            if !layout.is_object() {
                layout = json!({})
            }
            if layout["character"] != role {
                layout["character"] = json!(role);
                let tmp = path.join("layout.json.tmp");
                fs::write(&tmp, layout.to_string())
                    .and_then(|_| fs::rename(tmp, layout_path))
                    .map_err(|_| "桌宠角色设置无法保存")?;
            }
        } else {
            command
                .arg("--character")
                .arg(role)
                .arg("--slot")
                .arg(slot.to_string());
        }
        let mut process = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|_| "无法启动桌宠")?;
        let mut output = BufReader::new(process.stdout.take().unwrap());
        let (tx, rx) = mpsc::sync_channel(32);
        thread::spawn(move || loop {
            let mut line = Vec::new();
            match output.by_ref().take(65537).read_until(b'\n', &mut line) {
                Ok(1..=65536) => {
                    if let Ok(value) = serde_json::from_slice(&line) {
                        if tx.send(value).is_err() {
                            break;
                        }
                    }
                }
                _ => break,
            }
        });
        let source = crate::providers::read(path.join("display-source.json"), 16384)
            .ok()
            .and_then(|v| v["source"].as_str().map(String::from))
            .unwrap_or_default();
        Ok(Self {
            process,
            rx,
            ready: false,
            started: Instant::now(),
            source,
            path,
            last: String::new(),
            balance_scope: String::new(),
            menu: String::new(),
        })
    }
    fn send(&mut self, message: &str) -> bool {
        self.process
            .stdin
            .as_mut()
            .is_some_and(|input| writeln!(input, "{message}").is_ok())
    }
    fn tick(&mut self, app: &AppHandle, config: &Config, slot: usize) -> bool {
        if !matches!(self.process.try_wait(), Ok(None))
            || (!self.ready && self.started.elapsed().as_secs() > 120)
        {
            return false;
        }
        let choices: Vec<_> = config
            .accounts
            .iter()
            .filter(|a| config.enabled(a))
            .collect();
        while let Ok(event) = self.rx.try_recv() {
            match event["event"].as_str().unwrap_or_default() {
                "ready" => self.ready = true,
                "error" => return false,
                "open_panel" => crate::show_panel(app.clone(), None),
                "open_settings" => crate::show_panel(app.clone(), Some("settings".into())),
                "quit" => app.exit(0),
                "select_source" => {
                    let Some(index) = event["source"]
                        .as_str()
                        .and_then(|v| v.strip_prefix('s'))
                        .and_then(|v| v.parse::<usize>().ok())
                    else {
                        continue;
                    };
                    self.source = if index == 0 {
                        String::new()
                    } else if let Some(a) = choices.get(index - 1) {
                        a.id.clone()
                    } else {
                        continue;
                    };
                    let _ = fs::write(
                        self.path.join("display-source.json"),
                        json!({"source":self.source}).to_string(),
                    );
                    self.last.clear();
                }
                action @ ("disable_pet" | "close_pet" | "add_pet_vpet" | "add_pet_whale"
                | "add_pet_bailong") => {
                    let store = app.state::<Shared>();
                    let _ = store.update(app, |state| {
                        let list = &mut state.prefs.pets;
                        if action == "disable_pet" {
                            list.clear()
                        } else if action == "close_pet" {
                            if slot < list.len() {
                                list.remove(slot);
                            }
                        } else if list.len() < 36 {
                            list.push(action.trim_start_matches("add_pet_").into())
                        }
                        Ok(())
                    });
                }
                _ => {}
            }
        }
        if !self.ready {
            return true;
        }
        let index = choices.iter().position(|a| a.id == self.source);
        let mut menu = vec![json!({"id":"s0","name":"跟随当前平台"})];
        for (i, a) in choices.iter().enumerate() {
            menu.push(json!({"id":format!("s{}",i+1),"name":if a.name.is_empty(){&a.provider}else{&a.name}}));
        }
        let menu=json!({"type":"display_sources","sources":menu,"selected":format!("s{}",index.map_or(0,|i|i+1))}).to_string();
        if self.menu != menu {
            if !self.send(&menu) {
                return false;
            }
            self.menu = menu;
        }
        let account = index.map(|i| choices[i]).or_else(|| {
            choices
                .iter()
                .copied()
                .find(|a| a.id == config.prefs.active)
        });
        let status = account.and_then(|a| {
            app.state::<SharedMonitor>()
                .status(&a.id)
                .filter(|s| s.revision == a.revision)
        });
        let scope = account
            .filter(|a| a.provider == "deepseek")
            .map(|a| a.revision.clone())
            .unwrap_or_default();
        let reset = self.balance_scope != scope;
        self.balance_scope = scope;
        let mut body = usage(
            account.map(|a| a.provider.as_str()).unwrap_or("TokenMeter"),
            status.as_ref(),
            config,
        );
        // 切换账号时余额差不能算作消费，通知宿主重新建立基数。
        if reset {
            if let Ok(mut value) = serde_json::from_str::<Value>(&body) {
                value["balance_reset"] = json!(true);
                body = value.to_string();
            }
        }
        if self.last != body {
            if !self.send(&body) {
                return false;
            }
            self.last = body;
        }
        true
    }
}
impl Drop for Instance {
    fn drop(&mut self) {
        // 先让宿主保存位置，仅在超时后终止当前实例自己创建的子进程。
        self.send(r#"{"type":"shutdown"}"#);
        self.process.stdin.take();
        for _ in 0..40 {
            if self.process.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
fn usage(provider: &str, status: Option<&Status>, config: &Config) -> String {
    let reading = status.and_then(|s| s.data.as_ref());
    let mut primary = "—".to_owned();
    let mut secondary = String::new();
    let mut warning = status.is_some_and(|s| !s.error.is_empty());
    let mut label = provider.to_owned();
    if let Some(r) = reading {
        if let Some(w) = r.windows.first() {
            label = format!("{provider} · {}", w.title);
            primary = format!("剩余 {:.0}%", w.remaining);
            if let Some(at) = w.reset.and_then(|t| chrono::DateTime::from_timestamp(t, 0)) {
                secondary = at
                    .with_timezone(&chrono::Local)
                    .format("%m-%d %H:%M 重置")
                    .to_string();
            }
            warning |= config.prefs.alerts
                && w.remaining <= config.prefs.threshold as f64
                && !crate::monitor::silent(
                    &config.prefs,
                    &chrono::Local::now().format("%H:%M").to_string(),
                );
        } else if let Some(b) = r.balance {
            primary = format!("{b:.2} {}", r.currency)
        }
    }
    // 只发允许展示的字段，禁止把账户对象、请求和凭据发送给扩展进程。
    let mut msg = json!({"type":"usage","provider":label,"primary":primary,"secondary":secondary,"warning":warning,
        "status":if status.is_some_and(|s|!s.error.is_empty()){"用量更新失败"}else if warning{"剩余额度不足"}else{""}});
    if let Some(r) = reading.filter(|_| provider == "deepseek") {
        if config.prefs.pricing.enabled {
            msg["pricing_peak"] = json!(config.prefs.pricing.peak(chrono::Utc::now()));
        }
        if let Some(b) = r.balance {
            msg["balance_amount"] = json!(b.to_string())
        }
        if let Some(n) = r.metrics.get("total_cost") {
            msg["total_cost_amount"] = json!(n.to_string())
        }
    }
    msg.to_string()
}
#[derive(Default)]
pub struct Hosts {
    running: Mutex<BTreeMap<(usize, String), Instance>>,
    busy: Mutex<()>,
    stopping: std::sync::atomic::AtomicBool,
}
pub type SharedHosts = Arc<Hosts>;
#[derive(Serialize)]
pub struct PetState {
    roles: Vec<String>,
    version: String,
    active: bool,
}
#[tauri::command]
pub fn pet_state(store: State<Shared>, hosts: State<SharedHosts>) -> PetState {
    let root = payload(&store.dir);
    PetState {
        roles: installed(&root),
        version: manifest(&root)
            .and_then(|v| v["version"].as_str().map(String::from))
            .unwrap_or_default(),
        active: hosts.running.lock().unwrap().values().any(|p| p.ready),
    }
}
#[tauri::command]
pub async fn change_pet(
    app: AppHandle,
    store: State<'_, Shared>,
    hosts: State<'_, SharedHosts>,
    role: String,
    remove: bool,
) -> Result<()> {
    let (store, hosts) = (store.inner().clone(), hosts.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = hosts.busy.try_lock().map_err(|_| "桌宠正在更新")?;
        hosts.running.lock().unwrap().clear();
        let _ = app.emit("pet_active", false);
        let preview = store.snapshot().prefs.pet_preview;
        change(&app, &store.dir, &role, remove, preview)?;
        if remove {
            store.update(&app, |config| {
                config.prefs.pets.retain(|r| r != &role);
                Ok(())
            })?
        }
        Ok(())
    })
    .await
    .map_err(|_| "操作失败")?
}
pub fn stop(app: &AppHandle) {
    let hosts = app.state::<SharedHosts>();
    hosts
        .stopping
        .store(true, std::sync::atomic::Ordering::SeqCst);
    hosts.running.lock().unwrap().clear();
    if let Some(workers) = app.try_state::<crate::settings::WorkerSignals>() {
        workers.notify();
    }
}
pub fn start(app: AppHandle) {
    thread::spawn(move || {
        let store = app.state::<Shared>();
        let hosts = app.state::<SharedHosts>();
        let root = payload(&store.dir);
        let backup = root.with_file_name(".vpet-previous");
        if !root.exists() && manifest(&backup).is_some() && validate_path(&backup).is_ok() {
            let _ = fs::rename(backup, &root);
        }
        // 桌宠线程此时还没启动宿主，不会删到正在显示的动画，也不占用窗口线程。
        cache::deduplicate(&store.dir, &hosts.stopping);
        let mut active = false;
        let mut failed = Vec::new();
        let (_, changes) = app.state::<crate::settings::WorkerSignals>().subscribe();
        let mut idle = false;
        loop {
            // 没有角色时等配置变化。安装占用期间仍按原节奏复查，避免漏掉一次唤醒。
            if idle {
                if changes.recv().is_err() {
                    return;
                }
                idle = false;
            } else {
                thread::sleep(Duration::from_millis(600));
            }
            let Ok(_lock) = hosts.busy.try_lock() else {
                active = false;
                continue;
            };
            let config = store.snapshot();
            let mut running = hosts.running.lock().unwrap();
            if hosts.stopping.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            idle = config.prefs.pets.is_empty();
            let closed_last = idle && !running.is_empty();
            let valid = |(slot, role): &(usize, String)| config.prefs.pets.get(*slot) == Some(role);
            running.retain(|key, _| valid(key));
            failed.retain(|k| valid(k));
            for (slot, role) in config.prefs.pets.iter().enumerate() {
                let key = (slot, role.clone());
                if failed.contains(&key) {
                    continue;
                }
                if !running.contains_key(&key) {
                    if let Ok(instance) = Instance::spawn(&store.dir, role, slot) {
                        running.insert(key.clone(), instance);
                    }
                }
                if !running
                    .get_mut(&key)
                    .is_some_and(|p| p.tick(&app, &config, slot))
                {
                    running.remove(&key);
                    failed.push(key);
                    let _ = app.emit("pet_error", "桌宠启动失败，请检查角色安装后重新启用");
                }
            }
            let visible = running.values().any(|p| p.ready);
            if visible != active {
                active = visible;
                let _ = app.emit("pet_active", active);
            }
            if closed_last {
                // 旧扩展仍会给每只桌宠单独生成图片，最后一只退出后再统一去重。
                drop(running);
                drop(_lock);
                cache::deduplicate(&store.dir, &hosts.stopping);
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "需先构建本地桌宠完整包和可用的 Windows 桌面"]
    fn packaged_host_roundtrip() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let info: Value =
            serde_json::from_str(include_str!("../../pet_host/extension.json")).unwrap();
        let name = format!(
            "TokenMeter-Pet-v{}-x64.zip",
            info["version"].as_str().unwrap()
        );
        let tmp = tempfile::tempdir().unwrap();
        let dest = payload(tmp.path());
        extract(&root.join("dist-pet").join(name), &dest).unwrap();
        assert_eq!(installed(&dest), ROLES);
        for (slot, role) in ROLES.into_iter().enumerate() {
            let mut instance = Instance::spawn(tmp.path(), role, slot).unwrap();
            let event = instance.rx.recv_timeout(Duration::from_secs(105)).unwrap();
            assert_eq!(event["event"], "ready", "{role} did not become ready");
            assert!(event["animations"].as_u64().is_some_and(|n| n > 0));
            assert!(instance.send(&usage("example", None, &Config::default())));
            assert!(instance.send(r#"{"type":"shutdown"}"#));
            for _ in 0..100 {
                if instance.process.try_wait().unwrap().is_some() {
                    break;
                }
                thread::sleep(Duration::from_millis(50))
            }
            assert!(instance
                .process
                .try_wait()
                .unwrap()
                .is_some_and(|status| status.success()));
            println!(
                "{role} ready, {} animations, clean shutdown",
                event["animations"]
            );
        }
    }
    #[test]
    fn message_excludes_source_identity() {
        let status = Status {
            revision: "sensitive-revision".into(),
            data: Some(crate::providers::Reading {
                balance: Some(18.),
                currency: "CNY".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let msg = usage("deepseek", Some(&status), &Config::default());
        assert!(!msg.contains("sensitive-revision"));
        assert!(msg.contains("18.00 CNY"))
    }
    #[test]
    fn rejects_parent_archive_path() {
        let tmp = tempfile::tempdir().unwrap();
        for (i, name) in [
            "../outside.txt",
            "nested/../../outside.txt",
            "asset:stream",
            "pet/info.lps",
            "动画/1.png",
        ]
        .into_iter()
        .enumerate()
        {
            let path = tmp.path().join(format!("{i}.zip"));
            let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            std::io::Write::write_all(&mut zip, b"fixture").unwrap();
            zip.finish().unwrap();
            let stage = tmp.path().join(format!("stage-{i}"));
            if i < 3 {
                assert!(extract(&path, &stage).is_err(), "{name}");
                assert!(!tmp.path().join("outside.txt").exists());
            } else {
                extract(&path, &stage).unwrap();
                assert_eq!(fs::read(stage.join(name)).unwrap(), b"fixture");
                assert!(extract(&path, &stage).is_err(), "重复文件不能覆盖已有资源");
            }
        }
    }
}
