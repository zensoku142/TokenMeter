//! Token Monitor v0.111.0 的独立 CLI。只信任固定资产和受控的本机目录。
use super::*;
use sha2::{Digest, Sha256};
#[cfg(windows)]
use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
use std::{
    process::{Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};
use tempfile::TempDir;

#[path = "sqlite_snapshot.rs"]
mod sqlite_snapshot;

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "采集结果不完整";
const UNAVAILABLE: &str = "采集工具不可用";
const LIMIT: u64 = 64 * 1024 * 1024;
const TOO_LARGE: &str = "采集结果过大";
// 固定版支持一次解析多个窗口。512 个单日参数约占 1.9 万字符，保留 Windows 命令行余量。
const WINDOW_BATCH: usize = 512;

pub(super) fn project_key(dir: &str) -> String {
    if !Path::new(dir).is_absolute() {
        return String::new();
    }
    let dir = dir
        .trim_end_matches(['/', '\\'])
        .replace('\\', "/")
        .to_lowercase();
    format!("{:x}", Sha256::digest(dir.as_bytes()))
}

pub(super) fn session_key(client: &str, session: &str) -> String {
    if session.is_empty() {
        return String::new();
    }
    format!("{:x}", session_digest(client, session))
}

pub(super) fn session_digest(client: &str, session: &str) -> sha2::digest::Output<Sha256> {
    // Codex CLI 的键是 rollout 文件名，本机明细使用 session_meta.id。
    let id = if client == "codex" && session.starts_with("rollout-") {
        session
            .get(session.len().saturating_sub(36)..)
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
            .unwrap_or(session)
    } else {
        session
    };
    Sha256::new()
        .chain_update(client)
        .chain_update([0])
        .chain_update(id)
        .finalize()
}

#[cfg(windows)]
const SHA256: &str = include_str!("../../../third_party/tokscale/sha256");
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const SHA256: &str = include_str!("../../../third_party/tokscale/sha256-darwin-arm64");
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const SHA256: &str = include_str!("../../../third_party/tokscale/sha256-darwin-x64");

#[cfg(target_os = "macos")]
pub(super) fn binary() -> Result<PathBuf> {
    if cfg!(any(debug_assertions, test)) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/tokscale/tokscale"));
    }
    let exe = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
    Ok(exe
        .parent()
        .and_then(Path::parent)
        .ok_or(UNAVAILABLE)?
        .join("Resources/tokscale"))
}

#[cfg(windows)]
pub(super) fn binary() -> Result<PathBuf> {
    if !cfg!(target_arch = "x86_64") {
        return Err(UNAVAILABLE);
    }
    if cfg!(any(debug_assertions, test)) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/tokscale/tokscale.exe"));
    }
    Ok(std::env::current_exe()
        .map_err(|_| UNAVAILABLE)?
        .with_file_name("tokscale.exe"))
}

pub(super) struct Verified {
    path: PathBuf,
    // Windows 在校验到子进程退出期间禁止替换或写入。Mac 复用前核对文件身份。
    _file: File,
}

impl Verified {
    fn open(path: PathBuf) -> Result<Self> {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        options.share_mode(1);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
        let mut file = options.open(&path).map_err(|_| UNAVAILABLE)?;
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(|_| UNAVAILABLE)?;
        if format!("{:x}", hash.finalize()) != SHA256.trim() {
            return Err("采集工具校验失败");
        }
        Ok(Self { path, _file: file })
    }
}

fn output(mut cmd: Command, current: &dyn Fn() -> bool, timeout: Duration) -> Result<Vec<u8>> {
    if !current() {
        return Err("采集已取消");
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let pipe = child.stdout.take().unwrap();
    // 同步排空管道，避免大报表写满管道后与等待退出的线程互锁。
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.take(LIMIT + 1).read_to_end(&mut bytes).map(|_| bytes)
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => break Ok(()),
            Ok(Some(_)) | Err(_) => break Err("采集工具异常退出"),
            Ok(None) if !current() => break Err("采集已取消"),
            Ok(None) if start.elapsed() >= timeout => break Err("采集超时"),
            Ok(None) => std::thread::sleep(Duration::from_millis(15)),
        }
    };
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let data = reader.join().map_err(|_| INVALID)?.map_err(|_| INVALID)?;
    // 超限会关闭管道，CLI 也可能因此以非零状态退出。先识别超限，供窗口查询缩小批次。
    if data.len() as u64 > LIMIT {
        return Err(TOO_LARGE);
    }
    status?;
    Ok(data)
}

#[derive(Deserialize)]
struct Graph {
    summary: Summary,
    contributions: Vec<Day>,
}
#[derive(Deserialize)]
struct Summary {
    #[serde(rename = "totalTokens")]
    total: u64,
}
#[derive(Deserialize)]
struct Day {
    date: String,
    totals: Counts,
    #[serde(rename = "activeTimeMs", alias = "active_time_ms")]
    active_ms: Option<u64>,
}
#[derive(Deserialize)]
struct Counts {
    tokens: u64,
    messages: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Windows {
    schema_version: u32,
    windows: BTreeMap<String, Window>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    group_by: String,
    entries: Vec<Entry>,
    #[serde(default)]
    sessions: Vec<Session>,
    #[serde(default, deserialize_with = "workspace_paths")]
    workspaces: HashMap<String, String>,
    total_messages: usize,
    total_input: u64,
    total_output: u64,
    total_cache_read: u64,
    total_cache_write: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    client: String,
    session_id: String,
    #[serde(default)]
    last_active_ms: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    workspace_key: String,
    path: Option<String>,
}
// Claude 文件回退和窗口分组共用同一份目录索引，避免逐条遍历工作区列表。
fn workspace_paths<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<HashMap<String, String>, D::Error> {
    Ok(Vec::<Workspace>::deserialize(input)?
        .into_iter()
        .filter_map(|w| Some((w.workspace_key, w.path?)))
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    cost: Option<f64>,
    client: String,
    session_id: Option<String>,
    workspace_key: Option<String>,
    model: String,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    reasoning: u64,
    message_count: usize,
    performance: Option<Performance>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Performance {
    total_duration_ms: i64,
    #[serde(default)]
    timed_tokens: u64,
    #[serde(default)]
    sample_count: usize,
    timed_output_tokens: u64,
    timed_reasoning_tokens: u64,
}

#[derive(Clone, Default)]
pub(super) struct Snapshot {
    verified: OnceLock<Result<Arc<Verified>>>,
    pub prices: pricing::Prices,
    pub finished: Option<Instant>,
    // 只有整批来源都命中原清单、且回退状态相同时，才允许保留上次的查询结果。
    pub unchanged: bool,
    pub zone: String,
    pub sources: BTreeMap<String, Arc<SourceData>>,
    pub fallback: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    pub files: usize,
}
// 完整扫描和测速会写同一份 CLI 缓存。持有目录直到最后一个使用者结束，按目录串行。
struct CliHome {
    dir: TempDir,
    busy: std::sync::Mutex<()>,
}

#[derive(Clone)]
pub(super) struct SourceData {
    home: Arc<CliHome>,
    roots: Vec<PathBuf>,
    pub(super) stamps: BTreeMap<PathBuf, (u64, SystemTime)>,
    claude_tails: HashMap<PathBuf, [u8; 32]>,
    // 全部采集批次都按 YYYY-MM-DD 升序追加，报表按这个顺序二分日期边界。
    pub groups: Vec<Group>,
    pub activity: BTreeMap<String, (usize, Option<u64>)>,
}
#[derive(Clone)]
pub(super) struct Group {
    pub cli_cost: Option<f64>,
    pub day: String,
    pub project: String,
    pub project_key: String,
    pub session: String,
    pub model: String,
    pub stats: report::Totals,
    pub rate_key: Option<String>,
    pub last_active_ms: i64,
    pub timed_tokens: u64,
    pub timed_ms: i64,
    pub samples: usize,
}

const GROUP_BY: &str = "client,workspace,session,model";

impl Window {
    fn groups(
        self,
        client: &str,
        day: &str,
        expected: Option<&Counts>,
        paths: &HashMap<String, String>,
    ) -> Result<Vec<Group>> {
        if self.group_by != GROUP_BY
            || expected.is_some_and(|counts| self.total_messages != counts.messages)
        {
            return Err(INVALID);
        }
        let sessions: HashMap<_, _> = self
            .sessions
            .into_iter()
            .filter(|s| s.client == client)
            .map(|s| {
                let provider = if client == "antigravity-cli" {
                    "antigravity"
                } else {
                    client
                };
                let key = session_key(provider, &s.session_id);
                (s.session_id, (key, s.last_active_ms))
            })
            .collect();
        let mut groups = Vec::new();
        let mut sums = [0u64; 6];
        for e in self.entries {
            if e.client != client || e.message_count == 0 || Path::new(&e.model).is_absolute() {
                return Err(INVALID);
            }
            for (sum, n) in sums.iter_mut().zip([
                e.input,
                e.output,
                e.cache_read,
                e.cache_write,
                e.reasoning,
                e.message_count as u64,
            ]) {
                *sum = sum.checked_add(n).filter(|n| *n < 1 << 53).ok_or(INVALID)?;
            }
            let id = e.session_id.as_deref().unwrap_or_default();
            let key = e.workspace_key.as_deref().unwrap_or_default();
            let dir = self
                .workspaces
                .get(key)
                .map(String::as_str)
                .filter(|d| Path::new(d).is_absolute())
                .or_else(|| Path::new(key).is_absolute().then_some(key))
                .filter(|dir| client != "workbuddy" || workbuddy::workspace(dir).is_some())
                .or_else(|| paths.get(id).map(String::as_str))
                .unwrap_or_default();
            let project_key = project_key(dir);
            // 仅文件名或数据库名无法证明会话身份，未知项仍计入平台小计。
            let (mut session, last_active_ms) = sessions.get(id).cloned().unwrap_or_default();
            // Gemini 的文件键只在本机匹配同一组计时差分。
            let rate_key = (client == "gemini").then(|| std::mem::take(&mut session));
            let input = e.input + e.cache_read + e.cache_write;
            let output = e.output + e.reasoning;
            let mut stats = report::Totals {
                calls: e.message_count,
                input,
                output,
                read: e.cache_read,
                write: e.cache_write,
                total: input + output,
                reasoning: Some(e.reasoning),
                ..Default::default()
            };
            let mut timed_tokens = 0;
            let mut timed_ms = 0;
            let mut samples = 0;
            if let Some(t) = e.performance.filter(|p| p.total_duration_ms > 0) {
                timed_tokens = t.timed_tokens;
                timed_ms = t.total_duration_ms;
                samples = t.sample_count;
                stats.timed_output = t
                    .timed_output_tokens
                    .checked_add(t.timed_reasoning_tokens)
                    .filter(|v| *v <= output)
                    .ok_or(INVALID)?;
                if stats.timed_output > 0 {
                    stats.duration = t.total_duration_ms
                }
            }
            groups.push(Group {
                cli_cost: e.cost,
                day: day.to_owned(),
                project: project(dir),
                project_key,
                session,
                model: safe_model(e.model),
                stats,
                rate_key,
                last_active_ms,
                timed_tokens,
                timed_ms,
                samples,
            });
        }
        if sums[..4]
            != [
                self.total_input,
                self.total_output,
                self.total_cache_read,
                self.total_cache_write,
            ]
            || expected.is_some_and(|counts| sums[..5].iter().sum::<u64>() != counts.tokens)
            || sums[5] != self.total_messages as u64
        {
            return Err(INVALID);
        }
        Ok(groups)
    }
}

fn inventory(client: &str, dirs: &[PathBuf]) -> Result<BTreeMap<PathBuf, (u64, SystemTime)>> {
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
pub(super) fn boundary(file: &mut File, size: u64) -> std::io::Result<[u8; 32]> {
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

fn fingerprint(path: &Path, size: u64) -> Result<[u8; 32]> {
    let (mut file, _) = open_log(path)?;
    boundary(&mut file, size).map_err(|_| "日志文件不可读")
}

impl SourceData {
    fn prepare(
        client: &str,
        roots: Vec<PathBuf>,
        stamps: BTreeMap<PathBuf, (u64, SystemTime)>,
        previous: Option<Arc<Self>>,
    ) -> Result<Self> {
        let mut claude_tails = HashMap::new();
        if client == "claude" {
            for (p, v) in &stamps {
                let prior = previous
                    .as_ref()
                    .filter(|s| s.stamps.get(p) == Some(v))
                    .and_then(|s| s.claude_tails.get(p));
                claude_tails.insert(
                    p.clone(),
                    match prior {
                        Some(t) => *t,
                        None => fingerprint(p, v.0)?,
                    },
                );
            }
        }
        // 只保留本次应用运行中的缓存。删除、缩短或改写时不能带回 Claude 的已删除历史。
        let home = if let Some(old) = previous.filter(|s| {
            s.roots == roots
                && s.stamps.iter().all(|(p, v)| {
                    stamps.get(p).is_some_and(|n| {
                        n == v
                            || (n.0 > v.0
                                && (client != "claude"
                                    || fingerprint(p, v.0).ok().as_ref() == s.claude_tails.get(p)))
                    })
                })
        }) {
            old.home.clone()
        } else {
            let dir = tempfile::tempdir().map_err(|_| "缓存目录不可用")?;
            // 隔离的 --home 只列用户所选根，不发现其他工具或默认账户。
            if client != "workbuddy" && !sqlite_snapshot::database_dir(client, 0) {
                write_settings(
                    dir.path(),
                    serde_json::json!({"extraScanPaths":{(client):roots}}),
                )?;
            }
            Arc::new(CliHome {
                dir,
                busy: Default::default(),
            })
        };
        Ok(Self {
            home,
            roots,
            stamps,
            claude_tails,
            groups: Vec::new(),
            activity: BTreeMap::new(),
        })
    }

    fn command(
        &self,
        exe: &Verified,
        client: &str,
        zone: &str,
        graph: bool,
        home: &Path,
    ) -> Command {
        let mut cmd = Command::new(&exe.path);
        cmd.current_dir(home).env_clear();
        for key in [
            "SystemRoot",
            "WINDIR",
            "SystemDrive",
            "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE",
        ] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        for key in [
            "HOME",
            "USERPROFILE",
            "TEMP",
            "TMP",
            "LOCALAPPDATA",
            "APPDATA",
        ] {
            cmd.env(key, home);
        }
        cmd.env("TOKSCALE_CONFIG_DIR", self.home.dir.path().join("config"))
            .env("TOKSCALE_CURSOR_SKIP_DESKTOP_IMPORT", "1")
            .env("TOKSCALE_PRICING_CACHE_ONLY", "1")
            .arg("--offline");
        if graph {
            cmd.arg("graph");
        } else {
            cmd.args(["--json", "--group-by", GROUP_BY]);
        }
        cmd.arg("--home").arg(home).args([
            "--bucket-timezone",
            zone,
            "--client",
            client,
            "--no-spinner",
        ]);
        cmd
    }

    // 只有本机来源发生变动时才读取今天的计时窗口。复用同一隔离目录和定制版缓存，
    // 不覆盖用于分页、导出和仪表盘历史范围的完整快照。
    pub(super) fn rate_window(
        &self,
        verified: &mut Option<Verified>,
        client: &str,
        zone: &str,
        today: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Vec<Group>> {
        // 保留校验时的只读独占写锁，避免每次增量都重新散列整个 CLI。隐藏后随监听释放。
        let exe = match verified {
            Some(exe) => exe,
            None => verified.insert(Verified::open(binary()?)?),
        };
        let _lease = self.home.busy.lock().map_err(|_| UNAVAILABLE)?;
        if !current() {
            return Err("采集已取消");
        }
        let mirror = sqlite_snapshot::stage(client, &self.roots, None)?;
        let home = mirror.as_ref().map_or(self.home.dir.path(), TempDir::path);
        let mut cmd = self.command(exe, client, zone, false, home);
        cmd.arg("--window").arg(format!("rate:{today}:{today}"));
        let mut data: Windows =
            serde_json::from_slice(&output(cmd, current, Duration::from_secs(8))?)
                .map_err(|_| INVALID)?;
        if data.schema_version != 1 || data.windows.len() != 1 {
            return Err(INVALID);
        }
        let window = data.windows.remove("rate").ok_or(INVALID)?;
        window.groups(client, today, None, &HashMap::new())
    }

    fn daily_groups(
        &self,
        window: Window,
        client: &str,
        day: &str,
        expected: &Counts,
        paths: &HashMap<String, String>,
    ) -> Result<Vec<Group>> {
        // Codex 可能在 graph 与日窗口之间继续生成。只允许今天的消息数和总量同时增长，
        // 且文件清单能证明确有追加。历史日、其余来源及窗口内部各项仍严格核对。
        let messages = window.total_messages;
        if client != "codex"
            || messages <= expected.messages
            || day != Local::now().date_naive().to_string()
        {
            return window.groups(client, day, Some(expected), paths);
        }
        let groups = window.groups(client, day, None, paths)?;
        if groups.iter().map(|g| g.stats.total).sum::<u64>() <= expected.tokens {
            return Err(INVALID);
        }
        let now = inventory(client, &self.roots)?;
        let appended = now.iter().any(|(path, &(size, _))| {
            path.extension().is_some_and(|ext| ext == "jsonl")
                && size > self.stamps.get(path).map_or(0, |old| old.0)
        });
        if !appended
            || !self
                .stamps
                .iter()
                .all(|(path, old)| now.get(path).is_some_and(|new| new == old || new.0 > old.0))
        {
            return Err(INVALID);
        }
        // 保留原始清单，下一次刷新才能观察到窗口之后的追加。
        Ok(groups)
    }

    fn collect(
        &mut self,
        exe: &Verified,
        client: &str,
        zone: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        if self.stamps.is_empty() {
            return Ok(());
        }
        let deadline = Instant::now() + Duration::from_secs(45);
        let run = |cmd| {
            output(
                cmd,
                current,
                deadline.saturating_duration_since(Instant::now()),
            )
        };
        // graph 和每日窗口读取同一份库。临时副本只存活到本次采集结束。
        let mirror = if client == "workbuddy" {
            // extraScanPaths 对 WorkBuddy 只匹配数据库。按固定的项目目录提供用量字段，
            // 不让 CLI 扫描用户主目录或将上下文占用计入当天的消耗。
            let home = tempfile::tempdir().map_err(|_| "缓存目录不可用")?;
            let target = home.path().join(".workbuddy/projects");
            for (path, &(size, _)) in &self.stamps {
                if !current() {
                    return Err("采集已取消");
                }
                let dest = target.join(path.strip_prefix(&self.roots[0]).map_err(|_| INVALID)?);
                let (file, _) = open_log(path)?;
                workbuddy::stage(file.take(size), &dest).map_err(|_| INVALID)?;
            }
            if inventory(client, &self.roots)? != self.stamps {
                return Err(INVALID);
            }
            Some(home)
        } else {
            sqlite_snapshot::stage(client, &self.roots, Some(&self.stamps))?
        };
        let home = mirror.as_ref().map_or(self.home.dir.path(), TempDir::path);
        let graph: Graph =
            serde_json::from_slice(&run(self.command(exe, client, zone, true, home))?)
                .map_err(|_| INVALID)?;
        let mut days = BTreeMap::new();
        let mut total = 0u64;
        for d in graph.contributions {
            let date = d.date.parse::<chrono::NaiveDate>().map_err(|_| INVALID)?;
            // graph 按日计算活跃时间。并发请求的耗时之和不能代表活跃时间。
            self.activity
                .insert(date.to_string(), (d.totals.messages, d.active_ms));
            total = total.checked_add(d.totals.tokens).ok_or(INVALID)?;
            if d.totals.tokens > 0 && days.insert(date.to_string(), d.totals).is_some() {
                return Err(INVALID);
            }
        }
        if total != graph.summary.total {
            return Err(INVALID);
        }
        let mut groups = Vec::new();
        let mut paths = HashMap::new();
        let mut claude_files = HashMap::new();
        if client == "claude" {
            for file in self.stamps.keys() {
                if let Some(id) = file.file_stem().and_then(|n| n.to_str()) {
                    claude_files
                        .entry(id)
                        .and_modify(|v| *v = None)
                        .or_insert(Some(file));
                }
            }
        }
        // graph 没有项目到会话的关联。只对活跃日批量要窗口，避免逐日启动进程。
        let active = days.keys().collect::<Vec<_>>();
        let mut offset = 0;
        let mut count = WINDOW_BATCH;
        while offset < active.len() {
            let batch = &active[offset..(offset + count).min(active.len())];
            let mut cmd = self.command(exe, client, zone, false, home);
            for (i, day) in batch.iter().enumerate() {
                cmd.arg("--window").arg(format!("d{i}:{day}:{day}"));
            }
            let bytes = match run(cmd) {
                Err(TOO_LARGE) if batch.len() > 128 => {
                    count = 128;
                    continue;
                }
                result => result?,
            };
            let mut data: Windows = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
            if data.schema_version != 1 || data.windows.len() != batch.len() {
                return Err(INVALID);
            }
            for (i, &day) in batch.iter().enumerate() {
                let w = data.windows.remove(&format!("d{i}")).ok_or(INVALID)?;
                if client == "claude" {
                    for entry in &w.entries {
                        let Some(id) = &entry.session_id else {
                            continue;
                        };
                        if paths.contains_key(id)
                            || entry
                                .workspace_key
                                .as_ref()
                                .is_some_and(|key| w.workspaces.contains_key(key))
                        {
                            continue;
                        }
                        let dir = claude_files
                            .get(id.as_str())
                            .copied()
                            .flatten()
                            .and_then(|p| claude_directory(p, id))
                            .unwrap_or_default();
                        paths.insert(id.clone(), dir);
                    }
                }
                let messages = w.total_messages;
                groups.extend(self.daily_groups(w, client, day, &days[day], &paths)?);
                // 截至窗口的消息数更新，活跃时长仍取 graph 的实测值。
                self.activity.get_mut(day).ok_or(INVALID)?.0 = messages;
            }
            offset += batch.len();
        }
        debug_assert!(groups.is_sorted_by(|a, b| a.day <= b.day));
        self.groups = groups;
        Ok(())
    }
}

fn write_settings(home: &Path, scanner: Value) -> Result<()> {
    // 与固定版 tui/settings.rs 的 explicit_home_config_path 一致。TOKSCALE_CONFIG_DIR 只隔离价表等缓存。
    let dir = home.join(if cfg!(windows) {
        "AppData/Roaming/tokscale"
    } else {
        ".config/tokscale"
    });
    fs::create_dir_all(&dir).map_err(|_| "缓存目录不可用")?;
    let settings = serde_json::json!({"scanner":scanner});
    fs::write(dir.join("settings.json"), settings.to_string()).map_err(|_| "缓存目录不可写")
}

// Claude 的目录编码不一定可逆，只在缺少可信路径时读对应文件的开头。
fn claude_directory(path: &Path, id: &str) -> Option<String> {
    let file = BufReader::new(File::open(path).ok()?.take(128 * 1024));
    for line in file.lines().take(32) {
        let v: Value = serde_json::from_str(&line.ok()?).ok()?;
        if v["sessionId"] == id {
            if let Some(dir) = v["cwd"].as_str().filter(|p| Path::new(p).is_absolute()) {
                return Some(dir.into());
            }
        }
    }
    None
}

pub(super) fn folders(client: &str, root: &Path) -> Vec<PathBuf> {
    match client {
        "codex" => vec![root.join("sessions"), root.join("archived_sessions")],
        "claude" | "workbuddy" => vec![root.join("projects")],
        "gemini" => vec![root.join("tmp")],
        "antigravity-cli" => [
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

impl Snapshot {
    pub fn status(&self) -> BTreeMap<String, String> {
        let mut result = self.fallback.clone();
        for tag in self.sources.keys() {
            result.insert(tag.clone(), "tokscale".into());
        }
        result
    }
    pub fn refresh(
        &mut self,
        roots: &BTreeMap<String, PathBuf>,
        zone: String,
        current: &(dyn Fn() -> bool + Sync),
        exe: PathBuf,
    ) -> Result<BTreeMap<String, PathBuf>> {
        let mut legacy = roots.clone();
        let mut previous = std::mem::take(&mut self.sources);
        if self.zone != zone {
            previous.clear()
        }
        let prior_count = previous.len();
        let prior_fallback = std::mem::take(&mut self.fallback);
        let mut reused = 0;
        self.files = 0;
        self.zone = zone;
        // 和实时速度读取器相同，只有仍持有已验签且禁止写入、替换的句柄才可复用。
        // 换路径或先前校验失败时重试。Mac 没有 Windows 的共享写入限制，每轮重新校验。
        #[cfg(unix)]
        self.verified.take();
        if self
            .verified
            .get()
            .is_some_and(|v| !v.as_ref().is_ok_and(|file| file.path == exe))
        {
            self.verified.take();
        }
        let mut jobs = Vec::new();
        for provider in [
            "codex",
            "claude",
            "gemini",
            "antigravity",
            "dsh",
            "opencode",
            "zcode",
            "workbuddy",
        ] {
            let Some(root) = roots.get(provider) else {
                continue;
            };
            let client = if provider == "antigravity" {
                "antigravity-cli"
            } else {
                provider
            };
            let dirs = folders(client, root);
            if dirs.iter().any(|dir| dir.is_dir()) {
                jobs.push((provider, client, dirs, previous.remove(provider)));
            }
        }
        let collect = |client: &str, dirs: Vec<PathBuf>, old: Option<Arc<SourceData>>| {
            if self.zone.is_empty() {
                return Err("无法确定时区");
            }
            if !current() {
                return Err("采集已取消");
            }
            let stamps = inventory(client, &dirs)?;
            let exe = self
                .verified
                .get_or_init(|| Verified::open(exe.clone()).map(Arc::new))
                .as_ref()
                .map_err(|e| *e)?;
            let old = match old {
                Some(cached) if cached.roots == dirs && cached.stamps == stamps => {
                    return Ok((cached, true))
                }
                old => old,
            };
            let mut source = SourceData::prepare(client, dirs, stamps, old)?;
            let home = source.home.clone();
            let _lease = home.busy.lock().map_err(|_| UNAVAILABLE)?;
            if !current() {
                return Err("采集已取消");
            }
            // 价格配置写入失败不改变采集来源；金额仍会按本地规则逐项核验。
            let _ = pricing::configure(source.home.dir.path());
            source.collect(exe, client, &self.zone, current)?;
            Ok::<_, &'static str>((Arc::new(source), false))
        };
        let mut apply = |provider: &str, result: Result<(Arc<SourceData>, bool)>| {
            if !current() {
                return Err("设置已变更，请刷新");
            }
            match result {
                Ok((source, hit)) => {
                    reused += usize::from(hit);
                    legacy.remove(provider);
                    self.files += source.stamps.len();
                    self.sources.insert(provider.into(), source);
                }
                Err(reason) => {
                    self.fallback.insert(provider.into(), reason.into());
                }
            }
            Ok(())
        };
        // Codex 的全量解析最慢。只额外开一路与其余工具串行队列重叠，每个来源仍独立
        // 隔离目录、核对 graph 与全部日窗口并单独回退。小机器和单来源不增加并发。
        std::thread::scope(|scope| {
            let parallel = jobs.len() > 1
                && jobs[0].0 == "codex"
                && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 4);
            let codex = parallel.then(|| {
                let (_, client, dirs, old) = jobs.remove(0);
                let collect = &collect;
                scope.spawn(move || collect(client, dirs, old))
            });
            for (provider, client, dirs, old) in jobs {
                apply(provider, collect(client, dirs, old))?;
            }
            if let Some(handle) = codex {
                apply("codex", handle.join().unwrap_or(Err("采集线程异常")))?;
            }
            Ok::<_, &'static str>(())
        })?;
        if self.sources.is_empty() {
            self.verified.take();
        }
        self.unchanged = reused == prior_count
            && reused == self.sources.len()
            && self.fallback == prior_fallback;
        Ok(legacy)
    }
}

#[cfg(test)]
pub(super) fn test_source(groups: Vec<Group>) -> Arc<SourceData> {
    let mut source = SourceData::prepare("codex", vec![], BTreeMap::new(), None).unwrap();
    source.groups = groups;
    Arc::new(source)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_home_uses_the_platform_scanner_settings_path() {
        let tmp = tempfile::tempdir().unwrap();
        let scanner = serde_json::json!({"extraScanPaths":{"codex":[tmp.path().join("selected")]}});
        write_settings(tmp.path(), scanner.clone()).unwrap();
        #[cfg(windows)]
        let path = "AppData/Roaming/tokscale/settings.json";
        #[cfg(target_os = "macos")]
        let path = ".config/tokscale/settings.json";
        let settings: Value =
            serde_json::from_slice(&fs::read(tmp.path().join(path)).unwrap()).unwrap();
        assert_eq!(settings["scanner"], scanner);
    }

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

    #[cfg(windows)]
    #[test]
    #[ignore = "仅使用隔离的固定 CLI 副本和跨批次合成日志"]
    fn pinned_cli_covers_all_windows_and_revalidates_a_changed_executable() {
        use serde_json::json;
        use std::io::Write;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("sessions");
        fs::create_dir(&dir).unwrap();
        let id = "50000000-0000-0000-0000-000000000001";
        let mut file =
            File::create(dir.join(format!("rollout-2025-06-01T02-00-00-{id}.jsonl"))).unwrap();
        writeln!(file, "{}", json!({"type":"session_meta","payload":{"id":id,"source":"cli","model_provider":"openai"}})).unwrap();
        let start = chrono::NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let usage = |n: usize| json!({"input_tokens":n*80,"output_tokens":n*20,"cached_input_tokens":n*10,"total_tokens":n*100});
        let append = |file: &mut File, n: usize| {
            let day = start + chrono::Duration::days(n as i64);
            let timestamp = format!("{day}T02:00:00Z");
            writeln!(
                file,
                "{}",
                json!({"type":"turn_context","timestamp":timestamp,"payload":{"model":"gpt-5.4"}})
            )
            .unwrap();
            writeln!(file, "{}", json!({"type":"event_msg","timestamp":timestamp,"payload":{"type":"token_count","info":{"total_token_usage":usage(n+1),"last_token_usage":usage(1)}}})).unwrap();
        };
        let count = WINDOW_BATCH + 3;
        for n in 0..count {
            append(&mut file, n);
        }
        let exe = temp.path().join("verified.exe");
        fs::copy(binary().unwrap(), &exe).unwrap();
        let roots = BTreeMap::from([("codex".into(), temp.path().to_owned())]);
        let mut snapshot = Snapshot::default();
        let check = |snapshot: &mut Snapshot, count: usize| {
            let fallback = snapshot
                .refresh(&roots, "Asia/Shanghai".into(), &|| true, exe.clone())
                .unwrap();
            assert!(fallback.is_empty(), "{:?}", snapshot.status());
            let source = &snapshot.sources["codex"];
            assert_eq!(source.activity.len(), count);
            assert_eq!(source.groups.len(), count);
            for (i, group) in source.groups.iter().enumerate() {
                assert_eq!(
                    group.day,
                    (start + chrono::Duration::days(i as i64)).to_string()
                );
                assert_eq!((group.stats.total, group.stats.calls), (100, 1));
                assert!(group.cli_cost.is_some_and(|v| v > 0.));
            }
            assert!(fs::OpenOptions::new().write(true).open(&exe).is_err());
        };
        check(&mut snapshot, count);
        check(&mut snapshot, count);
        append(&mut file, count);
        check(&mut snapshot, count + 1);
        let changed = temp.path().join("unverified.exe");
        fs::write(&changed, b"invalid").unwrap();
        let fallback = snapshot
            .refresh(&roots, "Asia/Shanghai".into(), &|| true, changed)
            .unwrap();
        assert_eq!(fallback, roots);
        assert_eq!(snapshot.status()["codex"], "采集工具校验失败");
        // 先直接验证校验句柄已释放。Windows 可能短暂保留刚退出的映像，只对共享冲突等待。
        assert!(snapshot.verified.get().is_none());
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            match fs::OpenOptions::new().write(true).open(&exe) {
                Ok(_) => break,
                Err(e)
                    if e.raw_os_error()
                        == Some(windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION as i32)
                        && Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(15))
                }
                Err(e) => panic!("临时采集工具仍不可写: {e}"),
            }
        }
    }

    #[test]
    fn codex_today_accepts_only_an_observed_append_after_graph() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("turn.jsonl");
        fs::write(&file, "{}\n").unwrap();
        let roots = vec![dir.path().to_owned()];
        let stamps = inventory("codex", &roots).unwrap();
        let source = SourceData::prepare("codex", roots, stamps, None).unwrap();
        let today = Local::now().date_naive();
        let counts = Counts {
            messages: 1,
            tokens: 100,
        };
        let window = |total: u64| {
            serde_json::from_value::<Window>(serde_json::json!({
                "groupBy": GROUP_BY, "totalMessages": 2, "totalInput": total,
                "totalOutput": 10, "totalCacheRead": 50, "totalCacheWrite": 0,
                "entries": [{"client": "codex", "model": "demo", "input": 140, "output": 10,
                    "cacheRead": 50, "cacheWrite": 0, "reasoning": 0, "messageCount": 2}]
            }))
            .unwrap()
        };
        let check = |day: chrono::NaiveDate, n| {
            source.daily_groups(
                window(n),
                "codex",
                &day.to_string(),
                &counts,
                &HashMap::new(),
            )
        };
        assert!(check(today, 140).is_err());
        // 模拟 graph 已完成、窗口查询尚未返回时另一写入者追加了新消息。
        let writer = file.clone();
        std::thread::spawn(move || {
            use std::io::Write;
            fs::OpenOptions::new()
                .append(true)
                .open(writer)
                .unwrap()
                .write_all(b"{}\n")
                .unwrap();
        })
        .join()
        .unwrap();
        assert_eq!(check(today, 140).unwrap()[0].stats.total, 200);
        assert!(check(today, 141).is_err());
        assert!(check(today.pred_opt().unwrap(), 140).is_err());
        assert_eq!(source.stamps[&file].0, 3);
        fs::write(&file, "").unwrap();
        assert!(check(today, 140).is_err());
    }

    #[test]
    #[ignore = "固定版 CLI，隔离日志在 graph 返回后追加"]
    fn pinned_cli_appended_today_keeps_the_verified_history() {
        use serde_json::json;
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let id = "40000000-0000-0000-0000-000000000001";
        let today = Local::now().date_naive();
        let yesterday = today.pred_opt().unwrap();
        let path = dir
            .path()
            .join(format!("rollout-{yesterday}T12-00-00-{id}.jsonl"));
        let mut file = File::create(&path).unwrap();
        writeln!(file, "{}", json!({"type":"session_meta","payload":{"id":id,"source":"cli","model_provider":"openai"}})).unwrap();
        let emit = |file: &mut File, day: chrono::NaiveDate, n: u32| {
            let timestamp = day
                .and_hms_opt(12, 0, n)
                .unwrap()
                .and_local_timezone(Local)
                .unwrap()
                .to_rfc3339();
            let usage = |k: u32| json!({"input_tokens":80*k,"cached_input_tokens":40*k,"output_tokens":20*k,"total_tokens":100*k});
            writeln!(
                file,
                "{}",
                json!({"type":"turn_context","timestamp":timestamp,"payload":{"model":"gpt-5.4"}})
            )
            .unwrap();
            writeln!(file, "{}", json!({"type":"event_msg","timestamp":timestamp,"payload":{"type":"token_count","info":{"total_token_usage":usage(n),"last_token_usage":usage(1)}}})).unwrap();
            file.flush().unwrap();
        };
        emit(&mut file, yesterday, 1);
        emit(&mut file, today, 2);
        let dirs = vec![dir.path().to_owned()];
        let stamps = inventory("codex", &dirs).unwrap();
        let source = SourceData::prepare("codex", dirs, stamps, None).unwrap();
        let exe = Verified::open(binary().unwrap()).unwrap();
        let zone = iana_time_zone::get_timezone().unwrap();
        let run = |cmd| output(cmd, &|| true, Duration::from_secs(10)).unwrap();
        let command = |graph| source.command(&exe, "codex", &zone, graph, source.home.dir.path());
        let graph: Graph = serde_json::from_slice(&run(command(true))).unwrap();
        assert_eq!(graph.summary.total, 200);
        // 固定两次子进程之间的写入时机，不依赖进程调度或 sleep。
        std::thread::spawn(move || emit(&mut file, today, 3))
            .join()
            .unwrap();
        let mut cmd = command(false);
        for day in [yesterday, today] {
            cmd.arg("--window").arg(format!("{day}:{day}:{day}"));
        }
        let mut windows: Windows = serde_json::from_slice(&run(cmd)).unwrap();
        for (day, total, n) in [(yesterday.to_string(), 100, 1), (today.to_string(), 200, 2)] {
            let baseline = &graph
                .contributions
                .iter()
                .find(|entry| entry.date == day)
                .unwrap()
                .totals;
            let window = windows.windows.remove(&day).unwrap();
            assert_eq!(window.total_messages, n);
            let groups = source
                .daily_groups(window, "codex", &day, baseline, &HashMap::new())
                .unwrap();
            assert_eq!(groups.iter().map(|g| g.stats.total).sum::<u64>(), total);
        }
    }

    #[test]
    fn workspace_lookup_keeps_the_last_provided_path_for_each_key() {
        use serde_json::json;
        let mut data = vec![
            json!({"workspaceKey":"a","path":"C:/fixture/one"}),
            json!({"workspaceKey":"b","path":"C:/fixture/two"}),
            json!({"workspaceKey":"a","path":null}),
            json!({"workspaceKey":"a","path":"D:/fixture/three"}),
            json!({"workspaceKey":"c"}),
        ];
        for _ in 0..data.len() {
            data.rotate_left(1);
            let w: Window = serde_json::from_value(json!({
                "workspaces":data,"groupBy":GROUP_BY,"entries":[], "totalMessages":0,
                "totalInput":0,"totalOutput":0,"totalCacheRead":0,"totalCacheWrite":0
            }))
            .unwrap();
            for key in ["a", "b", "c", "unknown"] {
                let expected = data
                    .iter()
                    .rev()
                    .filter(|v| v["workspaceKey"] == key)
                    .find_map(|v| v["path"].as_str());
                assert_eq!(w.workspaces.get(key).map(String::as_str), expected);
            }
        }
    }

    #[test]
    fn invalid_assets_and_reports_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tokscale.exe");
        assert_eq!(Verified::open(path.clone()).err(), Some(UNAVAILABLE));
        fs::write(&path, b"invalid").unwrap();
        assert_eq!(Verified::open(path).err(), Some("采集工具校验失败"));
        let empty = Window {
            group_by: GROUP_BY.into(),
            entries: vec![],
            sessions: vec![],
            workspaces: HashMap::new(),
            total_messages: 0,
            total_input: 0,
            total_output: 0,
            total_cache_read: 0,
            total_cache_write: 0,
        };
        assert!(empty
            .groups(
                "codex",
                "2026-12-10",
                Some(&Counts {
                    tokens: 100,
                    messages: 1
                }),
                &HashMap::new()
            )
            .is_err());
        assert!(serde_json::from_str::<Windows>(r#"{"schemaVersion":1}"#).is_err());
    }

    #[test]
    fn timeout_and_cancellation_reap_the_process() {
        let cmd = || {
            let mut cmd = Command::new(std::env::current_exe().unwrap());
            cmd.args([
                "--exact",
                "usage::tokscale::tests::wait_for_parent",
                "--ignored",
            ]);
            cmd
        };
        assert_eq!(output(cmd(), &|| true, Duration::ZERO), Err("采集超时"));
        let calls = std::cell::Cell::new(0);
        assert_eq!(
            output(
                cmd(),
                &|| {
                    calls.set(calls.get() + 1);
                    calls.get() == 1
                },
                Duration::from_secs(2)
            ),
            Err("采集已取消")
        );
    }

    #[test]
    #[ignore = "子进程回收测试的等待目标"]
    fn wait_for_parent() {
        std::thread::sleep(Duration::from_secs(5));
    }
}
