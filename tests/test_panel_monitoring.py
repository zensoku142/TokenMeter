"""Main panel interaction paths, isolated from accounts and local logs."""

import os
from datetime import date, datetime, timedelta

import pytest
from PySide6.QtCore import QDate, QPointF, Qt
from PySide6.QtWidgets import QAbstractButton

from api.providers.base import FetchError, QuotaWindow
from config import runtime
from config.defaults import DEFAULT_CONFIG
from data.store import PerProviderData, TokenData
from ui.i18n import configure_language
from ui.local_analytics import LocalAnalyticsDialog
from ui.qt_panel import MainPanel, MonthlyCreditChart
from ui.qt_theme import configure_theme

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")


@pytest.fixture
def panel(qapp, qtbot, monkeypatch):
    configure_language(qapp, "zh-cn")
    configure_theme(qapp, "dark")
    monkeypatch.setattr(runtime, "_config", {**DEFAULT_CONFIG, "QUOTA_ALERT_THRESHOLD": 20})
    monkeypatch.setattr(LocalAnalyticsDialog, "scan", lambda self: None)
    monkeypatch.setattr("ui.provider_picker.configured_provider_ids", lambda *_: ["codex"])
    widget = MainPanel()
    qtbot.addWidget(widget)
    widget.setFixedSize(460, widget.preferred_height())
    widget.show()
    return widget


def subscription():
    now = datetime.now().astimezone()
    return TokenData(
        status="ok", last_success_at=now, quota_source="interface",
        per_provider=[PerProviderData("codex", "Codex", status="ok")],
        quota_windows=[
            QuotaWindow("week", "每周额度", 85, now + timedelta(days=4), 10080),
            QuotaWindow("session", "5 小时额度", 35, now + timedelta(hours=3), 300),
        ],
        quota_forecast_enabled=True, quota_forecasts={"week": 5400, "session": 7800},
        weekly_usage=[{"date": (date.today() - timedelta(days=2)).isoformat(), "tokens": 2000}],
    )


def test_codex_shows_smaller_token_estimate_and_keeps_short_window_primary(panel, qtbot):
    data = subscription()
    data.quota_token_forecasts = {"week": 11_500_000, "session": 120_000_000}
    panel.update_data(data)
    qtbot.waitUntil(panel.quota_hint.isVisible)
    assert panel.today_card.value.text() == "65%"
    assert panel.quota_rows[0].value.property("tone") == "low"
    assert panel.quota_hint.text() == "每周额度 · 约剩 1150万 Token"
    assert panel.quota_hint.displayed_text() == panel.quota_hint.accessibleName()
    assert "本机" in panel.quota_hint.toolTip()
    assert panel.body_scroll.verticalScrollBar().maximum() == 0
    data.quota_token_forecasts = {"session": 120_000_000}
    data.quota_forecasts = {"session": 4 * 3600}
    panel.update_data(data)
    assert panel.quota_hint.text() == "5 小时额度 · 约剩 1.2亿 Token"
    data.quota_token_forecasts = {}
    panel.update_data(data)
    assert panel.quota_hint.isHidden()


def test_other_providers_keep_time_forecast(panel):
    data = subscription()
    data.per_provider = [PerProviderData("claude", "Claude", status="ok")]
    panel.update_data(data)
    assert panel.quota_hint.text() == "每周额度 · 预计约 90 分钟后用尽"
    data.last_success_at -= timedelta(minutes=7)
    panel.update_data(data)
    assert "83 分钟" in panel.quota_hint.text()
    data.quota_forecasts = {"week": 0, "session": 4 * 3600}
    panel.update_data(data)
    assert panel.quota_hint.isHidden()


@pytest.mark.parametrize("view", ["annual", "minute", "speed"])
def test_weekly_trend_stays_compact_without_an_extra_analytics_button(panel, qtbot, view):
    data = subscription()
    data.minute_usage_status = "recorded"
    data.minute_usage_source = "local"
    data.minute_usage_date = date.today().isoformat()
    panel.update_data(data)
    panel._set_activity_view(view)
    qtbot.waitUntil(lambda: 85 <= panel.trend_card.height() <= 108)
    assert not any(button.text() == "本机统计" for button in panel.trend.findChildren(QAbstractButton))
    assert panel.body_scroll.verticalScrollBar().maximum() == 0
    assert panel.trend.plot.height() >= 50


@pytest.mark.parametrize("attrs", [
    {"is_stale": True}, {"quota_source": "cache"}, {"quota_forecast_enabled": False},
    {"errors": [FetchError("NETWORK_TIMEOUT", "quota", "timeout")]},
    {"quota_token_forecasts": {"week": float("nan")}}, {"last_success_at": None},
    {"refresh_error_codes": ("RATE_LIMITED",)},
])
def test_forecast_does_not_guess_when_unreliable(panel, attrs):
    data = subscription()
    data.quota_token_forecasts = {"week": 11_500_000}
    panel.update_data(data)
    assert not panel.quota_hint.isHidden()
    for key, value in attrs.items():
        setattr(data, key, value)
    panel.update_data(data)
    assert panel.quota_hint.isHidden()


def test_sign_in_and_cached_errors_offer_correct_action(panel):
    targets = []
    panel.connection_requested.connect(targets.append)
    empty = TokenData(
        status="not_configured", per_provider=[PerProviderData("codex", "Codex")],
        errors=[FetchError("NOT_CONFIGURED", "quota", "unconfigured")],
    )
    for loading in (False, True):
        panel.update_data(empty, loading=loading)
        assert panel.connection_card.isVisible()
        assert all(w.isHidden() for w in (panel.top_section, panel.trend_card, panel.activity_card))
    panel.connect_button.click()
    data = subscription()
    data.refresh_error_codes = ("AUTH_EXPIRED",)
    data.is_stale = True
    data.weekly_activity_source = "cache_mixed"
    panel.update_data(data)
    assert panel.reconnect_button.isVisible()
    assert panel.quota_hint.isHidden()
    assert panel.quota_bar.property("tone") == "stale"
    assert "重新连接" in panel.status_text.text()
    panel.reconnect_button.click()
    assert targets == ["codex", "codex"]
    data.refresh_error_codes = ("RATE_LIMITED",)
    panel.update_data(data)
    assert "频繁" in panel.status_text.text()
    assert panel.reconnect_button.isHidden()
    panel.update_data(subscription())
    assert panel.trend_card.isVisible() and panel.activity_card.isVisible()
    assert panel.connection_card.isHidden() and panel.reconnect_button.isHidden()


def test_quota_exhaustion_color_is_reset_on_billing_switch(panel):
    data = subscription()
    data.quota_windows = [QuotaWindow("session", "5 小时额度", 112, window_minutes=300)]
    panel.update_data(data)
    assert panel.today_card.value.property("tone") == "empty"
    assert panel.quota_used_label.text() == "已用 112%"
    panel.update_data(TokenData(per_provider=[PerProviderData("deepseek", "DeepSeek")]))
    assert panel.today_card.value.property("tone") == "normal"
    assert panel.quota_hint.isHidden()
    assert not panel.trend._allow_local_details


def test_day_click_filters_local_only_and_refresh_tracks_current_page(panel, qtbot):
    panel.update_data(subscription())
    panel.set_refreshing(True)
    plot = panel.trend.plot
    qtbot.waitUntil(lambda: plot.isVisible() and plot.width() > 120)
    scene = plot.getViewBox().mapViewToScene(QPointF(4, 1000))
    point = plot.mapFromScene(scene)
    qtbot.mouseClick(plot.viewport(), Qt.MouseButton.LeftButton, pos=point)
    qtbot.waitUntil(lambda: panel._local_analytics_dialog is not None, timeout=1500)
    local = panel._local_analytics_dialog
    assert local.provider.currentData() == "codex"
    assert local.start_date.date() == local.end_date.date() == QDate.currentDate().addDays(-2)
    assert local.result_stack.currentIndex() == 1
    assert panel.refresh_button.isEnabled()
    local.busy = True
    local.scan_busy_changed.emit(True)
    assert not panel.refresh_button.isEnabled()
    local._finished([], 0, False)
    assert panel.refresh_button.isEnabled()
    panel.settings_back_button.click()
    assert not panel.refresh_button.isEnabled()
    panel.analytics_action.trigger()
    assert local.isVisible() and local.restore_button.isHidden()
    assert local.provider.currentData() == ""


def test_platform_shortcut_only_uses_space_for_configured_rows(panel, qtbot):
    panel.activateWindow()
    qtbot.waitUntil(panel.isActiveWindow)
    qtbot.keyClick(panel, Qt.Key.Key_K, Qt.KeyboardModifier.ControlModifier)
    picker = panel.provider_quick_combo
    qtbot.waitUntil(picker.popup.isVisible, timeout=1000)
    assert picker.popup.height() < 350
    assert picker.grid.count() == 1
    picker.hidePopup()


def test_calendar_opens_only_a_matching_recorded_day(panel, qtbot):
    data = subscription()
    data.daily_usage = data.weekly_usage
    panel.update_data(data)
    heatmap = panel.activity
    qtbot.waitUntil(lambda: any(day.has_source_data for _, day in heatmap._hits))
    active = next(rect.center().toPoint() for rect, day in heatmap._hits if day.has_source_data)
    blank = next(rect.center().toPoint() for rect, day in heatmap._hits if not day.has_source_data)
    left = Qt.MouseButton.LeftButton
    qtbot.mouseClick(heatmap, left, pos=blank)
    qtbot.mousePress(heatmap, left, pos=active)
    qtbot.mouseRelease(heatmap, left, pos=blank)
    assert panel._local_analytics_dialog is None
    qtbot.mouseClick(heatmap, left, pos=active)
    assert panel._local_analytics_dialog.start_date.date() == QDate.currentDate().addDays(-2)
    panel.show_overview()
    panel.update_data(TokenData(per_provider=[PerProviderData("deepseek", "DeepSeek")],
                                daily_usage=data.daily_usage))
    assert not heatmap.allow_local_details


def test_calendar_distinguishes_subscription_placeholders_and_billing_currency(panel, qtbot):
    data = subscription()
    data.daily_usage = [{"date": date.today().isoformat(), "tokens": 2000, "cost_cny": 0}]
    heatmap = panel.activity
    for currency, expected in [(None, None), ("USD", "$0.0123"), ("CNY", "¥0.0123")]:
        if currency:
            data = TokenData(
                per_provider=[PerProviderData("deepseek", "DeepSeek")], currency=currency,
                daily_usage=[{"date": date.today().isoformat(), "tokens": 2000, "cost_cny": 0.0123}],
            )
        panel.update_data(data)
        qtbot.waitUntil(lambda: bool(heatmap._hits))
        pos = next(rect.center().toPoint() for rect, day in heatmap._hits if day.has_source_data)
        qtbot.mouseMove(heatmap, pos)
        qtbot.waitUntil(heatmap._tooltip.isVisible, timeout=1000)
        summary = heatmap._tooltip._body.text()
        if expected:
            assert expected in summary
        else:
            assert "使用金额" not in summary
        qtbot.mouseMove(heatmap, heatmap.rect().topLeft())


def test_account_wide_limits_stay_visible_ahead_of_model_limits(panel):
    data = subscription()
    data.quota_windows[:0] = [
        QuotaWindow("codex-extra-fast", "Fast", 91, window_minutes=300),
        QuotaWindow("codex-extra-pro", "Pro", 95, window_minutes=10080),
    ]
    panel.update_data(data)
    assert panel.today_card.value.text() == "65%"
    assert panel.quota_rows[0].value.text() == "15%"


def test_initial_expand_reveals_active_provider_at_end_of_strip(qtbot, monkeypatch, panel):
    monkeypatch.setattr("ui.provider_picker.pinned_provider_ids",
                        lambda *_: ["codex", "claude", "deepseek", "mimo", "workbuddy"])
    widget = MainPanel()
    qtbot.addWidget(widget)
    widget.update_data(TokenData(per_provider=[PerProviderData("workbuddy", "WorkBuddy")]))
    widget.show()
    button = widget.provider_shortcuts.buttons["workbuddy"]
    viewport = widget.provider_scroll.viewport()
    qtbot.waitUntil(lambda: viewport.rect().contains(button.mapTo(viewport, button.rect().center())),
                    timeout=1000)


def test_empty_snapshot_and_keyboard_navigation_keep_selected_provider(panel, qtbot, monkeypatch):
    monkeypatch.setitem(runtime._config, "ACTIVE_PROVIDER", "claude")
    panel.update_data(TokenData(status="not_configured"))
    with qtbot.waitSignal(panel.connection_requested) as signal:
        panel.connect_button.click()
    assert signal.args == ["claude"]
    panel.activateWindow()
    qtbot.waitUntil(panel.isActiveWindow)
    with qtbot.waitSignal(panel.refresh_requested):
        qtbot.keyClick(panel, Qt.Key.Key_F5)
    with qtbot.waitSignal(panel.settings_requested):
        qtbot.keyClick(panel, Qt.Key.Key_Comma, Qt.KeyboardModifier.ControlModifier)


@pytest.mark.parametrize("today", [12, 30, 31])
def test_month_end_ticks_do_not_overlap(qtbot, today):
    chart = MonthlyCreditChart()
    qtbot.addWidget(chart)
    chart.resize(400, 140)
    chart.layout().activate()
    chart.set_data({today: 1.0}, days=31, today=today)
    days = [int(value) for value, _ in chart._day_ticks]
    assert today in days
    assert all(b - a >= 2 for a, b in zip(days, days[1:]))
    if today != 30:
        assert 31 in days
