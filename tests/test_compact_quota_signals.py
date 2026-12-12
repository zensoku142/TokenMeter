"""Consistent weekly quota warnings across the ball, pill and light ring."""

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from PySide6.QtCore import QPoint, Qt
from PySide6.QtGui import QColor
from PySide6.QtWidgets import QApplication

from api.providers.base import QuotaWindow
from config import runtime as config_manager
from data.store import PerProviderData, TokenData
from ui.i18n import tr
from ui.light_ring import LightRingWidget
from ui.qt_ball import FloatingUsageBall, FloatingUsagePill
from ui.qt_theme import current_theme
from ui.qt_widget import FloatingWidget

APP = QApplication.instance() or QApplication([])


@pytest.fixture(autouse=True)
def isolate(monkeypatch, tmp_path):
    monkeypatch.setattr(config_manager, "PANEL_LAYOUT_PATH", tmp_path / "layout.json")
    monkeypatch.setitem(config_manager._config, "QUOTA_ALERT_THRESHOLD", 20)


def snapshot(provider="codex", *, used=80, weekly_id="week", **changes):
    windows = [
        QuotaWindow(weekly_id, "每周额度", used, window_minutes=10_080),
        QuotaWindow("session", "5 小时额度", 21, window_minutes=300),
    ]
    return TokenData(
        per_provider=[PerProviderData(provider, provider)], last_success_at=datetime.now(),
        quota_windows=windows, status="ok", **changes,
    )


def update(ball, data):
    widget = SimpleNamespace(
        _sync_vpet_usage=lambda: None, _data=data, _refreshing=False,
        _fit_compact_pill=lambda item: item.setFixedWidth(item.reading_width()),
        ball=ball, panel=None,
    )
    FloatingWidget._apply_update(widget)


@pytest.mark.parametrize("kind", [FloatingUsageBall, FloatingUsagePill])
def test_compact_material_and_press_do_not_move_the_drag_anchor(kind, monkeypatch, qtbot):
    monkeypatch.setitem(config_manager._config, "UI_GLASS_EFFECT", True)
    monkeypatch.setattr("ui.qt_ball.acrylic_supported", lambda: True)
    monkeypatch.setattr("ui.qt_ball.transparency_allowed", lambda: True)
    monkeypatch.setattr("ui.panel_card.set_window_acrylic", lambda *_: True)
    ball = kind()
    qtbot.addWidget(ball)
    ball.show()
    ball.move(QPoint(120, 120))
    APP.processEvents()
    layer = ball._backdrop
    assert layer.isVisible() and ball.property("nativePanelGlass")
    assert layer.geometry() == ball._backdrop_rect().translated(ball.pos())
    original = ball.geometry()
    qtbot.mousePress(ball, Qt.MouseButton.LeftButton)
    ball._press.setCurrentTime(60)
    assert 0 < ball._press.currentValue() < 1
    qtbot.mouseRelease(ball, Qt.MouseButton.LeftButton)
    qtbot.waitUntil(lambda: ball._press.state() == ball._press.State.Stopped)
    assert ball._press.currentValue() == 0 and ball.geometry() == original
    ball.hide()
    assert not layer.isVisible()
    monkeypatch.setitem(config_manager._config, "UI_GLASS_EFFECT", False)
    ball.show()
    assert not layer.isVisible() and ball.property("basicPanelTransparency") == 0


@pytest.mark.parametrize("provider", ["codex", "claude"])
@pytest.mark.parametrize("used, tone, label", [
    (80, "low", "周额度偏低"), (100, "empty", "周额度已用尽"),
])
def test_compact_quota_signals_leave_main_reading_and_width_intact(provider, used, tone, label):
    data = snapshot(provider, used=used)
    rail = LightRingWidget()
    rail.set_sources([provider])
    rail.set_data({provider: data})
    item = rail.items[provider]
    assert item.value == "79%" and tr(label) in item.accessibleDescription()
    for ball in (FloatingUsageBall(), FloatingUsagePill()):
        update(ball, snapshot(provider, used=79))
        width = ball.width()
        update(ball, data)
        assert ball.width() == width
        assert ball._quota_remaining == 79
        assert ball._quota_secondary_tone == tone
        assert tr(label) in ball.toolTip() and tr(label) in ball.accessibleDescription()
        image = ball.grab().toImage()
        ratio = image.devicePixelRatio()
        color = QColor(current_theme().danger if tone == "empty" else current_theme().warning)
        # 球的外环从正上方向左延伸，取弧内而非端点，避免刚好读到抗锯齿半透明边缘。
        x, y = ((21, 16) if isinstance(ball, FloatingUsagePill) else (39, 6))
        pixels = [image.pixelColor(round(x * ratio), round(y * ratio) + offset) for offset in (-1, 0, 1)]
        assert any(sum(abs(a - b) for a, b in zip(pixel.getRgb()[:3], color.getRgb()[:3])) < 100
                   for pixel in pixels)
        ball.close()
    rail.close()


@pytest.mark.parametrize("ball_class", [FloatingUsageBall, FloatingUsagePill])
def test_stale_expired_and_model_scoped_quotas_do_not_raise_weekly_alerts(ball_class, monkeypatch):
    ball = ball_class()
    data = snapshot()
    update(ball, data)
    assert tr("周额度偏低") in ball.toolTip()
    # 同样的百分比在更新阈值和回退缓存时必须立即重算，不能命中先前的绘制状态。
    monkeypatch.setitem(config_manager._config, "QUOTA_ALERT_THRESHOLD", 19)
    update(ball, data)
    assert ball._quota_secondary_tone == "normal"
    monkeypatch.setitem(config_manager._config, "QUOTA_ALERT_THRESHOLD", 20)
    for change in ({"is_stale": True}, {"quota_source": "cache"}, {"refresh_error_codes": ("AUTH_EXPIRED",)}):
        update(ball, snapshot(**change))
        assert ball._quota_secondary_tone == "stale"
        assert tr("周额度偏低") not in ball.accessibleDescription()
    data.quota_windows[0] = QuotaWindow("week", "每周额度", 100,
                                       datetime.now() - timedelta(minutes=1), 10_080)
    update(ball, data)
    assert ball._quota_secondary_tone == "stale"
    for provider, window_id in (("codex", "codex-extra-0-secondary"), ("claude", "seven_day_sonnet"),
                                ("claude", "weekly_scoped-abc")):
        update(ball, snapshot(provider, weekly_id=window_id))
        assert ball._quota_secondary_remaining is None
        assert tr("周额度偏低") not in ball.toolTip()
    ball.close()
