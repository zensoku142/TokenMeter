//! 一次只允许一个发布者。遍历清单和等待 CLI 时，读者仍可使用上一份有效结果。
use super::*;
use std::sync::{LockResult, MutexGuard, TryLockResult};
use std::time::{Duration, Instant};

const DETAIL_IDLE: Duration = Duration::from_secs(120);

pub type SharedScanner = Arc<Scans>;
type Published<'a> = MutexGuard<'a, Scanner>;

#[derive(Default)]
pub struct Scans {
    writer: Mutex<()>,
    published: Mutex<Scanner>,
}

impl Scans {
    pub(crate) fn lock(&self) -> LockResult<Published<'_>> {
        self.published.lock()
    }

    pub(super) fn try_lock(&self) -> TryLockResult<Published<'_>> {
        self.published.try_lock()
    }

    // 仅在真正使用明细时启动一个到期任务。后续翻页只延后期限，平时没有轮询。
    pub(super) fn for_details(self: &Arc<Self>) -> Result<Published<'_>, &'static str> {
        let mut state = self.lock().map_err(|_| "扫描器不可用")?;
        if state
            .detail_deadline
            .replace(Instant::now() + DETAIL_IDLE)
            .is_none()
        {
            let service = Arc::downgrade(self);
            let cleanup = move || {
                let mut delay = DETAIL_IDLE;
                loop {
                    std::thread::sleep(delay);
                    let Some(next) = service
                        .upgrade()
                        .and_then(|s| s.release_idle(Instant::now()))
                    else {
                        break;
                    };
                    delay = next;
                }
            };
            if std::thread::Builder::new().spawn(cleanup).is_err() {
                state.detail_deadline = None;
            }
        }
        Ok(state)
    }

    pub(super) fn release_idle(&self, now: Instant) -> Option<Duration> {
        let mut state = self.lock().ok()?;
        let deadline = state.detail_deadline?;
        if now < deadline {
            return Some(deadline - now);
        }
        // 单会话可能还在锁外解析，交付前依赖同一个 Arc 校验身份。
        if state
            .session
            .as_ref()
            .is_some_and(|s| Arc::strong_count(s) > 1)
        {
            return Some(DETAIL_IDLE);
        }
        state.detail_deadline = None;
        let old = (
            state.details.take(),
            state.session.take(),
            std::mem::take(&mut state.session_indices),
            state.pages.take(),
        );
        // 释放大量字符串和文件索引也要在共享锁外。正在导出的行引用独立有效。
        drop(state);
        drop(old);
        None
    }

    pub(super) fn refresh(
        &self,
        store: &crate::settings::Store,
        full: bool,
        roots: BTreeMap<String, PathBuf>,
        force: bool,
        requested: Instant,
        current: &(dyn Fn() -> bool + Sync),
    ) -> Result<Published<'_>, String> {
        let _writer = self.writer.lock().map_err(|_| "扫描器不可用")?;
        let (mut state, previous) = self.collect(roots, force, requested, current)?;
        state.set_prices(&store.config.lock().map_err(|_| "设置不可用")?.model_prices);
        state.full_scan = full;
        if let Some(capture) = archive::Capture::prepare(&mut state, store, previous) {
            // 保留写入顺序。在查库、写入和等 SQLite 事务期间允许窗口读取已发布数据。
            drop(state);
            let saved = capture.save(store);
            state = self.lock().map_err(|_| "扫描器不可用")?;
            archive::completed(&mut state, saved);
            if !current() {
                return Err("设置已变更，请刷新".into());
            }
        }
        Ok(state)
    }

    // 调用方已取得写入权。时间戳取请求到达时刻，避免多个窗口相互排队重扫。
    fn collect(
        &self,
        mut roots: BTreeMap<String, PathBuf>,
        force: bool,
        requested: Instant,
        current: &(dyn Fn() -> bool + Sync),
    ) -> Result<(Published<'_>, Option<Instant>), String> {
        if !current() {
            return Err("设置已变更，请刷新".into());
        }
        // 入口已展开共享目录再过滤，不再从 Antigravity 补回已关闭的 Gemini。
        roots.retain(|_, path| path.is_absolute());
        let zone = iana_time_zone::get_timezone().unwrap_or_default();
        let state = self.lock().map_err(|_| "扫描器不可用")?;
        let previous = state.collected.finished;
        let same_scope = state.scanned_roots == roots && state.collected.zone == zone;
        if same_scope
            && (previous.is_some_and(|t| t >= requested)
                || (!force
                    && (0..30).contains(&(Utc::now().timestamp() - state.last_scan))
                    && DateTime::from_timestamp(state.last_scan, 0).is_some_and(|t| {
                        t.with_timezone(&Local).date_naive() == Local::now().date_naive()
                    })))
        {
            return Ok((state, previous));
        }

        // 文件清单、采集分组和受保护的 CLI 句柄由 Arc 共用。失败不发布半份结果。
        let mut snapshot = state.collected.clone();
        drop(state);
        let legacy = snapshot.refresh(
            &roots,
            zone,
            current,
            tokscale::binary().unwrap_or_default(),
        )?;
        let mut state = self.lock().map_err(|_| "扫描器不可用")?;
        if !current() {
            return Err("设置已变更，请刷新".into());
        }
        #[cfg(windows)]
        if state.scanned_roots.get("dsh") != roots.get("dsh") {
            state.dsh = Default::default();
        }
        // 原始文件游标与逐笔索引必须原子更新。仅回退来源和旧库走这条路径。
        let files_changed = state.scan_files(&legacy);
        if !current() {
            *state = Scanner::default();
            return Err("设置已变更，请刷新".into());
        }
        state.scanned_roots = roots;
        let changed = !same_scope || !snapshot.unchanged || files_changed || state.snapshot_id == 0;
        // 锁外采集期间用户可能已经改价，旧价表不得覆盖新配置。
        snapshot.prices = std::mem::take(&mut state.collected.prices);
        state.collected = snapshot;
        if changed {
            if !same_scope || state.collected.sources.is_empty() {
                state.details = None;
            }
            state.details_stale = state.details.is_some();
            state.invalidate_queries();
            state.label_projects();
        }
        state.collected.finished = Some(Instant::now());
        Ok((state, previous))
    }

    pub(crate) fn panel_days(
        &self,
        mut roots: BTreeMap<String, PathBuf>,
        provider: &str,
        force: bool,
        current: &(dyn Fn() -> bool + Sync),
    ) -> Result<BTreeMap<String, (u64, u64)>, String> {
        let requested = Instant::now();
        let days = |s: &mut Scanner| {
            daily_usage(s, &Filter::default())
                .providers
                .get(provider)
                .cloned()
                .unwrap_or_default()
        };
        let hit = |s: &Scanner| {
            !force && s.last_scan != 0 && s.scanned_roots.get(provider) == roots.get(provider)
        };
        let published = || {
            let state = self.lock().map_err(|_| "扫描器不可用")?;
            current().then_some(state).ok_or("设置已变更，请刷新")
        };
        // 已发布的日汇总不依赖正在运行的 CLI。未命中时先释放读锁，再排队并复查。
        if !force {
            let mut state = published()?;
            if hit(&state) {
                return Ok(days(&mut state));
            }
        }
        let _writer = self.writer.lock().map_err(|_| "扫描器不可用")?;
        let mut state = published()?;
        if hit(&state) {
            return Ok(days(&mut state));
        }
        roots.retain(|key, _| key == provider);
        // 单账户强刷不能用一个来源替换完整仪表盘。复用它的 CLI 缓存，局部结果用完即放。
        let mut isolated = Scans::default();
        let target = if state.full_scan {
            let local = isolated.published.get_mut().map_err(|_| "扫描器不可用")?;
            local.collected = state.collected.clone();
            &isolated
        } else {
            self
        };
        drop(state);
        let (mut state, _) = target.collect(roots, true, requested, current)?;
        Ok(days(&mut state))
    }
}

// 既有采集器测试用单个 Scanner 构造各种初始状态，复用相同的发布路径。
#[cfg(test)]
pub(super) fn scan_roots(
    scanner: &mut Scanner,
    roots: BTreeMap<String, PathBuf>,
    force: bool,
    requested: Instant,
    current: &(dyn Fn() -> bool + Sync),
) -> Result<(), String> {
    let service = Scans {
        published: Mutex::new(std::mem::take(scanner)),
        ..Default::default()
    };
    let result = service.collect(roots, force, requested, current).map(drop);
    *scanner = service.published.into_inner().unwrap();
    result
}

#[cfg(test)]
pub(super) fn panel_usage(
    scanner: &mut Scanner,
    roots: BTreeMap<String, PathBuf>,
    provider: &str,
    force: bool,
) -> BTreeMap<String, (u64, u64)> {
    let service = Scans {
        published: Mutex::new(std::mem::take(scanner)),
        ..Default::default()
    };
    let days = service
        .panel_days(roots, provider, force, &|| true)
        .unwrap();
    *scanner = service.published.into_inner().unwrap();
    days
}

#[cfg(test)]
#[test]
fn published_panel_reads_do_not_queue_behind_a_collector() {
    use std::sync::mpsc;
    let scans = Scans::default();
    *scans.lock().unwrap() = collector_tests::grouped_scanner(3, 4);
    std::thread::scope(|scope| {
        let writer = scans.writer.lock().unwrap();
        let (tx, rx) = mpsc::channel();
        let shared = &scans;
        scope.spawn(move || {
            for client in ["codex", "claude", "codex"] {
                let days = shared
                    .panel_days(BTreeMap::new(), client, false, &|| true)
                    .unwrap();
                assert_eq!(days.len(), if client == "codex" { 3 } else { 0 });
                assert!(shared
                    .panel_days(BTreeMap::new(), client, false, &|| false)
                    .is_err());
            }
            tx.send(()).ok();
        });
        let result = rx.recv_timeout(Duration::from_secs(3));
        drop(writer);
        assert!(result.is_ok(), "读取已发布数据不应等待正在采集的任务");
    });
}
