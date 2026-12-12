"""Codex 刷新时的边界、增量和异常隔离。"""

import json
from contextlib import closing
from datetime import date, datetime, time, timedelta
from itertools import product
from unittest.mock import Mock

import pytest

from api.providers.base import FetchError, ProviderQuota, QuotaWindow
from api.providers.codex import CodexProvider
from data.local_usage import LocalUsageScanner
from data.store import TokenData


def test_account_switch_during_fetch_cannot_overwrite_either_snapshot(tmp_path, monkeypatch):
    # 93e0cd4 / 07381e7：旧请求完成时可能已换号。清空内存后还要验证落盘的账号和时间。
    monkeypatch.setattr(TokenData, "_provider_snapshots", {})
    monkeypatch.setattr(CodexProvider, "_minute_scanner", None)
    with closing(CodexProvider({"CODEX_HOME": str(tmp_path)})) as provider:
        provider.is_configured = Mock(return_value=True)
        provider.snapshot_identity = Mock()
        provider.fetch_quota = Mock()
        expected = {}
        for account, percent in (("a", 12), ("b", 68)):
            provider.snapshot_identity.return_value = account
            window = QuotaWindow("week", "week", percent)
            provider.fetch_quota.return_value = (ProviderQuota(windows=(window,)), None)
            fresh = TokenData._fetch_with_provider(provider, include_minute_history=False)
            assert fresh.status == "ok"
            expected[account] = ([window], fresh.last_success_at)

        def late_response():
            provider.snapshot_identity.return_value = destination
            return ProviderQuota(windows=(QuotaWindow("week", "week", 99),)), None

        for source, destination in (("a", "b"), ("b", "a")):
            provider.snapshot_identity.return_value = source
            provider.fetch_quota.side_effect = late_response
            dropped = TokenData._fetch_with_provider(provider, include_minute_history=False)
            assert [error.code for error in dropped.errors] == ["ACCOUNT_CHANGED"]
            provider.fetch_quota.side_effect = None
            for account, restart in product((source, destination), (False, True)):
                if restart:
                    TokenData._provider_snapshots.clear()
                provider.snapshot_identity.return_value = account
                local = ProviderQuota(activity=(("2026-01-01", 1),), activity_source="local")
                provider.fetch_quota.return_value = (local, FetchError("NETWORK_TIMEOUT", "x", "x"))
                cached = TokenData._fetch_with_provider(provider, include_minute_history=False)
                assert cached.is_stale and cached.quota_source == "cache"
                assert (cached.quota_windows, cached.last_success_at) == expected[account]


def test_bad_optional_windows_never_hide_or_fabricate_quota():
    main = {"used_percent": "25.5", "reset_at": 1_999_999_999, "limit_window_seconds": 3600}
    invalid = [None, True, False, [], {}, "NaN", "1e999", "-Infinity", 10**400]
    extras = [
        {"rate_limit": {"primary_window": {**main, field: value}}}
        for field, value in product(("used_percent", "reset_at"), invalid)
    ]
    provider = CodexProvider({})
    provider._credentials = Mock(return_value=("synthetic", "", {}))
    provider._activity_snapshot = Mock(return_value=((), (), ()))
    response = Mock(status_code=200, ok=True)
    response.json.return_value = {
        "rate_limit": {"primary_window": main}, "additional_rate_limits": extras,
    }
    provider._session.get = Mock(return_value=response)
    try:
        quota, error = provider.fetch_quota()
        assert error is None
        assert [(w.id, w.used_percent) for w in quota.windows] == [("codex-primary", 25.5)]
    finally:
        provider.close()


def test_window_keeps_numeric_strings_and_clamps_only_finite_values():
    for n in range(-20, 121):
        for value in (n / 1.1, str(n / 1.1)):
            window = CodexProvider._window("w", {"used_percent": value, "reset_at": "1999999999"})
            assert window.used_percent == max(0, min(100, n / 1.1))


def _event(stamp, total):
    return {
        "type": "event_msg", "timestamp": stamp, "text": "中文",
        "payload": {"type": "token_count", "info": {
            "total_token_usage": {"input_tokens": total, "total_tokens": total},
        }},
    }


@pytest.mark.parametrize("retention", [1, 3, 7, 30, 365])
def test_retained_minutes_match_full_scan(tmp_path, monkeypatch, retention):
    # 逆序写入再跨目录复制，覆盖保留窗口两端、未来记录及同日多条数据。
    today = date.today()
    events = []
    for offset in sorted({-1, 0, 1, retention - 1, retention, 400}):
        day = today - timedelta(days=offset)
        for minute in (0, 1, 59):
            stamp = datetime.combine(day, time(12, minute)).astimezone()
            events.append(_event(stamp.isoformat(), len(events) + 1))
    text = "".join(json.dumps(row) + "\n" for row in events)
    for folder in ("sessions", "archived_sessions"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "test.jsonl").write_text(
            '{"type":"session_meta","payload":{"id":"s"}}\n' + text, encoding="utf-8",
        )
    rows = LocalUsageScanner().scan({"codex": tmp_path})
    assert [row.day for row in rows] == sorted(row.day for row in rows)
    assert len(rows) == len(events)
    expected = [r for r in rows if 0 <= (today - date.fromisoformat(r.day)).days < retention]
    monkeypatch.setattr(CodexProvider, "_minute_scanner", None)
    provider = CodexProvider({"CODEX_HOME": str(tmp_path), "MINUTE_USAGE_RETENTION_DAYS": retention})
    try:
        for _ in range(2):
            snapshot = provider.exact_minute_usage()
            assert [r["timestamp"] for r in snapshot.speed_rows] == [r.timestamp for r in expected]
            assert sum(r["token_amount"] for r in snapshot.token_rows) == sum(r.total for r in expected)
            assert sum(r["cache_miss_tokens"] for r in snapshot.model_rows) == len(expected)
    finally:
        provider.close()


def test_incremental_scan_matches_full_read_at_line_and_utf8_boundaries(tmp_path):
    # 8f88f65 / 03aac3d：半行、非法计数和坏日期都不能改变下一次差分的基线。
    stamp = "2026-10-02T12:00:00Z"
    events = [_event(stamp, 7), _event(stamp, True), _event("bad", 20), _event(stamp, 11)]
    raw = "".join(json.dumps(e, ensure_ascii=False) + "\n" for e in events).encode()
    path = tmp_path / "session.jsonl"
    previous = None
    # 只取换行及多字节字符的分割点，避免每个 ASCII 字节都重新打开文件。
    cuts = {i for i, byte in enumerate(raw) if byte == 10 or byte >= 128}
    cuts.update(i + 1 for i, byte in enumerate(raw) if byte == 10)
    start = 0
    with path.open("wb") as stream:
        for stop in sorted(cuts):
            stream.write(raw[start:stop])
            stream.flush()
            previous = CodexProvider._scan_session_file(path, previous)
            assert previous == CodexProvider._scan_session_file(path, None)
            start = stop
    assert sum(previous.daily.values()) == 11
