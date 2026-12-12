import json
import math
import os
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
os.environ["APPDATA"] = str(Path.cwd() / ".test-appdata")

import pyqtgraph as pg
import pytest
from PySide6.QtCore import QDate, QEvent, QPoint, QPointF, QRect, QRectF, QSize, Qt, QTime
from PySide6.QtGui import QColor, QEnterEvent, QKeyEvent, QPainterPath, QWheelEvent
from PySide6.QtTest import QTest
from PySide6.QtWidgets import (
    QApplication,
    QColorDialog,
    QDialog,
    QDialogButtonBox,
    QFrame,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QStyle,
    QStyleOptionButton,
    QStyleOptionFrame,
    QToolButton,
    QWidget,
)

from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG, PROVIDER_IDS
from api.providers.base import FetchError, QuotaMetric, QuotaWindow
from updater.client import CheckResult, PetReleaseInfo, ReleaseAsset, ReleaseInfo, SemVer
from data.store import PerProviderData, TokenData
from ui.geometry import WorkArea
from ui.qt_ball import (
    PILL_HEIGHT,
    PILL_WIDTH,
    CodexLiquidMotion,
    FloatingUsageBall,
    FloatingUsagePill,
    LiquidSurfaceState,
)
from ui.qt_panel import (
    ACTIVITY_SECTION_HEIGHT,
    PANEL_HEIGHT,
    PANEL_MAX_WIDTH,
    PANEL_MIN_WIDTH,
    STATUS_SECTION_HEIGHT,
    TOP_SECTION_HEIGHT,
    TREND_SECTION_HEIGHT,
    MainPanel,
    MinuteDateEdit,
    MinuteUsageChart,
    ModelCreditRow,
    MonthlyCreditChart,
    StatisticsCard,
    TrendCard,
    compact_credit_total,
    credit_axis,
    daily_credit_values,
    format_codex_reset_time,
    format_codex_tokens,
    format_credit_number,
    format_money,
    format_money_axis,
    format_reset_countdown,
    format_token_axis,
)
from ui.qt_settings import SettingsWindow, _deepseek_2026_holiday_notice_url
from ui.qt_theme import DARK_THEME, LIGHT_THEME, configure_theme, current_theme
from ui.qt_update import AppUpdateController, UpdatePromptDialog
from ui.qt_widget import FloatingWidget
from ui.vpet_host import VPetHost, usage_message

APP = QApplication.instance() or QApplication([])
configure_theme(APP, "dark")


@pytest.fixture(autouse=True)
def isolate_ui_settings_state():
    # 自动保存可能在失焦或关闭时执行；UI 测试使用内存配置，不能读写真实凭据和启动项。
    values = DEFAULT_CONFIG.copy()

    def persist(changes):
        updated = config_manager.validate_config({**values, **changes})
        values.clear()
        values.update(updated)
        return values.copy()

    with (
        patch.object(config_manager, "_config", values),
        patch.object(config_manager, "load_config", side_effect=lambda: values.copy()),
        patch.object(config_manager, "save_config", side_effect=persist),
        patch("ui.qt_settings.sync_autostart"),
    ):
        yield
        # 既有测试保留部分隐藏窗口；清除其防抖任务，防止下个用例的事件循环误保存旧草稿。
        for window in APP.allWidgets():
            if isinstance(window, SettingsWindow):
                window._autosave_ready = False
                window._save_pending = False
                window._save_timer.stop()
                window._appearance_save_timer.stop()


def sample_data() -> TokenData:
    rows = [
        {
            "date": (date.today() - timedelta(days=offset)).isoformat(),
            "tokens": (offset + 1) * 10_000_000,
            "cost_cny": offset / 10,
        }
        for offset in range(7)
    ]
    return TokenData(
        status="ok",
        last_success_at=datetime.now(),
        total_cost_cny=12.34,
        daily_usage=rows,
    )


def sample_release(version: str = "1.3.4") -> ReleaseInfo:
    return ReleaseInfo(
        version=version,
        semver=SemVer.parse(version),
        tag_name=f"v{version}",
        published_at="2026-07-07T08:00:00Z",
        body="Bug fixes",
        is_prerelease=False,
        setup_asset=ReleaseAsset(
            name=f"TokenMeter-Setup-v{version}-x64.exe",
            download_url=f"https://github.com/zensoku142/TokenMeter/releases/download/v{version}/TokenMeter-Setup-v{version}-x64.exe",
            size=15,
        ),
        checksum_asset=ReleaseAsset(
            name="SHA256SUMS.txt",
            download_url=f"https://github.com/zensoku142/TokenMeter/releases/download/v{version}/SHA256SUMS.txt",
            size=2,
        ),
    )


def test_token_axis_uses_readable_units():
    assert format_token_axis(0) == "0万"
    assert format_token_axis(1_500) == "0.15万"
    assert format_token_axis(60_000_000) == "6000万"
    assert format_codex_tokens(2_607_632_527) == "26.1亿"
    assert format_codex_tokens(202_936_827) == "2亿"


def test_panel_token_values_use_readable_units():
    data = sample_data()
    data.today_tokens = 1_500_000
    data.balance_tokens = 250_000_000
    data.monthly_usage_tokens = 60_000_000
    panel = MainPanel()
    panel.update_data(data)

    assert panel.today_card.detail.text() == "150万 Token"
    assert not panel.today_card.detail.isHidden()
    assert panel.balance_card.detail.text() == "约 2.5亿"
    assert panel.month_card.detail.text() == "6000万"
    statistics = [label.text() for label in panel.statistics._values]
    assert "6000万" in statistics
    assert "2.8亿" in statistics
    assert panel.activity_summary.text().endswith("2.8亿")
    panel.close()


def test_panel_keeps_cached_values_visible_while_refreshing():
    data = sample_data()
    data.today_cost_cny = 1.25
    panel = MainPanel()

    panel.update_data(data, loading=False, refreshing=True)

    assert panel.today_card.value.text() == "¥1.25"
    assert panel.status_text.text() == "正在更新"
    panel.close()


def test_trend_uses_exactly_seven_cost_bars_with_hover_tooltip():
    trend = TrendCard()
    trend.set_rows(sample_data().daily_usage, date.today())
    trend.resize(480, TOP_SECTION_HEIGHT)
    trend.show()
    APP.processEvents()

    assert trend.title.text() == "近 7 天使用金额"
    assert trend.amount_button.text() == "金额趋势"
    assert trend.model_button.text() == "模型使用"
    assert trend.amount_button.width() == trend.model_button.width()
    assert trend._values == [0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.0]
    bar_items = [
        item
        for item in trend.plot.getPlotItem().items
        if isinstance(item, pg.BarGraphItem)
    ]
    assert bar_items == [trend._series]
    assert trend._series.opts["x"] == list(range(7))
    assert trend._series.opts["height"] == trend._values
    assert trend._series.opts["width"] == trend.BAR_WIDTH
    x_min, x_max = trend.plot.getViewBox().viewRange()[0]
    assert x_min == -0.5
    assert x_max == 6.5
    assert (date.today() - timedelta(days=6)).isoformat() in trend.tooltip_text(0)
    assert "使用金额：¥0.60" in trend.tooltip_text(0)

    scene_point = trend.plot.getViewBox().mapViewToScene(QPointF(0, 0.3))
    trend._on_mouse_moved((scene_point,))

    assert trend._hover_index == 0
    assert len(trend._series.opts["brushes"]) == 7
    assert trend.hover_tooltip.isVisible()
    assert trend.hover_tooltip.date_label.text() == (date.today() - timedelta(days=6)).isoformat()
    assert trend.plot.toolTip() == ""
    trend.close()


def test_nayuto_trend_groups_all_models_with_stable_order_colors_and_tooltip():
    current = date(2026, 8, 15)
    model_rows = [
        {
            "date": (current - timedelta(days=offset)).isoformat(),
            "models": [
                {
                    "model": "model-b",
                    "cache_hit_tokens": 2,
                    "cache_miss_tokens": 3,
                    "output_tokens": 5,
                    "total_tokens": 10,
                    "cost_cny": Decimal("0.0202"),
                },
                {
                    "model": "model-a",
                    "cache_hit_tokens": 40 - offset,
                    "cache_miss_tokens": 20,
                    "output_tokens": 10,
                    "total_tokens": 70 - offset,
                    "cost_cny": Decimal("0.1001"),
                },
            ],
        }
        for offset in range(6, -1, -1)
    ]
    trend = TrendCard()
    trend.set_rows(
        [{"date": current.isoformat(), "cost_cny": Decimal("0.1203"), "tokens": 80}],
        today=current,
        currency="USD",
        model_rows=model_rows,
        model_usage_enabled=True,
        provider_id="nayuto",
    )
    trend.resize(540, TOP_SECTION_HEIGHT)
    trend.show()
    trend.model_button.click()
    APP.processEvents()

    assert trend.title.text() == "近 7 天各模型 Token 使用量"
    assert trend._model_order == ["model-a", "model-b"]
    assert len(trend._values) == 14
    assert len(trend._bar_positions) == 14
    assert trend._bar_positions[2] - trend._bar_positions[0] == pytest.approx(1.0)
    assert trend._series.opts["width"] < trend.BAR_WIDTH
    first_color = trend._series.opts["brushes"][0].color()
    assert trend._series.opts["brushes"][2].color() == first_color

    tooltip = trend.tooltip_text(0)
    expected_order = [
        "08/09　总计",
        "模型　model-a",
        "输入（命中缓存）",
        "输入（未命中缓存）",
        "输出",
        "缓存命中率",
        "当日消耗金额　$0.1001",
    ]
    assert all(text in tooltip for text in expected_order)
    assert [tooltip.index(text) for text in expected_order] == sorted(
        tooltip.index(text) for text in expected_order
    )
    scene_point = trend.plot.getViewBox().mapViewToScene(
        QPointF(trend._bar_positions[0], trend._values[0] / 2)
    )
    trend._on_mouse_moved((scene_point,))
    assert trend.hover_tooltip.isVisible()
    assert trend.hover_tooltip.model_label.text() == "model-a"
    assert trend.hover_tooltip.cost_label.text() == "$0.1001"
    assert trend.plot.toolTip() == ""

    trend.amount_button.click()
    assert trend.title.text() == "近 7 天使用金额"
    trend.model_button.click()
    assert trend._model_order == ["model-a", "model-b"]
    trend.close()


def test_nayuto_model_trend_keeps_seven_dates_and_uses_own_empty_state():
    current = date(2026, 8, 15)
    trend = TrendCard()
    trend.set_rows(
        [],
        today=current,
        currency="USD",
        model_rows=[],
        model_usage_enabled=True,
        provider_id="nayuto",
    )
    trend.model_button.click()

    assert trend._dates == [current - timedelta(days=offset) for offset in range(6, -1, -1)]
    assert trend._model_order == []
    assert trend._values == []
    assert not trend.empty_label.isHidden()
    assert "暂无模型用量" in trend.empty_label.text()
    assert trend.plot.toolTip() == ""
    trend.close()


def test_nayuto_single_model_trend_uses_current_theme_accent():
    controller = configure_theme(APP, "dark")
    controller.set_appearance("dark", "#D14C2F", 82)
    current = date(2026, 8, 15)
    trend = TrendCard()
    try:
        trend.set_rows(
            [],
            today=current,
            currency="USD",
            model_rows=[
                {
                    "date": current.isoformat(),
                    "models": [
                        {
                            "model": "gpt-5.6-terra",
                            "cache_hit_tokens": 10,
                            "cache_miss_tokens": 20,
                            "output_tokens": 5,
                            "total_tokens": 35,
                            "cost_cny": Decimal("0.2833"),
                        }
                    ],
                }
            ],
            model_usage_enabled=True,
            provider_id="nayuto",
        )
        trend.model_button.click()

        assert trend._model_order == ["gpt-5.6-terra"]
        assert {
            brush.color().name().upper() for brush in trend._series.opts["brushes"]
        } == {"#D14C2F"}
        assert "#d14c2f" in trend._legend_labels["gpt-5.6-terra"].styleSheet().lower()
    finally:
        controller.set_appearance("dark", DARK_THEME.accent, 100)
        trend.close()


def test_custom_accent_updates_trend_and_minute_bar_and_line_series():
    controller = configure_theme(APP, "dark")
    controller.set_appearance("dark", "#D14C2F", 82)
    trend = TrendCard()
    minute = MinuteUsageChart()
    rows = [
        {
            "minute": 600,
            "token_type": "PROMPT_CACHE_MISS_TOKEN",
            "token_amount": 10,
        }
    ]
    try:
        trend.set_rows(sample_data().daily_usage, date.today())
        assert trend._series.opts["brush"].color().name().upper() == "#D14C2F"

        minute.set_rows(rows, "recorded", chart_type="bar")
        bar = minute._bars["PROMPT_CACHE_MISS_TOKEN"]
        assert bar.opts["brush"].color().name().upper() == "#D14C2F"

        minute.set_rows(rows, "recorded", chart_type="line")
        line = minute._lines["PROMPT_CACHE_MISS_TOKEN"]
        assert line.opts["pen"].color().name().upper() == "#D14C2F"
    finally:
        controller.set_appearance("dark", DARK_THEME.accent, 100)
        minute.close()
        trend.close()


def test_synced_accent_keeps_chart_and_heatmap_colors_when_switching_modes():
    accent = "#E88298"
    controller = configure_theme(
        APP, "light", light_accent=accent, dark_accent=accent, sync_accent=True,
    )
    panel = MainPanel()
    panel.update_data(sample_data())
    panel.show()
    try:
        for mode in ("light", "dark", "light"):
            controller.set_mode(mode)
            APP.processEvents()
            assert panel.trend._series.opts["brush"].color() == QColor(accent)
            rendered = panel.activity.grab().toImage()
            rect, _day = max(panel.activity._hits, key=lambda hit: hit[1].token_count)
            assert rendered.pixelColor(rect.center().toPoint()) == QColor(accent)
    finally:
        panel.close()
        panel.deleteLater()
        configure_theme(APP, "dark")


def test_chart_canvases_inherit_translucent_panel_background():
    controller = configure_theme(APP, "light")
    controller.set_appearance("light", "#E986A1", 70)
    trend = TrendCard()
    minute = MinuteUsageChart()
    try:
        trend.refresh_theme()
        minute.refresh_theme()

        for plot in (trend.plot, minute.plot, minute.navigator):
            assert plot.backgroundBrush().style() == Qt.BrushStyle.NoBrush
            assert plot.palette().base().color().alpha() == 0
            assert plot.viewport().palette().base().color().alpha() == 0
    finally:
        controller.set_appearance("light", LIGHT_THEME.accent, 100)
        controller.set_mode("dark")
        minute.close()
        trend.close()


def test_money_axis_and_zero_cost_range_remain_readable():
    assert format_money_axis(0) == "¥0.00"
    assert format_money_axis(0.006) == "¥0.0060"
    trend = TrendCard()
    trend.set_rows([], date.today())

    assert trend._values == [0.0] * 7
    assert trend.plot.getViewBox().viewRange()[1][1] >= 0.01
    trend.close()


def test_money_format_uses_provider_native_currency():
    assert format_money(1.25, "USD") == "$1.25"
    assert format_money_axis(0.006, "USD") == "$0.0060"


def test_panel_quick_switches_provider_and_renders_subscription_quota():
    panel = MainPanel()
    data = sample_data()
    reset = datetime(2026, 8, 20, 3, 58, tzinfo=timezone.utc)
    data.quota_windows = [
        QuotaWindow("codex-weekly", "每周额度", 25, resets_at=reset),
    ]
    data.quota_metrics = [QuotaMetric("可用 Credits", "12.5")]
    data.quota_statistics = [
        QuotaMetric("累计 Token 数", "21.7亿", "来自 Codex 账号统计"),
        QuotaMetric("峰值 Token 数", "1.1亿"),
        QuotaMetric("最长任务时长", "52分 35秒"),
        QuotaMetric("当前连续天数", "0 天"),
        QuotaMetric("最长连续天数", "27 天"),
    ]
    data.account_plan = "pro"
    data.account_label = "a@example.com"
    data.weekly_usage = [dict(row) for row in data.daily_usage]
    data.weekly_usage[0]["tokens"] = 99_000_000
    data.quota_source = "interface"
    data.weekly_activity_source = "mixed"
    data.activity_source = "interface"
    data.statistics_source = "interface"
    data.per_provider = [
        PerProviderData(
            "codex",
            "Codex",
            quota_windows=list(data.quota_windows),
            quota_metrics=list(data.quota_metrics),
            quota_statistics=list(data.quota_statistics),
            account_plan="pro",
            account_label="a@example.com",
        )
    ]
    selected_providers: list[str] = []
    panel.provider_selected.connect(selected_providers.append)

    panel.update_data(data)

    assert panel.provider_quick_combo.currentData() == "codex"
    assert panel.provider_quick_combo.size() == QSize(150, 28)
    assert panel.provider_quick_combo.grid.objectName() == "providerPickerGrid"
    panel.show()
    combo_animation_enabled = APP.isEffectEnabled(Qt.UIEffect.UI_AnimateCombo)
    panel.provider_quick_combo.showPopup()
    APP.processEvents()
    popup = panel.provider_quick_combo.popup
    assert popup.width() == 560
    assert popup.height() == 458
    assert popup.minimumSize() == popup.size()
    assert popup.maximumSize() == popup.size()
    assert popup.windowFlags() & Qt.WindowType.FramelessWindowHint
    assert popup.frameShape() == QFrame.Shape.NoFrame
    assert panel.provider_quick_combo.search.isVisible()
    assert panel.provider_quick_combo.filter_buttons["configured"].isVisible()
    assert APP.isEffectEnabled(Qt.UIEffect.UI_AnimateCombo) == combo_animation_enabled
    panel.provider_quick_combo.hidePopup()
    assert panel.today_card.title_label.text() == "每周额度"
    assert panel.today_card.value.text() == "75%"
    assert panel.quota_used_label.text() == "已用 25%"
    # 阶段二：已用比例留在悬停提示，重置时间移到标题行右侧，主卡显示剩余进度条。
    assert panel.today_card.detail.isHidden()
    assert "已用 25%" in panel.today_card.detail.text()
    assert "8月20日 11:58重置" in panel.today_card.detail.text()
    assert panel.quota_reset_label.text() == "8月20日 11:58重置"
    assert panel.quota_bar.value() == 75
    assert panel.balance_card.title_label.text() == "订阅套餐"
    assert panel.balance_card.value.text() == "pro"
    assert panel.month_card.title_label.text() == "可用 Credits"
    assert panel.month_card.value.text() == "12.5"
    assert panel.month_card.detail.isHidden()
    assert not panel.trend.isHidden()
    assert panel.trend.title.text() == "近 7 天 Token 使用量"
    assert panel.trend._values[-1] == 99_000_000
    today_activity = next(day for day in panel.activity.days if day.date == date.today())
    assert today_activity.token_count == 10_000_000
    assert "Token：" in panel.trend.tooltip_text(0)
    assert "金额" not in panel.trend.tooltip_text(0)
    assert not panel.activity_card.isHidden()
    assert panel.activity_mode_segment.isHidden()
    assert panel.trend.title.toolTip().endswith("当天 Token 为本机会话日志估算")
    assert panel.trend.plot.toolTip() == ""
    assert panel.activity_summary.toolTip() == "来自 Codex 账号统计，不含本机估算"
    assert panel.status_text.text() == "接口 + 今日本机估算"
    assert panel.status_text.toolTip() == (
        "额度/热力图/底部统计：接口数据 · 近 7 天：接口 + 今日本机估算"
    )
    assert [label.text() for label in panel.statistics._values] == [
        "21.7亿",
        "1.1亿",
        "52分 35秒",
        "0 天",
        "27 天",
    ]

    mimo_index = panel.provider_quick_combo.findData("mimo")
    panel.provider_quick_combo.setCurrentIndex(mimo_index)
    panel.provider_quick_combo.activated.emit(mimo_index)

    assert selected_providers == ["mimo"]
    panel.close()


@pytest.mark.parametrize(
    "provider_id, provider_name", [("codex", "Codex"), ("claude", "Claude")]
)
def test_short_subscription_window_is_the_primary_summary(
    provider_id, provider_name
):
    panel = MainPanel()
    windows = [
        QuotaWindow("weekly", "每周额度", 20, window_minutes=10_080),
        QuotaWindow("five-hour", "5 小时额度", 35, window_minutes=300),
    ]
    data = sample_data()
    data.quota_windows = windows
    data.account_plan = "pro"
    data.per_provider = [
        PerProviderData(
            provider_id,
            provider_name,
            quota_windows=list(windows),
            account_plan="pro",
        )
    ]

    panel.update_data(data)

    assert panel.today_card.title_label.text() == "5 小时额度"
    assert panel.today_card.value.text() == "65%"
    assert "已用 35%" in panel.today_card.detail.text()
    # 阶段二：其余额度窗口显示在主卡的细进度行，账户卡改放套餐。
    assert panel.quota_rows[0].title_label.text() == "每周额度"
    assert panel.quota_rows[0].value.text() == "80%"
    assert panel.quota_rows[1].isHidden()
    assert panel.balance_card.title_label.text() == "订阅套餐"
    panel.close()


def test_cursor_uses_existing_quota_panel_positions_and_empty_activity_states():
    reset = datetime.now(timezone.utc) + timedelta(days=12)
    window = QuotaWindow("cursor-monthly", "每月额度", 42, resets_at=reset)
    metrics = [
        QuotaMetric("套餐用量", "$8.40 / $20.00"),
        QuotaMetric("额外消费", "$2.10 / $50.00"),
    ]
    statistics = [
        QuotaMetric("套餐", "Pro"),
        QuotaMetric("Bonus", "$0.00"),
        QuotaMetric("Auto", "$6.20"),
        QuotaMetric("指定模型", "$2.20"),
        QuotaMetric("账期", "08-01 — 09-01"),
    ]
    data = TokenData(
        currency="USD",
        status="ok",
        last_success_at=datetime.now(),
        quota_windows=[window],
        quota_metrics=metrics,
        quota_statistics=statistics,
        quota_source="interface",
        statistics_source="interface",
        per_provider=[
            PerProviderData(
                "cursor",
                "Cursor",
                currency="USD",
                quota_windows=[window],
                quota_metrics=metrics,
                quota_statistics=statistics,
                status="ok",
            )
        ],
    )
    panel = MainPanel()
    panel.update_data(data)

    assert panel.provider_quick_combo.count() == len(PROVIDER_IDS)
    assert panel.provider_quick_combo.currentData() == "cursor"
    assert panel.provider_quick_combo.size() == QSize(150, 28)
    assert panel.today_card.title_label.text() == "每月额度"
    assert panel.today_card.value.text() == "58%"
    assert "已用 42%" in panel.today_card.detail.text()
    assert panel.balance_card.title_label.text() == "套餐用量"
    assert panel.balance_card.value.text() == "$8.40 / $20.00"
    assert panel.month_card.title_label.text() == "额外消费"
    assert panel.month_card.value.text() == "$2.10 / $50.00"
    assert panel.statistics.title.text() == "Cursor 使用统计"
    assert [label.text() for label in panel.statistics._names] == [
        "套餐",
        "Bonus",
        "Auto",
        "指定模型",
        "账期",
    ]
    assert panel.statistics._values[0].toolTip() == "来自 Cursor 账号统计"
    assert panel.trend._values == [0.0] * 7
    assert panel.activity_summary.text() == "暂无 Token 活动"
    assert all(day.token_count == 0 for day in panel.activity.days)
    assert not panel.trend.isHidden()
    assert not panel.activity_card.isHidden()
    assert panel.activity_mode_segment.isHidden()
    panel.close()


def test_cursor_real_daily_tokens_fill_existing_trend_and_activity_regions():
    today = date.today()
    yesterday = today - timedelta(days=1)
    window = QuotaWindow("cursor-monthly", "每月额度", 33)
    rows = [
        {"date": yesterday.isoformat(), "tokens": 12_000, "cost_cny": 0},
        {"date": today.isoformat(), "tokens": 34_000, "cost_cny": 0},
    ]
    data = TokenData(
        status="ok",
        quota_windows=[window],
        daily_usage=rows,
        weekly_usage=list(rows),
        quota_source="interface",
        activity_source="interface",
        weekly_activity_source="interface",
        statistics_source="interface",
        per_provider=[
            PerProviderData(
                "cursor",
                "Cursor",
                quota_windows=[window],
                status="ok",
            )
        ],
    )
    panel = MainPanel()
    panel.update_data(data)

    assert panel.trend._values[-2:] == [12_000, 34_000]
    today_activity = next(day for day in panel.activity.days if day.date == today)
    assert today_activity.token_count == 34_000
    assert panel.activity_summary.text().endswith("4.6万")
    assert panel.trend.title.toolTip() == "来自 Cursor 账号统计"
    assert panel.activity_summary.toolTip() == "来自 Cursor 账号统计，不含本机估算"
    assert not panel.trend.isHidden()
    assert not panel.activity_card.isHidden()
    assert panel.activity_mode_segment.isHidden()
    panel.close()


def test_codex_cached_panel_does_not_claim_background_refresh_is_data_update():
    panel = MainPanel()
    data = sample_data()
    data.per_provider = [PerProviderData("codex", "Codex")]
    data.quota_windows = [QuotaWindow("codex-weekly", "每周额度", 25)]
    data.quota_source = "cache"
    data.weekly_activity_source = "cache"
    data.activity_source = "cache"
    data.statistics_source = "cache"

    panel.update_data(data, refreshing=True)

    assert "正在更新" not in panel.status_text.text()
    assert panel.status_text.text() == "缓存数据"
    assert "底部统计" in panel.status_text.toolTip()
    assert panel.updated_text.text().startswith("缓存保存于")
    panel.close()


def test_codex_source_summary_marks_cached_data():
    data = TokenData(
        quota_source="interface",
        weekly_activity_source="cache",
        activity_source="cache",
        statistics_source="cache",
    )

    assert MainPanel.codex_source_summary(data) == (
        "额度：接口数据 · 近 7 天/热力图/底部统计：缓存数据"
    )
    assert MainPanel.codex_source_summary(data, loading=True).startswith(
        "正在更新 · 当前显示"
    )

    unavailable = TokenData(
        status="ok",
        quota_source="interface",
        weekly_activity_source="local",
    )
    assert MainPanel.codex_source_summary(unavailable) == (
        "额度：接口数据 · 近 7 天：今日本机估算 · 热力图/底部统计：暂无数据"
    )
    unavailable.weekly_activity_source = "cache_mixed"
    assert "近 7 天：缓存 + 今日本机估算" in MainPanel.codex_source_summary(
        unavailable
    )


def test_subscription_expiry_replaces_codex_placeholder_without_email():
    panel = MainPanel()
    data = sample_data()
    active_until = datetime(2026, 8, 11, 6, 17, tzinfo=timezone.utc)
    data.quota_windows = [QuotaWindow("codex-weekly", "每周额度", 25)]
    data.account_plan = "plus"
    data.account_label = "a@example.com"
    data.account_plan_active_until = active_until
    data.per_provider = [
        PerProviderData(
            "codex",
            "Codex",
            quota_windows=list(data.quota_windows),
            account_plan="plus",
            account_label="a@example.com",
            account_plan_active_until=active_until,
        )
    ]

    panel.update_data(data)

    local_until = active_until.astimezone()
    assert panel.balance_card.title_label.text() == "订阅套餐"
    assert panel.balance_card.value.text() == "plus"
    assert panel.balance_card.detail.text() == "Codex 订阅"
    assert panel.month_card.title_label.text() == "套餐到期"
    assert panel.month_card.value.text() == local_until.strftime("%m-%d")
    assert panel.month_card.detail.isHidden()
    assert "a@example.com" not in panel.balance_card.value.toolTip()
    assert "a@example.com" not in panel.month_card.value.toolTip()
    panel.close()


@pytest.mark.parametrize("target", ["manager", "platform"])
def test_header_does_not_start_drag_from_provider_buttons(target):
    panel = MainPanel()
    panel.show()
    APP.processEvents()
    pressed: list[QPoint] = []
    dragged: list[QPoint] = []
    released: list[QPoint] = []
    panel.header.pressed.connect(pressed.append)
    panel.header.dragged.connect(dragged.append)
    panel.header.released.connect(released.append)

    button = panel.provider_manage_button if target == "manager" else next(iter(panel.provider_shortcuts.buttons.values()))
    combo_point = button.mapTo(
        panel.header, button.rect().center()
    )

    def mouse_event(event_point: QPoint, *, pressed_button: bool) -> Mock:
        event = Mock()
        event.button.return_value = (
            Qt.MouseButton.LeftButton if pressed_button else Qt.MouseButton.NoButton
        )
        event.buttons.return_value = (
            Qt.MouseButton.LeftButton if pressed_button else Qt.MouseButton.NoButton
        )
        event.position.return_value = QPointF(event_point)
        event.globalPosition.return_value = QPointF(panel.header.mapToGlobal(event_point))
        return event

    panel.header.mousePressEvent(mouse_event(combo_point, pressed_button=True))
    panel.header.mouseMoveEvent(
        mouse_event(combo_point + QPoint(12, 0), pressed_button=True)
    )
    panel.header.mouseReleaseEvent(mouse_event(combo_point, pressed_button=True))

    assert pressed == []
    assert dragged == []
    assert released == []

    # 胶囊和图标同排，按钮之间的间隙仍可拖动窗口。
    free_point = panel.pin_button.mapTo(panel.header, QPoint(-3, panel.pin_button.height() // 2))
    panel.header.mousePressEvent(mouse_event(free_point, pressed_button=True))
    panel.header.mouseMoveEvent(
        mouse_event(free_point + QPoint(12, 0), pressed_button=True)
    )
    panel.header.mouseReleaseEvent(mouse_event(free_point, pressed_button=True))

    assert len(pressed) == 1
    assert len(dragged) == 1
    assert len(released) == 1
    panel.close()


@pytest.mark.parametrize("surface", ["chip", "rebuilt_chip", "pin", "top_margin", "strip"])
def test_expanded_window_moves_from_actual_header_surfaces(surface, tmp_path):
    from PySide6.QtTest import QSignalSpy

    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.provider_picker.pinned_provider_ids", return_value=["deepseek"]),
        patch.object(config_manager, "WIDGET_STATE_PATH", tmp_path / "widget-state.json"),
        patch.object(FloatingWidget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)),
    ):
        window = FloatingWidget()
        try:
            window.expand_panel()
            window.move(140, 130)
            APP.processEvents()
            panel = window.panel
            if surface == "rebuilt_chip":
                with patch("ui.provider_picker.pinned_provider_ids", return_value=["claude", "cursor"]):
                    panel.provider_shortcuts.refresh()
                APP.processEvents()
            chip = next(iter(panel.provider_shortcuts.buttons.values()))
            target = {"chip": chip, "rebuilt_chip": chip, "pin": panel.pin_button,
                      "top_margin": panel, "strip": panel.provider_scroll.viewport()}[surface]
            start = QPoint(80, 4) if surface == "top_margin" else target.rect().center()
            assert (panel.childAt(target.mapTo(panel, start)) or panel) is target
            origin, delta = window.pos(), QPoint(24, 18)
            button = panel.pin_button if surface == "pin" else chip
            clicks = QSignalSpy(button.clicked)
            QTest.mousePress(target, Qt.MouseButton.LeftButton, pos=start)
            QTest.mouseMove(target, start + delta)
            QTest.mouseRelease(target, Qt.MouseButton.LeftButton, pos=start)
            assert window.pos() == origin + delta
            assert clicks.count() == 0
            if surface in {"chip", "rebuilt_chip", "pin"}:
                QTest.mouseClick(button, Qt.MouseButton.LeftButton)
                assert clicks.count() == 1
                assert window.pos() == origin + delta
        finally:
            window._closed = True
            window.hide()


def test_codex_spark_quota_is_hidden_without_hiding_other_subscription_details():
    panel = MainPanel()
    data = sample_data()
    active_until = datetime(2026, 8, 11, 6, 17, tzinfo=timezone.utc)
    data.quota_windows = [
        QuotaWindow("codex-primary", "每周额度", 7),
        QuotaWindow("codex-extra-0-primary", "GPT-5.3-Codex-Spark", 0),
    ]
    data.account_plan = "prolite"
    data.account_plan_active_until = active_until
    data.per_provider = [
        PerProviderData(
            "codex",
            "Codex",
            quota_windows=list(data.quota_windows),
            account_plan="prolite",
            account_plan_active_until=active_until,
        )
    ]

    panel.update_data(data)

    assert panel.today_card.title_label.text() == "每周额度"
    assert panel.balance_card.title_label.text() == "订阅套餐"
    assert panel.balance_card.value.text() == "prolite"
    assert panel.month_card.title_label.text() == "套餐到期"
    assert panel.month_card.value.text() == active_until.astimezone().strftime("%m-%d")
    assert all(
        "Spark" not in card.title_label.text()
        for card in (panel.today_card, panel.balance_card, panel.month_card)
    )
    panel.close()


def test_reset_countdown_is_timezone_safe_and_readable():
    now = datetime(2026, 8, 9, 8, 0, tzinfo=timezone.utc)
    assert format_reset_countdown(now + timedelta(days=1, hours=2), now) == "1 天 2 小时后重置"
    assert format_reset_countdown(now + timedelta(minutes=45), now) == "45 分钟后重置"


def test_codex_reset_time_uses_shanghai_month_day_hour_and_minute():
    reset = datetime(2026, 8, 20, 3, 58, tzinfo=timezone.utc)

    assert format_codex_reset_time(reset) == "8月20日 11:58重置"
    assert format_codex_reset_time(reset, compact=True) == "8月20日11:58"
    assert format_codex_reset_time(None) == "重置时间未知"


def test_codex_ball_never_falls_back_to_currency_when_quota_is_unavailable():
    data = TokenData(
        status="partial",
        per_provider=[PerProviderData("codex", "Codex", status="partial")],
    )
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_mode
    assert widget.ball._quota_remaining is None
    assert widget.ball._quota_title == "周额度"
    assert widget.ball._quota_reset_text == "额度暂不可用"
    assert "¥" not in widget.ball.toolTip()
    widget._closed = True
    widget.hide()


def test_codex_ball_uses_remaining_quota_and_compact_reset_time():
    reset = datetime(2026, 8, 20, 3, 58, tzinfo=timezone.utc)
    expected_clock = reset.astimezone().strftime("%H:%M")
    expected_weekly_reset = (reset + timedelta(days=2)).astimezone().strftime(
        "%m-%d %H:%M"
    )
    windows = [
        QuotaWindow(
            "codex-weekly", "每周额度", 10,
            resets_at=reset + timedelta(days=2), window_minutes=10_080,
        ),
        QuotaWindow(
            "codex-five-hour", "5 小时额度", 25,
            resets_at=reset, window_minutes=300,
        ),
    ]
    data = TokenData(
        status="ok",
        quota_windows=windows,
        per_provider=[
            PerProviderData("codex", "Codex", quota_windows=windows, status="ok")
        ],
    )
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_mode
    assert widget.ball._quota_remaining == 75
    assert widget.ball._quota_title == "5 小时额度"
    assert widget.ball._quota_reset_text == expected_clock
    assert widget.ball._quota_reset_clock == expected_clock
    assert widget.ball._quota_secondary_remaining == 90
    assert widget.ball._quota_secondary_title == "周额度"
    assert widget.ball.accessibleDescription() == "75% · 周额度 90%"
    assert widget.ball.toolTip() == (
        f"5 小时额度 · 剩余 75% · {expected_clock}\n"
        f"周额度 · 剩余 90% · {expected_weekly_reset}"
    )

    widget._data = sample_data()
    widget._apply_update()
    assert not widget.ball._quota_mode
    assert widget.ball.toolTip() == ""
    widget._closed = True
    widget.hide()


def test_codex_ball_hides_clock_without_five_hour_quota():
    reset = datetime(2026, 8, 22, 3, 58, tzinfo=timezone.utc)
    expected_reset = reset.astimezone().strftime("%m-%d %H:%M")
    window = QuotaWindow(
        "codex-weekly", "每周额度", 9,
        resets_at=reset, window_minutes=10_080,
    )
    data = TokenData(
        status="ok",
        quota_windows=[window],
        per_provider=[
            PerProviderData("codex", "Codex", quota_windows=[window], status="ok")
        ],
    )
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_remaining == 91
    assert widget.ball._quota_title == "周额度"
    assert widget.ball._quota_reset_clock == ""
    assert widget.ball.toolTip() == f"周额度 · 剩余 91% · {expected_reset}"
    widget._closed = True
    widget.hide()


def test_cursor_ball_reuses_quota_mode_for_success_and_unavailable_states():
    reset = datetime.now(timezone.utc) + timedelta(days=12)
    window = QuotaWindow("cursor-monthly", "每月额度", 42, resets_at=reset)
    data = TokenData(
        status="ok",
        quota_windows=[window],
        per_provider=[
            PerProviderData("cursor", "Cursor", quota_windows=[window], status="ok")
        ],
    )
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_mode
    assert widget.ball._quota_remaining == 58
    assert widget.ball._quota_title == "每月额度"

    widget._data = TokenData(
        status="partial",
        per_provider=[PerProviderData("cursor", "Cursor", status="partial")],
    )
    widget._apply_update()
    assert widget.ball._quota_mode
    assert widget.ball._quota_remaining is None
    assert widget.ball._quota_title == "每月额度"
    assert widget.ball._quota_reset_text == "额度暂不可用"
    assert "$" not in widget.ball.toolTip()
    widget._closed = True
    widget.hide()


def test_minute_chart_tooltip_legend_and_navigator_preserve_raw_series():
    chart = MinuteUsageChart()
    rows = [
        {"minute": 600, "token_type": "PROMPT_CACHE_HIT_TOKEN", "token_amount": 80},
        {"minute": 600, "token_type": "PROMPT_CACHE_MISS_TOKEN", "token_amount": 20},
        {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 10},
    ]
    rows.extend(
        {"minute": minute, "token_type": "RESPONSE_TOKEN", "token_amount": 1}
        for minute in range(601, 625)
    )
    chart.set_rows(rows, "recorded", cost_rows=[{"minute": 600, "cost_cny": Decimal(".24")}])
    chart.show()
    APP.processEvents()

    initial_left, initial_right = chart.plot.getViewBox().viewRange()[0]
    assert initial_right - initial_left == pytest.approx(24)
    assert chart._minute_at_x(initial_right - 0.01) == 624
    assert chart._nav_bars.zValue() > chart.region.zValue()
    assert chart._nav_handles.zValue() > chart._nav_bars.zValue()
    nav_left, nav_right = chart.navigator.getViewBox().viewRange()[0]
    assert nav_left == pytest.approx(-0.5)
    assert nav_right == pytest.approx(24.5)

    tooltip = chart.tooltip_text(600)
    assert "10:00" in tooltip
    assert "输入（命中缓存）　80" in tooltip
    assert "输入（未命中缓存）　20" in tooltip
    assert "输出　10" in tooltip
    assert "总计 110" in tooltip
    assert "缓存命中率　80.0%" in tooltip
    assert "本分钟消耗金额　¥0.24" in tooltip
    assert chart._display_bucket_indexes[0] == 600
    assert chart._bars["RESPONSE_TOKEN"].opts["height"][0] == 10
    assert chart._bars["PROMPT_CACHE_MISS_TOKEN"].opts["y0"][0] == 10
    assert chart._bars["PROMPT_CACHE_HIT_TOKEN"].opts["y0"][0] == 30
    chart._show_hover(600, QPoint(120, 50))
    assert chart.hover_tooltip.isVisible()
    assert chart.hover_tooltip.time_label.text() == "10:00"
    assert chart.hover_tooltip.cost_label.text() == "¥0.24"
    assert chart._hover_line.isVisible()
    assert chart._hover_bar.isVisible()
    chart.set_series_visible("RESPONSE_TOKEN", False)
    assert not chart._bars["RESPONSE_TOKEN"].isVisible()
    assert chart._bars["PROMPT_CACHE_MISS_TOKEN"].opts["y0"][0] == 0
    assert chart._bars["PROMPT_CACHE_HIT_TOKEN"].opts["y0"][0] == 20
    assert chart.tooltip_text(600) == tooltip
    chart.region.setRegion((0.5, 12.5))
    APP.processEvents()
    left, right = chart.plot.getViewBox().viewRange()[0]
    assert left == pytest.approx(0.5)
    assert right == pytest.approx(12.5)
    chart.close()


def test_minute_chart_aggregates_configured_time_buckets_and_costs():
    chart = MinuteUsageChart()
    rows = [
        {
            "minute": 600,
            "token_type": "PROMPT_CACHE_HIT_TOKEN",
            "token_amount": 80,
        },
        {
            "minute": 604,
            "token_type": "PROMPT_CACHE_MISS_TOKEN",
            "token_amount": 20,
        },
        {"minute": 604, "token_type": "RESPONSE_TOKEN", "token_amount": 10},
        {"minute": 605, "token_type": "RESPONSE_TOKEN", "token_amount": 7},
        {"minute": 1439, "token_type": "RESPONSE_TOKEN", "token_amount": 3},
    ]
    chart.set_rows(
        rows,
        "recorded",
        cost_rows=[
            {"minute": 600, "cost_cny": Decimal(".10")},
            {"minute": 604, "cost_cny": Decimal(".14")},
            {"minute": 605, "cost_cny": Decimal(".02")},
            {"minute": 1439, "cost_cny": Decimal("0")},
        ],
        interval_minutes=5,
    )

    first_bucket = chart._bucket_index_for_minute(600)
    next_bucket = chart._bucket_index_for_minute(605)
    assert len(chart._bucket_starts) == 288
    assert chart._bucket_centers[first_bucket] == 602
    assert chart._values["PROMPT_CACHE_HIT_TOKEN"][first_bucket] == 80
    assert chart._values["PROMPT_CACHE_MISS_TOKEN"][first_bucket] == 20
    assert chart._values["RESPONSE_TOKEN"][first_bucket] == 10
    assert chart._values["RESPONSE_TOKEN"][next_bucket] == 7
    assert sum(sum(series) for series in chart._values.values()) == 120
    assert "10:00–10:04　总计 110" in chart.tooltip_text(604)
    assert "本时段消耗金额　¥0.24" in chart.tooltip_text(600)
    assert "10:05–10:09　总计 7" in chart.tooltip_text(605)
    assert "23:55–23:59" in chart.tooltip_text(1439)
    assert "本时段消耗金额　¥0.00" in chart.tooltip_text(1439)
    assert chart.summary_text().endswith("峰值 10:00–10:04")
    first_display = chart._bucket_display_positions[first_bucket]
    assert chart._bars["RESPONSE_TOKEN"].opts["height"][first_display] == 10

    chart._show_hover(604, QPoint(120, 50))
    assert chart.hover_tooltip.time_label.text() == "10:00–10:04"
    assert chart.hover_tooltip.cost_name.text() == "本时段消耗金额"
    assert chart.hover_tooltip.cost_label.text() == "¥0.24"
    chart.close()


def test_minute_chart_aggregates_all_models_in_one_and_multi_minute_buckets():
    chart = MinuteUsageChart()
    rows = [
        {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 10},
        {"minute": 604, "token_type": "RESPONSE_TOKEN", "token_amount": 8},
        {"minute": 605, "token_type": "RESPONSE_TOKEN", "token_amount": 4},
    ]
    model_rows = [
        {
            "minute": 600,
            "model": "model-b",
            "cache_hit_tokens": 0,
            "cache_miss_tokens": 0,
            "output_tokens": 5,
            "cost_cny": Decimal("0.01"),
        },
        {
            "minute": 600,
            "model": "model-a",
            "cache_hit_tokens": 0,
            "cache_miss_tokens": 0,
            "output_tokens": 5,
            "cost_cny": Decimal("0.01"),
        },
        {
            "minute": 604,
            "model": "model-a",
            "cache_hit_tokens": 0,
            "cache_miss_tokens": 0,
            "output_tokens": 8,
            "cost_cny": Decimal("0.02"),
        },
        {
            "minute": 605,
            "model": "model-c",
            "cache_hit_tokens": 0,
            "cache_miss_tokens": 0,
            "output_tokens": 4,
            "cost_cny": Decimal("0.03"),
        },
    ]
    chart.set_rows(rows, "recorded", interval_minutes=5, model_rows=model_rows)

    assert chart._model_names[chart._bucket_index_for_minute(600)] == [
        "model-a",
        "model-b",
    ]
    assert "模型　model-a、model-b" in chart.tooltip_text(604)
    assert "模型　model-c" in chart.tooltip_text(605)
    chart._show_hover(600, QPoint(120, 50))
    assert chart.hover_tooltip.model_label.text() == "model-a、model-b"
    assert not chart.hover_tooltip.model_row.isHidden()

    chart.set_rows(rows, "recorded", interval_minutes=1)
    assert "模型　" not in chart.tooltip_text(600)
    chart._show_hover(600, QPoint(120, 50))
    assert chart.hover_tooltip.model_row.isHidden()
    chart.close()


def test_minute_chart_arbitrary_interval_aligns_to_midnight_and_clips_last_bucket():
    chart = MinuteUsageChart()
    chart.set_rows(
        [
            {"minute": 59, "token_type": "RESPONSE_TOKEN", "token_amount": 2},
            {"minute": 60, "token_type": "RESPONSE_TOKEN", "token_amount": 3},
            {"minute": 1439, "token_type": "RESPONSE_TOKEN", "token_amount": 4},
        ],
        "recorded",
        interval_minutes=7,
    )

    assert len(chart._bucket_starts) == 206
    assert "00:56–01:02　总计 5" in chart.tooltip_text(59)
    assert "00:56–01:02　总计 5" in chart.tooltip_text(60)
    assert "23:55–23:59　总计 4" in chart.tooltip_text(1439)
    with pytest.raises(ValueError, match="1 到 60"):
        chart.set_rows([], "empty", interval_minutes=61)
    chart.close()


def test_every_minute_belongs_to_one_bucket_and_preserves_totals():
    chart = MinuteUsageChart()
    rows = [{"minute": minute, "token_type": "RESPONSE_TOKEN", "token_amount": 1}
            for minute in range(1440)]
    # 7adff28 / 404c0d3：跨小时和末尾不足一个间隔时，分时合计必须与原始分钟一致。
    costs = [{"minute": minute, "cost_cny": "0.01"} for minute in range(1440)]
    for interval in range(1, 61):
        chart.set_rows(rows, "recorded", interval_minutes=interval, cost_rows=costs)
        covered = []
        for index, start in enumerate(chart._bucket_starts):
            minutes = range(start, chart._bucket_end(index) + 1)
            assert 1 <= len(minutes) <= interval
            assert chart._values["RESPONSE_TOKEN"][index] == len(minutes)
            assert chart._cost_values[index] == len(minutes) * Decimal("0.01")
            assert all(chart._bucket_index_for_minute(m) == index for m in minutes)
            covered.extend(minutes)
        assert covered == list(range(1440))
    chart.close()


def test_malformed_minute_samples_do_not_hide_valid_neighbors():
    chart = MinuteUsageChart()
    valid = dict(minute=42, token_type="RESPONSE_TOKEN", token_amount=2)
    for bad in (float("inf"), float("nan"), "broken", [], {}):
        rows = [valid, dict(valid, minute=bad), dict(valid, token_amount=bad), valid]
        chart.set_rows(rows, "recorded", cost_rows=rows, model_rows=rows)
        assert sum(chart._values["RESPONSE_TOKEN"]) == 4
    chart.close()


def test_minute_chart_switches_between_bar_and_line_rendering():
    chart = MinuteUsageChart()
    rows = [
        {
            "minute": 600,
            "token_type": "PROMPT_CACHE_HIT_TOKEN",
            "token_amount": 80,
        },
        {"minute": 604, "token_type": "RESPONSE_TOKEN", "token_amount": 10},
        {"minute": 605, "token_type": "RESPONSE_TOKEN", "token_amount": 7},
    ]
    chart.set_rows(rows, "recorded", interval_minutes=5, chart_type="line")

    assert not chart._bars
    assert set(chart._lines) == {key for key, _label in chart.SERIES}
    assert chart._nav_bars is None
    assert chart._nav_line is not None
    hit_line = chart._lines["PROMPT_CACHE_HIT_TOKEN"]
    assert chart._display_bucket_indexes == [120, 121]
    assert list(hit_line.xData) == pytest.approx(
        [index / 8 for index in range(9)]
    )
    assert list(hit_line.yData) == sorted(hit_line.yData, reverse=True)
    hit_point_x, hit_point_y = chart._line_points[
        "PROMPT_CACHE_HIT_TOKEN"
    ].getData()
    assert list(hit_point_x) == [0, 1]
    assert list(hit_point_y) == [80, 0]
    assert chart._line_points["PROMPT_CACHE_HIT_TOKEN"].opts["size"] == 4
    assert chart._line_points["PROMPT_CACHE_HIT_TOKEN"].opts["antialias"] is True
    assert hit_line.opts["antialias"] is True
    assert hit_line.opts["pen"].capStyle() == Qt.PenCapStyle.RoundCap
    assert hit_line.opts["pen"].joinStyle() == Qt.PenJoinStyle.RoundJoin
    assert (
        chart._line_points["PROMPT_CACHE_HIT_TOKEN"].opts["pen"].color()
        == hit_line.opts["pen"].color()
    )
    assert chart._nav_line.opts["antialias"] is True
    assert chart._nav_line.opts["pen"].capStyle() == Qt.PenCapStyle.RoundCap
    response_point_x, response_point_y = chart._line_points[
        "RESPONSE_TOKEN"
    ].getData()
    assert list(response_point_x) == [0, 1]
    assert list(response_point_y) == [10, 7]
    chart.set_series_visible("RESPONSE_TOKEN", False)
    assert not chart._lines["RESPONSE_TOKEN"].isVisible()
    assert not chart._line_points["RESPONSE_TOKEN"].isVisible()

    chart._show_hover(600, QPoint(120, 50))
    assert chart._hover_line.isVisible()
    assert chart._hover_line.value() == 0
    assert chart._hover_bar is None
    assert chart.hover_tooltip.time_label.text() == "10:00–10:04"

    chart.set_rows(rows, "recorded", interval_minutes=5, chart_type="bar")
    assert chart._bars
    assert not chart._lines
    assert not chart._line_points
    assert chart._nav_bars is not None
    assert chart._nav_line is None
    with pytest.raises(ValueError, match="bar 或 line"):
        chart.set_rows([], "empty", chart_type="area")
    chart.close()


def test_minute_line_chart_compacts_distant_active_buckets_and_preserves_labels():
    chart = MinuteUsageChart()
    chart.set_rows(
        [
            {"minute": 60, "token_type": "RESPONSE_TOKEN", "token_amount": 2},
            {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 3},
        ],
        "recorded",
        chart_type="line",
    )

    assert chart._display_bucket_indexes == [60, 600]
    assert list(chart._nav_line.xData) == pytest.approx(
        [index / 8 for index in range(9)]
    )
    assert chart.plot.getViewBox().viewRange()[0] == pytest.approx([-0.5, 1.5])
    assert chart.navigator.getViewBox().viewRange()[0] == pytest.approx([-0.5, 1.5])
    assert chart.plot.getAxis("bottom")._tickLevels == [
        [(0.0, "01:00"), (1.0, "10:00")]
    ]
    assert chart.navigator.getAxis("bottom")._tickLevels == [
        [(0.0, "01:00"), (1.0, "10:00")]
    ]
    assert chart._minute_at_x(0) == 60
    assert chart._minute_at_x(1) == 600

    chart.show()
    APP.processEvents()
    chart._on_mouse_moved(
        (chart.plot.getViewBox().mapViewToScene(QPointF(1, 2)),)
    )
    assert chart._hover_line.value() == 1
    assert chart.hover_tooltip.isVisible()
    assert chart.hover_tooltip.time_label.text() == "10:00"
    chart.close()


def test_minute_line_chart_shows_latest_24_active_buckets_and_navigates_all():
    chart = MinuteUsageChart()
    chart.set_rows(
        [
            {
                "minute": index * 10,
                "token_type": "RESPONSE_TOKEN",
                "token_amount": index + 1,
            }
            for index in range(30)
        ],
        "recorded",
        chart_type="line",
    )

    assert chart._display_bucket_indexes == [index * 10 for index in range(30)]
    assert chart.plot.getViewBox().viewRange()[0] == pytest.approx([5.5, 29.5])
    assert chart.navigator.getViewBox().viewRange()[0] == pytest.approx([-0.5, 29.5])
    chart.region.setRegion((0.5, 12.5))
    APP.processEvents()
    assert chart.plot.getViewBox().viewRange()[0] == pytest.approx([0.5, 12.5])
    assert chart._minute_at_x(1) == 10
    assert chart._minute_at_x(12) == 120
    chart.close()


def test_minute_line_chart_smoothing_is_bounded_and_preserves_original_nodes():
    x_values = [0.0, 1.0, 2.0, 3.0]
    y_values = [0, 10, 3, 20]
    smooth_x, smooth_y = MinuteUsageChart._smooth_curve_data(x_values, y_values)

    assert len(smooth_x) == len(smooth_y) == 25
    for index, expected in enumerate(y_values):
        sample_index = index * 8
        assert smooth_x[sample_index] == index
        assert smooth_y[sample_index] == expected
    for segment, (start, end) in enumerate(zip(y_values, y_values[1:])):
        segment_values = smooth_y[segment * 8 : (segment + 1) * 8 + 1]
        assert min(start, end) <= min(segment_values)
        assert max(segment_values) <= max(start, end)
        assert min(segment_values) >= 0

    assert MinuteUsageChart._smooth_curve_data([0.0], [7]) == ([0.0], [7.0])
    two_x, two_y = MinuteUsageChart._smooth_curve_data([0.0, 1.0], [2, 10])
    assert two_x == pytest.approx([index / 8 for index in range(9)])
    assert two_y == pytest.approx([2 + index for index in range(9)])


@pytest.mark.parametrize(
    ("interval_minutes", "minute", "expected_label"),
    [
        (1, 1439, "23:59"),
        (5, 1439, "23:55"),
        (7, 1439, "23:55"),
        (60, 1439, "23:00"),
    ],
)
@pytest.mark.parametrize("chart_type", ["bar", "line"])
def test_minute_chart_compact_axis_labels_use_real_bucket_times(
    interval_minutes, minute, expected_label, chart_type
):
    chart = MinuteUsageChart()
    chart.set_rows(
        [
            {"minute": 60, "token_type": "RESPONSE_TOKEN", "token_amount": 2},
            {"minute": minute, "token_type": "RESPONSE_TOKEN", "token_amount": 3},
        ],
        "recorded",
        interval_minutes=interval_minutes,
        chart_type=chart_type,
    )

    last_position = len(chart._display_bucket_indexes) - 1
    assert chart.plot.getAxis("bottom")._tickLevels[0][-1] == (
        float(last_position),
        expected_label,
    )
    assert expected_label in chart.tooltip_text(minute)
    chart.close()


def test_minute_chart_default_range_shows_about_24_configured_buckets():
    chart = MinuteUsageChart()
    chart.resize(900, 180)
    chart.set_rows(
        [
            {
                "minute": 600 + index * 5,
                "token_type": "RESPONSE_TOKEN",
                "token_amount": 1,
            }
            for index in range(25)
        ],
        "recorded",
        interval_minutes=5,
    )
    APP.processEvents()

    assert not chart._sparse_mode
    left, right = chart.plot.getViewBox().viewRange()[0]
    assert right - left == pytest.approx(24)
    assert chart._bar_width <= 0.84
    chart.close()


def test_minute_chart_uses_compact_range_for_up_to_24_nonzero_minutes():
    chart = MinuteUsageChart()
    chart.resize(900, 180)
    chart.show()

    for count in (1, 5, 12, 24):
        rows = [
            {
                "minute": 600 + index,
                "token_type": "PROMPT_CACHE_HIT_TOKEN",
                "token_amount": 100,
            }
            for index in range(count)
        ]
        chart.set_rows(rows, "recorded")
        APP.processEvents()
        left, right = chart.plot.getViewBox().viewRange()[0]
        assert chart._sparse_mode
        assert left == pytest.approx(-0.5)
        assert right == pytest.approx(max(0.5, count - 0.5))
        assert right - left == pytest.approx(max(1, count))
        nav_left, nav_right = chart.navigator.getViewBox().viewRange()[0]
        assert nav_left == pytest.approx(-0.5)
        assert nav_right == pytest.approx(max(0.5, count - 0.5))
        assert chart._minute_at_x(left + 0.01) == 600
        assert chart._minute_at_x(right - 0.01) == 600 + count - 1
        pixel_width = chart._bar_width * chart.plot.getViewBox().width() / (right - left)
        assert chart.BAR_MIN_WIDTH_PX <= pixel_width <= chart.BAR_MAX_WIDTH_PX + 0.5

    chart.close()


def test_minute_chart_hides_tooltip_when_pointer_leaves_bar():
    chart = MinuteUsageChart()
    chart.set_rows(
        [{"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 100}],
        "recorded",
    )
    chart.show()
    APP.processEvents()

    chart._on_mouse_moved(
        (chart.plot.getViewBox().mapViewToScene(QPointF(0, 50)),)
    )
    assert chart.hover_tooltip.isVisible()
    chart._on_mouse_moved(
        (chart.plot.getViewBox().mapViewToScene(QPointF(0, 101)),)
    )
    assert not chart.hover_tooltip.isVisible()
    chart.close()


def test_minute_chart_shows_latest_24_active_buckets_and_navigates_all():
    for count in (25, 100):
        chart = MinuteUsageChart()
        rows = [
            {
                "minute": 720 + index,
                "token_type": "PROMPT_CACHE_HIT_TOKEN",
                "token_amount": 100,
            }
            for index in range(count)
        ]
        chart.set_rows(rows, "recorded")
        APP.processEvents()

        assert not chart._sparse_mode
        left, right = chart.plot.getViewBox().viewRange()[0]
        assert right - left == pytest.approx(24)
        assert chart._minute_at_x(right - 0.01) == 720 + count - 1
        chart.region.setRegion((0.5, 12.5))
        APP.processEvents()
        left, right = chart.plot.getViewBox().viewRange()[0]
        assert left == pytest.approx(0.5)
        assert right == pytest.approx(12.5)
        chart.close()


def test_minute_chart_sparse_distant_points_use_compact_timeline():
    chart = MinuteUsageChart()
    rows = [
        {"minute": 60, "token_type": "RESPONSE_TOKEN", "token_amount": 10},
        {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 20},
    ]
    chart.set_rows(rows, "recorded")

    left, right = chart.plot.getViewBox().viewRange()[0]
    assert chart._sparse_mode
    assert (left, right) == pytest.approx((-0.5, 1.5))
    assert chart._display_bucket_indexes == [60, 600]
    assert chart._nav_bars.opts["x"] == [0, 1]
    assert chart._minute_at_x(0) == 60
    assert chart._minute_at_x(1) == 600
    assert chart.plot.getAxis("bottom")._tickLevels == [
        [(0.0, "01:00"), (1.0, "10:00")]
    ]
    chart.show()
    APP.processEvents()
    chart._on_mouse_moved(
        (chart.plot.getViewBox().mapViewToScene(QPointF(1, 10)),)
    )
    assert chart.hover_tooltip.isVisible()
    assert chart.hover_tooltip.time_label.text() == "10:00"
    chart.close()


def test_minute_chart_zero_rows_keeps_empty_state_instead_of_compact_range():
    chart = MinuteUsageChart()
    chart.set_rows([], "empty")

    assert not chart.chart_container.isVisible()
    assert chart.state_label.text() == "今日暂无 Token 消耗"
    assert chart.summary_text() == "今日 0 · 缓存命中 -- · 峰值 --"
    chart.close()


def test_minute_chart_handles_zero_cache_denominator_and_panel_defaults_to_annual():
    chart = MinuteUsageChart()
    chart.set_rows(
        [{"minute": 1, "token_type": "RESPONSE_TOKEN", "token_amount": 1}],
        "recorded",
    )
    assert "缓存命中率　--" in chart.tooltip_text(1)
    assert "总计 0" in chart.tooltip_text(2)
    assert chart._minute_at_x(2.0) == 1
    hit, miss, output = chart._colors()
    assert hit.name() == miss.name() == output.name()
    assert hit.alpha() < miss.alpha() < output.alpha()
    panel = MainPanel()
    panel.update_data(sample_data())
    assert panel.activity_stack.currentIndex() == 0
    assert panel.annual_activity_button.isChecked()
    assert panel._minute_chart is None
    panel.minute_activity_button.click()
    assert panel.activity_stack.currentIndex() == 1
    assert panel.minute_activity_button.isChecked()
    assert panel._minute_chart is not None
    assert not panel.minute_estimate_label.isHidden()
    assert panel.minute_estimate_label.text() == "估算"
    assert "按刷新间隔均摊" in panel.minute_estimate_label.toolTip()
    assert not panel.activity_summary.text().startswith("估算")
    panel.resize(820, panel.height())
    APP.processEvents()
    assert not panel.minute_estimate_label.isHidden()
    assert [
        panel.minute_legend_buttons[token_type].text()
        for token_type, _label in MinuteUsageChart.SERIES
    ] == ["命中缓存", "未命中", "输出"]
    assert "峰值" in panel.minute_chart.summary_text()
    assert not panel.minute_previous_button.isEnabled()
    assert not panel.minute_next_button.isEnabled()
    panel.close()
    chart.close()


def test_minute_chart_cost_tooltip_stays_opaque_and_fits_in_the_window():
    host = QWidget()
    host.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    host.resize(460, 360)
    chart = MinuteUsageChart(host)
    chart.setGeometry(20, 245, 420, 90)
    chart.set_rows(
        [{"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 1}],
        "recorded",
    )
    assert "本分钟消耗金额　--" in chart.tooltip_text(600)
    chart.set_rows(
        [{"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 1}],
        "recorded",
        cost_rows=[{"minute": 600, "cost_cny": Decimal("0")}],
    )
    assert "本分钟消耗金额　¥0.00" in chart.tooltip_text(600)
    host.show()
    APP.processEvents()

    chart._show_hover(600, QPoint(0, 0))
    tooltip = chart.hover_tooltip
    assert tooltip.parentWidget() is host
    assert tooltip.height() > chart.plot.height()
    assert host.rect().adjusted(6, 6, -6, -6).contains(tooltip.geometry())
    background = tooltip.grab().toImage().pixelColor(6, tooltip.height() // 2)
    assert background == QColor(current_theme().elevated)
    assert background.alpha() == 255

    chart._show_hover(600, QPoint(chart.plot.width() - 1, chart.plot.height() - 1))
    assert host.rect().adjusted(6, 6, -6, -6).contains(tooltip.geometry())
    chart.hide()
    APP.processEvents()
    assert not tooltip.isVisible()
    host.close()


def test_minute_chart_model_tooltip_stays_single_line_and_keeps_cost_visible():
    chart = MinuteUsageChart()
    chart.resize(900, 220)
    chart.set_rows(
        [{"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 1}],
        "recorded",
        cost_rows=[{"minute": 600, "cost_cny": Decimal("0.2833")}],
        currency="USD",
        model_rows=[
            {
                "minute": 600,
                "model": "gpt-5.6-terra",
                "cache_hit_tokens": 0,
                "cache_miss_tokens": 0,
                "output_tokens": 1,
            }
        ],
    )
    chart.show()
    APP.processEvents()

    chart._show_hover(600, QPoint(chart.plot.width() - 1, chart.plot.height() - 1))
    tooltip = chart.hover_tooltip
    APP.processEvents()

    assert tooltip.model_label.text() == "gpt-5.6-terra"
    assert not tooltip.model_label.wordWrap()
    assert tooltip.model_label.height() <= tooltip.model_label.fontMetrics().height() + 2
    cost_bottom = tooltip.cost_label.mapTo(
        tooltip, tooltip.cost_label.rect().bottomRight()
    ).y()
    assert cost_bottom < tooltip.contentsRect().bottom()
    assert tooltip.y() + tooltip.height() <= chart.height() - 6
    chart.close()


def test_nayuto_reuses_amount_ball_and_exact_minute_ui_with_usd_precision():
    data = TokenData(
        currency="USD",
        today_cost_cny=0.0861,
        balance_cny=9.0961378,
        today_tokens=10,
        status="ok",
        minute_usage=[
            {
                "minute": 600,
                "token_type": "PROMPT_CACHE_HIT_TOKEN",
                "token_amount": 3,
            },
            {
                "minute": 600,
                "token_type": "PROMPT_CACHE_MISS_TOKEN",
                "token_amount": 2,
            },
            {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 5},
        ],
        minute_cost_usage=[
            {"minute": 600, "cost_cny": Decimal("0.0861")}
        ],
        minute_model_usage=[
            {
                "minute": 600,
                "model": "model-a",
                "cache_hit_tokens": 3,
                "cache_miss_tokens": 2,
                "output_tokens": 5,
                "cost_cny": Decimal("0.0861"),
            }
        ],
        minute_usage_status="recorded",
        minute_usage_date="2026-08-15",
        minute_usage_days=["2026-08-15"],
        minute_usage_source="provider",
        per_provider=[
            PerProviderData(
                "nayuto",
                "NayutoAI",
                currency="USD",
                today_cost_cny=0.0861,
                balance_cny=9.0961378,
                status="ok",
            )
        ],
    )
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_mode is False
    assert widget.ball._primary_label == "今日使用"
    assert widget.ball._secondary_label == "余额"
    assert widget.ball._today == "$0.09"
    assert widget.ball._balance == "$9.10"

    panel = MainPanel()
    panel.update_data(data)
    assert panel.provider_quick_combo.findText("NayutoAI") >= 0
    assert panel.minute_estimate_label.text() == "平台明细"
    assert "服务商请求明细" in panel.minute_estimate_label.toolTip()
    with patch("ui.qt_panel.config_manager.get") as get_config:
        get_config.side_effect = lambda key, default=None: (
            1 if key == "MINUTE_USAGE_INTERVAL_MINUTES" else default
        )
        panel._set_activity_view("minute")
        assert "模型　model-a" in panel.minute_chart.tooltip_text(600)
        assert "本分钟消耗金额　$0.0861" in panel.minute_chart.tooltip_text(600)
        panel.minute_chart._show_hover(600, QPoint(120, 50))
        assert panel.minute_chart.hover_tooltip.model_label.text() == "model-a"
        assert panel.minute_chart.hover_tooltip.cost_label.text() == "$0.0861"
        assert panel.trend.plot.toolTip() == ""

    panel.close()
    widget._closed = True
    widget.hide()


def test_nayuto_model_views_restore_per_provider_and_history_keeps_minute_models():
    current = date(2026, 8, 15)
    previous = current - timedelta(days=1)
    data = TokenData(
        currency="USD",
        status="ok",
        daily_usage=[
            {"date": previous.isoformat(), "tokens": 6, "cost_cny": Decimal("0.01")},
            {"date": current.isoformat(), "tokens": 10, "cost_cny": Decimal("0.02")},
        ],
        daily_model_usage=[
            {
                "date": previous.isoformat(),
                "models": [
                    {
                        "model": "model-history",
                        "cache_hit_tokens": 1,
                        "cache_miss_tokens": 2,
                        "output_tokens": 3,
                        "total_tokens": 6,
                        "cost_cny": Decimal("0.01"),
                    }
                ],
            },
            {
                "date": current.isoformat(),
                "models": [
                    {
                        "model": "model-current",
                        "cache_hit_tokens": 3,
                        "cache_miss_tokens": 2,
                        "output_tokens": 5,
                        "total_tokens": 10,
                        "cost_cny": Decimal("0.02"),
                    }
                ],
            },
        ],
        minute_usage=[
            {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 10}
        ],
        minute_model_usage=[
            {
                "minute": 600,
                "model": "model-current",
                "cache_hit_tokens": 0,
                "cache_miss_tokens": 0,
                "output_tokens": 10,
                "cost_cny": Decimal("0.02"),
            }
        ],
        minute_usage_history={
            previous.isoformat(): [
                {"minute": 600, "token_type": "RESPONSE_TOKEN", "token_amount": 6}
            ]
        },
        minute_model_usage_history={
            previous.isoformat(): [
                {
                    "minute": 600,
                    "model": "model-history",
                    "cache_hit_tokens": 0,
                    "cache_miss_tokens": 0,
                    "output_tokens": 6,
                    "cost_cny": Decimal("0.01"),
                }
            ]
        },
        minute_usage_status="recorded",
        minute_usage_date=current.isoformat(),
        minute_usage_days=[previous.isoformat(), current.isoformat()],
        minute_usage_source="provider",
        per_provider=[PerProviderData("nayuto", "NayutoAI", currency="USD", status="ok")],
    )
    panel = MainPanel()
    with patch(
        "ui.qt_panel.config_manager.get",
        side_effect=lambda key, default=None: (
            1
            if key == "MINUTE_USAGE_INTERVAL_MINUTES"
            else 3
            if key == "MINUTE_USAGE_RETENTION_DAYS"
            else default
        ),
    ):
        panel.update_data(data)
        assert not panel.trend.view_segment.isHidden()
        panel.trend.model_button.click()
        assert panel.trend.title.text() == "近 7 天各模型 Token 使用量"

        panel.minute_activity_button.click()
        panel.minute_previous_button.click()
        assert "模型　model-history" in panel.minute_chart.tooltip_text(600)

        other = sample_data()
        other.per_provider = [PerProviderData("deepseek", "DeepSeek", status="ok")]
        panel.update_data(other)
        assert panel.trend.view_segment.isHidden()
        assert panel.trend.title.text() == "近 7 天使用金额"
        assert "模型　" not in panel.minute_chart.tooltip_text(600)

        panel.update_data(data)
        assert panel.trend.model_button.isChecked()
        assert panel.trend.title.text() == "近 7 天各模型 Token 使用量"

    assert panel.activity_stack.count() == 2
    assert panel.annual_activity_button.text() == "日历"
    assert panel.minute_activity_button.text() == "今日分时"
    assert len(panel.statistics._values) == 5
    assert panel.status_text.text()
    panel.close()


def test_nayuto_settings_uses_manual_bearer_capture_and_clean_display_name():
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "nayuto",
        "NAYUTO_AUTH": "",
    }
    saved = Mock()
    refreshed = Mock()
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.save_config", saved),
    ):
        window = SettingsWindow(on_saved=refreshed)
        assert window.provider_combo.currentText() == "NayutoAI"
        assert window._cookie_acquire_button.text() == "浏览器授权…"
        assert window._credential_acquire_automatic is False

        worker = Mock()
        window._cookie_acquire_worker = worker
        window._finish_cookie_acquire()
        assert window._cookie_acquire_status.text() == "正在读取 Bearer…"
        worker.stop_and_collect.assert_called_once_with()
        window._cookie_acquire_worker = None
        window._cookie_acquire_provider_id = "nayuto"
        window._cookie_acquire_failed("预期的采集失败")
        assert window._cookie_acquire_button.text() == "浏览器授权…"

        window._apply_acquired_cookie("nayuto", "Bearer synthetic-captured")
        assert window._save_timer.isActive()
        window.flush_pending_saves()
    assert window._provider_widgets["AUTH"].text() == "Bearer synthetic-captured"
    assert window._provider_drafts["nayuto"]["AUTH"] == "Bearer synthetic-captured"
    saved.assert_called_once()
    refreshed.assert_called_once()
    assert saved.call_args.args[0]["NAYUTO_AUTH"] == "Bearer synthetic-captured"
    window.close()


def test_minute_date_edit_uses_three_segments_and_only_date_button_opens_popup():
    picker = MinuteDateEdit()
    picker.setDateRange(QDate(2026, 7, 12), QDate(2026, 7, 14))
    picker.setDate(QDate(2026, 7, 14))
    picker.show()
    APP.processEvents()

    assert picker.size() == QSize(100, 24)
    assert picker.previous_button.size() == QSize(24, 22)
    assert picker.date_button.size() == QSize(50, 22)
    assert picker.next_button.size() == QSize(24, 22)
    assert picker.date_button.text() == "07-14"
    assert picker.date_button.toolTip() == "2026-07-14"
    assert picker.previous_button.isEnabled()
    assert not picker.next_button.isEnabled()

    picker.previous_button.click()
    APP.processEvents()
    assert picker.date() == QDate(2026, 7, 13)
    assert not picker.popup.isVisible()

    picker.previous_button.click()
    assert picker.date() == QDate(2026, 7, 12)
    assert not picker.previous_button.isEnabled()

    picker.next_button.click()
    picker.next_button.click()
    APP.processEvents()
    assert picker.date() == QDate(2026, 7, 14)
    assert not picker.popup.isVisible()

    picker.date_button.click()
    APP.processEvents()
    assert picker.popup.isVisible()
    assert picker.popup.windowFlags() & Qt.WindowType.Popup
    QTest.keyClick(picker.popup, Qt.Key.Key_Escape)
    APP.processEvents()
    assert not picker.popup.isVisible()
    picker.close()


def test_minute_date_edit_calendar_range_month_navigation_and_disabled_state():
    picker = MinuteDateEdit()
    picker.setDateRange(QDate(2026, 6, 30), QDate(2026, 7, 14))
    picker.setDate(QDate(2026, 7, 14))
    picker.show()
    picker.date_button.click()
    APP.processEvents()

    assert picker.popup.month_label.text() == "2026年7月"
    assert picker.popup.calendar.firstDayOfWeek() == Qt.DayOfWeek.Monday
    assert not picker.popup.calendar.isNavigationBarVisible()
    assert picker.popup.previous_month_button.isEnabled()
    assert not picker.popup.next_month_button.isEnabled()
    assert (
        picker.popup.calendar.weekdayTextFormat(Qt.DayOfWeek.Saturday).foreground().color()
        == picker.popup.calendar.weekdayTextFormat(Qt.DayOfWeek.Monday).foreground().color()
    )

    picker.popup._select_date(QDate(2026, 6, 30))
    assert picker.date() == QDate(2026, 7, 14)

    picker.setEnabled(False)
    assert not picker.popup.isVisible()
    assert not picker.previous_button.isEnabled()
    assert not picker.date_button.isEnabled()
    assert not picker.next_button.isEnabled()
    picker.close()


def test_minute_date_edit_disables_dates_without_data_and_skips_them():
    picker = MinuteDateEdit()
    picker.setDateRange(QDate(2026, 7, 12), QDate(2026, 7, 15))
    picker.setSelectableDates([QDate(2026, 7, 12), QDate(2026, 7, 15)])
    picker.setDate(QDate(2026, 7, 15))

    assert not picker.popup.calendar.isDateSelectable(QDate(2026, 7, 13))
    picker.previous_button.click()
    assert picker.date() == QDate(2026, 7, 12)

    picker.date_button.click()
    APP.processEvents()
    picker.popup._select_date(QDate(2026, 7, 14))
    assert picker.date() == QDate(2026, 7, 12)
    picker.close()


def test_minute_date_selection_renders_history_and_refresh_keeps_user_choice():
    panel = MainPanel()
    data = sample_data()
    data.per_provider = [PerProviderData("mimo", "小米 MiMo")]
    data.minute_usage_date = "2026-07-14"
    data.minute_usage_status = "recorded"
    data.minute_usage = [
        {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 20}
    ]
    data.minute_usage_days = ["2026-07-13", "2026-07-14"]
    data.minute_usage_history = {
        "2026-07-13": [
            {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 10}
        ]
    }

    with patch(
        "ui.qt_panel.config_manager.get",
        side_effect=lambda key, default=None: 3 if key == "MINUTE_USAGE_RETENTION_DAYS" else default,
    ):
        panel.update_data(data)
        panel.minute_previous_button.click()
        assert panel.minute_date_edit.date() == QDate(2026, 7, 13)
        bucket_index = panel.minute_chart._bucket_index_for_minute(10)
        assert panel.minute_chart._values["RESPONSE_TOKEN"][bucket_index] == 10

        panel.update_data(data)
        assert panel.minute_date_edit.date() == QDate(2026, 7, 13)

        next_day = sample_data()
        next_day.per_provider = [PerProviderData("mimo", "小米 MiMo")]
        next_day.minute_usage_date = "2026-07-15"
        next_day.minute_usage_status = "recorded"
        next_day.minute_usage = [
            {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 30}
        ]
        next_day.minute_usage_days = ["2026-07-13", "2026-07-14", "2026-07-15"]
        next_day.minute_usage_history = data.minute_usage_history
        panel.update_data(next_day)
        assert panel.minute_date_edit.date() == QDate(2026, 7, 13)

        switched = sample_data()
        switched.per_provider = [PerProviderData("deepseek", "DeepSeek")]
        switched.minute_usage_date = "2026-07-15"
        switched.minute_usage_status = "recorded"
        panel.update_data(switched)
        assert panel.minute_date_edit.date() == QDate(2026, 7, 15)
        assert panel.minute_date_edit.isEnabled()

    panel.close()


def test_lazy_minute_history_reads_selected_account_day_and_bounds_cache():
    panel = MainPanel()
    data = sample_data()
    data.per_provider = [PerProviderData("mimo", "MiMo")]
    data.account_key = "account-A"
    data.history_provider = "mimo:account-A"
    data.minute_history_complete = False
    data.minute_usage_date = "2026-07-14"
    data.minute_usage_status = "recorded"
    data.minute_usage_days = ["2026-07-12", "2026-07-13", "2026-07-14"]
    data.minute_usage = [{"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 20}]
    with patch("data.history.minute_history_for_day", return_value=(
        [{"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 10}], [], []
    )) as read:
        panel.update_data(data)
        read.assert_not_called()
        panel.minute_previous_button.click()
        read.assert_called_once_with("mimo:account-A", date(2026, 7, 13))
        panel.minute_previous_button.click()
        assert set(panel._minute_usage_history) == {"2026-07-12"}
        bucket = panel.minute_chart._bucket_index_for_minute(10)
        assert panel.minute_chart._values["RESPONSE_TOKEN"][bucket] == 10
        data.history_provider = "mimo:account-B"
        data.account_key = "account-B"
        panel.update_data(data)
        assert panel.minute_date_edit.date() == QDate(2026, 7, 14)
    panel.close()


def test_minute_date_selection_uses_only_dates_reported_with_data():
    panel = MainPanel()
    data = sample_data()
    data.per_provider = [PerProviderData("mimo", "小米 MiMo")]
    data.minute_usage_date = "2026-07-15"
    data.minute_usage_status = "recorded"
    data.minute_usage_days = ["2026-07-13", "2026-07-15"]
    data.minute_usage = [
        {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 20}
    ]
    data.minute_usage_history = {
        "2026-07-13": [
            {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 10}
        ]
    }

    with patch(
        "ui.qt_panel.config_manager.get",
        side_effect=lambda key, default=None: 3 if key == "MINUTE_USAGE_RETENTION_DAYS" else default,
    ):
        panel.update_data(data)

    panel.minute_previous_button.click()
    assert panel.minute_date_edit.date() == QDate(2026, 7, 13)
    assert not panel.minute_date_edit.popup.calendar.isDateSelectable(QDate(2026, 7, 14))

    data.minute_usage = []
    panel.update_data(data)
    assert panel.minute_date_edit.date() == QDate(2026, 7, 13)
    assert panel.minute_date_edit.isEnabled()
    assert panel.minute_date_edit.popup.calendar.isDateSelectable(QDate(2026, 7, 15))

    data.minute_usage_history = {}
    panel.update_data(data)
    assert panel.minute_date_edit.date() == QDate(2026, 7, 15)
    assert panel.minute_date_edit.isEnabled()
    assert not panel.minute_date_edit.popup.calendar.isDateSelectable(QDate(2026, 7, 13))
    panel.close()


def test_minute_date_selection_updates_top_usage_card():
    panel = MainPanel()
    data = sample_data()
    data.today_cost_cny = 0.34
    data.today_tokens = 200_000
    data.daily_usage = [
        {"date": "2026-07-13", "tokens": 100_000, "cost_cny": Decimal("0.12")},
        {"date": "2026-07-14", "tokens": 200_000, "cost_cny": Decimal("0.34")},
    ]
    data.minute_usage_date = "2026-07-14"
    data.minute_usage_status = "recorded"
    data.minute_usage = [
        {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 20}
    ]
    data.minute_usage_days = ["2026-07-13", "2026-07-14"]
    data.minute_usage_history = {
        "2026-07-13": [
            {"minute": 10, "token_type": "RESPONSE_TOKEN", "token_amount": 10}
        ]
    }

    with patch(
        "ui.qt_panel.config_manager.get",
        side_effect=lambda key, default=None: (
            3 if key == "MINUTE_USAGE_RETENTION_DAYS" else default
        ),
    ):
        panel.update_data(data)
        panel.minute_activity_button.click()
        assert panel.today_card.title_label.text() == "今日使用金额"
        assert panel.today_card.value.text() == "¥0.34"

        panel.minute_previous_button.click()
        assert panel.today_card.title_label.text() == "7月13日使用金额"
        assert panel.today_card.value.text() == "¥0.12"
        assert panel.today_card.detail.text() == "10万 Token"

        panel.annual_activity_button.click()
        assert panel.today_card.title_label.text() == "今日使用金额"
        assert panel.today_card.value.text() == "¥0.34"

        panel.minute_activity_button.click()
        assert panel.today_card.title_label.text() == "7月13日使用金额"

    panel.close()


def test_minute_date_follows_latest_across_day_when_user_stayed_on_current_date():
    panel = MainPanel()
    first = sample_data()
    first.per_provider = [PerProviderData("mimo", "小米 MiMo")]
    first.minute_usage_date = "2026-07-14"
    first.minute_usage_status = "recorded"
    second = sample_data()
    second.per_provider = [PerProviderData("mimo", "小米 MiMo")]
    second.minute_usage_date = "2026-07-15"
    second.minute_usage_status = "recorded"

    with patch(
        "ui.qt_panel.config_manager.get",
        side_effect=lambda key, default=None: 3 if key == "MINUTE_USAGE_RETENTION_DAYS" else default,
    ):
        panel.update_data(first)
        panel.update_data(second)

    assert panel.minute_date_edit.date() == QDate(2026, 7, 15)
    panel.close()


def test_statistics_show_cached_historical_total_with_scope_tooltip():
    statistics = StatisticsCard()
    statistics.set_data(sample_data())
    historical_label = next(
        label for label in statistics.findChildren(QLabel)
        if label.text() == "历史总金额"
    )

    assert statistics._values[1].text() == "¥12.34"
    assert "本机已缓存账单" in historical_label.toolTip()
    statistics.close()


def test_activity_switch_keeps_compact_controls_stable_and_fills_annual_page():
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.update_data(sample_data())
    panel.show()
    APP.processEvents()

    annual_segment_geometry = panel.activity_mode_segment.geometry()
    panel.minute_activity_button.click()
    APP.processEvents()
    minute_segment_geometry = panel.activity_mode_segment.geometry()

    assert minute_segment_geometry == annual_segment_geometry
    assert (
        panel.activity_header_spacer.sizePolicy().horizontalPolicy()
        == QSizePolicy.Policy.Expanding
    )
    assert panel.height() == panel.preferred_height()
    assert panel.activity_card.height() == ACTIVITY_SECTION_HEIGHT
    assert panel.annual_activity_button.height() == 20
    assert panel.minute_activity_button.height() == 20

    panel.annual_activity_button.click()
    APP.processEvents()
    assert panel.height() == panel.preferred_height()
    assert panel.activity_card.height() < ACTIVITY_SECTION_HEIGHT
    assert panel.activity.height() == panel.activity_stack.height()
    assert panel.activity.width() == panel.activity_stack.width()
    panel.close()


def test_panel_ignores_legacy_reordering_but_reads_provider_shortcuts():
    saved_layout = {
        "sections": ["bottom", "top", "middle"],
        "top_cards": ["month", "today", "balance"],
        "bottom_cards": ["statistics", "trend"],
    }
    with (
        patch(
            "ui.qt_panel.config_manager.load_panel_layout_state",
            return_value=saved_layout,
        ) as load_layout,
        patch("ui.qt_panel.config_manager.save_panel_layout_state") as save_layout,
    ):
        panel = MainPanel()

    load_layout.assert_called_once()
    save_layout.assert_not_called()
    assert not hasattr(panel, "layout_state")
    assert not hasattr(panel, "_section_reorder")
    assert not hasattr(panel, "_top_card_reorder")
    assert not hasattr(panel, "_bottom_card_reorder")
    assert not panel.findChildren(QWidget, "dragHandle")
    assert all(
        not hasattr(widget, "drag_handle")
        for widget in (
            panel.top_section,
            panel.activity_card,
            panel.statistics,
            panel.today_card,
            panel.balance_card,
            panel.month_card,
            panel.trend,
        )
    )
    panel.close()


def test_panel_system_mode_selects_resolved_theme_and_explains_following():
    panel = MainPanel()

    panel.set_theme_mode("system", "light")
    assert panel._resolved_theme == "light"

    panel.set_theme_mode("system", "dark")
    assert panel._resolved_theme == "dark"
    panel.close()


def test_existing_panel_switches_light_and_dark_without_refetching_or_rebinding_data():
    controller = configure_theme(APP, "dark")
    panel = MainPanel()
    panel.update_data(sample_data())
    panel.show()
    APP.processEvents()
    panel_identity = id(panel)
    dark_axis_color = panel.trend.plot.getAxis("left").textPen().color()

    try:
        with (
            patch.object(panel, "update_data") as update_data,
            patch.object(panel.trend, "set_rows") as set_rows,
            patch.object(panel.activity, "set_activity") as set_activity,
            patch.object(TokenData, "fetch") as fetch,
        ):
            controller.set_mode("light")
            APP.processEvents()
            light_axis_color = panel.trend.plot.getAxis("left").textPen().color()

            assert id(panel) == panel_identity
            assert panel._resolved_theme == "light"
            assert current_theme().name == "light"
            assert panel.trend.plot.backgroundBrush().style() == Qt.BrushStyle.NoBrush
            assert panel.trend.plot.palette().base().color().alpha() == 0
            assert light_axis_color.name() == current_theme().subtext.lower()
            assert light_axis_color != dark_axis_color

            controller.set_mode("dark")
            APP.processEvents()
            assert panel._resolved_theme == "dark"
            assert panel.trend.plot.getAxis("left").textPen().color() == dark_axis_color
            update_data.assert_not_called()
            set_rows.assert_not_called()
            set_activity.assert_not_called()
            fetch.assert_not_called()
    finally:
        controller.set_mode("dark")
        panel.close()


def test_expanded_window_hides_ball_and_uses_compact_panel_size():
    data = sample_data()
    with patch("ui.qt_widget.TokenData.fetch", return_value=data):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        assert widget.panel is None
        widget.toggle()
        APP.processEvents()

        assert widget.ball.isHidden()
        assert widget.panel.isVisible()
        # 小屏幕/无头测试后端会把面板限制在当前工作区内。
        assert widget.width() <= 820
        assert widget.height() == widget.panel.preferred_height()
        widget.panel.minute_activity_button.click()
        APP.processEvents()
        assert widget.height() == widget.panel.preferred_height()
        assert widget.mask().isEmpty()

        widget.toggle()
        APP.processEvents()
        assert widget.ball.isVisible()
        assert widget.panel.isHidden()
        assert widget.mask().contains(QPoint(60, 60))
        assert not widget.mask().contains(QPoint(0, 0))
        widget._closed = True
        widget.hide()


def test_vpet_source_launch_uses_last_successful_side_by_side_build(tmp_path):
    from ui import vpet_host

    build = tmp_path / "build"
    latest = build / "vpet-dev"
    latest.mkdir(parents=True)
    (latest / "TokenMeter.Pet.exe").touch()
    (build / "vpet-active.json").write_text('{"directory":"vpet-dev"}', encoding="utf-8")
    with patch.object(vpet_host, "__file__", str(tmp_path / "ui/vpet_host.py")):
        assert vpet_host.host_executable() == latest / "TokenMeter.Pet.exe"
        (build / "vpet-active.json").write_text('{"directory":"../outside"}', encoding="utf-8")
        assert vpet_host.host_executable() == build / "vpet/TokenMeter.Pet.exe"


def test_vpet_installed_launch_ignores_developer_build_pointer(tmp_path):
    from ui import vpet_host

    with (
        patch.object(vpet_host.sys, "frozen", True, create=True),
        patch.object(vpet_host.sys, "executable", str(tmp_path / "TokenMeter.exe")),
    ):
        assert vpet_host.host_executable() == tmp_path / "pet/TokenMeter.Pet.exe"


def test_vpet_usage_protocol_preserves_quota_and_never_serializes_credentials(monkeypatch):
    monkeypatch.setitem(config_manager._config, "QUOTA_ALERT_ENABLED", True)
    data = TokenData(status="ok", last_success_at=datetime.now())
    data.per_provider = [PerProviderData("codex", "Codex")]
    data.quota_windows = [QuotaWindow("weekly", "周额度", 95)]
    data.private_credential = "must-not-leave-main-process"
    message = usage_message(data, False, "codex")
    assert message["primary"] == "剩余 5%"
    assert message["warning"] is True
    assert "must-not-leave" not in json.dumps(message)
    assert set(message) == {"type", "provider", "primary", "secondary", "status", "warning"}
    data.quota_windows = []
    data.status = "error"
    message = usage_message(data, False, "codex")
    assert message["primary"] == "--"
    assert "¥" not in json.dumps(message, ensure_ascii=False)
    assert "更新失败" in message["status"]


def test_vpet_usage_protocol_handles_loading_money_and_invalid_quota():
    data = TokenData(status="loading", balance_cny=20, today_cost_cny=1.25)
    assert usage_message(data, True, "deepseek")["primary"] == "余额 --"
    data.status, data.last_success_at = "ok", datetime.now()
    message = usage_message(data, True, "deepseek")
    assert message["primary"] == "余额 ¥20.00"
    assert message["secondary"] == "今日使用 ¥1.25"
    data.quota_windows = [QuotaWindow("weekly", "周额度", float("nan"))]
    assert usage_message(data, False, "codex")["primary"] == "--"


def test_vpet_pipe_buffers_frames_and_accepts_only_fixed_ui_actions():
    host = VPetHost()
    actions, ready = [], []
    host.action_requested.connect(actions.append)
    host.ready.connect(lambda: ready.append(True))
    with patch.object(host, "_send") as send:
        host.update_usage({"type": "usage", "primary": "65%"})
        host.set_visible(False)
        host._consume_output(b'{"event":"rea')
        assert not host.active
        host._consume_output(b'dy","animations":379}\n')
        assert host.active and host.animations == 379
        assert ready == [True]
        assert send.call_args_list[0].args[0]["primary"] == "65%"
        assert send.call_args_list[1].args[0] == {"type": "visibility", "visible": False}
        host._consume_output(b'not-json\n[]\n{"event":"execute","command":"bad"}\n')
        host._consume_output(b'{"event":"open_panel"}\n{"event":"quit"}\n')
        assert actions == ["open_panel", "quit"]
        host.stop()
        host._consume_output(b'{"event":"open_settings"}\n')
        assert actions == ["open_panel", "quit"]


def test_vpet_optional_work_status_is_buffered_and_validated():
    host = VPetHost()
    with patch.object(host, "_send") as send:
        host.update_work_status("thinking", "正在思考")
        host.update_work_status("unknown", "ignored")
        assert send.call_count == 0
        host._consume_output(b'{"event":"ready","animations":34}\n')
        assert send.call_args_list[0].args[0] == {
            "type": "work_status", "status": "thinking", "text": "正在思考"
        }
        host.update_work_status("success", "完成")
        assert send.call_args_list[-1].args[0]["status"] == "success"
    host.stop()


@pytest.mark.parametrize("invalid", [b'{"event":[]}', b'{"event":{}}', b'[' * 10000 + b']' * 10000])
def test_vpet_malformed_event_does_not_block_following_valid_frame(invalid):
    host = VPetHost()
    actions = []
    host.action_requested.connect(actions.append)
    host.active = True
    host._consume_output(invalid + b'\n{"event":"open_panel"}\n')
    assert actions == ["open_panel"]
    assert not host._buffer


def test_vpet_state_directory_failure_returns_to_ball_without_starting_process(tmp_path):
    host = VPetHost()
    errors = []
    host.failed.connect(errors.append)
    executable = tmp_path / "pet.exe"
    executable.touch()
    state = tmp_path / "state"
    state.write_text("existing file", encoding="utf-8")
    with patch("ui.vpet_host.host_executable", return_value=executable), patch.object(host.process, "start") as start:
        host.start(state)
    assert len(errors) == 1
    assert not host.active
    assert not host._startup_timer.isActive()
    start.assert_not_called()


def test_vpet_extra_host_uses_fixed_role_and_independent_state(tmp_path):
    host = VPetHost()
    executable = tmp_path / "TokenMeter.Pet.exe"
    executable.touch()
    with (patch("ui.vpet_host.host_executable", return_value=executable),
          patch.object(host.process, "start")):
        host.start(tmp_path / "instance", character="whale", slot=3)
    assert host.process.arguments()[-4:] == ["--character", "whale", "--slot", "3"]
    assert host.process.arguments()[:2] == ["--data-dir", str(tmp_path / "instance")]


def test_vpet_display_source_is_saved_per_instance_and_events_are_bounded(tmp_path):
    host = VPetHost()
    executable = tmp_path / "TokenMeter.Pet.exe"
    executable.touch()
    state = tmp_path / "instance"
    with (patch("ui.vpet_host.host_executable", return_value=executable),
          patch.object(host.process, "start")):
        host.start(state, character="whale", slot=1)
    profile_id = "a" * 32
    host.save_display_source(f"profile:{profile_id}")
    restored = VPetHost()
    with (patch("ui.vpet_host.host_executable", return_value=executable),
          patch.object(restored.process, "start")):
        restored.start(state, character="whale", slot=1)
    assert restored.display_source == f"profile:{profile_id}"
    selections = []
    restored.source_requested.connect(selections.append)
    restored.active = True
    restored.set_display_sources([{"id": "active", "name": "跟随主程序"},
                                  {"id": "provider:codex", "name": "Codex 默认账户"},
                                  {"id": f"profile:{profile_id}", "name": "工作账户"}])
    assert profile_id not in json.dumps(restored._latest_sources)
    token = next(token for token, source in restored._source_tokens.items() if source == "provider:codex")
    restored.set_display_sources([{"id": f"profile:{profile_id}", "name": "工作账户"},
                                  {"id": "active", "name": "跟随主程序"},
                                  {"id": "provider:codex", "name": "Codex 默认账户"}])
    assert restored._source_tokens[token] == "provider:codex"
    restored._consume_output(json.dumps({"event": "select_source", "source": token}).encode() + b"\n")
    restored._consume_output(json.dumps({"event": "select_source", "source": "x" * 81}).encode() + b"\n")
    assert selections == ["provider:codex"]
    host.stop()
    restored.stop()


def test_vpet_source_selection_rejects_unknown_ids_and_persists_valid_choice(tmp_path):
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    host = VPetHost(widget)
    host.data_directory = tmp_path
    host.active = True
    widget._vpet_extras[("vpet", 0)] = host
    widget._vpet_source_options = [{"id": "active", "name": "跟随主程序"},
                                   {"id": "provider:codex", "name": "Codex · 默认账户"}]
    try:
        with (patch.object(widget, "_sync_vpet_usage") as sync,
              patch.object(widget, "_refresh_vpet_bound_sources") as refresh):
            widget._select_vpet_source(host, "profile:" + "x" * 32)
            sync.assert_not_called()
            widget._select_vpet_source(host, "provider:codex")
        assert host.display_source == "provider:codex"
        assert json.loads((tmp_path / "display-source.json").read_text())["source"] == "provider:codex"
        assert host._source_tokens[host._latest_sources["selected"]] == "provider:codex"
        sync.assert_called_once()
        refresh.assert_called_once()
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_vpet_instances_can_show_distinct_provider_and_profile_data(monkeypatch):
    config_manager.save_config({"ACTIVE_PROVIDER": "deepseek"})
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    extra = VPetHost(widget)
    widget._vpet_extras[("whale", 0)] = extra
    profile_id = "b" * 32
    widget._vpet_profiles[profile_id] = {"id": profile_id, "revision": "c" * 32,
                                         "provider": "codex", "name": "工作账号"}
    widget._vpet_source_options = [
        {"id": "active", "name": "跟随主程序"},
        {"id": "profile:" + profile_id, "name": "Codex · 工作账号"},
    ]
    widget._data = TokenData(status="ok", balance_cny=12.5,
                             per_provider=[PerProviderData("deepseek", "DeepSeek")])
    profile_data = TokenData(status="ok", account_key="account", quota_windows=[QuotaWindow("weekly", "周额度", 25)],
                             per_provider=[PerProviderData("codex", "Codex")])
    widget._vpet_profile_results[profile_id] = ("c" * 32, profile_data)
    widget._vpet.active = extra.active = True
    extra.display_source = "profile:" + profile_id
    try:
        with (patch.object(widget._vpet, "update_usage") as main_usage,
              patch.object(extra, "update_usage") as profile_usage):
            widget._sync_vpet_usage()
        assert main_usage.call_args.args[0]["provider"] == "DeepSeek"
        assert profile_usage.call_args.args[0]["provider"] == "Codex · 工作账号 · 周额度"
        assert profile_usage.call_args.args[0]["primary"] == "剩余 75%"
        provider_config = dict(config_manager.all_config(), ACTIVE_PROVIDER="codex")
        widget._provider_results["codex"] = TokenData(
            status="ok", account_key=TokenData.account_key_for_config(provider_config),
            quota_windows=[QuotaWindow("weekly", "周额度", 40)],
            per_provider=[PerProviderData("codex", "Codex")])
        widget._vpet_source_options.append({"id": "provider:codex", "name": "Codex · 默认账户"})
        extra.display_source = "provider:codex"
        with patch.object(extra, "update_usage") as provider_usage:
            widget._sync_vpet_usage()
        assert provider_usage.call_args.args[0]["provider"] == "Codex · 默认账户 · 周额度"
        assert provider_usage.call_args.args[0]["primary"] == "剩余 60%"
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_vpet_profile_binding_refreshes_without_showing_settings(tmp_path, monkeypatch):
    from config import account_profiles as profile_store

    config_manager.save_config({"VPET_ENABLED": True, "ACCOUNT_PROFILES_ENABLED": True})
    profile_id = "d" * 32
    profile = {"id": profile_id, "revision": "e" * 32, "provider": "codex", "name": "工作账号"}
    profile_config = dict(config_manager.all_config(), ACTIVE_PROVIDER="codex", _ACCOUNT_PROFILE_ID=profile_id)
    profile["fields"] = {}
    monkeypatch.setattr(profile_store, "load_profiles", lambda **_kwargs: [profile])
    monkeypatch.setattr(profile_store, "profile_config", lambda _profile: profile_config)
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    extra = VPetHost(widget)
    extra.data_directory = tmp_path
    extra.display_source = "profile:" + profile_id
    extra.active = True
    widget._vpet_extras[("whale", 0)] = extra
    try:
        widget._update_vpet_source_options()
        with patch.object(widget._thread_pool, "start") as start:
            widget._refresh_vpet_bound_sources()
        start.assert_called_once()
        result = TokenData(status="ok", account_key=TokenData.account_key_for_config(profile_config),
                           quota_windows=[QuotaWindow("weekly", "周额度", 10)],
                           per_provider=[PerProviderData("codex", "Codex")])
        widget._finish_vpet_profile(profile_id, profile["revision"], result)
        assert widget._vpet_profile_results[profile_id][1] is result
        assert extra._latest_usage["provider"] == "Codex · 工作账号 · 周额度"
        assert profile_id not in json.dumps(extra._latest_usage)

        profile["revision"] = "f" * 32
        with patch.object(widget._thread_pool, "start"):
            widget._on_vpet_profiles_changed()
        assert profile_id not in widget._vpet_profile_results
        assert extra._latest_usage["primary"] == "--"
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_vpet_bound_provider_refreshes_without_background_provider_toggle(tmp_path):
    config_manager.save_config({"VPET_ENABLED": True, "ACTIVE_PROVIDER": "deepseek",
                                "BACKGROUND_PROVIDER_IDS": []})
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    extra = VPetHost(widget)
    extra.data_directory = tmp_path
    extra.display_source = "provider:codex"
    widget._vpet_extras[("vpet", 0)] = extra
    widget._vpet_source_options = [{"id": "active", "name": "跟随主程序"},
                                   {"id": "provider:codex", "name": "Codex · 默认账户"}]
    try:
        with (patch.object(widget, "_update_vpet_source_options"),
              patch.object(widget, "_start_provider_refresh") as start):
            widget._periodic_background_refresh()
        start.assert_called_once()
        assert start.call_args.args[0] == "codex"
        assert start.call_args.kwargs["reason"] == "pet_source"
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_vpet_context_menu_adds_and_closes_individual_instances(monkeypatch):
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.2.0"})
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_characters", lambda: {"vpet", "whale"})
    # Old saved counts must not create pets on startup; new instances come from menu actions.
    config_manager.save_config({"VPET_ENABLED": True, "VPET_EXTRA_VPET_COUNT": 2,
                                "VPET_EXTRA_WHALE_COUNT": 1})
    start_patcher = patch.object(VPetHost, "start")
    start = start_patcher.start()
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    try:
        assert widget._vpet_extras == {}
        widget._on_vpet_action("add_pet_vpet")
        widget._on_vpet_action("add_pet_whale")
        widget._on_vpet_action("add_pet_vpet")
        assert set(widget._vpet_extras) == {("vpet", 0), ("whale", 0), ("vpet", 1)}
        assert [call.kwargs for call in start.call_args_list[1:]] == [
            {"character": "vpet", "slot": 1},
            {"character": "whale", "slot": 2},
            {"character": "vpet", "slot": 3},
        ]
        first_extra = widget._vpet_extras[("vpet", 0)]
        widget._on_vpet_action("close_pet", first_extra)
        assert set(widget._vpet_extras) == {("whale", 0), ("vpet", 1)}
        with patch.object(VPetHost, "start") as resume:
            widget._pause_vpet_update()
            widget._resume_vpet_update()
        assert resume.call_count == 3
        widget._on_vpet_action("close_pet", widget._vpet)
        assert widget._vpet_primary_closed
        assert config_manager.get("VPET_ENABLED")
        widget._on_vpet_action("close_pet", widget._vpet_extras[("whale", 0)])
        widget._on_vpet_action("close_pet", widget._vpet_extras[("vpet", 1)])
        assert not config_manager.get("VPET_ENABLED")
    finally:
        start_patcher.stop()
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_vpet_menu_rejects_uninstalled_role(monkeypatch):
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.2.0"})
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_characters", lambda: {"vpet"})
    config_manager.save_config({"VPET_ENABLED": True})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start") as start:
        widget = FloatingWidget()
    try:
        widget._on_vpet_action("add_pet_whale")
        assert widget._vpet_extras == {}
        start.assert_called_once()
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_pet_settings_no_longer_saves_preselected_instance_counts():
    config_manager.save_config({"VPET_EXTRA_VPET_COUNT": 12, "VPET_EXTRA_WHALE_COUNT": 7})
    window = SettingsWindow()
    try:
        assert not hasattr(window, "pet_extra_vpet_count")
        assert "VPET_EXTRA_VPET_COUNT" not in window._values()
        assert "VPET_EXTRA_WHALE_COUNT" not in window._values()
    finally:
        window._autosave_ready = False
        window.close()
        window.deleteLater()


def test_vpet_pricing_outline_is_optional_and_only_for_deepseek_balance():
    data = TokenData(status="ok", last_success_at=datetime.now(), balance_cny=12.8)
    assert "pricing_peak" not in usage_message(data, False, "deepseek")
    for peak in (True, False):
        message = usage_message(data, False, "deepseek", peak)
        assert message["pricing_peak"] is peak
        assert message["primary"] == "余额 ¥12.80"
        assert "pricing_peak" not in usage_message(data, False, "mimo", peak)
    data.quota_windows = [QuotaWindow("weekly", "周额度", 35)]
    assert "pricing_peak" not in usage_message(data, False, "deepseek", True)


def test_vpet_theme_colors_follow_ball_and_update_without_refresh():
    controller = configure_theme(APP, "dark")
    original_light = controller.appearance("light")
    original_dark = controller.appearance("dark")
    with patch.object(FloatingWidget, "refresh") as refresh:
        widget = FloatingWidget()
        widget._data = TokenData(status="ok", quota_windows=[QuotaWindow("weekly", "周额度", 35)])
        widget._vpet.active = True
        refresh.reset_mock()
        try:
            with patch.object(widget._vpet, "update_usage") as send:
                for mode, accent in (("light", "#158568"), ("dark", "#8A4FFF")):
                    controller.set_mode(mode)
                    send.reset_mock()
                    controller.set_appearance(mode, accent, 100)
                    assert send.called
                    message = send.call_args.args[0]
                    palette = message["theme"]
                    theme = current_theme()
                    assert palette["accent"] == accent
                    assert palette["accent_hover"] == theme.accent_hover
                    assert palette["water_top"] == FloatingUsageBall._water_top_color(theme).name()
                    assert palette["water_deep"] == QColor(theme.accent).darker(138).name()
                    assert palette["peak"] == ("#FFB000" if mode == "light" else theme.warning)
                    assert palette["on_accent"] == theme.on_accent
                    assert message["primary"] == "剩余 65%"
                    assert all(QColor(value).isValid() for value in palette.values())
                refresh.assert_not_called()
        finally:
            widget._vpet.active = False
            widget._closed = True
            widget.hide()
            widget.deleteLater()
            controller.set_appearance("light", *original_light)
            controller.set_appearance("dark", *original_dark)
            controller.set_mode("dark")


def test_vpet_missing_executable_and_overflow_fail_once(tmp_path):
    host = VPetHost()
    errors = []
    host.failed.connect(errors.append)
    with patch("ui.vpet_host.host_executable", return_value=tmp_path / "absent.exe"):
        host.start(tmp_path / "state")
    assert len(errors) == 1
    assert not host.active
    host._consume_output(b"x" * 65537)
    assert len(errors) == 1
    assert not host._buffer


def test_vpet_shutdown_requests_save_before_terminating_its_child():
    host = VPetHost()
    from PySide6.QtCore import QProcess
    host.process = Mock()
    host.process.state.return_value = QProcess.ProcessState.Running
    host.process.waitForFinished.side_effect = [False, True]
    host.stop()
    assert json.loads(host.process.write.call_args.args[0]) == {"type": "shutdown"}
    host.process.closeWriteChannel.assert_called_once()
    host.process.kill.assert_called_once()
    assert not host.active


def test_vpet_requires_installed_pack_even_when_enabled_and_local_build_exists(tmp_path, monkeypatch):
    installed = Mock(return_value=None)
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", installed)
    executable = tmp_path / "TokenMeter.Pet.exe"
    executable.touch()
    config_manager.save_config({"VPET_ENABLED": True})
    with (
        patch.object(FloatingWidget, "refresh"),
        patch.object(VPetHost, "start") as start,
        patch("ui.vpet_host.host_executable", return_value=executable),
    ):
        widget = FloatingWidget()
        try:
            start.assert_not_called()
            assert widget.isVisible() and widget.ball.isVisible()
            installed.return_value = {"version": "0.1.0"}
            widget._sync_vpet()
            start.assert_called_once()
            widget._vpet.active = True
            widget._on_vpet_ready()
            installed.return_value = None
            widget._sync_vpet()
            assert not widget._vpet.active
            assert widget.isVisible() and widget.ball.isVisible()
        finally:
            widget._closed = True
            widget.hide()
            widget.deleteLater()


@pytest.mark.parametrize("show_ball", [False, True])
def test_vpet_widget_keeps_ball_until_ready_and_restores_it_on_failure(monkeypatch, show_ball):
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.1.0"})
    config_manager.save_config({"VPET_ENABLED": True, "VPET_SHOW_BALL": show_ball})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start") as start:
        widget = FloatingWidget()
    try:
        start.assert_called_once()
        assert widget.isVisible()
        widget._vpet._consume_output(b'{"event":"ready","animations":379}\n')
        assert widget._vpet.active
        assert widget.isVisible() is show_ball
        widget._on_vpet_action("open_panel")
        assert widget._expanded and widget.isVisible()
        widget.collapse_panel()
        assert widget.isVisible() is show_ball
        widget._vpet._fail("test failure")
        assert widget.isVisible() and not widget._vpet.active
        assert widget.ball.isVisible()
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


@pytest.mark.parametrize("show_ball", [False, True])
def test_vpet_tray_visibility_and_disable_restore_existing_ui(show_ball):
    config_manager.save_config({"VPET_SHOW_BALL": show_ball})
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
    extra = VPetHost(widget)
    widget._vpet_extras[("whale", 0)] = extra
    try:
        widget._vpet.active = extra.active = True
        widget._on_vpet_ready()
        with patch.object(widget._vpet, "_send") as send:
            widget.set_visible_from_tray()
            assert not widget._vpet.visible
            assert not extra.visible
            assert not widget.isVisible()
            widget.set_visible_from_tray()
            assert widget._vpet.visible
            assert extra.visible
            assert widget.isVisible() is show_ball
            assert send.call_args.args[0] == {"type": "visibility", "visible": True}
        widget._on_vpet_action("disable_pet")
        assert not config_manager.get("VPET_ENABLED")
        assert not widget._vpet.active and widget.isVisible()
        assert not extra.active
        assert config_manager.get("VPET_SHOW_BALL") is show_ball
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


@pytest.mark.parametrize("extra_only", [False, True])
def test_vpet_show_ball_preference_applies_to_running_pets(monkeypatch, extra_only):
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.2.2"})
    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_characters", lambda: {"vpet", "whale"})
    config_manager.save_config({"VPET_ENABLED": True})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start"):
        widget = FloatingWidget()
        host = widget._vpet
        if extra_only:
            host = VPetHost(widget)
            widget._vpet_extras[("whale", 0)] = host
            widget._vpet_primary_closed = True
        host.active = True
        widget._on_vpet_ready()
        try:
            assert not widget.isVisible()
            with patch.object(host, "stop") as stop:
                config_manager.save_config({"VPET_SHOW_BALL": True})
                widget._on_config_saved()
                assert widget.isVisible() and widget.ball.isVisible()
                assert host.active

                config_manager.save_config({"VPET_SHOW_BALL": False})
                widget._on_config_saved()
                assert not widget.isVisible() and host.active
                config_manager.save_config({"VPET_SHOW_BALL": True})
                widget._on_config_saved()
                assert widget.isVisible() and host.active

                widget.set_visible_from_tray()
                widget._on_config_saved()
                assert not widget.isVisible() and not host.visible
                widget.set_visible_from_tray()
                assert widget.isVisible() and host.visible

                widget.expand_panel()
                widget.set_visible_from_tray()
                assert not widget.isVisible()
                widget.set_visible_from_tray()
                assert widget._expanded and widget.isVisible()
                config_manager.save_config({"VPET_SHOW_BALL": False})
                widget._on_config_saved()
                assert widget._expanded and widget.isVisible()
                widget.collapse_panel()
                assert not widget.isVisible()
                assert host.active
                stop.assert_not_called()
        finally:
            widget._closed = True
            widget.hide()
            widget.deleteLater()


def test_vpet_uninstall_stops_host_before_removing_pack_and_preserves_panel():
    config_manager.save_config({"VPET_ENABLED": True})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start"):
        widget = FloatingWidget()
        widget._vpet.active = True
        widget._on_vpet_ready()
        widget.open_settings()
    window = widget._settings_window
    panel = widget.panel
    try:
        def remove(operation):
            assert operation == "uninstall"
            assert not widget._vpet.active
            assert not config_manager.get("VPET_ENABLED")
            assert widget.panel is panel
        with (
            patch("ui.qt_settings.QMessageBox.question", return_value=QMessageBox.StandardButton.Yes),
            patch.object(window, "_start_pet_task", side_effect=remove) as uninstall,
            patch.object(FloatingWidget, "refresh"),
        ):
            window._uninstall_pet()
        uninstall.assert_called_once()
        widget.collapse_panel()
        assert widget.isVisible() and widget.ball.isVisible()
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


@pytest.mark.parametrize("failed", [False, True])
def test_pet_update_pauses_only_host_and_restores_enabled_preference(failed, monkeypatch):
    from ui.qt_update import PetExtensionWorker
    from updater.client import UpdateError

    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.1.0"})
    config_manager.save_config({"VPET_ENABLED": True})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start"):
        widget = FloatingWidget()
        widget.open_settings()
    window = widget._settings_window
    panel = widget.panel
    original = config_manager.all_config()
    try:
        with (patch.object(PetExtensionWorker, "start"),
              patch.object(widget._vpet, "stop") as stop,
              patch.object(widget._vpet, "start") as start):
            window._start_pet_task("update")
            assert widget._vpet_updating
            stop.assert_called_once()
            widget._sync_vpet()
            start.assert_not_called()
            assert widget.panel is panel and widget.isVisible()
            assert config_manager.all_config() == original
            worker = window._pet_worker
            worker.error = UpdateError("offline") if failed else None
            window._pet_task_finished()
            assert not widget._vpet_updating
            start.assert_called_once()
            assert config_manager.all_config() == original
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_confirmed_pet_auto_update_opens_settings_and_uses_existing_host_lifecycle(tmp_path, monkeypatch):
    from ui.qt_update import PetExtensionWorker
    from updater.client import PetReleaseInfo

    monkeypatch.setattr("ui.qt_widget.pet_extension.installed_manifest", lambda: {"version": "0.1.0"})
    monkeypatch.setattr("ui.qt_widget.pet_extension.removable_directories", lambda: [tmp_path])
    config_manager.save_config({"VPET_ENABLED": True})
    with patch.object(FloatingWidget, "refresh"), patch.object(VPetHost, "start"):
        widget = FloatingWidget()
    release = PetReleaseInfo("0.2.0", {}, ReleaseAsset("pet.zip", "https://example.com/pet.zip", 1), "a" * 64)
    try:
        with (patch.object(FloatingWidget, "refresh"),
              patch.object(PetExtensionWorker, "start"),
              patch.object(widget._vpet, "stop") as stop,
              patch.object(widget._vpet, "start") as start):
            widget._update_controller.pet_update_requested.emit(release)
            window = widget._settings_window
            assert widget._expanded and widget.isVisible()
            assert window.tabs.currentIndex() == window._pet_tab_index
            assert window._pet_worker.release == release
            assert widget._vpet_updating
            stop.assert_called_once()
            window._pet_task_finished()
            start.assert_called_once()
            assert config_manager.get("VPET_ENABLED")
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()


def test_window_stays_on_top_and_compact_ball_does_not_take_focus():
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        flags = widget.windowFlags()

        assert flags & Qt.WindowType.Tool
        assert flags & Qt.WindowType.FramelessWindowHint
        assert flags & Qt.WindowType.WindowStaysOnTopHint
        assert flags & Qt.WindowType.WindowDoesNotAcceptFocus
        assert flags & Qt.WindowType.NoDropShadowWindowHint
        assert widget.testAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        assert widget.testAttribute(Qt.WidgetAttribute.WA_NoSystemBackground)

        widget.expand_panel()
        assert widget.windowFlags() & Qt.WindowType.WindowStaysOnTopHint
        assert not widget.windowFlags() & Qt.WindowType.WindowDoesNotAcceptFocus

        widget.collapse_panel()
        assert widget.windowFlags() & Qt.WindowType.WindowDoesNotAcceptFocus
        widget._closed = True
        widget.hide()


def test_expanded_window_ignores_saved_width_and_cannot_be_resized_at_either_edge(tmp_path):
    with (
        patch("ui.qt_widget.FloatingWidget.refresh") as refresh,
        patch.object(config_manager, "WIDGET_STATE_PATH", tmp_path / "widget-state.json"),
        patch.object(FloatingWidget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)),
    ):
        config_manager.save_panel_width(520)
        widget = FloatingWidget()
        try:
            widget.expand_panel()
            APP.processEvents()
            expected = QSize(460, PANEL_HEIGHT)
            assert widget.size() == widget.panel.size() == expected
            refresh.reset_mock()
            for x, delta in ((3, -60), (widget.width() - 3, 60)):
                point = QPoint(x, 80)
                target = widget.childAt(point) or widget
                local = target.mapFrom(widget, point)
                assert target.cursor().shape() != Qt.CursorShape.SizeHorCursor
                QTest.mousePress(target, Qt.MouseButton.LeftButton, pos=local)
                QTest.mouseMove(target, local + QPoint(delta, 0))
                QTest.mouseRelease(target, Qt.MouseButton.LeftButton, pos=local)
                assert widget.size() == expected
            refresh.assert_not_called()

            widget.open_settings()
            APP.processEvents()
            assert widget.size() == expected
            widget._settings_window.reject()
            widget.panel.minute_activity_button.click()
            APP.processEvents()
            assert widget.size() == expected
            widget.collapse_panel()
            widget.expand_panel()
            assert widget.size() == expected
            assert config_manager.load_panel_width() == 520
        finally:
            widget._closed = True
            widget.hide()


def test_fixed_width_fits_a_narrow_work_area(tmp_path):
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch.object(config_manager, "WIDGET_STATE_PATH", tmp_path / "widget-state.json"),
        patch.object(FloatingWidget, "_work_area", return_value=WorkArea(0, 0, 430, 900)),
    ):
        config_manager.save_panel_width(550)
        widget = FloatingWidget()
        try:
            widget.expand_panel()
            assert widget.width() == widget.panel.width() == 414
            assert widget.height() == PANEL_HEIGHT
            assert widget.x() >= 8 and widget.x() + widget.width() <= 422
            assert config_manager.load_panel_width() == 550
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.parametrize("view", ["compact", "annual", "minute"])
def test_settings_open_inside_panel_without_changing_expanded_geometry(view):
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            if view != "compact":
                widget.expand_panel()
                widget.panel._set_activity_view(view)
            geometry = widget.geometry()
            widget.open_settings()
            APP.processEvents()
            settings = widget._settings_window

            # 不只检查置顶标志：设置必须是面板子控件，不能再生成独立原生窗口。
            assert not settings.isWindow()
            assert settings.window() is widget
            assert settings not in APP.topLevelWidgets()
            assert widget.panel.content_stack.currentWidget() is settings
            assert widget.panel.header.isVisible()
            back = widget.panel.settings_back_button
            back_center = back.mapTo(widget.panel.header_row, back.rect().center())
            assert abs(back_center.y() - widget.panel.header_row.rect().center().y()) <= 1
            assert back_center.x() < widget.panel.header.width() // 2
            assert settings.isVisible()
            assert widget._expanded
            assert widget.ball.isHidden()
            assert widget.windowFlags() & Qt.WindowType.WindowStaysOnTopHint
            if view != "compact":
                assert widget.geometry() == geometry

            for index in range(settings.tabs.count()):
                settings.tabs.setCurrentIndex(index)
                APP.processEvents()
                assert isinstance(settings.tabs.widget(index), QScrollArea)
                assert widget.rect().contains(settings.mapTo(widget, settings.rect().bottomRight()))
        finally:
            widget._closed = True
            widget.hide()


def test_settings_return_to_panel_and_keep_drafts_after_collapse():
    values = {**config_manager.all_config(), "ACTIVE_PROVIDER": "deepseek"}
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            settings = widget._settings_window
            settings._provider_widgets["AUTH"].setText("draft-token")

            widget.collapse_panel()
            APP.processEvents()
            assert not settings.isVisible()
            widget.expand_panel()
            APP.processEvents()
            assert settings.isVisible()

            widget.panel.settings_back_button.click()
            assert not settings.isVisible()
            assert widget._expanded
            assert widget.panel.content_stack.currentIndex() == 0
            widget.open_settings()
            assert widget._settings_window is settings
            assert settings.isVisible()
            assert settings._provider_widgets["AUTH"].text() == "draft-token"

            panel = widget.panel
            panel._open_local_analytics()
            analytics = panel._local_analytics_dialog
            widget.open_settings()
            settings.open_section("appearance")
            assert panel.settings_page_title.text() == "外观"
            panel.settings_back_button.click()
            assert settings.home.isVisible()
            assert panel.settings_page_title.text() == "设置"
            panel.settings_back_button.click()
            assert panel.content_stack.currentWidget() is analytics
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.parametrize("auto_collapse", [True, False])
def test_settings_deactivation_follows_panel_preference(auto_collapse):
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            settings = widget._settings_window
            QTest.keyClicks(settings._provider_widgets["AUTH"], "synthetic-focus-token")
            assert settings._save_timer.isActive()
            values = {
                **config_manager.all_config(),
                "PANEL_AUTO_COLLAPSE_ON_DEACTIVATE": auto_collapse,
            }
            with (
                patch("ui.qt_widget.config_manager.get", side_effect=values.get),
                patch.object(widget, "isActiveWindow", return_value=False),
                patch("ui.qt_widget.QApplication.activeModalWidget", return_value=None),
                patch("ui.qt_widget.QApplication.activePopupWidget", return_value=None),
            ):
                widget._collapse_after_deactivation()

            assert widget._expanded is (not auto_collapse)
            assert widget.ball.isVisible() is auto_collapse
            assert settings.isVisible() is (not auto_collapse)
            if auto_collapse:
                assert config_manager.get("DEEPSEEK_AUTH") == "synthetic-focus-token"
                assert not settings._save_timer.isActive()
                assert widget.panel.content_stack.currentIndex() == 0
                widget.expand_panel()
                assert widget.panel.isVisible()
                assert widget.panel.provider_manage_button.isVisible()
                assert widget.panel.provider_quick_combo.isHidden()
                assert settings.isHidden()
                assert widget.panel.content_stack.currentIndex() == 0
            else:
                assert config_manager.get("DEEPSEEK_AUTH") == ""
                assert widget.panel.content_stack.currentWidget() is settings
        finally:
            widget._closed = True
            widget.hide()


def test_browser_credential_acquisition_keeps_settings_open_on_deactivation():
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            settings = widget._settings_window
            settings._cookie_acquire_worker = Mock()
            with (
                patch("ui.qt_widget.config_manager.get", return_value=True),
                patch.object(widget, "isActiveWindow", return_value=False),
                patch("ui.qt_widget.QApplication.activeModalWidget", return_value=None),
                patch("ui.qt_widget.QApplication.activePopupWidget", return_value=None),
            ):
                widget._collapse_after_deactivation()

            assert widget._expanded
            assert settings.isVisible()
        finally:
            if widget._settings_window is not None:
                widget._settings_window._cookie_acquire_worker = None
            widget._closed = True
            widget.hide()


@pytest.mark.parametrize(
    ("button_name", "expected_url"),
    (
        ("deepseek_offpeak_source_button", _deepseek_2026_holiday_notice_url()),
        ("project_homepage_button", "https://github.com/zensoku142/TokenMeter"),
    ),
)
def test_settings_external_links_keep_panel_open(button_name, expected_url):
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            settings = widget._settings_window
            settings.provider_combo.setCurrentIndex(settings.provider_combo.findData("deepseek"))
            settings.deepseek_peak_pricing_enabled.setChecked(True)
            with patch("ui.qt_settings.QDesktopServices.openUrl", return_value=True) as open_url:
                getattr(settings, button_name).click()
            assert open_url.call_args.args[0].toString() == expected_url
            assert settings.deactivation_is_protected()

            with (
                patch("ui.qt_widget.config_manager.get", return_value=True),
                patch.object(widget, "isActiveWindow", return_value=False),
                patch("ui.qt_widget.QApplication.activeModalWidget", return_value=None),
                patch("ui.qt_widget.QApplication.activePopupWidget", return_value=None),
            ):
                widget._collapse_after_deactivation()

            assert widget._expanded
            assert settings.isVisible()
            settings.finish_external_navigation()
            assert not settings.deactivation_is_protected()
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.skipif(APP.platformName() != "windows", reason="Requires native Windows focus handling")
@pytest.mark.parametrize("modal", [False, True])
def test_settings_activation_ignores_child_dialog_but_not_other_windows(modal):
    values = {**config_manager.all_config(), "PANEL_AUTO_COLLAPSE_ON_DEACTIVATE": True}
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.get", side_effect=values.get),
    ):
        widget = FloatingWidget()
        widget.open_settings()
        settings = widget._settings_window
        other = QDialog(settings) if modal else QWidget()
        if modal:
            other.setModal(True)
        try:
            APP.processEvents()
            other.show()
            other.activateWindow()
            assert QTest.qWaitForWindowActive(other, 1000)
            APP.processEvents()

            assert widget._expanded is modal
            assert settings.isVisible() is modal
            if not modal:
                assert widget.panel.content_stack.currentIndex() == 0
        finally:
            other.close()
            widget._closed = True
            widget.hide()


@pytest.mark.skipif(APP.platformName() != "windows", reason="Requires native Windows focus handling")
def test_provider_delete_confirmation_keeps_settings_open_when_cancelled():
    from PySide6.QtCore import QTimer

    config_manager.save_config({"ACTIVE_PROVIDER": "deepseek", "DEEPSEEK_API_KEY": "synthetic"})
    with patch.object(FloatingWidget, "refresh"), patch("ui.provider_picker.configured_provider_ids", return_value=["deepseek"]):
        widget = FloatingWidget()
        widget.open_settings()
        picker = widget._settings_window.provider_combo
        seen = []

        def cancel_dialog():
            dialog = APP.activeModalWidget()
            seen.append(isinstance(dialog, QMessageBox))
            if isinstance(dialog, QMessageBox):
                dialog.done(QMessageBox.StandardButton.No)

        try:
            assert QTest.qWaitForWindowActive(widget, 1000)
            picker.showPopup()
            APP.processEvents()
            QTimer.singleShot(100, cancel_dialog)
            QTest.mouseClick(picker.remove_buttons["deepseek"], Qt.MouseButton.LeftButton)
            APP.processEvents()
            assert seen == [True]
            assert widget._expanded
            assert widget._settings_window.isVisible()
            assert config_manager.get("DEEPSEEK_API_KEY") == "synthetic"
        finally:
            widget._closed = True
            widget.hide()


def test_closing_widget_also_hides_embedded_settings():
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.save_widget_position"),
        patch.object(APP, "quit") as quit_app,
    ):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            settings = widget._settings_window
            widget.close()

            assert not settings.isVisible()
            quit_app.assert_called_once()
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.skipif(APP.platformName() != "windows", reason="Requires native Windows focus handling")
def test_settings_provider_dropdown_keeps_panel_open():
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            combo = widget._settings_window.provider_combo
            # Windows 激活是异步的；先达到用户可操作状态，避免迟到的激活事件关闭测试弹层。
            assert QTest.qWaitForWindowActive(widget, 1000)
            combo.showPopup()
            APP.processEvents()
            assert QApplication.activePopupWidget() is not None
            assert widget._expanded
            combo.hidePopup()
            APP.processEvents()
            assert widget._settings_window.isVisible()
        finally:
            widget._closed = True
            widget.hide()


def test_compact_ball_uses_smaller_size_and_keeps_free_drag_position():
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.load_widget_size", return_value=None),
    ):
        widget = FloatingWidget()
        widget.move(420, 260)

        with (
            patch.object(widget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)),
            patch("ui.qt_widget.config_manager.save_widget_position") as save_position,
        ):
            widget._clamp_to_work_area()

        assert (widget.width(), widget.height()) == (88, 88)
        assert (widget.ball.width(), widget.ball.height()) == (88, 88)
        assert (widget.x(), widget.y()) == (420, 260)
        save_position.assert_called_once_with(420, 260)
        widget._closed = True
        widget.hide()


def test_ball_wheel_resize_emits_vertical_steps_and_keeps_corner_drag_behavior():
    ball = FloatingUsageBall(88)
    ball.show()
    APP.processEvents()
    pressed: list[QPoint] = []
    dragged: list[QPoint] = []
    released: list[QPoint] = []
    resize_steps: list[int] = []
    ball.pressed.connect(pressed.append)
    ball.dragged.connect(dragged.append)
    ball.released.connect(released.append)
    ball.resize_requested.connect(resize_steps.append)

    def mouse_event(local: QPoint, global_point: QPoint, event_type: str) -> Mock:
        event = Mock()
        event.button.return_value = (
            Qt.MouseButton.LeftButton
            if event_type in {"press", "release"}
            else Qt.MouseButton.NoButton
        )
        event.buttons.return_value = (
            Qt.MouseButton.LeftButton
            if event_type in {"press", "move"}
            else Qt.MouseButton.NoButton
        )
        event.position.return_value = QPointF(local)
        event.globalPosition.return_value = QPointF(global_point)
        return event

    for delta in (60, 60, -240):
        wheel_event = Mock()
        wheel_event.angleDelta.return_value = QPoint(0, delta)
        ball.wheelEvent(wheel_event)
        wheel_event.accept.assert_called_once_with()
    assert resize_steps == [1, -2]

    horizontal_event = Mock()
    horizontal_event.angleDelta.return_value = QPoint(120, 0)
    ball.wheelEvent(horizontal_event)
    horizontal_event.ignore.assert_called_once_with()
    assert resize_steps == [1, -2]

    former_handle = QPoint(68, 68)
    origin = QPoint(600, 400)
    ball.mousePressEvent(mouse_event(former_handle, origin, "press"))
    ball.mouseMoveEvent(
        mouse_event(former_handle, origin + QPoint(20, 20), "move")
    )
    ball.mouseReleaseEvent(
        mouse_event(former_handle, origin + QPoint(20, 20), "release")
    )

    assert pressed == [origin]
    assert dragged == [origin + QPoint(20, 20)]
    assert released == [origin + QPoint(20, 20)]
    ball.close()


def test_ball_wheel_resize_clamps_size_and_window_to_work_area():
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.load_widget_size", return_value=None),
    ):
        widget = FloatingWidget()
    work = WorkArea(0, 0, 300, 220)
    widget.move(204, 124)

    with (
        patch.object(widget, "_work_area", return_value=work),
        patch("ui.qt_widget.config_manager.save_widget_position") as save_position,
        patch("ui.qt_widget.config_manager.save_widget_size") as save_size,
    ):
        widget.ball.resize_requested.emit(1)
        assert (widget.width(), widget.height()) == (92, 92)
        assert (widget.ball.width(), widget.ball.height()) == (92, 92)
        assert (widget.x(), widget.y()) == (200, 120)

        widget.ball.resize_requested.emit(20)
        assert (widget.width(), widget.height()) == (124, 124)
        assert (widget.ball.width(), widget.ball.height()) == (124, 124)
        assert (widget.x(), widget.y()) == (168, 88)

        widget.ball.resize_requested.emit(-20)
        assert (widget.width(), widget.height()) == (72, 72)
        assert (widget.ball.width(), widget.ball.height()) == (72, 72)
        assert (widget.x(), widget.y()) == (194, 114)

        assert widget._ball_size_save_timer.isActive()
        widget._ball_size_save_timer.stop()
        widget._save_ball_size()
        save_position.assert_called_once_with(194, 114)
        save_size.assert_called_once_with(72)

        widget.ball.resize_requested.emit(-1)
        assert not widget._ball_size_save_timer.isActive()

    widget._closed = True
    widget.hide()


def test_compact_ball_restores_saved_resize_state():
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.load_widget_size", return_value=104),
    ):
        widget = FloatingWidget()

    assert (widget.width(), widget.height()) == (104, 104)
    assert (widget.ball.width(), widget.ball.height()) == (104, 104)
    widget._closed = True
    widget.hide()


@pytest.mark.parametrize("active_child", ["activeModalWidget", "activePopupWidget"])
def test_deactivation_collapses_panel_but_ignores_active_dialogs(active_child):
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        widget.expand_panel()

        with patch("ui.qt_widget.config_manager.get", return_value=True):
            with (
                patch.object(widget, "isActiveWindow", return_value=False),
                patch(f"ui.qt_widget.QApplication.{active_child}", return_value=Mock()),
            ):
                widget._collapse_after_deactivation()
            assert widget._expanded

            widget._drag_started = True
            with patch.object(widget, "isActiveWindow", return_value=False):
                widget._collapse_after_deactivation()
            assert widget._expanded
            widget._drag_started = False

            with (
                patch.object(widget, "isActiveWindow", return_value=True),
                patch("ui.qt_widget.QApplication.activeModalWidget", return_value=None),
                patch("ui.qt_widget.QApplication.activePopupWidget", return_value=None),
            ):
                widget._collapse_after_deactivation()
            assert widget._expanded

            with (
                patch.object(widget, "isActiveWindow", return_value=False),
                patch("ui.qt_widget.QApplication.activeModalWidget", return_value=None),
                patch("ui.qt_widget.QApplication.activePopupWidget", return_value=None),
            ):
                widget._collapse_after_deactivation()
        assert not widget._expanded
        assert widget.ball.isVisible()
        widget._settings_window = None
        widget._closed = True
        widget.hide()


def test_expanded_panel_preserves_transparent_rounded_bottom_corners():
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget.expand_panel()
        APP.processEvents()
        image = widget.grab().toImage()
        right = image.width() - 1
        bottom = image.height() - 1

        assert image.pixelColor(0, bottom).alpha() == 0
        assert image.pixelColor(right, bottom).alpha() == 0
        widget._closed = True
        widget.hide()


def test_deactivation_keeps_panel_expanded_when_auto_collapse_is_disabled():
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        widget.expand_panel()

        with (
            patch("ui.qt_widget.config_manager.get", return_value=False),
            patch.object(widget, "isActiveWindow", return_value=False),
            patch.object(widget, "_has_settings_child", return_value=False),
        ):
            widget._collapse_after_deactivation()

        assert widget._expanded
        widget._closed = True
        widget.hide()


def test_escape_returns_from_settings_before_collapsing_panel():
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget.open_settings()
        settings = widget._settings_window
        APP.processEvents()

        QTest.keyClick(settings, Qt.Key.Key_Escape)
        assert settings.isHidden()
        assert widget._expanded
        assert widget.panel.content_stack.currentIndex() == 0

        widget.keyPressEvent(
            QKeyEvent(
                QEvent.Type.KeyPress,
                Qt.Key.Key_Escape,
                Qt.KeyboardModifier.NoModifier,
            )
        )
        assert not widget._expanded
        assert widget.ball.isVisible()
        widget._closed = True
        widget.hide()


def test_edge_snap_uses_one_eased_animation_and_delayed_hide():
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        widget.move(12, 200)
        with patch.object(widget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)):
            assert widget._try_edge_snap()
            assert widget._edge_direction == "left"
            assert widget._edge_animation.duration() == 180
            assert widget._edge_hide_timer.isActive()

            widget._expanded = True
            widget._edge_animation.stop()
            before = widget.pos()
            widget._do_edge_hide()
            assert widget.pos() == before

        widget._closed = True
        widget.hide()


@pytest.mark.parametrize(
    ("size", "visible_extent"),
    ((72, 12), (88, 14), (96, 15), (104, 16), (124, 16)),
)
@pytest.mark.parametrize("direction", ("left", "right"))
def test_edge_hide_uses_size_aware_visible_extent_without_fading(
    size: int, visible_extent: int, direction: str
) -> None:
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch("ui.qt_widget.config_manager.load_widget_size", return_value=size),
    ):
        widget = FloatingWidget()
    work = WorkArea(0, 0, 1920, 1080)
    start_x = 0 if direction == "left" else work.right - size
    hidden_x = (
        work.left - size + visible_extent
        if direction == "left"
        else work.right - visible_extent
    )
    widget.move(start_x, 200)
    widget._edge_snapped = True
    widget._edge_direction = direction

    with patch.object(widget, "_work_area", return_value=work):
        widget._do_edge_hide()

        assert widget._edge_hidden is True
        assert widget._edge_visible_extent() == visible_extent
        assert widget._edge_reveal_extent() == 40
        assert widget._edge_animation.endValue() == QPoint(hidden_x, 200)
        assert widget.windowOpacity() == pytest.approx(1.0)

        widget._edge_restore()
        assert widget._edge_hidden is False
        assert widget.windowOpacity() == pytest.approx(1.0)

    widget._closed = True
    widget.hide()

def test_edge_snap_accepts_ball_that_already_overlaps_screen_edge():
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        with patch.object(widget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)):
            # 模拟按住球体中间拖到边缘：窗口左上角会越过边缘，但球本体已经接触屏幕边界。
            widget.move(-48, 200)
            assert widget._try_edge_snap()
            assert widget._edge_direction == "left"

            widget._edge_unsnap()
            widget.move(1872, 200)
            assert widget._try_edge_snap()
            assert widget._edge_direction == "right"

        widget._closed = True
        widget.hide()


def test_edge_unsnap_clears_hover_state_before_next_snap():
    with patch("ui.qt_widget.TokenData.fetch", return_value=sample_data()):
        widget = FloatingWidget()
        widget.move(12, 200)
        with patch.object(widget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)):
            assert widget._try_edge_snap()
            widget._edge_hovering = True

            widget._edge_unsnap()
            assert widget._edge_hovering is False
            assert widget.windowOpacity() == pytest.approx(1.0)

            widget.move(12, 200)
            assert widget._try_edge_snap()
            widget._do_edge_hide()
            assert widget._edge_hidden is True

        widget._closed = True
        widget.hide()


def _pill_widget(monkeypatch) -> FloatingWidget:
    monkeypatch.setattr(config_manager, "save_widget_position", lambda _x, _y: None)
    config_manager.save_config({"FLOATING_STYLE": "pill"})
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        return FloatingWidget()


def test_pill_style_replaces_ball_and_expands_from_its_anchor(monkeypatch):
    widget = _pill_widget(monkeypatch)
    try:
        assert isinstance(widget.ball, FloatingUsagePill)
        width = widget.ball.reading_width()
        assert width <= PILL_WIDTH and widget.size() == QSize(width, PILL_HEIGHT)
        assert widget.mask().boundingRect() == widget.rect()
        with (
            patch.object(widget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)),
            patch("ui.qt_widget.FloatingWidget.refresh"),
        ):
            # 左半屏：面板左上角对齐胶囊左上角，收起后回到原位。
            widget.move(100, 200)
            widget.expand_panel()
            assert widget.pos() == QPoint(100, 200)
            widget.collapse_panel()
            assert widget.geometry() == QRect(100, 200, width, PILL_HEIGHT)
            # 右半屏：面板右边缘对齐胶囊右边缘。
            right = 1920 - 8
            widget.move(right - width, 200)
            widget.expand_panel()
            assert widget.x() + widget.width() == right
            widget.collapse_panel()
            assert widget.geometry() == QRect(right - width, 200, width, PILL_HEIGHT)
        # 胶囊尺寸固定，滚轮不改变大小。
        event = QWheelEvent(
            QPointF(10, 10), QPointF(widget.mapToGlobal(QPoint(10, 10))), QPoint(), QPoint(0, 120),
            Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier, Qt.ScrollPhase.NoScrollPhase, False,
        )
        QApplication.sendEvent(widget.ball, event)
        assert widget.size() == QSize(width, PILL_HEIGHT)
    finally:
        widget._closed = True
        widget.hide()


@pytest.mark.parametrize("direction", ("left", "right"))
def test_pill_edge_snap_and_hide_use_pill_width(monkeypatch, direction):
    widget = _pill_widget(monkeypatch)
    width = widget.ball.width()
    work = WorkArea(0, 0, 1920, 1080)
    try:
        with patch.object(widget, "_work_area", return_value=work):
            # 胶囊一端已经越过屏幕边缘，按整条胶囊判断吸附。
            widget.move(-30 if direction == "left" else work.right - width + 30, 300)
            assert widget._try_edge_snap()
            assert widget._edge_direction == direction
            snapped_x = 0 if direction == "left" else work.right - width
            assert widget._edge_animation.endValue() == QPoint(snapped_x, 300)
            widget._edge_animation.stop()
            widget.move(snapped_x, 300)
            widget._do_edge_hide()
            assert widget._edge_visible_extent() == 12
            hidden_x = -width + 12 if direction == "left" else work.right - 12
            assert widget._edge_animation.endValue() == QPoint(hidden_x, 300)
            widget._edge_animation.stop()
            widget._edge_unsnap()
            assert widget.pos() == QPoint(snapped_x, 300)
    finally:
        widget._closed = True
        widget.hide()


def test_hidden_pill_keeps_visible_strip_when_reading_width_changes(monkeypatch):
    widget = _pill_widget(monkeypatch)
    work = WorkArea(0, 0, 1920, 1080)
    try:
        with patch.object(widget, "_work_area", return_value=work):
            widget.move(0, 300)
            assert widget._try_edge_snap()
            widget._edge_animation.stop()
            widget._do_edge_hide()
            widget._edge_animation.stop()
            widget.move(-widget.width() + widget._edge_visible_extent(), 300)
            widget.ball.set_quota_state(82, "14:30", "5 小时额度", reset_clock="14:30")
            widget.ball.reset_hint = "3小时后重置"
            widget._fit_compact_pill(widget.ball)
            assert widget._edge_hidden and widget._edge_snapped
            assert widget.width() == widget.ball.reading_width()
            assert widget.x() + widget.width() == work.left + widget._edge_visible_extent()
    finally:
        widget._closed = True
        widget.hide()


def test_switching_floating_style_swaps_compact_widget_and_keeps_readings(monkeypatch):
    monkeypatch.setattr(config_manager, "save_widget_position", lambda _x, _y: None)
    config_manager.save_config({"ACTIVE_PROVIDER": "codex"})
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
    try:
        widget._data = TokenData(
            status="ok", last_success_at=datetime.now(),
            per_provider=[PerProviderData("codex", "Codex")],
            quota_windows=[QuotaWindow("5h", "5 小时额度", 18, resets_at=datetime(2026, 12, 9, 14, 30), window_minutes=300)],
        )
        widget._apply_update()
        ball = widget.ball
        assert type(ball) is FloatingUsageBall
        config_manager.save_config({"FLOATING_STYLE": "pill"})
        widget._on_config_saved()
        assert isinstance(widget.ball, FloatingUsagePill)
        assert widget.size() == QSize(widget.ball.reading_width(), PILL_HEIGHT)
        assert widget.ball._quota_remaining == 82
        assert widget.ball._text_parts()[:2] == ("5小时", "82%")
        assert "重置" in widget.ball._text_parts()[2]
        # 展开时切换：面板不变，收起后换成新形态。
        widget.expand_panel()
        config_manager.save_config({"FLOATING_STYLE": "ball"})
        widget._on_config_saved()
        assert type(widget.ball) is FloatingUsageBall
        assert widget.ball.isHidden()
        assert widget.width() >= PANEL_MIN_WIDTH
        widget.collapse_panel()
        assert widget.size() == QSize(widget._compact_size(), widget._compact_size())
        assert widget.ball.isVisible()
        assert widget.ball._quota_remaining == 82
    finally:
        widget._closed = True
        widget.hide()


@pytest.mark.parametrize("language", ("zh-cn", "zh-tw", "en", "ja", "ko"))
def test_pill_keeps_readings_inside_its_bounds(language):
    from ui.i18n import configure_language, tr

    controller = configure_language(APP, language)
    try:
        cases = (
            (lambda pill: pill.set_quota_state(82, "14:30", "5 小时额度", reset_clock="14:30"), "82%", "14:30"),
            (lambda pill: pill.set_quota_state(None, "额度暂不可用", "周额度"), "--", tr("额度暂不可用")),
            (lambda pill: (pill.set_labels("今日使用", "余额"), pill.set_values("¥13.94", "¥1,128.64")),
             "¥13.94", f"{tr('余额')} ¥1,128.64"),
        )
        for apply, value, detail in cases:
            pill = FloatingUsagePill()
            apply(pill)
            drawn: list[tuple[QRectF, str]] = []
            with patch.object(FloatingUsagePill, "_draw_pill_text",
                              side_effect=lambda _p, _f, _c, rect, text: drawn.append((QRectF(rect), text))):
                pill.grab()
            texts = [text for _rect, text in drawn]
            assert value in texts and detail in texts
            rects = [rect for rect, _text in drawn]
            assert all(rect.left() >= 0 and rect.right() <= pill.width() - 14 for rect in rects)
            assert all(a.right() <= b.left() for a, b in zip(rects, rects[1:]))
    finally:
        controller.set_language("zh-cn")


@pytest.mark.parametrize(("remaining", "token"), ((82, "success"), (12, "warning"), (0, "danger")))
def test_pill_ring_respects_configured_warning_and_depleted_state(monkeypatch, remaining, token):
    monkeypatch.setitem(config_manager._config, "QUOTA_ALERT_THRESHOLD", 15)
    pill = FloatingUsagePill()
    pill.set_quota_state(remaining, "14:30", "5 小时额度", reset_clock="14:30")
    image = pill.grab().toImage()
    # 圆环从 12 点方向开始，顶端像素就是进度弧的颜色。
    sample = image.pixelColor(21, round(PILL_HEIGHT / 2 - 9))
    expected = QColor(getattr(current_theme(), token))
    assert abs(sample.red() - expected.red()) + abs(sample.green() - expected.green()) + abs(sample.blue() - expected.blue()) < 90


def test_settings_offers_pill_style():
    assert config_manager.validate_config({"FLOATING_STYLE": "pill"})["FLOATING_STYLE"] == "pill"
    settings = SettingsWindow()
    index = settings.floating_style_combo.findData("pill")
    assert index >= 0
    settings.floating_style_combo.setCurrentIndex(index)
    assert settings._values()["FLOATING_STYLE"] == "pill"
    assert settings.edge_hide_check.isEnabled()
    assert settings.ring_sources_widget.isHidden()


def test_settings_keep_unsaved_provider_drafts_when_switching():
    values = {
        "ACTIVE_PROVIDER": "deepseek",
        "REFRESH_INTERVAL": 60_000,
        "EDGE_HIDE_ENABLED": True,
        "DEEPSEEK_AUTH": "",
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()
        window._provider_widgets["AUTH"].setText("draft-token")
        mimo_index = next(
            index
            for index in range(window.provider_combo.count())
            if window.provider_combo.itemData(index) == "mimo"
        )
        window.provider_combo.setCurrentIndex(mimo_index)
        window.provider_combo.setCurrentIndex(0)
        assert window._provider_widgets["AUTH"].text() == "draft-token"
        assert window._provider_widgets["AUTH"].echoMode() == QLineEdit.EchoMode.Password
        window.close()


def test_settings_loads_and_persists_background_provider_selection():
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "deepseek",
        "BACKGROUND_PROVIDER_IDS": ["codex", "mimo"],
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()
        assert window.background_provider_checks["codex"].isChecked()
        assert window.background_provider_checks["mimo"].isChecked()
        assert not window.background_provider_checks["deepseek"].isChecked()

        window.background_provider_checks["mimo"].setChecked(False)
        assert window._values()["BACKGROUND_PROVIDER_IDS"] == ["codex"]
        window.close()


def test_settings_codex_home_uses_read_only_directory_picker(tmp_path):
    codex_home = tmp_path / ".codex"
    configured = str(codex_home / "auth.json")
    selected = str(tmp_path / "CodexData")
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "codex",
        "CODEX_HOME": configured,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch(
            "ui.qt_settings.QFileDialog.getExistingDirectory",
            return_value=selected,
        ) as choose_directory,
    ):
        window = SettingsWindow()
        editor = window._provider_widgets["HOME"]
        browse_button = window.findChild(QPushButton, "credentialDirectoryBrowseButton")
        default_button = window.findChild(QPushButton, "credentialDirectoryDefaultButton")

        assert isinstance(editor, QLineEdit)
        assert editor.isReadOnly()
        assert browse_button is not None
        assert default_button is not None
        assert editor.text() == str(codex_home)
        browse_button.click()
        assert editor.text() == selected
        assert window._values()["CODEX_HOME"] == selected
        choose_directory.assert_called_once_with(
            window,
            "选择Codex 目录（可选）",
            str(codex_home),
        )

        default_button.click()
        assert editor.text() == ""
        window.close()


def test_settings_cursor_global_storage_uses_existing_directory_field():
    configured = r"C:\Users\example\AppData\Roaming\Cursor\User\globalStorage"
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "cursor",
        "CURSOR_GLOBAL_STORAGE": configured,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()
        editor = window._provider_widgets["GLOBAL_STORAGE"]

        assert window.provider_combo.currentData() == "cursor"
        assert isinstance(editor, QLineEdit)
        assert editor.isReadOnly()
        assert editor.text() == configured
        assert window._values()["CURSOR_GLOBAL_STORAGE"] == configured
        assert window.findChild(QPushButton, "credentialDirectoryBrowseButton") is not None
        assert window.findChild(QPushButton, "credentialDirectoryDefaultButton") is not None
        window.close()


def test_connection_test_rejects_untrusted_base_without_starting_worker():
    values = {**config_manager.all_config(), "ACTIVE_PROVIDER": "deepseek"}
    original = config_manager.all_config()
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch(
            "ui.qt_settings.QMessageBox.question",
            return_value=QMessageBox.StandardButton.No,
        ) as question,
        patch("ui.qt_settings.ConnectionWorker") as worker,
    ):
        window = SettingsWindow()
        window._provider_widgets["BASE"].setText("https://untrusted.example")
        window._test_connection()

    question.assert_called_once()
    worker.assert_not_called()
    assert config_manager.all_config() == original
    window.close()


def test_connection_test_passes_read_only_snapshot_without_changing_global_config():
    values = {**config_manager.all_config(), "ACTIVE_PROVIDER": "deepseek"}
    original = config_manager.all_config()
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch(
            "ui.qt_settings.QMessageBox.question",
            return_value=QMessageBox.StandardButton.Yes,
        ),
        patch("ui.qt_settings.ConnectionWorker") as worker_cls,
    ):
        window = SettingsWindow()
        window._provider_widgets["AUTH"].setText("draft-auth")
        window._provider_widgets["BASE"].setText("https://untrusted.example")
        window._test_connection()

    snapshot = worker_cls.call_args.args[0]
    assert snapshot["DEEPSEEK_AUTH"] == "draft-auth"
    with pytest.raises(TypeError):
        snapshot["DEEPSEEK_AUTH"] = "changed"
    worker_cls.return_value.start.assert_called_once()
    assert config_manager.all_config() == original
    window.close()


def test_settings_shutdown_interrupts_and_waits_for_connection_worker():
    import threading
    import time

    started, interrupted = threading.Event(), threading.Event()

    def waiting_query(_config, *, should_stop=None):
        started.set()
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            if should_stop and should_stop():
                interrupted.set()
                break
            time.sleep(.005)
        return TokenData(status="error")

    window = SettingsWindow()
    with patch.object(TokenData, "test_connection", side_effect=waiting_query):
        window._test_connection()
        worker = window._worker
        try:
            assert started.wait(1)
            window.stop_connection_tasks()
            assert interrupted.is_set()
            assert not worker.isRunning()
        finally:
            worker.requestInterruption()
            worker.wait(4000)
    APP.processEvents()
    APP.sendPostedEvents(None, QEvent.Type.DeferredDelete)


def test_completed_connection_worker_is_released_after_delivering_result():
    from shiboken6 import isValid

    window = SettingsWindow()
    with patch.object(TokenData, "test_connection", return_value=TokenData(status="ok")):
        window._test_connection()
        worker = window._worker
        assert worker.wait(1000)
        APP.processEvents()
        APP.sendPostedEvents(None, QEvent.Type.DeferredDelete)
    assert window._worker is None
    assert not isValid(worker)
    assert window.connection_feedback.text() == "连接成功。"


@pytest.mark.parametrize("change", ["credential", "provider", "none"])
def test_connection_result_applies_only_to_inputs_that_were_tested(change):
    window = SettingsWindow()
    window.provider_combo.setCurrentIndex(window.provider_combo.findData("deepseek"))
    with patch("ui.qt_settings.ConnectionWorker.start"):
        window._test_connection()
    if change == "credential":
        window._provider_widgets["AUTH"].setText("new-draft-auth")
    elif change == "provider":
        window.provider_combo.setCurrentIndex(window.provider_combo.findData("cursor"))
    window._connection_result(TokenData(status="ok"))
    assert window.test_button.isEnabled()
    if change == "none":
        assert window.connection_feedback.text() == "连接成功。"
    else:
        assert "已变化" in window.connection_feedback.text()
        assert "连接成功" not in window.connection_feedback.text()


def test_settings_exposes_deepseek_peak_pricing_and_keeps_unsaved_times():
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "deepseek",
        "DEEPSEEK_PEAK_PRICING_ENABLED": True,
        "DEEPSEEK_PEAK_PERIOD_1_START": "09:00",
        "DEEPSEEK_PEAK_PERIOD_1_END": "12:00",
        "DEEPSEEK_PEAK_PERIOD_2_START": "14:00",
        "DEEPSEEK_PEAK_PERIOD_2_END": "18:00",
        "DEEPSEEK_PEAK_WEEKDAYS": [0, 1, 2, 3, 4],
        "DEEPSEEK_OFFPEAK_DATES": "2026-10-01..2026-10-07",
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()
        assert not window.deepseek_peak_pricing_card.isHidden()
        assert window.deepseek_peak_period_1_start.isEnabled()
        assert window.deepseek_offpeak_dates.isEnabled()
        assert [check.isChecked() for check in window.deepseek_peak_weekday_checks] == [
            True, True, True, True, True, False, False
        ]
        window.deepseek_offpeak_start_date.setDate(QDate(2026, 12, 1))
        window.deepseek_offpeak_end_date.setDate(QDate(2026, 12, 3))
        window.deepseek_offpeak_add_button.click()
        window.deepseek_peak_period_1_start.setTime(QTime(8, 30))

        mimo_index = window.provider_combo.findData("mimo")
        window.provider_combo.setCurrentIndex(mimo_index)
        assert window.deepseek_peak_pricing_card.isHidden()
        window.provider_combo.setCurrentIndex(window.provider_combo.findData("deepseek"))
        assert not window.deepseek_peak_pricing_card.isHidden()
        assert window.deepseek_peak_period_1_start.time().toString("HH:mm") == "08:30"

        saved = window._values()
        assert saved["DEEPSEEK_PEAK_PRICING_ENABLED"] is True
        assert saved["DEEPSEEK_PEAK_PERIOD_1_START"] == "08:30"
        assert "2026-10-01..2026-10-07" in saved["DEEPSEEK_OFFPEAK_DATES"]
        assert "2026-12-01..2026-12-03" in saved["DEEPSEEK_OFFPEAK_DATES"]
        assert saved["DEEPSEEK_PEAK_WEEKDAYS"] == [0, 1, 2, 3, 4]
        window.deepseek_peak_pricing_enabled.setChecked(False)
        assert not window.deepseek_peak_period_1_start.isEnabled()
        assert not window.deepseek_offpeak_dates.isEnabled()
        assert window._values()["DEEPSEEK_PEAK_PRICING_ENABLED"] is False
        window.close()


def test_panel_badge_shows_peak_pricing_state():
    panel = MainPanel()
    tooltip = (
        "峰时 2× · 12:00 结束\n北京时间高峰时段：09:00–12:00、14:00–18:00\n"
        "高峰价适用所有计费项；本提示不参与账单计算。"
    )
    panel.set_pricing_state(True, True, "峰时 2× · 12:00 结束", tooltip)
    assert not panel.pricing_badge.isHidden()
    assert panel.pricing_badge.text() == "峰时 2× · 12:00 结束"
    assert panel.pricing_badge.property("pricingState") == "peak"
    assert panel.pricing_badge.toolTip() == tooltip

    panel.set_pricing_state(False)
    assert panel.pricing_badge.isHidden()
    panel.close()


def test_ball_peak_highlight_enhances_glow_without_pricing_text():
    ball = FloatingUsageBall(88)
    ball.set_values("¥4.31", "¥36.03")
    ball.show()
    APP.processEvents()
    normal_ring = ball.grab().toImage().pixelColor(ball.width() // 2, 2)

    ball.set_peak_highlight(True)
    APP.processEvents()
    peak_ring = ball.grab().toImage().pixelColor(ball.width() // 2, 2)

    assert peak_ring != normal_ring
    assert ball.toolTip() == ""
    assert ball.accessibleName() == ""
    assert (ball._today, ball._balance) == ("¥4.31", "¥36.03")
    assert (ball.width(), ball.height()) == (88, 88)
    ball.close()


def test_codex_water_ball_renders_quota_level_in_dark_and_light_themes(qtbot):
    controller = configure_theme(APP, "dark")
    ball = FloatingUsageBall(88)
    ball.set_quota_state(
        72,
        "2 天 8 小时后重置",
        "5 小时额度",
        reset_clock="14:30",
        secondary_remaining_percent=64,
        secondary_title="每周额度",
        secondary_reset_text="09-24 08:00",
    )
    ball.show()
    APP.processEvents()
    dark_image = ball.grab().toImage()
    dark_empty = dark_image.pixelColor(44, 15)
    dark_water = dark_image.pixelColor(44, 68)

    try:
        initial_phase = ball._wave_phase
        # CI 负载下定时器可能延后投递；等待实际帧推进，不能依赖固定 26ms 睡眠。
        qtbot.waitUntil(
            lambda: ball._wave_timer.interval() == 40 and ball._wave_phase != initial_phase,
            timeout=1000,
        )
        assert ball._wave_timer.isActive()
        assert ball._wave_timer.interval() == 40
        assert ball._wave_timer.timerType() == Qt.TimerType.PreciseTimer
        assert ball._wave_phase != initial_phase
        assert dark_water.blue() > dark_water.red()
        assert dark_water != dark_empty
        assert ball._quota_reset_text == "2天 8小时后重置"
        assert ball._quota_reset_clock == "14:30"
        assert ball._quota_secondary_remaining == 64
        assert ball.toolTip() == (
            "5 小时额度 · 剩余 72% · 14:30\n"
            "周额度 · 剩余 64% · 09-24 08:00"
        )
        assert ball.accessibleDescription() == "72% · 周额度 64%"

        controller.set_mode("light")
        APP.processEvents()
        light_image = ball.grab().toImage()
        light_empty = light_image.pixelColor(44, 15)
        light_water = light_image.pixelColor(44, 68)

        assert light_empty.lightness() > dark_empty.lightness()
        assert light_water.blue() > light_water.red()
        assert light_water != dark_water

        ball.set_quota_state(0, "即将重置", "周额度")
        APP.processEvents()
        empty_bottom = ball.grab().toImage().pixelColor(44, 68)
        assert empty_bottom != light_water
        assert not ball._wave_timer.isActive()
    finally:
        controller.set_mode("dark")
        ball.close()


def test_quota_value_recenters_when_reset_clock_is_hidden():
    ball = FloatingUsageBall(88)
    captured: list[tuple[QRectF, str]] = []

    def capture_text(_painter, rect, text, _color, _shadow):
        captured.append((QRectF(rect), text))

    with patch.object(FloatingUsageBall, "_paint_centered_text", side_effect=capture_text):
        ball.set_quota_state(0, "08-22 11:58", "周额度")
        ball.grab()
        single_line_center = captured[0][0].center().y()

        captured.clear()
        ball.set_quota_state(0, "11:58", "5 小时额度", reset_clock="11:58")
        ball.grab()
        two_line_center = captured[0][0].center().y()

    assert single_line_center == 60
    assert two_line_center == 53
    ball.close()


def test_weekly_quota_ring_direction_defaults_clockwise_and_can_reverse():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(
        75,
        "14:30",
        "5 小时额度",
        reset_clock="14:30",
        secondary_remaining_percent=64,
        secondary_title="每周额度",
    )

    assert ball._secondary_quota_span() > 0
    ball.set_secondary_quota_counterclockwise(True)
    assert ball._secondary_quota_span() < 0
    ball.set_secondary_quota_counterclockwise(False)
    assert ball._secondary_quota_span() > 0
    ball.close()


def test_codex_water_ball_uses_custom_accent_for_water_and_border():
    controller = configure_theme(APP, "dark")
    controller.set_appearance("dark", "#D14C2F", 100)
    ball = FloatingUsageBall(88)
    ball.set_quota_state(72, "2 天后重置", "周额度")
    ball.show()
    APP.processEvents()
    try:
        image = ball.grab().toImage()
        water = image.pixelColor(44, 68)
        border = image.pixelColor(44, 2)

        assert water.red() > water.blue()
        assert border.red() > border.blue()
    finally:
        controller.set_appearance("dark", DARK_THEME.accent, 100)
        ball.close()


def test_codex_water_ball_pointer_impulse_propagates_and_settles():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(50, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()

    pointer = QPointF(18, 70)
    ball.enterEvent(QEnterEvent(pointer, pointer, pointer))
    QTest.qWait(10)
    disturbed = ball._disturb_surface_from_pointer(QPointF(70, 70))
    initial_activity = ball._liquid_surface.activity
    peak_height = 0.0
    peak_trough = 0.0
    for _ in range(60):
        ball._liquid_surface.step(0.016)
        peak_height = max(peak_height, max(ball._liquid_surface.heights))
        peak_trough = min(peak_trough, min(ball._liquid_surface.heights))

    assert disturbed
    assert initial_activity > 0.02
    assert peak_height > 0.005
    assert peak_trough < -0.005

    ball.leaveEvent(QEvent(QEvent.Type.Leave))
    for _ in range(420):
        ball._liquid_surface.step(0.016)

    assert ball._liquid_surface.settled
    ball.close()


def test_codex_water_ball_pointer_speed_scales_the_surface_impulse():
    surface = LiquidSurfaceState()
    surface.disturb(6.5, 0.4, 1)
    slow_impulse = surface.activity
    surface.reset()
    surface.disturb(6.5, 5.0, 1)
    fast_impulse = surface.activity

    assert fast_impulse > slow_impulse * 8


def test_codex_water_ball_visual_split_has_trough_shoulders_and_rebound():
    surface = LiquidSurfaceState()
    surface.disturb(6.5, 5.0, 1)

    assert surface.node_count == 14
    assert surface.velocities[6] > 0
    assert surface.velocities[7] > 0
    assert surface.velocities[4] < 0
    assert surface.velocities[9] < surface.velocities[4]

    center_history = []
    for _ in range(90):
        surface.step(0.016)
        center_history.append((surface.heights[6] + surface.heights[7]) / 2)
    assert max(center_history) > 0.02
    assert min(center_history) < 0


def test_codex_water_ball_animation_timer_drops_to_idle_cadence_after_settling():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(83, "2 小时后重置")
    ball._liquid_surface.disturb(6.5, 2.5, 1)
    ball._ensure_animation()

    for _ in range(600):
        ball._advance_wave()
        if ball._wave_timer.interval() == 40:
            break

    assert ball._liquid_surface.settled
    assert ball._wave_timer.isActive()
    assert ball._wave_timer.interval() == 40
    ball.close()


def test_codex_water_ball_idle_wave_is_low_amplitude_and_blends_back_after_interaction():
    ball = FloatingUsageBall(124)
    rect = QRectF(8, 8, 104, 104)
    initial_offsets = ball._idle_surface_offsets(rect)

    peak_to_peak = max(initial_offsets) - min(initial_offsets)
    assert 3.5 < peak_to_peak < 5.2
    assert max(initial_offsets) != min(initial_offsets)
    assert sum(initial_offsets) == pytest.approx(0)
    for _ in range(200):
        ball._liquid_surface.step(0.05)
    offsets_after_ten_seconds = ball._idle_surface_offsets(rect)
    assert offsets_after_ten_seconds != initial_offsets
    assert max(offsets_after_ten_seconds) != min(offsets_after_ten_seconds)

    ball._liquid_surface.disturb(6.5, 5.0, 1)
    active_weight = ball._liquid_surface.idle_weight
    for _ in range(240):
        ball._liquid_surface.step(0.016)

    assert active_weight <= 0.28
    assert ball._liquid_surface.idle_weight > 0.9
    ball.close()


def test_codex_water_ball_idle_surface_wave_travels_horizontally_without_level_drift():
    ball = FloatingUsageBall(124)
    rect = QRectF(8, 8, 104, 104)
    first_offsets = ball._idle_surface_offsets(rect)
    first_peak = max(range(len(first_offsets)), key=first_offsets.__getitem__)

    ball._liquid_surface.idle_phase += 1.2
    next_offsets = ball._idle_surface_offsets(rect)
    next_peak = max(range(len(next_offsets)), key=next_offsets.__getitem__)

    assert next_offsets != first_offsets
    assert next_peak != first_peak
    assert sum(first_offsets) == pytest.approx(0)
    assert sum(next_offsets) == pytest.approx(0)
    ball.close()


def test_codex_water_ball_idle_flow_gets_stronger_as_quota_decreases():
    assert FloatingUsageBall._idle_flow_scale(0.10) > FloatingUsageBall._idle_flow_scale(0.50)
    assert FloatingUsageBall._idle_flow_scale(0.50) > FloatingUsageBall._idle_flow_scale(1.0)
    assert FloatingUsageBall._idle_flow_scale(0.33) == pytest.approx(2.005)
    # 接近空额度时优先保护真实液位，不能继续无限放大波浪。
    assert FloatingUsageBall._idle_flow_scale(0.01) < FloatingUsageBall._idle_flow_scale(0.10)
    assert FloatingUsageBall._idle_flow_scale(0) == 0


def test_codex_water_ball_idle_flow_gets_faster_as_quota_decreases():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(33, "2 小时后重置")

    assert FloatingUsageBall._idle_flow_speed(0.33) == pytest.approx(2.5075)
    assert ball._liquid_surface.idle_speed == pytest.approx(2.5075)

    initial_phase = ball._liquid_surface.idle_phase
    ball._liquid_surface.step(0.04)
    assert ball._liquid_surface.idle_phase - initial_phase == pytest.approx(0.1003)

    ball.set_quota_state(0, "即将重置")
    assert FloatingUsageBall._idle_flow_speed(0) == 0
    assert ball._liquid_surface.idle_speed == 0
    assert not ball._wave_timer.isActive()
    ball.close()


@pytest.mark.parametrize("remaining", [98, 100])
def test_codex_high_water_keeps_visible_travelling_surface_wave(remaining):
    ball = FloatingUsageBall(124)
    ball.set_quota_state(remaining, "2 小时后重置")
    inner = ball._liquid_inner_rect()
    ratio = remaining / 100
    surface_y = ball._visual_surface_y(inner, ratio)

    _, first_surface = ball._surface_paths(inner, surface_y, ratio)
    first_y = [first_surface.elementAt(index).y for index in range(first_surface.elementCount())]
    ball._liquid_surface.idle_phase += 1.2
    _, next_surface = ball._surface_paths(inner, surface_y, ratio)
    next_y = [next_surface.elementAt(index).y for index in range(next_surface.elementCount())]

    assert max(first_y) - min(first_y) > 0.35
    assert next_y != first_y
    ball.close()


def test_codex_high_water_observation_band_stays_narrow_and_monotonic():
    ball = FloatingUsageBall(124)
    inner = ball._liquid_inner_rect()
    surface_90 = ball._visual_surface_y(inner, 0.90)
    surface_98 = ball._visual_surface_y(inner, 0.98)
    surface_100 = ball._visual_surface_y(inner, 1.0)

    assert surface_90 > surface_98 > surface_100
    assert surface_100 - inner.top() == pytest.approx(7.0)
    ball.close()


def test_codex_water_ball_idle_does_not_inject_random_physics_motion():
    surface = LiquidSurfaceState()
    for _ in range(250):
        surface.step(0.04)

    assert surface.heights == pytest.approx([0] * surface.node_count)
    assert surface.velocities == pytest.approx([0] * surface.node_count)


def test_codex_water_ball_material_gets_darker_toward_the_bottom():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(83, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()
    image = ball.grab().toImage()

    top_water = image.pixelColor(22, 21)
    middle_water = image.pixelColor(22, 55)
    bottom_water = image.pixelColor(44, 78)

    assert top_water.blue() > top_water.red()
    assert top_water.lightness() > middle_water.lightness() > bottom_water.lightness()
    ball.close()


def test_codex_water_ball_vertical_drag_acceleration_compresses_and_rebounds():
    ball = FloatingUsageBall(88)
    ball._liquid_surface.add_drag_acceleration(0, 60)

    assert ball._liquid_surface.vertical_compression > 0
    center_velocity = ball._liquid_surface.velocities[ball._liquid_surface.node_count // 2]
    edge_velocity = ball._liquid_surface.velocities[0]
    assert center_velocity * edge_velocity < 0
    ball.close()


def test_codex_water_ball_drag_impulse_sloshes_water_and_then_settles():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(50, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()

    def drag_event(global_x: int, event_type: str) -> Mock:
        event = Mock()
        event.button.return_value = (
            Qt.MouseButton.LeftButton
            if event_type in {"press", "release"}
            else Qt.MouseButton.NoButton
        )
        event.buttons.return_value = (
            Qt.MouseButton.LeftButton
            if event_type in {"press", "move"}
            else Qt.MouseButton.NoButton
        )
        event.position.return_value = QPointF(44, 44)
        event.globalPosition.return_value = QPointF(global_x, 400)
        return event

    ball.mousePressEvent(drag_event(600, "press"))
    ball.mouseMoveEvent(drag_event(648, "move"))
    assert ball._liquid_surface.drag_tilt > 0.1
    for _ in range(8):
        ball._liquid_surface.step(0.016)
    assert ball._liquid_surface.heights[0] < ball._liquid_surface.heights[-1]
    rightward_edge_delta = (
        ball._liquid_surface.heights[-1] - ball._liquid_surface.heights[0]
    )

    ball.mouseMoveEvent(drag_event(560, "move"))
    assert ball._liquid_surface.drag_tilt < 0
    for _ in range(8):
        ball._liquid_surface.step(0.016)
    reversed_edge_delta = (
        ball._liquid_surface.heights[-1] - ball._liquid_surface.heights[0]
    )
    assert reversed_edge_delta < rightward_edge_delta

    ball.mouseReleaseEvent(drag_event(560, "release"))
    first_edge_delta = (
        ball._liquid_surface.heights[-1] - ball._liquid_surface.heights[0]
    )
    edge_deltas = []
    for _ in range(80):
        ball._liquid_surface.step(0.016)
        edge_deltas.append(
            ball._liquid_surface.heights[-1] - ball._liquid_surface.heights[0]
        )
    assert any(delta * first_edge_delta < 0 for delta in edge_deltas)

    for _ in range(220):
        ball._liquid_surface.step(0.016)
    assert ball._liquid_surface.activity < 0.025
    ball.close()


def test_codex_water_ball_surface_uses_smooth_cubic_curve():
    rect = QRectF(8, 8, 104, 104)
    offsets = [
        math.sin(index / 13 * math.tau) * 8
        for index in range(14)
    ]
    surface = FloatingUsageBall._smooth_surface_path(
        rect,
        60,
        offsets,
    )

    assert surface.elementCount() == 1 + (len(offsets) - 1) * 3
    assert any(
        surface.elementAt(index).type == QPainterPath.ElementType.CurveToElement
        for index in range(surface.elementCount())
    )


def test_codex_water_ball_pointer_only_disturbs_actual_water_region():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(10, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()

    air_start = QPointF(24, 30)
    ball.enterEvent(QEnterEvent(air_start, air_start, air_start))
    QTest.qWait(10)
    disturbed_air = ball._disturb_surface_from_pointer(QPointF(64, 30))
    ball._pointer_last_local = QPointF(28, 76)
    ball._pointer_clock.restart()
    QTest.qWait(10)
    disturbed_water = ball._disturb_surface_from_pointer(QPointF(60, 76))

    assert not disturbed_air
    assert disturbed_water
    assert ball._liquid_surface.activity > 0
    ball.close()


@pytest.mark.parametrize("remaining", [100, 50, 10])
def test_codex_water_ball_render_is_identical_at_wave_loop_boundary(remaining):
    ball = FloatingUsageBall(88)
    ball.set_quota_state(remaining, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()

    ball._wave_phase = 0
    first_frame = ball.grab().toImage()
    ball._wave_phase = math.tau
    last_frame = ball.grab().toImage()

    assert last_frame == first_frame
    ball.close()


def test_codex_full_quota_surface_reacts_and_uses_white_text_in_light_theme():
    controller = configure_theme(APP, "dark")
    ball = FloatingUsageBall(88)
    ball.set_quota_state(100, "5 天后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()
    first_frame = ball.grab().toImage()

    try:
        start = QPointF(18, 44)
        ball.enterEvent(QEnterEvent(start, start, start))
        QTest.qWait(10)
        assert ball._disturb_surface_from_pointer(QPointF(70, 44))
        for _ in range(12):
            ball._advance_wave()
        APP.processEvents()
        next_frame = ball.grab().toImage()

        assert next_frame != first_frame
        full_water = next_frame.pixelColor(44, 15)
        assert full_water.blue() > full_water.red()

        controller.set_mode("light")
        APP.processEvents()
        light_image = ball.grab().toImage()
        white_text_pixels = sum(
            1
            for y in range(28, 60)
            for x in range(12, 76)
            if light_image.pixelColor(x, y).lightness() > 225
        )
        assert white_text_pixels > 40
    finally:
        controller.set_mode("dark")
        ball.close()


def test_codex_water_ball_high_level_flow_weight_transitions_continuously():
    assert FloatingUsageBall._high_level_factor(0.80) == 0
    assert FloatingUsageBall._high_level_factor(0.90) == pytest.approx(0.5)
    assert 0.5 < FloatingUsageBall._high_level_factor(0.98) < 1
    assert FloatingUsageBall._high_level_factor(1.0) == 1


def test_codex_high_water_pointer_injects_internal_tail_flow_from_any_water_depth():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(98, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()

    start = QPointF(18, 48)
    ball.enterEvent(QEnterEvent(start, start, start))
    QTest.qWait(10)
    disturbed = ball._disturb_surface_from_pointer(QPointF(70, 48))
    initial_center = QPointF(ball._internal_flow_center)
    initial_strength = ball._internal_flow_strength

    assert disturbed
    assert initial_strength > 0.2
    assert ball._internal_flow_velocity.x() > 0
    for _ in range(30):
        ball._advance_internal_flow(0.016)
    assert ball._internal_flow_center.x() > initial_center.x()
    assert 0 < ball._internal_flow_strength < initial_strength

    ball.close()


@pytest.mark.parametrize("remaining", [98, 100])
def test_codex_high_water_keeps_visible_surface_idle_motion(remaining):
    ball = FloatingUsageBall(88)
    ball.set_quota_state(remaining, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._wave_timer.stop()
    first_frame = ball.grab().toImage()

    for _ in range(40):
        ball._advance_wave()
    APP.processEvents()
    next_frame = ball.grab().toImage()
    changed_surface_pixels = sum(
        1
        for y in range(4, 24)
        for x in range(8, 80)
        if first_frame.pixelColor(x, y) != next_frame.pixelColor(x, y)
    )

    assert changed_surface_pixels > 10
    ball.close()


def test_area_conserving_liquid_motion_is_enabled_only_for_codex():
    ball = FloatingUsageBall(88)
    ball.set_quota_state(50, "2 小时后重置")
    inner = ball._liquid_inner_rect()
    legacy_surface_y = ball._visual_surface_y(inner, 0.5)
    _, legacy_surface = ball._surface_paths(inner, legacy_surface_y, 0.5)

    ball.set_motion_provider("codex")
    _, codex_surface = ball._surface_paths(inner, legacy_surface_y, 0.5)
    assert ball.realistic_motion_enabled
    assert ball.begin_container_motion(QPointF(0, 0))
    assert codex_surface.elementCount() != legacy_surface.elementCount()

    ball.set_motion_provider("cursor")
    _, cursor_surface = ball._surface_paths(inner, legacy_surface_y, 0.5)
    assert not ball.realistic_motion_enabled
    assert not ball.begin_container_motion(QPointF(0, 0))
    assert cursor_surface.elementCount() == legacy_surface.elementCount()
    assert ball._codex_motion.settled
    ball.close()


def test_codex_circle_area_stays_equal_to_quota_across_tilts_and_small_waves():
    ball = FloatingUsageBall(88)
    ball.set_motion_provider("codex")
    inner = QRectF(8, 8, 104, 104)
    clip = QPainterPath()
    clip.addEllipse(inner)
    ball._liquid_surface.heights = [
        math.sin(index / 13 * math.tau) * 0.045 for index in range(14)
    ]

    def sampled_ratio(path: QPainterPath) -> float:
        water = 0
        circle = 0
        samples = 180
        for y_index in range(samples):
            y = inner.top() + inner.height() * (y_index + 0.5) / samples
            for x_index in range(samples):
                x = inner.left() + inner.width() * (x_index + 0.5) / samples
                point = QPointF(x, y)
                if not clip.contains(point):
                    continue
                circle += 1
                water += path.contains(point)
        return water / circle

    high_water_samples = []
    for ratio in (0.06, 0.5, 0.94, 1.0):
        for angle in (-math.radians(12), 0.0, math.radians(12)):
            ball._codex_motion.angle = angle
            water_path, _ = ball._codex_surface_paths(inner, ratio)
            actual = sampled_ratio(water_path)
            assert actual == pytest.approx(ratio, abs=0.008)
            if ratio == 0.94:
                high_water_samples.append(actual)
            if ratio == 1.0:
                assert clip.subtracted(water_path).isEmpty()

    assert max(high_water_samples) - min(high_water_samples) < 0.004
    ball.close()


def test_codex_motion_uses_acceleration_and_settles_after_constant_speed_stop():
    ball = FloatingUsageBall(88)
    ball.set_motion_provider("codex")
    ball.set_quota_state(94, "2 小时后重置")
    assert ball.begin_container_motion(QPointF(0, 0))

    accelerations = []
    angles = []
    for index in range(1, 41):
        assert ball.sample_container_motion(QPointF(index * 4, 0), 0.016)
        accelerations.append(abs(ball._container_acceleration.x()))
        angles.append(ball._codex_motion.angle)

    assert max(angles) > math.radians(0.5)
    assert abs(angles[-1]) < max(abs(angle) for angle in angles)
    assert accelerations[-1] < accelerations[0] * 0.08

    angle_before_stop = ball._codex_motion.angle
    assert ball.end_container_motion(QPointF(160, 0), 0.016)
    assert ball._codex_motion.external_acceleration_x < 0
    rebound_angles = []
    for _ in range(75):
        ball._codex_motion.step(0.016)
        rebound_angles.append(ball._codex_motion.angle)
    assert any(angle < angle_before_stop for angle in rebound_angles)
    assert abs(rebound_angles[-1]) < math.radians(0.2)
    assert ball._codex_motion.settled
    ball.close()


def test_codex_motion_reverses_without_exploding_and_respects_tilt_limit():
    motion = CodexLiquidMotion()
    motion.apply_container_acceleration(48)
    for _ in range(20):
        motion.step(0.016)
    positive_angle = motion.angle

    motion.apply_container_acceleration(-48)
    reversed_angles = []
    for _ in range(80):
        motion.step(0.016)
        reversed_angles.append(motion.angle)

    assert positive_angle > 0
    assert min(reversed_angles) < 0
    assert all(math.isfinite(angle) for angle in reversed_angles)
    assert max(abs(angle) for angle in reversed_angles) <= math.radians(12)

    motion.apply_container_acceleration(float("nan"))
    motion.step(10)
    assert math.isfinite(motion.angle)
    assert math.isfinite(motion.angular_velocity)


def test_codex_fixed_step_is_nearly_independent_of_render_interval():
    def simulate(frame_seconds: float) -> tuple[float, float]:
        motion = CodexLiquidMotion()
        motion.apply_container_acceleration(36)
        elapsed = 0.0
        while elapsed + frame_seconds <= 0.96 + 1e-9:
            motion.step(frame_seconds)
            elapsed += frame_seconds
        if elapsed < 0.96:
            motion.step(0.96 - elapsed)
        return motion.angle, motion.angular_velocity

    reference = simulate(0.008)
    for interval in (0.016, 0.024, 0.032):
        result = simulate(interval)
        assert result[0] == pytest.approx(reference[0], abs=math.radians(0.08))
        assert result[1] == pytest.approx(reference[1], abs=math.radians(0.5))


def test_codex_effective_gravity_and_drag_input_scale_with_ball_diameter():
    horizontal = CodexLiquidMotion()
    horizontal.apply_container_acceleration(3, 0)
    reduced_gravity = CodexLiquidMotion()
    reduced_gravity.apply_container_acceleration(3, 30)
    for _ in range(12):
        horizontal.step(0.016)
        reduced_gravity.step(0.016)
    assert reduced_gravity.angle > horizontal.angle > 0

    def first_sample(size: int) -> tuple[float, float]:
        ball = FloatingUsageBall(size)
        ball.set_motion_provider("codex")
        ball.set_quota_state(50, "2 小时后重置")
        ball.begin_container_motion(QPointF(0, 0))
        ball.sample_container_motion(QPointF(size * 0.3, 0), 0.04)
        result = (ball._container_acceleration.x(), ball._codex_motion.angle)
        ball.close()
        return result

    small = first_sample(88)
    large = first_sample(176)
    assert large[0] == pytest.approx(small[0])
    assert large[1] == pytest.approx(small[1])


def test_codex_zero_unknown_and_hidden_states_stop_motion_timer():
    ball = FloatingUsageBall(88)
    ball.set_motion_provider("codex")
    ball.set_quota_state(50, "2 小时后重置")
    ball.show()
    APP.processEvents()
    ball._codex_motion.apply_container_acceleration(36)
    ball._ensure_animation()
    assert ball._wave_timer.isActive()

    ball.hide()
    APP.processEvents()
    assert not ball._wave_timer.isActive()
    assert ball._codex_motion.settled

    ball.show()
    ball.set_quota_state(None, "额度暂不可用")
    assert not ball._wave_timer.isActive()
    assert ball._codex_motion.settled
    ball.set_quota_state(0, "即将重置")
    assert not ball._wave_timer.isActive()
    ball.close()


def test_floating_widget_reports_actual_window_positions_to_codex_motion():
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
    widget.move(420, 260)

    with (
        patch.object(widget.ball, "begin_container_motion") as begin_motion,
        patch.object(widget.ball, "sample_container_motion") as sample_motion,
        patch.object(widget.ball, "end_container_motion") as end_motion,
        patch.object(widget, "_try_edge_snap", return_value=False),
        patch.object(widget, "_clamp_to_work_area"),
    ):
        widget._start_drag(QPoint(600, 400), "ball")
        widget._move_drag(QPoint(640, 430))
        widget._end_drag(QPoint(640, 430))

    begin_motion.assert_called_once_with(QPointF(420, 260))
    sample_motion.assert_called_once_with(QPointF(460, 290))
    end_motion.assert_called_once_with(QPointF(460, 290))
    widget._closed = True
    widget.hide()


def test_settings_autosave_leaves_header_pin_preference_to_the_pin_button():
    values = {
        **config_manager.all_config(),
        "PANEL_AUTO_COLLAPSE_ON_DEACTIVATE": False,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    assert "PANEL_AUTO_COLLAPSE_ON_DEACTIVATE" not in window._values()
    window.close()


def test_settings_exposes_persisted_autostart_toggle():
    values = {
        **config_manager.all_config(),
        "AUTO_START_ENABLED": True,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    assert window.autostart_check.isChecked()
    assert window.autostart_check.text() == "开机后自动运行 TokenMeter"
    window.autostart_check.setChecked(False)
    assert window._values()["AUTO_START_ENABLED"] is False
    window.close()


def test_settings_applies_autostart_change_when_saving():
    values = {
        **config_manager.all_config(),
        "AUTO_START_ENABLED": False,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.data_dir_migration_error", return_value=""),
    ):
        window = SettingsWindow()
        window.autostart_check.setChecked(True)
        with (
            patch("ui.qt_settings.config_manager.get", return_value=False),
            patch(
                "ui.qt_settings.config_manager.validate_data_dir_target",
                return_value=config_manager.CONFIG_DIR.resolve(strict=False),
            ),
            patch("ui.qt_settings.config_manager.save_config") as save_config,
            patch("ui.qt_settings.sync_autostart") as sync_autostart,
        ):
            window._save()

    sync_autostart.assert_called_once_with(True)
    assert save_config.call_args.args[0]["AUTO_START_ENABLED"] is True
    window.close()


def test_settings_reconciles_autostart_when_preference_is_unchanged():
    values = {
        **config_manager.all_config(),
        "AUTO_START_ENABLED": True,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.data_dir_migration_error", return_value=""),
    ):
        window = SettingsWindow()
        with (
            patch("ui.qt_settings.config_manager.get", return_value=True),
            patch(
                "ui.qt_settings.config_manager.validate_data_dir_target",
                return_value=config_manager.CONFIG_DIR.resolve(strict=False),
            ),
            patch("ui.qt_settings.config_manager.save_config"),
            patch("ui.qt_settings.sync_autostart") as sync_autostart,
        ):
            window._save()

    sync_autostart.assert_called_once_with(True)
    window.close()


def test_settings_rolls_back_autostart_when_config_save_fails():
    values = {
        **config_manager.all_config(),
        "AUTO_START_ENABLED": False,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.data_dir_migration_error", return_value=""),
    ):
        window = SettingsWindow()
        window.autostart_check.setChecked(True)
        with (
            patch("ui.qt_settings.config_manager.get", return_value=False),
            patch(
                "ui.qt_settings.config_manager.validate_data_dir_target",
                return_value=config_manager.CONFIG_DIR.resolve(strict=False),
            ),
            patch("ui.qt_settings.config_manager.save_config", side_effect=OSError("failed")),
            patch("ui.qt_settings.sync_autostart") as sync_autostart,
        ):
            window._save()

    assert [call.args for call in sync_autostart.call_args_list] == [(True,), (False,)]
    assert "配置已回滚" in window.save_feedback.text()
    window.close()


def test_settings_exposes_minute_usage_retention_days():
    values = {
        **config_manager.all_config(),
        "MINUTE_USAGE_CHART_TYPE": "line",
        "MINUTE_USAGE_RETENTION_DAYS": 7,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    assert window.minute_usage_interval_minutes.value() == 5
    window.minute_usage_interval_minutes.setValue(15)
    assert window._values()["MINUTE_USAGE_INTERVAL_MINUTES"] == 15
    assert window.minute_usage_chart_type.currentData() == "line"
    window.minute_usage_chart_type.setCurrentIndex(
        window.minute_usage_chart_type.findData("bar")
    )
    assert window._values()["MINUTE_USAGE_CHART_TYPE"] == "bar"
    assert window.minute_usage_retention_days.value() == 7
    assert "2N 天" in window.minute_usage_retention_days.toolTip()
    window.minute_usage_retention_days.setValue(14)
    assert window._values()["MINUTE_USAGE_RETENTION_DAYS"] == 14
    window.close()


def test_settings_schedules_application_data_directory_change_after_save():
    values = config_manager.all_config()
    current = Path.cwd() / ".test-appdata" / "current"
    target = Path.cwd() / ".test-appdata" / "target"
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.data_dir_migration_error", return_value=""),
        patch.object(config_manager, "CONFIG_DIR", current),
    ):
        window = SettingsWindow()
        window._selected_data_dir = target
        window.data_dir_edit.setText(str(target))
        with (
            patch(
                "ui.qt_settings.config_manager.validate_data_dir_target",
                return_value=target.resolve(),
            ),
            patch("ui.qt_settings.config_manager.save_config"),
            patch("ui.qt_settings.config_manager.schedule_data_dir_change") as schedule,
            patch("ui.qt_settings.QMessageBox.information") as information,
        ):
            window._save()

    schedule.assert_called_once_with(target.resolve())
    information.assert_called_once()
    window.close()


def test_settings_theme_selector_emits_all_modes_immediately_and_cancel_does_not_rollback():
    values = {
        **config_manager.all_config(),
        "UI_THEME": "dark",
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    requested: list[str] = []
    window.theme_requested.connect(requested.append)
    assert [
        window.theme_combo.itemData(index)
        for index in range(window.theme_combo.count())
    ] == ["system", "light", "dark"]

    for mode in ("system", "light", "dark"):
        window.theme_combo.setCurrentIndex(window.theme_combo.findData(mode))
        assert requested[-1] == mode
        assert window._values()["UI_THEME"] == mode

    window.theme_combo.setCurrentIndex(window.theme_combo.findData("light"))
    emitted_before_cancel = list(requested)
    window.reject()

    assert window.theme_combo.currentData() == "light"
    assert requested == emitted_before_cancel
    assert "立即应用并保存" in window.theme_combo.toolTip()
    window.close()


def test_settings_accent_sync_updates_both_modes_and_saves_policy(tmp_path):
    values = config_manager.validate_config({
        **DEFAULT_CONFIG,
        "UI_LIGHT_ACCENT_COLOR": "#E88298",
        "UI_DARK_ACCENT_COLOR": "#FF55FF",
        "UI_LIGHT_PANEL_OPACITY": 80,
        "UI_DARK_PANEL_OPACITY": 95,
    })
    controller = configure_theme(
        APP, "dark", light_accent=values["UI_LIGHT_ACCENT_COLOR"],
        dark_accent=values["UI_DARK_ACCENT_COLOR"],
        light_panel_opacity=80, dark_panel_opacity=95, sync_accent=True,
    )
    config_path = tmp_path / "config.json"
    with (
        patch.object(config_manager, "_config", values),
        patch.object(config_manager, "CONFIG_PATH", config_path),
        patch.object(config_manager, "load_config", side_effect=config_manager.all_config),
        patch("ui.qt_widget.FloatingWidget.refresh"),
    ):
        widget = FloatingWidget()
        widget.open_settings()
        window = widget._settings_window
        try:
            assert window.sync_accent_check.isChecked()
            assert window.accent_color_edit.text() == "#E88298"
            window.accent_color_edit.setText("#3154A2")
            assert controller.appearance("light") == ("#3154A2", 80)
            assert controller.appearance("dark") == ("#3154A2", 95)
            window._commit_appearance()
            window.theme_combo.setCurrentIndex(window.theme_combo.findData("light"))
            assert window.accent_color_edit.text() == "#3154A2"
            window.sync_accent_check.click()
            window.accent_color_edit.setText("#E88298")
            window._commit_appearance()
            assert controller.appearance("dark") == ("#3154A2", 95)
            assert not json.loads(config_path.read_text())["UI_SYNC_ACCENT_COLOR"]
            window.sync_accent_check.click()
            assert controller.appearance("dark") == ("#E88298", 95)
            saved = json.loads(config_path.read_text())
            assert saved["UI_SYNC_ACCENT_COLOR"]
            assert saved["UI_LIGHT_ACCENT_COLOR"] == saved["UI_DARK_ACCENT_COLOR"] == "#E88298"
            with patch.object(config_manager, "save_ui_appearance", side_effect=OSError("disk full")):
                window.sync_accent_check.click()
            assert window.sync_accent_check.isChecked()
            assert controller.sync_accent
            assert window.save_feedback.property("tone") == "danger"
            window.reset_appearance_button.click()
            assert controller.appearance("light") == (LIGHT_THEME.accent, 100)
            assert controller.appearance("dark") == (LIGHT_THEME.accent, 95)
        finally:
            window._appearance_save_timer.stop()
            widget._closed = True
            widget.hide()
            widget.deleteLater()
            configure_theme(APP, "dark")


def test_settings_theme_palette_previews_saves_and_resets_current_resolved_theme():
    values = {
        **config_manager.all_config(),
        "UI_THEME": "dark",
        "UI_DARK_ACCENT_COLOR": "#3478F6",
        "UI_DARK_PANEL_OPACITY": 100,
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    previews: list[tuple[str, str, int]] = []
    saves: list[tuple[str, str, int]] = []
    window.appearance_preview_requested.connect(
        lambda theme, color, opacity: previews.append((theme, color, opacity))
    )
    window.appearance_requested.connect(
        lambda theme, color, opacity: saves.append((theme, color, opacity))
    )

    window.accent_color_edit.setText("#D14C2F")
    window.panel_opacity_slider.setValue(82)
    window._commit_appearance()

    assert previews[-1] == ("dark", "#D14C2F", 82)
    assert saves[-1] == ("dark", "#D14C2F", 82)
    assert window.panel_opacity_label.text() == "82%"

    window._reset_appearance()
    assert previews[-1] == ("dark", DARK_THEME.accent, 100)
    assert saves[-1] == ("dark", DARK_THEME.accent, 100)
    window.close()


@pytest.fixture
def custom_color_settings(tmp_path):
    original_colors = [QColorDialog.customColor(index) for index in range(QColorDialog.customCount())]
    with patch.object(config_manager, "CONFIG_PATH", tmp_path / "config.json"):
        window = SettingsWindow()
        try:
            yield window
        finally:
            window.close()
            # QColorDialog 色板是进程级状态，必须恢复以免污染其他 UI 用例。
            for index, color in enumerate(original_colors):
                QColorDialog.setCustomColor(index, color)


@pytest.mark.parametrize("finish", ["release", "close"])
def test_opacity_drag_previews_without_saving_until_release(autosave_settings, finish):
    window, _values, _saved, _refreshed = autosave_settings
    previews = Mock()
    saves = Mock()
    window.appearance_preview_requested.connect(previews)
    window.appearance_requested.connect(saves)
    window.panel_opacity_slider.setSliderDown(True)
    window.panel_opacity_slider.setValue(75)
    QTest.qWait(250)
    previews.assert_called_once()
    saves.assert_not_called()
    if finish == "release":
        window.panel_opacity_slider.setSliderDown(False)
    else:
        window.reject()
    saves.assert_called_once()
    assert saves.call_args.args[-1] == 75


@pytest.mark.parametrize("mode", ["light", "dark"])
def test_panel_background_renders_opacity_preview(mode):
    controller = configure_theme(APP, mode)
    panel = MainPanel()
    panel.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    panel.show()
    APP.processEvents()
    try:
        before = panel.grab().toImage().pixelColor(10, panel.height() // 2)
        controller.preview_appearance(mode, controller.tokens.accent, 70)
        APP.processEvents()
        after = panel.grab().toImage().pixelColor(10, panel.height() // 2)
        assert before.alpha() == 255
        assert after.alpha() == round(255 * 0.70)
    finally:
        controller.set_appearance(mode, controller.tokens.accent, 100)
        panel.close()
        controller.set_mode("dark")


@pytest.mark.parametrize(("mode", "default"), [("dark", 16), ("light", 12)])
def test_basic_panel_and_card_alpha_follow_the_native_capability(mode, default):
    controller = configure_theme(APP, mode)
    panel = MainPanel()
    panel.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    panel.show()
    APP.processEvents()
    try:
        panel.set_glass_blur(False, available=False)
        point = panel.main_card.mapTo(panel, QPoint(6, 30))
        for value in (default, 25, 0):
            controller.set_basic_transparency(mode, value)
            image = panel.grab().toImage()
            alpha = image.pixelColor(4, point.y()).alpha()
            assert alpha == round(255 * (100 - value) / 100)
            overlay = (148 if mode == "light" else 87) if value else 255
            assert image.pixelColor(point).alpha() == pytest.approx(alpha + (255 - alpha) * overlay / 255, abs=1)
            assert panel.windowOpacity() == 1.0
        controller.set_basic_transparency(mode, 19)
        panel.set_glass_blur(False, available=True)
        assert panel.grab().toImage().pixelColor(4, point.y()).alpha() == 255
        panel.set_glass_blur(True, available=True)
        assert panel.grab().toImage().pixelColor(4, panel.height() // 2).alpha() == 235
        panel.set_glass_blur(False, available=False)
        assert panel.grab().toImage().pixelColor(4, point.y()).alpha() == round(255 * 0.81)
    finally:
        panel.close()
        configure_theme(APP, "dark")


@pytest.mark.parametrize("accepted", [True, False])
def test_settings_custom_colors_survive_restart_even_when_dialog_is_cancelled(
    custom_color_settings, accepted
):
    window = custom_color_settings
    original_accent = window.accent_color_edit.text()
    expected = ["#FFFFFF"] * QColorDialog.customCount()
    expected[0] = "#D14C2F"
    expected[-1] = "#198754"
    appearances = []
    window.appearance_requested.connect(lambda *args: appearances.append(args))

    def add_colors(*_args):
        QColorDialog.setCustomColor(0, QColor(expected[0]))
        QColorDialog.setCustomColor(len(expected) - 1, QColor(expected[-1]))
        return QColor(expected[0]) if accepted else QColor()

    with patch.object(window, "_select_color", side_effect=add_colors):
        window._choose_accent_color()

    saved = json.loads(config_manager.CONFIG_PATH.read_text(encoding="utf-8"))
    assert saved["UI_CUSTOM_COLORS"] == expected
    assert window.accent_color_edit.text() == (expected[0] if accepted else original_accent)
    assert len(appearances) == int(accepted)
    window.close()

    # 模拟重启：清除 Qt 色板，仅从磁盘配置恢复，不借助之前的全局颜色缓存。
    for index in range(QColorDialog.customCount()):
        QColorDialog.setCustomColor(index, QColor("#FFFFFF"))
    config_manager._config = config_manager.validate_config(config_manager._load_public_config())
    reopened = SettingsWindow()

    def inspect_restored_colors(*_args):
        assert [
            QColorDialog.customColor(index).name().upper()
            for index in range(QColorDialog.customCount())
        ] == expected
        return QColor()

    try:
        with (
            patch.object(reopened, "_select_color", side_effect=inspect_restored_colors),
            patch.object(config_manager, "save_ui_custom_colors") as save_colors,
        ):
            reopened._choose_accent_color()
            save_colors.assert_not_called()
    finally:
        reopened.close()


def test_settings_custom_colors_unchanged_does_not_write_config(custom_color_settings):
    with patch.object(custom_color_settings, "_select_color", return_value=QColor()):
        custom_color_settings._choose_accent_color()
    assert not config_manager.CONFIG_PATH.exists()


def test_settings_custom_colors_save_failure_is_visible(custom_color_settings):
    def add_color(*_args):
        QColorDialog.setCustomColor(0, QColor("#D14C2F"))
        return QColor("#D14C2F")

    with (
        patch.object(custom_color_settings, "_select_color", side_effect=add_color),
        patch.object(config_manager, "save_ui_custom_colors", side_effect=OSError("disk full")),
    ):
        custom_color_settings._choose_accent_color()

    assert "自定义颜色保存失败" in custom_color_settings.save_feedback.text()
    assert custom_color_settings.save_feedback.property("tone") == "danger"
    assert custom_color_settings.accent_color_edit.text() == "#D14C2F"
    assert not config_manager.CONFIG_PATH.exists()


@pytest.mark.parametrize("color_setting", ["accent", "ring"])
@pytest.mark.parametrize("accepted", [True, False])
def test_settings_color_dialog_stays_above_panel_and_preserves_selection(
    tmp_path, color_setting, accepted
):
    from PySide6.QtCore import QTimer

    original_colors = [QColorDialog.customColor(index) for index in range(QColorDialog.customCount())]
    with (
        patch.object(FloatingWidget, "refresh"),
        patch.object(config_manager, "CONFIG_PATH", tmp_path / "config.json"),
    ):
        widget = FloatingWidget()
        widget.open_settings()
        settings = widget._settings_window
        if color_setting == "accent":
            settings.tabs.setCurrentIndex(2)
            edit = settings.accent_color_edit
            button = settings.accent_color_button
        else:
            settings.tabs.setCurrentIndex(3)
            settings.floating_style_combo.setCurrentIndex(
                settings.floating_style_combo.findData("light_ring")
            )
            settings.ring_follow_theme_check.setChecked(False)
            edit = settings.ring_color_edit
            button = settings.ring_color_button
        initial = edit.text()
        seen = {}

        def finish_dialog():
            dialog = APP.activeModalWidget()
            try:
                seen["is_color_dialog"] = isinstance(dialog, QColorDialog)
                seen["parent"] = dialog.parentWidget()
                handle = dialog.windowHandle()
                seen["transient_is_panel"] = bool(
                    handle and handle.transientParent() == widget.windowHandle()
                )
                seen["topmost"] = bool(dialog.windowFlags() & Qt.WindowType.WindowStaysOnTopHint)
                # 即使面板重新被唤出，对话框也必须保持在面板前面。
                widget.raise_()
                APP.processEvents()
                seen["order"] = _native_window_order(dialog, widget)
                if accepted:
                    dialog.setCurrentColor(QColor("#D14C2F"))
                button_box = dialog.findChild(QDialogButtonBox)
                action = (
                    QDialogButtonBox.StandardButton.Ok
                    if accepted else QDialogButtonBox.StandardButton.Cancel
                )
                QTest.mouseClick(button_box.button(action), Qt.MouseButton.LeftButton)
            except Exception as exc:
                seen["error"] = exc
            finally:
                if dialog is not None and dialog.isVisible():
                    dialog.reject()

        try:
            APP.processEvents()
            assert button.isVisible() and button.isEnabled()
            QTimer.singleShot(100, finish_dialog)
            button.click()
            assert "error" not in seen
            assert seen["is_color_dialog"]
            assert seen["parent"] is settings
            assert seen["transient_is_panel"]
            assert seen["topmost"]
            if seen["order"] is not None:
                assert seen["order"] == [0, 1]
            assert edit.text() == ("#D14C2F" if accepted else initial)
            if color_setting == "accent" and accepted:
                saved = json.loads(config_manager.CONFIG_PATH.read_text(encoding="utf-8"))
                assert saved[f"UI_{settings._resolved_theme.upper()}_ACCENT_COLOR"] == "#D14C2F"
            if color_setting == "ring":
                assert settings._save_pending is accepted
                assert settings._values()["FLOATING_RING_COLOR"] == edit.text()
                if accepted:
                    settings.on_saved = None
                    settings._auto_save()
                    assert config_manager.get("FLOATING_RING_COLOR") == "#D14C2F"
            assert widget._expanded and settings.isVisible()
        finally:
            widget._closed = True
            widget.hide()
            widget.deleteLater()
            for index, color in enumerate(original_colors):
                QColorDialog.setCustomColor(index, color)
            configure_theme(APP, "dark")


def test_standalone_settings_color_dialog_does_not_force_topmost(custom_color_settings):
    from PySide6.QtCore import QTimer

    window = custom_color_settings
    window.tabs.setCurrentIndex(2)
    window.show()
    APP.processEvents()
    original = window.accent_color_edit.text()
    seen = {}

    def cancel_dialog():
        dialog = APP.activeModalWidget()
        try:
            seen["topmost"] = bool(dialog.windowFlags() & Qt.WindowType.WindowStaysOnTopHint)
            seen["transient_is_settings"] = (
                dialog.windowHandle().transientParent() == window.windowHandle()
            )
            button_box = dialog.findChild(QDialogButtonBox)
            QTest.mouseClick(
                button_box.button(QDialogButtonBox.StandardButton.Cancel),
                Qt.MouseButton.LeftButton,
            )
        except Exception as exc:
            seen["error"] = exc
        finally:
            if dialog is not None and dialog.isVisible():
                dialog.reject()

    QTimer.singleShot(100, cancel_dialog)
    window.accent_color_button.click()
    assert "error" not in seen
    assert not seen["topmost"]
    assert seen["transient_is_settings"]
    assert window.accent_color_edit.text() == original


@pytest.mark.parametrize("mode", ["light", "dark"])
def test_settings_quota_threshold_has_room_for_complete_percentage(mode):
    controller = configure_theme(APP, mode)
    window = SettingsWindow()
    try:
        window.tabs.setCurrentIndex(5)
        window.show()
        APP.processEvents()
        spin = window.quota_alert_threshold
        editor = spin.lineEdit()
        option = QStyleOptionFrame()
        editor.initStyleOption(option)
        content = editor.style().subElementRect(QStyle.SubElement.SE_LineEditContents, option, editor)
        margins = editor.textMargins()
        # 检查真实编辑区域，防止按钮宽度和样式留白重复扣除后裁掉数字或百分号。
        available = content.width() - margins.left() - margins.right() - 4
        for value in (spin.minimum(), 10, spin.maximum()):
            spin.setValue(value)
            assert editor.fontMetrics().horizontalAdvance(spin.text()) <= available
    finally:
        window.close()
        controller.set_mode("dark")


def test_settings_value_inputs_ignore_wheel_until_explicitly_focused():
    with patch("ui.qt_settings.config_manager.load_config", return_value=DEFAULT_CONFIG.copy()):
        window = SettingsWindow()

    controls = (
        window.update_channel_combo,
        window.refresh_seconds,
        window.deepseek_peak_period_1_start,
        window.deepseek_offpeak_start_date,
    )
    window.setFocus()
    for control in controls:
        event = Mock()
        before = control.currentIndex() if hasattr(control, "currentIndex") else (
            control.time() if hasattr(control, "time") else (
                control.date() if hasattr(control, "date") else control.value()
            )
        )

        control.wheelEvent(event)

        after = control.currentIndex() if hasattr(control, "currentIndex") else (
            control.time() if hasattr(control, "time") else (
                control.date() if hasattr(control, "date") else control.value()
            )
        )
        assert control.focusPolicy() == Qt.FocusPolicy.StrongFocus
        assert after == before
        event.ignore.assert_called_once_with()
    window.close()


@pytest.mark.parametrize("mode", ["light", "dark"])
def test_settings_checked_box_renders_a_white_check(mode):
    controller = configure_theme(APP, mode)
    window = SettingsWindow()
    try:
        checkbox = window.deepseek_peak_pricing_enabled
        checkbox.setChecked(True)
        checkbox.resize(checkbox.sizeHint())
        checkbox.show()
        APP.processEvents()

        option = QStyleOptionButton()
        checkbox.initStyleOption(option)
        indicator = checkbox.style().subElementRect(
            QStyle.SubElement.SE_CheckBoxIndicator, option, checkbox
        )
        image = checkbox.grab().toImage()
        inner_colors = (
            image.pixelColor(x, y)
            for x in range(indicator.left() + 2, indicator.right() - 1)
            for y in range(indicator.top() + 2, indicator.bottom() - 1)
        )

        assert any(
            color.red() >= 245 and color.green() >= 245 and color.blue() >= 245
            for color in inner_colors
        )
    finally:
        window.close()
        controller.set_mode("dark")


def test_settings_groups_configuration_into_scrolling_pages_with_separate_pet_page():
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=config_manager.all_config()),
        patch("ui.qt_settings.config_manager.all_config", return_value=config_manager.all_config()),
    ):
        window = SettingsWindow()

    assert [window.tabs.tabText(index) for index in range(window.tabs.count())] == [
        "账户连接", "多账户", "外观", "悬浮与启动", "桌宠", "采集与统计", "数据存储", "更新与关于",
        "提醒规则", "设置",
    ]
    assert window.tabs.widget(0) is window.scroll_area
    for index, control in (
        (0, window.provider_combo),
        (2, window.theme_combo),
        (3, window.ball_size_hint),
        (3, window.quota_ring_counterclockwise_check),
        (4, window.vpet_check),
        (4, window.pet_version_label),
        (4, window.pet_channel_combo),
        (5, window.refresh_seconds),
        (0, window.deepseek_peak_pricing_card),
        (5, window.minute_usage_retention_days),
        (6, window.data_dir_edit),
        (6, window.language_combo),
        (7, window.update_card),
        (8, window.quota_alert_check),
        (9, window.home),
    ):
        assert isinstance(window.tabs.widget(index), QScrollArea)
        assert window.tabs.widget(index).isAncestorOf(control)
    assert not any(button.text() == "保存并生效" for button in window.findChildren(QPushButton))
    assert window.test_button.parent() is window.content
    assert window.ball_size_hint.text() == (
        "悬停在悬浮球上时，滚动鼠标滚轮即可调整大小。"
    )
    window.close()


@pytest.fixture
def autosave_settings():
    values = DEFAULT_CONFIG.copy()
    refreshed = Mock()

    def persist(changes):
        values.update(changes)
        return values.copy()

    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.get", side_effect=values.get),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.save_config", side_effect=persist) as saved,
        patch("ui.qt_settings.config_manager.validate_data_dir_target", return_value=config_manager.CONFIG_DIR),
    ):
        window = SettingsWindow(on_saved=refreshed)
        window.show()
        APP.processEvents()
        try:
            yield window, values, saved, refreshed
        finally:
            window._save_pending = False
            window._save_timer.stop()
            window._appearance_save_timer.stop()
            window.close()


def test_settings_autosave_ignores_loading_and_coalesces_user_input(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    assert not window._save_timer.isActive()
    editor = window._provider_widgets["AUTH"]
    editor.setFocus()
    QTest.keyClicks(editor, "synthetic-token")
    saved.assert_not_called()
    assert window._save_timer.isActive()
    QTest.qWait(750)

    saved.assert_called_once()
    refreshed.assert_called_once()
    assert values["DEEPSEEK_AUTH"] == "synthetic-token"
    assert window.save_feedback.text() == "已自动保存"


def test_settings_switch_autosaves_and_return_flushes_last_edit(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    window.tabs.setCurrentIndex(3)
    window.edge_hide_check.click()
    window.reject()

    saved.assert_called_once()
    refreshed.assert_called_once()
    assert values["EDGE_HIDE_ENABLED"] is False
    assert not window._save_timer.isActive()


def test_weekly_ring_direction_switch_autosaves(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    assert not window.quota_ring_counterclockwise_check.isChecked()

    window.quota_ring_counterclockwise_check.click()
    window.flush_pending_saves()

    assert values["QUOTA_WEEKLY_RING_COUNTERCLOCKWISE"] is True
    saved.assert_called_once()
    refreshed.assert_called_once()


def test_settings_vpet_switch_persists_without_changing_ball_preferences(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    with patch("ui.qt_settings.pet_extension.installed_manifest", return_value={"version": "0.1.0"}):
        window._refresh_pet_controls()
    assert window.pet_channel_combo.isEnabled()
    window.vpet_check.click()
    assert window.pet_channel_combo.isEnabled()
    window.flush_pending_saves()
    assert values["VPET_ENABLED"] is True
    assert values["EDGE_HIDE_ENABLED"] is True
    assert values["WIDGET_COMPACT_SIZE"] == 88
    saved.assert_called_once()
    refreshed.assert_called_once()


def test_settings_show_ball_with_pet_switch_autosaves_and_reloads(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    assert not window.vpet_show_ball_check.isChecked()
    assert window.tabs.widget(window._pet_tab_index).isAncestorOf(window.vpet_show_ball_check)
    window.vpet_show_ball_check.click()
    window.flush_pending_saves()

    assert values["VPET_SHOW_BALL"] is True
    assert values["VPET_ENABLED"] is False
    assert values["EDGE_HIDE_ENABLED"] is True
    assert values["WIDGET_COMPACT_SIZE"] == 88
    saved.assert_called_once()
    refreshed.assert_called_once()

    reloaded = SettingsWindow()
    try:
        assert reloaded.vpet_show_ball_check.isChecked()
        assert not reloaded._save_timer.isActive()
    finally:
        reloaded.close()


def test_pet_roles_are_managed_directly_without_preselected_counts(tmp_path):
    with (
        patch("ui.qt_settings.pet_extension.installed_manifest", return_value=None),
        patch("ui.qt_settings.pet_extension.removable_directories", return_value=[]),
    ):
        window = SettingsWindow()
        try:
            assert not window.vpet_check.isEnabled()
            assert window.pet_vpet_button.text() == "安装"
            assert window.pet_whale_button.text() == "安装"
            assert not window.pet_vpet_default_button.isEnabled()
            assert not window.pet_whale_default_button.isEnabled()
            assert not hasattr(window, "pet_extra_vpet_count")
            assert not hasattr(window, "pet_character_combo")
        finally:
            window.close()


def test_pet_update_channel_uses_latest_release_without_version_list(autosave_settings, tmp_path):
    window, values, _saved, _refreshed = autosave_settings
    release = PetReleaseInfo("0.4.0", {"version": "0.4.0"},
                             ReleaseAsset("pet.zip", "https://example.com/pet.zip", 1), "a" * 64)
    with (
        patch("ui.qt_settings.pet_extension.installed_manifest", return_value={"version": "0.2.0"}),
        patch("ui.qt_settings.pet_extension.removable_directories", return_value=[tmp_path]),
    ):
        window._pet_worker = Mock(operation="check", error=None, release=release)
        window._pet_task_finished()
        assert window._pet_release == release
        assert not window.pet_update_button.isHidden()
        assert not hasattr(window, "pet_release_combo")
        with (
            patch("ui.qt_settings.QMessageBox.question", return_value=QMessageBox.StandardButton.Yes),
            patch.object(window, "_start_pet_task") as start,
        ):
            window._update_pet()
        start.assert_called_once_with("update")
        window.pet_channel_combo.setCurrentIndex(window.pet_channel_combo.findData("prerelease"))
        window.pet_channel_combo.activated.emit(window.pet_channel_combo.currentIndex())
        window.flush_pending_saves()
        assert values["PET_UPDATE_CHANNEL"] == "prerelease"
        assert window._pet_release is None


# 432 为 460 面板的内页宽度。
@pytest.mark.parametrize("width", [432, 560, 820])
@pytest.mark.parametrize("state", ["idle", "update", "download"])
def test_pet_actions_fit_settings_width_with_visible_version(width, state, tmp_path):
    with (
        patch("ui.qt_settings.pet_extension.installed_manifest", return_value={"version": "0.1.0"}),
        patch("ui.qt_settings.pet_extension.removable_directories", return_value=[tmp_path]),
    ):
        parent = QWidget()
        parent.resize(width, 550)
        window = SettingsWindow(parent, embedded=True)
        try:
            if state == "update":
                window._pet_release = Mock(version="0.2.0")
            elif state == "download":
                window._pet_worker = Mock(operation="install")
            window._refresh_pet_controls()
            window.tabs.setCurrentIndex(4)
            window.resize(width, 550)
            window.show()
            parent.show()
            APP.processEvents()
            assert window.width() == width
            last = window.pet_cancel_button if state == "download" else window.pet_check_button
            row = [window.pet_update_button, last] if state == "update" else [last]
            buttons = [*row, window.pet_uninstall_button]
            assert all(button.isVisible() for button in buttons)
            positions = [button.mapTo(window, QPoint(0, 0)) for button in row]
            assert len({point.y() for point in positions}) == 1
            for left, right, button in zip(positions, positions[1:], row):
                assert left.x() + button.width() < right.x()
            # 卸载是破坏性操作，单独一行放在更新操作下方，窄面板里也不会挤出页面。
            assert window.pet_uninstall_button.mapTo(window, QPoint(0, 0)).y() > positions[0].y()
            for button in buttons:
                assert button.mapTo(window, QPoint(0, 0)).x() + button.width() <= window.width()
            assert window.pet_version_label.isVisible()
            assert window.pet_version_label.text() == "v0.1.0"
            assert window.pet_source_label.isVisible()
            assert not hasattr(window, "pet_install_button")
            assert window.pet_check_button.isHidden() == (state == "download")
        finally:
            window._pet_worker = None
            window.close()
            parent.close()
            parent.deleteLater()


@pytest.mark.parametrize(("manifest", "expected"), [
    (None, "未安装"),
    ({"version": "0.1.0"}, "v0.1.0"),
    ({"app_version": "1.13.2"}, "旧版（无版本号）"),
])
def test_pet_version_always_describes_installation_state(autosave_settings, manifest, expected):
    window, _values, saved, _refreshed = autosave_settings
    if manifest is None:
        window._pet_release = Mock(version="0.2.0")
    with (
        patch("ui.qt_settings.pet_extension.installed_manifest", return_value=manifest),
        patch("ui.qt_settings.pet_extension.removable_directories", return_value=[]),
    ):
        window._refresh_pet_controls()
    window.tabs.setCurrentIndex(4)
    APP.processEvents()
    assert window.pet_version_label.isVisible()
    assert window.pet_version_label.text() == expected
    assert window.vpet_check.isEnabled() == (manifest is not None)
    assert window.pet_vpet_button.isVisible()
    saved.assert_not_called()


def test_settings_autosave_reports_failure_without_success_callback(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    saved.side_effect = OSError("disk full")
    window.edge_hide_check.click()
    window.flush_pending_saves()

    assert values["EDGE_HIDE_ENABLED"] is True
    assert "保存失败" in window.save_feedback.text()
    assert window.save_feedback.property("tone") == "danger"
    refreshed.assert_not_called()


def test_settings_autosave_waits_for_complete_untrusted_address(autosave_settings):
    window, values, saved, refreshed = autosave_settings
    editor = window._provider_widgets["BASE"]
    editor.setFocus()
    editor.selectAll()
    with patch("ui.qt_settings.QMessageBox.question", return_value=QMessageBox.StandardButton.No) as question:
        QTest.keyClicks(editor, "https://untrusted.example")
        QTest.qWait(750)
        question.assert_not_called()
        saved.assert_not_called()
        window.reject()

    question.assert_called_once()
    saved.assert_not_called()
    refreshed.assert_not_called()
    assert values["DEEPSEEK_BASE"] == DEFAULT_CONFIG["DEEPSEEK_BASE"]
    assert window.save_feedback.property("tone") == "danger"


def test_settings_capsule_keeps_full_rounding_at_both_ends():
    with patch("ui.qt_settings.config_manager.load_config", return_value=DEFAULT_CONFIG.copy()):
        window = SettingsWindow()
        window.open_section("desktop")
        window.show()
        APP.processEvents()
        bar = window.section_tabs
        for index in (0, bar.count() - 1):
            bar.setCurrentIndex(index)
            APP.processEvents()
            image = bar.grab().toImage()
            # 外层左右角都露出面板底色，不能只让首个选中页签变圆而保留直角轨道。
            assert image.pixelColor(0, 0).name() != current_theme().surface.lower()
            assert image.pixelColor(image.width() - 1, 0).name() != current_theme().surface.lower()
            assert bar.tabRect(index).height() == bar.HEIGHT
        window.close()


@pytest.mark.parametrize("mode", ["light", "dark"])
@pytest.mark.parametrize("accent", ["#FFADFA", "#FFE58A", "#3154A2"])
def test_settings_switch_keeps_white_thumb_with_custom_accent(mode, accent):
    controller = configure_theme(APP, mode)
    appearance = controller.appearance(mode)
    controller.set_appearance(mode, accent, 100)
    window = SettingsWindow()
    window.tabs.setCurrentIndex(3)
    window.show()
    try:
        for checked, x in ((True, 37), (False, 13)):
            window.edge_hide_check.setChecked(checked)
            APP.processEvents()
            image = window.edge_hide_check.grab().toImage()
            assert image.pixelColor(x, 14).name() == "#ffffff"
    finally:
        window.close()
        controller.set_appearance(mode, *appearance)
        controller.set_mode("dark")


def test_deepseek_credential_acquisition_updates_platform_token_draft():
    values = {
        **config_manager.all_config(),
        "ACTIVE_PROVIDER": "deepseek",
        "DEEPSEEK_AUTH": "existing-bearer-token",
    }
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
    ):
        window = SettingsWindow()

    window._apply_acquired_cookie("deepseek", "fresh-platform-token")
    assert window._provider_widgets["COOKIE"].toPlainText() == ""
    assert window._provider_widgets["AUTH"].text() == "Bearer fresh-platform-token"
    assert window._provider_drafts["deepseek"]["AUTH"] == "Bearer fresh-platform-token"
    window.close()


def test_settings_window_exposes_update_controls_without_controller():
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=config_manager.all_config()),
        patch("ui.qt_settings.config_manager.all_config", return_value=config_manager.all_config()),
    ):
        window = SettingsWindow()

    assert window.current_version_label.text() == "v开发模式"
    assert window.auto_check_updates.isChecked() is True
    assert window.update_channel_combo.currentData() == "stable"
    assert window.check_updates_button.text() == "检查更新"
    assert not window.skip_update_button.isEnabled()
    assert window.update_status_label.text()
    with patch("ui.qt_settings.QDesktopServices.openUrl") as open_url:
        window.project_homepage_button.click()
    assert open_url.call_args.args[0].toString() == "https://github.com/zensoku142/TokenMeter"
    window.close()


@pytest.mark.parametrize(
    ("language", "expected_url"),
    (
        (
            "zh-cn",
            "https://www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        ),
        (
            "zh-tw",
            "https://big5.www.gov.cn/gate/big5/www.gov.cn/yaowen/liebiao/202511/"
            "content_7047099.htm",
        ),
        (
            "en",
            "https://english.www.gov.cn/policies/featured/202511/04/"
            "content_WS6909c915c6d00ca5f9a074f7.html",
        ),
        (
            "ja",
            "https://english.www.gov.cn/policies/featured/202511/04/"
            "content_WS6909c915c6d00ca5f9a074f7.html",
        ),
        (
            "ko",
            "https://english.www.gov.cn/policies/featured/202511/04/"
            "content_WS6909c915c6d00ca5f9a074f7.html",
        ),
    ),
)
def test_deepseek_holiday_notice_url_follows_current_language(language, expected_url):
    with patch("ui.qt_settings.current_language", return_value=language):
        assert _deepseek_2026_holiday_notice_url() == expected_url


@pytest.mark.parametrize("incomplete", [False, True])
def test_update_dialog_shows_upgrade_range_history_and_fallback_notice(incomplete):
    from dataclasses import replace
    from PySide6.QtWidgets import QPlainTextEdit

    release = replace(sample_release("1.14.1"),
                      update_notes="## v1.14.1\n\nPet update reminder\n\n## v1.14.0\n\nPet support",
                      notes_incomplete=incomplete)
    with patch("ui.qt_update.APP_VERSION", "1.13.2"):
        dialog = UpdatePromptDialog(release)
    assert dialog.findChild(QPlainTextEdit).toPlainText() == release.update_notes
    labels = dialog.findChildren(QLabel)
    assert any(label.text() == "v1.13.2 → v1.14.1" for label in labels)
    assert any("https://github.com/zensoku142/TokenMeter/releases" in label.text()
               and label.openExternalLinks() for label in labels)
    assert any("部分更新说明暂不可用" in label.text() for label in labels) == incomplete
    assert any(button.text() == "下载并更新" and button.isEnabled()
               for button in dialog.findChildren(QPushButton))


def _native_window_order(*widgets):
    if APP.platformName() != "windows":
        return None
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetTopWindow.argtypes = [wintypes.HWND]
    user32.GetTopWindow.restype = wintypes.HWND
    user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetWindow.restype = wintypes.HWND
    handles = {int(widget.winId()): index for index, widget in enumerate(widgets)}
    order = []
    handle = user32.GetTopWindow(None)
    while handle:
        if handle in handles:
            order.append(handles[handle])
        handle = user32.GetWindow(handle, 2)  # GW_HWNDNEXT
    return order


@pytest.mark.parametrize("open_settings", [False, True])
def test_update_prompt_stays_above_panel_opened_while_prompt_is_visible(open_settings):
    from PySide6.QtCore import QTimer

    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
        seen = {}

        def open_panel_and_dismiss():
            dialog = APP.activeModalWidget()
            try:
                widget.open_settings() if open_settings else widget.expand_panel()
                widget.raise_()
                APP.processEvents()
                seen["order"] = _native_window_order(dialog, widget)
                button = next(button for button in dialog.findChildren(QPushButton)
                              if button.text() == "稍后提醒")
                QTest.mouseClick(button, Qt.MouseButton.LeftButton)
            finally:
                if dialog is not None and dialog.isVisible():
                    dialog.reject()

        try:
            QTimer.singleShot(0, open_panel_and_dismiss)
            widget._update_controller._prompt_for_release(sample_release(), widget)
            if seen["order"] is not None:
                assert seen["order"] == [0, 1]
            assert APP.activeModalWidget() is None
            widget.collapse_panel()
            assert not widget._expanded
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.parametrize("manual", [False, True])
def test_update_prompt_has_the_correct_parent_and_can_be_dismissed(manual):
    from PySide6.QtCore import QTimer

    result = CheckResult("1.3.3", sample_release(), True, "new version")
    with (
        patch.object(FloatingWidget, "refresh"),
        patch("ui.qt_update.skipped_version", return_value=""),
    ):
        widget = FloatingWidget()
        try:
            widget.open_settings() if manual else widget.expand_panel()
            parent = widget._settings_window if manual else widget
            controller = widget._update_controller
            seen = {}

            def dismiss_prompt():
                dialog = APP.activeModalWidget()
                try:
                    seen["dialog"] = isinstance(dialog, UpdatePromptDialog)
                    seen["parent"] = dialog.parentWidget()
                    widget.raise_()
                    APP.processEvents()
                    seen["order"] = _native_window_order(dialog, widget)
                    button = next(button for button in dialog.findChildren(QPushButton)
                                  if button.text() == "稍后提醒")
                    QTest.mouseClick(button, Qt.MouseButton.LeftButton)
                except Exception as exc:
                    seen["error"] = exc
                finally:
                    if dialog is not None and dialog.isVisible():
                        dialog.reject()

            QTimer.singleShot(0, dismiss_prompt)
            with patch.object(controller, "check_pet_updates"):
                controller._finish_check(result, None, manual=manual, parent=parent if manual else None)

            assert "error" not in seen
            assert seen["dialog"] and seen["parent"] is parent
            if seen["order"] is not None:
                assert seen["order"] == [0, 1]
            assert APP.activeModalWidget() is None
        finally:
            widget._closed = True
            widget.hide()


def test_update_prompt_stays_above_an_existing_modal_dialog():
    from PySide6.QtCore import QTimer

    release = sample_release()
    with patch.object(FloatingWidget, "refresh"):
        widget = FloatingWidget()
        widget.expand_panel()
        previous = QDialog(widget)
        previous.setModal(True)
        previous.show()
        APP.processEvents()
        expected_parent = previous if previous.windowHandle().transientParent() else widget
        seen = {}

        def dismiss_prompt():
            dialog = APP.activeModalWidget()
            try:
                seen["parent"] = dialog.parentWidget()
                previous.raise_()
                APP.processEvents()
                seen["order"] = _native_window_order(dialog, previous, widget)
            finally:
                dialog.reject()

        try:
            QTimer.singleShot(0, dismiss_prompt)
            widget._update_controller._prompt_for_release(release, widget)
            assert seen["parent"] is expected_parent
            if seen["order"] is not None:
                assert seen["order"][0] == 0
            assert APP.activeModalWidget() is previous
            previous.reject()
            assert APP.activeModalWidget() is None
        finally:
            previous.close()
            widget._closed = True
            widget.hide()


def test_update_download_can_be_cancelled_from_settings():
    from PySide6.QtCore import QTimer
    from updater.client import DownloadCancelled

    with (
        patch.object(FloatingWidget, "refresh"),
        patch("ui.qt_update.UpdateDownloadWorker") as worker_type,
    ):
        widget = FloatingWidget()
        try:
            widget.open_settings()
            controller = widget._update_controller

            def start_download():
                dialog = APP.activeModalWidget()
                button = next(button for button in dialog.findChildren(QPushButton)
                              if button.text() == "下载并更新")
                QTest.mouseClick(button, Qt.MouseButton.LeftButton)

            QTimer.singleShot(0, start_download)
            controller._prompt_for_release(sample_release(), widget._settings_window)
            dialog = controller._progress_dialog
            APP.processEvents()

            assert dialog.parentWidget() is widget._settings_window
            assert APP.activeModalWidget() is dialog
            widget.raise_()
            APP.processEvents()
            order = _native_window_order(dialog, widget)
            if order is not None:
                assert order == [0, 1]
            QTest.mouseClick(dialog.cancel_button, Qt.MouseButton.LeftButton)
            worker_type.return_value.cancel.assert_called_once()
            with patch.object(controller, "check_pet_updates"):
                controller._finish_download(None, DownloadCancelled("cancelled"), widget._settings_window)
            assert controller._progress_dialog is None
            assert APP.activeModalWidget() is None
        finally:
            widget._closed = True
            widget.hide()


@pytest.mark.parametrize("pet_update", [False, True])
def test_update_message_is_owned_by_the_main_window(tmp_path, pet_update):
    from PySide6.QtCore import QTimer
    from shiboken6 import isValid

    with (
        patch.object(FloatingWidget, "refresh"),
        patch("ui.qt_update.pet_extension.removable_directories", return_value=[tmp_path]),
        patch("ui.qt_update.pet_extension.installed_manifest", return_value={"version": "1.0.0"}),
    ):
        widget = FloatingWidget()
        try:
            widget.expand_panel()
            controller = widget._update_controller
            seen = {}

            def dismiss_message():
                dialog = APP.activeModalWidget()
                try:
                    seen["dialog"] = dialog
                    seen["parent"] = dialog.parentWidget()
                    widget.raise_()
                    APP.processEvents()
                    seen["order"] = _native_window_order(dialog, widget)
                    button = QMessageBox.StandardButton.No if pet_update else QMessageBox.StandardButton.Ok
                    QTest.mouseClick(dialog.button(button), Qt.MouseButton.LeftButton)
                finally:
                    if dialog is not None and dialog.isVisible():
                        dialog.reject()

            QTimer.singleShot(0, dismiss_message)
            if pet_update:
                asset = ReleaseAsset("pet.zip", "https://example.invalid/pet.zip", 1)
                controller._latest_pet_release = PetReleaseInfo("9.0.0", {}, asset, "a" * 64)
                controller._prompt_for_pet_release(manual=True)
            else:
                controller._latest_release = None
                controller.skip_available_version()

            assert seen["parent"] is widget
            if seen["order"] is not None:
                assert seen["order"] == [0, 1]
            assert APP.activeModalWidget() is None
            APP.sendPostedEvents(None, QEvent.Type.DeferredDelete)
            assert not isValid(seen["dialog"])
        finally:
            widget._closed = True
            widget.hide()


def test_auto_update_prompt_only_deduplicates_within_current_session():
    release = sample_release()
    result = CheckResult(
        current_version="1.3.3",
        latest_release=release,
        update_available=True,
        message=f"发现新版本 v{release.version}",
    )
    first_owner = QWidget()
    first_controller = AppUpdateController(first_owner)
    second_owner = QWidget()
    second_controller = AppUpdateController(second_owner)

    try:
        with patch("ui.qt_update.skipped_version", return_value=""):
            with patch.object(first_controller, "_prompt_for_release") as first_prompt:
                first_controller._finish_check(result, None, manual=False, parent=first_owner)
                first_controller._finish_check(result, None, manual=False, parent=first_owner)
                assert first_prompt.call_count == 1

            with patch.object(second_controller, "_prompt_for_release") as second_prompt:
                second_controller._finish_check(result, None, manual=False, parent=second_owner)
                assert second_prompt.call_count == 1
    finally:
        first_owner.close()
        second_owner.close()


def test_auto_update_result_does_not_open_a_prompt_during_download():
    release = sample_release()
    result = CheckResult("1.3.3", release, True, "new version")
    owner = QWidget()
    controller = AppUpdateController(owner)
    try:
        controller._download_worker = Mock()
        with (
            patch.object(controller, "_prompt_for_release") as prompt,
            patch.object(controller, "check_pet_updates"),
            patch("ui.qt_update.skipped_version", return_value=""),
        ):
            controller._finish_check(result, None, manual=False, parent=owner)
            prompt.assert_not_called()
            controller._download_worker = None
            controller._finish_check(result, None, manual=False, parent=owner)
            prompt.assert_called_once_with(release, owner)
    finally:
        controller._download_worker = None
        owner.close()


def test_hotfix_prompt_identifies_a_same_version_update():
    from dataclasses import replace
    from updater.client import release_display_time

    release = sample_release()
    release = replace(release, is_hotfix=True,
                      setup_asset=replace(release.setup_asset, updated_at="2026-10-30T06:00:00Z"))
    dialog = UpdatePromptDialog(release)
    try:
        assert any(label.text() == f"发现同版本更新 v{release.version}"
                   for label in dialog.findChildren(QLabel))
        assert any(label.text() == "同版本更新" for label in dialog.findChildren(QLabel))
        assert any(label.text() == release_display_time(release.setup_asset.updated_at)
                   for label in dialog.findChildren(QLabel))
        assert any(button.text() == "跳过本次更新" for button in dialog.findChildren(QPushButton))
    finally:
        dialog.close()


@pytest.mark.parametrize("skipped_sha,expected", [
    ("a" * 64, ["b" * 64]),
    ("", ["a" * 64, "b" * 64]),
    ("c" * 64, ["a" * 64, "b" * 64]),
])
def test_hotfix_skip_and_session_deduplication_follow_installer_identity(skipped_sha, expected):
    from dataclasses import replace

    first = sample_release()
    first = replace(first, setup_asset=replace(first.setup_asset, sha256="a" * 64), is_hotfix=True)
    second = replace(first, setup_asset=replace(first.setup_asset, sha256="b" * 64))
    owner = QWidget()
    controller = AppUpdateController(owner)
    config_manager.save_config({"UPDATE_SKIPPED_VERSION": first.version, "UPDATE_SKIPPED_ASSET_SHA256": skipped_sha})
    try:
        with (patch.object(controller, "_prompt_for_release") as prompt,
              patch.object(controller, "check_pet_updates")):
            for item in (first, first, second, second):
                result = CheckResult(first.version, item, True, "new")
                controller._finish_check(result, None, manual=False, parent=owner)
        assert [call.args[0].setup_asset.sha256 for call in prompt.call_args_list] == expected
    finally:
        owner.close()


def test_legacy_skipped_version_still_suppresses_the_original_release():
    release = sample_release()
    owner = QWidget()
    controller = AppUpdateController(owner)
    config_manager.save_config({"UPDATE_SKIPPED_VERSION": release.version, "UPDATE_SKIPPED_ASSET_SHA256": ""})
    try:
        with (patch.object(controller, "_prompt_for_release") as prompt,
              patch.object(controller, "check_pet_updates")):
            controller._finish_check(CheckResult("1.3.3", release, True, "new"), None,
                                     manual=False, parent=owner)
        prompt.assert_not_called()
    finally:
        owner.close()


def test_manual_update_check_still_allows_reprompt_for_same_version():
    release = sample_release()
    result = CheckResult(
        current_version="1.3.3",
        latest_release=release,
        update_available=True,
        message=f"发现新版本 v{release.version}",
    )
    owner = QWidget()
    controller = AppUpdateController(owner)

    try:
        with patch.object(controller, "_prompt_for_release") as prompt:
            controller._finish_check(result, None, manual=True, parent=owner)
            controller._finish_check(result, None, manual=True, parent=owner)
            assert prompt.call_count == 2
    finally:
        owner.close()


def test_settings_window_wraps_content_in_scroll_area():
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=config_manager.all_config()),
        patch("ui.qt_settings.config_manager.all_config", return_value=config_manager.all_config()),
    ):
        window = SettingsWindow()

    scroll_area = window.tabs.widget(0)
    assert scroll_area is window.scroll_area
    assert scroll_area.widgetResizable() is True
    assert scroll_area.widget() is window.content
    window.close()


def test_existing_settings_window_follows_light_and_dark_after_scroll_wrap():
    controller = configure_theme(APP, "dark")
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=config_manager.all_config()),
        patch("ui.qt_settings.config_manager.all_config", return_value=config_manager.all_config()),
    ):
        window = SettingsWindow()

    window.show()
    APP.processEvents()
    dark_sample = window.grab().toImage().pixelColor(12, 12)

    try:
        controller.set_mode("light")
        APP.processEvents()
        light_sample = window.grab().toImage().pixelColor(12, 12)

        assert light_sample.name() == current_theme().window.lower()
        assert light_sample != dark_sample
        assert window.theme_combo.currentData() == "light"

        controller.set_mode("dark")
        APP.processEvents()
        assert window.grab().toImage().pixelColor(12, 12) == dark_sample
        assert window.theme_combo.currentData() == "dark"
    finally:
        controller.set_mode("dark")
        window.close()


def test_open_ball_and_update_dialog_retheme_in_place():
    controller = configure_theme(APP, "dark")
    ball = FloatingUsageBall(96)
    ball.set_values("¥0.71", "¥0.47")
    update_dialog = UpdatePromptDialog(sample_release())
    ball.show()
    update_dialog.show()
    APP.processEvents()
    ball_identity = id(ball)
    dialog_identity = id(update_dialog)
    dark_ball = ball.grab().toImage().pixelColor(48, 48)
    dark_dialog = update_dialog.grab().toImage().pixelColor(12, 12)

    try:
        controller.set_mode("light")
        APP.processEvents()

        assert id(ball) == ball_identity
        assert id(update_dialog) == dialog_identity
        assert ball.grab().toImage().pixelColor(48, 48) != dark_ball
        assert update_dialog.grab().toImage().pixelColor(12, 12) != dark_dialog
    finally:
        controller.set_mode("dark")
        ball.close()
        update_dialog.close()


WORKBUDDY_TODAY = date(2026, 11, 11)
WORKBUDDY_DAILY = {
    "2026-11-05": "2.8",
    "2026-11-06": "6.32",
    "2026-11-07": "0",
    "2026-11-08": "7.58",
    "2026-11-09": "2.04",
    "2026-11-10": "8.33",
    "2026-11-11": "4.76",
}


def workbuddy_data(
    *,
    daily: dict[str, str] | None = None,
    statistics: list[QuotaMetric] | None = None,
    quota_source: str = "interface",
    statistics_source: str = "interface",
    status: str = "ok",
    errors: list[FetchError] | None = None,
    metrics: list[QuotaMetric] | None = None,
    models: list[tuple[str, str]] | None = None,
    today_models: list[tuple[str, str]] | None = None,
) -> TokenData:
    if daily is None:
        daily = WORKBUDDY_DAILY
    if metrics is None:
        # 官网不保证 CreditGroups 顺序，故意打乱以验证按标题取卡。
        metrics = [
            QuotaMetric("剩余积分", "2868.17", value_kind="credits"),
            QuotaMetric("平台奖励积分", "2368.17", "已用 31.83 / 总计 2400 积分",
                        value_kind="credits"),
            QuotaMetric("套餐基础积分", "500", "已用 0 / 总计 500 积分", value_kind="credits"),
        ]
    if statistics is None:
        if models is None:
            models = [("test-model", "29.4")]
        if today_models is None:
            today_models = [("test-model", "4.76")]
        statistics = [
            QuotaMetric("本月消耗积分", "31.83", value_kind="credits"),
            QuotaMetric("今日消耗积分", "4.76", value_kind="credits"),
            QuotaMetric("本月调用次数", "10"),
            QuotaMetric("使用模型数", "2"),
            QuotaMetric("本月活跃天数", "6"),
            *(
                QuotaMetric(day, value, value_kind="credits")
                for day, value in daily.items()
            ),
            *(
                QuotaMetric(name, value, "今日 · WorkBuddy", value_kind="credits_today")
                for name, value in today_models
            ),
            *(
                QuotaMetric(name, value, "WorkBuddy", value_kind="credits")
                for name, value in models
            ),
        ]
    return TokenData(
        status=status,
        last_success_at=datetime.now(),
        quota_metrics=metrics,
        quota_statistics=statistics,
        quota_source=quota_source,
        statistics_source=statistics_source,
        errors=list(errors or []),
        per_provider=[
            PerProviderData(
                "workbuddy",
                "WorkBuddy",
                quota_metrics=list(metrics),
                quota_statistics=list(statistics),
                status=status,
            )
        ],
    )


def test_workbuddy_panel_renders_credits_in_cards_trend_month_and_statistics(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    data = workbuddy_data()
    panel.update_data(data)
    panel.show()
    APP.processEvents()

    assert panel.today_card.title_label.text() == "剩余积分"
    assert panel.today_card.value.text() == "2868.17"
    assert panel.account_card.isVisible()
    assert panel.account_art.isVisible() and panel.account_art.text() == "WORKBUDDY"
    assert panel.balance_card.value.text() == "6 天"
    assert panel.month_card.value.text() == "2"
    assert panel.main_card.height() == panel.account_card.height()
    assert panel.body_scroll.verticalScrollBar().maximum() == 0
    for button in (*panel.credit_period_buttons, panel.model_panel.month_button, panel.model_panel.today_button):
        assert isinstance(button, QPushButton)
        assert button.objectName() == panel.annual_activity_button.objectName()
        assert button.parentWidget().objectName() == panel.activity_mode_segment.objectName()
    base, reward = panel.quota_rows
    assert base.title_label.text() == "套餐基础"
    assert base.value.text() == "500 / 500"
    assert reward.title_label.text() == "平台奖励"
    assert base.bar.geometry() == reward.bar.geometry()
    assert reward.value.text() == "2368.17 / 2400"
    assert "已用 0 / 总计 500 积分" in base.toolTip()

    assert panel.trend.title.text() == "近 7 天积分消耗"
    assert panel.trend._values == [2.8, 6.32, 0.0, 7.58, 2.04, 8.33, 4.76]
    assert panel.trend.plot.getAxis("left").credit_mode
    assert "积分" in panel.trend.tooltip_text(6)
    assert "Token" not in panel.trend.tooltip_text(6)
    assert "金额" not in panel.trend.tooltip_text(6)

    assert panel.activity_title.text() == "积分活动"
    assert panel._activity_view == "credits"
    assert panel._credit_chart.parentWidget() is panel.trend_card
    assert not panel._credit_chart.isHidden()
    assert panel.activity_summary.text() == "本月 · 2026年11月 · 31.83 积分"
    assert panel.credits_summary.text() == "2026年11月"
    panel.credit_period_buttons[1].click()
    assert panel.credits_summary.text() == "11/05–11/11"
    assert panel.trend.isVisible()
    assert panel._credit_chart.isHidden()
    assert panel.model_panel.isVisible()
    panel.credit_period_buttons[0].click()
    assert panel._credit_chart.isVisible()
    assert panel.trend.isHidden()
    assert panel.activity_mode_segment.isHidden()
    chart = panel._credit_chart
    assert chart._days == 30
    assert sorted(chart._values) == list(range(1, 12))
    assert chart._values[11] == 4.76
    assert 30 in [int(value) for value, _label in chart._day_ticks]
    assert chart._message == ""
    assert chart.total_value.text() == "31.83"
    assert chart.total_caption.text() == "日均 2.89"
    assert chart.latest_value.text() == "今日 4.76"
    assert chart._series.opts["brushes"][-1].color() == QColor(current_theme().accent)
    assert chart._series.opts["brushes"][0].color() == panel.trend._series.opts["brushes"][0].color()
    # 未来日期不绘制已发生消耗，也不给出“0 消耗”的悬停结论。
    assert 12 not in chart._values
    assert chart.tooltip_text(12) == ""
    assert chart.tooltip_text(7) == "2026-11-07\n积分：0"

    assert [label.text() for label in panel.statistics._names] == [
        "本月消耗",
        "今日消耗",
        "本月调用",
        "使用模型数",
        "本月活跃天数",
    ]
    assert [label.text() for label in panel.statistics._values] == [
        "31.83",
        "4.76",
        "10",
        "2",
        "6",
    ]
    assert panel.status_text.text() == "连接正常"
    assert panel.status_text.toolTip() == "连接正常 · 积分与统计已更新"
    panel.close()


@pytest.mark.parametrize(
    ("today", "expected_days"),
    [
        (date(2026, 11, 11), 30),
        (date(2027, 2, 10), 28),
        (date(2028, 2, 29), 29),
        (date(2026, 4, 1), 30),
    ],
)
def test_workbuddy_month_chart_uses_real_calendar_days(monkeypatch, today, expected_days):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: today)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.update_data(workbuddy_data())

    chart = panel._credit_chart
    assert chart._days == expected_days
    assert all(1 <= int(value) <= expected_days for value, _label in chart._day_ticks)
    assert chart._today == today.day
    panel.close()


def test_workbuddy_reconnect_opens_its_settings_only_for_account_auth_errors():
    panel = MainPanel()
    targets = []
    panel.connection_requested.connect(targets.append)
    try:
        data = workbuddy_data(status="error", errors=[FetchError("AUTH_EXPIRED", "WorkBuddy", "登录已失效")])
        panel.update_data(data)
        assert not panel.workbuddy_connect_button.isHidden()
        assert panel.workbuddy_connect_button.text() == "重新连接"
        panel.workbuddy_connect_button.click()
        assert targets == ["workbuddy"]

        data = workbuddy_data(status="partial", errors=[FetchError("USAGE_ACCESS_DENIED", "WorkBuddy", "明细暂不可用")])
        panel.update_data(data)
        assert panel.workbuddy_connect_button.isHidden()
        data = workbuddy_data(status="partial", statistics_source="cache",
                              errors=[FetchError("NETWORK_TIMEOUT", "WorkBuddy 使用明细", "请求超时")])
        panel.update_data(data)
        assert panel.status_text.text() == "余额已更新 · 使用统计来自缓存"
        assert panel.status_dot._role == "warning"
        assert panel.workbuddy_connect_button.isHidden()
        panel.update_data(sample_data())
        assert panel.workbuddy_connect_button.isHidden()
    finally:
        panel.close()


def test_workbuddy_zero_consumption_is_a_successful_empty_state(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    zeros = [
        QuotaMetric("本月消耗积分", "0", value_kind="credits"),
        QuotaMetric("今日消耗积分", "0", value_kind="credits"),
        QuotaMetric("本月调用次数", "0"),
        QuotaMetric("使用模型数", "0"),
        QuotaMetric("本月活跃天数", "0"),
    ]
    panel = MainPanel()
    panel.update_data(workbuddy_data(daily={}, statistics=zeros))
    panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    panel.show()
    APP.processEvents()

    assert panel._credit_chart.plot.isHidden()
    assert panel._credit_chart.total_value.text() == "0"
    assert panel.model_panel.empty_label.text() == "本月暂无模型消耗"
    assert panel.trend.isHidden()
    assert panel.account_card.isVisible()
    assert panel.top_section.width() == panel.body_scroll.viewport().width()
    assert panel.top_section.y() <= 6
    assert panel.body_scroll.verticalScrollBar().maximum() == 0
    geometry = [card.geometry() for card in (panel.top_section, panel.trend_card, panel.activity_card)]
    assert not panel.model_panel.scroll.viewport().autoFillBackground()
    panel.credit_period_buttons[1].click()
    APP.processEvents()
    assert geometry == [card.geometry() for card in (panel.top_section, panel.trend_card, panel.activity_card)]
    assert panel.credit_empty.text() == "近 7 天暂无积分消耗"
    assert not panel.credit_empty.isHidden()
    panel.credit_period_buttons[0].click()
    assert panel.credit_empty.isHidden()
    assert panel._credit_chart._message == "本月暂无积分消耗"
    assert panel.activity_summary.text() == "本月 · 2026年11月 · 0 积分"
    assert panel.status_text.text() == "连接正常"
    assert panel.status_text.toolTip() == "连接正常 · 积分与统计已更新"
    assert [label.text() for label in panel.statistics._values] == ["0", "0", "0", "0", "0"]
    panel.close()


def test_workbuddy_without_credentials_explains_the_connect_state(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    data = TokenData(
        status="not_configured",
        errors=[FetchError("NOT_CONFIGURED", "WorkBuddy", "尚未配置 WorkBuddy 凭据")],
        per_provider=[PerProviderData("workbuddy", "WorkBuddy", status="not_configured")],
    )
    panel = MainPanel()
    panel.update_data(data)

    assert panel.today_card.value.text() == "--"
    assert panel._credit_chart._message == "尚未连接 WorkBuddy"
    assert panel._credit_chart._values == {}
    assert not panel.connection_card.isHidden()
    assert all(section.isHidden() for section in (panel.top_section, panel.trend_card, panel.activity_card))
    targets = []
    panel.connection_requested.connect(targets.append)
    panel.connect_button.click()
    assert targets == ["workbuddy"]
    assert panel.trend.empty_label.text() == "使用明细暂不可用"
    assert panel.status_text.text() == "尚未连接 WorkBuddy，请在账户连接中登录"
    panel.close()


def test_workbuddy_empty_payload_keeps_credit_wording(monkeypatch):
    """首个数据到达前 data 还没有 per_provider，面板也不能回退成金额/Token 口径。"""
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    from config import runtime as config_manager

    original_get = config_manager.get
    monkeypatch.setattr(
        config_manager,
        "get",
        lambda key, default=None: (
            "workbuddy" if key == "ACTIVE_PROVIDER" else original_get(key, default)
        ),
    )
    panel = MainPanel()
    panel.update_data(TokenData())

    assert panel.activity_title.text() == "积分活动"
    assert panel.trend.title.text() == "近 7 天积分消耗"
    assert panel.statistics.title.text() == "WorkBuddy 使用统计"
    assert [label.text() for label in panel.statistics._names] == [
        "本月消耗",
        "今日消耗",
        "本月调用",
        "使用模型数",
        "本月活跃天数",
    ]
    assert [label.text() for label in panel.statistics._values] == ["--"] * 5
    assert panel._activity_view == "credits"
    panel.close()


def test_workbuddy_usage_failure_without_cache_reports_unavailable_details(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    data = workbuddy_data(
        daily={},
        statistics=[],
        statistics_source="",
        status="partial",
        errors=[FetchError("USAGE_INCOMPLETE", "WorkBuddy 使用明细", "未完整加载")],
    )
    panel = MainPanel()
    panel.update_data(data)

    # 余额保持本次新值，明细不可用时不能画成零消耗。
    assert panel.today_card.value.text() == "2868.17"
    assert panel._credit_chart._message == "使用明细暂不可用"
    assert panel._credit_chart._values == {}
    assert panel.trend.empty_label.text() == "使用明细暂不可用"
    assert panel.status_text.text() == "余额已更新 · 使用明细暂不可用"
    assert all(label.text() == "--" for label in panel.statistics._values)
    panel.close()


def test_workbuddy_usage_failure_with_cache_marks_statistics_as_cached(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    data = workbuddy_data(
        statistics_source="cache",
        status="partial",
        errors=[FetchError("USAGE_INCOMPLETE", "WorkBuddy 使用明细", "未完整加载")],
    )
    panel = MainPanel()
    panel.update_data(data)

    assert panel.today_card.value.text() == "2868.17"
    assert panel.activity_summary.text() == "本月 · 2026年11月 · 统计待更新"
    assert panel._credit_chart._values  # 已缓存日期仍可读，但不补零。
    assert panel._credit_chart._message == ""
    assert panel._credit_chart.summary.isHidden()
    assert panel.credits_summary.text() == "缓存 · 2026年11月"
    assert panel.status_text.text() == "余额已更新 · 使用统计来自缓存"
    assert panel.status_dot._role == "warning"
    assert panel.statistics._values[0].text() == "31.83"
    panel.close()


def test_workbuddy_cross_month_cache_keeps_previous_month_label(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: date(2026, 11, 2))
    previous_month = {
        "2026-10-30": "3.5",
        "2026-10-31": "1.2",
    }
    statistics = [
        QuotaMetric("本月消耗积分", "4.7", value_kind="credits"),
        QuotaMetric("今日消耗积分", "0", value_kind="credits"),
        QuotaMetric("本月调用次数", "5"),
        QuotaMetric("使用模型数", "1"),
        QuotaMetric("本月活跃天数", "2"),
        *(QuotaMetric(day, value, value_kind="credits") for day, value in previous_month.items()),
    ]
    panel = MainPanel()
    panel.update_data(
        workbuddy_data(daily=previous_month, statistics=statistics, statistics_source="cache")
    )

    # 上月缓存不能被当成新月份的完整统计。
    assert panel._credit_chart._values == {}
    assert panel._credit_chart._message == "统计待更新 · 缓存为 2026年10月"
    assert panel.activity_summary.text() == "本月 · 2026年11月 · 统计待更新"
    panel.close()


def test_workbuddy_view_and_shared_trend_restore_other_providers(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.update_data(workbuddy_data())
    assert panel._activity_view == "credits"

    window = QuotaWindow("codex-weekly", "每周额度", 25)
    codex = sample_data()
    codex.quota_windows = [window]
    codex.quota_statistics = [QuotaMetric("累计 Token 数", "21.7亿")]
    codex.quota_source = "interface"
    codex.weekly_activity_source = "interface"
    codex.activity_source = "interface"
    codex.statistics_source = "interface"
    codex.per_provider = [
        PerProviderData("codex", "Codex", quota_windows=[window], status="ok")
    ]
    panel.update_data(codex)

    assert panel._activity_view == "annual"
    assert panel.activity_title.text() == "Token 活动"
    assert panel.activity_stack.currentWidget() is panel.activity
    assert panel.trend.title.text() == "近 7 天 Token 使用量"
    assert not panel.trend._credit_mode
    assert panel.trend._values[-1] == 10_000_000

    panel.update_data(workbuddy_data())
    assert panel._activity_view == "credits"
    assert panel.activity_title.text() == "积分活动"
    assert panel._credit_chart.parentWidget() is panel.trend_card
    assert not panel._credit_chart.isHidden()
    panel.close()


def test_daily_credit_values_rejects_models_and_invalid_dates():
    values = daily_credit_values(
        [
            QuotaMetric("2026-11-05", "2.8", value_kind="credits"),
            QuotaMetric("2026-11-06", "0", value_kind="credits"),
            QuotaMetric("test-model", "29.4", value_kind="credits"),
            QuotaMetric("2026-13-01", "1", value_kind="credits"),
            QuotaMetric("20261105", "1", value_kind="credits"),
            QuotaMetric("2026-11-07", "-1", value_kind="credits"),
            QuotaMetric("2026-11-08", "nan", value_kind="credits"),
            QuotaMetric("2026-11-09", "1"),
        ]
    )

    assert values == {date(2026, 11, 5): Decimal("2.8"), date(2026, 11, 6): Decimal("0")}


@pytest.mark.parametrize(
    ("maximum", "labels"),
    [
        (0, ["0", "1"]),
        (8.33, ["0", "2.5", "5", "7.5", "10"]),
        (31.83, ["0", "10", "20", "30", "40"]),
        (0.35, ["0", "0.1", "0.2", "0.3", "0.4"]),
    ],
)
def test_credit_axis_uses_short_readable_steps(maximum, labels):
    ticks, top = credit_axis(maximum)
    assert [format_credit_number(value) for value in ticks] == labels
    assert top >= maximum


def test_compact_credit_total_keeps_only_the_total():
    assert compact_credit_total("已用 31.83 / 总计 2400 积分") == "总额 2400"
    assert compact_credit_total("") == ""


def test_workbuddy_month_chart_filters_unknown_days_and_messages():
    chart = MonthlyCreditChart()
    chart.set_data({5: 2.8, 6: 0.0}, days=30, today=6, year=2026, month=11)
    assert sorted(chart._values) == [5, 6]
    assert chart.tooltip_text(6) == "2026-11-06\n积分：0"
    assert chart.tooltip_text(20) == ""

    chart.set_data({}, days=30, today=6, year=2026, month=11, message="本月暂无积分消耗")
    assert chart._series is None
    assert chart.empty_label.text() == "本月暂无积分消耗"
    assert not chart.empty_label.isHidden()


def test_workbuddy_today_marker_never_rises_above_the_bar():
    """今天的标记必须是等高的淡色外框：高于柱子会被读成“柱子被接了一段”。"""
    chart = MonthlyCreditChart()
    chart.set_data({7: 31.83, 11: 114.51}, days=30, today=11, year=2026, month=11)
    band = chart._today_band
    assert band is not None
    # 轴上限是 150（不是 114.51），标记高度必须跟随柱子而不是轴上限。
    assert band.rect().height() == pytest.approx(114.51)
    assert band.rect().width() > 0.62  # 比柱宽，形成外框
    assert band.zValue() < 0  # 在柱子下层

    # 今天没有消耗时不画标记，避免空列出现一个孤立色块。
    chart.set_data({7: 31.83}, days=30, today=11, year=2026, month=11)
    assert chart._today_band is None


def test_workbuddy_ball_shows_remaining_credits_without_currency():
    data = workbuddy_data()
    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        widget._data = data
        widget._refreshing = False
        widget._apply_update()

    assert widget.ball._quota_mode
    assert widget.ball._quota_value_text == "2868.17"
    assert widget.ball._quota_title == "剩余积分"
    assert "¥" not in widget.ball.toolTip()
    widget._closed = True
    widget.hide()


@pytest.mark.parametrize(
    "provider_id", [provider for provider in PROVIDER_IDS if provider != "workbuddy"]
)
def test_every_registered_provider_restores_its_own_charts_after_workbuddy(
    monkeypatch, provider_id
):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.update_data(workbuddy_data())
    assert panel._activity_view == "credits"

    provider_name = panel.provider_quick_combo.itemText(
        panel.provider_quick_combo.findData(provider_id)
    )
    window = QuotaWindow(f"{provider_id}-window", "每月额度", 20)
    data = sample_data()
    data.quota_windows = [window]
    data.quota_statistics = [
        QuotaMetric("套餐", "Pro"),
        QuotaMetric("额度", "$8.40"),
        QuotaMetric("Bonus", "$0.00"),
        QuotaMetric("Auto", "$6.20"),
        QuotaMetric("账期", "08-01 — 09-01"),
    ]
    data.quota_source = "interface"
    data.statistics_source = "interface"
    data.per_provider = [
        PerProviderData(
            provider_id,
            provider_name,
            quota_windows=[window],
            quota_statistics=list(data.quota_statistics),
            status="ok",
        )
    ]
    panel.update_data(data)

    # 积分模式不能残留到其他平台：标题、单位、活动视图和统计标题都要恢复。
    assert not panel.trend._credit_mode
    assert panel.trend.title.text() != "近 7 天积分消耗"
    assert panel.activity_title.text() == "Token 活动"
    assert panel._activity_view == "annual"
    assert panel.activity_stack.currentWidget() is panel.activity
    assert panel.statistics.title.text() == f"{provider_name} 使用统计"
    panel.close()


def test_workbuddy_old_cache_without_daily_items_keeps_month_unknown(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    summary_only = [
        QuotaMetric("本月消耗积分", "12.5", value_kind="credits"),
        QuotaMetric("今日消耗积分", "0", value_kind="credits"),
        QuotaMetric("本月调用次数", "4"),
        QuotaMetric("使用模型数", "1"),
        QuotaMetric("本月活跃天数", "3"),
    ]
    panel = MainPanel()
    panel.update_data(
        workbuddy_data(
            daily={},
            statistics=summary_only,
            statistics_source="cache",
            status="partial",
            errors=[FetchError("USAGE_INCOMPLETE", "WorkBuddy 使用明细", "未完整加载")],
        )
    )

    # 旧缓存有汇总但缺每日项：不能补零，也不能声称本月已完成统计。
    assert panel._credit_chart._values == {}
    assert panel._credit_chart._message == "本月暂无积分统计"
    assert panel.activity_summary.text() == "本月 · 2026年11月 · 统计待更新"
    assert panel.statistics._values[0].text() == "12.5"
    assert panel.status_text.text() == "余额已更新 · 使用统计来自缓存"
    panel.close()


def test_workbuddy_month_chart_thins_day_ticks_on_narrow_widths(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.show()
    try:
        panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
        panel.layout().activate()
        APP.processEvents()
        panel.update_data(workbuddy_data())
        chart = panel._credit_chart
        wide = [int(value) for value, _label in chart._day_ticks]
        # 根据整宽趋势卡的可用像素疏化，保留今天与月末。
        assert len(wide) < 30
        assert len(wide) >= 6
        assert WORKBUDDY_TODAY.day in wide
        assert 30 in wide
        assert wide == sorted(wide)

        panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
        panel.layout().activate()
        APP.processEvents()
        chart._apply_day_ticks()
        narrow = [int(value) for value, _label in chart._day_ticks]
        # 窗口收窄时刻度不会变多。
        assert len(narrow) <= len(wide)
        assert WORKBUDDY_TODAY.day in narrow
        assert 30 in narrow
        assert all(1 <= day <= 30 for day in narrow)
        assert narrow == sorted(narrow)
    finally:
        panel.close()


def test_month_chart_day_ticks_thin_by_available_pixels():
    # 面板左栏已缩到约 60%，独立校验“每刻度至少 22px”的疏化规则本身。
    chart = MonthlyCreditChart()
    values = {day: 1.0 for day in range(1, 31)}
    chart.resize(760, 140)
    chart.layout().activate()
    chart.set_data(values, days=30, today=11, year=2026, month=11)
    chart._apply_day_ticks()
    wide = [int(value) for value, _label in chart._day_ticks]
    assert wide == list(range(1, 31))

    chart.resize(260, 140)
    chart.layout().activate()
    chart._apply_day_ticks()
    narrow = [int(value) for value, _label in chart._day_ticks]
    assert len(narrow) < len(wide)
    assert 11 in narrow and 30 in narrow
    # 相邻刻度之间始终保持至少一个步长，标签不会互相覆盖。
    gaps = [b - a for a, b in zip(narrow, narrow[1:])]
    assert min(gaps) >= 2


def model_rows(panel) -> list[ModelCreditRow]:
    return panel.model_panel.list_widget.findChildren(ModelCreditRow)


def test_workbuddy_model_column_lists_models_with_credit_shares(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.show()
    APP.processEvents()
    panel.update_data(workbuddy_data(
        models=[("model-b", "10"), ("model-a", "20"), ("model-c", "5")],
        today_models=[("model-a", "3.5")],
    ))
    APP.processEvents()

    model = panel.model_panel
    assert not model.isHidden()
    assert model.period == "month"
    assert model.count.text() == "3 个模型"
    rows = model_rows(panel)
    # 按积分降序，同分再按名称；输入顺序故意打乱。
    assert [row.name_label.toolTip() for row in rows] == ["model-a", "model-b", "model-c"]
    assert [row.value_label.text() for row in rows] == ["20 积分", "10 积分", "5 积分"]
    # 分母是本月全部模型（35），不是首屏可见行。
    assert [row.share_label.text() for row in rows] == ["57.1%", "28.6%", "14.3%"]
    assert rows[0].bar.value() == 571
    # 独立的整月趋势保留在模型列表上方。
    assert panel._credit_chart is not None
    assert panel._credit_chart.parentWidget() is panel.trend_card
    assert not panel._credit_chart.isHidden()
    panel.close()


def test_workbuddy_model_column_switches_period_resets_scroll_and_keeps_month_chart(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    twelve = [(f"model-{index:02d}", str(30 - index)) for index in range(12)]
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.show()
    APP.processEvents()
    panel.update_data(workbuddy_data(models=twelve, today_models=[("model-00", "3")]))
    APP.processEvents()

    model = panel.model_panel
    month_values = dict(panel._credit_chart._values)
    chart_geometry = panel._credit_chart.geometry()
    card_height = panel.activity_card.height()
    assert len(model_rows(panel)) == 12
    scroll = model.scroll.verticalScrollBar()
    assert scroll.maximum() > 0
    scroll.setValue(scroll.maximum())
    assert scroll.value() > 0

    QTest.mouseClick(model.today_button, Qt.MouseButton.LeftButton)
    APP.processEvents()
    assert model.period == "today"
    assert model.today_button.isChecked()
    assert not model.month_button.isChecked()
    assert model.count.text() == "1 个模型"
    today_rows = model_rows(panel)
    assert [row.name_label.toolTip() for row in today_rows] == ["model-00"]
    assert today_rows[0].share_label.text() == "100.0%"
    # 切换模型时段后列表回到首行，卡片和趋势图均保持原位。
    assert scroll.value() == 0
    assert panel._credit_chart._values == month_values
    assert panel._credit_chart.geometry() == chart_geometry
    assert panel.activity_card.height() == card_height
    assert panel.body_scroll.verticalScrollBar().maximum() == 0

    model.select_range("month")
    APP.processEvents()
    assert model.period == "month"
    assert len(model_rows(panel)) == 12
    assert scroll.value() == 0
    panel.close()


def test_workbuddy_model_column_keeps_zero_rows_and_shows_period_empty_states(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.update_data(workbuddy_data(
        models=[("hy4-free", "0"), ("wb-lite", "0")], today_models=[],
    ))
    assert panel.model_panel.count.text() == "2 个模型"
    rows = model_rows(panel)
    assert [row.value_label.text() for row in rows] == ["0 积分", "0 积分"]
    # 合计为零时不出现 NaN，按 0% 展示。
    assert [row.share_label.text() for row in rows] == ["0.0%", "0.0%"]

    panel.model_panel.select_range("today")
    APP.processEvents()
    assert model_rows(panel) == []
    assert panel.model_panel.count.isHidden()
    assert panel.model_panel.empty_label.text() == "平台未返回模型明细"
    assert not panel.model_panel.empty_label.isHidden()
    panel.close()


def test_workbuddy_model_column_reports_month_empty_and_first_load(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.update_data(workbuddy_data(models=[], today_models=[]))
    assert panel.model_panel.empty_label.text() == "平台未返回模型明细"
    assert panel.model_panel.empty_label.isHidden() is False

    from config import runtime as config_manager

    original_get = config_manager.get
    monkeypatch.setattr(
        config_manager, "get",
        lambda key, default=None: "workbuddy" if key == "ACTIVE_PROVIDER"
        else original_get(key, default),
    )
    loading = MainPanel()
    loading.update_data(TokenData(), loading=True)
    assert loading.model_panel.empty_label.text() == "正在读取模型积分"
    loading.close()
    panel.close()


def test_workbuddy_model_column_marks_cache_periods_and_hides_stale_today(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.update_data(workbuddy_data(
        models=[("cached-model", "12")], today_models=[("cached-model", "2")],
        statistics_source="cache",
    ))
    assert panel.model_panel.count.text() == "1 个模型 · 缓存 · 2026年11月"
    panel.model_panel.select_range("today")
    APP.processEvents()
    assert panel.model_panel.count.text() == "1 个模型 · 缓存 · 2026-11-11"

    # 缓存停在昨天：本月仍可用，今日不能沿用昨天的模型。
    yesterday = {day: value for day, value in WORKBUDDY_DAILY.items() if day != "2026-11-11"}
    panel.update_data(workbuddy_data(
        daily=yesterday, models=[("cached-model", "12")], today_models=[("cached-model", "2")],
        statistics_source="cache",
    ))
    panel.model_panel.select_range("today")
    APP.processEvents()
    assert panel.model_panel.empty_label.text() == "使用明细暂不可用"
    assert model_rows(panel) == []
    panel.model_panel.select_range("month")
    APP.processEvents()
    assert panel.model_panel.count.text() == "1 个模型 · 缓存 · 2026年11月"

    # 跨月缓存：本月模型不属于当前月份，给出缓存月份而不是当作本月。
    october = {"2026-10-31": "4.7"}
    panel.update_data(workbuddy_data(
        daily=october, models=[("cached-model", "12")], today_models=[],
        statistics_source="cache",
    ))
    assert panel.model_panel.empty_label.text() == "统计待更新 · 缓存为 2026年10月"
    assert model_rows(panel) == []
    panel.close()


def test_workbuddy_model_column_elides_long_names_and_keeps_full_tooltip(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    long_name = "claude-sonnet-4.5-20260101-extended-thinking-preview-" * 3
    panel = MainPanel()
    panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    panel.show()
    APP.processEvents()
    panel.update_data(workbuddy_data(models=[(long_name, "9")], today_models=[]))
    APP.processEvents()

    row = model_rows(panel)[0]
    # 窄窗口下名称省略，但悬停仍是完整名称；数值与占比不受影响。
    assert row.name_label.text() != long_name
    assert row.name_label.text().endswith("…")
    assert row.name_label.toolTip() == long_name
    assert row.value_label.text() == "9 积分"
    assert row.share_label.text() == "100.0%"
    # 积分与占比右对齐到同一列，占比条不与百分比重叠。
    assert row.value_label.geometry().right() == row.share_label.geometry().right()
    assert row.bar.geometry().right() < row.share_label.geometry().left()
    panel.close()


def test_model_column_is_workbuddy_only_and_keeps_full_width_for_other_platforms(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)
    panel = MainPanel()
    panel.resize(PANEL_MAX_WIDTH, PANEL_HEIGHT)
    panel.show()
    APP.processEvents()
    panel.update_data(workbuddy_data())
    APP.processEvents()
    assert not panel.model_panel.isHidden()

    # 切换账号后只保留新账号的模型，不残留上一份列表。
    panel.update_data(workbuddy_data(models=[("other-account-model", "5")], today_models=[]))
    APP.processEvents()
    assert [row.name_label.toolTip() for row in model_rows(panel)] == ["other-account-model"]

    panel.update_data(sample_data())
    APP.processEvents()
    assert panel.model_panel.isHidden()
    assert panel.account_card.isVisible()
    assert panel.trend.isVisible()
    assert panel.credits_header.isHidden()
    assert "WorkBuddy" not in panel.balance_card.value.toolTip() + panel.month_card.value.toolTip()
    panel.close()


def test_workbuddy_purchased_credits_stay_visible_in_the_card_area(monkeypatch):
    monkeypatch.setattr("ui.qt_panel.china_today", lambda: WORKBUDDY_TODAY)

    def metrics_with(addon: str) -> list[QuotaMetric]:
        return [
            QuotaMetric("剩余积分", "4068.17", value_kind="credits"),
            QuotaMetric("平台奖励积分", "2368.17", "已用 31.83 / 总计 2400 积分",
                        value_kind="credits"),
            QuotaMetric("套餐基础积分", "500", "已用 0 / 总计 500 积分", value_kind="credits"),
            QuotaMetric("购买积分", addon, f"已用 0 / 总计 {addon} 积分", value_kind="credits"),
        ]

    panel = MainPanel()
    panel.update_data(workbuddy_data(metrics=metrics_with("1200")))
    # 自购积分并入余额说明，保留分组进度行的完整宽度。
    assert panel.today_card.title_label.text() == "剩余积分"
    assert not panel.today_card.detail.isHidden()
    assert panel.today_card.detail.text() == "含购买积分 1200"
    assert panel.today_card.value.toolTip() == "含购买积分 1200"
    assert [row.value.text() for row in panel.quota_rows] == ["500 / 500", "2368.17 / 2400"]
    panel.close()

    panel = MainPanel()
    panel.update_data(workbuddy_data(metrics=metrics_with("0")))
    assert panel.today_card.detail.isHidden()
    assert panel.today_card.title_label.text() == "剩余积分"
    panel.close()


def test_heatmap_leaves_background_transparent():
    from PySide6.QtGui import QImage, QRegion
    from ui.qt_heatmap import TokenActivityHeatmap

    heatmap = TokenActivityHeatmap()
    heatmap.resize(heatmap.minimumWidth(), heatmap.height())
    image = QImage(heatmap.size(), QImage.Format.Format_ARGB32_Premultiplied)
    image.fill(Qt.GlobalColor.transparent)
    heatmap.render(image, QPoint(), QRegion(), QWidget.RenderFlag.DrawChildren)

    # x < LEFT (2) 的左侧留白区域应完全透明。
    assert image.pixelColor(0, 2).alpha() == 0
    heatmap.close()


def test_panel_grab_preserves_glass_behind_heatmap():
    controller = configure_theme(APP, "dark")
    panel = MainPanel()
    panel.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    panel.update_data(sample_data())
    panel.show()
    APP.processEvents()
    try:
        assert panel.activity.isVisible()
        # 热力图滚到最右端，取右端留白像素与活动卡背景像素比对，确认没有挖出透明空洞。
        heatmap_point = panel.activity.mapTo(panel, QPoint(panel.activity.width() - 2, 2))
        card_point = panel.activity_card.mapTo(panel, QPoint(6, 6))

        controller.preview_appearance("dark", controller.tokens.accent, 70)
        APP.processEvents()
        low_image = panel.grab().toImage()
        assert low_image.pixelColor(heatmap_point).alpha() == low_image.pixelColor(card_point).alpha()
        assert low_image.pixelColor(heatmap_point).alpha() > 0

        panel.set_glass_blur(True)
        APP.processEvents()
        blur_image = panel.grab().toImage()
        assert blur_image.pixelColor(heatmap_point).alpha() == blur_image.pixelColor(card_point).alpha()
        assert 0 < blur_image.pixelColor(heatmap_point).alpha() < low_image.pixelColor(heatmap_point).alpha()
    finally:
        panel.set_glass_blur(False)
        controller.set_appearance("dark", controller.tokens.accent, 100)
        panel.close()
        controller.set_mode("dark")


def test_acrylic_support_detection_and_zero_hwnd_safety(monkeypatch):
    import sys
    from types import SimpleNamespace
    from PySide6.QtGui import QGuiApplication
    from ui.qt_backdrop import acrylic_supported, set_window_acrylic

    assert acrylic_supported() is False

    monkeypatch.setattr(QGuiApplication, "platformName", lambda: "windows")
    monkeypatch.setattr(sys, "getwindowsversion", lambda: SimpleNamespace(build=19045))
    assert acrylic_supported() is False

    assert set_window_acrylic(0, True) is False


def test_acrylic_remote_session_guard(monkeypatch):
    import ctypes
    import sys
    from ui.qt_backdrop import SM_REMOTESESSION, transparency_allowed

    remote = [1]
    asked: list[int] = []

    def get_metrics(index):
        asked.append(index)
        return remote[0]

    class _FakeUser32:
        GetSystemMetrics = staticmethod(get_metrics)

    monkeypatch.setattr(ctypes, "WinDLL", lambda *_args, **_kwargs: _FakeUser32())
    assert transparency_allowed() is False
    assert asked == [SM_REMOTESESSION]

    remote[0] = 0
    assert transparency_allowed() is True

    monkeypatch.setattr(sys, "platform", "linux")
    assert transparency_allowed() is False


def test_native_acrylic_uses_no_system_tint_and_clears_failed_backdrop(monkeypatch):
    import ctypes
    from types import SimpleNamespace
    from ui import qt_backdrop

    policies = []
    accept = True

    def set_composition(_hwnd, data):
        argument = ctypes.cast(data, ctypes.POINTER(qt_backdrop.WINDOWCOMPOSITIONATTRIBDATA)).contents
        policy = argument.Data.contents
        policies.append((policy.AccentState, policy.AccentFlags, policy.GradientColor))
        return accept

    user = SimpleNamespace(SetWindowCompositionAttribute=set_composition)
    dwm = SimpleNamespace(DwmSetWindowAttribute=lambda *_args: 0)
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_kwargs: user if name == "user32" else dwm)
    assert qt_backdrop.set_window_acrylic(1, True)
    assert policies == [(qt_backdrop.ACCENT_ENABLE_ACRYLICBLURBEHIND, 0, 0)]

    accept = False
    assert not qt_backdrop.set_window_acrylic(1, True)
    assert policies[-2:] == [(qt_backdrop.ACCENT_ENABLE_ACRYLICBLURBEHIND, 0, 0), (qt_backdrop.ACCENT_DISABLED, 0, 0)]


def test_floating_widget_toggles_acrylic_blur_on_expand_collapse_and_config_change(monkeypatch):
    from ui.qt_theme import theme_controller

    calls: list[tuple[int, bool]] = []
    allowed = [True]

    def fake_set_acrylic(hwnd: int, enabled: bool) -> bool:
        calls.append((hwnd, enabled))
        return enabled

    monkeypatch.setattr("ui.qt_widget.acrylic_supported", lambda: True)
    monkeypatch.setattr("ui.qt_widget.transparency_allowed", lambda: allowed[0])
    monkeypatch.setattr("ui.qt_widget.set_window_acrylic", fake_set_acrylic)
    monkeypatch.setattr(config_manager, "save_widget_position", lambda _x, _y: None)
    config_manager.save_config({"UI_GLASS_EFFECT": True})
    controller = configure_theme(APP, "dark")

    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            calls.clear()
            widget.expand_panel()
            assert widget.panel is not None
            assert calls[-1][1] is True
            assert widget.panel._glass_blur is True

            widget.collapse_panel()
            assert calls[-1][1] is False
            assert widget.panel._glass_blur is False

            widget.expand_panel()
            assert calls[-1][1] is True
            assert widget.panel._glass_blur is True

            theme_controller().set_mode("light")
            assert calls[-1][1] is True
            assert widget.panel._glass_blur is True

            allowed[0] = False
            widget._reapply_glass()
            assert calls[-1][1] is False
            assert widget.panel._glass_blur is False

            allowed[0] = True
            widget._reapply_glass()
            assert calls[-1][1] is True
            assert widget.panel._glass_blur is True

            config_manager.save_config({"UI_GLASS_EFFECT": False})
            widget._on_config_saved()
            assert calls[-1][1] is False
            assert widget.panel._glass_blur is False
        finally:
            controller.set_mode("dark")
            widget._closed = True
            widget.hide()


def test_trend_bars_use_monochrome_chart_while_minute_chart_keeps_accent():
    controller = configure_theme(APP, "dark")
    trend = TrendCard()
    minute = MinuteUsageChart()
    rows = [
        {
            "minute": 600,
            "token_type": "PROMPT_CACHE_MISS_TOKEN",
            "token_amount": 10,
        }
    ]
    try:
        tokens = current_theme()
        trend.set_rows(sample_data().daily_usage, date.today())
        brushes = trend._series.opts["brushes"]
        assert brushes
        # 前六天是同一档浅墨色，最后一天（今日）用强调色。
        chart_rgb = QColor(tokens.chart).getRgb()[:3]
        assert all(brush.color().getRgb()[:3] == chart_rgb for brush in brushes[:-1])
        assert len({brush.color().alpha() for brush in brushes[:-1]}) == 1
        assert brushes[-1].color().name().upper() == tokens.accent.upper()

        trend._hover_index = 0
        trend.refresh_theme()
        hovered = trend._series.opts["brushes"][0].color()
        assert hovered.alpha() > brushes[1].color().alpha()

        minute.set_rows(rows, "recorded", chart_type="bar")
        bar = minute._bars["PROMPT_CACHE_MISS_TOKEN"]
        assert bar.opts["brush"].color().name().upper() == tokens.accent.upper()
    finally:
        trend.close()
        minute.close()
        controller.set_mode("dark")


def test_settings_glass_effect_switch_round_trip_and_disabled_when_unsupported(monkeypatch):
    values = dict(DEFAULT_CONFIG)
    values["UI_GLASS_EFFECT"] = False

    monkeypatch.setattr("ui.qt_settings.acrylic_supported", lambda: True)
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.get", side_effect=values.get),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
        patch("ui.qt_settings.config_manager.save_config", side_effect=lambda data: values.update(data)),
    ):
        window = SettingsWindow()
        try:
            assert window.glass_effect_check.isEnabled()
            assert window.glass_effect_check.isChecked() is False
            window.glass_effect_check.setChecked(True)
            assert window._values()["UI_GLASS_EFFECT"] is True
        finally:
            window._save_pending = False
            window._save_timer.stop()
            window._appearance_save_timer.stop()
            window.close()

    monkeypatch.setattr("ui.qt_settings.acrylic_supported", lambda: False)
    with (
        patch("ui.qt_settings.config_manager.load_config", return_value=values),
        patch("ui.qt_settings.config_manager.all_config", return_value=values),
        patch("ui.qt_settings.config_manager.get", side_effect=values.get),
        patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
    ):
        unsupported_window = SettingsWindow()
        try:
            assert not unsupported_window.glass_effect_check.isEnabled()
        finally:
            unsupported_window._save_pending = False
            unsupported_window._save_timer.stop()
            unsupported_window._appearance_save_timer.stop()
            unsupported_window.close()


def test_portrait_panel_layout_budget_and_round_buttons():
    assert PANEL_MIN_WIDTH == 440
    assert PANEL_MAX_WIDTH == 560
    assert PANEL_HEIGHT == 577
    assert TOP_SECTION_HEIGHT == 194
    assert TREND_SECTION_HEIGHT == 90
    assert ACTIVITY_SECTION_HEIGHT == 165
    assert STATUS_SECTION_HEIGHT == 30

    panel = MainPanel()
    panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    panel.update_data(sample_data())
    panel.show()
    APP.processEvents()
    try:
        assert panel.width() == PANEL_MIN_WIDTH
        assert panel.height() == panel.preferred_height()
        header_y = panel.header.mapTo(panel, QPoint()).y()
        top_y = panel.top_section.mapTo(panel, QPoint()).y()
        trend_y = panel.trend_card.mapTo(panel, QPoint()).y()
        activity_y = panel.activity_card.mapTo(panel, QPoint()).y()
        status_y = panel._status_bar.mapTo(panel, QPoint()).y()
        assert header_y < top_y < trend_y < activity_y < status_y

        ratio = panel.main_card.width() / panel.account_card.width()
        assert abs(ratio - 255 / 169) <= 0.05

        panel.minute_activity_button.click()
        APP.processEvents()
        assert panel.height() == panel.preferred_height()

        round_buttons = (
            panel.pin_button,
            panel.close_button,
            panel.view_button,
            panel.refresh_button,
            panel.settings_button,
        )
        for button in round_buttons:
            diameter = 30 if button in (panel.pin_button, panel.close_button) else 28
            assert button.size() == QSize(diameter, diameter)
            assert button.iconSize() == QSize(16, 16)
        assert not hasattr(panel, "theme_segment")
    finally:
        panel.close()


@pytest.mark.parametrize("kind", ["amount", "quota"])
@pytest.mark.parametrize("language", ["zh-cn", "en", "ja"])
def test_portrait_panel_460px_does_not_clip_visible_labels_or_buttons(kind, language):
    from PySide6.QtCore import QRect
    from ui.i18n import configure_language

    controller = configure_language(APP, language)
    panel = MainPanel()
    panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    if kind == "amount":
        data = sample_data()
    else:
        windows = [
            QuotaWindow("codex-5h", "5 小时额度", 25, window_minutes=300),
            QuotaWindow("codex-week", "每周额度", 40, window_minutes=10080),
        ]
        metrics = [
            QuotaMetric("Credits", "$12.50"),
            QuotaMetric("套餐", "Plus"),
        ]
        stats = [
            QuotaMetric("累计 Token", "1.2B"),
            QuotaMetric("本月 Token", "240M"),
            QuotaMetric("近 7 天 Token", "52M"),
            QuotaMetric("活跃天数", "18"),
            QuotaMetric("模型数", "3"),
        ]
        data = TokenData(
            status="ok",
            last_success_at=datetime.now(),
            quota_windows=windows,
            quota_metrics=metrics,
            quota_statistics=stats,
            quota_source="interface",
            activity_source="interface",
            statistics_source="interface",
            daily_usage=sample_data().daily_usage,
            per_provider=[
                PerProviderData(
                    "codex",
                    "Codex",
                    quota_windows=windows,
                    quota_metrics=metrics,
                    quota_statistics=stats,
                    status="ok",
                )
            ],
        )
    panel.update_data(data)
    panel.show()
    APP.processEvents()
    try:
        containers = (
            panel.main_card,
            panel.account_card,
            panel.trend_card,
            panel.activity_card,
            panel._status_bar,
        )
        for container in containers:
            container_rect = container.rect()
            for child in [*container.findChildren(QLabel), *container.findChildren(QToolButton)]:
                if not child.isVisible():
                    continue
                # 排除位于 QScrollArea 视口内以及 pyqtgraph 内部的控件。
                parent = child.parentWidget()
                skip = False
                while parent is not None and parent is not container:
                    if isinstance(parent, (QScrollArea, pg.PlotWidget)):
                        skip = True
                        break
                    parent = parent.parentWidget()
                if skip:
                    continue
                rect = QRect(child.mapTo(container, QPoint()), child.size())
                assert container_rect.contains(rect), (
                    f"{kind}/{language}: {child.objectName() or child.text()!r} "
                    f"rect={rect} outside {container.objectName()}={container_rect}"
                )
    finally:
        panel.close()
        controller.set_language("zh-cn")


@pytest.mark.parametrize("language", ["zh-cn", "en", "ja", "ko"])
def test_inner_pages_fit_minimum_panel_width(language):
    from ui.i18n import configure_language

    controller = configure_language(APP, language)
    values = DEFAULT_CONFIG.copy()
    panel = MainPanel()
    panel.setFixedSize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    panel.show()
    try:
        with (
            patch("ui.qt_settings.config_manager.load_config", return_value=values),
            patch("ui.qt_settings.config_manager.all_config", return_value=values),
            patch("ui.qt_settings.config_manager.get", side_effect=values.get),
            patch("ui.qt_settings.config_manager.pending_data_dir", return_value=None),
            patch("ui.qt_settings.config_manager.save_config", side_effect=lambda changes: values),
            patch("ui.qt_settings.config_manager.validate_data_dir_target", return_value=config_manager.CONFIG_DIR),
        ):
            settings = SettingsWindow(panel, embedded=True)
            panel.show_settings(settings)
            # 按钮行按最宽状态检查：桌宠可更新且可卸载、软件更新可跳过。
            for button in (settings.pet_update_button, settings.pet_uninstall_button, settings.skip_update_button):
                button.show()
            try:
                for index in range(settings.tabs.count()):
                    settings.tabs.setCurrentIndex(index)
                    APP.processEvents()
                    page = settings.tabs.widget(index)
                    name = f"{language}/{settings.tabs.tabText(index)}"
                    assert page.widget().minimumSizeHint().width() <= page.viewport().width(), name
                    assert page.horizontalScrollBar().maximum() == 0, name
            finally:
                settings._save_pending = False
                settings._save_timer.stop()
                settings._appearance_save_timer.stop()

        panel._open_local_analytics()
        analytics = panel._local_analytics_dialog
        # 自定义日期和日志目录默认隐藏，展开后同样不能把页面撑出面板。
        analytics.period.setCurrentIndex(analytics.period.findData(-1))
        analytics.directory_button.setChecked(True)
        APP.processEvents()
        assert analytics.width() == panel.content_stack.width()
        assert analytics.minimumSizeHint().width() <= analytics.width(), language
    finally:
        panel.close()
        controller.set_language("zh-cn")


def test_pin_button_persists_auto_collapse_without_rescheduling_settings_save(monkeypatch):
    from PySide6.QtTest import QSignalSpy

    saved_values: list[bool] = []

    def fake_save_auto_collapse(enabled: bool) -> bool:
        saved_values.append(enabled)
        config_manager._config["PANEL_AUTO_COLLAPSE_ON_DEACTIVATE"] = enabled
        return enabled

    config_manager.save_config({"PANEL_AUTO_COLLAPSE_ON_DEACTIVATE": True})
    monkeypatch.setattr(config_manager, "save_panel_auto_collapse", fake_save_auto_collapse)

    with patch("ui.qt_widget.FloatingWidget.refresh"):
        widget = FloatingWidget()
        try:
            widget.expand_panel()
            panel = widget.panel
            assert panel is not None
            assert not panel.pin_button.isChecked()
            spy = QSignalSpy(panel.pin_toggled)

            widget.open_settings()
            settings = widget._settings_window
            assert settings is not None
            settings._save_pending = False
            settings._save_timer.stop()

            panel.pin_button.click()
            APP.processEvents()
            assert spy.count() == 1 and spy.at(0) == [True]
            assert saved_values == [False]
            assert "PANEL_AUTO_COLLAPSE_ON_DEACTIVATE" not in settings._values()
            assert not settings._save_pending
            assert not settings._save_timer.isActive()

            # 保存失败时按钮恢复原状态。
            def fail_save(_enabled: bool) -> bool:
                raise OSError("disk full")

            monkeypatch.setattr(config_manager, "save_panel_auto_collapse", fail_save)
            panel.pin_button.click()
            APP.processEvents()
            assert panel.pin_button.isChecked() is True

            config_manager.save_config({"PANEL_AUTO_COLLAPSE_ON_DEACTIVATE": True})
            widget._on_config_saved()
            assert not panel.pin_button.isChecked()
        finally:
            widget._closed = True
            widget.hide()


def test_embedded_settings_keep_fixed_size_and_anchor(tmp_path):
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch.object(config_manager, "WIDGET_STATE_PATH", tmp_path / "widget-state.json"),
        patch.object(FloatingWidget, "_work_area", return_value=WorkArea(0, 0, 1920, 1080)),
    ):
        widget = FloatingWidget()
        try:
            widget.move(1750, 120)
            widget.expand_panel()
            APP.processEvents()
            geometry = widget.geometry()
            assert widget._expand_horizontal == "left"
            assert widget.size() == QSize(460, PANEL_HEIGHT)

            widget.open_settings()
            APP.processEvents()
            assert widget.geometry() == geometry
            widget._settings_window.reject()
            APP.processEvents()
            assert widget.geometry() == geometry
        finally:
            widget._closed = True
            widget.hide()


def test_expanded_panel_height_clamps_to_work_area_with_vertical_scroll():
    with (
        patch("ui.qt_widget.FloatingWidget.refresh"),
        patch.object(FloatingWidget, "_work_area", return_value=WorkArea(0, 0, 1920, 480)),
    ):
        widget = FloatingWidget()
        try:
            widget.expand_panel()
            APP.processEvents()
            assert widget.height() == 464
            assert widget.panel is not None
            assert widget.panel.height() == 464
            assert widget.panel.body_scroll.verticalScrollBar().maximum() > 0
            status_bottom = (
                widget.panel._status_bar.mapTo(widget.panel, QPoint()).y()
                + widget.panel._status_bar.height()
            )
            assert status_bottom <= widget.panel.height()

            widget.panel.minute_activity_button.click()
            APP.processEvents()
            assert widget.height() == 464
            assert widget.panel.height() == 464
        finally:
            widget._closed = True
            widget.hide()


def test_status_bar_shows_compact_success_and_keeps_error_details():
    panel = MainPanel()
    panel.show()
    try:
        panel.update_data(sample_data())
        APP.processEvents()
        assert panel.status_text.isVisible()
        assert panel.status_dot.isVisible()
        assert panel.status_text.toolTip() == panel.updated_text.toolTip()

        not_configured = TokenData(
            status="not_configured",
            errors=[FetchError("NOT_CONFIGURED", "DeepSeek", "尚未配置凭据")],
            per_provider=[PerProviderData("deepseek", "DeepSeek", status="not_configured")],
        )
        panel.update_data(not_configured)
        APP.processEvents()
        assert panel.status_text.isVisible()
        assert panel.status_dot.isVisible()
        assert panel.status_text.text().startswith("尚未配置")
    finally:
        panel.close()


def test_compact_heatmap_omits_weekdays_and_fits_latest_weeks_in_the_panel():
    from PySide6.QtGui import QImage, QRegion
    from ui.qt_heatmap import TokenActivityHeatmap

    assert TokenActivityHeatmap.CELL == 9
    assert TokenActivityHeatmap.GAP == 3
    assert TokenActivityHeatmap.MIN_HORIZONTAL_GAP == 3
    assert TokenActivityHeatmap.LEFT == 2
    assert TokenActivityHeatmap.TOP == 16
    assert TokenActivityHeatmap.BOTTOM == 0

    heatmap = TokenActivityHeatmap()
    assert heatmap.height() == 100
    heatmap.resize(400, heatmap.height())
    image = QImage(heatmap.size(), QImage.Format.Format_ARGB32_Premultiplied)
    image.fill(Qt.GlobalColor.transparent)
    heatmap.render(image, QPoint(), QRegion(), QWidget.RenderFlag.DrawChildren)
    for x in range(2):
        for y in range(heatmap.height()):
            assert image.pixelColor(x, y).alpha() == 0
    heatmap.close()

    panel = MainPanel()
    panel.resize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    today = date.today()
    rows = [
        {"date": (today - timedelta(days=offset)).isoformat(), "tokens": 1000 * (offset + 1)}
        for offset in range(365)
    ]
    data = sample_data()
    data.daily_usage = rows
    panel.update_data(data)
    panel.show()
    APP.processEvents()
    try:
        panel.activity.grab()
        assert panel.activity_stack.currentWidget() is panel.activity
        assert panel.activity.width() == panel.activity_stack.width()
        assert len(panel.activity._hits) < 365
        assert panel.activity._hits[-1][1].date == today
    finally:
        panel.close()


def test_trend_card_seven_date_labels_share_a_plot_beside_one_summary():
    trend = TrendCard()
    today = date(2026, 12, 8)
    rows = [
        {"date": (today - timedelta(days=6 - i)).isoformat(), "cost_cny": float(i + 1), "tokens": (i + 1) * 1000}
        for i in range(7)
    ]
    try:
        trend.set_rows(rows, today=today, currency="CNY", token_mode=False)
        assert trend.total_value.text() == format_money(28.0, "CNY")
        assert trend.total_caption.text() == f"日均 {format_money(4.0, 'CNY')}"
        day_label = "今日" if today == date.today() else "12/08"
        assert trend.latest_value.text() == "2.8万 Token"
        assert trend.latest_value.parentWidget() is trend.total_value.parentWidget()
        assert not trend.plot.getAxis("left").isVisible()
        assert trend.plot.getAxis("bottom").isVisible()
        assert len(trend.plot.getAxis("bottom")._tickLevels[0]) == 7

        from ui.activity import compact_tokens

        trend.set_rows(rows, today=today, currency="CNY", token_mode=True)
        assert trend.total_value.text() == compact_tokens(28000)
        assert trend.latest_value.text() == f"{day_label} {compact_tokens(7000)}"

        trend.set_rows([], today=today)
        assert trend.total_value.text() == "--"
        assert trend.latest_value.text() == ""
        assert trend.total_caption.text() == ""
    finally:
        trend.close()


@pytest.mark.parametrize("view", ["annual", "minute"])
@pytest.mark.parametrize("language", ["zh-cn", "en", "ja"])
def test_portrait_panel_body_fits_viewport_without_scrollbars(view, language):
    import dataclasses
    from PySide6.QtCore import QRect
    from ui.i18n import configure_language

    controller = configure_language(APP, language)
    data = sample_data()
    if view == "minute":
        today = date.today().isoformat()
        minute_usage = []
        for index, minute in enumerate(range(0, 24 * 60, 60)):
            for token_type, amount in (
                ("PROMPT_CACHE_HIT_TOKEN", 3_400 + index * 620),
                ("PROMPT_CACHE_MISS_TOKEN", 2_100 + index * 540),
                ("RESPONSE_TOKEN", 1_200 + index * 410),
            ):
                minute_usage.append(
                    {"minute": minute, "token_type": token_type, "token_amount": amount}
                )
        data = dataclasses.replace(
            data,
            minute_usage=minute_usage,
            minute_cost_usage=[
                {"minute": minute, "cost_cny": Decimal("0.05")}
                for minute in range(0, 24 * 60, 60)
            ],
            minute_usage_status="estimated",
            minute_usage_date=today,
            minute_usage_days=[today],
            minute_usage_source="estimated",
        )
    panel = MainPanel()
    panel.update_data(data)
    if view == "minute":
        panel._set_activity_view("minute")
    panel.setFixedSize(PANEL_MIN_WIDTH, panel.preferred_height())
    panel.show()
    APP.processEvents()
    try:
        body = panel.body_scroll.widget()
        viewport = panel.body_scroll.viewport()
        # 设计高度下不出现纵向滚动条，主体也不能被内容撑得比视口宽。
        assert panel.body_scroll.verticalScrollBar().maximum() == 0
        assert body.width() == viewport.width()
        assert body.minimumSizeHint().width() <= viewport.width()
        for card in (panel.main_card, panel.account_card, panel.trend_card, panel.activity_card):
            rect = QRect(card.mapTo(viewport, QPoint()), card.size())
            assert viewport.rect().contains(rect), f"{view}/{language}: {rect} outside {viewport.rect()}"
    finally:
        panel.close()
        controller.set_language("zh-cn")


def test_provider_chip_strip_keeps_glass_behind_chips():
    controller = configure_theme(APP, "dark")
    panel = MainPanel()
    panel.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    panel.update_data(sample_data())
    panel.setFixedSize(PANEL_MIN_WIDTH, panel.preferred_height())
    panel.show()
    APP.processEvents()
    try:
        panel.set_glass_blur(True)
        APP.processEvents()
        image = panel.grab().toImage()
        assert not panel.provider_shortcuts.autoFillBackground()
        first_chip = next(iter(panel.provider_shortcuts.buttons.values()))
        # 两枚胶囊之间的空隙必须和面板留白处一样透出玻璃，不能被内容控件的底色盖住。
        gap = panel.provider_shortcuts.mapTo(panel, QPoint(first_chip.geometry().right() + 3, 15))
        # 顶部有一层自上而下变淡的光泽，留白取同一高度比较。
        padding = QPoint(4, gap.y())
        assert image.pixelColor(gap).alpha() == image.pixelColor(padding).alpha() < 255
    finally:
        panel.set_glass_blur(False)
        panel.close()
        controller.set_mode("dark")


def test_charts_declare_transparent_stylesheet_background():
    from ui.qt_panel import _make_plot_background_transparent

    plot = pg.PlotWidget()
    try:
        plot.setStyleSheet("border: 0;")
        _make_plot_background_transparent(plot)
        # Windows 11 样式下仅清空调色板，屏幕上仍会画出不透明的窗口色矩形。
        assert "background: transparent" in plot.styleSheet()
        assert "border: 0" in plot.styleSheet()
    finally:
        plot.close()

    panel = MainPanel()
    panel.update_data(sample_data())
    panel.show()
    APP.processEvents()
    try:
        assert "background: transparent" in panel.trend.plot.styleSheet()
    finally:
        panel.close()


def _quota_panel_data(provider_id, provider_name, windows, *, metrics=(), plan="", until=None):
    data = sample_data()
    data.quota_windows = list(windows)
    data.quota_metrics = list(metrics)
    data.account_plan = plan
    data.account_plan_active_until = until
    data.per_provider = [
        PerProviderData(
            provider_id,
            provider_name,
            quota_windows=list(windows),
            quota_metrics=list(metrics),
            account_plan=plan,
            account_plan_active_until=until,
        )
    ]
    return data


def test_quota_main_card_shows_primary_bar_and_secondary_window_rows():
    reset = datetime.now(timezone.utc) + timedelta(hours=3)
    windows = [
        QuotaWindow("seven_day", "每周额度", 61, resets_at=reset, window_minutes=10_080),
        QuotaWindow("five_hour", "5 小时额度", 93, resets_at=reset, window_minutes=300),
        QuotaWindow("seven_day_opus", "Opus 每周额度", 12, window_minutes=10_080),
        QuotaWindow("extra", "第四个窗口", 50),
    ]
    panel = MainPanel()
    panel.update_data(_quota_panel_data("claude", "Claude", windows, plan="Claude Max"))
    try:
        # 5 小时窗口固定为主额度：剩余比例、进度条和标题行右侧的重置时间。
        assert panel.today_card.title_label.text() == "5 小时额度"
        assert panel.today_card.value.text() == "7%"
        assert panel.quota_remaining_label.text() == "剩余"
        assert panel.today_card.detail.isHidden()
        assert "已用 93%" in panel.today_card.value.toolTip()
        assert not panel.quota_reset_label.isHidden()
        assert panel.quota_reset_label.text().endswith("后重置")
        assert not panel.quota_block.isHidden()
        assert panel.quota_bar.value() == 7
        assert panel.quota_bar.property("tone") == "low"
        # 其余窗口按原顺序最多两个，显示为细进度行。
        rows = panel.quota_rows
        assert rows[0].title_label.text() == "每周额度"
        assert rows[1].toolTip().startswith("Opus 每周额度")
        assert [row.value.text() for row in rows] == ["39%", "88%"]
        assert [row.bar.value() for row in rows] == [39, 88]
        assert [row.bar.property("tone") for row in rows] == ["normal", "normal"]
        assert "已用 61%" in rows[0].toolTip()
        assert all("第四个窗口" not in row.toolTip() for row in rows)
        # 账户卡只放账户信息，不再放额度窗口。
        assert not panel.account_title.isHidden()
        assert panel.balance_card.title_label.text() == "订阅套餐"
        assert panel.balance_card.value.text() == "Claude Max"
    finally:
        panel.close()


def test_quota_row_elides_long_window_titles_and_keeps_full_title_in_tooltip():
    from ui.qt_panel import QuotaRow

    row = QuotaRow()
    title = "gemini-2.5-flash-lite-preview-09-2025"
    row.set_window(title, 3, "已用 97% · 重置时间未知")
    try:
        text = row.title_label.text()
        assert text != title and text.endswith("…")
        assert row.title_label.fontMetrics().horizontalAdvance(text) <= QuotaRow.TITLE_WIDTH
        assert row.toolTip().startswith(title)
        assert row.value.text() == "3%"
        assert row.bar.value() == 3
        assert row.bar.property("tone") == "low"
    finally:
        row.close()


@pytest.mark.parametrize("width", [440, 460, 560])
def test_quota_panel_fits_real_rows_and_keeps_the_account_card_width(width, qtbot):
    panel = MainPanel()
    panel.resize(width, PANEL_HEIGHT)
    until = datetime(2027, 1, 5, 19, tzinfo=timezone.utc)
    week = QuotaWindow("week", "每周额度", 35, resets_at=until, window_minutes=10080)
    short = QuotaWindow("short", "5 小时额度", 18, resets_at=until, window_minutes=300)
    try:
        panel.show()
        data = _quota_panel_data("codex", "Codex", [week, short], plan="Pro", until=until,
                                 metrics=[QuotaMetric("Credits", "0")])
        data.quota_statistics = [
            QuotaMetric("累计 Token 数", "300.7亿"),
            QuotaMetric("峰值 Token 数", "39亿"),
            QuotaMetric("最长任务时长", "15时29分"),
        ]
        panel.update_data(data)
        APP.processEvents()
        full_top_height = panel.top_section.height()
        full_trend_height = panel.trend_card.height()
        assert [label.displayed_text() for label in panel.statistics._names[:3]] == ["累计 Token", "峰值 Token", "最长任务"]
        assert abs(panel.main_card.width() / panel.account_card.width() - 255 / 169) < 0.03
        assert panel.quota_rows[0].reset.isVisible()
        assert panel.quota_rows[0].reset.text() == "01/06 重置"
        assert panel.account_metric.value.text() == "0"
        assert panel.body_scroll.verticalScrollBar().maximum() == 0

        compact = _quota_panel_data("codex", "Codex", [week], plan="Pro", until=until)
        compact.quota_statistics = data.quota_statistics
        panel.update_data(compact)
        # 隐藏次级额度和 Credits 后，Qt 分别向卡片和滚动区派发布局事件。
        qtbot.waitUntil(lambda: panel.top_section.height() < full_top_height)
        assert panel.height() == panel.preferred_height()
        assert panel.quota_rows[0].isHidden()
        assert panel.account_metric.isHidden()
        assert panel.main_card.height() == panel.account_card.height() < full_top_height
        # 收起次要额度后七天概览仍受紧凑高度上限约束，不能吞掉所有空余空间。
        assert full_trend_height <= panel.trend_card.height() <= 108
        assert panel.body_scroll.verticalScrollBar().maximum() == 0
    finally:
        panel.close()


def test_codex_account_card_shows_plan_expiry_and_credits_together():
    from ui.formatting import format_plan_active_until

    until = datetime(2027, 1, 8, 12, tzinfo=timezone.utc)
    expiry = format_plan_active_until(until)
    windows = [
        QuotaWindow("five-hour", "5 小时额度", 18, window_minutes=300),
        QuotaWindow("weekly", "每周额度", 35, window_minutes=10_080),
    ]
    panel = MainPanel()
    try:
        panel.update_data(
            _quota_panel_data(
                "codex", "Codex", windows,
                metrics=[QuotaMetric("可用 Credits", "12.5")], plan="pro", until=until,
            )
        )
        assert panel.balance_card.value.text() == "pro"
        assert panel.account_art.text() == "CODEX · PRO"
        assert panel.month_card.value.text() == expiry
        assert panel.account_metric.title_label.text() == "可用 Credits"
        assert panel.account_metric.value.text() == "12.5"
        assert not panel.account_metric.isHidden()
        assert panel.quota_rows[0].title_label.text() == "每周额度"
        assert panel.quota_rows[1].isHidden()

        # 只有套餐和到期两项时仍各占一格，不合并。
        panel.update_data(_quota_panel_data("codex", "Codex", windows, plan="pro", until=until))
        assert panel.balance_card.title_label.text() == "订阅套餐"
        assert panel.balance_card.detail.text() == "Codex 订阅"
        assert panel.account_metric.isHidden()
        assert panel.month_card.title_label.text() == "套餐到期"
        assert panel.month_card.value.text() == expiry
    finally:
        panel.close()


def test_quota_account_card_hides_empty_slots_but_keeps_placeholders_before_data():
    windows = [
        QuotaWindow("pro", "gemini-2.5-pro", 40),
        QuotaWindow("flash", "gemini-2.5-flash", 5),
    ]
    panel = MainPanel()
    try:
        panel.update_data(_quota_panel_data("gemini", "Gemini", windows))
        # 有额度数据但没有套餐或指标时，不用“平台名 --”占满账户卡。
        assert panel.balance_card.isHidden()
        assert panel.month_card.isHidden()
        assert not panel.account_title.isHidden()

        panel.update_data(
            _quota_panel_data("gemini", "Gemini", windows, plan="Gemini Code Assist")
        )
        assert not panel.balance_card.isHidden()
        assert panel.balance_card.value.text() == "Gemini Code Assist"
        assert panel.month_card.isHidden()

        # 尚未取得任何额度数据时保留占位，加载完成前布局不跳动。
        panel.update_data(_quota_panel_data("gemini", "Gemini", []), loading=True)
        assert not panel.balance_card.isHidden()
        assert not panel.month_card.isHidden()
        assert panel.balance_card.value.text() == "--"
        assert panel.quota_block.isHidden()
        assert panel.quota_reset_label.isHidden()
    finally:
        panel.close()


def test_money_main_card_shows_today_tokens_and_drops_quota_widgets_after_switch():
    windows = [
        QuotaWindow("five-hour", "5 小时额度", 18, window_minutes=300),
        QuotaWindow("weekly", "每周额度", 35, window_minutes=10_080),
    ]
    panel = MainPanel()
    try:
        panel.update_data(_quota_panel_data("codex", "Codex", windows))
        assert not panel.quota_block.isHidden()

        data = sample_data()
        data.today_tokens = 280_000
        panel.update_data(data)
        assert panel.quota_block.isHidden()
        assert panel.quota_reset_label.isHidden()
        assert panel.account_title.isHidden()
        assert not panel.balance_card.isHidden()
        assert not panel.month_card.isHidden()
        assert panel.today_card.detail.text() == "28万 Token"
        assert not panel.today_card.detail.isHidden()
        # 余额不能折算 Token 时，平台的通用说明不占卡片空间。
        assert panel.balance_card.detail.isHidden()

        data.balance_tokens = 12_864_000
        panel.update_data(data)
        assert panel.balance_card.detail.text() == "约 1286.4万"
        assert not panel.balance_card.detail.isHidden()
    finally:
        panel.close()


@pytest.mark.parametrize("language", ["zh-cn", "en", "ja", "ko"])
def test_portrait_top_cards_fit_stage_two_content_at_minimum_width(language):
    from ui.i18n import configure_language

    reset = datetime.now(timezone.utc) + timedelta(days=2, hours=5)
    claude = _quota_panel_data(
        "claude",
        "Claude",
        [
            QuotaWindow("five_hour", "5 小时额度", 93, resets_at=reset, window_minutes=300),
            QuotaWindow("seven_day", "每周额度", 61, resets_at=reset, window_minutes=10_080),
            QuotaWindow("seven_day_opus", "Opus 每周额度", 100, window_minutes=10_080),
        ],
        plan="Claude Max",
    )
    claude.quota_statistics = [
        QuotaMetric("累计 Token 数", "11.4亿"),
        QuotaMetric("峰值 Token 数", "799.5万"),
        QuotaMetric("最长任务时长", "52分 35秒"),
    ]
    codex = _quota_panel_data(
        "codex",
        "Codex",
        [QuotaWindow("five-hour", "5 小时额度", 18, resets_at=reset, window_minutes=300)],
        metrics=[QuotaMetric("可用 Credits", "12.5")],
        plan="pro",
        until=reset + timedelta(days=30),
    )
    money = sample_data()
    money.today_tokens = 12_345_678
    money.balance_tokens = 98_765_432
    money.total_cost_cny = 570.92
    money.monthly_usage_tokens = 9_742_800
    controller = configure_language(APP, language)
    panel = MainPanel()
    panel.setFixedSize(PANEL_MIN_WIDTH, PANEL_HEIGHT)
    panel.show()
    try:
        for name, data in (("claude", claude), ("codex", codex), ("money", money)):
            panel.update_data(data)
            APP.processEvents()
            for card in (panel.main_card, panel.account_card):
                bottom = card.height() - card.layout().contentsMargins().bottom()
                for label in card.findChildren(QLabel):
                    if not label.isVisible() or not label.text():
                        continue
                    where = f"{language}/{name}: {label.objectName()} {label.text()!r}"
                    # 文字不能被截断，也不能超出卡片内容区（换行说明除外）。
                    if label.objectName() == "statLabel":
                        assert label.fontMetrics().horizontalAdvance(label.displayed_text()) <= label.width() + 1, where
                    elif label is panel.account_art:
                        # 卡面绘制时会缩字距、再省略品牌字样；完整套餐名仍在上方和悬停提示内。
                        assert label.toolTip().upper() == label.text(), where
                    elif not label.wordWrap():
                        assert label.sizeHint().width() <= label.width() + 1, where
                    top = label.mapTo(card, QPoint()).y()
                    assert top + label.height() <= bottom + 1, where
    finally:
        panel.close()
        controller.set_language("zh-cn")


def test_pin_button_shows_a_distinct_pinned_state():
    from ui.qt_theme import build_app_style

    panel = MainPanel()
    try:
        panel.set_pinned(False)
        unpinned_icon = panel.pin_button.icon().pixmap(16, 16).toImage()
        unpinned_tip = panel.pin_button.toolTip()
        panel.set_pinned(True)
        pinned_icon = panel.pin_button.icon().pixmap(16, 16).toImage()
        # 固定前后必须一眼可分：图标不同，且固定后的图标用强调色。
        assert pinned_icon != unpinned_icon
        accent = QColor(current_theme().accent)
        inked = [
            pinned_icon.pixelColor(x, y)
            for x in range(16)
            for y in range(16)
            if pinned_icon.pixelColor(x, y).alpha() == 255
        ]
        assert inked and all(color.rgb() == accent.rgb() for color in inked)
        assert panel.pin_button.toolTip() != unpinned_tip
        assert panel.pin_button.accessibleName() == "取消固定面板"
        style = build_app_style(current_theme())
        checked_rule = style.split('QToolButton#panelToolButton[variant="round"]:checked {', 1)[1].split("}", 1)[0]
        assert f"rgba({accent.red()}, {accent.green()}, {accent.blue()}, 56)" in checked_rule
        # 主题刷新后固定态保持。
        panel._refresh_icons()
        assert panel.pin_button.isChecked()
        assert panel.pin_button.icon().pixmap(16, 16).toImage() == pinned_icon
    finally:
        panel.close()


def test_settings_tab_scroll_buttons_show_arrows_and_never_cover_tabs():
    from PySide6.QtGui import QImage, QRegion
    from PySide6.QtWidgets import QTabWidget, QToolButton

    from ui.qt_settings import _SettingsTabBar

    # 和设置页相同的结构；宽度取到任何字体下页签都放不下，保证出现两端的滚动按钮。
    tabs = QTabWidget()
    tabs.setObjectName("settingsTabs")
    tabs.setTabBar(_SettingsTabBar(tabs))
    tabs.setDocumentMode(True)
    for title in ("账户连接", "多账户", "外观", "悬浮与启动", "桌宠", "采集与统计", "数据存储", "更新与关于"):
        tabs.addTab(QWidget(), title)
    tabs.resize(320, 200)
    tabs.show()
    APP.processEvents()
    try:
        bar = tabs.tabBar()
        bar.setCurrentIndex(0)
        APP.processEvents()
        assert sum(bar.tabSizeHint(index).width() for index in range(bar.count())) > bar.width()
        buttons = [button for button in bar.findChildren(QToolButton) if button.isVisible()]
        assert len(buttons) == 2
        left, right = sorted(buttons, key=lambda button: button.x())
        for button in (left, right):
            assert button.width() == 28
            image = button.grab().toImage()
            center = button.rect().center()
            # 箭头必须画得出来：按钮中心附近要有和底色明显不同的像素（原来只剩一个空胶囊）。
            tones = {
                image.pixelColor(center.x() + dx, center.y() + dy).lightness()
                for dx in range(-4, 5)
                for dy in range(-4, 5)
            }
            assert max(tones) - min(tones) > 60

        # 放不下的页签会滚到按钮下面：页签栏自身只画轨道，按钮范围内不能出现页签文字或底色。
        assert any(
            bar.tabRect(index).intersects(button.geometry())
            for index in range(bar.count())
            for button in (left, right)
        )
        image = QImage(bar.size(), QImage.Format.Format_ARGB32_Premultiplied)
        image.fill(Qt.GlobalColor.transparent)
        bar.render(image, QPoint(), QRegion(), QWidget.RenderFlag.DrawWindowBackground)
        track = QColor(current_theme().surface)
        for button in (left, right):
            area = button.geometry().intersected(bar.rect().adjusted(2, 2, -2, -2))
            for x in range(area.left(), area.right() + 1):
                for y in range(area.top(), area.bottom() + 1):
                    pixel = image.pixelColor(x, y)
                    if pixel.alpha() == 255:
                        assert abs(pixel.lightness() - track.lightness()) <= 40, (x, y, pixel.name())
    finally:
        tabs.close()
