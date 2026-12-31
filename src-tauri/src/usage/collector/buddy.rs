//! WorkBuddy 只以项目日志里的请求用量计费。积分、余额和上下文占用不在此处读取。
use super::*;

fn usage(data: &Value) -> Tokens {
    let first = |keys: &[&str]| keys.iter().find_map(|k| data.get(*k)).map(unsigned);
    let positive = |keys: &[&str]| {
        keys.iter()
            .map(|k| unsigned(&data[*k]))
            .find(|&v| v > 0)
            .unwrap_or_default()
    };
    let read = positive(workbuddy::READ);
    let write = positive(workbuddy::WRITE);
    let reasoning = first(&[
        "completion_thinking_tokens",
        "completionThinkingTokens",
        "reasoningTokens",
    ])
    .unwrap_or_default();
    let output = first(workbuddy::OUTPUT).unwrap_or_default();
    let input = first(&["cachedMissTokens", "cacheMissTokens"]).unwrap_or_else(|| {
        let n = first(workbuddy::INPUT).unwrap_or_default();
        if first(&["total_tokens", "totalTokens"]) == Some(n + output) {
            n.saturating_sub(read)
        } else {
            n
        }
    });
    Tokens {
        input: input + read + write,
        output: output + reasoning,
        read,
        write,
        reasoning,
    }
}

fn split_time(rows: &mut [Reading], duration: i64) {
    if duration <= 0 {
        return;
    }
    let mut measured = rows
        .iter_mut()
        .filter(|r| r.tokens.output > 0)
        .collect::<Vec<_>>();
    let count = measured.len() as i64;
    let generated = measured
        .iter()
        .map(|r| u128::from(r.tokens.output))
        .sum::<u128>();
    if let Some((last, rest)) = measured.split_last_mut() {
        // 有足够毫秒时先给每笔保留 1 ms，再按输出量分摊，最后一笔吸收舍入差。
        let floor = i64::from(duration >= count);
        let per_turn = (duration - count * floor) as u128;
        let mut remainder = duration;
        for row in rest {
            row.measured = floor + (per_turn * u128::from(row.tokens.output) / generated) as i64;
            remainder -= row.measured;
        }
        last.measured = remainder;
    }
}

pub(super) fn read(
    path: &Path,
    (size, mtime): (u64, SystemTime),
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let mut log = Log::default();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let (file, _) = open_log(path)?;
    let mut begin = 0;
    let mut by_event = HashMap::<[u8; 32], usize>::new();
    workbuddy::visit(file.take(size), |v| {
        if !current() {
            return Err(std::io::ErrorKind::Interrupted.into());
        }
        if v["type"] == "turn-metrics" {
            split_time(
                &mut log.rows[begin..],
                v["durationMs"].as_i64().unwrap_or_default(),
            );
            begin = log.rows.len();
        }
        if v["type"] == "message" && v["role"] == "user" {
            begin = log.rows.len();
        }
        let Some(raw) = workbuddy::usage(&v) else {
            return Ok(());
        };
        let tokens = usage(raw);
        if tokens.total() == 0 {
            return Ok(());
        }
        let session = v["sessionId"].as_str().unwrap_or(stem);
        let model = workbuddy::model(&v);
        let identity =
            workbuddy::message_id(&v).map(|id| Sha256::digest(format!("{session}\0{id}")).into());
        let item = Reading {
            at: v["timestamp"].as_i64().unwrap_or_else(|| modified(mtime)),
            session: session.into(),
            model: if model.trim().is_empty() {
                "workbuddy"
            } else {
                model
            }
            .into(),
            identity,
            tokens,
            dir: workbuddy::workspace(text(&v["cwd"]))
                .unwrap_or_default()
                .into(),
            ..Default::default()
        };
        let mut pos = log.rows.len();
        if let Some(key) = identity {
            pos = *by_event.entry(key).or_insert(pos)
        }
        // 同一次请求有时被复制到另一个会话。跨会话去重必须同时匹配两种 ID 和事件时间。
        if let (Some(id), Some(event), Some(ts)) = (
            v["providerData"]["messageId"].as_str(),
            v["id"].as_str(),
            v["timestamp"].as_i64(),
        ) {
            if !id.trim().is_empty() && !event.trim().is_empty() {
                log.copies
                    .push((pos, Sha256::digest(format!("{ts}\0{event}\0{id}")).into()));
            }
        }
        if pos == log.rows.len() {
            log.rows.push(item)
        } else if log.rows[pos].tokens.total() <= tokens.total() {
            log.rows[pos] = item
        }
        Ok(())
    })
    .map_err(|_| INVALID)?;
    Ok(log)
}

pub(super) fn distinct(files: &Cache) -> Vec<&Reading> {
    let mut rows = Vec::new();
    let mut origins = Vec::new();
    let mut index = HashMap::new();
    for file in files.values() {
        let start = rows.len();
        rows.extend(file.rows.iter());
        origins.extend(start..rows.len());
        let ids = file
            .rows
            .iter()
            .enumerate()
            .filter_map(|(i, v)| Some((i, v.identity?)));
        for (offset, key) in ids.chain(file.copies.iter().copied()) {
            let current = start + offset;
            let Some(previous) = index.insert(key, current) else {
                continue;
            };
            let mut root = |mut at: usize| {
                while origins[at] != at {
                    origins[at] = origins[origins[at]];
                    at = origins[at];
                }
                at
            };
            let (left, right) = (root(previous), root(current));
            let rank = |i: usize| (rows[i].tokens.total(), std::cmp::Reverse(i));
            if rank(left) >= rank(right) {
                origins[right] = left
            } else {
                origins[left] = right
            }
        }
    }
    rows.into_iter()
        .enumerate()
        .filter_map(|(i, row)| (origins[i] == i).then_some(row))
        .collect()
}
