"""只读本机 Google 编程工具的用量元数据，不保留对话、路径或登录信息。"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
from collections import defaultdict
from contextlib import closing
from copy import deepcopy
from dataclasses import replace
from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path

from api.providers.base import QuotaMetric
from data.local_usage import MAX_LINE_BYTES, LocalUsage, LocalUsageScanner


def usage_files(provider: str, root: Path):
    if provider == "antigravity":
        for client in ("antigravity", "antigravity-ide", "antigravity-cli", "antigravity-acp"):
            yield from (root / client / "conversations").glob("*.db")
        return
    # 每个项目只枚举一次 chats。相同读数按原顺序优先使用顶层 JSONL，其次子目录，最后旧版 JSON。
    nested, legacy = [], []
    for path in (root / "tmp").glob("*/chats/*"):
        if path.match("*.jsonl"):
            yield path
        elif path.match("session-*.json"):
            legacy.append(path)
        elif path.is_dir():
            nested.append(path)
    for directory in nested:
        yield from directory.glob("*.jsonl")
    yield from legacy


def _varint(blob, pos):
    value = 0
    for shift in range(0, 64, 7):
        if pos >= len(blob):
            break
        byte = blob[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError("Invalid varint")


def _fields(blob):
    # 只解码用量所需的 varint 和长度字段，跳过浮点数。子消息用视图，避免复制提示词和工具正文。
    buf = memoryview(blob)
    pos = 0
    while pos < len(buf):
        tag, pos = _varint(buf, pos)
        number, wire = tag >> 3, tag & 7
        if not number:
            raise ValueError("Invalid field")
        if wire == 0:
            value, pos = _varint(buf, pos)
            yield number, value
        elif wire == 2:
            size, pos = _varint(buf, pos)
            if size > len(buf) - pos:
                raise ValueError("Truncated field")
            yield number, buf[pos:pos + size]
            pos += size
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
        else:
            raise ValueError("Unknown wire type")


def _number(fields, key):
    value = fields.get(key, 0)
    if type(value) is not int or not 0 <= value < 2**53:
        raise ValueError("Invalid count")
    return value


def _name(value):
    if isinstance(value, memoryview) and len(value) <= 128:
        value = bytes(value).decode("utf-8", errors="replace")
    return value if isinstance(value, str) and re.fullmatch(r"[\w .:/()+-]{1,128}", value) else "unknown"


def _antigravity_rows(path, data):
    # 没有共享内存文件时用 immutable 避免 SQLite 建立辅助文件。有未合并的 WAL 则等下轮再读。
    uri = path.resolve().as_uri() + "?mode=ro"
    if not Path(f"{path}-shm").exists():
        wal = Path(f"{path}-wal")
        if wal.exists() and wal.stat().st_size:
            raise ValueError("Pending WAL")
        uri += "&immutable=1"
    with closing(sqlite3.connect(uri, uri=True, timeout=0.2)) as db:
        db.execute("PRAGMA query_only = ON")
        db.execute("PRAGMA trusted_schema = OFF")
        times = {}
        # 同一条生成可关联多个步骤，只取时间，不读取 step_payload。
        for index, meta in db.execute("SELECT idx, metadata FROM steps WHERE length(metadata) <= 1048576"):
            try:
                created = dict(_fields(meta)).get(1)
                if created:
                    times[index] = _number(dict(_fields(created)), 1)
            except (TypeError, ValueError):
                continue
        for index, blob in db.execute("SELECT idx, data FROM gen_metadata WHERE length(data) <= 16777216"):
            try:
                record = dict(_fields(blob))
                chat = dict(_fields(record.get(1, b"")))
                usage = dict(_fields(chat.get(4, b"")))
                # Antigravity 输入分项互斥，输出总数已含思考部分，二者各自只计一次。
                read, write = _number(usage, 5), _number(usage, 4)
                inputs = _number(usage, 2) + read + write
                output = _number(usage, 3) or _number(usage, 9) + _number(usage, 10)
                if not inputs + output:
                    continue
                step = record.get(2, b"")
                seconds = times.get(step) if isinstance(step, int) else None
                if isinstance(step, memoryview):
                    pos = 0
                    while not seconds and pos < len(step):
                        key, pos = _varint(step, pos)
                        seconds = times.get(key)
                if not seconds:
                    # 部分版本在生成元数据内直接提供开始时间。不用文件修改时间回填历史。
                    start = dict(_fields(chat.get(9, b""))).get(4, b"")
                    seconds = _number(dict(_fields(start)), 1)
                if not seconds:
                    raise ValueError("Missing time")
                stamp = datetime.fromtimestamp(seconds).astimezone()
                model = _name(chat.get(19) or chat.get(21))
                response = usage.get(11)
                event = (hashlib.sha256(response).hexdigest() if isinstance(response, memoryview) and response
                         else f"{data.session}:{index}")
                data.record(event, LocalUsage(
                    "antigravity", data.session, "", stamp.date().isoformat(), model, inputs, output,
                    read, write, inputs + output, stamp.isoformat(),
                ))
            except (ValueError, TypeError, OverflowError, OSError):
                data.issues += 1


def _gemini_records(path, data):
    with path.open("rb") as stream:
        if path.suffix == ".json":
            # 早期 CLI 会把整个会话放在单个 JSON 中。与 JSONL 一样限制单次解析的大小。
            raw = stream.read(16 * 1024 * 1024 + 1)
            if len(raw) > 16 * 1024 * 1024:
                raise ValueError("Large chat")
            payload = json.loads(raw)
            if isinstance(payload, dict) and isinstance(payload.get("messages"), list):
                yield from payload["messages"]
            return
        while raw := stream.readline(MAX_LINE_BYTES + 1):
            if len(raw) > MAX_LINE_BYTES:
                while raw and not raw.endswith(b"\n"):
                    raw = stream.readline(MAX_LINE_BYTES + 1)
                data.issues += 1
                continue
            if b'"tokens"' in raw or b'"tokensSummary"' in raw:
                try:
                    yield json.loads(raw)
                except (ValueError, RecursionError):
                    data.issues += 1


def read_google_usage(provider, path, data):
    data.session = hashlib.sha256(path.stem.encode()).hexdigest()[:16]
    if provider == "antigravity":
        _antigravity_rows(path, data)
        return
    for message in _gemini_records(path, data):
        if not isinstance(message, dict) or message.get("type") not in (None, "gemini"):
            continue
        usage = message.get("tokens") or message.get("tokensSummary")
        if not isinstance(usage, dict):
            continue
        try:
            stamp = datetime.fromisoformat(message["timestamp"]).astimezone()
            # Gemini CLI 的 input 已含缓存命中，不能再加 cached。
            inputs = (_number(usage, "input") or _number(usage, "inputTokens")) + _number(usage, "tool")
            output = (_number(usage, "output") or _number(usage, "outputTokens")) + _number(usage, "thoughts")
            read = _number(usage, "cached") or _number(usage, "cachedTokens")
            total = _number(usage, "total") or _number(usage, "totalTokens") or inputs + output
            if total <= 0 or read > inputs:
                continue
            event = message.get("id") or f"{data.session}:{stamp.isoformat()}"
            # 同一回复可追加更新，.json 迁到 .jsonl 也可能保留原件。
            data.record(hashlib.sha256(event.encode()).hexdigest(), LocalUsage(
                "gemini", data.session, "", stamp.date().isoformat(), _name(message.get("model")),
                inputs, output, read, 0, total, stamp.isoformat(),
            ))
        except (KeyError, AttributeError, TypeError, ValueError, OverflowError, OSError):
            data.issues += 1


# 按请求发生日期匹配公开的文本 API 标准价（美元/百万 Token），仅作等价估算。
# https://ai.google.dev/gemini-api/docs/pricing · https://platform.claude.com/docs/en/about-claude/pricing
def estimate_usd(row: LocalUsage) -> float | None:
    model = row.model.lower().replace(" ", "-")
    if model in {"gemini-4-carbon", "gemini-4-argon"}:
        rates = (2, 10, .10) if row.day < "2026-12-01" else (4, 20, .20)
    elif model == "gemini-4-neon":
        rates = (3, 15, .15)
    elif model == "gemini-4-hydrogen":
        rates = (1.5, 7.5, .075)
    elif model == "gemini-3.8-flash":
        rates = (.75, 3.75, .075) if row.day < "2027-01-01" else (1.5, 7.5, .15)
    elif model == "gemini-3.1-pro-preview":
        rates = (2, 12, .20) if row.input <= 200_000 else (4, 18, .40)
    elif model == "gemini-2.5-pro":
        rates = (1.25, 10, .125) if row.input <= 200_000 else (2.5, 15, .25)
    elif model == "gemini-2.5-flash":
        rates = (.30, 2.50, .03)
    elif model in {"claude-opus-5-5", "claude-opus-5.5"}:
        rates = (4, 20, .20)
    elif model in {"claude-sonnet-5-5", "claude-sonnet-5.5"}:
        rates = (2, 10, .10)
    else:
        return None
    if row.input + row.output != row.total or row.cache_write:
        return None
    return ((row.input - row.cache_read) * rates[0] + row.output * rates[1] + row.cache_read * rates[2]) / 1e6


def _summary(rows):
    total = sum(row.total for row in rows)
    costs = [estimate_usd(row) for row in rows]
    # 任一模型缺价时不显示误导性的部分合计。次数按有用量的生成记录计算。
    detail = f"{len(rows):,} 次调用"
    if rows and None not in costs:
        usd = sum(value for value in costs if value is not None)
        amount = "<$0.01" if 0 < usd < .01 else f"${usd:,.2f}"
        detail += f" · 估算 {amount}"
    return total, detail


def _aggregate_usage(rows: list[LocalUsage], today: date):
    by_day = defaultdict(int)
    recent = defaultdict(lambda: defaultdict(list))
    start = (today - timedelta(days=6)).isoformat()
    end = today.isoformat()
    for row in rows:
        by_day[row.day] += row.total
        if start <= row.day <= end:
            recent[row.day][row.model].append(row)
    daily_models = []
    for day, groups in sorted(recent.items()):
        values = []
        for model, group in groups.items():
            total, detail = _summary(group)
            hit = sum(row.cache_read for row in group)
            values.append(dict(date=day, model=model, tokens=total, total_tokens=total, cache_hit_tokens=hit,
                               cache_miss_tokens=sum(row.input for row in group) - hit,
                               output_tokens=sum(row.output for row in group), local_detail=detail))
        daily_models.append({"date": day, "models": values})
    stats = []
    breakdowns = {}
    for days, title in ((1, "今日 Token"), (7, "7日 Token"), (30, "30日 Token"), (0, "累计 Token 数")):
        first = (today - timedelta(days=days - 1)).isoformat() if days else ""
        period = [row for row in rows if first <= row.day <= end]
        total, detail = _summary(period)
        stats.append(QuotaMetric(title, f"{total:,}" if period else "--", detail if period else "",
                                 raw_value=total if period else None, value_kind="local_tokens"))
        if days == 1:
            continue
        # 详情切换区间只重绘聚合结果，不把原始会话带入 UI 线程。
        breakdown = []
        for kind, limit in (("model", 10), ("session", 3)):
            groups = defaultdict(list)
            for row in period:
                groups[getattr(row, kind)].append(row)
            ranked = sorted(groups.items(), key=lambda item: -sum(r.total for r in item[1]))
            for name, group in ranked[:limit]:
                total, detail = _summary(group)
                if kind == "session":
                    name = f"{group[0].day} · #{name[:6]}"
                breakdown.append(QuotaMetric(name, f"{total:,} Token", detail, total, kind))
        breakdowns[days] = breakdown
    daily = [{"date": day, "tokens": value} for day, value in sorted(by_day.items())]

    # 同一个日志快照可能同时显示多个额度周期。只缓存最近几组区间的本机汇总，不保存账号或窗口对象。
    @lru_cache(maxsize=8)
    def window_detail(prefixes, lower, upper):
        matching = [r for r in rows if r.provider == "antigravity" and r.model.lower().startswith(prefixes)
                    and lower <= datetime.fromisoformat(r.timestamp).timestamp() < upper]
        if not matching:
            return ""
        total, detail = _summary(matching)
        return f"本机 · {total:,} Token · {detail}"

    return daily, daily_models, breakdowns, stats, window_detail


_scanners = {name: LocalUsageScanner() for name in ("gemini", "antigravity")}
_reports = {}
_scan_lock = threading.Lock()


def attach_usage(data, provider: str, today: date) -> None:
    root = Path.home() / ".gemini"
    roots = {"antigravity": root, "gemini": root} if provider == "antigravity" else {provider: root}
    with _scan_lock:
        scanner = _scanners[provider]
        rows = scanner.scan(roots)
        issues = scanner.issues
        if not rows:
            _reports.pop(provider, None)
            return
        # 扫描器只在记录不变时复用列表。按来源仅保留当天一份汇总，跨天必须重算滚动区间。
        cached = _reports.get(provider)
        if cached is None or cached[0] is not rows or cached[1] != today:
            cached = _reports[provider] = (rows, today, _aggregate_usage(rows, today))
        daily, models, breakdowns, stats, window_detail = cached[2]

    # UI 可修改返回的列表和字典。只复制汇总，冻结的 QuotaMetric 可共享，异常数按本轮读取。
    start, end = (today - timedelta(days=6)).isoformat(), today.isoformat()
    data.daily_usage = [row.copy() for row in daily]
    data.weekly_usage = [row for row in data.daily_usage if start <= row["date"] <= end]
    data.daily_model_usage = deepcopy(models)
    data.local_breakdown = {days: group.copy() for days, group in breakdowns.items()}
    data.activity_source = data.weekly_activity_source = data.statistics_source = "device"
    data.quota_statistics = stats.copy()
    if issues:
        data.quota_statistics.append(QuotaMetric("读取异常", str(issues)))
    # 登录状态和额度周期可以独立变化，不能沿用前一次连接的窗口明细。
    for index, window in enumerate(data.quota_windows):
        if not window.resets_at or not window.window_minutes or data.is_stale or window.detail:
            continue
        lower = (window.resets_at - timedelta(minutes=window.window_minutes)).timestamp()
        upper = window.resets_at.timestamp()
        # 仅在已知周期内按模型族归集本机调用。不能把别组或重置前的调用归入当前额度。
        prefixes = {"gemini": ("gemini",), "3p": ("claude", "gpt")}.get(window.id.split("-")[0])
        if not prefixes or not lower <= datetime.now().timestamp() < upper:
            continue
        if detail := window_detail(prefixes, lower, upper):
            data.quota_windows[index] = replace(window, detail=detail)
