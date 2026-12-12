"""Seven-day trends and monthly credit charts shared by the monitoring panel."""

from __future__ import annotations

from contextlib import suppress
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from math import ceil
from typing import cast

import pyqtgraph as pg
from PySide6.QtCore import QPoint, QPointF, QSignalBlocker, Qt, Signal
from PySide6.QtGui import QColor, QFont
from PySide6.QtWidgets import (
    QButtonGroup,
    QFrame,
    QGraphicsRectItem,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from api.providers import PROVIDERS
from ui.activity import compact_tokens
from ui.formatting import (
    format_codex_tokens,
    format_minute_money,
    format_money,
    format_money_axis,
    format_token_axis,
)
from ui.i18n import bind_text, tr
from ui.qt_theme import current_theme, model_usage_color, theme_controller
from ui.usage_chart import RoundedTrendBars, _make_plot_background_transparent


class MoneyAxis(pg.AxisItem):
    def __init__(self, *args, currency: str = "CNY", **kwargs):
        super().__init__(*args, **kwargs)
        self.currency = currency
        self.token_mode = False
        self.credit_mode = False

    def tickStrings(self, values, scale, spacing):
        if self.credit_mode:
            return [format_credit_number(value * scale) for value in values]
        if self.token_mode:
            return [tr(format_codex_tokens(value * scale)) for value in values]
        return [format_money_axis(value * scale, self.currency) for value in values]

    def setTicks(self, ticks) -> None:
        # 趋势图手工指定刻度；保留原文字，切换语言时只更新标签，不重置坐标范围。
        self._source_ticks = ticks
        self.refresh_language()

    def refresh_language(self) -> None:
        ticks = getattr(self, "_source_ticks", None)
        super().setTicks(
            None if ticks is None else [[(value, tr(label)) for value, label in level] for level in ticks]
        )


def format_credit_number(value: float) -> str:
    text = f"{float(value):.2f}".rstrip("0").rstrip(".")
    return "0" if text in {"", "-0"} else text


def credit_axis(maximum: float) -> tuple[list[float], float]:
    """Integral-looking credit axis: shortest nice step with at most five labels."""
    maximum = max(0.0, float(maximum))
    if maximum <= 0:
        return [0.0, 1.0], 1.0
    steps: list[float] = []
    for power in range(-2, 7):
        # 小于 1 时只需要整数倍的 1/2/5，避免出现 0.025 这类无法阅读的刻度。
        bases = (1, 2, 2.5, 5) if power >= 0 else (1, 2, 5)
        steps.extend(base * 10**power for base in bases)
    steps.sort()
    step = next((value for value in steps if ceil(maximum / value) <= 4), steps[-1])
    count = max(1, ceil(maximum / step))
    return [step * index for index in range(count + 1)], step * count


def _trend_plot() -> pg.PlotWidget:
    plot = pg.PlotWidget(axisItems={"left": MoneyAxis(orientation="left")})
    plot.setStyleSheet("border: 0;")
    plot.setMinimumHeight(40)
    plot.setMouseEnabled(x=False, y=False)
    plot.hideButtons()
    plot.setMenuEnabled(False)
    bind_text(plot, "", method="setToolTip")
    plot.hideAxis("left")
    font = QFont("Microsoft YaHei UI")
    font.setPixelSize(10)
    plot.getAxis("left").setTickFont(font)
    bottom = plot.getAxis("bottom")
    bottom.setTickFont(font)
    bottom.setHeight(16)
    bottom.setStyle(hideOverlappingLabels=False, tickLength=0, tickTextOffset=2)
    return plot


def _model_counts(row: dict) -> tuple[int, int, int, int, str]:
    hit = int(row.get("cache_hit_tokens", 0) or 0)
    miss = int(row.get("cache_miss_tokens", 0) or 0)
    output = int(row.get("output_tokens", 0) or 0)
    # 本机来源的总量可能还包含工具等其他分项，沿用日志给出的总数。
    total = int(row["total_tokens"]) if "local_detail" in row else hit + miss + output
    rate = "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%"
    return hit, miss, output, total, rate


class TrendUsageTooltip(QFrame):
    """Top-chart-owned tooltip; never competes with Qt's global QToolTip."""

    def __init__(self, parent: QWidget):
        super().__init__(parent)
        self.setObjectName("minuteTooltip")
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(9, 7, 9, 7)
        layout.setSpacing(4)

        header = QHBoxLayout()
        self.date_label = QLabel()
        self.date_label.setObjectName("minuteTooltipTitle")
        self.total_label = QLabel()
        self.total_label.setObjectName("minuteTooltipValue")
        header.addWidget(self.date_label)
        header.addStretch(1)
        header.addWidget(self.total_label)
        layout.addLayout(header)

        self.model_row = QWidget()
        model_layout = QHBoxLayout(self.model_row)
        model_layout.setContentsMargins(0, 0, 0, 0)
        model_name = bind_text(QLabel(), "模型")
        model_name.setObjectName("minuteTooltipMuted")
        self.model_label = QLabel()
        self.model_label.setTextFormat(Qt.TextFormat.PlainText)
        self.model_label.setObjectName("minuteTooltipValue")
        self.model_label.setWordWrap(False)
        self.model_label.setMaximumWidth(240)
        self.model_label.setSizePolicy(
            QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Fixed
        )
        self.model_label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        model_layout.addWidget(model_name)
        model_layout.addStretch(1)
        model_layout.addWidget(self.model_label)
        layout.addWidget(self.model_row)

        self.token_rows = QWidget()
        token_layout = QGridLayout(self.token_rows)
        token_layout.setContentsMargins(0, 0, 0, 0)
        token_layout.setHorizontalSpacing(7)
        token_layout.setVerticalSpacing(3)
        self.swatches: list[QLabel] = []
        self.value_labels: list[QLabel] = []
        for row, label in enumerate(("输入（命中缓存）", "输入（未命中缓存）", "输出")):
            swatch = QLabel()
            swatch.setFixedSize(8, 8)
            name = bind_text(QLabel(), label)
            name.setObjectName("minuteTooltipMuted")
            value = bind_text(QLabel(), "0")
            value.setObjectName("minuteTooltipValue")
            value.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
            token_layout.addWidget(swatch, row, 0)
            token_layout.addWidget(name, row, 1)
            token_layout.addWidget(value, row, 2)
            self.swatches.append(swatch)
            self.value_labels.append(value)
        layout.addWidget(self.token_rows)

        self.footer = QWidget()
        footer_layout = QVBoxLayout(self.footer)
        footer_layout.setContentsMargins(0, 0, 0, 0)
        footer_layout.setSpacing(4)
        divider = QFrame()
        divider.setObjectName("divider")
        divider.setFrameShape(QFrame.Shape.HLine)
        divider.setFixedHeight(1)
        footer_layout.addWidget(divider)
        rate_row = QHBoxLayout()
        rate_name = bind_text(QLabel(), "缓存命中率")
        rate_name.setObjectName("minuteTooltipMuted")
        self.rate_label = bind_text(QLabel(), "--")
        self.rate_label.setObjectName("minuteTooltipValue")
        rate_row.addWidget(rate_name)
        rate_row.addStretch(1)
        rate_row.addWidget(self.rate_label)
        footer_layout.addLayout(rate_row)
        cost_row = QHBoxLayout()
        self.cost_name = bind_text(QLabel(), "当日消耗金额")
        self.cost_name.setObjectName("minuteTooltipMuted")
        self.cost_label = bind_text(QLabel(), "--")
        self.cost_label.setObjectName("minuteTooltipCost")
        cost_row.addWidget(self.cost_name)
        cost_row.addStretch(1)
        cost_row.addWidget(self.cost_label)
        footer_layout.addLayout(cost_row)
        layout.addWidget(self.footer)
        self.hide()

    def show_at(self, plot: pg.PlotWidget, local: QPoint) -> None:
        # 提示框属于各自的图表卡片，在卡片边缘翻转并限制位置，避免挡住相邻卡片。
        card = self.parentWidget()
        if card is None:
            return
        layout = self.layout()
        if layout is not None:
            layout.activate()
        self.resize(self.sizeHint())
        anchor = plot.mapTo(card, local)
        x = anchor.x() + 10
        if x + self.width() > card.width() - 6:
            x = anchor.x() - self.width() - 10
        x = max(6, min(x, card.width() - self.width() - 6))
        y = max(6, min(anchor.y() + 8, card.height() - self.height() - 6))
        self.move(x, y)
        self.raise_()
        self.show()

    def set_simple(
        self, usage_date: date | None, value: str, date_text: str = ""
    ) -> None:
        bind_text(
            self.date_label,
            date_text or (usage_date.isoformat() if usage_date is not None else ""),
        )
        bind_text(self.total_label, value)
        self.model_row.hide()
        self.token_rows.hide()
        self.footer.hide()

    def set_model(self, usage_date: date, row: dict, currency: str) -> None:
        hit, miss, output, total, rate = _model_counts(row)
        bind_text(self.date_label, usage_date.strftime("%m/%d"))
        bind_text(self.total_label, f"总计 {compact_tokens(total)}")
        self.model_label.setText(str(row.get("model") or "unknown"))
        for label, value in zip(self.value_labels, (hit, miss, output)):
            bind_text(label, compact_tokens(value))
        bind_text(self.rate_label, rate)
        local = row.get("local_detail")
        bind_text(self.cost_name, "本机日志" if local else "当日消耗金额")
        bind_text(self.cost_label, local or format_minute_money(row.get("cost_cny"), currency))
        self.model_row.show()
        self.token_rows.show()
        self.footer.show()

    def refresh_colors(self, colors: tuple[QColor, QColor, QColor]) -> None:
        for swatch, color in zip(self.swatches, colors):
            swatch.setStyleSheet(f"background: {color.name()}; border-radius: 2px;")


def activity_mode_button(text: str, checked: bool = False) -> QPushButton:
    button = QPushButton()
    button.setObjectName("activityModeButton")
    bind_text(button, text)
    button.setCheckable(True)
    button.setChecked(checked)
    button.setAutoDefault(False)
    button.setCursor(Qt.CursorShape.PointingHandCursor)
    button.setFixedHeight(20)
    return button


def trend_summary_column(total: QLabel, caption: QLabel, latest: QLabel) -> QWidget:
    column = QWidget()
    column.setFixedWidth(104)
    layout = QVBoxLayout(column)
    layout.setContentsMargins(0, 0, 0, 0)
    layout.setSpacing(0)
    layout.addStretch(1)
    for label in (total, caption, latest):
        label.setObjectName("metricValue" if label is total else "metricDetail")
        label.setMinimumHeight(24 if label is total else 16)
        label.setTextFormat(Qt.TextFormat.PlainText)
        layout.addWidget(label)
    layout.addStretch(1)
    return column


class TrendCard(QFrame):
    """Seven-day amount/token trend with an optional per-model grouped view."""

    day_requested = Signal(str, object)
    BAR_WIDTH = 0.74
    MODEL_GROUP_WIDTH = 0.76

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("trendSection")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)

        heading = QHBoxLayout()
        heading.setContentsMargins(0, 0, 0, 0)
        self.title = bind_text(QLabel(), "近 7 天使用金额")
        self.title.setObjectName("cardTitle")
        self.title.setFixedHeight(18)
        heading.addWidget(self.title)
        heading.addStretch(1)
        self.view_segment = QFrame()
        self.view_segment.setObjectName("activityModeSegment")
        self.view_segment.setFixedSize(134, 24)
        segment_layout = QHBoxLayout(self.view_segment)
        segment_layout.setContentsMargins(1, 1, 1, 1)
        segment_layout.setSpacing(0)
        self._view_group = QButtonGroup(self)
        self._view_group.setExclusive(True)
        self.amount_button = self._view_button("金额趋势", 66)
        self.model_button = self._view_button("模型使用", 66)
        self._view_group.addButton(self.amount_button)
        self._view_group.addButton(self.model_button)
        segment_layout.addWidget(self.amount_button)
        segment_layout.addWidget(self.model_button)
        self.amount_button.clicked.connect(lambda: self._set_view("amount"))
        self.model_button.clicked.connect(lambda: self._set_view("model"))
        heading.addWidget(self.view_segment)
        self.view_segment.hide()
        layout.addLayout(heading)

        columns = QHBoxLayout()
        columns.setContentsMargins(0, 0, 0, 0)
        columns.setSpacing(12)

        self.total_value = bind_text(QLabel(), "--")
        self.total_caption = QLabel()
        self.latest_value = QLabel()
        columns.addWidget(trend_summary_column(self.total_value, self.total_caption, self.latest_value))

        center_col = QWidget()
        center_layout = QVBoxLayout(center_col)
        center_layout.setContentsMargins(0, 0, 0, 0)
        center_layout.setSpacing(2)

        self.legend_scroll = QScrollArea()
        self.legend_scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.legend_scroll.setWidgetResizable(False)
        self.legend_scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.legend_scroll.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.legend_scroll.setFixedHeight(18)
        self.legend_widget = QWidget()
        self.legend_layout = QHBoxLayout(self.legend_widget)
        self.legend_layout.setContentsMargins(0, 0, 0, 0)
        self.legend_layout.setSpacing(10)
        self.legend_scroll.setWidget(self.legend_widget)
        self.legend_widget.setAutoFillBackground(False)
        self.legend_scroll.viewport().setAutoFillBackground(False)
        self.legend_scroll.hide()
        center_layout.addWidget(self.legend_scroll)

        self.plot = _trend_plot()
        self.plot.showGrid(x=False, y=False)
        self.empty_label = bind_text(QLabel(self.plot), "近 7 天暂无模型用量")
        self.empty_label.setObjectName("muted")
        self.empty_label.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.empty_label.hide()

        left_axis = self.plot.getAxis("left")
        left_axis.setStyle(hideOverlappingLabels=False)
        left_axis.setWidth(44)
        left_axis.enableAutoSIPrefix(False)
        self.plot.showAxis("bottom")
        self.plot.getViewBox().setLimits(xMin=-0.5, xMax=6.5, yMin=0)

        self._dates: list[date] = []
        self._values: list[float] = []
        self._standard_rows: list[dict] = []
        self._daily_model_rows: list[dict] = []
        self._model_order: list[str] = []
        self._legend_labels: dict[str, QLabel] = {}
        self._bar_models: list[str] = []
        self._bar_positions: list[float] = []
        self._bar_rows: list[dict] = []
        self._bar_width = self.BAR_WIDTH
        self._currency = "CNY"
        self._token_mode = False
        self._credit_mode = False
        self._credit_texts: list[str] = []
        self._credit_empty_message = ""
        self._provider_id = ""
        self._view = "amount"
        self._view_by_provider: dict[str, str] = {}
        self._series: pg.BarGraphItem | None = None
        self._hover_index: int | None = None
        self.hover_tooltip = TrendUsageTooltip(self)
        scene = cast(pg.GraphicsScene, self.plot.scene())
        self._mouse_proxy = pg.SignalProxy(scene.sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved)
        scene.sigMouseClicked.connect(self._on_bar_clicked)
        center_layout.addWidget(self.plot, 1)
        columns.addWidget(center_col, 1)

        layout.addLayout(columns, 1)
        with suppress(RuntimeError):
            theme_controller().changed.connect(self.refresh_theme)
        self.set_rows([])

    @staticmethod
    def _view_button(text: str, width: int) -> QToolButton:
        button = QToolButton()
        button.setObjectName("activityModeButton")
        bind_text(button, text)
        button.setCheckable(True)
        button.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextOnly)
        button.setFixedSize(width, 22)
        return button

    def set_rows(
        self,
        rows: list[dict],
        today: date | None = None,
        currency: str = "CNY",
        token_mode: bool = False,
        *,
        model_rows: list[dict] | None = None,
        model_usage_enabled: bool = False,
        provider_id: str = "",
        credit_mode: bool = False,
        empty_message: str = "",
    ) -> None:
        self._currency = str(currency or "CNY").upper()
        self._token_mode = token_mode
        self._credit_mode = credit_mode
        self._credit_empty_message = empty_message
        self._provider_id = str(provider_id or "")
        self._standard_rows = list(rows)
        self._daily_model_rows = list(model_rows or [])
        current = today or date.today()
        self._dates = [current - timedelta(days=offset) for offset in range(6, -1, -1)]
        # 日志按设备统计，只有支持本机日志的订阅平台允许从日柱跳转。
        self._allow_local_details = token_mode and provider_id in {"codex", "claude", "gemini", "antigravity"}
        bind_text(self.amount_button, "用量趋势" if token_mode else "金额趋势")
        bind_text(self.plot, "点击柱形查看当天的本机用量，账户归属未知" if self._allow_local_details else "",
                  method="setAccessibleDescription")
        self.plot.viewport().unsetCursor()
        self.view_segment.setVisible(model_usage_enabled)
        self._view = (
            self._view_by_provider.get(self._provider_id, "amount")
            if model_usage_enabled
            else "amount"
        )
        amount_blocker = QSignalBlocker(self.amount_button)
        model_blocker = QSignalBlocker(self.model_button)
        self.amount_button.setChecked(self._view == "amount")
        self.model_button.setChecked(self._view == "model")
        del amount_blocker, model_blocker
        self._render()

    def _set_view(self, view: str) -> None:
        if view not in {"amount", "model"}:
            return
        self._view = view
        if self._provider_id:
            self._view_by_provider[self._provider_id] = view
        self._render()

    def _render(self) -> None:
        self._hide_hover()
        self.plot.clear()
        bind_text(self.plot, "", method='setToolTip')
        left_axis = self.plot.getAxis("left")
        left_axis.currency = self._currency
        model_mode = self._view == "model" and not self.view_segment.isHidden()
        left_axis.token_mode = self._token_mode or model_mode
        left_axis.credit_mode = self._credit_mode and not model_mode
        if model_mode:
            self._prepare_model_bars()
            bind_text(self.title, "近 7 天各模型 Token 使用量")
            bind_text(self.empty_label, "近 7 天暂无模型用量")
            self.legend_scroll.show()
            self.empty_label.setVisible(not self._model_order)
        else:
            by_date = {str(row.get("date")): row for row in self._standard_rows}
            if self._credit_mode:
                # 积分不能复用 Token 或金额字段；文本保留接口原始小数位用于悬停展示。
                raw_texts = [
                    str((by_date.get(day.isoformat()) or {}).get("credits", "") or "")
                    for day in self._dates
                ]
                self._values = []
                for text in raw_texts:
                    try:
                        amount = Decimal(text) if text else Decimal(0)
                    except (InvalidOperation, ValueError):
                        amount = Decimal(0)
                    self._values.append(
                        float(amount) if amount.is_finite() and amount > 0 else 0.0
                    )
                self._credit_texts = [
                    text or format_credit_number(value)
                    for text, value in zip(raw_texts, self._values)
                ]
            else:
                value_key = "tokens" if self._token_mode else "cost_cny"
                self._credit_texts = []
                self._values = [
                    float(by_date.get(day.isoformat(), {}).get(value_key, 0) or 0)
                    for day in self._dates
                ]
            self._bar_positions = [float(index) for index in range(7)]
            self._bar_rows = []
            self._bar_models = []
            self._bar_width = self.BAR_WIDTH
            if self._credit_mode:
                bind_text(self.title, "近 7 天积分消耗")
            else:
                bind_text(self.title, "近 7 天 Token 使用量" if self._token_mode else "近 7 天使用金额")
            self.legend_scroll.hide()
            self.empty_label.hide()
            provider_cls = PROVIDERS.get(self._provider_id)
            if self._credit_mode:
                if not self._standard_rows:
                    # 明细缺失时不能画成一张看似成功的全零积分图。
                    bind_text(self.empty_label, self._credit_empty_message or "暂无积分明细")
                    self.empty_label.show()
            elif provider_cls and provider_cls.support_description and not self._standard_rows:
                # 仅有额度或余额的平台没有历史明细，空图不能暗示真实用量为零。
                bind_text(self.empty_label, "平台未提供历史明细")
                self.empty_label.show()
        tokens = current_theme()
        bar_type = pg.BarGraphItem if model_mode else RoundedTrendBars
        self._series = bar_type(
            x=self._bar_positions,
            height=self._values,
            width=self._bar_width,
            pen=pg.mkPen(None),
            brush=pg.mkBrush(tokens.chart),
        )
        self.plot.addItem(self._series)
        self.plot.getAxis("bottom").setTicks(
            [[(index, day.strftime("%m/%d")) for index, day in enumerate(self._dates)]]
        )
        self.plot.getViewBox().setXRange(-0.5, 6.5, padding=0)
        maximum = max(self._values, default=0.0)
        token_axis = self._token_mode or model_mode
        if self._credit_mode and not model_mode:
            ticks, top = credit_axis(maximum)
            self.plot.getViewBox().setYRange(0, top, padding=0)
            self.plot.getAxis("left").setTicks(
                [[(value, format_credit_number(value)) for value in ticks]]
            )
        else:
            tick_max = max(1.0 if token_axis else 0.01, maximum)
            self.plot.getViewBox().setYRange(0, tick_max * 1.08 if maximum > 0 else tick_max, padding=0)
            self.plot.getAxis("left").setTicks(
                [[
                    (
                        tick_max * index / 3,
                        format_token_axis(tick_max * index / 3)
                        if token_axis
                        else format_money_axis(tick_max * index / 3, self._currency),
                    )
                    for index in range(4)
                ]]
            )
        self._hover_index = None
        self._update_summary_columns(model_mode)
        self._position_empty_label()
        self.refresh_theme()

    def _format_summary_value(self, value: float, *, model_mode: bool) -> str:
        if model_mode or self._token_mode:
            return compact_tokens(int(value))
        if self._credit_mode:
            return format_credit_number(value)
        return format_money(value, self._currency)

    def _update_summary_columns(self, model_mode: bool) -> None:
        has_data = bool(self._model_order) if model_mode else bool(self._standard_rows)
        if not has_data:
            bind_text(self.total_value, "--")
            bind_text(self.total_caption, "")
            bind_text(self.latest_value, "")
        else:
            total = sum(self._values)
            if model_mode:
                latest_iso = self._dates[-1].isoformat() if self._dates else ""
                latest = sum(
                    float(row.get("tokens", 0) or 0)
                    for row in self._bar_rows
                    if str(row.get("date", "")) == latest_iso
                )
            else:
                latest = self._values[-1] if self._values else 0.0
            total_text = self._format_summary_value(total, model_mode=model_mode)
            avg_text = self._format_summary_value(total / 7, model_mode=model_mode)
            latest_text = self._format_summary_value(latest, model_mode=model_mode)
            bind_text(self.total_value, total_text)
            bind_text(self.total_caption, lambda text=avg_text: tr("日均 {value}", value=text))
            day = self._dates[-1]
            # 金额卡的第三行展示同一七天窗口的 Token 总数；只提供金额的来源继续显示最近一天。
            daily_tokens = {}
            if not (self._token_mode or self._credit_mode or model_mode):
                daily_tokens = {row["date"]: row["tokens"] for row in self._standard_rows
                                if row.get("date") and row.get("tokens") is not None}
            totals = [daily_tokens[d.isoformat()] for d in self._dates if d.isoformat() in daily_tokens]
            if totals:
                bind_text(self.latest_value, f"{compact_tokens(sum(int(value) for value in totals))} Token")
            else:
                bind_text(self.latest_value, lambda: f"{tr('今日') if day == date.today() else day.strftime('%m/%d')} {tr(latest_text)}")

    def _prepare_model_bars(self) -> None:
        rows_by_date = {
            str(row.get("date")): row.get("models", [])
            for row in self._daily_model_rows
        }
        totals: dict[str, int] = {}
        lookup: dict[tuple[str, str], dict] = {}
        for day in self._dates:
            for raw in rows_by_date.get(day.isoformat(), []) or []:
                if not isinstance(raw, dict):
                    continue
                model = str(raw.get("model") or "unknown")
                row = dict(raw)
                row["model"] = model
                total = int(row.get("total_tokens", 0) or 0)
                totals[model] = totals.get(model, 0) + total
                lookup[(day.isoformat(), model)] = row
        self._model_order = sorted(totals, key=lambda model: (-totals[model], model))
        model_count = len(self._model_order)
        slot_width = self.MODEL_GROUP_WIDTH / max(1, model_count)
        self._bar_width = slot_width * 0.82 if model_count else self.BAR_WIDTH
        self._values = []
        self._bar_positions = []
        self._bar_models = []
        self._bar_rows = []
        for day_index, day in enumerate(self._dates):
            for model_index, model in enumerate(self._model_order):
                row = lookup.get(
                    (day.isoformat(), model),
                    {
                        "model": model,
                        "cache_hit_tokens": 0,
                        "cache_miss_tokens": 0,
                        "output_tokens": 0,
                        "total_tokens": 0,
                        "cost_cny": Decimal("0"),
                    },
                )
                offset = (model_index - (model_count - 1) / 2) * slot_width
                self._bar_positions.append(day_index + offset)
                self._values.append(float(row.get("total_tokens", 0) or 0))
                self._bar_models.append(model)
                self._bar_rows.append(row)
        self._rebuild_model_legend()

    def _rebuild_model_legend(self) -> None:
        while (item := self.legend_layout.takeAt(0)) is not None:
            widget = item.widget()
            if widget is not None:
                widget.deleteLater()
        self._legend_labels = {}
        for model in self._model_order:
            label = bind_text(QLabel(), f"■ {model}")
            label.setObjectName("muted")
            bind_text(label, model, method='setToolTip')
            bind_text(label, model, method='setAccessibleName')
            label.setStyleSheet(f"color: {self._model_color(model).name()};")
            self._legend_labels[model] = label
            self.legend_layout.addWidget(label)
        self.legend_layout.addStretch(1)
        self.legend_widget.adjustSize()

    def _model_color(self, model: str) -> QColor:
        return model_usage_color(model, single=len(self._model_order) == 1)

    @staticmethod
    def _token_colors() -> tuple[QColor, QColor, QColor]:
        tokens = current_theme()
        return (
            QColor(tokens.accent).lighter(145),
            QColor(tokens.accent),
            QColor(tokens.accent).darker(130),
        )

    def refresh_theme(self) -> None:
        tokens = current_theme()
        _make_plot_background_transparent(self.plot)
        left_axis = self.plot.getAxis("left")
        bottom_axis = self.plot.getAxis("bottom")
        left_axis.setTextPen(pg.mkPen(tokens.subtext))
        bottom_axis.setTextPen(pg.mkPen(tokens.subtext))
        axis_color = QColor(tokens.border)
        axis_color.setAlpha(96)
        left_axis.setPen(pg.mkPen(axis_color))
        bottom_axis.setPen(pg.mkPen(None))
        model_mode = self._view == "model" and not self.view_segment.isHidden()
        if self._series is not None and model_mode:
            colors = [self._model_color(model) for model in self._bar_models]
            if self._hover_index is not None:
                colors[self._hover_index] = (
                    QColor(tokens.accent_hover)
                    if len(self._model_order) == 1
                    else colors[self._hover_index].lighter(125)
                )
            if colors:
                self._series.setOpts(
                    pens=[pg.mkPen(color) for color in colors],
                    brushes=[pg.mkBrush(color) for color in colors],
                )
            for model, label in self._legend_labels.items():
                label.setStyleSheet(f"color: {self._model_color(model).name()};")
        elif isinstance(self._series, RoundedTrendBars) and self._values:
            self._series.set_highlights(len(self._values) - 1, self._hover_index)
        self.hover_tooltip.refresh_colors(self._token_colors())

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._position_empty_label()

    def _position_empty_label(self) -> None:
        self.empty_label.adjustSize()
        self.empty_label.move(
            max(0, (self.plot.width() - self.empty_label.width()) // 2),
            max(0, (self.plot.height() - self.empty_label.height()) // 2),
        )

    def _bar_at(self, scene_pos: QPointF) -> int | None:
        view_box = self.plot.getViewBox()
        if not self._bar_positions or not view_box.sceneBoundingRect().contains(scene_pos):
            return None
        point = view_box.mapSceneToView(scene_pos)
        index = min(
            range(len(self._bar_positions)),
            key=lambda candidate: abs(point.x() - self._bar_positions[candidate]),
        )
        height = self._values[index]
        if (
            abs(point.x() - self._bar_positions[index]) > self._bar_width / 2
            or height <= 0
            or not 0 <= point.y() <= height
        ):
            return None
        return index

    def _on_bar_clicked(self, event) -> None:
        if event.button() != Qt.MouseButton.LeftButton or not self._allow_local_details:
            return
        # 点击坐标独立命中，避免快速移动后误用限帧悬停事件中的日期。
        index = self._bar_at(event.scenePos())
        if index is not None and self._view == "model":
            # 分组柱按日期和模型展开，切回本机统计时先还原日期下标。
            index //= max(1, len(self._model_order))
        if index is not None and index < len(self._dates):
            self._hide_hover()
            self.day_requested.emit(self._provider_id, self._dates[index])

    def _on_mouse_moved(self, event) -> None:
        scene_pos = event[0]
        index = self._bar_at(scene_pos)
        if index is None:
            self._hide_hover()
            return
        if self._hover_index != index:
            self._hover_index = index
            if self._allow_local_details:
                self.plot.viewport().setCursor(Qt.CursorShape.PointingHandCursor)
            # 鼠标在同一柱内移动只需跟随提示位置，避免反复重绘整组柱子。
            self.refresh_theme()
        local = self.plot.mapFromScene(scene_pos)
        self._show_tooltip(index, local)

    def _show_tooltip(self, index: int, local: QPoint) -> None:
        if self._view == "model" and not self.view_segment.isHidden():
            day_index = index // max(1, len(self._model_order))
            self.hover_tooltip.set_model(
                self._dates[day_index], self._bar_rows[index], self._currency
            )
        else:
            value_text = (
                f"{self._credit_texts[index]} 积分"
                if self._credit_mode
                else format_codex_tokens(self._values[index])
                if self._token_mode
                else format_money(self._values[index], self._currency)
            )
            self.hover_tooltip.set_simple(self._dates[index], value_text)
        self.hover_tooltip.show_at(self.plot, local)

    def _hide_hover(self) -> None:
        had_hover = self._hover_index is not None
        self._hover_index = None
        self.hover_tooltip.hide()
        if had_hover:
            self.plot.viewport().unsetCursor()
            self.refresh_theme()

    def tooltip_text(self, index: int) -> str:
        if self._view == "model" and not self.view_segment.isHidden():
            day_index = index // max(1, len(self._model_order))
            row = self._bar_rows[index]
            hit, miss, output, total, rate = _model_counts(row)
            cost = row.get("local_detail") or f"当日消耗金额　{format_minute_money(row.get('cost_cny'), self._currency)}"
            return (
                f"{self._dates[day_index].strftime('%m/%d')}　总计 {compact_tokens(total)}\n"
                f"模型　{row.get('model') or 'unknown'}\n"
                f"输入（命中缓存）　{compact_tokens(hit)}\n"
                f"输入（未命中缓存）　{compact_tokens(miss)}\n"
                f"输出　{compact_tokens(output)}\n"
                f"缓存命中率　{rate}\n"
                f"{cost}"
            )
        if self._token_mode:
            return (
                f"{self._dates[index].isoformat()}\n"
                f"Token：{format_codex_tokens(self._values[index])}"
            )
        if self._credit_mode:
            return (
                f"{self._dates[index].isoformat()}\n"
                f"积分：{self._credit_texts[index]}"
            )
        return (
            f"{self._dates[index].isoformat()}\n"
            f"使用金额：{format_money(self._values[index], self._currency)}"
        )


class MonthlyCreditChart(QWidget):
    """Current-month credit bars; days without a reported value stay unknown."""

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        layout = QHBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(12)
        self.total_value = QLabel()
        self.total_caption = QLabel()
        self.latest_value = QLabel()
        self.summary = trend_summary_column(self.total_value, self.total_caption, self.latest_value)
        self.summary.hide()
        layout.addWidget(self.summary)
        self.plot = _trend_plot()
        self.empty_label = bind_text(QLabel(), "本月暂无积分统计")
        self.empty_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.empty_label.setObjectName("muted")
        self.empty_label.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.empty_label.hide()
        layout.addWidget(self.plot, 1)
        layout.addWidget(self.empty_label, 1)

        self.hover_tooltip = TrendUsageTooltip(self)
        self._days = 30
        self._today = 0
        self._year = 0
        self._month = 0
        self._message = ""
        self._values: dict[int, float] = {}
        self._day_ticks: list[tuple[float, str]] = []
        self._series: RoundedTrendBars | None = None
        self._today_band: QGraphicsRectItem | None = None
        self._hover_day: int | None = None
        scene = cast(pg.GraphicsScene, self.plot.scene())
        self._mouse_proxy = pg.SignalProxy(scene.sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved)
        with suppress(RuntimeError):
            theme_controller().changed.connect(self.refresh_theme)
        self._render()

    def set_data(
        self,
        values: dict[int, float],
        *,
        days: int,
        today: int = 0,
        year: int = 0,
        month: int = 0,
        message: str = "",
        month_total: Decimal | None = None,
    ) -> None:
        self._values = {
            int(day): max(0.0, float(value))
            for day, value in values.items()
            if 1 <= int(day) <= days
        }
        self._days = max(1, int(days))
        self._today = int(today)
        self._year = int(year)
        self._month = int(month)
        self._message = message
        # 缓存可能只包含部分日期，不能用它推算本月合计和日均。
        self.summary.setVisible(month_total is not None and today > 0)
        if month_total is not None and today > 0:
            total = float(month_total)
            latest = format_credit_number(self._values.get(today, 0))
            bind_text(self.total_value, format_credit_number(total))
            bind_text(self.total_caption, lambda: tr("日均 {value}", value=format_credit_number(total / today)))
            bind_text(self.latest_value, lambda: f"{tr('今日')} {latest}")
        self._render()

    def _render(self) -> None:
        self._hide_hover()
        self.plot.clear()
        self._series = None
        self._today_band = None
        days = [day for day in sorted(self._values)]
        tokens = current_theme()
        maximum = max(self._values.values(), default=0.0)
        ticks, top = credit_axis(maximum)
        today_height = self._values.get(self._today, 0.0)
        if 1 <= self._today <= self._days and today_height > 0:
            # 今天只做轻微标记：与当天柱子等高的淡色外框。高度跟柱子走，
            # 不会在柱顶上方露出一截，避免被读成“柱子被接了一段”。
            band = QGraphicsRectItem(self._today - 0.47, 0, 0.94, today_height)
            band.setPen(pg.mkPen(None))
            band.setZValue(-10)
            self._today_band = band
            self.plot.addItem(band)
        if days:
            # 空序列不创建 BarGraphItem：pyqtgraph 会对空 pens 列表取上次循环变量。
            self._series = RoundedTrendBars(
                x=days,
                height=[self._values[day] for day in days],
                width=0.62,
                pen=pg.mkPen(None),
                brush=pg.mkBrush(tokens.chart),
            )
            self.plot.addItem(self._series)
        self.plot.getViewBox().setYRange(0, top, padding=0)
        self.plot.getAxis("left").setTicks(
            [[(value, format_credit_number(value)) for value in ticks]]
        )
        self.plot.getViewBox().setXRange(0.35, self._days + 0.65, padding=0)
        self._apply_day_ticks()
        bind_text(self.empty_label, self._message)
        self.empty_label.setVisible(bool(self._message))
        self.plot.setVisible(not self._message)
        self.refresh_theme()

    DAY_TICK_MIN_PX = 22

    def _apply_day_ticks(self) -> None:
        # 按“每个刻度至少 22px”疏化，窄窗口也不会把 28/30 个日期挤成一排。
        width = max(1, self.plot.width())
        step = max(1, ceil(self._days * self.DAY_TICK_MIN_PX / width))
        days = {day for day in range(1, self._days + 1) if day % step == 0}
        if 1 <= self._today <= self._days:
            days.add(self._today)
            # 今天强制显示后，与它相距不足一个步长的邻居会与“今天”标签重叠。
            days = {
                day for day in days
                if day == self._today or abs(day - self._today) >= step
            }
        # 补月末时也要留出一段间距；今天紧挨月末时优先保留今天。
        if not 0 < self._days - self._today < step:
            days = {day for day in days if self._days - day >= step}
            days.add(self._days)
        ticks = [(float(day), str(day)) for day in sorted(days)]
        self._day_ticks = ticks
        self.plot.getAxis("bottom").setTicks([ticks])

    def _day_text(self, day: int) -> str:
        return f"{self._year:04d}-{self._month:02d}-{day:02d}"

    def refresh_theme(self) -> None:
        tokens = current_theme()
        _make_plot_background_transparent(self.plot)
        bottom_axis = self.plot.getAxis("bottom")
        bottom_axis.setTextPen(pg.mkPen(tokens.subtext))
        bottom_axis.setPen(pg.mkPen(None))
        if self._today_band is not None:
            # 外框只有几个像素宽，透明度要比整列底纹稍高才看得出是“今天”。
            band_color = QColor(tokens.accent)
            band_color.setAlpha(62 if tokens.name == "dark" else 52)
            self._today_band.setBrush(pg.mkBrush(band_color))
        if self._series is not None:
            days = sorted(self._values)
            today = days.index(self._today) if self._today in days else None
            highlight = days.index(self._hover_day) if self._hover_day in days else None
            self._series.set_highlights(today, highlight)
        self.hover_tooltip.refresh_colors(TrendCard._token_colors())

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._apply_day_ticks()

    def _on_mouse_moved(self, event) -> None:
        scene_pos = event[0]
        view_box = self.plot.getViewBox()
        if not view_box.sceneBoundingRect().contains(scene_pos):
            self._hide_hover()
            return
        point = view_box.mapSceneToView(scene_pos)
        day = int(round(point.x()))
        if day not in self._values:
            self._hide_hover()
            return
        height = self._values[day]
        if abs(point.x() - day) > 0.31 or (height > 0 and not 0 <= point.y() <= height):
            self._hide_hover()
            return
        if self._hover_day != day:
            self._hover_day = day
            self.refresh_theme()
        self._show_tooltip(day, self.plot.mapFromScene(scene_pos))

    def _show_tooltip(self, day: int, local: QPoint) -> None:
        self.hover_tooltip.set_simple(
            None,
            f"{format_credit_number(self._values[day])} 积分",
            self._day_text(day),
        )
        self.hover_tooltip.show_at(self.plot, local)

    def _hide_hover(self) -> None:
        had_hover = self._hover_day is not None
        self._hover_day = None
        self.hover_tooltip.hide()
        if had_hover:
            self.refresh_theme()

    def tooltip_text(self, day: int) -> str:
        if day not in self._values:
            return ""
        return f"{self._day_text(day)}\n积分：{format_credit_number(self._values[day])}"


class ModelCreditRow(QWidget):
    """One ranked model: name, credits and share; long names are elided with a tooltip."""

    SHARE_WIDTH = 42

    def __init__(
        self, name: str, credits: Decimal, share: float, parent: QWidget | None = None
    ) -> None:
        super().__init__(parent)
        self._name = name
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 1, 0, 1)
        layout.setSpacing(1)

        top = QHBoxLayout()
        top.setContentsMargins(0, 0, 0, 0)
        top.setSpacing(8)
        self.name_label = QLabel()
        self.name_label.setObjectName("modelCreditName")
        self.name_label.setTextFormat(Qt.TextFormat.PlainText)
        # 名称列必须允许被压缩，否则长模型名会把滚动区撑宽、跳过省略逻辑。
        self.name_label.setMinimumWidth(1)
        self.name_label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        bind_text(self.name_label, name, method="setToolTip")
        bind_text(self.name_label, name, method="setAccessibleName")
        self.value_label = QLabel(tr("{value} 积分", value=format_credit_number(float(credits))))
        self.value_label.setObjectName("modelCreditValue")
        self.value_label.setTextFormat(Qt.TextFormat.PlainText)
        self.value_label.setAlignment(
            Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
        )
        self.value_label.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Preferred)
        top.addWidget(self.name_label, 1)
        top.addWidget(self.value_label, 0)

        bottom = QHBoxLayout()
        bottom.setContentsMargins(0, 0, 0, 0)
        bottom.setSpacing(8)
        self.bar = QProgressBar()
        self.bar.setObjectName("modelCreditBar")
        self.bar.setRange(0, 1000)
        self.bar.setValue(round(max(0.0, min(100.0, float(share))) * 10))
        self.bar.setTextVisible(False)
        self.bar.setFixedHeight(4)
        self.bar.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        bind_text(self.bar, f"{name} 占比", method="setAccessibleName")
        self.share_label = QLabel(f"{share:.1f}%")
        self.share_label.setObjectName("modelCreditShare")
        self.share_label.setAlignment(
            Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
        )
        self.share_label.setFixedWidth(self.SHARE_WIDTH)
        bottom.addWidget(self.bar, 1)
        bottom.addWidget(self.share_label, 0)

        layout.addLayout(top)
        layout.addLayout(bottom)
        self._apply_elide()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._apply_elide()

    def _apply_elide(self) -> None:
        # 名称列由布局决定宽度，只能按实际可用像素省略；完整名称始终在提示中。
        width = self.name_label.width()
        if width <= 0:
            return
        self.name_label.setText(
            self.name_label.fontMetrics().elidedText(
                self._name, Qt.TextElideMode.ElideRight, width
            )
        )


class ModelCreditPanel(QFrame):
    """Full-width model credit ranking with independent period selection."""

    range_changed = Signal(str)
    scroll: QScrollArea

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("modelCreditPanel")
        self._range = "month"
        self._signature: tuple | None = None
        self._count_text = ""
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(4)

        header = QHBoxLayout()
        header.setContentsMargins(0, 0, 0, 0)
        header.setSpacing(8)
        self.title = bind_text(QLabel(), "模型积分消耗")
        self.title.setObjectName("cardTitle")
        self.title.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Preferred)
        self.count = QLabel()
        self.count.setObjectName("activitySummary")
        self.count.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Preferred)
        self.count.hide()

        self.range_segment = QFrame()
        self.range_segment.setObjectName("activityModeSegment")
        self.range_segment.setFixedHeight(24)
        range_layout = QHBoxLayout(self.range_segment)
        range_layout.setContentsMargins(1, 1, 1, 1)
        range_layout.setSpacing(0)
        self.range_group = QButtonGroup(self)
        self.range_group.setExclusive(True)
        self.month_button = self._range_button("本月", "month", True)
        self.today_button = self._range_button("今日", "today", False)
        for button in (self.month_button, self.today_button):
            self.range_group.addButton(button)
            range_layout.addWidget(button)

        header.addWidget(self.title)
        header.addWidget(self.range_segment)
        header.addStretch(1)
        header.addWidget(self.count)
        layout.addLayout(header)

        self.scroll = QScrollArea()
        self.scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll.setWidgetResizable(True)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.scroll.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAsNeeded)
        self.list_widget = QWidget()
        self.rows_layout = QVBoxLayout(self.list_widget)
        self.rows_layout.setContentsMargins(0, 0, 0, 0)
        self.rows_layout.setSpacing(7)
        self.scroll.setWidget(self.list_widget)
        # QScrollArea 安装内容后会启用自动填充，白色视口会遮住玻璃卡片。
        self.list_widget.setAutoFillBackground(False)
        self.scroll.viewport().setAutoFillBackground(False)
        self.scroll.setStyleSheet("QScrollArea { background: transparent; border: 0; }")
        layout.addWidget(self.scroll, 1)

        self.empty_label = QLabel(self.list_widget)
        self.empty_label.setObjectName("muted")
        self.empty_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.empty_label.setWordWrap(True)
        self.empty_label.hide()

    def _range_button(self, text: str, key: str, checked: bool = False) -> QPushButton:
        button = activity_mode_button(text, checked)
        bind_text(button, text, method="setAccessibleName")
        button.clicked.connect(lambda _checked=False, value=key: self.select_range(value))
        return button

    def select_range(self, key: str) -> None:
        key = "today" if key == "today" else "month"
        (self.today_button if key == "today" else self.month_button).setChecked(True)
        if key == self._range:
            return
        self._range = key
        self._signature = None
        self.range_changed.emit(key)

    def set_period(self, key: str) -> None:
        """Reset to the default period without going through the click handler."""
        key = "today" if key == "today" else "month"
        if key == self._range:
            return
        self._range = key
        self._signature = None
        (self.today_button if key == "today" else self.month_button).setChecked(True)

    @property
    def period(self) -> str:
        return self._range

    def set_view(
        self,
        rows: list[tuple[str, Decimal]],
        *,
        message: str = "",
        count_text: str = "",
        count_tooltip: str = "",
        reset_scroll: bool = False,
    ) -> None:
        signature = (self._range, message, count_text, tuple(rows))
        if signature == self._signature and not reset_scroll:
            return
        self._signature = signature
        previous = self.scroll.verticalScrollBar().value()
        self._clear()

        self.count.setText(count_text)
        self.count.setToolTip(count_tooltip)
        self._count_text = count_text
        self._fit_header()
        total = sum((credits for _name, credits in rows), Decimal(0))
        if rows and not message:
            for name, credits in rows:
                share = float(credits / total * 100) if total > 0 else 0.0
                self.rows_layout.addWidget(ModelCreditRow(name, credits, share))
            self.rows_layout.addStretch(1)
        else:
            self.empty_label.setText(message)
            self.empty_label.setVisible(bool(message))
            self.rows_layout.addStretch(1)
            self.rows_layout.addWidget(self.empty_label, 0, Qt.AlignmentFlag.AlignHCenter)
            self.rows_layout.addStretch(1)
        self.rows_layout.activate()
        bar = self.scroll.verticalScrollBar()
        bar.setValue(0 if reset_scroll else min(previous, bar.maximum()))

    def _clear(self) -> None:
        while (item := self.rows_layout.takeAt(0)) is not None:
            widget = item.widget()
            if widget is None:
                continue
            if widget is self.empty_label:
                widget.hide()
                continue
            widget.setParent(None)
            widget.deleteLater()

    def _fit_header(self) -> None:
        # 窄窗口优先保留标题和时段切换；模型总数放不下时先收起，避免文字互相覆盖。
        text = self._count_text
        if not text:
            self.count.setVisible(False)
            return
        metrics = self.count.fontMetrics()
        needed = (
            self.title.sizeHint().width()
            + metrics.horizontalAdvance(text)
            + self.range_segment.width()
            + 24
        )
        fits = needed <= self.width()
        self.count.setVisible(fits)
        # 收起时把总数交给标题提示，窄窗口也不丢信息。
        self.title.setToolTip("" if fits else text)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._fit_header()

    def refresh_language_widths(self) -> None:
        # 外语短标签的字宽不同；切换后按实际文字收窄两个时段按钮。
        for button in (self.month_button, self.today_button):
            button.ensurePolished()
            button.setFixedWidth(max(42, button.fontMetrics().horizontalAdvance(button.text()) + 16))
        self.range_segment.setFixedWidth(
            sum(button.width() for button in (self.month_button, self.today_button)) + 4
        )
        self._fit_header()
