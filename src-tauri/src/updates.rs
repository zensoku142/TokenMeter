//! 主程序和桌宠分别按 GitHub tag 查找发布物。下载地址和校验值仅由后端解析。
use crate::settings::Shared;
use reqwest::{blocking::Client, redirect::Policy};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};

const API: &str = "https://api.github.com/repos/zensoku142/TokenMeter/releases";
const RELEASES: &str = "https://github.com/zensoku142/TokenMeter/releases/download";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
static BUSY: Mutex<()> = Mutex::new(());
static CANCELLED: AtomicBool = AtomicBool::new(false);
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
pub struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: Option<String>,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Info {
    version: String,
    notes: String,
    size: u64,
    newer: bool,
    hash: String,
}
fn client() -> Result<Client> {
    crate::proxy::Setting::resolve()
        .apply(
            Client::builder()
                .user_agent("TokenMeter")
                .https_only(true)
                .connect_timeout(Duration::from_secs(6))
                .timeout(Duration::from_secs(180))
                .redirect(Policy::custom(|attempt| {
                    let url = attempt.url();
                    if attempt.previous().len() < 5
                        && url.scheme() == "https"
                        && matches!(
                            url.host_str(),
                            Some(
                                "release-assets.githubusercontent.com"
                                    | "objects.githubusercontent.com"
                                    | "github-releases.githubusercontent.com"
                            )
                        )
                    {
                        attempt.follow()
                    } else {
                        attempt.stop()
                    }
                })),
        )
        .build()
        .map_err(|_| "无法初始化下载服务".into())
}
fn latest(client: &Client, pet: bool, preview: bool) -> Result<Release> {
    let response = client
        .get(API)
        .query(&[("per_page", 100)])
        .timeout(Duration::from_secs(15))
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| "无法获取 GitHub 版本信息")?;
    let releases: Vec<Release> = crate::providers::limited_json(response, 8 * 1024 * 1024)
        .map_err(|_| "版本信息格式错误")?;
    select(releases, pet, preview).ok_or("没有可用版本".into())
}
fn select(releases: Vec<Release>, pet: bool, preview: bool) -> Option<Release> {
    releases
        .into_iter()
        .filter(|r| !r.draft && (!r.prerelease || preview))
        .filter_map(|r| {
            let version = r.version(pet)?;
            if !preview && !version.pre.is_empty() {
                return None;
            }
            Some((version, r))
        })
        .max_by(|a, b| a.0.cmp_precedence(&b.0))
        .map(|(_, r)| r)
}
fn checksum(list: &str, name: &str) -> Result<String> {
    let mut hashes = list.lines().filter_map(|line| {
        let (hash, path) = line.trim().split_once(char::is_whitespace)?;
        (path.trim_start().trim_start_matches('*') == name
            && hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some(hash)
    });
    match (hashes.next(), hashes.next()) {
        (Some(hash), None) => Ok(hash.to_ascii_lowercase()),
        _ => Err("校验清单缺少唯一的安装包摘要".into()),
    }
}
fn hash_file(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path).map_err(|_| "无法打开校验文件")?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest).map_err(|_| "无法校验文件")?;
    Ok(format!("{:x}", digest.finalize()))
}
fn installed_hash() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let receipt = fs::read_to_string(exe.parent()?.join(".tokenmeter-install-receipt")).ok()?;
    let mut lines = receipt.lines();
    if lines.next()? != VERSION {
        return None;
    }
    let hash = lines.next()?.to_lowercase();
    if !lines.next()?.eq_ignore_ascii_case(&hash_file(&exe).ok()?) {
        return None;
    }
    Some(hash)
}
impl Release {
    fn version(&self, pet: bool) -> Option<Version> {
        Version::parse(
            self.tag_name
                .strip_prefix(if pet { "pet-v" } else { "v" })?,
        )
        .ok()
    }
    fn asset(&self, name: &str) -> Result<&Asset> {
        self.assets
            .iter()
            .find(|a| a.name == name)
            .ok_or_else(|| format!("缺少发布附件 {name}"))
    }
    fn hash(&self, client: &Client, name: &str) -> Result<String> {
        if self.asset("SHA256SUMS.txt")?.size > 65536 {
            return Err("校验清单过大".into());
        }
        let mut text = String::new();
        client
            .get(format!("{RELEASES}/{}/SHA256SUMS.txt", self.tag_name))
            .timeout(Duration::from_secs(15))
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| "无法下载校验清单")?
            .take(65537)
            .read_to_string(&mut text)
            .map_err(|_| "无法读取校验清单")?;
        if text.len() > 65536 {
            return Err("校验清单过大".into());
        }
        let expected = checksum(&text, name)?;
        if let Some(digest) = self
            .asset(name)?
            .digest
            .as_deref()
            .and_then(|s| s.strip_prefix("sha256:"))
        {
            if !expected.eq_ignore_ascii_case(digest) {
                return Err("发布附件摘要不一致".into());
            }
        }
        Ok(expected)
    }
    fn info(&self, client: &Client) -> Result<Info> {
        let version = self.version(false).ok_or("主版本无效")?;
        let current = Version::parse(VERSION).map_err(|_| "本机版本无效")?;
        let name = format!("TokenMeter-Setup-v{version}-x64.exe");
        let size = self.asset(&name)?.size;
        let hash = self.hash(client, &name)?;
        let newer = version > current
            || version == current && installed_hash().is_some_and(|old| old != hash);
        Ok(Info {
            version: version.to_string(),
            notes: self
                .body
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(2500)
                .collect(),
            size,
            newer,
            hash,
        })
    }
    fn download(
        &self,
        client: &Client,
        app: &AppHandle,
        dir: &Path,
        name: &str,
        hash: &str,
    ) -> Result<PathBuf> {
        let size = self.asset(name)?.size;
        if size == 0 || size > 1024 * 1024 * 1024 {
            return Err("发布附件大小异常".into());
        }
        let mut res = client
            .get(format!("{RELEASES}/{}/{name}", self.tag_name))
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| "下载失败，请检查网络连接")?;
        fs::create_dir_all(dir).map_err(|_| "无法创建下载目录")?;
        let dest = dir.join(name);
        let part = dest.with_extension("part");
        let mut output = fs::File::create_new(&part).map_err(|_| "无法创建下载文件")?;
        let mut digest = Sha256::new();
        let mut received = 0;
        let mut buf = [0; 65536];
        let mut progress = 0;
        loop {
            if CANCELLED.load(Ordering::Relaxed) {
                return Err("已取消下载".into());
            }
            let n = res.read(&mut buf).map_err(|_| "下载中断")?;
            if n == 0 {
                break;
            }
            received += n as u64;
            if received > size {
                return Err("下载内容超出预期".into());
            }
            digest.update(&buf[..n]);
            output
                .write_all(&buf[..n])
                .map_err(|_| "写入失败，请检查磁盘空间")?;
            let pct = received * 100 / size;
            if pct > progress {
                progress = pct;
                let _ = app.emit_to("main", "download_progress", pct);
            }
        }
        drop(output);
        if received != size || format!("{:x}", digest.finalize()) != hash {
            return Err("下载文件未通过 SHA256 校验".into());
        }
        fs::rename(&part, &dest).map_err(|_| "无法完成下载")?;
        Ok(dest)
    }
}

fn cached_info(path: &Path, now: i64) -> Option<Info> {
    let bytes = fs::read(path).ok().filter(|v| v.len() < 65536)?;
    let (at, info): (i64, Info) = serde_json::from_slice(&bytes).ok()?;
    (now.checked_sub(at)
        .is_some_and(|age| (0..86400).contains(&age)))
    .then_some(info)
}

#[tauri::command]
pub async fn check_update(store: State<'_, Shared>, preview: bool, auto: bool) -> Result<Info> {
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 自动检查沿用 24 小时缓存，通道与当前安装包分别隔离。手动检查及安装前始终重新查询。
        let receipt = installed_hash()
            .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
            .unwrap_or_else(|| "dev".into());
        let path = dir.join(format!("update-v2-{VERSION}-{preview}-{receipt}.json"));
        let now = chrono::Utc::now().timestamp();
        if auto {
            if let Some(info) = cached_info(&path, now) {
                return Ok(info);
            }
        }
        let client = client()?;
        let info = latest(&client, false, preview)?.info(&client)?;
        if let Ok(data) = serde_json::to_vec(&(now, &info)) {
            let _ = fs::write(path, data);
        }
        Ok(info)
    })
    .await
    .map_err(|_| "检查更新失败")?
}

#[tauri::command]
pub fn cancel_download() {
    CANCELLED.store(true, Ordering::Relaxed)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    store: State<'_, Shared>,
    version: String,
    hash: String,
) -> Result<()> {
    let root = store.dir.join("updates");
    let preview = store.snapshot().prefs.preview;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = BUSY.try_lock().map_err(|_| "另一项下载尚未完成")?;
        CANCELLED.store(false, Ordering::Relaxed);
        let client = client()?;
        // 下载前重新读取发布信息，绝不采信前端传入的路径或更换后的同名附件。
        let release = latest(&client, false, preview)?;
        let info = release.info(&client)?;
        if !info.newer || info.version != version || info.hash != hash {
            return Err("发布版本已变化，请重新检查".into());
        }
        let exe = std::env::current_exe().map_err(|_| "无法定位主程序")?;
        let target = exe.parent().ok_or("无法识别安装目录")?;
        if !target.join(".tokenmeter-install-receipt").is_file() {
            return Err("开发版请使用安装包更新".into());
        }
        fs::create_dir_all(&root).map_err(|_| "更新目录不可用")?;
        // 失败、中断及用户取消的下载均由临时目录回收，只有启动成功才保留安装包。
        let temp = tempfile::Builder::new()
            .prefix("v2-")
            .tempdir_in(root)
            .map_err(|_| "更新目录不可用")?;
        let dir = temp.path();
        let name = format!("TokenMeter-Setup-v{version}-x64.exe");
        let setup = release.download(&client, &app, dir, &name, &hash)?;
        if hash_file(&setup)? != hash {
            return Err("安装包校验失败".into());
        }
        Command::new(&setup)
            .args(["/SILENT", "/NORESTART", "/TOKENMETERUPDATE"])
            .arg(format!("/DIR={}", target.display()))
            .spawn()
            .map_err(|_| "安装程序无法启动")?;
        let _ = temp.keep();
        app.exit(0);
        Ok(())
    })
    .await
    .map_err(|_| "安装更新失败")?
}
pub fn pet_download(
    app: &AppHandle,
    dir: &Path,
    role: &str,
    preview: bool,
) -> Result<(PathBuf, Version)> {
    let _lock = BUSY.try_lock().map_err(|_| "另一项下载尚未完成")?;
    CANCELLED.store(false, Ordering::Relaxed);
    let client = client()?;
    let r = latest(&client, true, preview)?;
    let version = r.version(true).ok_or("桌宠版本无效")?;
    let name = format!("TokenMeter-Pet-{role}-v{version}-x64.zip");
    let hash = r.hash(&client, &name)?;
    Ok((r.download(&client, app, dir, &name, &hash)?, version))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn channels_do_not_mix_main_and_pet() {
        for pet in [false, true] {
            let prefix = if pet { "pet-v" } else { "v" };
            let other = if pet { "v" } else { "pet-v" };
            for preview in [false, true] {
                for rotate in 0..6 {
                    let mut items: Vec<Release> = serde_json::from_value(serde_json::json!([
                        {"tag_name":format!("{prefix}1.2.0"),"assets":[]},
                        {"tag_name":format!("{prefix}1.10.0"),"assets":[]},
                        {"tag_name":format!("{prefix}2.0.0-beta.1"),"assets":[]},
                        {"tag_name":format!("{prefix}2.1.0"),"assets":[],"prerelease":true},
                        {"tag_name":format!("{other}9.0.0"),"assets":[]},
                        {"tag_name":format!("{prefix}8.0.0"),"assets":[],"draft":true}
                    ]))
                    .unwrap();
                    items.rotate_left(rotate);
                    let expected = if preview { "2.1.0" } else { "1.10.0" };
                    assert_eq!(
                        select(items, pet, preview).unwrap().tag_name,
                        format!("{prefix}{expected}")
                    );
                }
            }
        }
    }
    #[test]
    fn automatic_update_cache_expires_and_rejects_clock_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("update.json");
        let info = Info {
            version: VERSION.into(),
            newer: false,
            size: 1,
            notes: String::new(),
            hash: "a".repeat(64),
        };
        fs::write(&path, serde_json::to_vec(&(100, &info)).unwrap()).unwrap();
        for elapsed in [i64::MIN, -1, 0, 1, 86_399, 86_400, 86_401, i64::MAX - 100] {
            assert_eq!(
                cached_info(&path, 100 + elapsed).is_some(),
                (0..86_400).contains(&elapsed)
            );
        }
    }
    #[test]
    fn ambiguous_checksum_is_rejected() {
        let hash = "aB".repeat(32);
        for sep in [" ", " *", "\t", "  *"] {
            let line = format!("{hash}{sep}test.exe\r\n");
            for copies in 0..=4 {
                let list = format!(
                    "{hash} other.exe\n{}{} test.exe\n",
                    line.repeat(copies),
                    &hash[..63]
                );
                assert_eq!(
                    checksum(&list, "test.exe").ok(),
                    (copies == 1).then(|| hash.to_lowercase())
                );
                assert!(checksum(&list, "t.exe").is_err());
            }
        }
    }
}
