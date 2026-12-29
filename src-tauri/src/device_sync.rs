//! 每个进程只运行一个同步队列。切换服务、删除本机和定时上传串行，旧任务不会覆盖新连接。
mod hub;
pub(crate) mod protocol;
#[cfg(test)]
mod tests;

use crate::{history, settings, usage::report, vault};
use chrono::{Local, SubsecRound, Utc};
use hub::Hub;
use protocol::Peer;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::{mpsc, Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const INTERVAL: Duration = Duration::from_secs(60);
const STORAGE: &str = "无法读写同步设置";
const MISSING: &str = "无法读取同步密钥，请重新连接";
const BUSY: &str = "正在同步，请稍后再试";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Serialize, Deserialize)]
struct Profile {
    id: String,
    name: String,
    address: String,
    allow_http: bool,
    models: bool,
    credential: String,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            id: format!("tm-{}", uuid::Uuid::new_v4().simple()),
            name: if cfg!(windows) { "Windows" } else { "Mac" }.into(),
            address: String::new(),
            allow_http: false,
            models: false,
            credential: String::new(),
        }
    }
}

impl Profile {
    fn enabled(&self) -> bool {
        !self.address.is_empty()
    }

    // 配置里只有随机版本号。即便数据目录被搬走或地址被手工改写，也不能复用旧服务的密钥。
    fn key(&self) -> String {
        let scope = format!("{}\0{}\0{}", self.id, self.address, self.credential);
        format!("V2_SYNC_{:x}", Sha256::digest(scope.as_bytes()))
    }

    fn connect(&self) -> Result<Hub> {
        Hub::new(self, vault::read(&self.key()).ok_or(MISSING)?)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Published {
    at: chrono::DateTime<Utc>,
    day: chrono::NaiveDate,
    snapshot_id: u64,
    digest: [u8; 32],
}

#[derive(Default, Clone)]
struct StateData {
    profile: Profile,
    peers: Arc<Vec<Peer>>,
    excluded: Arc<Vec<(String, String)>>,
    last_sync: Option<i64>,
    // 仅本次运行内复用成功应答，重启或手动刷新均完整校验。
    published: Option<Published>,
    busy: bool,
    error: &'static str,
}

// 复用数据目录迁移的数据库。只缓存经过白名单解析的日统计，断网重启也能显示上次成功结果。
impl StateData {
    fn load(dir: &Path) -> Result<Self> {
        if !dir.join("monitor-v2.db").exists() {
            return Ok(Self::default());
        }
        let db = rusqlite::Connection::open_with_flags(
            dir.join("monitor-v2.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|_| STORAGE)?;
        if !db.table_exists(None, "device_sync").map_err(|_| STORAGE)? {
            return Ok(Self::default());
        }
        let row = db
            .query_row(
                "SELECT profile, last_sync, CASE WHEN length(peers)<=16777216 THEN peers END
                 FROM device_sync WHERE id=1 AND length(profile)<4096",
                [],
                |row| {
                    Ok((
                        row.get::<_, Vec<u8>>(0)?,
                        row.get(1)?,
                        row.get::<_, Option<Vec<u8>>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| STORAGE)?;
        let Some((profile, last_sync, peers)) = row else {
            return Err(STORAGE);
        };
        let profile: Profile = serde_json::from_slice(&profile).map_err(|_| STORAGE)?;
        if profile
            .id
            .strip_prefix("tm-")
            .is_none_or(|id| uuid::Uuid::parse_str(id).is_err())
            || profile.enabled()
                && hub::address(&profile.address, profile.allow_http)? != profile.address
        {
            return Err(STORAGE);
        }
        // 远端缓存异常时保留配对与本机 ID。下一轮重新拉取，避免同一设备被重复注册。
        let peers = peers.and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Ok(Self {
            excluded: Arc::new(if profile.enabled() {
                exclusions(dir).map_err(|_| STORAGE)?
            } else {
                Vec::new()
            }),
            profile,
            last_sync: if peers.is_some() { last_sync } else { None },
            published: None,
            peers: peers.unwrap_or_default(),
            busy: false,
            error: "",
        })
    }

    fn persist(&self, dir: &Path) -> Result<()> {
        let db = history::open(dir).map_err(|_| STORAGE)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS device_sync(
                id INTEGER PRIMARY KEY CHECK(id=1), profile BLOB NOT NULL, last_sync INTEGER, peers BLOB NOT NULL
            )",
        ).map_err(|_| STORAGE)?;
        let peers = serde_json::to_vec(&self.peers).map_err(|_| STORAGE)?;
        if peers.len() > 16 * 1024 * 1024 {
            return Err(protocol::TOO_LARGE);
        }
        db.execute(
            "INSERT OR REPLACE INTO device_sync VALUES(1,?1,?2,?3)",
            params![
                serde_json::to_vec(&self.profile).map_err(|_| STORAGE)?,
                self.last_sync,
                peers
            ],
        )
        .map_err(|_| STORAGE)?;
        Ok(())
    }

    fn configure(&mut self, dir: &Path, input: Connect) -> Result<()> {
        let name = input.name.trim();
        if name.is_empty() || name != crate::tasks::activity::clean(name, 48) {
            return Err("请填写 1 至 48 个字符的设备名称");
        }
        let address = hub::address(&input.address, input.allow_http)?;
        let secret = input.secret.trim();
        let reuse = secret.is_empty() && self.profile.address == address;
        let profile = Profile {
            id: self.profile.id.clone(),
            address,
            name: name.into(),
            models: input.models,
            allow_http: input.allow_http,
            credential: if reuse {
                self.profile.credential.clone()
            } else {
                uuid::Uuid::new_v4().simple().to_string()
            },
        };
        let client = if reuse {
            profile.connect()?
        } else {
            Hub::new(&profile, secret.into())?
        };
        client.check()?;
        // 先验证认证和回包，再替换原有连接。验证期间不会向新地址上传本机统计。
        let peers = Arc::new(client.read()?.peers(&profile.id)?);
        let next = Self {
            profile,
            peers,
            excluded: Arc::new(exclusions(dir).map_err(|_| STORAGE)?),
            ..Default::default()
        };
        if !reuse {
            vault::write(&next.profile.key(), secret).map_err(|_| "无法保存同步密钥")?;
        }
        if let Err(e) = next.persist(dir) {
            if !reuse {
                vault::delete(&next.profile.key());
            }
            return Err(e);
        }
        if self.profile.enabled() && !reuse {
            vault::delete(&self.profile.key());
        }
        *self = next;
        Ok(())
    }

    fn disconnect(&mut self, dir: &Path, remove: bool) -> Result<()> {
        if !self.profile.enabled() {
            return Ok(());
        }
        if remove {
            self.profile.connect()?.remove(&self.profile.id)?;
        }
        // 重连保留原本机 ID，避免断开几次就多出几台设备。
        let next = Self {
            profile: Profile {
                id: self.profile.id.clone(),
                name: self.profile.name.clone(),
                ..Default::default()
            },
            ..Default::default()
        };
        next.persist(dir)?;
        vault::delete(&self.profile.key());
        *self = next;
        Ok(())
    }

    // 上次成功时间由设置页单独订阅。只在可见数据、错误或远端在线状态改变时刷新用量。
    fn usage_changed(&self, previous: &Self) -> bool {
        let key = |s: &Self| s.published.map(|p| (p.snapshot_id, p.day));
        let stale = |s: &Self, peer: &Peer| {
            s.last_sync
                .is_some_and(|at| at - peer.updated_at.timestamp() > 600)
        };
        self.error != previous.error
            || self.excluded != previous.excluded
            || self.peers != previous.peers
            || key(self) != key(previous)
            || self
                .peers
                .iter()
                .any(|peer| stale(self, peer) != stale(previous, peer))
    }

    fn exchange(
        &mut self,
        store: &settings::Shared,
        scanner: &report::SharedScanner,
        force: bool,
    ) -> Result<()> {
        let hub = self.profile.connect()?;
        self.sync_with(&hub, store, scanner, force)
    }

    fn sync_with(
        &mut self,
        hub: &Hub,
        store: &settings::Shared,
        scanner: &report::SharedScanner,
        force: bool,
    ) -> Result<()> {
        let response = hub.read();
        let excluded = exclusions(&store.dir).map_err(|_| STORAGE)?;
        if *self.excluded != excluded {
            // 离线时也立即更新排除范围，下次联网必须替换之前的发布。
            self.excluded = Arc::new(excluded);
            self.published = None;
        }
        let devices = response?;
        // 仍拉取其他设备。跨日、手动刷新、Hub 丢失快照或五分钟续报都需重新生成日表。
        let check = Local::now();
        let live = self.published.filter(|p| {
            !force
                && p.day == check.date_naive()
                && (0..300).contains(&(check.timestamp() - p.at.timestamp()))
                && devices.has_snapshot(&self.profile.id, p.at)
        });
        let (snapshot_id, days) = tauri::async_runtime::block_on(report::sync_days(
            scanner.clone(),
            store.clone(),
            force,
            self.profile.models,
            live.map(|p| p.snapshot_id),
        ))
        .map_err(|_| "本机采集不完整，已保留上次同步数据")?;
        let excluded = &self.excluded;
        // Hub 和 WebView 使用毫秒时间，统一精度以便读回时识别自己的发布。
        let now = Local::now().trunc_subsecs(3);
        let peers = devices.peers(&self.profile.id)?;
        let mut published = live;
        if let Some(days) = days {
            let mut hash = Sha256::new();
            serde_json::to_writer(&mut hash, &(now.date_naive(), excluded, &days))
                .map_err(|_| protocol::INVALID)?;
            let digest: [u8; 32] = hash.finalize().into();
            // 新增上下文可能只影响本机会话，不必重复上传未变的日统计。
            if let Some(p) = published.as_mut().filter(|p| p.digest == digest) {
                p.snapshot_id = snapshot_id;
            } else {
                let body = protocol::payload(&self.profile, days, now, excluded)?;
                hub.upload(&self.profile.id, body)?;
                published = Some(Published {
                    at: now.with_timezone(&Utc),
                    day: now.date_naive(),
                    snapshot_id,
                    digest,
                });
            }
        }
        let next = Self {
            profile: self.profile.clone(),
            peers: Arc::new(peers),
            excluded: self.excluded.clone(),
            last_sync: Some(now.timestamp()),
            published,
            busy: false,
            error: "",
        };
        // 未变化的多设备快照可达数 MiB，空闲轮询只更新内存中的成功时间。
        if published.map(|p| p.at) != self.published.map(|p| p.at) || self.peers != next.peers {
            next.persist(&store.dir)?;
        }
        *self = next;
        Ok(())
    }
}

fn exclusions(dir: &Path) -> rusqlite::Result<Vec<(String, String)>> {
    let db = history::open(dir)?;
    let mut q = db.prepare("SELECT start,end FROM history_exclusions")?;
    let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

#[derive(Serialize)]
pub(crate) struct Feed {
    name: String,
    peers: Arc<Vec<Peer>>,
    excluded: Arc<Vec<(String, String)>>,
    last_sync: Option<i64>,
    error: &'static str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Connect {
    address: String,
    name: String,
    secret: String,
    allow_http: bool,
    models: bool,
}

enum Action {
    Configure(Connect),
    Sync,
    Disconnect(bool),
}
type Job = (Action, tauri::async_runtime::Sender<Result<()>>);

#[derive(Default)]
pub(crate) struct Service {
    state: Mutex<StateData>,
    jobs: OnceLock<mpsc::SyncSender<Job>>,
}

impl Service {
    pub(crate) fn feed(&self) -> Option<Feed> {
        let data = self.state.lock().ok()?;
        data.profile.enabled().then(|| Feed {
            name: data.profile.name.clone(),
            peers: data.peers.clone(),
            excluded: data.excluded.clone(),
            last_sync: data.last_sync,
            error: data.error,
        })
    }

    #[cfg(windows)]
    pub(crate) fn history_changed(&self) {
        if self.state.lock().is_ok_and(|data| data.profile.enabled()) {
            // 清除与上传有交集时，让队列在本轮结束后补发排除后的完整快照。
            let (send, _) = tauri::async_runtime::channel(1);
            if let Some(jobs) = self.jobs.get() {
                let _ = jobs.try_send((Action::Sync, send));
            }
        }
    }

    async fn submit(&self, action: Action) -> Result<()> {
        let (send, mut receive) = tauri::async_runtime::channel(1);
        self.jobs
            .get()
            .ok_or(BUSY)?
            .try_send((action, send))
            .map_err(|_| BUSY)?;
        receive.recv().await.ok_or(BUSY)?
    }
}

#[tauri::command]
pub(crate) fn sync_status(service: State<Service>) -> Result<serde_json::Value> {
    let data = service.state.lock().map_err(|_| BUSY)?;
    let p = &data.profile;
    let devices = data.peers.iter().map(|peer| serde_json::json!({
        "id":peer.device_id,"name":peer.hostname,"platform":peer.platform,"updated_at":peer.updated_at,
    })).collect::<Vec<_>>();
    Ok(serde_json::json!({
        "enabled":p.enabled(),"address":p.address,"name":p.name,"allow_http":p.allow_http,
        "models":p.models,"busy":data.busy,"last_sync":data.last_sync,"error":data.error,"devices":devices,
    }))
}

#[tauri::command]
pub(crate) async fn sync_configure(service: State<'_, Service>, input: Connect) -> Result<()> {
    service.submit(Action::Configure(input)).await
}
#[tauri::command]
pub(crate) async fn sync_disconnect(
    service: State<'_, Service>,
    remove_remote: bool,
) -> Result<()> {
    service.submit(Action::Disconnect(remove_remote)).await
}
#[tauri::command]
pub(crate) async fn sync_now(service: State<'_, Service>) -> Result<()> {
    service.submit(Action::Sync).await
}

pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    let store = app.state::<settings::Shared>().inner().clone();
    let scanner = app.state::<report::SharedScanner>().inner().clone();
    let service = app.state::<Service>();
    let (sender, receiver) = mpsc::sync_channel::<Job>(1);
    if service.jobs.set(sender).is_err() {
        return;
    }
    let mut data = StateData::load(&store.dir).unwrap_or_else(|error| StateData {
        error,
        ..Default::default()
    });
    *service.state.lock().unwrap() = data.clone();
    std::thread::spawn(move || {
        let service = app.state::<Service>();
        let mut interval = Duration::ZERO;
        loop {
            // 未启用时阻塞在命令通道，不轮询、不读凭据、不访问网络。
            let job = if data.profile.enabled() {
                match receiver.recv_timeout(interval) {
                    Ok(job) => Some(job),
                    Err(mpsc::RecvTimeoutError::Timeout) => None,
                    Err(_) => break,
                }
            } else {
                let Ok(job) = receiver.recv() else { break };
                Some(job)
            };
            interval = INTERVAL;
            service.state.lock().unwrap().busy = true;
            let _ = app.emit("sync-status-changed", ());
            let (action, reply) = match job {
                Some((action, reply)) => (action, Some(reply)),
                None => (Action::Sync, None),
            };
            let previous = data.clone();
            let manual = reply.is_some();
            let result = match action {
                Action::Configure(input) => data
                    .configure(&store.dir, input)
                    .map(|()| interval = Duration::ZERO),
                Action::Disconnect(remove) => data.disconnect(&store.dir, remove),
                Action::Sync if !data.profile.enabled() => Err("尚未连接同步服务"),
                Action::Sync => {
                    let result = data.exchange(&store, &scanner, reply.is_some());
                    data.error = result.err().unwrap_or_default();
                    result
                }
            };
            *service.state.lock().unwrap() = data.clone();
            let _ = app.emit("sync-status-changed", ());
            if manual || data.usage_changed(&previous) {
                let _ = app.emit_to(crate::dashboard::LABEL, "sync-usage", ());
                let _ = app.emit_to("main", "sync-usage", ());
            }
            if let Some(reply) = reply {
                let _ = reply.blocking_send(result);
            }
        }
    });
}
