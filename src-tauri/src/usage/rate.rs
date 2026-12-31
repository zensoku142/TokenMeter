//! 主面板与仪表盘共用近期计时，只观察用量文件，不把增量写回历史报表。
use super::*;
use std::os::windows::ffi::OsStrExt;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender},
    Mutex, Weak,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0},
    Storage::FileSystem::{
        FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
        FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
    },
    System::Threading::WaitForSingleObject,
};

type Roots = BTreeMap<String, PathBuf>;
type Key = (String, String);
type Counters = HashMap<Key, Counter>;

#[path = "ring_activity.rs"]
mod ring_activity;

#[derive(Clone, Copy, Default)]
struct Counter {
    at: i64,
    calls: usize,
    samples: usize,
    output: u64,
    tokens: u64,
    duration: i64,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Sample {
    provider: String,
    model: String,
    at: i64,
    timed_tokens: u64,
    timed_output_tokens: u64,
    timed_duration_ms: i64,
    recent: bool,
}

fn counters<'a>(groups: impl Iterator<Item = &'a collector::Group>) -> Counters {
    let mut result = Counters::new();
    for g in groups {
        let session = g.rate_key.as_ref().unwrap_or(&g.session);
        if session.is_empty() || g.last_active_ms <= 0 {
            continue;
        }
        let value = result
            .entry((session.clone(), g.model.clone()))
            .or_default();
        value.at = value.at.max(g.last_active_ms);
        value.calls += g.stats.calls;
        value.samples += g.samples;
        value.tokens += g.timed_tokens;
        value.output += g.stats.timed_output;
        value.duration += g.timed_ms;
    }
    result
}

fn delta(
    provider: &str,
    key: &Key,
    previous: Counter,
    current: Counter,
    since: i64,
    now: i64,
) -> Option<Sample> {
    // 先核对请求数与有计时的条数，无法把分子和分母归在同一批时只保留基线。
    let added = current.calls.checked_sub(previous.calls)?;
    if current.at <= 0
        || current.at < previous.at
        || previous.samples.checked_add(added)? != current.samples
    {
        return None;
    }
    let timed_duration_ms = current.duration.checked_sub(previous.duration)?;
    if !(100..=3_600_000).contains(&timed_duration_ms) {
        return None;
    }

    // 单笔以开始时间加耗时定位。多笔只有在前后都落入活动窗口时才有可靠的时间锚点。
    let at = match added {
        0 => return None,
        1 => current.at.checked_add(timed_duration_ms)?,
        _ if previous.calls > 0 && previous.at >= now - 8000 && timed_duration_ms <= 8000 => {
            current.at
        }
        _ => return None,
    };
    if at > now || now.abs_diff(at) >= 180_000 {
        return None;
    }

    let timed_tokens = current.tokens.checked_sub(previous.tokens)?;
    let timed_output_tokens = current.output.checked_sub(previous.output)?;
    if !(1..=timed_tokens).contains(&timed_output_tokens) {
        return None;
    }
    Some(Sample {
        provider: provider.into(),
        model: key.1.clone(),
        at,
        timed_tokens,
        timed_output_tokens,
        timed_duration_ms,
        recent: at > since,
    })
}

fn changes(provider: &str, old: &Counters, next: &Counters, since: i64, now: i64) -> Vec<Sample> {
    // lastActiveMs 属于整个会话。两个模型一起变动时，不能给旧模型套用另一笔的时间。
    let mut changed = HashMap::new();
    for (key, point) in next {
        if old.get(key).is_none_or(|prev| prev.calls != point.calls) {
            *changed.entry(&key.0).or_insert(0) += 1;
        }
    }
    next.iter()
        .filter_map(|(key, &point)| {
            if changed.get(&key.0) != Some(&1) {
                return None;
            }
            delta(
                provider,
                key,
                old.get(key).copied().unwrap_or_default(),
                point,
                since,
                now,
            )
        })
        .collect()
}

// 已经回退到原读取器的来源使用逐笔计时。旧记录和重放不会续期。
fn from_row(row: &Row, since: i64, now: i64) -> Option<Sample> {
    let duration = row.duration?;
    let at = row.timed_at.unwrap_or(row.at);
    if !(100..=3_600_000).contains(&duration)
        || row.output == 0
        || row.output > row.total
        || at <= now - 180_000
        || at > now
    {
        return None;
    }
    Some(Sample {
        provider: row.provider.clone(),
        model: row.model.clone(),
        at,
        timed_tokens: row.total,
        timed_output_tokens: row.output,
        timed_duration_ms: duration,
        recent: at > since,
    })
}

struct Watch(HANDLE);
impl Watch {
    fn new(path: &Path) -> Option<Self> {
        let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let handle = unsafe {
            FindFirstChangeNotificationW(
                path.as_ptr(),
                1,
                FILE_NOTIFY_CHANGE_FILE_NAME
                    | FILE_NOTIFY_CHANGE_SIZE
                    | FILE_NOTIFY_CHANGE_LAST_WRITE,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            None
        } else {
            Some(Self(handle))
        }
    }
    fn changed(&self) -> bool {
        // 新建文件和写入往往产生两次通知。先合并已排队的通知，采集期间的追加留给下一批。
        let mut dirty = false;
        unsafe {
            while WaitForSingleObject(self.0, 0) == WAIT_OBJECT_0 {
                if FindNextChangeNotification(self.0) == 0 {
                    break;
                }
                dirty = true;
            }
        }
        dirty
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            FindCloseChangeNotification(self.0);
        }
    }
}

#[derive(Default)]
pub struct Service(Mutex<Watching>);

#[derive(Default)]
struct Watching {
    // 存在表示需要日志变化，值为是否还要速率。
    windows: BTreeMap<&'static str, bool>,
    worker: Option<Worker>,
    latest: Vec<Sample>,
    ring: Arc<Vec<String>>,
}

struct Worker {
    roots: Roots,
    timed: Arc<AtomicBool>,
    wake: SyncSender<()>,
}

impl Watching {
    fn set(
        &mut self,
        label: &'static str,
        roots: Option<&Roots>,
        rate: bool,
    ) -> Option<(Weak<AtomicBool>, Receiver<()>)> {
        if roots.is_some() {
            self.windows.insert(label, rate);
        } else {
            self.windows.remove(label);
            if label == "floating" {
                self.ring = Arc::default();
            }
        }
        let timed = self.windows.values().any(|&enabled| enabled);
        if !timed {
            self.latest.clear();
        }
        if self.windows.is_empty() {
            self.worker = None;
            return None;
        }
        // 切换速度开关或增减窗口不重建文件监听，也不会清空另一扇窗口的计时基线。
        if let Some(worker) = &self.worker {
            if roots.is_none_or(|paths| paths == &worker.roots) {
                if worker.timed.swap(timed, Ordering::Relaxed) != timed {
                    let _ = worker.wake.try_send(());
                }
                return None;
            }
        }
        let (wake, receiver) = sync_channel(1);
        let owner = Arc::new(AtomicBool::new(timed));
        let active = Arc::downgrade(&owner);
        self.worker = Some(Worker {
            roots: roots?.clone(),
            timed: owner,
            wake,
        });
        self.latest.clear();
        Some((active, receiver))
    }
}

pub fn stop(app: &AppHandle, label: &'static str) {
    if let Ok(mut state) = app.state::<Service>().0.lock() {
        state.set(label, None, false);
    }
}

// 细环复用文件变动通知，不开启测速、任务扩展或完整仪表盘扫描。
#[tauri::command]
pub fn watch_ring_activity(
    app: AppHandle,
    store: tauri::State<crate::settings::Shared>,
    mut providers: Vec<String>,
) {
    let config = store.config.lock().unwrap();
    let roots = config.prefs.usage_roots();
    providers.retain(|p| matches!(p.as_str(), "codex" | "claude" | "workbuddy" | "deepseek"));
    let service = app.state::<Service>();
    let mut state = service.0.lock().unwrap();
    let enabled = config.prefs.ring_auto_fold
        && config.prefs.floating == "light_ring"
        && !providers.is_empty();
    state.ring = Arc::new(providers);
    let start = state.set("floating", enabled.then_some(&roots), false);
    if let Some(worker) = &state.worker {
        let _ = worker.wake.try_send(());
    }
    drop(state);
    drop(config);
    if let Some((active, wake)) = start {
        start_worker(&app, roots, active, wake);
    }
}

fn start_worker(app: &AppHandle, roots: Roots, active: Weak<AtomicBool>, wake: Receiver<()>) {
    if roots.is_empty() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || observe(&app, roots, active, wake));
}

// 保存时立即替换共享监听，不依赖窗口重新获焦。保留各窗口的显隐和测速设置。
pub(crate) fn sources_changed(app: &AppHandle, roots: Roots) {
    let service = app.state::<Service>();
    let Ok(mut state) = service.0.lock() else {
        return;
    };
    let Some((&label, &velocity)) = state.windows.first_key_value() else {
        return;
    };
    let Some((active, wake)) = state.set(label, Some(&roots), velocity) else {
        return;
    };
    drop(state);
    publish(app, &active, Some(&[]), false);
    start_worker(app, roots, active, wake);
}

pub fn sync(window: &WebviewWindow, store: &crate::settings::Store, visible: bool, velocity: bool) {
    let app = window.app_handle();
    let label = match window.label() {
        "main" => "main",
        "ring-details" => "ring-details",
        crate::dashboard::LABEL => crate::dashboard::LABEL,
        _ => return,
    };
    // 与 sources_changed 采用相同的加锁顺序，不能用迟到的窗口状态恢复已停采目录。
    let Ok(config) = store.config.lock() else {
        return;
    };
    let roots = config.prefs.usage_roots();
    let service = app.state::<Service>();
    let Ok(mut state) = service.0.lock() else {
        return;
    };
    let joining = visible && velocity && state.windows.get(label) != Some(&true);
    let start = state.set(label, visible.then_some(&roots), velocity);
    let latest = joining.then(|| state.latest.clone());
    drop(state);
    drop(config);
    if let Some((active, wake)) = start {
        start_worker(app, roots, active, wake);
    } else if let Some(batch) = latest.filter(|batch| !batch.is_empty()) {
        // 新窗口沿用已有采样的原始时间，不额外启动一次采集。
        let _ = app.emit_to(label, "dashboard-rate", batch);
    }
}

fn publish(app: &AppHandle, active: &Weak<AtomicBool>, batch: Option<&[Sample]>, logs: bool) {
    let service = app.state::<Service>();
    let Ok(mut state) = service.0.lock() else {
        return;
    };
    // 在锁内确认来源，防止上一轮采集在切换根目录后把旧数据发给新窗口。
    if active.strong_count() == 0 {
        return;
    }
    if let Some(data) = batch.filter(|_| state.windows.values().any(|&v| v)) {
        // 新窗加入时保留同一活跃窗口内其他模型的读数，不重复收集或延长有效期。
        let now = Utc::now().timestamp_millis();
        state.latest.retain(|s| logs && s.at > now - 8000);
        state.latest.extend_from_slice(data);
    }
    let windows = state.windows.clone();
    drop(state);
    for (label, velocity) in windows {
        if label == "floating" {
            continue;
        }
        if let Some(data) = batch.filter(|_| velocity) {
            let _ = app.emit_to(label, "dashboard-rate", data);
        }
        if logs {
            let _ = app.emit_to(label, "dashboard-logs", ());
        }
    }
}

fn watch_folders(client: &str, root: &Path) -> Vec<PathBuf> {
    match client {
        // 数据库与 WAL 文件会被替换，监听所在目录。只观察扫描器支持的子目录。
        "zcode" => vec![root.join("cli/db"), root.join("db"), root.join("projects")],
        "opencode" => vec![root.to_owned()],
        _ => collector::folders(client, root),
    }
}

fn observe(app: &AppHandle, roots: Roots, active: Weak<AtomicBool>, wake: Receiver<()>) {
    let current = || active.strong_count() != 0;
    let needs_rate = || {
        active
            .upgrade()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    };
    let scanner = app.state::<report::SharedScanner>();
    let mut day = Local::now().date_naive().to_string();
    let mut sources = Vec::new();
    for provider in collector::CLIENTS {
        let Some(root) = roots.get(provider).filter(|p| p.is_absolute()) else {
            continue;
        };
        let watches: Vec<_> = watch_folders(provider, root)
            .into_iter()
            .map(|dir| (Watch::new(&dir), dir))
            .collect();
        let timed = matches!(provider, "codex" | "claude" | "antigravity");
        sources.push((provider, root.clone(), watches, Counters::new(), 0, timed));
    }
    if sources.is_empty() {
        return;
    }
    let mut fallback = Scanner::default();
    let mut last_check = std::time::Instant::now();
    let mut timing = false;
    let service = app.state::<Service>();
    let mut ring = ring_activity::Tracker::default();
    while current() {
        let today = Local::now().date_naive().to_string();
        let enabled = needs_rate();
        if day != today || enabled != timing {
            day = today;
            timing = enabled;
            // 从只监听日志切回测速时，用共享扫描器的当前值重新建立基线。
            // 关闭最后一个速率卡时即释放计时缓存，保留文件变动通知。
            if timing {
                let Ok(state) = scanner.lock() else { return };
                if !current() {
                    return;
                }
                let started = Utc::now().timestamp_millis();
                let mut initial = Vec::new();
                for (provider, root, _, baseline, since, timed) in &mut sources {
                    *since = started;
                    baseline.clear();
                    if !*timed || state.scanned_roots.get(*provider) != Some(root) {
                        continue;
                    }
                    if let Some(source) = state.collected.sources.get(*provider) {
                        *baseline = counters(source.groups[source.group_range(&day, &day)].iter());
                        initial.extend(changes(
                            provider,
                            &Counters::new(),
                            baseline,
                            started,
                            started,
                        ));
                    } else {
                        initial.extend(
                            state
                                .rows
                                .iter()
                                .rev()
                                .take_while(|r| r.at > started - 180_000)
                                .filter(|r| r.provider == *provider)
                                .filter_map(|r| from_row(r, started, started)),
                        );
                    }
                }
                drop(state);
                publish(app, &active, Some(&initial), false);
            } else {
                fallback = Scanner::default();
                for (_, _, _, baseline, _, _) in &mut sources {
                    baseline.clear();
                }
            }
        }
        let mut updates = Vec::new();
        let mut logs_changed = false;
        let selected = service.0.lock().unwrap().ring.clone();
        let first = ring.select(&selected);
        let retry = last_check.elapsed() >= Duration::from_secs(30);
        if retry {
            last_check = std::time::Instant::now();
        }
        for (provider, root, watches, previous, since, timed) in &mut sources {
            // 全部重新布防，不能因第一个目录有变化而跳过后续目录。
            let mut changed = false;
            for (watch, path) in watches {
                if let Some(active) = watch {
                    changed |= active.changed();
                } else if retry {
                    // 首次产生用量时目录可能才创建。只重试缺失的固定子目录。
                    *watch = Watch::new(path);
                    changed |= watch.is_some();
                }
            }
            if first || changed {
                ring.observe(provider, root);
            }
            if !changed {
                continue;
            }
            logs_changed = true;
            if !timing || !*timed || !needs_rate() {
                continue;
            }
            let Ok(state) = scanner.lock() else { return };
            if !current() {
                return;
            }
            if !needs_rate() || state.scanned_roots.get(*provider) != Some(root) {
                continue;
            }
            if let Some(source) = state.collected.sources.get(*provider).cloned() {
                drop(state);
                // 增量读取和数据库快照在锁外执行，不阻塞面板或会话查询。
                let Ok(groups) = source.rate_window(provider, &day, &needs_rate) else {
                    continue;
                };
                if !needs_rate()
                    || !scanner.lock().is_ok_and(|state| {
                        state
                            .collected
                            .sources
                            .get(*provider)
                            .is_some_and(|latest| Arc::ptr_eq(latest, &source))
                    })
                {
                    continue;
                }
                let next = counters(groups.iter());
                let now = Utc::now().timestamp_millis();
                updates.extend(
                    changes(provider, previous, &next, *since, now)
                        .into_iter()
                        .filter(|s| s.recent),
                );
                *previous = next;
            } else if *provider == "codex" {
                drop(state);
                fallback.scan(&BTreeMap::from([("codex".into(), root.clone())]));
                let now = Utc::now().timestamp_millis();
                updates.extend(
                    fallback
                        .rows
                        .iter()
                        .rev()
                        .take_while(|r| r.at > *since)
                        .filter_map(|r| from_row(r, *since, now))
                        .filter(|s| s.recent),
                );
            }
            if let Some(at) = updates
                .iter()
                .filter(|s| s.provider == *provider)
                .map(|s| s.at)
                .max()
            {
                *since = at;
            }
        }
        if let Some(states) = ring.changes(first) {
            let state = service.0.lock().unwrap();
            if current() && Arc::ptr_eq(&state.ring, &selected) {
                let _ = app.emit_to("floating", "ring-activity", states);
            }
        }
        // 没有计时的输出和任务结束也会改变拓扑。只发失效通知，不用速率差分回填用量。
        if logs_changed {
            publish(
                app,
                &active,
                (!updates.is_empty()).then_some(updates.as_slice()),
                true,
            );
        }
        // 维持原来的文件变动合并间隔。最后一窗退出会断开通道，立即释放监听句柄。
        if matches!(
            wake.recv_timeout(Duration::from_millis(1500)),
            Err(RecvTimeoutError::Disconnected)
        ) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn windows_share_one_worker_and_keep_independent_subscriptions() {
        let roots = Roots::from([("codex".into(), PathBuf::from("C:/synthetic"))]);
        let mut state = Watching::default();
        let (active, wake) = state.set("main", Some(&roots), false).unwrap();
        let timed = || active.upgrade().map(|v| v.load(Ordering::Relaxed));
        assert_eq!(timed(), Some(false));
        assert!(state.set("dashboard", Some(&roots), true).is_none());
        assert_eq!(timed(), Some(true));
        assert!(wake.try_recv().is_ok());
        assert!(!state.windows["main"]);
        assert!(state.windows["dashboard"]);
        assert!(state.set("ring-details", Some(&roots), true).is_none());
        assert!(state.set("ring-details", None, false).is_none());
        assert!(state.windows["dashboard"]);
        assert!(!state.windows.contains_key("ring-details"));
        assert!(state.set("main", None, false).is_none());
        assert_eq!(timed(), Some(true));
        assert!(state.set("main", Some(&roots), true).is_none());
        assert!(state.set("dashboard", None, false).is_none());
        assert_eq!(timed(), Some(true));
        assert!(wake.try_recv().is_err());
        assert!(state.set("main", Some(&roots), false).is_none());
        assert_eq!(timed(), Some(false));
        assert!(wake.try_recv().is_ok());
        assert!(state.set("main", None, false).is_none());
        assert!(state.windows.is_empty());
        assert_eq!(timed(), None);
        assert_eq!(
            wake.recv_timeout(Duration::ZERO),
            Err(RecvTimeoutError::Disconnected)
        );
    }

    #[test]
    fn changing_roots_cancels_old_samples_without_losing_the_other_window() {
        let mut state = Watching::default();
        let roots = Roots::from([("claude".into(), PathBuf::from("C:/synthetic"))]);
        let (old, _) = state.set("dashboard", Some(&roots), true).unwrap();
        state.latest.push(Sample {
            provider: "claude".into(),
            model: "test".into(),
            at: 1000,
            timed_tokens: 30,
            timed_output_tokens: 20,
            timed_duration_ms: 500,
            recent: true,
        });
        assert!(state.set("main", Some(&roots), false).is_none());
        assert_eq!(state.latest.len(), 1);
        let (new, _) = state.set("main", Some(&Roots::new()), false).unwrap();
        assert!(old.upgrade().is_none());
        assert!(new.upgrade().unwrap().load(Ordering::Relaxed));
        assert!(state.latest.is_empty());
        assert_eq!(state.windows.len(), 2);
    }

    #[test]
    fn matched_rate_ignores_duplicate_regression_and_missing_time() {
        // Token Monitor tests/electron/tokenRate.test.js 的相同样本。
        let key = ("s".into(), "gpt".into());
        let a = Counter {
            at: 1000,
            calls: 8,
            samples: 5,
            tokens: 1000,
            output: 100,
            duration: 2000,
        };
        let b = Counter {
            at: 3000,
            calls: 9,
            samples: 6,
            tokens: 1600,
            output: 148,
            duration: 3200,
        };
        let read = |prev, next| delta("codex", &key, prev, next, 4000, 4500);
        let sample = read(a, b).unwrap();
        assert_eq!(
            (
                sample.at,
                sample.timed_tokens,
                sample.timed_output_tokens,
                sample.timed_duration_ms
            ),
            (4200, 600, 48, 1200)
        );
        assert!(sample.recent);
        assert!(read(b, b).is_none() && read(b, a).is_none());
        assert!(read(Counter::default(), b).is_none());
        assert!(read(
            a,
            Counter {
                duration: a.duration,
                ..b
            }
        )
        .is_none());
        assert!(read(a, Counter { calls: 10, ..b }).is_none());
        assert!(read(
            a,
            Counter {
                output: a.output,
                ..b
            }
        )
        .is_none());
        assert!(read(a, Counter { at: 4400, ..b }).is_none());
        assert!(delta("codex", &key, a, b, 0, 184200).is_none());
    }

    #[test]
    fn multiple_updates_require_the_same_recent_interval() {
        let key = ("one".to_owned(), "model".to_owned());
        let start = Counter {
            at: 9000,
            calls: 1,
            samples: 1,
            output: 20,
            tokens: 100,
            duration: 800,
        };
        let end = Counter {
            at: 11000,
            calls: 3,
            samples: 3,
            output: 100,
            tokens: 800,
            duration: 2200,
        };
        let old = Counters::from([(key.clone(), start)]);
        let mut next = Counters::from([(key.clone(), end)]);
        let recent = changes("codex", &old, &next, 9800, 12000);
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].timed_output_tokens, 80);
        assert_eq!(recent[0].timed_duration_ms, 1400);
        assert!(changes("codex", &old, &next, 9800, 20000).is_empty());
        next.insert(("one".into(), "other".into()), start);
        assert!(changes("codex", &old, &next, 9800, 12000).is_empty());
    }

    #[test]
    fn tool_wait_does_not_refresh_a_fallback_rate() {
        let mut source = Source::default();
        let start = 1_800_000_000_000;
        for (ms, kind, event) in [
            (0, "event_msg", "task_started"),
            (2000, "response_item", "function_call"),
            (18000, "response_item", "function_call_output"),
            (18000, "event_msg", "token_count"),
        ] {
            let ts = DateTime::from_timestamp_millis(start + ms)
                .unwrap()
                .to_rfc3339();
            source.record("codex",&json!({"type":kind,"timestamp":ts,"payload":{"type":event,
              "info":{"total_token_usage":{"input_tokens":60,"output_tokens":40,"total_tokens":100}}}})).unwrap();
        }
        let row = source.events.values().next().unwrap();
        let result = from_row(row, start + 3000, start + 18000).unwrap();
        assert_eq!((result.at, result.timed_duration_ms), (start + 2000, 2000));
        assert!(!result.recent);
    }

    #[test]
    fn native_new_output_has_matched_counters() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("sessions");
        fs::create_dir(&root).unwrap();
        let id = "30000000-0000-0000-0000-000000000007";
        let mut file =
            File::create(root.join(format!("rollout-2026-12-10T12-00-00-{id}.jsonl"))).unwrap();
        let t = DateTime::parse_from_rfc3339("2026-12-10T04:00:00Z").unwrap();
        let emit = |file: &mut File, ms: i64, kind: &str, payload: Value| {
            let timestamp = (t + chrono::Duration::milliseconds(ms)).to_rfc3339();
            writeln!(
                file,
                "{}",
                json!({"timestamp":timestamp,"type":kind,"payload":payload})
            )
            .unwrap()
        };
        emit(
            &mut file,
            0,
            "session_meta",
            json!({"id":id, "source":"cli","model_provider":"openai"}),
        );
        let append = |file: &mut File, start: i64, end: i64, i: i64| {
            emit(file, start, "turn_context", json!({"model":"gpt-5.4"}));
            let usage = |k| json!({"input_tokens":552*k,"output_tokens":48*k,"reasoning_output_tokens":8*k,"cached_input_tokens":10*k,"total_tokens":600*k});
            emit(
                file,
                end,
                "event_msg",
                json!({"type":"token_count","info":{"last_token_usage":usage(1),"total_token_usage":usage(i)}}),
            );
            file.flush().unwrap();
        };
        append(&mut file, 0, 2000, 1);
        let mut snapshot = collector::Snapshot::default();
        let roots = BTreeMap::from([("codex".into(), home.path().to_owned())]);
        snapshot
            .refresh(&roots, "Asia/Shanghai".into(), &|| true)
            .unwrap();
        let source = &snapshot.sources["codex"];
        let before = counters(source.groups.iter());
        let watch = Watch::new(&root).unwrap();
        assert!(!watch.changed());
        append(&mut file, 3000, 4200, 2);
        drop(file);
        assert_eq!(unsafe { WaitForSingleObject(watch.0, 2000) }, WAIT_OBJECT_0);
        assert!(watch.changed());
        assert!(!watch.changed());
        let groups = source.rate_window("codex", "2026-12-10", &|| true).unwrap();
        let after = counters(groups.iter());
        let (key, &b) = after.iter().next().unwrap();
        let a = before[key];
        let base = t.timestamp_millis();
        assert_eq!(b.at - base, 3000);
        let s = delta("codex", key, a, b, base + 2100, base + 5000).unwrap();
        assert_eq!(
            (
                s.at - base,
                s.timed_tokens,
                s.timed_output_tokens,
                s.timed_duration_ms
            ),
            (4200, 600, 48, 1200)
        );
        assert_eq!(source.groups[0].stats.total, 600);
        assert!(delta("codex", key, b, b, base, base + 6000).is_none());
    }
}
