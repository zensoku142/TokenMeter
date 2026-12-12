"""Incremental, read-only local session statistics; never retain conversation text."""

from __future__ import annotations

import csv
import hashlib
import json
import sqlite3
import time
from contextlib import closing
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from data import history

MAX_LINE_BYTES = 2 * 1024 * 1024


@dataclass(frozen=True)
class LocalUsage:
    provider: str
    session: str
    project: str
    day: str
    model: str
    input: int
    output: int
    cache_read: int
    cache_write: int
    total: int
    # 旧快照没有请求时间，保留默认值以继续读取；新扫描保留时间供分时聚合。
    timestamp: str = ""
    duration_ms: int | None = None
    first_token_ms: int | None = None


@dataclass
class _CodexTiming:
    boundary: datetime | None = None
    last_token: datetime | None = None
    started: datetime | None = None
    output_at: datetime | None = None
    tool_at: datetime | None = None
    usage_end: tuple[datetime, dict] | None = None
    first_output_ms: int | None = None

    def observe(self, record: dict) -> None:
        payload = record.get("payload")
        if not isinstance(payload, dict):
            return
        kind, event = record.get("type"), payload.get("type")
        if kind == "event_msg" and event == "token_count":
            return
        try:
            stamp = datetime.fromisoformat(str(record.get("timestamp", "")).replace("Z", "+00:00")).astimezone()
        except (ValueError, OverflowError, OSError):
            return
        if kind == "event_msg" and event in {"task_started", "turn_aborted"}:
            # 中断的请求没有用量结算，下一轮不能继承它的起点。
            self.started = self.output_at = self.tool_at = self.usage_end = None
            self.first_output_ms = None
            self.boundary = max(self.boundary, stamp) if self.boundary else stamp
        elif kind == "event_msg" and event == "item_completed":
            item, started = payload.get("item"), payload.get("started_at_ms")
            # 完成时间不等于首字时间；仅使用日志明确记录的模型输出开始时刻。
            if (isinstance(item, dict) and item.get("type") in {"Reasoning", "AgentMessage"}
                    and type(started) is int and started >= 0
                    and (self.last_token is None or started > self.last_token.timestamp() * 1000)):
                self.first_output_ms = started if self.first_output_ms is None else min(self.first_output_ms, started)
        elif kind in {"session_meta", "turn_context"} or (
            kind == "response_item" and event == "message" and payload.get("role") != "assistant"
        ):
            self.boundary = max(self.boundary, stamp) if self.boundary else stamp
        elif kind == "response_item" and event in {"function_call_output", "custom_tool_call_output"}:
            self.boundary = max(self.boundary, stamp) if self.boundary else stamp
            self.tool_at = stamp if self.output_at else None
        elif kind == "response_item" and (
            event in {"reasoning", "function_call", "custom_tool_call"}
            or (event == "message" and payload.get("role") == "assistant")
        ):
            # 旧日志会在 token_count 后补写上一响应，不能把这些输出算进下一请求。
            if self.started is None and self.last_token and (stamp - self.last_token).total_seconds() <= 0.1:
                return
            if self.started is None:
                self.started = self.boundary
            self.output_at, self.tool_at = stamp, None
        elif kind == "token_usage_record" and isinstance(payload.get("usage"), dict):
            # 仅保留计数用于匹配随后到达的 token_count，不保留消息或工具正文。
            self.usage_end = (stamp, {name: payload["usage"].get(name) for name in (
                "input_tokens", "cached_input_tokens", "output_tokens",
            )})

    def finish(self, stamp: datetime, counts: dict[str, int]) -> tuple[int | None, int | None]:
        start, end = self.started or self.boundary, stamp
        first_output_ms = self.first_output_ms
        if self.usage_end and all(counts.get(name) == value for name, value in self.usage_end[1].items()):
            end = self.usage_end[0]
        elif self.tool_at and (stamp - self.tool_at).total_seconds() <= 0.1:
            # 部分旧日志在工具结束后才写用量，结束点须回退到模型输出，避免把工具耗时计入速度。
            end = self.output_at
        self.boundary = max(self.boundary, stamp) if self.boundary else stamp
        self.last_token = stamp
        self.started = self.output_at = self.tool_at = self.usage_end = None
        self.first_output_ms = None
        if start is None or end is None:
            return None, None
        duration = round((end - start).total_seconds() * 1000)
        # 与 CC 日志估算口径一致；异常短窗口或长时间休眠不能当作模型请求耗时。
        if not 100 <= duration <= 3_600_000:
            return None, None
        first_token = first_output_ms - round(start.timestamp() * 1000) if first_output_ms is not None else None
        if first_token is not None and not 0 <= first_token <= duration:
            first_token = None
        return duration, first_token


@dataclass
class _FileUsage:
    signature: tuple[int, ...]
    offset: int = 0
    session: str = ""
    project: str = ""
    model: str = ""
    issues: int = 0
    previous: dict[str, int] = field(default_factory=dict)
    events: dict[str, LocalUsage] = field(default_factory=dict)
    timing: _CodexTiming = field(default_factory=_CodexTiming)


def _count(value) -> int:
    # 异常值不能变成负 Token，也不能把浮点/布尔字段当有效整数。
    return value if type(value) is int and value >= 0 else 0


class LocalUsageScanner:
    """One worker owns a scanner; cached entries contain usage fields only."""

    def __init__(self):
        self.files: dict[tuple[str, Path], _FileUsage] = {}
        self.issues = 0
        self.read_failed = False
        self.changed = False
        self._last_rows: list[LocalUsage] | None = None

    def scan(self, roots: dict[str, Path]) -> list[LocalUsage]:
        previous_issues = self.issues
        self.issues = 0
        # 坏行仍可跳过；文件/目录读取失败则不能证明整份分时快照完整。
        self.read_failed = False
        self.changed = False
        current: set[tuple[str, Path]] = set()

        def scan_error(error):
            # sessions/archived_sessions 可以尚未创建；其他遍历错误不能被静默吞掉。
            if not isinstance(error, FileNotFoundError):
                raise error

        for provider, root in roots.items():
            if provider in {"antigravity", "gemini"}:
                from data.google_usage import usage_files

                # 两个客户端共用 .gemini 根，按各自日志目录读取，未安装的可选客户端不报错。
                for path in usage_files(provider, root):
                    current.add((provider, path))
                    self._read_google(provider, path)
                continue
            if not root.is_dir():
                self.issues += 1
                self.read_failed = True
                continue
            if provider == "zcode":
                path = root / "cli" / "db" / "db.sqlite"
                if not path.is_file():
                    # 也允许用户直接选择 ~/.zcode/cli，避免自定义目录时被迫回退到上一级。
                    path = root / "db" / "db.sqlite"
                if not path.is_file():
                    self.issues += 1
                    self.read_failed = True
                    continue
                current.add((provider, path))
                self._read_zcode(path)
                continue
            # Only user-selected local log directories; no CLI launch or credential discovery.
            directories = (root / "sessions", root / "archived_sessions") if provider == "codex" else (root / "projects",)
            for directory in directories:
                try:
                    # rglob 会忽略部分目录访问错误；walk 显式上报，避免误当作日志已删除。
                    for parent, _directories, filenames in directory.walk(on_error=scan_error):
                        for filename in filenames:
                            path = parent / filename
                            if path.match("*.jsonl"):
                                key = (provider, path)
                                current.add(key)
                                self._read(provider, path)
                except OSError:
                    self.issues += 1
                    self.read_failed = True
        self.changed = self.changed or bool(set(self.files) - current)
        self.files = {key: value for key, value in self.files.items() if key in current}
        self.issues += sum(data.issues for data in self.files.values())
        rows_changed = self.changed or self._last_rows is None
        # 空结果也必须覆盖旧快照；只有异常数变化时保留行对象，避免 UI 重聚合。
        self.changed = rows_changed or self.issues != previous_issues
        if not rows_changed and self._last_rows is not None:
            return self._last_rows
        events: dict[tuple[str, str, str], LocalUsage] = {}
        for (provider, _path), data in self.files.items():
            for event_id, record in data.events.items():
                # Google 会把原回复复制到分支会话中，其响应 ID 已跨会话唯一。
                key = (provider, "" if provider in {"antigravity", "gemini"} else record.session, event_id)
                previous = events.get(key)
                # 同会话复制/归档及流式重写保留最大完整读数，不能累加同一消息。
                if previous is None or record.total > previous.total:
                    events[key] = record
        self._last_rows = sorted(events.values(), key=lambda row: (row.day, row.provider, row.session))
        return self._last_rows

    def _read_google(self, provider: str, path: Path) -> None:
        from data.google_usage import read_google_usage

        key = (provider, path)
        try:
            signature = self._file_signature(path)
            previous = self.files.get(key)
            if previous and previous.signature == signature:
                return
            data = _FileUsage(signature)
            read_google_usage(provider, path, data)
            self.files[key] = data
            self.changed = True
        except (OSError, sqlite3.Error, ValueError, OverflowError, RecursionError):
            if self.files.pop(key, None) is not None:
                self.changed = True
            self.issues += 1
            self.read_failed = True

    @staticmethod
    def _file_signature(path: Path) -> tuple[int, ...]:
        stat = path.stat()
        # SQLite 的活跃写入可能只更新 WAL；签名必须包含它才能在下一轮看到新增用量。
        try:
            wal = path.with_name(f"{path.name}-wal").stat()
            wal_signature = (wal.st_size, wal.st_mtime_ns)
        except OSError:
            wal_signature = (0, 0)
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, *wal_signature

    def _read_zcode(self, path: Path) -> None:
        key = ("zcode", path)
        try:
            signature = self._file_signature(path)
            previous = self.files.get(key)
            if previous and previous.signature == signature:
                return
            data = _FileUsage(signature)
            # ZCode 已将用量单独规范化到 SQLite；仅读这些数值列，避免接触消息和对话正文。
            uri = f"{path.resolve().as_uri()}?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=1)) as connection:
                connection.execute("PRAGMA query_only = ON")
                rows = connection.execute(
                    """SELECT m.id, m.session_id, s.directory, m.model_id, m.started_at,
                              m.input_tokens, m.output_tokens, m.cache_read_input_tokens,
                              m.cache_creation_input_tokens, m.computed_total_tokens
                       FROM model_usage AS m
                       JOIN session AS s ON s.id = m.session_id
                       WHERE m.status = 'completed' AND m.computed_total_tokens > 0"""
                )
                for row in rows:
                    identity, session, directory, model, started_at, *counts = row
                    if not all(type(value) is int and value >= 0 for value in (started_at, *counts)):
                        data.issues += 1
                        continue
                    try:
                        stamp = datetime.fromtimestamp(started_at / 1000, timezone.utc).astimezone()
                        day = stamp.date().isoformat()
                    except (OSError, ValueError, OverflowError):
                        data.issues += 1
                        continue
                    usage = LocalUsage(
                        "zcode",
                        str(session),
                        Path(str(directory or "")).name,
                        day,
                        str(model or ""),
                        *counts,
                        timestamp=stamp.isoformat(),
                    )
                    data.events[str(identity)] = usage
            self.changed = True
            self.files[key] = data
        except (OSError, sqlite3.Error, ValueError, OverflowError):
            if self.files.pop(key, None) is not None:
                self.changed = True
            self.issues += 1
            self.read_failed = True

    def _read(self, provider: str, path: Path) -> None:
        key = (provider, path)
        try:
            stat = path.stat()
            signature = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)
            previous = self.files.get(key)
            if previous and previous.signature == signature:
                return
            self.changed = True
            append = previous and previous.signature[:2] == signature[:2] and stat.st_size > previous.signature[2]
            data = previous if append and previous is not None else _FileUsage(signature, session=hashlib.sha256(str(path).encode()).hexdigest())
            with path.open("rb") as stream:
                stream.seek(data.offset)
                lines = 0
                while True:
                    lines += 1
                    if lines % 256 == 0:
                        # 大日志扫描主动让出执行权，避免 CPU 密集 JSON 解析持续挤占 Qt 主线程。
                        time.sleep(0)
                    offset = stream.tell()
                    raw = stream.readline(MAX_LINE_BYTES + 1)
                    if not raw:
                        break
                    oversized = len(raw) > MAX_LINE_BYTES
                    while raw and not raw.endswith(b"\n") and oversized:
                        raw = stream.readline(MAX_LINE_BYTES + 1)
                    if not raw.endswith(b"\n"):
                        # 写入进程尚未提交尾行；下次从该行起点重读，包括分段 UTF-8。
                        stream.seek(offset)
                        break
                    if oversized:
                        data.issues += 1
                        if provider == "codex":
                            # 丢失的大行可能是请求边界，清除计时以免把工具或空闲耗时算进速度。
                            data.timing = _CodexTiming(last_token=data.timing.last_token)
                        continue
                    # 只解析计数与请求计时所需的事件，对话与工具正文不保留到扫描缓存。
                    markers = (b'"usage"', b'"token_count"', b'"session_meta"', b'"turn_context"')
                    timing_record = provider == "codex" and any(marker in raw for marker in (
                        b'"response_item"', b'"task_started"', b'"turn_aborted"', b'"item_completed"',
                    ))
                    if not timing_record and not any(marker in raw for marker in markers):
                        continue
                    try:
                        record = json.loads(raw)
                        if isinstance(record, dict):
                            self._record(provider, record, data)
                    except (ValueError, TypeError, AttributeError, OverflowError, OSError, RecursionError):
                        data.issues += 1
                data.offset = stream.tell()
            data.signature = signature
            self.files[key] = data
        except OSError:
            # 读到一半出错时丢弃该文件的可变扫描状态，下次从头重建，避免累计值重复差分。
            if self.files.pop(key, None) is not None:
                self.changed = True
            self.issues += 1
            self.read_failed = True

    def _record(self, provider: str, record: dict, data: _FileUsage) -> None:
        payload = record.get("payload", {})
        duration_ms = None
        first_token_ms = None
        if provider == "codex":
            if not isinstance(payload, dict):
                return
            data.timing.observe(record)
            if record.get("type") == "session_meta":
                data.session = str(payload.get("id") or data.session)
                data.project = Path(str(payload.get("cwd") or "")).name
                return
            if record.get("type") == "turn_context":
                data.model = str(payload.get("model") or "")
                return
            if record.get("type") != "event_msg" or payload.get("type") != "token_count":
                return
            info = payload.get("info")
            usage = info.get("total_token_usage") if isinstance(info, dict) else None
            if not isinstance(usage, dict):
                return
            if type(usage.get("total_tokens")) is not int or usage["total_tokens"] < 0:
                data.issues += 1
                return
            if any(name in usage and (type(usage[name]) is not int or usage[name] < 0) for name in (
                "input_tokens", "output_tokens", "cached_input_tokens",
            )):
                data.issues += 1
                return
            # 先完成日期转换，再更新累计基数；无效日期不能吞掉后续有效记录的增量。
            stamp = datetime.fromisoformat(str(record.get("timestamp", "")).replace("Z", "+00:00")).astimezone()
            day = stamp.date().isoformat()
            current = {name: _count(usage.get(name)) for name in (
                "input_tokens", "output_tokens", "cached_input_tokens", "total_tokens",
            )}
            if current == data.previous:
                # 额度刷新可能在不同时间重发同一用量快照，不能算成另一次请求。
                return
            reset = current["total_tokens"] < data.previous.get("total_tokens", 0)
            counts = {name: max(0, value - (0 if reset else data.previous.get(name, 0))) for name, value in current.items()}
            last = info.get("last_token_usage") if isinstance(info, dict) else None
            if isinstance(last, dict) and all(type(last.get(name)) is int and last[name] >= 0 for name in current):
                # 单次用量优先于累计差分，避免续聊继承的累计历史被归到首个新请求。
                counts = {name: last[name] for name in current}
            data.previous = current
            duration_ms, first_token_ms = data.timing.finish(stamp, counts)
            event_id = f"{record.get('timestamp')}:{current['total_tokens']}"
            values = (counts["input_tokens"], counts["output_tokens"], counts["cached_input_tokens"], 0, counts["total_tokens"])
        else:
            message = record.get("message")
            if record.get("type") != "assistant" or not isinstance(message, dict):
                return
            usage = message.get("usage")
            if not isinstance(usage, dict):
                return
            if any(name in usage and (type(usage[name]) is not int or usage[name] < 0) for name in (
                "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
            )):
                data.issues += 1
                return
            stamp = datetime.fromisoformat(str(record.get("timestamp", "")).replace("Z", "+00:00")).astimezone()
            day = stamp.date().isoformat()
            data.session = str(record.get("sessionId") or data.session)
            data.project = Path(str(record.get("cwd") or "")).name or data.project
            data.model = str(message.get("model") or "")
            event_id = str(message.get("id") or record.get("uuid") or "")
            if not event_id:
                # 没有消息标识无法可靠去重；跳过并报告统计不完整，不猜测消息身份。
                data.issues += 1
                return
            uncached, output, read, write = (_count(usage.get(name)) for name in (
                "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
            ))
            # Claude 输入分项互斥；统一 input 为含缓存输入，total 不再二次加缓存。
            values = (uncached + read + write, output, read, write, uncached + output + read + write)
        if values[-1] <= 0:
            return
        row = LocalUsage(provider, data.session, data.project, day, data.model, *values, stamp.isoformat(), duration_ms, first_token_ms)
        existing = data.events.get(event_id)
        if existing is None or row.total > existing.total:
            data.events[event_id] = row


def filter_usage(rows: list[LocalUsage], days: int, project: str = "", *, today=None) -> list[LocalUsage]:
    today = today or datetime.now().date()
    first = (today - timedelta(days=max(0, days - 1))).isoformat() if days else ""
    last = today.isoformat()
    project = project.casefold()
    return [row for row in rows if (not first or row.day >= first) and row.day <= last
            and (not project or project in row.project.casefold())]


def daily_model_series(rows: list[LocalUsage], start: date, end: date):
    # 与分时的稀疏数据展示一致：空日期不占横轴位置，单个模型缺失仍保留其他模型的该日数据。
    first, last = start.isoformat(), end.isoformat()
    rows = [row for row in rows if first <= row.day <= last and row.total > 0]
    days = sorted({row.day for row in rows})
    totals: dict[tuple[str, str], int] = {}
    for row in rows:
        key = (row.provider, row.model)
        totals[key] = totals.get(key, 0) + row.total
    models = sorted(totals, key=lambda key: (-totals[key], key))[:8]
    other = ("", "其他")
    series = {key: [0] * len(days) for key in models}
    if len(totals) > len(models):
        series[other] = [0] * len(days)
    indices = {day: index for index, day in enumerate(days)}
    for row in rows:
        if row.day not in indices:
            continue
        key = (row.provider, row.model)
        # 过多模型合并为“其他”，保持每日总数不丢失，同时避免图例与柱组无限拥挤。
        series[key if key in series else other][indices[row.day]] += row.total
    return days, series


def export_usage(path: Path, rows: list[LocalUsage], *, issues: int = 0) -> None:
    fields = list(LocalUsage.__dataclass_fields__)
    records = [asdict(row) for row in rows]
    metadata = {"source": "local_logs", "account": "unknown", "timezone": str(datetime.now().astimezone().tzinfo),
                "incomplete_records": issues, "input_includes_cache": True}
    if path.suffix.lower() == ".json":
        payload = {**metadata, "records": records}
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    else:
        with path.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=[*fields, *metadata])
            writer.writeheader()
            for record in records:
                # Excel 可执行以公式符号开头的项目/模型/会话名；字符串前缀转义，数值仍保留整数。
                writer.writerow({key: "'" + value if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")) else value
                                 for key, value in {**record, **metadata}.items()})


def local_cache_scope(roots: dict[str, Path]) -> str:
    # 目录与当前时区共同决定统计范围；换目录/时区不能沿用另一范围的快照。
    identity = {provider: str(path.absolute()) for provider, path in roots.items()}
    identity["timezone"] = str(datetime.now().astimezone().tzinfo)
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def load_local_report(scope: str) -> tuple[list[LocalUsage], int] | None:
    with history._connect() as connection:
        connection.execute("""CREATE TABLE IF NOT EXISTS local_usage_report
            (scope TEXT PRIMARY KEY, payload TEXT, issues INTEGER, saved TEXT)""")
        record = connection.execute("SELECT payload, issues FROM local_usage_report WHERE scope=? AND length(payload)<=?",
                                    (scope, 32 * 1024 * 1024)).fetchone()
    if record is None:
        return None
    try:
        values = json.loads(record[0])
        if not isinstance(values, list):
            return None
        # 新快照按固定列存储，减少重复字段名；仍可读取先前的字典格式。
        rows = [LocalUsage(*value) if isinstance(value, list) else LocalUsage(**value) for value in values]
        for row in rows:
            if any(type(getattr(row, name)) is not int or getattr(row, name) < 0 for name in ("input", "output", "cache_read", "cache_write", "total")):
                return None
            if any(not isinstance(getattr(row, name), str) for name in ("provider", "session", "project", "day", "model", "timestamp")):
                return None
            date.fromisoformat(row.day)
            if row.timestamp:
                datetime.fromisoformat(row.timestamp)
            if row.duration_ms is not None and (type(row.duration_ms) is not int or row.duration_ms < 0):
                return None
            if row.first_token_ms is not None and (
                type(row.first_token_ms) is not int or row.first_token_ms < 0
                or row.duration_ms is None or row.first_token_ms > row.duration_ms
            ):
                return None
        return rows, max(0, int(record[1]))
    except (ValueError, TypeError):
        return None


def save_local_report(scope: str, rows: list[LocalUsage], issues: int) -> None:
    fields = tuple(LocalUsage.__dataclass_fields__)
    payload = json.dumps([[getattr(row, name) for name in fields] for row in rows], ensure_ascii=False, separators=(",", ":"))
    if len(payload.encode("utf-8")) > 32 * 1024 * 1024:
        return
    with history._connect() as connection:
        connection.execute("""CREATE TABLE IF NOT EXISTS local_usage_report
            (scope TEXT PRIMARY KEY, payload TEXT, issues INTEGER, saved TEXT)""")
        connection.execute("INSERT OR REPLACE INTO local_usage_report VALUES (?, ?, ?, ?)",
                           (scope, payload, issues, datetime.now().isoformat()))
        # 仅保留最近八个目录范围，避免反复选目录后快照无界增长。
        connection.execute("DELETE FROM local_usage_report WHERE scope NOT IN (SELECT scope FROM local_usage_report ORDER BY saved DESC LIMIT 8)")
