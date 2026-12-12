"""Narrow embedded analytics and temporary filters from the usage trend."""

import os
from dataclasses import replace
from datetime import date, timedelta
from unittest.mock import Mock

import pytest
from PySide6.QtCore import QDate

from data.local_usage import LocalUsage
from ui.i18n import configure_language
from ui.local_analytics import LocalAnalyticsDialog
from ui.qt_theme import configure_theme

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")


@pytest.fixture
def dialog(qapp, qtbot, monkeypatch):
    configure_language(qapp, "zh-cn")
    configure_theme(qapp, "dark")
    widget = LocalAnalyticsDialog(embedded=True)
    qtbot.addWidget(widget)
    # 仅通过扫描回调注入合成日志，不读取本机的项目目录。
    monkeypatch.setattr(widget, "scan", lambda: pytest.fail("unexpected scan"))
    widget.setFixedSize(414, 508)
    return widget


def usage(provider, model, day, tokens=2_000):
    return LocalUsage(provider, "s", "project", day.isoformat(), model, tokens - 870, 870,
                      18, 0, tokens, day.isoformat() + "T10:25:00", 5_000)


def test_trend_day_filters_before_scan_and_changed_filters_can_be_restored(dialog):
    today = date.today()
    yesterday = today - timedelta(days=1)
    dialog.show_day("codex", yesterday)
    rows = [usage("codex", "a", yesterday), usage("codex", "b", yesterday, 4_000),
            usage("codex", "a", today), usage("claude", "c", yesterday)]
    dialog._finished(rows, 0, False)
    assert dialog.filtered_rows() == rows[:2]
    assert dialog.total_label.toolTip() == "6,000 Token"
    assert dialog.result_stack.currentWidget() is dialog.table
    assert dialog.table.isColumnHidden(0)
    assert dialog.table.item(0, 1).text() == "b"
    assert dialog.table.item(0, 5).text() == "18"
    assert dialog.table.item(0, 5).toolTip() == "18 Token"

    dialog.show_day("claude", yesterday)
    assert dialog.filtered_rows() == rows[-1:]
    dialog.restore_button.click()
    assert dialog.filtered_rows() == rows
    assert dialog.period.currentData() == 7
    assert dialog.result_stack.currentWidget() is dialog.chart
    assert dialog.date_controls.isHidden()
    assert dialog.restore_button.isHidden()
    assert not dialog.table.isColumnHidden(0)


def test_trend_day_does_not_lose_previous_model_or_custom_range(dialog):
    day = date.today()
    older = day - timedelta(days=100)
    rows = [usage("claude", "previous", older), usage("codex", "new", day)]
    dialog._finished(rows, 0, False)
    dialog.provider.setCurrentIndex(dialog.provider.findData("claude"))
    dialog.model.setCurrentIndex(dialog.model.findData("previous"))
    dialog.period.setCurrentIndex(dialog.period.findData(-1))
    dialog.start_date.setDate(QDate(older))
    dialog.end_date.setDate(QDate(older))
    dialog.project.setText("proj")
    dialog.chart_mode.setCurrentIndex(dialog.chart_mode.findData("daily"))
    dialog.records_button.click()

    dialog.show_day("codex", day)
    assert dialog.filtered_rows() == rows[1:]
    assert dialog.group.currentData() == "model" and dialog.group.isEnabled()
    assert dialog.model.currentData() == ""
    dialog.restore_filters()
    assert dialog.filtered_rows() == rows[:1]
    assert dialog.provider.currentData() == "claude"
    assert dialog.model.currentData() == "previous"
    assert dialog.chart_mode.currentData() == "daily"
    assert dialog.project.text() == "proj"
    assert dialog.result_stack.currentWidget() is dialog.records_table


def test_narrow_group_and_record_tables_keep_values_and_tooltips_visible(dialog, qapp):
    rows = [usage("codex", "model-with-long-name-" + str(i), date.today()) for i in range(30)]
    dialog._finished(rows, 0, False)
    dialog.table_button.click()
    dialog.show()
    qapp.processEvents()
    assert dialog.scan_button.isHidden()
    assert dialog.table.horizontalScrollBar().maximum() == 0
    assert rows[0].model in dialog.table.item(0, 1).toolTip()
    assert dialog.table.horizontalHeaderItem(6).toolTip() == "缓存写入"
    dialog.records_button.click()
    qapp.processEvents()
    table = dialog.records_table
    assert table.horizontalScrollBar().maximum() == 0
    assert table.item(0, 4).text() == "≈174 tok/s"
    assert table.columnWidth(4) >= table.fontMetrics().horizontalAdvance("≈174 tok/s") + 10
    assert "≈174 tok/s" in table.item(0, 4).toolTip()


def test_missing_logs_are_distinct_from_zero_and_larger_counts_keep_their_unit(dialog):
    dialog.show_day("codex", date.today())
    dialog._finished([], 0, False)
    assert not dialog.empty_result.isHidden()
    assert dialog.total_label.text() == "--"
    assert not dialog.export_button.isEnabled()

    dialog._finished([usage("codex", "large", date.today(), 38_228_100)], 0, False)
    assert dialog.empty_result.isHidden()
    assert dialog.table.item(0, 2).text() == "3823万"
    assert dialog.table.item(0, 2).toolTip() == "38,228,100 Token"
    assert dialog.total_label.toolTip() == "38,228,100 Token"


def test_ranking_matches_table_order_for_ties_including_tenth_place(dialog):
    rows = [usage("codex", f"model-{i:02d}", date.today()) for i in reversed(range(12))]
    dialog.chart_mode.setCurrentIndex(dialog.chart_mode.findData("rank"))
    dialog._finished(rows, 0, False)
    dialog.table_button.click()
    ranked = [key[1] for key, _ in dialog._rank_groups]
    assert len(ranked) == 10 and dialog.table.rowCount() == 12
    assert ranked == [dialog.table.item(i, 1).text() for i in range(10)]


def test_custom_single_day_uses_hourly_trend_only_when_all_times_are_known(dialog):
    day = date.today() - timedelta(days=1)
    row = usage("codex", "a", day)
    dialog.show_day("codex", day)
    dialog._finished([row], 0, False)
    dialog.chart_button.click()
    assert len(dialog._trend_points) == 24
    assert dialog._trend_points[10] == ("10:00", [2_000, 1_130, 870, 18, 0])

    for stamp in ("", day.isoformat(), date.today().isoformat() + "T10:00:00"):
        dialog._finished([row, replace(row, timestamp=stamp)], 0, False)
        assert dialog._trend_points == [(day.isoformat(), [4_000, 2_260, 1_740, 36, 0])]

    dialog.start_date.setDate(QDate(day - timedelta(days=1)))
    dialog._finished([row], 0, False)
    assert dialog._trend_points == [(day.isoformat(), [2_000, 1_130, 870, 18, 0])]


@pytest.mark.parametrize("failed", [False, True])
def test_scan_busy_tracks_one_background_job_until_completion(dialog, monkeypatch, failed):
    pool = Mock()
    monkeypatch.setattr("ui.local_analytics.QThreadPool", pool)
    states = []
    dialog.scan_busy_changed.connect(states.append)
    LocalAnalyticsDialog.scan(dialog)
    LocalAnalyticsDialog.scan(dialog)
    pool.globalInstance.return_value.start.assert_called_once()
    assert states == [True] and dialog.busy
    dialog._task.signals.finished.emit([], 0, failed)
    assert states == [True, False] and not dialog.busy
