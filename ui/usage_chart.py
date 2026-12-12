"""Shared usage plots, tooltips and minute buckets for the panel and analytics."""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import suppress
from decimal import Decimal, InvalidOperation
from math import ceil, floor
from typing import cast

import pyqtgraph as pg
from PySide6.QtCore import QEvent, QPoint, QRectF, Qt
from PySide6.QtGui import QColor, QFont, QPainter, QPalette
from PySide6.QtWidgets import (
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QSizePolicy,
    QVBoxLayout,
    QWidget,
)

from ui.activity import compact_tokens
from ui.formatting import format_minute_money, format_token_axis
from ui.i18n import bind_text, current_language, tr
from ui.qt_theme import chart_color, current_theme, theme_controller

USAGE_AXIS_WIDTH = 60


def _make_plot_background_transparent(plot: pg.PlotWidget) -> None:
    """Let the shared translucent panel surface show through pyqtgraph views."""
    plot.setBackground(None)
    # Windows 11 样式下仅清空调色板不够：屏幕上仍会画出不透明窗口色，必须用样式表声明透明背景。
    # 透明规则只作用在图表视图，避免覆盖明细卡的实色底板。
    plot.setStyleSheet("QGraphicsView { border: 0; background: transparent; }")
    palette = plot.palette()
    transparent = QColor(0, 0, 0, 0)
    # QGraphicsView 会在场景画刷之外继续填充 Base/Window；两层都清空才能避免
    # 透明面板上出现不透明的浅色或黑色矩形。
    palette.setColor(QPalette.ColorRole.Base, transparent)
    palette.setColor(QPalette.ColorRole.Window, transparent)
    plot.setPalette(palette)
    plot.viewport().setPalette(palette)


class TokenAxis(pg.AxisItem):
    def tickStrings(self, values, scale, spacing):
        return [tr(format_token_axis(value * scale)) for value in values]


class RoundedTrendBars(pg.BarGraphItem):
    def set_highlights(self, today: int | None, hovered: int | None) -> None:
        # 月图的最后一条可能是缓存日期，只有真实的今天使用强调色。
        tokens = current_theme()
        ink = QColor("#111318" if tokens.name == "light" else "#FFFFFF")
        ink.setAlphaF(0.22 if tokens.name == "light" else 0.32)
        colors = [ink] * len(cast(Sequence[float], self.opts["x"]))
        if today is not None:
            colors[today] = QColor(tokens.accent)
        if hovered is not None:
            colors[hovered] = QColor(tokens.accent_hover) if hovered == today else chart_color(tokens, 0.55)
        self.setOpts(pens=None, pen=pg.mkPen(None), brushes=[pg.mkBrush(color) for color in colors])

    def paint(self, painter, *args) -> None:
        # 画布纵轴是金额/Token，横轴是天；分别把 4px 圆角换算为图表坐标，避免随数值拉伸。
        transform = painter.worldTransform()
        rx = 4 / max(abs(transform.m11()), 1e-12)
        ry = 4 / max(abs(transform.m22()), 1e-12)
        # BarGraphItem 还支持 x0/x1；本组件始终用中心点、正宽度与高度绘制。
        width = cast(float, self.opts["width"])
        xs = cast(Sequence[float], self.opts["x"])
        heights = cast(Sequence[float], self.opts["height"])
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setPen(Qt.PenStyle.NoPen)
        colors = self.opts["brushes"]
        for index, (x, height) in enumerate(zip(xs, heights)):
            if height > 0:
                painter.setBrush(colors[index] if colors is not None else self.opts["brush"])
                painter.drawRoundedRect(QRectF(x - width / 2, 0, width, height),
                                        min(rx, width / 2), min(ry, height / 2))
        painter.restore()


class MinuteUsageTooltip(QFrame):
    """跟随图表悬停的窗口内明细卡。"""

    def __init__(self, parent: pg.PlotWidget, *, speed_mode: bool = False):
        super().__init__(parent)
        self.setObjectName("minuteTooltip")
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground)
        self._plot = parent
        self._plot_viewport = parent.viewport()
        parent.installEventFilter(self)
        self._plot_viewport.installEventFilter(self)
        # 悬停时明细卡会移到顶层窗口，仍随原图表销毁。
        parent.destroyed.connect(self.deleteLater)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(9, 7, 9, 7)
        layout.setSpacing(4)

        header = QHBoxLayout()
        header.setContentsMargins(0, 0, 0, 0)
        self.time_label = bind_text(QLabel(), "00:00")
        self.time_label.setObjectName("minuteTooltipTitle")
        self.total_label = bind_text(QLabel(), "总计 0")
        self.total_label.setObjectName("minuteTooltipValue")
        header.addWidget(self.time_label)
        header.addStretch(1)
        header.addWidget(self.total_label)
        layout.addLayout(header)

        self.model_row = QWidget()
        model_layout = QHBoxLayout(self.model_row)
        model_layout.setContentsMargins(0, 0, 0, 0)
        model_layout.setSpacing(7)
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
        self.model_label.setAlignment(
            Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
        )
        model_layout.addWidget(model_name)
        model_layout.addStretch(1)
        model_layout.addWidget(self.model_label)
        layout.addWidget(self.model_row)
        self.model_row.hide()

        self.swatches: list[QLabel] = []
        self.value_labels: list[QLabel] = []
        if speed_mode:
            # 速度页把模型与读数放在同一行；五段均值只在有足够样本时显示。
            header.removeWidget(self.total_label)
            model_layout.removeWidget(model_name)
            model_name.hide()
            model_layout.removeWidget(self.model_label)
            self.model_label.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
            model_layout.insertWidget(0, self.model_label)
            model_layout.addWidget(self.total_label)
            divider = QFrame()
            divider.setObjectName("divider")
            divider.setFrameShape(QFrame.Shape.HLine)
            divider.setFixedHeight(1)
            layout.addWidget(divider)
            first_row = QHBoxLayout()
            first_name = bind_text(QLabel(), "首字")
            first_name.setObjectName("minuteTooltipMuted")
            self.first_token_label = bind_text(QLabel(), "--")
            self.first_token_label.setObjectName("minuteTooltipValue")
            self.first_token_label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
            first_row.addWidget(first_name)
            first_row.addStretch(1)
            first_row.addWidget(self.first_token_label)
            layout.addLayout(first_row)
            self.speed_average_label = QLabel()
            self.speed_average_label.setObjectName("minuteTooltipMuted")
            self.speed_average_label.hide()
            layout.addWidget(self.speed_average_label, 0, Qt.AlignmentFlag.AlignRight)
            self.hide()
            return

        rows = QGridLayout()
        rows.setContentsMargins(0, 0, 0, 0)
        rows.setHorizontalSpacing(7)
        rows.setVerticalSpacing(3)
        for row, label in enumerate(("输入（命中缓存）", "输入（未命中缓存）", "输出")):
            swatch = QLabel()
            swatch.setFixedSize(8, 8)
            name_label = bind_text(QLabel(), label)
            name_label.setObjectName("minuteTooltipMuted")
            value_label = bind_text(QLabel(), "0")
            value_label.setObjectName("minuteTooltipValue")
            value_label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
            rows.addWidget(swatch, row, 0)
            rows.addWidget(name_label, row, 1)
            rows.addWidget(value_label, row, 2)
            self.swatches.append(swatch)
            self.value_labels.append(value_label)
        layout.addLayout(rows)

        divider = QFrame()
        divider.setObjectName("divider")
        divider.setFrameShape(QFrame.Shape.HLine)
        divider.setFixedHeight(1)
        layout.addWidget(divider)
        footer = QHBoxLayout()
        footer.setContentsMargins(0, 0, 0, 0)
        rate_name = bind_text(QLabel(), "缓存命中率")
        rate_name.setObjectName("minuteTooltipMuted")
        self.rate_label = bind_text(QLabel(), "--")
        self.rate_label.setObjectName("minuteTooltipValue")
        footer.addWidget(rate_name)
        footer.addStretch(1)
        footer.addWidget(self.rate_label)
        layout.addLayout(footer)

        cost_divider = QFrame()
        cost_divider.setObjectName("divider")
        cost_divider.setFrameShape(QFrame.Shape.HLine)
        cost_divider.setFixedHeight(1)
        layout.addWidget(cost_divider)
        cost_footer = QHBoxLayout()
        cost_footer.setContentsMargins(0, 0, 0, 0)
        self.cost_name = bind_text(QLabel(), "本分钟消耗金额")
        self.cost_name.setObjectName("minuteTooltipMuted")
        self.cost_label = bind_text(QLabel(), "--")
        self.cost_label.setObjectName("minuteTooltipCost")
        self.cost_label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        cost_footer.addWidget(self.cost_name)
        cost_footer.addStretch(1)
        cost_footer.addWidget(self.cost_label)
        layout.addLayout(cost_footer)
        self.hide()

    def eventFilter(self, watched, event) -> bool:
        if ((watched is self._plot and event.type() == QEvent.Type.Hide)
                or (watched is self._plot_viewport and event.type() == QEvent.Type.Leave)):
            self.hide()
        return super().eventFilter(watched, event)

    def set_speed_values(self, start_minute: int, end_minute: int, model: str,
                         speed: float, first_token_ms: float | None, *, average_5: float | None = None) -> None:
        time = f"{start_minute // 60:02d}:{start_minute % 60:02d}"
        if end_minute != start_minute:
            time += f"–{end_minute // 60:02d}:{end_minute % 60:02d}"
        bind_text(self.time_label, time)
        bind_text(self.total_label, f"≈{speed:.1f} token/s")
        self.model_label.setText(model)
        self.model_row.setVisible(bool(model))
        bind_text(self.first_token_label, "--" if first_token_ms is None else f"≈{first_token_ms / 1000:.2f}s")
        self.speed_average_label.setVisible(average_5 is not None)
        if average_5 is not None:
            self.speed_average_label.setText(f"MA5  ≈{average_5:.1f} token/s")

    def set_values(
        self,
        start_minute: int,
        end_minute: int,
        values: tuple[int, int, int],
        cost_cny: Decimal | None,
        currency: str = "CNY",
        models: list[str] | None = None,
    ) -> None:
        hit, miss, output = values
        total = hit + miss + output
        rate = "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%"
        start_text = f"{start_minute // 60:02d}:{start_minute % 60:02d}"
        if start_minute == end_minute:
            bind_text(self.time_label, start_text)
            bind_text(self.cost_name, "本分钟消耗金额")
        else:
            end_text = f"{end_minute // 60:02d}:{end_minute % 60:02d}"
            bind_text(self.time_label, f"{start_text}–{end_text}")
            bind_text(self.cost_name, "本时段消耗金额")
        bind_text(self.total_label, f"总计 {compact_tokens(total)}")
        model_text = "、".join(models or [])
        self.model_label.setText(model_text)
        self.model_row.setVisible(bool(model_text))
        for label, value in zip(self.value_labels, values):
            bind_text(label, compact_tokens(value))
        bind_text(self.rate_label, rate)
        bind_text(self.cost_label, format_minute_money(cost_cny, currency))

    def refresh_colors(self, colors: tuple[QColor, QColor, QColor]) -> None:
        for swatch, color in zip(self.swatches, colors):
            swatch.setStyleSheet(f"background: {color.name()}; border-radius: 2px;")


def create_usage_plot(*, y_axis: pg.AxisItem | None = None, compact: bool = False) -> pg.PlotWidget:
    """分时与本机统计共用坐标、字体和基础交互，避免各自维护一套图表外观。"""
    # 此处始终禁用右键菜单，构造时直接关闭可避免创建不使用的原生菜单。
    plot = pg.PlotWidget(viewBox=pg.ViewBox(enableMenu=False), axisItems={"left": y_axis if y_axis is not None else TokenAxis(orientation="left")})
    plot.setStyleSheet("border: 0;")
    plot.setMouseEnabled(x=True, y=False)
    plot.hideButtons()
    plot.setMenuEnabled(False)
    plot.showGrid(x=False, y=True, alpha=0.10 if compact else 0.14)
    plot.setMinimumHeight(70 if compact else 118)
    # 较大的“万/亿”刻度也需完整显示；分时和本机图表使用同一轴宽。
    left = plot.getAxis("left")
    left.setWidth(None if compact else USAGE_AXIS_WIDTH)
    tick_font = QFont("Microsoft YaHei UI")
    tick_font.setPixelSize(10)
    left.setTickFont(tick_font)
    plot.getAxis("bottom").setHeight(18)
    plot.getAxis("bottom").setTickFont(tick_font)
    return plot


def refresh_usage_plot_theme(plot: pg.PlotWidget) -> None:
    tokens = current_theme()
    _make_plot_background_transparent(plot)
    for axis_name in ("left", "bottom"):
        axis = plot.getAxis(axis_name)
        axis.setTextPen(pg.mkPen(tokens.subtext))
        border = QColor(tokens.border)
        border.setAlpha(96)
        axis.setPen(pg.mkPen(border))


def create_usage_navigator(*, compact: bool = False) -> tuple[pg.PlotWidget, pg.LinearRegionItem]:
    navigator = pg.PlotWidget(viewBox=pg.ViewBox(enableMenu=False))
    navigator.setStyleSheet("border: 0;")
    navigator.setFixedHeight(14 if compact else 34)
    navigator.setMouseEnabled(x=False, y=False)
    navigator.hideButtons()
    navigator.setMenuEnabled(False)
    navigator.getAxis("left").hide()
    navigator.getAxis("bottom").setHeight(15)
    navigator.getAxis("bottom").setTickFont(QFont("Microsoft YaHei UI", 7))
    if compact:
        # 主图已有时间刻度，窄卡片里只保留可拖动的范围选择。
        navigator.hideAxis("bottom")
    region = pg.LinearRegionItem(values=(0, 1), movable=True)
    navigator.addItem(region)
    return navigator, region


def refresh_compact_usage_range(region: pg.LinearRegionItem) -> None:
    # 选区和手柄用半透明主色，避免导航条在磨砂卡片里变成一整块深色。
    color = QColor(current_theme().accent)
    color.setAlpha(32)
    region.setBrush(pg.mkBrush(color))
    color.setAlpha(52)
    region.setHoverBrush(pg.mkBrush(color))
    color.setAlpha(168)
    for line in region.lines:
        line.setPen(pg.mkPen(color, width=1))
        line.setHoverPen(pg.mkPen(current_theme().accent, width=1.5))


def adaptive_usage_bar_width(low: float, high: float, view_width: float, slot_width: float = 1.0) -> float:
    units_per_pixel = max(1.0, high - low) / max(1.0, view_width)
    target_pixels = min(MinuteUsageChart.BAR_MAX_WIDTH_PX,
                        max(MinuteUsageChart.BAR_MIN_WIDTH_PX, 0.7 * slot_width / units_per_pixel))
    return min(0.84 * slot_width, target_pixels * units_per_pixel)


def show_usage_tooltip(plot: pg.PlotWidget, tooltip: MinuteUsageTooltip, local: QPoint, *, refresh_layout: bool = True) -> None:
    if not plot.isVisible():
        tooltip.hide()
        return
    window = plot.window()
    if tooltip.parentWidget() is not window:
        # 分时图的绘图区比明细卡矮。放到窗口层，可在鼠标上方显示完整数据。
        tooltip.setParent(window)
        refresh_layout = True
    if refresh_layout:
        tooltip.ensurePolished()
        layout = tooltip.layout()
        if layout is not None:
            layout.activate()
        tooltip.resize(tooltip.sizeHint())
    anchor = plot.mapTo(window, local)
    width, height = tooltip.width(), tooltip.height()
    right = window.width() - 6
    bottom = window.height() - 6
    x = anchor.x() + 10 if anchor.x() + 10 + width <= right else anchor.x() - width - 10
    y = anchor.y() + 10 if anchor.y() + 10 + height <= bottom else anchor.y() - height - 10
    x = max(6, min(x, right - width))
    y = max(6, min(y, bottom - height))
    tooltip.move(x, y)
    if not tooltip.isVisible():
        tooltip.raise_()
        tooltip.show()


class MinuteUsageChart(QWidget):
    """当天 Token 分时图；只聚合展示，原始分钟数据保持不变。"""

    SPARSE_POINT_LIMIT = 24
    DEFAULT_VISIBLE_BUCKETS = 24
    BAR_MIN_WIDTH_PX = 3.0
    BAR_MAX_WIDTH_PX = 36.0

    SERIES = (
        ("PROMPT_CACHE_HIT_TOKEN", "输入（命中缓存）"),
        ("PROMPT_CACHE_MISS_TOKEN", "输入（未命中缓存）"),
        ("RESPONSE_TOKEN", "输出"),
    )

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("minuteUsageChart")
        self._chart_type = "bar"
        self._currency = "CNY"
        self._interval_minutes = 1
        self._bucket_starts = list(range(1440))
        self._bucket_centers = [float(minute) for minute in range(1440)]
        self._values = {key: [0] * 1440 for key, _label in self.SERIES}
        self._cost_values: list[Decimal | None] = [None] * 1440
        self._model_names: list[list[str]] = [[] for _minute in range(1440)]
        self._visible = {key: True for key, _label in self.SERIES}
        self._signature: tuple | None = None
        self._hover_key = None
        self._updating_region = False
        self._bars: dict[str, pg.BarGraphItem] = {}
        self._lines: dict[str, pg.PlotDataItem] = {}
        self._line_points: dict[str, pg.ScatterPlotItem] = {}
        self._bar_width = 0.8
        self._nav_bars: pg.BarGraphItem | None = None
        self._nav_line: pg.PlotDataItem | None = None
        self._hover_line: pg.InfiniteLine | None = None
        self._hover_bar: pg.BarGraphItem | None = None
        self._nav_handles: pg.ScatterPlotItem | None = None
        self._has_initial_range = False
        self._sparse_mode = False
        self._active_minutes: list[int] = []
        self._display_bucket_indexes: list[int] = []
        self._bucket_display_positions: dict[int, int] = {}
        self._x_bounds = (-0.5, 1439.5)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(2)
        self.state_label = bind_text(QLabel(), "等待首次刷新建立估算基线")
        self.state_label.setObjectName("minuteUsageState")
        self.state_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        layout.addWidget(self.state_label, 1)

        self.chart_container = QWidget()
        chart_layout = QVBoxLayout(self.chart_container)
        chart_layout.setContentsMargins(0, 0, 0, 0)
        chart_layout.setSpacing(1)
        self.plot = create_usage_plot(compact=True)
        self.plot.getViewBox().setLimits(
            xMin=-0.5, xMax=1439.5, yMin=0, minXRange=1, maxXRange=1440
        )
        self.plot.getAxis("bottom").setTicks(
            [[(minute, f"{minute // 60:02d}:00") for minute in range(0, 1441, 60)]]
        )
        chart_layout.addWidget(self.plot, 1)

        self.navigator, self.region = create_usage_navigator(compact=True)
        self.navigator.getAxis("bottom").setTicks(
            [[(minute, f"{minute // 60:02d}:00") for minute in range(0, 1441, 240)]]
        )
        self.navigator.getViewBox().setLimits(xMin=-0.5, xMax=1439.5, yMin=0)
        self.region.setRegion((720, 960))
        self.region.sigRegionChanged.connect(self._on_region_changed)
        chart_layout.addWidget(self.navigator)
        layout.addWidget(self.chart_container, 1)
        self.chart_container.hide()
        self.hover_tooltip = MinuteUsageTooltip(self.plot)
        scene = cast(pg.GraphicsScene, self.plot.scene())
        self._mouse_proxy = pg.SignalProxy(scene.sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved)
        self.plot.getViewBox().sigXRangeChanged.connect(self._on_main_range_changed)
        with suppress(RuntimeError):
            theme_controller().changed.connect(self._on_theme_changed)

    @staticmethod
    def _colors() -> tuple[QColor, QColor, QColor]:
        accent = current_theme().accent
        hit, miss, output = QColor(accent), QColor(accent), QColor(accent)
        # 和独立样窗相同，三层统一主色，按亮度区分缓存命中、未命中与输出。
        hit.setAlpha(102)
        miss.setAlpha(179)
        return hit, miss, output

    def legend_color(self, token_type: str) -> QColor:
        return dict(zip((key for key, _label in self.SERIES), self._colors()))[token_type]

    def set_rows(
        self,
        rows: list[dict],
        status: str,
        loading: bool = False,
        cost_rows: list[dict] | None = None,
        interval_minutes: int = 1,
        chart_type: str = "bar",
        currency: str = "CNY",
        model_rows: list[dict] | None = None,
    ) -> None:
        self._hide_hover()
        chart_type = str(chart_type).strip().lower()
        if chart_type not in {"bar", "line"}:
            raise ValueError("分时图表样式必须是 bar 或 line")
        interval_minutes = int(interval_minutes)
        if not 1 <= interval_minutes <= 60:
            raise ValueError("分时统计间隔必须在 1 到 60 分钟之间")
        bucket_starts = list(range(0, 1440, interval_minutes))
        values = {key: [0] * len(bucket_starts) for key, _label in self.SERIES}
        for row in rows:
            # 异常分钟或数量只影响本条，不能中断整天的图表刷新。
            try:
                minute = int(row.get("minute", -1))
                amount = int(row.get("token_amount", 0) or 0)
            except (TypeError, ValueError, OverflowError):
                continue
            token_type = str(row.get("token_type", ""))
            if not 0 <= minute < 1440 or token_type not in values:
                continue
            bucket_index = minute // interval_minutes
            values[token_type][bucket_index] += max(0, amount)
        cost_values: list[Decimal | None] = [None] * len(bucket_starts)
        for row in cost_rows or []:
            try:
                minute = int(row.get("minute", -1))
                cost = Decimal(str(row.get("cost_cny")))
            except (InvalidOperation, TypeError, ValueError, OverflowError):
                continue
            if 0 <= minute < 1440 and cost.is_finite():
                bucket_index = minute // interval_minutes
                cost_values[bucket_index] = (
                    cost_values[bucket_index] or Decimal(0)
                ) + cost
        model_totals: list[dict[str, int]] = [{} for _start in bucket_starts]
        for row in model_rows or []:
            try:
                minute = int(row.get("minute", -1))
                total = sum(
                    max(0, int(row.get(field, 0) or 0))
                    for field in (
                        "cache_hit_tokens",
                        "cache_miss_tokens",
                        "output_tokens",
                    )
                )
            except (TypeError, ValueError, OverflowError):
                continue
            if not 0 <= minute < 1440:
                continue
            model = str(row.get("model") or "unknown").strip() or "unknown"
            bucket = model_totals[minute // interval_minutes]
            bucket[model] = bucket.get(model, 0) + total
        model_names = [
            sorted(totals, key=lambda model: (-totals[model], model))
            for totals in model_totals
        ]
        signature = (
            status,
            chart_type,
            interval_minutes,
            currency,
            tuple(tuple(values[key]) for key, _label in self.SERIES),
            tuple(tuple(names) for names in model_names),
        )
        self._chart_type = chart_type
        self._currency = str(currency or "CNY").upper()
        self._interval_minutes = interval_minutes
        self._bucket_starts = bucket_starts
        self._bucket_centers = [
            (start + min(1439, start + interval_minutes - 1)) / 2
            for start in bucket_starts
        ]
        self._values = values
        self._cost_values = cost_values
        self._model_names = model_names
        if loading and not rows:
            self._show_state("正在刷新分时数据…")
            return
        if status == "baseline":
            self._show_state("已建立估算基线，下一次刷新后显示分时数据")
            return
        if status == "cross_day":
            self._show_state("已跨日重建估算基线，下一次刷新后显示分时数据")
            return
        if status == "unavailable":
            self._show_state("当前平台未启用分时数据")
            return
        if status in {"failed", "storage_error"} and not rows:
            self._show_state("分时数据暂不可用，请刷新后重试")
            return
        if not any(sum(values[key]) for key, _label in self.SERIES):
            self._show_state("今日暂无 Token 消耗")
            return
        self.state_label.hide()
        self.chart_container.show()
        if signature != self._signature:
            self._signature = signature
            self._render_series()

    def _show_state(self, message: str) -> None:
        self._hide_hover()
        bind_text(self.state_label, message)
        self.state_label.show()
        self.chart_container.hide()

    @staticmethod
    def _smooth_curve_data(
        x_values: Sequence[float], y_values: Sequence[float], samples_per_segment: int = 8
    ) -> tuple[list[float], list[float]]:
        """用有界单调 Hermite 曲线连接原始节点，避免平滑后产生虚假峰值或负数。"""
        if len(x_values) != len(y_values):
            raise ValueError("平滑曲线的横纵坐标数量必须一致")
        if len(x_values) < 2:
            return list(x_values), [float(value) for value in y_values]

        deltas = [
            (y_values[index + 1] - y_values[index])
            / (x_values[index + 1] - x_values[index])
            for index in range(len(x_values) - 1)
        ]
        tangents = [float(deltas[0])]
        for previous, following in zip(deltas, deltas[1:]):
            if previous == 0 or following == 0 or previous * following < 0:
                tangents.append(0.0)
            else:
                tangents.append(2.0 * previous * following / (previous + following))
        tangents.append(float(deltas[-1]))

        smooth_x: list[float] = []
        smooth_y: list[float] = []
        for index in range(len(x_values) - 1):
            x_start = x_values[index]
            x_end = x_values[index + 1]
            width = x_end - x_start
            y_start = float(y_values[index])
            y_end = float(y_values[index + 1])
            lower, upper = sorted((y_start, y_end))
            for sample in range(samples_per_segment):
                position = sample / samples_per_segment
                position_squared = position * position
                position_cubed = position_squared * position
                value = (
                    (2 * position_cubed - 3 * position_squared + 1) * y_start
                    + (position_cubed - 2 * position_squared + position)
                    * width
                    * tangents[index]
                    + (-2 * position_cubed + 3 * position_squared) * y_end
                    + (position_cubed - position_squared)
                    * width
                    * tangents[index + 1]
                )
                smooth_x.append(x_start + position * width)
                smooth_y.append(min(upper, max(lower, value)))
        smooth_x.append(x_values[-1])
        smooth_y.append(float(y_values[-1]))
        return smooth_x, smooth_y

    def _render_series(self) -> None:
        # 重建图形后旧的悬浮信息不再对应新节点，下一次移动须重新更新提示和高亮。
        self._hover_key = None
        hit = self._values["PROMPT_CACHE_HIT_TOKEN"]
        miss = self._values["PROMPT_CACHE_MISS_TOKEN"]
        output = self._values["RESPONSE_TOKEN"]
        total = [
            output[index] + miss[index] + hit[index]
            for index in range(len(self._bucket_starts))
        ]
        active_indexes = [index for index, amount in enumerate(total) if amount > 0]
        self._active_minutes = [self._bucket_starts[index] for index in active_indexes]
        self._sparse_mode = len(active_indexes) <= self.SPARSE_POINT_LIMIT
        self.plot.clear()
        self.navigator.clear()
        self._bars = {}
        self._lines = {}
        self._line_points = {}
        # 两种图表都只排列有总消耗的桶；映射保留真实桶索引，供刻度、悬浮和统计使用。
        self._display_bucket_indexes = active_indexes
        self._bucket_display_positions = {
            bucket_index: display_position
            for display_position, bucket_index in enumerate(active_indexes)
        }
        display_x = [float(index) for index in range(len(active_indexes))]
        if self._chart_type == "bar":
            for z_value, token_type in enumerate(
                (
                    "RESPONSE_TOKEN",
                    "PROMPT_CACHE_MISS_TOKEN",
                    "PROMPT_CACHE_HIT_TOKEN",
                ),
                start=2,
            ):
                bars = pg.BarGraphItem(
                    x=display_x,
                    y0=[0] * len(display_x),
                    height=[0] * len(display_x),
                    width=0.8,
                )
                bars.setZValue(z_value)
                self.plot.addItem(bars)
                self._bars[token_type] = bars
            self._nav_bars = pg.BarGraphItem(
                x=display_x,
                height=[total[index] for index in active_indexes],
                width=1.0,
                pen=None,
            )
            self._nav_bars.setZValue(2)
            self.navigator.addItem(self._nav_bars)
            self._nav_line = None
        else:
            line_x = display_x
            for z_value, (token_type, _label) in enumerate(self.SERIES, start=2):
                node_values = [
                    self._values[token_type][index] for index in active_indexes
                ]
                curve_x, curve_y = self._smooth_curve_data(line_x, node_values)
                line = pg.PlotDataItem(
                    x=curve_x,
                    y=curve_y,
                    antialias=True,
                )
                line.setZValue(z_value)
                self.plot.addItem(line)
                self._lines[token_type] = line
                points = pg.ScatterPlotItem(
                    x=line_x,
                    y=node_values,
                    symbol="o",
                    size=4,
                    antialias=True,
                )
                points.setZValue(z_value + 0.5)
                self.plot.addItem(points)
                self._line_points[token_type] = points
            self._nav_bars = None
            nav_curve_x, nav_curve_y = self._smooth_curve_data(
                line_x, [total[index] for index in active_indexes]
            )
            self._nav_line = pg.PlotDataItem(
                x=nav_curve_x,
                y=nav_curve_y,
                antialias=True,
            )
            self._nav_line.setZValue(2)
            self.navigator.addItem(self._nav_line)
        self.region.setZValue(1)
        self.navigator.addItem(self.region)
        self._nav_handles = pg.ScatterPlotItem(size=6, symbol="s")
        self._nav_handles.setZValue(3)
        self.navigator.addItem(self._nav_handles)
        self._hover_line = pg.InfiniteLine(angle=90, movable=False)
        self._hover_line.hide()
        self.plot.addItem(self._hover_line)
        self._hover_bar = None
        if self._chart_type == "bar":
            self._hover_bar = pg.BarGraphItem(
                x=[0], height=[0], width=0.8
            )
            self._hover_bar.setZValue(8)
            self._hover_bar.hide()
            self.plot.addItem(self._hover_bar)
        maximum = max(total, default=0)
        self.plot.getViewBox().setYRange(0, max(1, maximum * 1.08), padding=0)
        self.navigator.getViewBox().setYRange(0, max(1, maximum * 1.08), padding=0)
        self._apply_x_range(active_indexes)
        self.navigator.setVisible(len(active_indexes) > self.DEFAULT_VISIBLE_BUCKETS)
        self._has_initial_range = True
        self._update_bar_width(*self.plot.getViewBox().viewRange()[0])
        self._update_nav_handles()
        self.refresh_theme()
        self._apply_visibility()

    def _apply_x_range(self, active_indexes: list[int]) -> None:
        """主图和导航都按有效时间桶压缩，刻度再映射回真实时间。"""
        self._updating_region = True
        try:
            point_count = len(active_indexes)
            right_bound = max(0.5, point_count - 0.5)
            self._x_bounds = (-0.5, right_bound)
            full_span = max(1.0, right_bound + 0.5)
            for widget in (self.plot, self.navigator):
                widget.getViewBox().setLimits(
                    xMin=-0.5,
                    xMax=right_bound,
                    minXRange=1,
                    maxXRange=full_span,
                )
            self.region.setBounds(self._x_bounds)
            self.navigator.getViewBox().setXRange(*self._x_bounds, padding=0)
            self.navigator.getAxis("bottom").setTicks(
                [self._compact_axis_ticks(-0.5, right_bound, 6)]
            )
            visible_count = min(self.DEFAULT_VISIBLE_BUCKETS, point_count)
            high = right_bound
            low = max(-0.5, high - max(1, visible_count))
            self.region.setRegion((low, high))
            self.plot.getViewBox().setXRange(low, high, padding=0)
            self._update_main_ticks(low, high)
        finally:
            self._updating_region = False

    def _compact_axis_ticks(
        self, low: float, high: float, max_ticks: int
    ) -> list[tuple[float, str]]:
        if not self._display_bucket_indexes:
            return []
        first = max(0, ceil(low))
        last = min(len(self._display_bucket_indexes) - 1, floor(high))
        if first > last:
            first = last = max(
                0,
                min(len(self._display_bucket_indexes) - 1, int(round(low))),
            )
        count = last - first + 1
        step = max(1, ceil(max(0, count - 1) / max(1, max_ticks - 1)))
        positions = list(range(first, last + 1, step))
        if positions[-1] != last:
            positions.append(last)
        return [
            (
                float(position),
                self._bucket_start_text(self._display_bucket_indexes[position]),
            )
            for position in positions
        ]

    def _update_main_ticks(self, low: float, high: float) -> None:
        self.plot.getAxis("bottom").setTicks(
            [self._compact_axis_ticks(low, high, 8)]
        )

    def refresh_theme(self) -> None:
        tokens = current_theme()
        for widget in (self.plot, self.navigator):
            refresh_usage_plot_theme(widget)
        colors = self._colors()
        for ((token_type, _label), color) in zip(self.SERIES, colors):
            bars = self._bars.get(token_type)
            if bars is not None:
                bars.setOpts(brush=pg.mkBrush(color), pen=None)
            line = self._lines.get(token_type)
            if line is not None:
                pen = pg.mkPen(color, width=2.0)
                pen.setCapStyle(Qt.PenCapStyle.RoundCap)
                pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
                line.setPen(pen)
            points = self._line_points.get(token_type)
            if points is not None:
                points.setPen(pg.mkPen(color, width=1.0))
                points.setBrush(pg.mkBrush(color))
        if self._nav_bars is not None:
            nav_brush = QColor(tokens.accent)
            nav_brush.setAlpha(96)
            self._nav_bars.setOpts(brush=pg.mkBrush(nav_brush), pen=None)
        if self._nav_line is not None:
            nav_pen = pg.mkPen(tokens.accent, width=1.6)
            nav_pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            nav_pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
            self._nav_line.setPen(nav_pen)
        if self._nav_handles is not None:
            self._nav_handles.setPen(pg.mkPen(None))
            self._nav_handles.setBrush(pg.mkBrush(tokens.accent))
        if self._hover_line is not None:
            hover_pen = QColor(tokens.subtext)
            hover_pen.setAlpha(150)
            self._hover_line.setPen(pg.mkPen(hover_pen, width=1.0))
        if self._hover_bar is not None:
            hover_fill = QColor(tokens.accent_soft)
            hover_fill.setAlpha(70)
            self._hover_bar.setOpts(
                brush=pg.mkBrush(hover_fill), pen=pg.mkPen(tokens.value, width=1.2)
            )
        refresh_compact_usage_range(self.region)
        self.hover_tooltip.refresh_colors(colors)

    def set_series_visible(self, token_type: str, visible: bool) -> None:
        if token_type not in self._visible:
            return
        self._visible[token_type] = visible
        self._apply_visibility()

    def _apply_visibility(self) -> None:
        if self._chart_type == "line":
            for token_type, line in self._lines.items():
                line.setVisible(self._visible[token_type])
                points = self._line_points.get(token_type)
                if points is not None:
                    points.setVisible(self._visible[token_type])
            return
        x = [float(index) for index in range(len(self._display_bucket_indexes))]
        baseline = [0] * len(x)
        for token_type in (
            "RESPONSE_TOKEN",
            "PROMPT_CACHE_MISS_TOKEN",
            "PROMPT_CACHE_HIT_TOKEN",
        ):
            bars = self._bars.get(token_type)
            if bars is None:
                continue
            visible = self._visible[token_type]
            values = [
                self._values[token_type][bucket_index]
                for bucket_index in self._display_bucket_indexes
            ]
            bars.setOpts(x=x, y0=baseline, height=values, width=self._bar_width)
            bars.setVisible(visible)
            if visible:
                baseline = [
                    baseline[index] + values[index] for index in range(len(x))
                ]

    def _on_region_changed(self) -> None:
        if self._updating_region:
            return
        low, high = cast(tuple[float, float], self.region.getRegion())
        self._updating_region = True
        try:
            self.plot.getViewBox().setXRange(low, high, padding=0)
            self._update_main_ticks(low, high)
            self._update_bar_width(low, high)
            self._update_nav_handles()
        finally:
            self._updating_region = False

    def _update_nav_handles(self) -> None:
        if self._nav_handles is None:
            return
        low, high = self.region.getRegion()
        y_range = self.navigator.getViewBox().viewRange()[1]
        center_y = (y_range[0] + y_range[1]) / 2
        self._nav_handles.setData([low, high], [center_y, center_y])

    def _on_main_range_changed(self, _view_box, ranges) -> None:
        if self._updating_region:
            return
        x_range = ranges[0] if isinstance(ranges[0], (tuple, list)) else ranges
        low, high = x_range
        self._updating_region = True
        try:
            bound_low, bound_high = self._x_bounds
            low = max(bound_low, low)
            high = min(bound_high, high)
            self.region.setRegion((low, high))
            self._update_main_ticks(low, high)
            self._update_bar_width(low, high)
        finally:
            self._updating_region = False

    def _update_bar_width(self, low: float, high: float) -> None:
        self._bar_width = adaptive_usage_bar_width(low, high, self.plot.getViewBox().width())
        for bars in self._bars.values():
            bars.setOpts(width=self._bar_width)
        if self._hover_bar is not None:
            self._hover_bar.setOpts(width=self._bar_width)

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.refresh_theme()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if self._bars:
            self._update_bar_width(*self.plot.getViewBox().viewRange()[0])

    def _on_mouse_moved(self, event) -> None:
        scene_pos = event[0]
        view_box = self.plot.getViewBox()
        if not view_box.sceneBoundingRect().contains(scene_pos):
            self._hide_hover()
            return
        point = view_box.mapSceneToView(scene_pos)
        bucket_index = self._bucket_index_at_x(point.x())
        bucket_values = (
            [self._values[key][bucket_index] for key, _label in self.SERIES]
            if bucket_index is not None
            else []
        )
        total = sum(bucket_values)
        hover_ceiling = (
            total if self._chart_type == "bar" else max(bucket_values, default=0)
        )
        hit_width = self._bar_width if self._chart_type == "bar" else 1.0
        bucket_x = self._bucket_display_positions.get(
            bucket_index if bucket_index is not None else -1
        )
        if (
            bucket_index is None
            or bucket_x is None
            or abs(point.x() - bucket_x) > hit_width / 2
            or not 0 <= point.y() <= hover_ceiling
        ):
            self._hide_hover()
            return
        local = self.plot.mapFromScene(scene_pos)
        self._show_hover(self._bucket_starts[bucket_index], local)

    def _minute_at_x(self, value: float) -> int:
        bucket_index = self._bucket_index_at_x(value)
        if bucket_index is None:
            return 0 if value < 0 else self._bucket_starts[-1]
        return self._bucket_starts[bucket_index]

    def _bucket_index_at_x(self, value: float) -> int | None:
        if not self._display_bucket_indexes:
            return None
        display_position = max(
            0,
            min(
                len(self._display_bucket_indexes) - 1,
                int(round(value)),
            ),
        )
        return self._display_bucket_indexes[display_position]

    def _bucket_index_for_minute(self, minute: int) -> int:
        return max(
            0,
            min(len(self._bucket_starts) - 1, minute // self._interval_minutes),
        )

    def _bucket_end(self, bucket_index: int) -> int:
        return min(
            1439,
            self._bucket_starts[bucket_index] + self._interval_minutes - 1,
        )

    def _bucket_time_text(self, bucket_index: int) -> str:
        start = self._bucket_starts[bucket_index]
        start_text = self._bucket_start_text(bucket_index)
        end = self._bucket_end(bucket_index)
        if start == end:
            return start_text
        return f"{start_text}–{end // 60:02d}:{end % 60:02d}"

    def _bucket_start_text(self, bucket_index: int) -> str:
        start = self._bucket_starts[bucket_index]
        return f"{start // 60:02d}:{start % 60:02d}"

    def _show_hover(self, minute: int, local: QPoint) -> None:
        bucket_index = self._bucket_index_for_minute(minute)
        start_minute = self._bucket_starts[bucket_index]
        end_minute = self._bucket_end(bucket_index)
        hit, miss, output = (self._values[key][bucket_index] for key, _label in self.SERIES)
        values = (hit, miss, output)
        total = sum(values)
        hover_x = self._bucket_display_positions.get(bucket_index)
        if hover_x is None:
            self._hide_hover()
            return
        key = (bucket_index, current_language())
        changed = key != self._hover_key
        if not changed:
            show_usage_tooltip(self.plot, self.hover_tooltip, local, refresh_layout=False)
            return
        self._hover_key = key
        if self._hover_line is not None:
            self._hover_line.setPos(hover_x)
            self._hover_line.show()
        if self._hover_bar is not None:
            self._hover_bar.setOpts(
                x=[hover_x],
                height=[total],
                width=self._bar_width,
            )
            self._hover_bar.show()
        self.hover_tooltip.set_values(
            start_minute,
            end_minute,
            values,
            self._cost_values[bucket_index],
            self._currency,
            self._model_names[bucket_index],
        )
        show_usage_tooltip(self.plot, self.hover_tooltip, local)

    def _hide_hover(self) -> None:
        self._hover_key = None
        self.hover_tooltip.hide()
        if self._hover_line is not None:
            self._hover_line.hide()
        if self._hover_bar is not None:
            self._hover_bar.hide()

    def tooltip_text(self, minute: int) -> str:
        bucket_index = self._bucket_index_for_minute(minute)
        hit = self._values["PROMPT_CACHE_HIT_TOKEN"][bucket_index]
        miss = self._values["PROMPT_CACHE_MISS_TOKEN"][bucket_index]
        output = self._values["RESPONSE_TOKEN"][bucket_index]
        total = hit + miss + output
        rate = "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%"
        cost_name = (
            "本分钟消耗金额" if self._interval_minutes == 1 else "本时段消耗金额"
        )
        models = self._model_names[bucket_index]
        model_line = f"模型　{'、'.join(models)}\n" if models else ""
        return (
            f"{self._bucket_time_text(bucket_index)}　总计 {total:,}\n"
            f"{model_line}"
            f"■ 输入（命中缓存）　{hit:,}\n"
            f"■ 输入（未命中缓存）　{miss:,}\n"
            f"■ 输出　{output:,}\n"
            f"缓存命中率　{rate}\n"
            f"{cost_name}　{format_minute_money(self._cost_values[bucket_index], self._currency)}"
        )

    def summary_text(self, *, compact: bool = False) -> str:
        hit = sum(self._values["PROMPT_CACHE_HIT_TOKEN"])
        miss = sum(self._values["PROMPT_CACHE_MISS_TOKEN"])
        output = sum(self._values["RESPONSE_TOKEN"])
        total = hit + miss + output
        rate = "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%"
        if compact:
            return f"{compact_tokens(total)} · 命中 {rate}" if total else ""
        if not total:
            return "今日 0 · 缓存命中 -- · 峰值 --"
        peak_index = max(
            range(len(self._bucket_starts)),
            key=lambda index: sum(
                self._values[key][index] for key, _label in self.SERIES
            ),
        )
        return (
            f"今日 {compact_tokens(total)} · 缓存命中 {rate} · "
            f"峰值 {self._bucket_time_text(peak_index)}"
        )
