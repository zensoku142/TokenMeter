import csv
import json
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from data.local_usage import LocalUsage, LocalUsageScanner, export_usage, filter_usage


def write(path, records):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in records), encoding="utf-8")


def codex(total, timestamp="2026-09-07T01:00:00Z"):
    return {"timestamp": timestamp, "type": "event_msg", "payload": {"type": "token_count", "info": {
        "total_token_usage": {"input_tokens": total - 10, "output_tokens": 10, "cached_input_tokens": 20, "total_tokens": total},
    }}}


def claude(identity="m1", output=10):
    return {"type": "assistant", "timestamp": "2026-09-07T01:00:00Z", "sessionId": "s1", "cwd": "C:/work/project",
            "message": {"id": identity, "model": "model-a", "content": "private prompt not retained", "usage": {
                "input_tokens": 100, "output_tokens": output, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 20,
            }}}


def test_codex_incremental_append_archives_and_duplicate_events(tmp_path):
    path = tmp_path / "sessions/a.jsonl"
    records = [{"type": "session_meta", "payload": {"id": "s1", "cwd": "C:/work/project"}},
               {"type": "turn_context", "payload": {"model": "model-a"}}, codex(100), codex(100)]
    write(path, records)
    scanner = LocalUsageScanner()
    rows = scanner.scan({"codex": tmp_path})
    assert sum(row.total for row in rows) == 100
    assert rows[0].model == "model-a"
    assert rows[0].project == "project"
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(codex(150, "2026-09-07T02:00:00Z")) + "\n")
    assert sum(row.total for row in scanner.scan({"codex": tmp_path})) == 150
    archive = tmp_path / "archived_sessions/a.jsonl"
    archive.parent.mkdir()
    archive.write_bytes(path.read_bytes())
    assert sum(row.total for row in scanner.scan({"codex": tmp_path})) == 150
    path.unlink()
    assert sum(row.total for row in scanner.scan({"codex": tmp_path})) == 150


def test_claude_cache_semantics_streaming_updates_and_copied_session(tmp_path):
    path = tmp_path / "projects/a/log.jsonl"
    write(path, [claude(), claude(output=15), claude("m2")])
    write(tmp_path / "projects/b/copy.jsonl", [claude(), claude(output=15), claude("m2")])
    scanner = LocalUsageScanner()
    rows = scanner.scan({"claude": tmp_path})
    assert len(rows) == 2
    assert sum(row.total for row in rows) == 365
    assert all(row.input == 170 and row.cache_read == 50 for row in rows)
    assert "private prompt" not in repr(scanner.files)


def test_half_line_truncation_and_unchanged_file_cache(tmp_path, monkeypatch):
    path = tmp_path / "projects/a/log.jsonl"
    write(path, [claude()])
    scanner = LocalUsageScanner()
    scanner.scan({"claude": tmp_path})
    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("unchanged file read")))
        assert len(scanner.scan({"claude": tmp_path})) == 1
    record = json.dumps(claude("m2"))
    with path.open("a", encoding="utf-8") as stream:
        stream.write(record[:25])
    assert len(scanner.scan({"claude": tmp_path})) == 1
    with path.open("a", encoding="utf-8") as stream:
        stream.write(record[25:] + "\n")
    assert len(scanner.scan({"claude": tmp_path})) == 2
    write(path, [claude("m3")])
    assert len(scanner.scan({"claude": tmp_path})) == 1


def test_malformed_usage_and_warning_survives_cached_scan(tmp_path):
    record = claude()
    record["timestamp"] = "bad"
    write(tmp_path / "projects/a/log.jsonl", [record, claude()])
    scanner = LocalUsageScanner()
    assert len(scanner.scan({"claude": tmp_path})) == 1
    assert scanner.issues == 1
    scanner.scan({"claude": tmp_path})
    assert scanner.issues == 1


def test_unreadable_log_drops_stale_rows_and_recovers(tmp_path, monkeypatch):
    path = tmp_path / "projects/a/log.jsonl"
    write(path, [claude()])
    scanner = LocalUsageScanner()
    expected = scanner.scan({"claude": tmp_path})
    assert len(expected) == 1
    original_stat = Path.stat

    def unavailable(self, *args, **kwargs):
        if self == path:
            raise PermissionError("log unavailable")
        return original_stat(self, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "stat", unavailable)
        assert scanner.scan({"claude": tmp_path}) == []
        assert scanner.changed
        assert scanner.issues == 1
        assert scanner.scan({"claude": tmp_path}) == []
    assert scanner.scan({"claude": tmp_path}) == expected
    assert scanner.changed
    assert scanner.issues == 0


@pytest.mark.parametrize("provider", ["codex", "claude"])
@pytest.mark.parametrize("timestamp", [
    "0001-01-01T00:00:00+23:59", "9999-12-31T23:59:59-23:59",
])
def test_out_of_range_local_timestamp_skips_only_bad_record(tmp_path, provider, timestamp):
    if provider == "codex":
        records = [codex(100), codex(150, timestamp), codex(200, "2026-09-07T02:00:00Z")]
        path = tmp_path / "sessions/log.jsonl"
        expected_total = 200
    else:
        bad = dict(claude("m2"), timestamp=timestamp)
        records = [claude(), bad, claude("m3")]
        path = tmp_path / "projects/a/log.jsonl"
        expected_total = 360
    write(path, records)
    scanner = LocalUsageScanner()
    rows = scanner.scan({provider: tmp_path})
    assert len(rows) == 2
    assert sum(row.total for row in rows) == expected_total
    assert scanner.issues == 1
    assert scanner.scan({provider: tmp_path}) == rows
    assert scanner.issues == 1


@pytest.mark.parametrize("provider", ["codex", "claude"])
def test_deep_json_record_does_not_abort_local_scan(tmp_path, provider, monkeypatch):
    path = tmp_path / ("sessions/log.jsonl" if provider == "codex" else "projects/a/log.jsonl")
    record = codex(100) if provider == "codex" else claude()
    write(path, [record])
    valid = path.read_bytes()
    deep = b'{"usage":' + b'[' * 10000 + b'0' + b']' * 10000 + b'}\n'
    path.write_bytes(deep + valid)
    original_loads = json.loads

    def decode(raw, *args, **kwargs):
        # 各 Python 版本的 JSON 深度限制不同；固定模拟解析异常，验证后续有效记录仍可读取。
        if raw == deep:
            raise RecursionError("synthetic JSON depth limit")
        return original_loads(raw, *args, **kwargs)

    monkeypatch.setattr(json, "loads", decode)
    scanner = LocalUsageScanner()
    rows = scanner.scan({provider: tmp_path})
    assert len(rows) == 1
    assert rows[0].total == (100 if provider == "codex" else 180)
    assert scanner.issues == 1
    assert not scanner.read_failed
    assert scanner.scan({provider: tmp_path}) is rows
    assert scanner.issues == 1


@pytest.fixture
def zcode_database(tmp_path):
    path = tmp_path / "cli/db/db.sqlite"
    path.parent.mkdir(parents=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.executescript("""
            CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
            CREATE TABLE model_usage (
                id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER,
                input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER, status TEXT
            );
            INSERT INTO session VALUES ('s1', 'C:/work/project');
            INSERT INTO model_usage VALUES
                ('r1', 's1', 'GLM-5', 1788750000000, 120, 30, 80, 10, 150, 'completed');
        """)
    return path


def test_zcode_read_failure_drops_stale_rows_and_recovers(zcode_database, tmp_path, monkeypatch):
    scanner = LocalUsageScanner()
    expected = scanner.scan({"zcode": tmp_path})
    assert len(expected) == 1
    with closing(sqlite3.connect(zcode_database)) as connection, connection:
        connection.execute("UPDATE model_usage SET output_tokens=40, computed_total_tokens=160")

    def unavailable(*args, **kwargs):
        raise sqlite3.OperationalError("database unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", unavailable)
        assert scanner.scan({"zcode": tmp_path}) == []
        assert scanner.changed
        assert scanner.issues == 1
        assert scanner.scan({"zcode": tmp_path}) == []
    rows = scanner.scan({"zcode": tmp_path})
    assert len(rows) == 1
    assert rows[0].total == 160
    assert scanner.changed
    assert scanner.issues == 0


@pytest.mark.parametrize("query_fails", [False, True])
def test_zcode_connection_is_closed_after_scan(zcode_database, tmp_path, monkeypatch, query_fails):
    if query_fails:
        with closing(sqlite3.connect(zcode_database)) as connection, connection:
            connection.execute("DROP TABLE model_usage")
    original_connect = sqlite3.connect
    opened = []

    def tracked_connect(*args, **kwargs):
        connection = original_connect(*args, **kwargs)
        opened.append(connection)
        return connection

    monkeypatch.setattr(sqlite3, "connect", tracked_connect)
    scanner = LocalUsageScanner()
    rows = scanner.scan({"zcode": tmp_path})
    assert len(rows) == (0 if query_fails else 1)
    assert scanner.issues == int(query_fails)
    assert len(opened) == 1
    try:
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            opened[0].execute("SELECT 1")
    finally:
        opened[0].close()


def test_zcode_bad_timestamp_keeps_other_usage(zcode_database, tmp_path):
    with closing(sqlite3.connect(zcode_database)) as connection, connection:
        connection.execute("""INSERT INTO model_usage VALUES
            ('bad', 's1', 'GLM-5', 9223372036854775807, 120, 30, 80, 10, 150, 'completed')""")
    scanner = LocalUsageScanner()
    rows = scanner.scan({"zcode": tmp_path})
    assert len(rows) == 1
    assert rows[0].total == 150
    assert scanner.issues == 1
    assert scanner.scan({"zcode": tmp_path}) == rows
    assert scanner.issues == 1


def test_zcode_reads_normalized_usage_without_message_content(tmp_path):
    database = tmp_path / "cli" / "db" / "db.sqlite"
    database.parent.mkdir(parents=True)
    with sqlite3.connect(database) as connection:
        connection.executescript("""
            CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
            CREATE TABLE model_usage (
                id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER,
                input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER, status TEXT
            );
            INSERT INTO session VALUES ('s1', 'C:/work/private-project');
            INSERT INTO model_usage VALUES
                ('r1', 's1', 'GLM-5', 1788750000000, 120, 30, 80, 10, 150, 'completed'),
                ('r2', 's1', 'GLM-5', 1788750060000, 0, 0, 0, 0, 0, 'error');
        """)
    scanner = LocalUsageScanner()
    rows = scanner.scan({"zcode": tmp_path})
    stamp = datetime.fromtimestamp(1788750000, timezone.utc).astimezone()
    assert rows == [LocalUsage("zcode", "s1", "private-project", stamp.date().isoformat(), "GLM-5",
                               120, 30, 80, 10, 150, timestamp=stamp.isoformat())]
    assert "message" not in repr(scanner.files)


def test_zcode_accepts_cli_root_and_reports_missing_database(tmp_path):
    scanner = LocalUsageScanner()
    assert scanner.scan({"zcode": tmp_path}) == []
    assert scanner.issues == 1

    database = tmp_path / "db" / "db.sqlite"
    database.parent.mkdir()
    with sqlite3.connect(database) as connection:
        connection.executescript("""
            CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
            CREATE TABLE model_usage (
                id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER,
                input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER, status TEXT
            );
        """)
    assert scanner.scan({"zcode": tmp_path}) == []
    assert scanner.issues == 0


def test_zcode_rescans_when_only_wal_changes(tmp_path):
    database = tmp_path / "cli" / "db" / "db.sqlite"
    database.parent.mkdir(parents=True)
    writer = sqlite3.connect(database)
    try:
        writer.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
            CREATE TABLE model_usage (
                id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER,
                input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER,
                cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER, status TEXT
            );
            INSERT INTO session VALUES ('s1', 'C:/work/project');
        """)
        writer.commit()
        scanner = LocalUsageScanner()
        assert scanner.scan({"zcode": tmp_path}) == []
        writer.execute(
            "INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("r1", "s1", "GLM-5", 1788750000000, 120, 30, 80, 10, 150, "completed"),
        )
        writer.commit()
        assert sum(row.total for row in scanner.scan({"zcode": tmp_path})) == 150
    finally:
        writer.close()


def test_filters_exports_metadata_and_formula_escape(tmp_path):
    row = LocalUsage("claude", "s1", "=HYPERLINK(1)", "2026-09-07", "model-a", 170, 10, 50, 20, 180)
    older = LocalUsage("codex", "s2", "old", "2026-08-01", "model-b", 10, 10, 0, 0, 20)
    assert filter_usage([row, older], 7, today=date(2026, 9, 7)) == [row]
    assert filter_usage([row, older], 0, "OLD", today=date(2026, 9, 7)) == [older]
    export_usage(tmp_path / "report.json", [row], issues=1)
    payload = json.loads((tmp_path / "report.json").read_text(encoding="utf-8"))
    assert payload["account"] == "unknown"
    assert payload["incomplete_records"] == 1
    assert payload["records"][0]["total"] == 180
    export_usage(tmp_path / "report.csv", [row])
    with (tmp_path / "report.csv").open(encoding="utf-8-sig", newline="") as stream:
        record = next(csv.DictReader(stream))
    assert record["project"].startswith("'=")
    assert record["source"] == "local_logs"


def test_local_dialog_filters_and_exports_same_records(monkeypatch, tmp_path):
    from PySide6.QtWidgets import QApplication

    from ui.i18n import configure_language
    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    configure_language(app, "en")
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(3)
    dialog._finished([LocalUsage("claude", "s1", "demo", date.today().isoformat(), "model-a", 1, 2, 0, 0, 3)], 0, False)
    dialog.table_button.click()
    assert dialog.table.rowCount() == 1
    assert dialog.table.item(0, 2).toolTip() == "3 Token"
    dialog._finished([LocalUsage("claude", "s1", "demo", date.today().isoformat(), "model-a", 100000000, 25000000, 0, 0, 125000000)], 0, False)
    assert dialog.table.item(0, 2).text() == "125M"
    configure_language(app, "zh-cn")
    assert dialog.table.item(0, 2).text() == "1.25亿"
    assert dialog.table.item(0, 2).toolTip() == "125,000,000 Token"
    dialog.project.setText("missing")
    assert dialog.table.rowCount() == 0
    assert not dialog.export_button.isEnabled()


def test_report_cache_is_scoped_and_rejects_malformed_counts(tmp_path):
    from data import history
    from data.local_usage import load_local_report, local_cache_scope, save_local_report

    scope = local_cache_scope({"codex": tmp_path})
    row = LocalUsage("codex", "demo", "project", "2026-09-07", "model", 1, 1, 0, 0, 2)
    save_local_report(scope, [row], 3)
    assert load_local_report(scope) == ([row], 3)
    assert load_local_report(local_cache_scope({"codex": tmp_path / "another"})) is None
    with history._connect() as connection:
        connection.execute("UPDATE local_usage_report SET payload=?", ('[{"total":true}]',))
    assert load_local_report(scope) is None


def test_scan_updates_issue_metadata_without_rebuilding_unchanged_rows(tmp_path):
    write(tmp_path / "claude/projects/a/log.jsonl", [claude()])
    roots = {"claude": tmp_path / "claude", "codex": tmp_path / "missing"}
    scanner = LocalUsageScanner()
    rows = scanner.scan(roots)
    assert len(rows) == 1
    assert scanner.issues == 1
    roots["codex"].mkdir()
    assert scanner.scan(roots) is rows
    assert scanner.issues == 0
    assert scanner.changed
    assert scanner.scan(roots) is rows
    assert not scanner.changed
    roots["codex"].rmdir()
    assert scanner.scan(roots) is rows
    assert scanner.issues == 1
    assert scanner.changed


def test_first_empty_scan_replaces_stale_persistent_report(tmp_path):
    from data.local_usage import load_local_report, local_cache_scope, save_local_report
    from ui.local_analytics import _ScanTask

    roots = {"claude": tmp_path}
    scope = local_cache_scope(roots)
    stale = [LocalUsage("claude", "old", "p", "2026-09-07", "m", 1, 0, 0, 0, 1)]
    save_local_report(scope, stale, 2)
    task = _ScanTask(LocalUsageScanner(), roots, load_cache=True)
    results = []
    task.signals.cached.connect(lambda rows, issues: results.append((rows, issues)))
    task.signals.finished.connect(lambda rows, issues, failed: results.append((rows, issues)))
    task.run()
    assert results == [(stale, 2), ([], 0)]
    assert load_local_report(scope) == ([], 0)


def test_next_scan_cannot_be_overwritten_by_previous_snapshot(tmp_path):
    from data.local_usage import load_local_report, local_cache_scope
    from ui.local_analytics import _ScanTask

    path = tmp_path / "projects/a/log.jsonl"
    write(path, [claude()])
    roots = {"claude": tmp_path}
    scanner = LocalUsageScanner()
    first = _ScanTask(scanner, roots)
    results = []

    def refresh_again(rows, issues, failed):
        results.append((sum(row.total for row in rows), issues, failed))
        with path.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(claude("m2")) + "\n")
        second = _ScanTask(scanner, roots)
        second.signals.finished.connect(
            lambda rows, issues, failed: results.append((sum(row.total for row in rows), issues, failed))
        )
        second.run()

    first.signals.finished.connect(refresh_again)
    first.run()
    assert results == [(180, 0, False), (360, 0, False)]
    persisted = load_local_report(local_cache_scope(roots))
    assert persisted is not None
    assert sum(row.total for row in persisted[0]) == 360


def test_snapshot_write_failure_still_delivers_successful_scan(tmp_path, monkeypatch):
    from ui import local_analytics

    write(tmp_path / "projects/a/log.jsonl", [claude()])
    events = []

    def save(*args):
        raise sqlite3.OperationalError("snapshot unavailable")

    monkeypatch.setattr(local_analytics, "save_local_report", save)
    task = local_analytics._ScanTask(LocalUsageScanner(), {"claude": tmp_path})
    task.signals.finished.connect(lambda rows, issues, failed: events.append((len(rows), issues, failed)))
    task.run()
    assert events == [(1, 0, False)]


def test_worker_delivers_cached_report_before_refresh(monkeypatch, tmp_path):
    from unittest.mock import Mock

    from ui import local_analytics

    cached = LocalUsage("codex", "cached", "p", "2026-09-07", "m", 1, 1, 0, 0, 2)
    fresh = LocalUsage("codex", "fresh", "p", "2026-09-07", "m", 2, 2, 0, 0, 4)
    scanner = Mock(issues=0)
    scanner.scan.return_value = [fresh]
    monkeypatch.setattr(local_analytics, "load_local_report", lambda _: ([cached], 1))
    monkeypatch.setattr(local_analytics, "save_local_report", Mock())
    task = local_analytics._ScanTask(scanner, {"codex": tmp_path}, load_cache=True)
    events = []
    task.signals.cached.connect(lambda rows, issues: events.append(("cached", rows)))
    task.signals.finished.connect(lambda rows, issues, failed: events.append(("fresh", rows)))
    task.run()
    assert events == [("cached", [cached]), ("fresh", [fresh])]


def test_visible_page_auto_refreshes_and_hidden_page_stops_timer(monkeypatch):
    import time
    from unittest.mock import Mock

    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    monkeypatch.setattr(dialog, "scan", Mock())
    dialog.show()
    app.processEvents()
    dialog.scan.assert_called_once_with()
    dialog.scanned = True
    dialog._last_scan = time.monotonic()
    dialog.hide()
    assert not dialog._auto_timer.isActive()
    dialog.show()
    app.processEvents()
    dialog.scan.assert_called_once_with()


@pytest.mark.parametrize("destroy", [False, True])
def test_pending_chart_hover_is_safe_after_hiding_or_destroying_page(monkeypatch, destroy):
    from unittest.mock import Mock

    from PySide6.QtCore import QEvent, QPointF
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    monkeypatch.setattr(dialog, "scan", Mock())
    dialog.show()
    app.processEvents()
    proxy = dialog._hover_proxy
    proxy.signalReceived(QPointF(0, 0))
    if destroy:
        dialog.deleteLater()
        app.sendPostedEvents(None, QEvent.Type.DeferredDelete)
    else:
        dialog.hide()
    # 真实限频回调在销毁后到达，不能再访问 ViewBox 或抛出 Qt 事件异常。
    assert proxy.flush()
    app.processEvents()


def test_hiding_statistics_does_not_lose_pending_project_filter(monkeypatch):
    from unittest.mock import Mock

    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    monkeypatch.setattr(dialog, "scan", Mock())
    dialog.show()
    app.processEvents()
    dialog._finished([
        LocalUsage("codex", "s1", "keep", date.today().isoformat(), "m", 10, 0, 0, 0, 10),
        LocalUsage("codex", "s2", "other", date.today().isoformat(), "m", 20, 0, 0, 0, 20),
    ], 0, False)
    dialog.table_button.click()
    assert dialog.total_label.toolTip() == "30 Token"
    monkeypatch.setattr(dialog.project, "hasFocus", lambda: True)
    dialog.project.setText("keep")
    assert dialog._project_timer.isActive()
    dialog.hide()
    assert not dialog._project_timer.isActive()
    dialog.show()
    app.processEvents()
    assert dialog.total_label.toolTip() == "10 Token"
    assert dialog.table.item(0, 2).toolTip() == "10 Token"
    assert sum(row.total for row in dialog.filtered_rows()) == 10


def test_chart_and_table_share_filters_and_switch_without_scanning(monkeypatch):
    from unittest.mock import Mock

    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(3)
    rows = [LocalUsage("codex", "s", project, date.today().isoformat(), project, n, 0, 0, 0, n)
            for project, n in (("alpha", 100), ("beta", 200))]
    dialog._finished(rows, 0, False)
    monkeypatch.setattr(dialog, "scan", Mock())
    dialog.table_button.click()
    assert dialog.result_stack.currentWidget() is dialog.table
    dialog.project.setText("alpha")
    assert dialog.table.rowCount() == 1
    assert sum(values[0] for values in dialog._groups.values()) == 100
    dialog.chart_button.click()
    assert dialog.result_stack.currentWidget() is dialog.chart
    dialog.scan.assert_not_called()


def test_usage_filters_share_token_totals_trend_and_log_rows():
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    day = date.today().isoformat()
    rows = [
        LocalUsage("codex", "a", "demo", day, "model-a", 100, 250, 75, 0, 350, f"{day}T10:20:30", 5000),
        LocalUsage("codex", "b", "demo", day, "model-b", 200, 50, 0, 0, 250, f"{day}T11:00:00"),
        LocalUsage("claude", "c", "demo", day, "model-b", 100, 25, 30, 0, 125, f"{day}T11:12:03"),
    ]
    try:
        dialog._finished(rows, 0, False)
        dialog.period.setCurrentIndex(dialog.period.findData(1))
        dialog.provider.setCurrentIndex(dialog.provider.findData("codex"))
        dialog.model.setCurrentIndex(dialog.model.findData("model-a"))

        assert dialog.filtered_rows() == rows[:1]
        assert dialog.total_label.toolTip() == "350 Token"
        assert dialog.cache_rate_label.text() == "75.0%"
        assert dialog._trend_points[10] == ("10:00", [350, 100, 250, 75, 0])
        dialog.table_button.click()
        assert dialog.table.rowCount() == 1
        assert dialog.table.item(0, 2).toolTip() == "350 Token"
        dialog.records_button.click()
        assert dialog.records_table.rowCount() == 1
        assert dialog.records_table.item(0, 0).text() == "10:20:30"
        assert dialog.records_table.item(0, 4).text() == "≈50 tok/s"

        dialog.provider.setCurrentIndex(dialog.provider.findData("claude"))
        assert dialog.model.currentData() == ""
        assert dialog.filtered_rows() == rows[-1:]
        assert dialog.records_table.item(0, 4).text() == "—"
    finally:
        dialog.close()


def test_usage_log_paginates_and_keeps_rows_from_old_caches():
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    day = date.today().isoformat()
    old = LocalUsage("codex", "old", "demo", day, "legacy", 1, 0, 0, 0, 1)
    rows = [old] + [
        LocalUsage("codex", "s", "demo", day, "m", 10, 0, 0, 0, 10, f"{day}T09:00:{second:02d}")
        for second in range(54)
    ]
    try:
        dialog._finished(rows, 0, False)
        assert dialog._trend_points == [(day, [541, 541, 0, 0, 0])]
        dialog.records_button.click()
        assert dialog.records_table.rowCount() == 50
        assert dialog.record_position.text() == "1 / 2"
        dialog.record_next.click()
        assert dialog.records_table.rowCount() == 5
        assert dialog.records_table.item(4, 2).text() == "legacy"
        assert not dialog.record_next.isEnabled()
    finally:
        dialog.close()


def test_daily_models_hide_empty_days_and_keep_other_models_total():
    from data.local_usage import daily_model_series

    rows = [LocalUsage("codex", "s", "project", "2026-09-01", f"model-{index}", index + 1, 0, 0, 0, index + 1)
            for index in range(10)]
    rows.append(LocalUsage("codex", "s", "project", "2026-09-03", "model-9", 3, 0, 0, 0, 3))
    days, series = daily_model_series(rows, date(2026, 9, 1), date(2026, 9, 3))
    assert days == ["2026-09-01", "2026-09-03"]
    assert ("", "其他") in series
    assert series["codex", "model-9"][1] == 3
    assert sum(sum(values) for values in series.values()) == 58


def test_daily_chart_preserves_each_day_across_rank_ties_and_input_orders():
    from data.local_usage import daily_model_series

    start = date(2024, 2, 28)
    for size in (0, 1, 7, 8, 9, 17):
        rows = [LocalUsage(("codex", "claude")[i % 2], "s", "p",
                           (start + timedelta(days=day)).isoformat(), f"m · {i // 2}",
                           amount, 0, 0, 0, amount)
                for i in range(size) for day, amount in ((0, i), (1, size-i), (1, 3), (3, 0))]
        days, series = daily_model_series(rows)
        assert daily_model_series(rows[::-1]) == (days, series)
        assert (("", "其他") in series) == (size > 8)
        assert days == sorted({row.day for row in rows if row.total})
        for day, column in zip(days, zip(*series.values()), strict=True):
            assert sum(column) == sum(row.total for row in rows if row.day == day)


def test_daily_chart_custom_dates_match_table_and_export_scope():
    from PySide6.QtCore import QDate
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(4)
    dialog.start_date.setDate(QDate(2026, 9, 1))
    dialog.end_date.setDate(QDate(2026, 9, 3))
    rows = [LocalUsage("codex", "s", "p", day, model, total, 0, 0, 0, total) for day, model, total in (
        ("2026-09-01", "a", 100), ("2026-09-01", "b", 200),
        ("2026-09-03", "a", 300), ("2026-09-04", "a", 400),
    )]
    dialog._finished(rows, 0, False)
    dialog.chart_mode.setCurrentIndex(1)
    assert not dialog.group.isEnabled()
    assert dialog._daily_days == ["2026-09-01", "2026-09-03"]
    assert dialog._daily_series["codex", "a"] == [100, 300]
    assert dialog._daily_series["codex", "b"] == [200, 0]
    dialog.table_button.click()
    assert dialog.table.rowCount() == 3
    assert sum(row.total for row in dialog.filtered_rows()) == 600
    dialog.chart_button.click()
    dialog._solo_model(("codex", "b"))
    assert dialog._daily_days == ["2026-09-01"]


def test_interactive_legend_solo_reset_and_zoom_preservation():
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(1)
    dialog._finished([LocalUsage("codex", "s", "p", (date.today() - timedelta(days=offset)).isoformat(), model, count, 0, 0, 0, count)
                      for offset in (0, 1) for model, count in (("a", 100), ("b", 200))], 0, False)
    dialog.chart_mode.setCurrentIndex(1)
    dialog.legend_buttons["codex", "a"].click()
    assert ("codex", "a") not in dialog._visible_daily_series
    assert ("codex", "b") in dialog._visible_daily_series
    dialog._solo_model(("codex", "a"))
    assert list(dialog._visible_daily_series) == [("codex", "a")]
    dialog.reset_action.trigger()
    assert len(dialog._visible_daily_series) == 2
    dialog.chart.setXRange(-0.1, 0.1, padding=0)
    dialog._mark_chart_zoomed()
    bounds = dialog.chart.viewRange()[0]
    dialog.render()
    assert dialog.chart.viewRange()[0] == bounds
    dialog.reset_action.trigger()
    assert dialog.chart.viewRange()[0] != bounds


def test_unchanged_render_and_legend_toggle_do_not_rescan_records(monkeypatch):
    from unittest.mock import Mock

    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(3)
    dialog._finished([LocalUsage("codex", "s", "p", date.today().isoformat(), "a", 100, 0, 0, 0, 100)], 0, False)
    dialog.chart_mode.setCurrentIndex(1)
    monkeypatch.setattr(dialog, "filtered_rows", Mock(side_effect=AssertionError("unchanged records aggregated again")))
    monkeypatch.setattr("ui.local_analytics.daily_model_series", Mock(side_effect=AssertionError("daily series rebuilt")))
    dialog.render()
    dialog.legend_buttons["codex", "a"].click()
    assert dialog.table.rowCount() == 0


def test_daily_navigator_uses_minute_chart_density_and_synchronizes_range():
    from datetime import timedelta

    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog
    from ui.qt_panel import MinuteUsageChart, adaptive_usage_bar_width

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.period.setCurrentIndex(2)
    rows = [LocalUsage("codex", "s", "p", (date.today() - timedelta(days=day)).isoformat(), f"model-{model}", 100, 0, 0, 0, 100)
            for day in range(30) for model in range(6)]
    dialog._finished(rows, 0, False)
    dialog.chart_mode.setCurrentIndex(1)
    dialog.show()
    app.processEvents()
    low, high = dialog.chart.viewRange()[0]
    assert high - low == MinuteUsageChart.DEFAULT_VISIBLE_BUCKETS / 6
    assert dialog.navigator.height() == 34
    dialog.navigator_region.setRegion((5, 9))
    assert dialog.chart.viewRange()[0] == [5, 9]
    expected = adaptive_usage_bar_width(5, 9, dialog.chart.getViewBox().width(), 0.8 / 6)
    assert dialog._daily_bar_width == expected
    dialog.table_button.click()
    assert dialog.navigator.isHidden()


def test_legend_stays_on_one_row_and_scrolls_to_keyboard_focus():
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.resize(640, 550)
    dialog._finished([LocalUsage("codex", "s", "p", date.today().isoformat(), f"long-model-name-number-{index}", 100, 0, 0, 0, 100)
                      for index in range(8)], 0, False)
    dialog.chart_mode.setCurrentIndex(1)
    dialog.show()
    app.processEvents()
    assert dialog.legend_scroll.height() == 26
    assert len({button.y() for button in dialog.legend_buttons.values()}) == 1
    assert dialog.legend_scroll.horizontalScrollBar().maximum() > 0
    last = list(dialog.legend_buttons.values())[-1]
    last.setFocus()
    app.processEvents()
    assert dialog.legend_scroll.horizontalScrollBar().value() > 0


def test_chart_hover_has_exact_counts_and_plain_text_labels(monkeypatch):
    from PySide6.QtCore import QPointF, Qt
    from PySide6.QtWidgets import QApplication

    from ui.local_analytics import LocalAnalyticsDialog

    app = QApplication.instance() or QApplication([])
    dialog = LocalAnalyticsDialog()
    dialog.chart_mode.setCurrentIndex(dialog.chart_mode.findData("rank"))
    dialog.period.setCurrentIndex(3)
    dialog._finished([LocalUsage("codex", "s", "p", date.today().isoformat(), "<img src=x>", 12345, 0, 0, 0, 12345)], 0, False)
    dialog.show()
    app.processEvents()
    view = dialog.chart.getPlotItem().getViewBox()
    dialog._chart_hover(view.mapViewToScene(QPointF(100, 0)))
    assert "12,345 Token" in dialog.hover_tooltip.total_label.accessibleDescription()
    from ui.qt_panel import MinuteUsageTooltip

    assert isinstance(dialog.hover_tooltip, MinuteUsageTooltip)
    assert "<img" in dialog.hover_tooltip.model_label.text()
    assert dialog.hover_tooltip.model_label.textFormat() == Qt.TextFormat.PlainText
    assert dialog.hover_tooltip.objectName() == "minuteTooltip"
