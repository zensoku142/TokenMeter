//! 细环仅接收平台级状态。最近一次真实会话事件决定有效期，复制文件或刷新额度不能续期。
use super::*;
use crate::tasks::{activity, dsh};

const ACTIVE_MS: i64 = 10 * 60 * 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Activity {
    Idle,
    Running,
    Waiting,
}

type Turn = (i64, bool, bool); // 事件时间、运行中、等待输入
type States = BTreeMap<String, Activity>;
type Recent = HashMap<PathBuf, (SystemTime, u64, Option<Turn>)>;

#[derive(Default)]
pub(super) struct Tracker {
    selected: Arc<Vec<String>>,
    turns: BTreeMap<String, Vec<Turn>>,
    recent: HashMap<String, Recent>,
    sent: States,
    harness: dsh::Scanner,
}

impl Tracker {
    pub(super) fn select(&mut self, selected: &Arc<Vec<String>>) -> bool {
        if Arc::ptr_eq(selected, &self.selected) {
            return false;
        }
        *self = Self {
            selected: selected.clone(),
            ..Self::default()
        };
        true
    }

    pub(super) fn observe(&mut self, client: &str, root: &Path) {
        let provider = if client == "dsh" { "deepseek" } else { client };
        if !self.selected.iter().any(|p| p == provider) {
            return;
        }
        let turns = if client == "dsh" {
            self.harness.ring_turns(root).collect()
        } else {
            recent_turns(client, root, self.recent.entry(client.into()).or_default())
        };
        self.turns.insert(provider.into(), turns);
    }

    pub(super) fn changes(&mut self, first: bool) -> Option<&States> {
        if self.selected.is_empty() {
            return None;
        }
        let now = Utc::now().timestamp_millis();
        let next: States = self
            .turns
            .iter()
            .filter_map(|(provider, turns)| {
                let status = aggregate(turns, now)?;
                Some((provider.clone(), status))
            })
            .collect();
        if !first && next == self.sent {
            return None;
        }
        self.sent = next;
        Some(&self.sent)
    }
}

fn aggregate(turns: &[Turn], now: i64) -> Option<Activity> {
    // 同时有多个工作区时优先提示待答问题。未知或过期的运行状态不冒充空闲。
    turns
        .iter()
        .filter_map(|&(at, running, waiting)| {
            if at <= 0 || at > now || now - at >= ACTIVE_MS {
                return None;
            }
            Some(if waiting {
                Activity::Waiting
            } else if running {
                Activity::Running
            } else {
                Activity::Idle
            })
        })
        .max()
}

fn recent_turns(client: &str, root: &Path, cache: &mut Recent) -> Vec<Turn> {
    let dir = if client == "codex" {
        "sessions"
    } else {
        "projects"
    };
    if !activity::plain_dir(root) || !activity::plain_dir(&root.join(dir)) {
        return vec![];
    }
    // Windows 的长期开启文件可能一直保留打开时的修改时间，但长度仍会变化。
    // 记住每份日志的时间和长度，首轮只读最近的文件，后续优先检查实际追加的文件。
    let previous = std::mem::take(cache);
    let mut changed = Vec::new();
    for entry in WalkDir::new(root.join(dir))
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| !e.file_type().is_dir() || activity::plain_dir(e.path()))
        .flatten()
    {
        if !entry.file_type().is_file() || entry.path().extension().is_none_or(|ext| ext != "jsonl")
        {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(time) = meta.modified() else { continue };
        let path = entry.into_path();
        if let Some(old) = previous
            .get(&path)
            .filter(|old| (old.0, old.1) == (time, meta.len()))
        {
            cache.insert(path, *old);
        } else {
            changed.push((previous.contains_key(&path), time, meta.len(), path));
        }
    }
    changed.sort_unstable_by_key(|(known, time, ..)| std::cmp::Reverse((*known, *time)));
    for (index, (_, modified, len, path)) in changed.into_iter().enumerate() {
        // 仍限制单批读尾预算。是否活跃只认日志内的事件时间，不因复制文件点亮。
        let turn = if index < 16 {
            path.strip_prefix(root).ok().and_then(|relative| {
                let data = activity::read_tail(root, relative)?;
                if client == "codex" {
                    report::snapshot::ring_codex_turn(&data, relative)
                } else {
                    project_turn(client, &data)
                }
            })
        } else {
            None
        };
        cache.insert(path, (modified, len, turn));
    }
    cache.values().filter_map(|entry| entry.2).collect()
}

// 不反序列化对话正文或工具参数。只认已知的开始、等待和结束事件。
#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(default)]
    timestamp: Value,
    role: Option<&'a str>,
}

#[derive(Deserialize)]
struct ClaudeReply {
    message: Message,
}

#[derive(Deserialize)]
struct Message {
    stop_reason: String,
}

fn project_turn(client: &str, data: &[u8]) -> Option<Turn> {
    let mut ended = false;
    for line in data.rsplit(|&b| b == b'\n') {
        let Ok(e) = serde_json::from_slice::<Event>(line) else {
            continue;
        };
        if !ended {
            ended = match (client, e.kind) {
                ("workbuddy", "turn-metrics") | ("claude", "message_stop") => true,
                ("workbuddy", "message") if e.role == Some("user") => false,
                ("claude", "user" | "message_start" | "message_delta" | "tool_result") => false,
                ("claude", "assistant") => {
                    let Ok(reply) = serde_json::from_slice::<ClaudeReply>(line) else {
                        continue;
                    };
                    match reply.message.stop_reason.as_str() {
                        "tool_use" => false,
                        "end_turn" | "stop_sequence" | "max_tokens" => true,
                        _ => continue,
                    }
                }
                _ => continue,
            };
        }
        // 部分 turn-metrics 只有耗时。沿用本轮最后一条有效时间，绝不用文件复制时间。
        if let Some(at) = e.timestamp.as_i64().or_else(|| {
            DateTime::parse_from_rfc3339(e.timestamp.as_str()?)
                .ok()
                .map(|t| t.timestamp_millis())
        }) {
            return Some((at, !ended, false));
        }
        if !ended {
            return None;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn ring_activities_follow_turns_and_expire_without_new_events() {
        let now = 1_800_000_000_000;
        let run = (now - 10, true, false);
        let end = (now, false, false);
        assert_eq!(aggregate(&[run, end], now), Some(Activity::Running));
        assert_eq!(
            aggregate(&[run, (now - 1, true, true), end], now),
            Some(Activity::Waiting)
        );
        assert_eq!(aggregate(&[end], now), Some(Activity::Idle));
        assert_eq!(aggregate(&[run], now + ACTIVE_MS), None);
        assert_eq!(aggregate(&[(now + 1, true, false)], now), None);
    }

    #[test]
    fn ring_tracks_open_files_even_when_windows_keeps_an_old_write_time() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        fs::create_dir(&sessions).unwrap();
        let mut file = File::create(
            sessions.join("rollout-2026-12-28T10-00-00-00000000-0000-4000-8000-000000000001.jsonl"),
        )
        .unwrap();
        let old = SystemTime::now() - Duration::from_secs(4 * 3600);
        let mut cache = Recent::default();
        let now = Utc::now().timestamp_millis();
        for (event, expected) in [
            ("task_started", Activity::Running),
            ("task_complete", Activity::Idle),
            ("task_started", Activity::Running),
        ] {
            writeln!(
                file,
                "{}",
                serde_json::json!({"type":"event_msg","timestamp":now,"payload":{"type":event}})
            )
            .unwrap();
            file.flush().unwrap();
            file.set_modified(old).unwrap();
            let turns = recent_turns("codex", dir.path(), &mut cache);
            assert_eq!(aggregate(&turns, now), Some(expected));
            // 活跃日志可能在按文件时间排序时排到第 16 名之外。
            for i in 2..22 {
                let path = sessions.join(format!(
                    "rollout-2026-12-28T10-00-00-00000000-0000-4000-8000-{i:012}.jsonl"
                ));
                if !path.exists() {
                    fs::write(path, b"{}\n").unwrap();
                }
            }
        }
    }

    #[test]
    fn ring_codex_reacts_to_confirmed_input_and_completion_without_reading_archives() {
        let root = tempfile::tempdir().unwrap();
        let now = Utc::now().timestamp_millis();
        let dir = root.path().join("sessions");
        fs::create_dir(&dir).unwrap();
        let name = "rollout-2026-12-28T10-00-00-00000000-0000-4000-8000-000000000001.jsonl";
        let mut file = File::create(dir.join(name)).unwrap();
        let mut tracker = Tracker::default();
        let selected = Arc::new(vec!["codex".to_owned()]);
        assert!(tracker.select(&selected));
        for (kind, event, expected) in [
            ("event_msg", "task_started", Activity::Running),
            ("response_item", "function_call", Activity::Waiting),
            ("response_item", "function_call_output", Activity::Running),
            ("event_msg", "task_complete", Activity::Idle),
        ] {
            writeln!(
                file,
                "{}",
                serde_json::json!({"timestamp":now,"type":kind,"payload":{
                    "type":event,"name":"request_user_input","call_id":"test"
                }})
            )
            .unwrap();
            file.flush().unwrap();
            tracker.observe("codex", root.path());
            assert_eq!(tracker.changes(false).unwrap()["codex"], expected);
            assert!(tracker.changes(false).is_none());
        }
        drop(file);
        fs::rename(dir, root.path().join("archived_sessions")).unwrap();
        tracker.observe("codex", root.path());
        assert!(tracker.changes(false).unwrap().is_empty());
        assert!(!tracker.select(&selected));
        assert!(tracker.select(&Arc::default()));
        assert!(tracker.changes(true).is_none());
    }

    #[test]
    fn ring_codex_desktop_uses_the_thread_id_for_two_id_rollouts() {
        let thread = "00000000-0000-4000-8000-000000000001";
        let session = "00000000-0000-4000-8000-000000000002";
        let file = |suffix: &str| {
            PathBuf::from(format!(
                "sessions/2026/12/28/rollout-2026-12-28T10-00-00-{thread}_{suffix}.jsonl"
            ))
        };
        let event = |id: &str, kind: &str, action: &str| {
            serde_json::json!({
                "timestamp":120, "type":kind, "payload":{"thread_id":id,"type":action}
            })
            .to_string()
        };
        let read = |text: &str| report::snapshot::ring_codex_turn(text.as_bytes(), &file(session));
        let work = event(thread, "response_item", "custom_tool_call");
        assert_eq!(read(&work), Some((120, true, false)));
        assert_eq!(
            read(&event(session, "response_item", "custom_tool_call")),
            None
        );
        assert_eq!(
            read(&event(thread, "event_msg", "task_complete")),
            Some((120, false, false))
        );
        assert_eq!(
            report::snapshot::ring_codex_turn(work.as_bytes(), &file("not-an-id")),
            None
        );
    }

    #[test]
    fn ring_long_codex_turn_recognizes_work_but_not_token_refreshes() {
        let file = Path::new(
            "sessions/rollout-2026-12-28T10-00-00-00000000-0000-4000-8000-000000000001.jsonl",
        );
        let refresh = br#"{"timestamp":150,"type":"event_msg","payload":{"type":"token_count"}}"#;
        let work = br#"{"timestamp":120,"type":"response_item","payload":{"type":"reasoning"}}"#;
        assert_eq!(report::snapshot::ring_codex_turn(refresh, file), None);
        let tail = [&work[..], b"\n", refresh].concat();
        assert_eq!(
            report::snapshot::ring_codex_turn(&tail, file),
            Some((120, true, false))
        );
    }

    #[test]
    fn ring_project_state_ignores_usage_and_follows_explicit_turn_boundaries() {
        let user =
            br#"{"type":"message","role":"user","timestamp":123,"message":{"content":"private"}}"#;
        assert_eq!(project_turn("workbuddy", user), Some((123, true, false)));
        assert_eq!(
            project_turn(
                "workbuddy",
                br#"{"type":"message","role":"user","timestamp":456,"message":"text"}"#
            ),
            Some((456, true, false))
        );
        let done = [
            &user[..],
            b"\n",
            br#"{"type":"turn-metrics","durationMs":42}"#,
        ]
        .concat();
        assert_eq!(project_turn("workbuddy", &done), Some((123, false, false)));
        assert_eq!(
            project_turn("workbuddy", br#"{"type":"usage","timestamp":125}"#),
            None
        );
        assert_eq!(project_turn("claude",br#"{"type":"assistant","timestamp":"2026-01-01T00:00:00Z","message":{"stop_reason":"end_turn"}}"#),Some((1767225600000,false,false)));
        assert_eq!(
            project_turn(
                "claude",
                br#"{"type":"assistant","timestamp":100,"message":{"stop_reason":"tool_use"}}"#
            ),
            Some((100, true, false))
        );
    }
}
