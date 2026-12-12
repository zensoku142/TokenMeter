import os
from unittest.mock import Mock

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import pytest
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QWidget

from config.defaults import DEFAULT_CONFIG
from data.store import TokenData
from ui.i18n import tr
from ui.qt_settings import SettingsWindow


@pytest.fixture
def window(qtbot, monkeypatch):
    # 使用受控配置核对真实导航，不读取个人 CLI 账户或进行网络探测。
    monkeypatch.setattr("ui.qt_settings.configured_provider_ids", lambda: ["codex", "claude"])
    monkeypatch.setattr("ui.qt_settings.config_manager.load_config", lambda: DEFAULT_CONFIG.copy())
    monkeypatch.setattr("ui.qt_settings.config_manager.all_config", lambda: DEFAULT_CONFIG.copy())
    monkeypatch.setattr("ui.qt_settings.config_manager.get", DEFAULT_CONFIG.get)
    widget = SettingsWindow()
    qtbot.addWidget(widget)
    widget.show()
    return widget


def test_home_opens_selected_provider_and_returns_without_rebuilding_form(window):
    original_provider = window._values()["ACTIVE_PROVIDER"]
    assert window.home.isVisible()
    assert window.tabs.tabBar().isHidden()
    assert window.section_tabs.isHidden()
    assert window.account_profiles_page is None
    window.home.provider_requested.emit("codex")
    assert window.tabs.currentWidget() is window.scroll_area
    assert window.provider_combo.currentData() == "codex"
    assert window._values()["ACTIVE_PROVIDER"] == original_provider
    assert window.navigate_back()
    window.home.page_requested.emit("connections")
    assert window.provider_combo.currentData() == "codex"
    assert window.navigate_back()
    assert window.home.isVisible() and not window.navigate_back()


def test_home_shows_configuration_and_tests_the_viewed_provider(window, monkeypatch):
    assert window.home.count.text() == tr("已配置 {count} 个平台", count=2)
    original_provider = window._values()["ACTIVE_PROVIDER"]
    monkeypatch.setattr("ui.qt_settings.ConnectionWorker.start", Mock())
    window.home._chips["codex"].click()
    window.test_button.click()
    assert window._worker._config["ACTIVE_PROVIDER"] == "codex"
    window._connection_result(TokenData(status="ok"))
    assert window.connection_feedback.text() == tr("连接成功。")
    assert window._values()["ACTIVE_PROVIDER"] == original_provider

    monkeypatch.setattr("ui.qt_settings.configured_provider_ids", lambda: [])
    window.navigate_back()
    assert window.home.count.text() == tr("添加常用平台，查看额度或余额。")
    assert window.home.manage.text() == tr("添加连接")


def test_more_keeps_hidden_providers_reachable_in_a_narrow_window(window, qtbot, monkeypatch):
    sources = ["deepseek", "workbuddy", "openai", "nayuto", "codex", "cursor"]
    monkeypatch.setattr("ui.qt_settings.configured_provider_ids", lambda: sources)
    monkeypatch.setattr("ui.provider_picker.configured_provider_ids", lambda _config: sources)
    window.resize(440, 580)
    window.show_home()
    home = window.home
    qtbot.waitUntil(home.more.isVisible)
    visible = sum(chip.isVisible() for chip in home._chips.values())
    assert home.more.text() == f"+{len(sources) - visible}"
    assert home.chip_scroll.horizontalScrollBar().maximum() == 0
    home.manage.setFocus()
    for target in (*home._chips.values(), home.more, home._buttons["appearance"]):
        if target.isVisible():
            qtbot.keyClick(window.focusWidget(), Qt.Key.Key_Tab)
            assert window.focusWidget() is target
    qtbot.mouseClick(home.more, Qt.MouseButton.LeftButton)
    assert window.provider_combo.popup.isVisible()
    assert window.provider_combo.filter_buttons["configured"].isChecked()
    assert window.provider_combo.grid.count() == len(sources)
    window.provider_combo.hidePopup()
    assert window.navigate_back()
    assert home.isVisible()


def test_density_and_navigation_of_home_rows(window, qtbot):
    home = window.home
    for route, button in home._buttons.items():
        state = home._states[route]
        assert button.height() >= 44
        assert button.accessibleDescription() == state.text()
        # 点击摘要也应触发整行导航，不能被子标签截获。
        pos = state.mapTo(button, state.rect().center())
        assert button.childAt(pos) is None
        qtbot.mouseClick(button, Qt.MouseButton.LeftButton, pos=pos)
        assert not home.isVisible()
        qtbot.keyClick(window, Qt.Key.Key_Escape)
        assert home.isVisible()


def test_peak_pricing_collapses_without_losing_edits(window):
    window.open_provider("deepseek")
    window.deepseek_peak_pricing_enabled.setChecked(True)
    start = window.deepseek_peak_period_1_start
    start.setTime(start.time().addSecs(3600))
    edited = start.time()
    window.deepseek_peak_pricing_enabled.setChecked(False)
    assert not start.isVisible() and not start.isEnabled()
    window.deepseek_peak_pricing_enabled.setChecked(True)
    assert start.isVisible() and start.isEnabled() and start.time() == edited


def test_reminder_summary_and_dependent_preferences(window):
    window.open_section("collection")
    window.section_tabs.setCurrentIndex(1)
    window.quota_forecast_check.setChecked(True)
    window.quota_alert_check.setChecked(True)
    window.quota_alert_threshold.setValue(20)
    assert window.quota_recovery_check.text() == tr("剩余超过 {threshold}% 时提醒恢复", threshold=25)
    window.quota_recovery_check.setChecked(True)
    window.quota_quiet_check.setChecked(True)
    assert window.quota_quiet_start.isVisible()
    window.quota_alert_check.setChecked(False)
    assert not window.quota_quiet_start.isEnabled()
    assert not window.quota_quiet_check.isEnabled()
    assert not window.quota_recovery_check.isEnabled()
    assert window.quota_forecast_check.isEnabled()
    assert window._values()["QUOTA_QUIET_ENABLED"]
    assert window._values()["QUOTA_RECOVERY_ALERT_ENABLED"]
    assert window._values()["QUOTA_ALERT_THRESHOLD"] == 20
    window.navigate_back()
    assert tr("提醒已关") in window.home._states["collection"].text()

    window.open_section("collection")
    window.section_tabs.setCurrentIndex(1)
    window.quota_alert_check.setChecked(True)
    assert window.quota_quiet_start.isVisible() and window.quota_quiet_start.isEnabled()
    window.quota_quiet_check.setChecked(False)
    assert not window.quota_quiet_start.isVisible()
    window.navigate_back()
    assert tr("已启用 {count} 项提醒", count=2) in window.home._states["collection"].text()


def test_ring_follows_favorites_without_a_second_source_selector(window, qtbot):
    window.background_provider_checks["codex"].setChecked(True)
    window.open_section("desktop")
    window.floating_style_combo.setCurrentIndex(window.floating_style_combo.findData("light_ring"))
    assert not hasattr(window, "ring_sources_button")
    assert window.ring_sources_widget.isVisible()
    assert window.ring_follow_theme_check.isVisible()
    assert not window.edge_hide_check.isVisible()
    assert not window.quota_ring_counterclockwise_check.isVisible()
    assert window._values()["BACKGROUND_PROVIDER_IDS"] == ["codex"]
    window.floating_style_combo.setCurrentIndex(window.floating_style_combo.findData("ball"))
    assert not window.ring_sources_widget.isVisible()
    assert window.edge_hide_check.isVisible() and window.quota_ring_counterclockwise_check.isVisible()
    qtbot.keyClick(window, Qt.Key.Key_Escape)
    assert window.home.isVisible()
    window.open_section("collection")
    window.navigate_back()
    assert window.home.isVisible()


def test_group_switches_keep_control_instances_and_one_back_level(window, qtbot):
    reminder = window.quota_alert_check
    window.home.page_requested.emit("collection")
    assert window.refresh_seconds.isVisible()
    assert not reminder.isVisible()
    assert window.section_tabs.isVisible()
    window.section_tabs.setCurrentIndex(1)
    assert window.quota_alert_check is reminder and reminder.isVisible()
    assert not window.refresh_seconds.isVisible()
    qtbot.keyClick(window, Qt.Key.Key_Escape)
    assert window.home.isVisible()
    window.home.page_requested.emit("desktop")
    assert window.floating_style_combo.isVisible()
    window.section_tabs.setCurrentIndex(1)
    assert window.vpet_check.isVisible()
    assert window.navigate_back()
    window.home.page_requested.emit("system")
    assert window.language_combo.isVisible()
    assert window.data_dir_edit.isVisible()


def test_profiles_scope_and_return_flush_pending_edits(window, monkeypatch):
    # 档案页只在真正访问时构建，返回先结束当前编辑，再回到账户连接。
    window.open_account_profiles()
    assert isinstance(window.account_profiles_page, QWidget)
    flush = Mock()
    monkeypatch.setattr(window, "flush_pending_saves", flush)
    assert window.navigate_back()
    assert window.tabs.currentWidget() is window.scroll_area
    assert window.navigate_back()
    assert window.home.isVisible()
    assert flush.call_count == 2
