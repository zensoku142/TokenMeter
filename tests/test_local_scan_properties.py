"""本机统计的坏行隔离、快照失效与任务边界。"""

import json
import sqlite3
from contextlib import closing
from itertools import product
from pathlib import Path
from unittest.mock import patch

import pytest

from api.providers.codex import CodexProvider
from data.local_usage import LocalUsageScanner


def _record(provider, count, stamp="2026-09-07T01:00:00Z"):
    usage = {"input_tokens": count}
    if provider == "codex":
        usage.update(total_tokens=count, cached_input_tokens=2)
        payload = {"type": "token_count", "info": {"total_token_usage": usage}}
        return {"timestamp": stamp, "type": "event_msg", "payload": payload}
    return {"timestamp": stamp, "type": "assistant", "message": {"id": str(count), "usage": usage}}


@pytest.mark.parametrize("provider,folder", [("codex", "sessions"), ("claude", "projects")])
def test_bad_lines_do_not_advance_counts_or_mask_a_read_failure(tmp_path, provider, folder):
    # 03aac3d / 21138f0：坏行只增加告警，文件不可读才标记整轮读取失败。
    path = tmp_path / folder / "log.jsonl"
    path.parent.mkdir()
    roots = {provider: tmp_path}
    bad = [_record(provider, n) for n in (None, -1, True, 1.5, "8")]
    bad.append(_record(provider, 9, "9999-12-31T23:59:59-23:59"))
    original = Path.stat

    def blocked(target, *args, **kwargs):
        if target == path:
            raise PermissionError
        return original(target, *args, **kwargs)

    for invalid in bad:
        scanner = LocalUsageScanner()
        path.write_text(json.dumps(_record(provider, 7)) + "\n", encoding="utf-8")
        assert [r.total for r in scanner.scan(roots)] == [7]
        with path.open("a", encoding="utf-8") as stream:
            for row in (invalid, _record(provider, 11)):
                stream.write(json.dumps(row) + "\n")
        rows = scanner.scan(roots)
        assert sorted(r.total for r in rows) == ([4, 7] if provider == "codex" else [7, 11])
        assert scanner.scan(roots) is rows and not scanner.changed
        assert scanner.issues == 1 and not scanner.read_failed

        # b9d0eca / 4eaeca9：失败、恢复、删除后都要更新快照，包括仅告警数变化。
        with patch.object(Path, "stat", blocked):
            assert scanner.scan(roots) == [] and scanner.changed and scanner.read_failed
        assert scanner.scan(roots) == rows and scanner.changed and not scanner.read_failed
        path.unlink()
        empty = scanner.scan(roots)
        assert empty == [] and scanner.changed and scanner.issues == 0
        assert scanner.scan({provider: tmp_path / "missing"}) is empty and scanner.changed
        assert scanner.scan(roots) is empty and scanner.changed and not scanner.read_failed


def test_zcode_only_counts_valid_completed_rows_across_wal_updates(tmp_path):
    # 6d6ebd2 / b9d0eca：主库未改写时也要看见 WAL 中的提交，异常时间不影响其他行。
    path = tmp_path / "cli/db/db.sqlite"
    path.parent.mkdir(parents=True)
    scanner = LocalUsageScanner()
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE session (id, directory);
            INSERT INTO session VALUES ('s', 'sample');
            CREATE TABLE model_usage (id, session_id, model_id, started_at, input_tokens,
                output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
                computed_total_tokens, status);
        """)
        assert scanner.scan({"zcode": tmp_path}) == []
        expected = []
        for n in (1, 2, 5):
            cases = product(("completed", "error"), (1788750000000, 2**63 - 1), (n, -1))
            db.executemany(
                "INSERT INTO model_usage VALUES (?, 's', 'm', ?, ?, 0, 0, 0, ?, ?)",
                [(f"{n}-{i}", t, count, n, status) for i, (status, t, count) in enumerate(cases)],
            )
            db.commit()
            expected.append(n)
            rows = scanner.scan({"zcode": tmp_path})
            assert sorted(r.total for r in rows) == expected
            assert scanner.issues == 3 * len(rows) and not scanner.read_failed


def test_codex_longest_task_excludes_idle_gaps_and_totals_include_cache_once(tmp_path):
    # 1e02de0 / a76391b：老日志可用会话头开始第一轮，两个任务间空闲时间不属于任何一轮。
    path = tmp_path / "session.jsonl"
    starts, ends = ("session_meta", "task_started"), ("turn_aborted", "task_complete")
    for first, end, seconds in product(starts, ends, (3, 19)):
        records = [_record("codex", 7), _record("codex", 11)]
        for day, start, duration in ((7, first, seconds), (12, "task_started", 9)):
            for event, offset in ((start, 0), (end, duration)):
                records.append({"timestamp": f"2026-09-{day:02}T12:00:{offset:02}Z",
                                "type": "session_meta" if event == "session_meta" else "event_msg",
                                "payload": {"type": event}})
        path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")
        usage = CodexProvider._scan_session_file(path, None)
        assert usage.longest_task_seconds == max(9, seconds)
        assert sum(usage.daily.values()) == usage.peak_total == 11
