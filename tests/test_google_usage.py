"""Synthetic Magpie, Antigravity SQLite and Gemini CLI recordings."""

import json
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from itertools import permutations
from pathlib import Path
from unittest.mock import Mock

import pytest
from PySide6.QtWidgets import QApplication, QPushButton

from api.providers import configured_provider_ids, get_provider
from api.providers.base import QuotaWindow
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG
from data import google_usage
from data.google_usage import estimate_usd
from data.local_usage import LocalUsageScanner
from data.store import TokenData
from ui.i18n import configure_language
from ui.light_ring import LightRingWidget
from ui.qt_panel import MainPanel
from ui.qt_theme import configure_theme


def varint(number):
    raw = bytearray()
    while number > 127:
        raw.append(number % 128 + 128)
        number >>= 7
    raw.append(number)
    return bytes(raw)


def field(index, value):
    if isinstance(value, int):
        return varint(index << 3) + varint(value)
    return varint((index << 3) + 2) + varint(len(value)) + value


def add_call(root, client, session, response, when, model=b"gemini-3.8-flash", *, index=1, inputs=10000):
    db = root / client / "conversations" / f"{session}.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    usage = (field(2, inputs) + field(3, 2000) + field(5, 8000) + field(9, 600)
             + field(10, 1400) + field(11, response))
    chat = field(4, usage) + field(19, model) + field(16, b"PRIVATE-PROMPT")
    data = field(1, chat) + field(2, varint(index)) + field(4, b"same-execution")
    meta = field(1, field(1, int(when.timestamp())))
    with closing(sqlite3.connect(db)) as connection:
        connection.execute("CREATE TABLE IF NOT EXISTS steps(idx INTEGER, metadata BLOB)")
        connection.execute("CREATE TABLE IF NOT EXISTS gen_metadata(idx INTEGER, data BLOB)")
        connection.execute("INSERT INTO steps VALUES(?, ?)", (index, meta))
        connection.execute("INSERT INTO gen_metadata VALUES(?, ?)", (index, data))
        connection.commit()
    return db


def magpie_file():
    root = Path.home() / ".config" / "magpie"
    root.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    windows = [{"name": "7 days", "pool": "Gemini", "used": 36, "remaining": 64},
               {"name": "5 hours", "pool": "Gemini", "used": 76, "resetSecs": 3600},
               {"name": "5 hours", "pool": "Claude & GPT", "used": 99}]
    payload = {
        "antigravity/user@example.test": {
            "at": now.isoformat(), "quota": {"provider": "antigravity", "user": "user@example.test",
            "plan": "Google AI Pro", "windows": windows}},
        "gemini-web/user@example.test": {
            "at": now.isoformat(), "quota": {"provider": "gemini-web", "windows": [
                {"name": "5 hours", "remaining": 90, "holds": {"routed": {"tokens": 80, "calls": 4, "cost": 0.25}}}]}},
    }
    path = root / "quotas.json"
    path.write_text(json.dumps(payload), encoding="utf8")
    return path, payload


def test_shared_magpie_file_keeps_web_code_assist_and_antigravity_distinct(monkeypatch):
    path, payload = magpie_file()
    monkeypatch.setattr("subprocess.run", Mock(side_effect=AssertionError("no CLI")))
    ids = configured_provider_ids({})
    assert [key for key in ids if key in {"antigravity", "gemini", "gemini_web"}] == ["antigravity"]
    web = TokenData.fetch(config={"ACTIVE_PROVIDER": "gemini_web"})
    ag = TokenData.fetch(config={"ACTIVE_PROVIDER": "antigravity"})
    assert web.status == ag.status == "ok"
    assert web.account_key and ag.account_key and web.account_key != ag.account_key
    assert "user@example.test" not in repr(web) + repr(ag)
    assert web.quota_windows[0].used_percent == 10 and "80 Token" in web.quota_windows[0].detail
    assert [w.id for w in ag.quota_windows] == ["gemini-5h", "gemini-weekly", "3p-5h", "web-5h"]
    assert ag.quota_windows[3].title.startswith("Gemini Web") and ag.quota_windows[3].used_percent == 10
    assert ag.account_plan == "Google AI Pro"
    assert ag.quota_windows[0].resets_at is not None
    payload["gemini-web/second"] = payload["gemini-web/user@example.test"]
    path.write_text(json.dumps(payload), encoding="utf8")
    assert not get_provider("gemini_web", {}).is_configured()
    selected = get_provider("gemini_web", {"GEMINI_WEB_MAGPIE_USER": "second"})
    assert selected.is_configured() and selected.snapshot_identity() != web.account_key
    payload["gemini-web/second"]["at"] = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    path.write_text(json.dumps(payload), encoding="utf8")
    assert selected.fetch_quota()[1].code == "STALE_DATA"


def test_one_entry_reads_cli_only_and_keeps_other_sources_on_expiry(monkeypatch):
    session = Mock()
    session.post.return_value = Mock(status_code=200, json=lambda: {"buckets": [
        {"modelId": "gemini-3", "remainingFraction": 0.4},
    ]})
    monkeypatch.setattr("api.providers.gemini.build_session", lambda: session)
    config = {"ACTIVE_PROVIDER": "antigravity", "GEMINI_ACCESS_TOKEN": "synthetic", "GEMINI_PROJECT_ID": "demo"}
    cli = TokenData.fetch(config=config)
    assert cli.status == "ok" and cli.quota_windows[0].title == "Gemini CLI · gemini-3"
    assert cli.quota_windows[0].used_percent == 60 and session.post.call_count == 1
    magpie_file()
    combined = TokenData.fetch(config=config)
    assert len(combined.quota_windows) == 5 and combined.account_key != cli.account_key
    session.post.return_value = Mock(status_code=401, text="")
    partial = TokenData.fetch(config=config)
    assert partial.status == "partial" and len(partial.quota_windows) == 4
    assert "PARTIAL_QUOTA" in partial.refresh_error_codes
    assert "AUTH_EXPIRED" not in partial.refresh_error_codes


def test_one_entry_keeps_explicit_profile_separate_from_other_local_logins():
    magpie_file()
    data = TokenData.fetch(config={
        "ACTIVE_PROVIDER": "antigravity", "_ACCOUNT_PROFILE_ID": "profile",
        "GEMINI_WEB_MAGPIE_USER": "user@example.test",
    })
    assert data.status == "ok" and [w.id for w in data.quota_windows] == ["web-5h"]


def test_compact_card_uses_current_pool_and_only_its_history(monkeypatch):
    app = QApplication.instance() or QApplication([])
    configure_language(app, "zh-cn")
    configure_theme(app, "dark")
    monkeypatch.setattr(config_manager, "_config", DEFAULT_CONFIG.copy())
    path, _ = magpie_file()
    now = datetime.now(timezone.utc)
    points = [{"at": (now - timedelta(minutes=i)).isoformat(), "left": value}
              for i, value in enumerate((24, 31, 73))]
    (path.parent / "quota-history.json").write_text(json.dumps({
        "antigravity|other": {"Gemini · 5 hours": [{"at": now.isoformat(), "left": 99}]},
        "antigravity|user@example.test": {"Gemini · 5 hours": points},
    }))
    data = TokenData.fetch(config={"ACTIVE_PROVIDER": "antigravity"})
    rail = LightRingWidget()
    rail.set_sources(["antigravity"])
    rail.set_data({"antigravity": data})
    rail.show()
    rail.show_details("antigravity")
    app.processEvents()
    card = rail.details.cards["antigravity"]
    assert card.history_line.readings == (73, 31, 24)
    assert [bar.value() for _, _, _, bar, _ in card._gauges] == [240, 640]
    assert rail.items["antigravity"].value == "24%"
    assert not rail.popup.grab().isNull()
    rail.close()


def test_antigravity_desktop_cli_dedup_and_read_only_incremental_refresh():
    root = Path.home() / ".gemini"
    now = datetime.now()
    db = add_call(root, "antigravity", "PRIVATE-SESSION", b"same-id", now)
    add_call(root, "antigravity-cli", "branch", b"same-id", now)
    before = db.read_bytes()
    scanner = LocalUsageScanner()
    rows = scanner.scan({"antigravity": root})
    assert len(rows) == 1 and not scanner.issues
    assert "PRIVATE" not in repr(rows)
    assert (rows[0].input, rows[0].output, rows[0].total) == (18000, 2000, 20000)
    assert estimate_usd(rows[0]) == pytest.approx(.0156 if now.year <= 2026 else .0312)
    assert scanner.scan({"antigravity": root}) is rows and not scanner.changed
    assert db.read_bytes() == before
    add_call(root, "antigravity", "PRIVATE-SESSION", b"another", now, index=2)
    with closing(sqlite3.connect(db)) as connection:
        connection.execute("INSERT INTO gen_metadata VALUES(3, x'80')")
        connection.commit()
    assert len(scanner.scan({"antigravity": root})) == 2
    assert scanner.issues == 1


def test_gemini_cli_recordings_skip_messages_and_deduplicate_upgrades():
    root = Path.home() / ".gemini"
    folder = root / "tmp" / "project" / "chats"
    folder.mkdir(parents=True)
    one = {"id": "msg", "type": "gemini", "timestamp": datetime.now().isoformat(), "model": "gemini-4-neon",
           "tokens": {"input": 450, "output": 12, "thoughts": 8, "cached": 300}, "content": "PRIVATE"}
    (folder / "session-a.json").write_text(json.dumps({"messages": [one]}))
    (folder / "session-a.jsonl").write_text(json.dumps(one) + "\n" + json.dumps(dict(one, type="user")))
    items = LocalUsageScanner().scan({"gemini": root})
    assert len(items) == 1 and items[0].total == 470
    assert items[0].input == 450 and items[0].cache_read == 300 and items[0].output == 20
    assert "PRIVATE" not in repr(items)
    data = TokenData.fetch(config={"ACTIVE_PROVIDER": "gemini"})
    assert data.daily_usage[0]["tokens"] == 470 and not data.quota_windows
    assert not data.last_success_at and data.status == "not_configured"
    main = TokenData.fetch(config={"ACTIVE_PROVIDER": "antigravity"})
    assert main.daily_usage == data.daily_usage


def test_gemini_discovery_keeps_original_depth_patterns_and_priority(tmp_path):
    for project in ("a", "b"):
        folder = tmp_path / "tmp" / project / "chats"
        (folder / "child/deeper").mkdir(parents=True)
        for name in ("session-a.json", "ignored.json", "child/ignored.json", "child/deeper/a.jsonl",
                     "child/sub.jsonl", "top.jsonl"):
            (folder / name).touch()
    paths = list(google_usage.usage_files("gemini", tmp_path))
    assert [p.name for p in paths] == ["top.jsonl"] * 2 + ["sub.jsonl"] * 2 + ["session-a.json"] * 2
    assert len(set(paths)) == 6


def test_google_replays_keep_largest_response_across_files_and_record_orders():
    root = Path.home() / ".gemini"
    folder = root / "tmp/project/chats"
    folder.mkdir(parents=True)
    records = [dict(id="reply", timestamp="2026-12-01T12:00:00", tokens={"input": n})
               for n in (3, 7, 11)]
    for order in permutations(records):
        for split in range(4):
            (folder / "session-a.json").write_text(json.dumps({"messages": order[:split]}))
            (folder / "session-b.jsonl").write_text("\n".join(map(json.dumps, order[split:])))
            rows = LocalUsageScanner().scan({"gemini": root})
            assert [row.total for row in rows] == [11], (order, split)

    for index, count in enumerate((10000, 2), start=1):
        add_call(root, "antigravity", "session", b"reply", datetime.now(), index=index, inputs=count)
    rows = LocalUsageScanner().scan({"antigravity": root})
    assert [row.total for row in rows] == [20000]


def test_google_refresh_reuses_only_unchanged_local_totals(monkeypatch):
    folder = Path.home() / ".gemini/tmp/project/chats"
    folder.mkdir(parents=True)
    path = folder / "session.jsonl"
    today = date(2026, 12, 1)
    calls = Mock(wraps=estimate_usd)
    monkeypatch.setattr(google_usage, "estimate_usd", calls)

    def refresh(day):
        data = TokenData()
        google_usage.attach_usage(data, "gemini", day)
        return data

    for n in range(1, 4):
        with path.open("a") as stream:
            print(json.dumps(dict(id=str(n), timestamp=f"{today}T12:00:00",
                                  tokens={"input": 10}, model="gemini-4-neon")), file=stream)
        first = refresh(today)
        assert calls.called
        calls.reset_mock()
        first.daily_usage.clear()
        first.daily_model_usage[0]["models"].clear()
        first.local_breakdown[7].clear()
        first.quota_statistics.clear()
        again = refresh(today)
        calls.assert_not_called()
        total = n * 10
        assert again.daily_usage[0]["tokens"] == again.quota_statistics[0].raw_value == total
        assert again.daily_model_usage[0]["models"][0]["tokens"] == total
        assert again.local_breakdown[7][0].raw_value == total
    for offset in (1, 6, 7, 29, 30, 366):
        later = refresh(today + timedelta(days=offset))
        assert [s.raw_value for s in later.quota_statistics] == [
            30 if offset < limit else None for limit in (1, 7, 30)
        ] + [30]
    path.unlink()
    assert not refresh(today).daily_usage


def test_window_estimates_recheck_period_family_and_account_state(monkeypatch):
    now = datetime.now().astimezone().replace(microsecond=0)
    root = Path.home() / ".gemini"
    for i, age in enumerate((1, 30, 31, 90), 1):
        add_call(root, "antigravity", "s", str(i).encode(), now - timedelta(minutes=age), index=i)
    calls = Mock(wraps=estimate_usd)
    monkeypatch.setattr(google_usage, "estimate_usd", calls)

    def detail(family="gemini", length=60, remaining=30, stale=False, text=""):
        end = now + timedelta(minutes=remaining)
        window = QuotaWindow(family, "demo", 1, end, length, text)
        data = TokenData(quota_windows=[window], is_stale=stale)
        google_usage.attach_usage(data, "antigravity", now.date())
        return data.quota_windows[0].detail

    for length, expected in ((60, "40,000"), (61, "60,000"), (120, "80,000")):
        first = detail(length=length)
        assert expected in first
        calls.reset_mock()
        assert detail(length=length) == first
        calls.assert_not_called()
        assert not detail(length=length, stale=True)
        assert not detail("3p", length)
        assert not detail(length=length, remaining=-1)
        assert detail(length=length, text="official") == "official"


@pytest.mark.parametrize("connected", [True, False])
def test_desktop_activity_with_and_without_account_and_period_switch(connected, monkeypatch):
    app = QApplication.instance() or QApplication([])
    configure_language(app, "zh-cn")
    configure_theme(app, "dark")
    monkeypatch.setattr(config_manager, "_config", DEFAULT_CONFIG.copy())
    if connected:
        magpie_file()
    root = Path.home() / ".gemini"
    now = datetime.now()
    add_call(root, "antigravity", "first", b"call-1", now - timedelta(minutes=1))
    add_call(root, "antigravity-ide", "second", b"call-2", now - timedelta(days=10), b"other-model")
    data = TokenData.fetch(config={"ACTIVE_PROVIDER": "antigravity"}, today=date.today())
    assert data.statistics_source == "device" and len(data.daily_usage) == 2
    assert data.quota_statistics[2].raw_value == 40000
    assert "$" in data.quota_statistics[1].detail and "$" not in data.quota_statistics[2].detail
    assert data.daily_model_usage[0]["models"][0]["total_tokens"] == 20000
    if connected:
        assert "20,000 Token" in data.quota_windows[0].detail
        assert not data.quota_windows[2].detail
    panel = MainPanel()
    panel.update_data(data)
    panel.show()
    app.processEvents()
    assert panel.trend_card.isVisible() and panel.activity_card.isVisible() and panel.account_card.isVisible()
    assert panel.trend.view_segment.isVisible() and panel.activity.allow_local_details
    assert panel.all_quotas_button.isVisible()
    assert panel.body_scroll.verticalScrollBar().maximum() == 0
    panel.trend.model_button.click()
    assert panel.trend._model_order == ["gemini-3.8-flash"]
    assert "次调用" in panel.trend.tooltip_text(panel.trend._values.index(20000))
    panel.all_quotas_button.click()
    dialog = panel._quota_details
    assert dialog._period == 7
    assert len(dialog.findChildren(QPushButton, "usagePeriod")) == 3
    dialog._select_period(30)
    assert dialog._period == 30
    assert len(dialog._data.local_breakdown[30]) == 4
    dialog.reject()
    panel.close()
