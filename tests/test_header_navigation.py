"""Real Qt navigation and quota details with isolated preferences and synthetic data."""

import json
import os
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import pytest
import requests
from PySide6.QtCore import QPoint, QRect, QSize, Qt
from PySide6.QtTest import QSignalSpy, QTest
from PySide6.QtWidgets import QAbstractButton, QApplication, QPushButton, QToolButton, QWidget

from api.providers import PROVIDERS
from api.providers.base import QuotaWindow
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG
from data import history
from data.store import PerProviderData, TokenData
from ui import provider_picker
from ui.i18n import configure_language
from ui.provider_branding import provider_icon
from ui.qt_panel import MainPanel
from ui.qt_theme import configure_theme

APP = QApplication.instance() or QApplication([])


@pytest.fixture(autouse=True)
def isolated_navigation(monkeypatch, tmp_path):
    values = {**DEFAULT_CONFIG, "ACTIVE_PROVIDER": "deepseek"}
    layout_path = tmp_path / "panel-layout.json"
    layout_path.write_text(json.dumps({
        "pinned_providers": ["codex", "claude", "cursor", "gemini", "kimi"],
    }), encoding="utf-8")
    monkeypatch.setattr(config_manager, "_config", values)
    monkeypatch.setattr(config_manager, "load_config", lambda: values.copy())
    monkeypatch.setattr(config_manager, "PANEL_LAYOUT_PATH", layout_path)
    monkeypatch.setattr(config_manager, "save_config", Mock(side_effect=AssertionError("no credential writes")))
    monkeypatch.setattr(provider_picker, "configured_provider_ids", lambda *_args: [])
    monkeypatch.setattr(history, "DB_PATH", tmp_path / "usage.db")
    monkeypatch.setattr(TokenData, "_provider_snapshots", {})
    monkeypatch.setattr(TokenData, "_last_snapshot", None)
    # 导航仅消费合成快照；防止未来自动发现账号的改动读取宿主凭据或发送网络请求。
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(requests.Session, "request", Mock(side_effect=AssertionError("no network")))
    configure_language(APP, "zh-cn")
    configure_theme(APP, "dark")
    yield
    configure_language(APP, "zh-cn")
    configure_theme(APP, "dark")


@pytest.fixture
def panel():
    widget = MainPanel()
    widget.resize(560, widget.height())
    widget.show()
    APP.processEvents()
    yield widget
    widget.provider_quick_combo.hidePopup()
    widget.close()


def provider_data(provider_id="claude", account="synthetic-account", windows=None):
    if windows is None:
        windows = [QuotaWindow(f"quota-{index}", f"Synthetic quota {index}", index * 20)
                   for index in range(5)]
    return TokenData(
        status="ok", account_key=account,
        last_success_at=datetime(2026, 9, 5, 12),
        quota_source="interface", quota_windows=windows,
        per_provider=[PerProviderData(provider_id, PROVIDERS[provider_id].name, status="ok")],
    )


def header_button_bounds(panel):
    # 平台胶囊在可横向滚动的视口里：只取视口内实际显示的部分，完全滚出视口的不计入。
    viewport = panel.provider_scroll.viewport()
    chip_area = QRect(viewport.mapTo(panel.header, QPoint()), viewport.size())
    bounds = {}
    for button in panel.header.findChildren(QAbstractButton):
        if not button.isVisible():
            continue
        rect = QRect(button.mapTo(panel.header, QPoint()), button.size())
        if viewport.isAncestorOf(button):
            rect = rect.intersected(chip_area)
        if not rect.isEmpty():
            bounds[button] = rect
    return bounds


@pytest.mark.parametrize("theme", ["dark", "light"])
@pytest.mark.parametrize("size", [20, 32])
def test_codex_uses_recognizable_openai_brand_image(theme, size):
    configure_theme(APP, theme)
    codex = provider_icon("codex", size).pixmap(size, size).toImage()
    openai = provider_icon("openai", size).pixmap(size, size).toImage()
    assert not codex.isNull()
    assert codex == openai
    assert codex != provider_icon("nayuto", size).pixmap(size, size).toImage()


def test_header_uses_brand_shortcuts_with_accessible_names(panel):
    assert panel.provider_quick_combo.isHidden()
    assert panel.chip_row.layout().count() == 2
    assert panel.chip_row.layout().itemAt(0).widget() is panel.provider_scroll
    assert panel.chip_row.layout().itemAt(1).widget() is panel.provider_manage_button
    assert {action.text() for action in panel.view_menu.actions()} == {"平台详情", "本机统计"}
    assert panel.provider_shortcuts.isVisible()
    assert panel.provider_manage_button.isVisible()
    assert panel.provider_manage_button.text() == ""
    assert panel.provider_manage_button.toolTip()
    assert panel.provider_manage_button.accessibleName()
    for provider_id, button in panel.provider_shortcuts.buttons.items():
        assert button.isVisible()
        assert button.text() == PROVIDERS[provider_id].name
        assert isinstance(button, QPushButton)
        assert button.toolTip() and button.accessibleName()
        assert not button.icon().isNull()


@pytest.mark.parametrize("provider_id", ["deepseek", "nayuto"])
def test_current_provider_is_visible_and_checked_even_when_not_pinned(panel, provider_id):
    if provider_id != "deepseek":
        panel.update_data(provider_data(provider_id))
        APP.processEvents()
    current = panel.provider_shortcuts.buttons[provider_id]
    assert current.isVisible() and current.isChecked()
    assert sum(button.isChecked() for button in panel.provider_shortcuts.buttons.values()) == 1


def test_clicking_selected_brand_cannot_remove_its_highlight(panel):
    current = panel.provider_shortcuts.buttons["deepseek"]
    for _ in range(2):
        QTest.mouseClick(current, Qt.MouseButton.LeftButton)
        APP.processEvents()
        assert current.isChecked()
        assert panel.provider_quick_combo.isHidden()


def test_platform_selection_retargets_without_delaying_the_checked_button(panel):
    chips = panel.provider_shortcuts
    chips.set_current("codex")
    animation = chips._selection
    animation.setCurrentTime(70)
    middle = animation.currentValue()
    assert middle != animation.startValue() and middle != animation.endValue()
    chips.set_current("claude")
    assert animation.startValue() == middle
    assert chips.buttons["claude"].isChecked()
    animation.setCurrentTime(animation.duration())
    chips.set_current("claude")
    assert animation.state() == animation.State.Stopped


def test_brand_click_selects_correct_provider_once(panel):
    selected = QSignalSpy(panel.provider_selected)
    QTest.mouseClick(panel.provider_shortcuts.buttons["claude"], Qt.MouseButton.LeftButton)
    APP.processEvents()
    assert selected.count() == 1 and selected.at(0) == ["claude"]
    assert panel.provider_shortcuts.buttons["claude"].isChecked()
    assert not panel.provider_shortcuts.buttons["deepseek"].isChecked()
    assert panel.provider_quick_combo.isHidden()


def test_dragging_platform_chips_saves_order_without_switching_platform(panel):
    state = {"pinned_providers": ["deepseek", "codex"], "compact_providers": ["cursor"]}
    config_manager.save_panel_layout_state(state)
    shortcuts = panel.provider_shortcuts
    shortcuts.refresh()
    APP.processEvents()
    source, target = (shortcuts.buttons[pid] for pid in ("deepseek", "codex"))
    destination = source.mapFromGlobal(target.mapToGlobal(target.rect().center()))
    switches = QSignalSpy(panel.provider_selected)
    moves = QSignalSpy(panel.header.dragged)

    QTest.mousePress(source, Qt.MouseButton.LeftButton, pos=source.rect().center())
    QTest.mouseMove(source, destination)
    assert shortcuts.is_reordering
    QTest.mouseRelease(source, Qt.MouseButton.LeftButton, pos=destination)
    APP.processEvents()

    assert config_manager.load_panel_layout_state() == {**state, "pinned_providers": ["codex", "deepseek"]}
    assert list(shortcuts.buttons) == ["codex", "deepseek"]
    assert shortcuts.buttons["deepseek"].isChecked()
    assert switches.count() == moves.count() == 0
    shortcuts.refresh()
    assert list(shortcuts.buttons) == ["codex", "deepseek"]
    QTest.mouseClick(shortcuts.buttons["codex"], Qt.MouseButton.LeftButton)
    assert switches.count() == 1 and switches.at(0) == ["codex"]


def test_dragging_temporary_platform_saves_position_without_pinning_it(panel):
    config_manager.save_panel_layout_state({"pinned_providers": ["codex", "claude"]})
    shortcuts = panel.provider_shortcuts
    shortcuts.refresh()
    APP.processEvents()
    source, target = (shortcuts.buttons[pid] for pid in ("deepseek", "claude"))
    destination = source.mapFromGlobal(target.mapToGlobal(target.rect().center()))

    QTest.mousePress(source, Qt.MouseButton.LeftButton, pos=source.rect().center())
    QTest.mouseMove(source, destination)
    QTest.mouseRelease(source, Qt.MouseButton.LeftButton, pos=destination)
    APP.processEvents()

    assert list(shortcuts.buttons) == ["codex", "claude", "deepseek"]
    assert config_manager.load_panel_layout_state() == {
        "pinned_providers": ["codex", "claude"],
        "provider_shortcut_positions": {"deepseek": 2},
    }
    shortcuts.set_current("codex")
    assert list(shortcuts.buttons) == ["codex", "claude"]
    shortcuts.set_current("deepseek")
    assert list(shortcuts.buttons) == ["codex", "claude", "deepseek"]


def test_chip_drag_scrolls_the_strip_and_cancels_outside_the_viewport(panel):
    state = {"pinned_providers": ["deepseek", "mimo", "codex", "claude", "workbuddy", "cursor"]}
    config_manager.save_panel_layout_state(state)
    panel.resize(440, panel.height())
    shortcuts = panel.provider_shortcuts
    shortcuts.refresh()
    APP.processEvents()
    source = shortcuts.buttons["deepseek"]
    viewport = panel.provider_scroll.viewport()
    edge = viewport.mapToGlobal(QPoint(viewport.width() - 3, viewport.height() // 2))
    bar = panel.provider_scroll.horizontalScrollBar()
    switches = QSignalSpy(panel.provider_selected)
    assert bar.maximum() > 0

    QTest.mousePress(source, Qt.MouseButton.LeftButton, pos=source.rect().center())
    QTest.mouseMove(source, source.mapFromGlobal(edge))
    QTest.qWait(200)
    assert shortcuts.is_reordering and bar.value() > 0
    QTest.mouseRelease(source, Qt.MouseButton.LeftButton, pos=source.mapFromGlobal(edge + QPoint(0, 40)))
    APP.processEvents()

    assert not shortcuts.is_reordering
    assert config_manager.load_panel_layout_state() == state
    assert list(shortcuts.buttons) == state["pinned_providers"][:5]
    assert switches.count() == 0


def test_plus_opens_search_without_exposing_dropdown(panel):
    QTest.mouseClick(panel.provider_manage_button, Qt.MouseButton.LeftButton)
    APP.processEvents()
    assert panel.provider_quick_combo.popup.isVisible()
    assert panel.provider_quick_combo.search.isVisible()
    assert panel.provider_quick_combo.isHidden()
    panel.provider_quick_combo.search.setText("claude")
    QTest.keyClick(panel.provider_quick_combo.search, Qt.Key.Key_Return)
    APP.processEvents()
    assert panel.provider_quick_combo.currentData() == "claude"
    assert not panel.provider_quick_combo.popup.isVisible()
    assert panel.provider_quick_combo.isHidden()


def test_returning_from_settings_keeps_icon_navigation(panel):
    panel.show_settings(QWidget())
    APP.processEvents()
    assert panel.provider_quick_combo.isHidden()
    assert not panel.provider_shortcuts.isVisible()
    panel.show_overview()
    APP.processEvents()
    assert panel.provider_quick_combo.isHidden()
    assert panel.provider_shortcuts.isVisible()
    assert panel.provider_manage_button.isVisible()


@pytest.mark.parametrize("width", [460, 560])
def test_peak_badge_stays_in_today_card_and_never_moves_or_clips_header_buttons(panel, width):
    panel.resize(width, panel.height())
    APP.processEvents()
    assert panel.width() == width
    assert panel.pricing_badge.parentWidget() is panel.today_card
    assert not panel.header.isAncestorOf(panel.pricing_badge)
    baseline = header_button_bounds(panel)
    assert baseline and panel.provider_manage_button in baseline
    assert panel.provider_manage_button.size() == QSize(30, 30)
    for enabled, peak, label in (
        (True, True, "峰时 2× · 12:00 结束"),
        (True, False, "谷时 1× · 08:00 结束"),
        (False, False, ""),
    ):
        panel.set_pricing_state(enabled, peak, label, "Synthetic price state")
        APP.processEvents()
        assert panel.pricing_badge.isVisible() is enabled
        assert panel.provider_shortcuts.isVisible()
        assert panel.provider_quick_combo.isHidden()
        bounds = header_button_bounds(panel)
        assert bounds == baseline
        for button, rect in bounds.items():
            assert panel.header.rect().contains(rect), button.accessibleName()
        rectangles = list(bounds.values())
        assert all(not rect.intersects(other)
                   for index, rect in enumerate(rectangles) for other in rectangles[index + 1:])


def test_subscription_card_shows_quota_without_a_details_button(panel):
    panel.update_data(provider_data())
    APP.processEvents()
    assert panel.quota_bar.isVisible()
    assert panel.account_title.isVisible()
    assert all(button.text() != "额度明细" for button in panel.findChildren(QToolButton))


def test_provider_chips_scroll_fade_and_keep_current_visible(panel, tmp_path):
    from PySide6.QtCore import QPointF
    from PySide6.QtGui import QWheelEvent

    # 写 5 个有效平台收藏，在 460 宽下会超出可视区。
    config_manager.PANEL_LAYOUT_PATH.write_text(
        json.dumps({"pinned_providers": ["deepseek", "mimo", "codex", "claude", "workbuddy"]}),
        encoding="utf-8",
    )
    panel.resize(460, panel.height())
    panel.provider_shortcuts.refresh()
    panel.provider_shortcuts.set_current("deepseek")
    APP.processEvents()

    for provider_id, button in panel.provider_shortcuts.buttons.items():
        assert button.text() == PROVIDERS[provider_id].name
        assert isinstance(button, QPushButton)
        assert button.height() == 30

    bar = panel.provider_scroll.horizontalScrollBar()
    assert bar.maximum() > 0
    assert panel.provider_scroll._fade_effect.isEnabled()

    # 切换到最后一个平台，确保其按钮完全落在视口内。
    panel.update_data(provider_data("workbuddy"))
    APP.processEvents()
    last_button = panel.provider_shortcuts.buttons["workbuddy"]
    viewport_rect = panel.provider_scroll.viewport().rect()
    button_rect = QRect(last_button.mapTo(panel.provider_scroll.viewport(), QPoint()), last_button.size())
    assert viewport_rect.contains(button_rect)

    # 滚回最左，再发纵向滚轮事件，横向滚动值应变化。
    bar.setValue(0)
    APP.processEvents()
    before = bar.value()
    event = QWheelEvent(
        QPointF(10, 10),
        QPointF(10, 10),
        QPoint(0, 0),
        QPoint(0, -120),
        Qt.MouseButton.NoButton,
        Qt.KeyboardModifier.NoModifier,
        Qt.ScrollPhase.NoScrollPhase,
        False,
    )
    APP.sendEvent(panel.provider_scroll.viewport(), event)
    APP.processEvents()
    assert bar.value() > before

    # 滚到最右时渐隐关闭。
    bar.setValue(bar.maximum())
    APP.processEvents()
    assert not panel.provider_scroll._fade_effect.isEnabled()


def test_single_row_header_switches_between_provider_chips_and_back_button(panel):
    assert panel.header.accessibleName() == "TokenMeter"
    assert panel.header.height() == 32
    assert panel.chip_row.parentWidget() is panel.header_row
    assert panel.pin_button.parentWidget() is panel.header_row
    assert panel.chip_row.isVisible()
    assert panel.settings_back_button.isHidden()

    panel.show_settings(QWidget())
    APP.processEvents()
    assert panel.chip_row.isHidden()
    assert panel.settings_back_button.isVisible()

    panel.show_overview()
    APP.processEvents()
    assert panel.chip_row.isVisible()
    assert panel.settings_back_button.isHidden()
