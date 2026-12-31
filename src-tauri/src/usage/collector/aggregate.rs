//! 同一份逐笔计量同时给出用量、价格、活跃时间和速度。
use super::*;
use chrono::{NaiveDate, TimeZone};

// 同一会话的稀疏观测间隔超过三分钟就另起一段，并发请求的耗时不能反复累加。
fn active_times(
    spans: HashMap<Arc<str>, Vec<(i64, i64)>>,
    days: &mut BTreeMap<String, (usize, Option<u64>)>,
) {
    // 同一轮汇总的同一个本地日共用次日边界。按日期取值，夏令时切换日不能直接加 24 小时。
    let mut calendar = report::calendar::Calendar::default();
    let mut ends = HashMap::new();
    let mut add = |mut begin: i64, end: i64| {
        while begin < end {
            let Some((time, day)) = calendar.at(begin) else {
                break;
            };
            let date = time.date_naive();
            let boundary = ends.entry(date).or_insert_with(|| {
                let tomorrow = date.succ_opt()?.and_hms_opt(0, 0, 0)?;
                Local
                    .from_local_datetime(&tomorrow)
                    .earliest()
                    .or_else(|| {
                        Local
                            .from_local_datetime(&(tomorrow + chrono::Duration::hours(1)))
                            .earliest()
                    })
                    .map(|v| v.timestamp_millis())
            });
            let Some(next) = boundary.filter(|&n| n > begin) else {
                break;
            };
            let stop = next.min(end);
            if let Some((_, ms)) = days.get_mut(day.as_ref()) {
                *ms.get_or_insert(0) += (stop - begin) as u64;
            }
            begin = stop;
        }
    };
    for ranges in spans.into_values() {
        for (start, stop) in ranges {
            add(start, stop);
        }
    }
}

pub(super) fn model_label(raw: &str) -> String {
    let mut name = raw.to_lowercase();
    if let Some((base, tier)) = name.strip_suffix(')').and_then(|s| s.rsplit_once('(')) {
        if !base.is_empty()
            && base.trim() == base
            && matches!(
                tier,
                "minimal" | "low" | "medium" | "high" | "xhigh" | "auto" | "none"
            )
        {
            name.truncate(base.len());
        }
    }
    if let Some((base, date)) = name.rsplit_once('-') {
        if !base.is_empty() && date.len() == 8 && date.bytes().all(|n| n.is_ascii_digit()) {
            name.truncate(base.len());
        }
    }
    if name.contains("claude") {
        let bytes = name.as_bytes();
        let positions = bytes
            .windows(3)
            .enumerate()
            .filter_map(|(i, s)| {
                (s[1] == b'.' && s[0].is_ascii_digit() && s[2].is_ascii_digit()).then_some(i + 1)
            })
            .collect::<Vec<_>>();
        for pos in positions {
            name.replace_range(pos..=pos, "-");
        }
        if let Some(rest) = name.strip_prefix("anthropic/claude-") {
            let parts = rest.split('-').collect::<Vec<_>>();
            if let [major, minor, family @ ("sonnet" | "haiku" | "opus")] = parts.as_slice() {
                return format!("claude-{family}-{major}-{minor}");
            }
        }
    }
    name
}

type Key = (NaiveDate, Arc<str>, Arc<str>, Arc<str>);

#[derive(Clone, Default)]
pub(super) struct Summary {
    groups: BTreeMap<Key, Group>,
    last: HashMap<(NaiveDate, Arc<str>), i64>,
    spans: HashMap<Arc<str>, Vec<(i64, i64)>>,
}

pub(super) fn rollup<'a>(
    provider: &str,
    rows: impl Iterator<Item = &'a Reading>,
    source: &mut SourceData,
    current: &dyn Fn() -> bool,
) -> Result<()> {
    let mut batch = Summary::default();
    batch.add(provider, rows, current)?;
    batch.publish(source)
}

impl Summary {
    pub(super) fn add<'a>(
        &mut self,
        provider: &str,
        rows: impl Iterator<Item = &'a Reading>,
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        let Self {
            groups,
            last,
            spans,
        } = self;
        let mut seen = HashSet::new();
        let mut calendar = report::calendar::Calendar::default();
        let prices = pricing::Prices::new();
        let mut models = HashMap::<&str, Arc<str>>::new();
        for row in rows {
            if !current() {
                return Err("采集已取消");
            }
            let t = row.tokens;
            let total = t.total();
            if (total == 0 && provider != "claude")
                || row.identity.is_some_and(|key| !seen.insert(key))
            {
                continue;
            }
            if total >= 1 << 53
                || t.read.saturating_add(t.write) > t.input
                || t.reasoning > t.output
            {
                return Err(INVALID);
            }
            let Some((time, day)) = calendar.at(row.at) else {
                continue;
            };
            let date = time.date_naive();
            let session = row.session.as_ref();
            let dir = row.dir.as_ref();
            let model = models
                .entry(row.model.as_ref())
                .or_insert_with(|| model_label(&row.model).into())
                .clone();
            let model_ref = model.as_ref();
            if Path::new(model_ref).is_absolute() {
                return Err(INVALID);
            }
            let last_at = last.entry((date, row.session.clone())).or_insert(0);
            *last_at = row.at.max(*last_at);
            if row.at > 0 {
                spans
                    .entry(row.session.clone())
                    .or_default()
                    .push((row.at, row.at.saturating_add(row.span.max(0))));
            }
            let group = groups
                .entry((date, row.dir.clone(), row.session.clone(), model.clone()))
                .or_insert_with(|| {
                    let mut key = session_key(provider, session);
                    let rate_key = (provider == "gemini").then(|| std::mem::take(&mut key));
                    Group {
                        day: day.to_string(),
                        project: if Path::new(dir).is_absolute() {
                            project(dir)
                        } else {
                            String::new()
                        },
                        project_key: project_key(dir),
                        session: key,
                        model: safe_model(model.to_string()),
                        rate_key,
                        stats: report::Totals {
                            reasoning: Some(0),
                            ..Default::default()
                        },
                        standard_cost: Some(0.),
                        last_active_ms: 0,
                        timed_tokens: 0,
                        timed_ms: 0,
                        samples: 0,
                    }
                });
            // 每笔先计算标准报价，再按组求和。合计提示长度不能用于单次阶梯定价。
            let fields = report::Totals {
                input: t.input,
                output: t.output,
                read: t.read,
                write: t.write,
                calls: 1,
                total,
                reasoning: Some(t.reasoning),
                ..Default::default()
            };
            let cost = row.cost.unwrap_or_else(|| {
                let openai = row.origin.eq_ignore_ascii_case("openai")
                    || (row.origin.is_empty() && model.starts_with("gpt-"));
                let accelerated = openai
                    && model
                        .rsplit('/')
                        .next()
                        .is_some_and(|id| id.starts_with("gpt-") && id.ends_with("-fast"));
                let priced = if accelerated {
                    model.strip_suffix("-fast").unwrap_or(&model)
                } else {
                    &model
                };
                let base = pricing::standard_cost(&row.origin, priced, &fields, row.hourly)
                    .unwrap_or_else(|| {
                        pricing::charge(&prices, provider, priced, &day, &fields, None).priced_usd
                    });
                if openai && (row.fast || accelerated) {
                    base * 2.
                } else {
                    base
                }
            });
            if cost.is_finite() && cost >= 0. {
                *group.standard_cost.get_or_insert(0.) += cost;
            }
            let stats = &mut group.stats;
            stats.total = stats
                .total
                .checked_add(total)
                .filter(|v| *v < 1 << 53)
                .ok_or(INVALID)?;
            stats.calls += usize::from(!row.supplement);
            stats.input += t.input;
            stats.output += t.output;
            stats.read += t.read;
            stats.write += t.write;
            *stats.reasoning.get_or_insert(0) += t.reasoning;
            if row.measured > 0 && total > 0 {
                group.samples += 1;
                group.timed_tokens += total;
                group.timed_ms = group.timed_ms.saturating_add(row.measured);
                stats.timed_output += t.output;
                if stats.timed_output > 0 {
                    stats.duration = group.timed_ms;
                }
            }
        }
        // 汇总时就合并相邻活跃区间，追加时只保留区间边界。跨日拆分仍在最终发布时进行。
        for ranges in spans.values_mut() {
            ranges.sort_unstable();
            ranges.dedup_by(|next, prior| {
                if next.0 > prior.1.saturating_add(180_000) {
                    return false;
                }
                prior.1 = prior.1.max(next.1);
                true
            });
            if ranges.len() * 4 < ranges.capacity() {
                ranges.shrink_to_fit()
            }
        }
        Ok(())
    }

    // 只合并调用方已确认会话不相交的文件，原始标准费在最终发布前不再舍入。
    pub(super) fn include(&mut self, other: &Self) {
        self.groups.extend(other.groups.clone());
        self.last.extend(other.last.clone());
        self.spans.extend(other.spans.clone());
    }

    pub(super) fn publish(self, source: &mut SourceData) -> Result<()> {
        let Self {
            groups,
            last,
            spans,
        } = self;
        let days = groups
            .iter()
            .filter_map(|(k, g)| (g.stats.total > 0).then_some(k.0))
            .collect::<HashSet<_>>();
        for ((date, _, session, _), mut group) in groups {
            group.last_active_ms = last[&(date, session)];
            source.activity.entry(group.day.clone()).or_default().0 += group.stats.calls;
            // 总量为零的日期只出现在活跃日表。无法归属到任何请求的分组转入原有逐笔读取。
            if !days.contains(&date) {
                continue;
            }
            if group.stats.calls == 0 {
                return Err(INVALID);
            }
            // 原有分组金额经过一次 JSON 往返。保留这个舍入点，避免分时图和日汇总在半单位处进位不同。
            if let Some(cost) = group.standard_cost.filter(|&cost| cost > 0.) {
                let decimal = serde_json::to_string(&cost).map_err(|_| INVALID)?;
                group.standard_cost = Some(serde_json::from_str(&decimal).map_err(|_| INVALID)?);
            }
            source.groups.push(group);
        }
        source.groups.sort_by(|a, b| {
            a.day.cmp(&b.day).then_with(|| {
                b.standard_cost
                    .unwrap_or_default()
                    .total_cmp(&a.standard_cost.unwrap_or_default())
            })
        });
        active_times(spans, &mut source.activity);
        Ok(())
    }
}
