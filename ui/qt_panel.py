"""Codex-inspired monitoring panel built from PySide6 widgets."""

from __future__ import annotations

import re
from calendar import monthrange
from collections.abc import Sequence
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from html import escape
from math import ceil, floor

import pyqtgraph as pg
from PySide6.QtCore import (
    QDate,
    QEvent,
    QPoint,
    QPointF,
    QRectF,
    QSignalBlocker,
    QSize,
    Qt,
    Signal,
)
from PySide6.QtGui import (
    QAction,
    QColor,
    QFont,
    QGuiApplication,
    QIcon,
    QKeySequence,
    QLinearGradient,
    QPainter,
    QPalette,
    QPen,
    QPixmap,
    QShortcut,
    QTextCharFormat,
)
from PySide6.QtWidgets import (
    QAbstractButton,
    QApplication,
    QButtonGroup,
    QCalendarWidget,
    QComboBox,
    QFrame,
    QGraphicsRectItem,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QMenu,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSpacerItem,
    QStackedWidget,
    QStyle,
    QToolButton,
    QToolTip,
    QVBoxLayout,
    QWidget,
)

from api.providers import PROVIDERS, list_providers
from api.providers.base import QuotaMetric, QuotaWindow
from config import runtime as config_manager
from core.identity import APP_DISPLAY_NAME
from data.store import TokenData
from ui.activity import compact_tokens
from ui.formatting import (
    compact_quota_windows,
    forecast_seconds_left,
    format_codex_reset_time,
    format_codex_tokens,
    format_minute_money,
    format_money,
    format_money_axis,
    format_openai_balance,
    format_plan_active_until,
    format_quota_metric,
    format_quota_reset_day,
    format_reset_countdown,
    format_token_axis,
    is_codex_spark_quota,
    is_codex_pro,
    quota_forecast_available,
    quota_tone,
    quota_used_percent,
)
from ui.geometry import PANEL_DEFAULT_WIDTH, PANEL_MAX_WIDTH, PANEL_MIN_WIDTH
from ui.i18n import add_item, bind_text, current_language, tr, ui_locale
from ui.panel_card import PanelCard, sync_panel_material
from ui.qt_heatmap import TokenActivityHeatmap
from ui.provider_picker import (
    ProviderChipScroll,
    ProviderManagerButton,
    ProviderPicker as ProviderQuickCombo,
    ProviderShortcuts,
)
from ui.provider_overview import openai_balance_details, openai_status_message, set_quota_tone
from ui.provider_branding import provider_icon
from ui.qt_theme import (
    chart_color,
    current_theme,
    fluent_icon,
    model_usage_color,
    paint_panel_surface,
    theme_controller,
)

PANEL_PADDING_X = 13
PANEL_PADDING_Y = 13
SECTION_SPACING = 10
HEADER_ROW_HEIGHT = 32
CHIP_ROW_HEIGHT = 30
TOP_SECTION_HEIGHT = 194
TREND_SECTION_HEIGHT = 90
ACTIVITY_SECTION_HEIGHT = 165
CALENDAR_SECTION_HEIGHT = 152
STATUS_SECTION_HEIGHT = 30
# 七天概览缩短后同步收紧整个展开窗口，避免留下同等高度的空白。
PANEL_HEIGHT = (
    2 * PANEL_PADDING_Y + HEADER_ROW_HEIGHT + TOP_SECTION_HEIGHT
    + TREND_SECTION_HEIGHT + ACTIVITY_SECTION_HEIGHT + STATUS_SECTION_HEIGHT
    + 4 * SECTION_SPACING
)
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


class TokenAxis(pg.AxisItem):
    def tickStrings(self, values, scale, spacing):
        return [tr(format_token_axis(value * scale)) for value in values]


def china_today() -> date:
    """WorkBuddy 明细按中国时区自然日汇总，图表日期必须使用同一口径。"""
    return datetime.now(timezone(timedelta(hours=8))).date()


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


_ISO_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_TOTAL_CREDITS = re.compile(r"总计 ([\d.,]+) 积分")


def compact_credit_total(detail: str) -> str:
    """Keep only the total on the small card; used/total remains in hover and details."""
    match = _TOTAL_CREDITS.search(detail)
    return f"总额 {match.group(1)}" if match else detail


def credit_is_positive(value: str) -> bool:
    """接口用字符串给积分；只有明确大于 0 才在卡片区提示额外积分来源。"""
    text = str(value).replace(",", "").strip()
    try:
        amount = Decimal(text)
    except (InvalidOperation, ValueError):
        return False
    return amount.is_finite() and amount > 0


def credit_month_label(value: date) -> str:
    """中文界面沿用“2026年11月”，其他语言使用 ISO 年月避免格式化中文后缀。"""
    if current_language().startswith("zh"):
        return f"{value.year}年{value.month}月"
    return f"{value.year}-{value.month:02d}"


# 未连接时底部仍按这五项积分口径占位，连接后由账号统计覆盖名称与数值。
WORKBUDDY_STAT_TITLES = (
    "本月消耗积分",
    "今日消耗积分",
    "本月调用次数",
    "使用模型数",
    "本月活跃天数",
)


def daily_credit_values(statistics: Sequence) -> dict[date, Decimal]:
    """Extract validated per-day credits; model rows and invalid values are skipped."""
    values: dict[date, Decimal] = {}
    for metric in statistics:
        if getattr(metric, "value_kind", "") != "credits":
            continue
        title = str(getattr(metric, "title", ""))
        if not _ISO_DAY.fullmatch(title):
            continue
        try:
            day = date.fromisoformat(title)
            amount = Decimal(str(metric.value))
        except (ValueError, TypeError, InvalidOperation):
            continue
        if not amount.is_finite() or amount < 0:
            continue
        values[day] = amount
    return values


def credit_model_rows(
    statistics: Sequence, value_kind: str = "credits"
) -> list[tuple[str, Decimal]]:
    """Model credit rows, highest first; daily keys and invalid values are skipped."""
    rows: list[tuple[str, Decimal]] = []
    for metric in statistics:
        if getattr(metric, "value_kind", "") != value_kind:
            continue
        title = str(getattr(metric, "title", ""))
        if not title or title in WORKBUDDY_STAT_TITLES or _ISO_DAY.fullmatch(title):
            continue
        try:
            amount = Decimal(str(metric.value))
        except (TypeError, ValueError, InvalidOperation):
            continue
        if not amount.is_finite() or amount < 0:
            continue
        rows.append((title, amount))
    rows.sort(key=lambda row: (-row[1], row[0]))
    return rows


def credit_window_rows(
    daily: dict[date, Decimal], today: date, complete: bool, days: int = 7
) -> list[dict]:
    """Near-term credit rows; only a fully successful round may fill missing days with zero."""
    rows: list[dict] = []
    for offset in range(days - 1, -1, -1):
        day = today - timedelta(days=offset)
        value = daily.get(day)
        if value is None and not complete:
            continue
        rows.append({"date": day.isoformat(), "credits": str(value or Decimal(0))})
    return rows


class DraggableHeader(QFrame):
    """Header drag surface used to move the entire frameless window."""

    pressed = Signal(QPoint)
    dragged = Signal(QPoint)
    released = Signal(QPoint)

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self._drag_active = False
        self._sorting_shortcuts: ProviderShortcuts | None = None
        self._surface_origin: QPoint | None = None
        self._pressed_surface: QWidget | None = None

    def eventFilter(self, watched, event) -> bool:
        kind = event.type()
        if kind == QEvent.Type.ChildAdded and isinstance(watched, ProviderShortcuts):
            # 重新收藏平台时胶囊会重建，新按钮也走同一套点击和拖动判定。
            child = event.child()
            if isinstance(child, QAbstractButton):
                child.installEventFilter(self)
        elif kind == QEvent.Type.MouseButtonPress and event.button() == Qt.MouseButton.LeftButton:
            if watched is self.parentWidget() and event.position().y() >= self.y():
                return False
            self._surface_origin = event.globalPosition().toPoint()
            self._pressed_surface = watched
            self._drag_active = False
            # 保留按钮原生按下/点击行为，越过系统拖动阈值后才接管这次手势。
            return not isinstance(watched, QAbstractButton)
        elif watched is self._pressed_surface and self._surface_origin is not None:
            if kind == QEvent.Type.MouseMove and event.buttons() & Qt.MouseButton.LeftButton:
                point = event.globalPosition().toPoint()
                if self._sorting_shortcuts is not None:
                    self._sorting_shortcuts.move_reorder(point)
                    return True
                if not self._drag_active:
                    delta = point - self._surface_origin
                    if delta.manhattanLength() < QApplication.startDragDistance():
                        return False
                    strip = watched.parentWidget() if isinstance(watched, QPushButton) else None
                    # 一次手势只选一个用途：标签行内横拖排序，向行外拖仍沿用窗口移动。
                    if (
                        isinstance(watched, QPushButton) and isinstance(strip, ProviderShortcuts)
                        and abs(delta.x()) > abs(delta.y()) and strip.start_reorder(watched, point)
                    ):
                        self._sorting_shortcuts = strip
                        return True
                    self._drag_active = True
                    if isinstance(watched, QAbstractButton):
                        watched.setDown(False)
                    self.pressed.emit(self._surface_origin)
                self.dragged.emit(point)
                return True
            if kind == QEvent.Type.Hide or (
                kind == QEvent.Type.UngrabMouse and self._sorting_shortcuts is not None
            ) or (
                kind == QEvent.Type.MouseButtonRelease and event.button() == Qt.MouseButton.LeftButton
            ):
                dragging = self._drag_active
                sorting = self._sorting_shortcuts
                origin = self._surface_origin
                self._surface_origin = self._pressed_surface = None
                self._drag_active = False
                self._sorting_shortcuts = None
                if sorting is not None:
                    released = kind == QEvent.Type.MouseButtonRelease
                    sorting.finish_reorder(event.globalPosition().toPoint() if released else None)
                    return released
                if dragging:
                    self.released.emit(origin if kind == QEvent.Type.Hide else event.globalPosition().toPoint())
                return dragging and kind == QEvent.Type.MouseButtonRelease
        return False

    def _blocks_drag_at(self, point: QPoint) -> bool:
        child = self.childAt(point)
        while child is not None and child is not self:
            if isinstance(child, (QComboBox, QAbstractButton)):
                return True
            child = child.parentWidget()
        return False

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            if self._blocks_drag_at(event.position().toPoint()):
                self._drag_active = False
                event.accept()
                return
            self._drag_active = True
            self.pressed.emit(event.globalPosition().toPoint())
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event) -> None:
        if event.buttons() & Qt.MouseButton.LeftButton:
            if not self._drag_active:
                event.accept()
                return
            self.dragged.emit(event.globalPosition().toPoint())
            event.accept()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            if self._drag_active:
                self.released.emit(event.globalPosition().toPoint())
            self._drag_active = False
            event.accept()
            return
        super().mouseReleaseEvent(event)


def set_panel_tool_icon(button, name, standard, role="", color=None) -> None:
    tokens = current_theme()
    active_color = tokens.danger if role == "close" else tokens.accent_hover
    icon = fluent_icon(name, active_color=active_color, color=color)
    button.setIcon(icon if not icon.isNull() else button.style().standardIcon(standard))


def create_panel_tool_button(name, standard, tooltip, *, role="", parent=None):
    # 主面板与紧凑看板共用尺寸、焦点、悬停和关闭按钮角色，避免出现另一套系统标题栏样式。
    button = QToolButton(parent)
    button.setObjectName("panelToolButton")
    button.setIconSize(QSize(18, 18))
    button.setFixedSize(32, 32)
    button.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
    if role:
        button.setProperty("role", role)
    bind_text(button, tooltip, method="setToolTip")
    bind_text(button, tooltip, method="setAccessibleName")
    set_panel_tool_icon(button, name, standard, role)
    return button


class MinuteCalendarWidget(QCalendarWidget):
    """Compact calendar grid whose cell states follow the application theme."""

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("minuteCalendar")
        self.setNavigationBarVisible(False)
        self.setFirstDayOfWeek(Qt.DayOfWeek.Monday)
        self.setVerticalHeaderFormat(QCalendarWidget.VerticalHeaderFormat.NoVerticalHeader)
        self.setHorizontalHeaderFormat(QCalendarWidget.HorizontalHeaderFormat.ShortDayNames)
        self.setGridVisible(False)
        self.setLocale(ui_locale())
        bind_text(self, "分时日期日历", method='setAccessibleName')
        self.setFixedSize(264, 190)
        self._selectable_dates: set[str] | None = None
        self.refresh_theme()

    def setSelectableDates(self, values: list[QDate]) -> None:
        self._selectable_dates = {
            value.toString("yyyy-MM-dd") for value in values if value.isValid()
        }
        self.updateCells()

    def isDateSelectable(self, value: QDate) -> bool:
        return (
            self.minimumDate() <= value <= self.maximumDate()
            and (
                self._selectable_dates is None
                or value.toString("yyyy-MM-dd") in self._selectable_dates
            )
        )

    def refresh_theme(self) -> None:
        tokens = current_theme()
        header_format = QTextCharFormat()
        header_format.setForeground(QColor(tokens.subtext))
        for day in Qt.DayOfWeek:
            self.setWeekdayTextFormat(day, header_format)
        self.updateCells()

    def paintCell(self, painter: QPainter, rect, value: QDate) -> None:
        tokens = current_theme()
        in_month = value.year() == self.yearShown() and value.month() == self.monthShown()
        selectable = in_month and self.isDateSelectable(value)
        selected = selectable and value == self.selectedDate()
        today = selectable and value == QDate.currentDate() and not selected
        cell = rect.adjusted(4, 2, -4, -2)

        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        if selected:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(tokens.accent))
            painter.drawRoundedRect(cell, 6, 6)
            text_color = QColor(tokens.on_accent)
        else:
            if today:
                painter.setPen(QPen(QColor(tokens.accent), 1))
                painter.setBrush(Qt.BrushStyle.NoBrush)
                painter.drawRoundedRect(cell, 6, 6)
            text_color = QColor(tokens.text if selectable else tokens.disabled)
        painter.setPen(text_color)
        painter.drawText(rect, Qt.AlignmentFlag.AlignCenter, tr(str(value.day())))
        painter.restore()


class MinuteCalendarPopup(QFrame):
    """Popup calendar with compact month navigation and range-aware selection."""

    dateSelected = Signal(QDate)

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint)
        self.setObjectName("minuteCalendarPopup")
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        self.setFixedWidth(288)
        self._selected_date = QDate.currentDate()

        layout = QVBoxLayout(self)
        layout.setContentsMargins(11, 9, 11, 11)
        layout.setSpacing(4)

        header = QHBoxLayout()
        header.setContentsMargins(0, 0, 0, 0)
        header.setSpacing(4)
        self.previous_month_button = self._month_button("‹", "上个月")
        self.month_label = QLabel()
        self.month_label.setObjectName("minuteCalendarMonth")
        self.month_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.next_month_button = self._month_button("›", "下个月")
        header.addWidget(self.previous_month_button)
        header.addWidget(self.month_label, 1)
        header.addWidget(self.next_month_button)
        layout.addLayout(header)

        self.calendar = MinuteCalendarWidget(self)
        layout.addWidget(self.calendar, 0, Qt.AlignmentFlag.AlignHCenter)
        self._escape_shortcut = QShortcut(QKeySequence(Qt.Key.Key_Escape), self)
        self._escape_shortcut.setContext(Qt.ShortcutContext.WidgetWithChildrenShortcut)
        self._escape_shortcut.activated.connect(self.close)
        self.previous_month_button.clicked.connect(lambda: self._change_month(-1))
        self.next_month_button.clicked.connect(lambda: self._change_month(1))
        self.calendar.clicked.connect(self._select_date)
        self.calendar.activated.connect(self._select_date)
        self._update_month_header()

    def _month_button(self, text: str, tooltip: str) -> QToolButton:
        button = QToolButton(self)
        button.setObjectName("minuteCalendarNavButton")
        bind_text(button, text)
        bind_text(button, tooltip, method='setToolTip')
        bind_text(button, tooltip, method='setAccessibleName')
        button.setFixedSize(28, 26)
        return button

    def setDateRange(self, minimum: QDate, maximum: QDate) -> None:
        self.calendar.setDateRange(minimum, maximum)
        self._update_month_header()

    def setSelectableDates(self, values: list[QDate]) -> None:
        self.calendar.setSelectableDates(values)

    def setDate(self, value: QDate) -> None:
        if not value.isValid():
            return
        self._selected_date = value
        self.calendar.setSelectedDate(value)
        self.calendar.setCurrentPage(value.year(), value.month())
        self._update_month_header()

    def refresh_theme(self) -> None:
        self.calendar.refresh_theme()
        self.update()

    def _month_intersects_range(self, first: QDate) -> bool:
        last = QDate(first.year(), first.month(), first.daysInMonth())
        return last >= self.calendar.minimumDate() and first <= self.calendar.maximumDate()

    def _change_month(self, offset: int) -> None:
        shown = QDate(self.calendar.yearShown(), self.calendar.monthShown(), 1)
        target = shown.addMonths(offset)
        if not self._month_intersects_range(target):
            return
        self.calendar.setCurrentPage(target.year(), target.month())
        self._update_month_header()

    def _update_month_header(self) -> None:
        shown = QDate(self.calendar.yearShown(), self.calendar.monthShown(), 1)
        bind_text(self.month_label, f"{shown.year()}年{shown.month()}月")
        self.previous_month_button.setEnabled(self._month_intersects_range(shown.addMonths(-1)))
        self.next_month_button.setEnabled(self._month_intersects_range(shown.addMonths(1)))

    def _select_date(self, value: QDate) -> None:
        in_shown_month = (
            value.year() == self.calendar.yearShown()
            and value.month() == self.calendar.monthShown()
        )
        if (
            not in_shown_month
            or not self.calendar.isDateSelectable(value)
        ):
            # Qt 仍可能通过键盘把高亮移到禁用日期；恢复原值可确保无数据日期不会被提交。
            self.setDate(self._selected_date)
            return
        self._selected_date = value
        self.dateSelected.emit(value)
        self.close()

    def keyPressEvent(self, event) -> None:
        if event.key() == Qt.Key.Key_Escape:
            self.close()
            event.accept()
            return
        super().keyPressEvent(event)


class MinuteDateEdit(QWidget):
    """Fixed-size previous/date/next selector used by the minute chart."""

    dateChanged = Signal(QDate)

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("minuteDateEdit")
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        self.setFixedSize(100, 24)
        self._minimum_date = QDate(1752, 9, 14)
        self._maximum_date = QDate(9999, 12, 31)
        self._date = QDate.currentDate()
        self._selectable_dates: list[QDate] | None = None

        layout = QHBoxLayout(self)
        layout.setContentsMargins(1, 1, 1, 1)
        layout.setSpacing(0)
        self.previous_button = self._button("‹", "前一天", "minuteDatePreviousButton", 24)
        self.date_button = self._button("", "选择分时日期", "minuteDateTextButton", 50)
        self.next_button = self._button("›", "后一天", "minuteDateNextButton", 24)
        layout.addWidget(self.previous_button)
        layout.addWidget(self.date_button)
        layout.addWidget(self.next_button)

        self.popup = MinuteCalendarPopup(self)
        self.previous_button.clicked.connect(lambda: self._change_day(-1))
        self.next_button.clicked.connect(lambda: self._change_day(1))
        self.date_button.clicked.connect(self.showCalendarPopup)
        self.popup.dateSelected.connect(self.setDate)
        self._sync_display()

    def _button(self, text: str, tooltip: str, name: str, width: int) -> QToolButton:
        button = QToolButton(self)
        button.setObjectName(name)
        bind_text(button, text)
        bind_text(button, tooltip, method='setToolTip')
        bind_text(button, tooltip, method='setAccessibleName')
        button.setFixedSize(width, 22)
        return button

    def date(self) -> QDate:
        return self._date

    def minimumDate(self) -> QDate:
        return self._minimum_date

    def maximumDate(self) -> QDate:
        return self._maximum_date

    def setDateRange(self, minimum: QDate, maximum: QDate) -> None:
        if not minimum.isValid() or not maximum.isValid() or minimum > maximum:
            return
        self._minimum_date = minimum
        self._maximum_date = maximum
        self.popup.setDateRange(minimum, maximum)
        self.setDate(self._date)
        self._update_button_states()

    def setSelectableDates(self, values: list[QDate]) -> None:
        unique_values = {
            value.toString("yyyy-MM-dd"): value
            for value in values
            if value.isValid() and self._minimum_date <= value <= self._maximum_date
        }
        self._selectable_dates = sorted(
            unique_values.values(), key=lambda value: value.toJulianDay()
        )
        self.popup.setSelectableDates(self._selectable_dates)
        self._update_button_states()

    def setDate(self, value: QDate) -> None:
        if not value.isValid():
            return
        bounded = value
        if bounded < self._minimum_date:
            bounded = self._minimum_date
        elif bounded > self._maximum_date:
            bounded = self._maximum_date
        changed = bounded != self._date
        self._date = bounded
        self._sync_display()
        if changed:
            self.dateChanged.emit(bounded)

    def _sync_display(self) -> None:
        bind_text(self.date_button, self._date.toString("MM-dd"))
        bind_text(self.date_button, self._date.toString("yyyy-MM-dd"), method="setToolTip")
        self.popup.setDate(self._date)
        self._update_button_states()

    def _update_button_states(self) -> None:
        enabled = self.isEnabled()
        if self._selectable_dates is None:
            has_previous = self._date > self._minimum_date
            has_next = self._date < self._maximum_date
        else:
            current_day = self._date.toJulianDay()
            has_previous = any(
                value.toJulianDay() < current_day for value in self._selectable_dates
            )
            has_next = any(
                value.toJulianDay() > current_day for value in self._selectable_dates
            )
        self.previous_button.setEnabled(enabled and has_previous)
        self.date_button.setEnabled(enabled)
        self.next_button.setEnabled(enabled and has_next)

    def _change_day(self, offset: int) -> None:
        if self._selectable_dates is None:
            self.setDate(self._date.addDays(offset))
            return
        current_day = self._date.toJulianDay()
        candidates = [
            value
            for value in self._selectable_dates
            if (value.toJulianDay() - current_day) * offset > 0
        ]
        if candidates:
            # 前后按钮跳过无数据日期，只移动到对应方向最近的有效日期。
            self.setDate(min(candidates, key=lambda value: abs(value.daysTo(self._date))))

    def showCalendarPopup(self) -> None:
        if not self.isEnabled():
            return
        if self.popup.isVisible():
            self.popup.close()
            return
        self.popup.setDate(self._date)
        self.popup.adjustSize()
        below = self.mapToGlobal(QPoint(0, self.height() + 2))
        above = self.mapToGlobal(QPoint(0, -self.popup.height() - 2))
        screen = QGuiApplication.screenAt(below) or self.screen()
        available = screen.availableGeometry()
        x = max(available.left(), min(below.x(), available.right() - self.popup.width() + 1))
        y = below.y()
        if y + self.popup.height() - 1 > available.bottom() and above.y() >= available.top():
            y = above.y()
        self.popup.move(x, max(available.top(), y))
        self.popup.show()
        self.popup.raise_()
        self.popup.calendar.setFocus(Qt.FocusReason.PopupFocusReason)

    def setEnabled(self, enabled: bool) -> None:
        super().setEnabled(enabled)
        if not enabled:
            self.popup.close()
        self._update_button_states()

    def refresh_theme(self) -> None:
        self.popup.refresh_theme()
        self.update()

    def closeEvent(self, event) -> None:
        self.popup.close()
        super().closeEvent(event)


class StatusDot(QWidget):
    """Small semantic status mark that follows live theme changes."""

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self._role = "accent"
        self._explicit_color: QColor | None = None
        self.setFixedSize(12, 12)

    def set_role(self, role: str) -> None:
        self._role = role
        self._explicit_color = None
        self.update()

    def set_color(self, color: str) -> None:
        """Keep the old color API available for callers outside MainPanel."""
        self._explicit_color = QColor(color)
        self.update()

    def refresh_theme(self) -> None:
        self.update()

    def paintEvent(self, _event) -> None:
        tokens = current_theme()
        color = self._explicit_color or QColor(getattr(tokens, self._role, tokens.accent))
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(color)
        painter.drawEllipse(2, 2, 8, 8)
        painter.end()


class AccountArt(QLabel):
    """平台和套餐来自当前账户；装饰卡面不占用额外的数据槽。"""

    def __init__(self):
        super().__init__()
        self.setFixedHeight(42)
        self.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Fixed)
        self.setTextFormat(Qt.TextFormat.PlainText)

    def paintEvent(self, event) -> None:
        light = current_theme().name == "light"
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        gradient = QLinearGradient(0, 0, self.width(), self.height())
        gradient.setColorAt(0, QColor(255, 255, 255, 242 if light else 217))
        gradient.setColorAt(1, QColor(214, 218, 226, 217) if light else QColor(200, 204, 212, 191))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(gradient)
        painter.drawRoundedRect(QRectF(self.rect()), 6, 6)
        painter.setBrush(QColor("#C9A94E"))
        painter.drawRoundedRect(QRectF(self.width() - 28, 22, 18, 12), 3, 3)
        font = self.font()
        font.setPixelSize(10)
        font.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 1)
        painter.setFont(font)
        painter.setPen(QColor("#535A66" if light else "#3F434B"))
        area = self.rect().adjusted(10, 0, -34, -8)
        if painter.fontMetrics().horizontalAdvance(self.text()) > area.width():
            font.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 0)
            painter.setFont(font)
        painter.drawText(area, Qt.AlignmentFlag.AlignBottom | Qt.AlignmentFlag.AlignLeft,
                         painter.fontMetrics().elidedText(self.text(), Qt.TextElideMode.ElideRight, area.width()))


class ElidedLabel(QLabel):
    def minimumSizeHint(self) -> QSize:
        return QSize(0, super().minimumSizeHint().height())

    def displayed_text(self) -> str:
        return self.fontMetrics().elidedText(self.text(), Qt.TextElideMode.ElideRight, self.contentsRect().width())

    def event(self, event) -> bool:
        if event.type() == QEvent.Type.ToolTip and self.displayed_text() != self.text():
            # 保留来源说明，窄宽下的统计名称或错误文字也可完整读取。
            details = self.toolTip()
            full = self.text() if not details or details == self.text() else f"{self.text()}\n{details}"
            QToolTip.showText(event.globalPos(), "<qt>" + escape(full).replace("\n", "<br>") + "</qt>", self)
            return True
        return super().event(event)

    def paintEvent(self, event) -> None:
        # 仅省略绘制文字，读屏和业务绑定仍能取到完整文本。
        area = self.contentsRect()
        text = self.displayed_text()
        if text == self.text():
            super().paintEvent(event)
            return
        painter = QPainter(self)
        painter.setPen(self.palette().color(self.foregroundRole()))
        painter.drawText(area, self.alignment(), text)


class MetricCard(QFrame):
    """单项指标，主值与账户明细共用同一套数据绑定。"""

    def __init__(self, title: str, icon_name: str, parent: QWidget | None = None):
        super().__init__(parent)
        self.icon_name = icon_name
        self.setObjectName("metricCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(1)

        self.title_label = bind_text(QLabel(), title)
        self.title_label.setObjectName("metricLabel")
        self.title_row = QHBoxLayout()
        self.title_row.setContentsMargins(0, 0, 0, 0)
        self.title_row.setSpacing(6)
        self.title_row.addWidget(self.title_label)
        self.title_row.addStretch(1)
        self.value = bind_text(QLabel(), "--")
        self.value.setObjectName("metricValue")
        self.detail = QLabel()
        self.detail.setObjectName("metricDetail")
        self.footer = QLabel()
        self.footer.setObjectName("muted")
        # 套餐/模型名称与额度值可来自服务商，按原文展示而非解释为 HTML。
        for label in (self.title_label, self.value, self.detail, self.footer):
            label.setTextFormat(Qt.TextFormat.PlainText)
        self.detail.hide()
        self.footer.hide()

        layout.addLayout(self.title_row)
        self.value_row = QHBoxLayout()
        self.value_row.setSpacing(6)
        self.value_row.addWidget(self.value)
        layout.addLayout(self.value_row)
        layout.addWidget(self.detail)
        layout.addWidget(self.footer)

    def set_variant(self, variant: str) -> None:
        self.value.setObjectName("heroValue" if variant == "hero" else "metricValue")
        if variant == "hero":
            # 样窗的大数字使用紧字距和独立行高，让读数与旁边的单位沿基线对齐。
            font = self.value.font()
            font.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, -0.5)
            self.value.setFont(font)
            self.value.setContentsMargins(0, 0, 0, 2)
            self.value.setMinimumHeight(38)
        if variant == "row":
            self.value_row.removeWidget(self.value)
            self.title_row.addWidget(self.value)
            self.value.setObjectName("accountRowValue")
            self.title_label.setWordWrap(True)
        self.setProperty("variant", variant)

    def set_values(self, value: str, detail: str = "", footer: str = "") -> None:
        bind_text(self.value, value)
        bind_text(self.detail, detail)
        bind_text(self.footer, footer)
        bind_text(self.detail, detail, method='setToolTip')
        bind_text(self.footer, footer, method='setToolTip')

    def set_title(self, title: str) -> None:
        bind_text(self.title_label, title)


def quota_progress_bar(name: str, height: int) -> QProgressBar:
    bar = QProgressBar()
    bar.setObjectName(name)
    bar.setRange(0, 100)
    bar.setTextVisible(False)
    bar.setFixedHeight(height)
    # Qt 默认按带百分比文字的进度条预留宽度，会把并排的账户卡挤窄。
    bar.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Fixed)
    bar.setProperty("tone", "normal")
    return bar


def set_quota_progress(
    bar: QProgressBar, remaining: float | None, *, value: QLabel | None = None,
    stale: bool = False, resets_at: datetime | None = None,
) -> None:
    bar.setValue(0 if remaining is None else round(remaining))
    set_quota_tone(bar, value, quota_tone(remaining, stale=stale, resets_at=resets_at))


class QuotaRow(QWidget):
    """次要额度在同一行显示剩余量与重置日期，完整时间保留在悬停提示。"""

    TITLE_WIDTH = 66

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        layout = QHBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(8)
        self.title_label = QLabel()
        self.title_label.setObjectName("metricDetail")
        self.title_label.setTextFormat(Qt.TextFormat.PlainText)
        self.title_label.setFixedWidth(self.TITLE_WIDTH)
        self.bar = quota_progress_bar("quotaMiniBar", 4)
        self.value = QLabel()
        self.value.setObjectName("quotaRowValue")
        self.value.setTextFormat(Qt.TextFormat.PlainText)
        self.value.setFixedWidth(34)
        self.value.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        self.reset = QLabel()
        self.reset.setObjectName("metricDetail")
        layout.addWidget(self.title_label)
        layout.addWidget(self.bar, 1, Qt.AlignmentFlag.AlignVCenter)
        layout.addWidget(self.value)
        layout.addWidget(self.reset)
        self.hide()

    def _elided_title(self, title: str) -> str:
        # 模型名等长标题按实际字体截断，避免把进度条挤没；完整标题在悬停提示里。
        self.title_label.ensurePolished()
        metrics = self.title_label.fontMetrics()
        label = tr(title)
        # 两个模型组都带周期，直接截断会把 5 小时和周额度显示成同一个名称。
        if title == "Gemini · 周额度":
            label = "Gemini 7d"
        elif title == "Claude/GPT · 5 小时额度":
            label = "C/G 5h"
        elif title == "Claude/GPT · 周额度":
            label = "C/G 7d"
        elif title.startswith("gemini-"):
            label = label.removeprefix("gemini-")
        if title == "每周额度" and metrics.horizontalAdvance(label) > self.TITLE_WIDTH:
            label = tr("周额度")
        return metrics.elidedText(label, Qt.TextElideMode.ElideRight, self.TITLE_WIDTH)

    def set_window(
        self, title: str, remaining: float | None, tooltip: str, reset: str = "",
        *, stale: bool = False, resets_at: datetime | None = None,
    ) -> None:
        self.title_label.setFixedWidth(self.TITLE_WIDTH)
        self.value.setFixedWidth(34)
        self.bar.show()
        bind_text(self.title_label, lambda: self._elided_title(title))
        bind_text(self.value, "--" if remaining is None else f"{remaining:.0f}%")
        bind_text(self, lambda: f"{tr(title)} · {tr(tooltip)}", method="setToolTip")
        bind_text(self.reset, f"{reset} 重置" if reset else "")
        self.reset.setVisible(bool(reset))
        set_quota_progress(self.bar, remaining, value=self.value, stale=stale, resets_at=resets_at)
        self.show()

    def set_credits(self, metric: QuotaMetric) -> None:
        # 已保存的快照仅有剩余量及原始总额说明；分母未知时只展示读数。
        total = _TOTAL_CREDITS.search(metric.detail)
        remaining = str(metric.value)
        try:
            capacity = Decimal(total[1].replace(",", "")) if total else 0
        except InvalidOperation:
            capacity = 0
        text = f"{remaining} / {total[1]}" if capacity else remaining
        bind_text(self.title_label, metric.title.removesuffix("积分"))
        self.title_label.setFixedWidth(self.title_label.sizeHint().width())
        bind_text(self.value, text)
        self.value.setFixedWidth(self.value.sizeHint().width() + 2)
        bind_text(self, lambda: f"{tr(metric.title)} · {tr(metric.detail) or metric.value}", method="setToolTip")
        self.reset.hide()
        try:
            ratio = Decimal(remaining.replace(",", "")) / capacity if capacity else None
        except (InvalidOperation, ValueError):
            ratio = None
        self.bar.show()
        percentage = float(min(1, max(0, ratio))) * 100 if ratio is not None and ratio.is_finite() else None
        set_quota_progress(self.bar, percentage, value=self.value)
        self.show()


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
        hit = int(row.get("cache_hit_tokens", 0) or 0)
        miss = int(row.get("cache_miss_tokens", 0) or 0)
        output = int(row.get("output_tokens", 0) or 0)
        total = int(row["total_tokens"]) if "local_detail" in row else hit + miss + output
        bind_text(self.date_label, usage_date.strftime("%m/%d"))
        bind_text(self.total_label, f"总计 {compact_tokens(total)}")
        self.model_label.setText(str(row.get("model") or "unknown"))
        for label, value in zip(self.value_labels, (hit, miss, output)):
            bind_text(label, compact_tokens(value))
        bind_text(self.rate_label, "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%")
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


class RoundedTrendBars(pg.BarGraphItem):
    def set_highlights(self, today: int | None, hovered: int | None) -> None:
        # 月图的最后一条可能是缓存日期，只有真实的今天使用强调色。
        tokens = current_theme()
        ink = QColor("#111318" if tokens.name == "light" else "#FFFFFF")
        ink.setAlphaF(0.22 if tokens.name == "light" else 0.32)
        colors = [ink] * len(self.opts["x"])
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
        width = self.opts["width"]
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setPen(Qt.PenStyle.NoPen)
        colors = self.opts["brushes"]
        for index, (x, height) in enumerate(zip(self.opts["x"], self.opts["height"])):
            if height > 0:
                painter.setBrush(colors[index] if colors is not None else self.opts["brush"])
                painter.drawRoundedRect(QRectF(x - width / 2, 0, width, height),
                                        min(rx, width / 2), min(ry, height / 2))
        painter.restore()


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

        self.plot = pg.PlotWidget(axisItems={"left": MoneyAxis(orientation="left")})
        self.plot.setStyleSheet("border: 0;")
        self.plot.setMinimumHeight(40)
        self.plot.setMouseEnabled(x=False, y=False)
        self.plot.hideButtons()
        self.plot.setMenuEnabled(False)
        bind_text(self.plot, "", method='setToolTip')
        self.plot.showGrid(x=False, y=False)
        self.empty_label = bind_text(QLabel(self.plot), "近 7 天暂无模型用量")
        self.empty_label.setObjectName("muted")
        self.empty_label.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.empty_label.hide()

        axis_font = QFont("Microsoft YaHei UI")
        axis_font.setPixelSize(10)
        left_axis = self.plot.getAxis("left")
        bottom_axis = self.plot.getAxis("bottom")
        left_axis.setTickFont(axis_font)
        bottom_axis.setTickFont(axis_font)
        bottom_axis.setStyle(hideOverlappingLabels=False)
        left_axis.setStyle(hideOverlappingLabels=False)
        left_axis.setWidth(44)
        left_axis.enableAutoSIPrefix(False)
        bottom_axis.setHeight(16)
        bottom_axis.setStyle(tickLength=0, tickTextOffset=2)
        self.plot.hideAxis("left")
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
        self._mouse_proxy = pg.SignalProxy(
            self.plot.scene().sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved
        )
        self.plot.scene().sigMouseClicked.connect(self._on_bar_clicked)
        center_layout.addWidget(self.plot, 1)
        columns.addWidget(center_col, 1)

        layout.addLayout(columns, 1)
        self._connect_theme_changes()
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

    def _connect_theme_changes(self) -> None:
        try:
            controller = theme_controller()
        except RuntimeError:
            return
        controller.changed.connect(self._on_theme_changed)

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
        self.plot.setXRange(-0.5, 6.5, padding=0)
        maximum = max(self._values, default=0.0)
        token_axis = self._token_mode or model_mode
        if self._credit_mode and not model_mode:
            ticks, top = credit_axis(maximum)
            self.plot.setYRange(0, top, padding=0)
            self.plot.getAxis("left").setTicks(
                [[(value, format_credit_number(value)) for value in ticks]]
            )
        else:
            tick_max = max(1.0 if token_axis else 0.01, maximum)
            self.plot.setYRange(0, tick_max * 1.08 if maximum > 0 else tick_max, padding=0)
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
        while self.legend_layout.count():
            item = self.legend_layout.takeAt(0)
            if item.widget() is not None:
                item.widget().deleteLater()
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

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.refresh_theme()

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
        tooltip_layout = self.hover_tooltip.layout()
        if tooltip_layout is not None:
            tooltip_layout.activate()
        self.hover_tooltip.resize(self.hover_tooltip.sizeHint())
        anchor = self.plot.mapTo(self, local)
        x = anchor.x() + 10
        if x + self.hover_tooltip.width() > self.width() - 6:
            x = anchor.x() - self.hover_tooltip.width() - 10
        x = max(6, min(x, max(6, self.width() - self.hover_tooltip.width() - 6)))
        y = max(6, min(anchor.y() + 8, self.height() - self.hover_tooltip.height() - 6))
        self.hover_tooltip.move(x, y)
        self.hover_tooltip.raise_()
        self.hover_tooltip.show()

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
            hit = int(row.get("cache_hit_tokens", 0) or 0)
            miss = int(row.get("cache_miss_tokens", 0) or 0)
            output = int(row.get("output_tokens", 0) or 0)
            total = int(row["total_tokens"]) if "local_detail" in row else hit + miss + output
            cost = row.get("local_detail") or f"当日消耗金额　{format_minute_money(row.get('cost_cny'), self._currency)}"
            rate = "--" if hit + miss == 0 else f"{hit / (hit + miss) * 100:.1f}%"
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
        self.plot = pg.PlotWidget(axisItems={"left": MoneyAxis(orientation="left")})
        self.plot.setStyleSheet("border: 0;")
        self.plot.setMinimumHeight(40)
        self.plot.setMouseEnabled(x=False, y=False)
        self.plot.hideButtons()
        self.plot.setMenuEnabled(False)
        bind_text(self.plot, "", method="setToolTip")
        self.plot.hideAxis("left")
        axis_font = QFont("Microsoft YaHei UI")
        axis_font.setPixelSize(10)
        bottom_axis = self.plot.getAxis("bottom")
        bottom_axis.setTickFont(axis_font)
        bottom_axis.setHeight(16)
        bottom_axis.setStyle(hideOverlappingLabels=False, tickLength=0, tickTextOffset=2)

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
        self._mouse_proxy = pg.SignalProxy(
            self.plot.scene().sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved
        )
        self._connect_theme_changes()
        self._render()

    def _connect_theme_changes(self) -> None:
        try:
            controller = theme_controller()
        except RuntimeError:
            return
        controller.changed.connect(self._on_theme_changed)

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
        self.plot.setYRange(0, top, padding=0)
        self.plot.getAxis("left").setTicks(
            [[(value, format_credit_number(value)) for value in ticks]]
        )
        self.plot.setXRange(0.35, self._days + 0.65, padding=0)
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

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.refresh_theme()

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
        tooltip_layout = self.hover_tooltip.layout()
        if tooltip_layout is not None:
            tooltip_layout.activate()
        self.hover_tooltip.resize(self.hover_tooltip.sizeHint())
        anchor = self.plot.mapTo(self, local)
        x = anchor.x() + 10
        if x + self.hover_tooltip.width() > self.width() - 6:
            x = anchor.x() - self.hover_tooltip.width() - 10
        x = max(6, min(x, max(6, self.width() - self.hover_tooltip.width() - 6)))
        y = max(6, min(anchor.y() + 8, self.height() - self.hover_tooltip.height() - 6))
        self.hover_tooltip.move(x, y)
        self.hover_tooltip.raise_()
        self.hover_tooltip.show()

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
        while self.rows_layout.count():
            item = self.rows_layout.takeAt(0)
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
        tooltip.layout().activate()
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
        self._mouse_proxy = pg.SignalProxy(
            self.plot.scene().sigMouseMoved, rateLimit=60, slot=self._on_mouse_moved
        )
        self.plot.getViewBox().sigXRangeChanged.connect(self._on_main_range_changed)
        try:
            theme_controller().changed.connect(self._on_theme_changed)
        except RuntimeError:
            pass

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
            try:
                minute = int(row.get("minute", -1))
            except (TypeError, ValueError):
                continue
            token_type = str(row.get("token_type", ""))
            if not 0 <= minute < 1440 or token_type not in values:
                continue
            bucket_index = minute // interval_minutes
            values[token_type][bucket_index] += max(
                0, int(row.get("token_amount", 0) or 0)
            )
        cost_values: list[Decimal | None] = [None] * len(bucket_starts)
        for row in cost_rows or []:
            try:
                minute = int(row.get("minute", -1))
                cost = Decimal(str(row.get("cost_cny")))
            except (InvalidOperation, TypeError, ValueError):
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
            except (TypeError, ValueError):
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
        self.plot.setYRange(0, max(1, maximum * 1.08), padding=0)
        self.navigator.setYRange(0, max(1, maximum * 1.08), padding=0)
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
            self.navigator.setXRange(*self._x_bounds, padding=0)
            self.navigator.getAxis("bottom").setTicks(
                [self._compact_axis_ticks(-0.5, right_bound, 6)]
            )
            visible_count = min(self.DEFAULT_VISIBLE_BUCKETS, point_count)
            high = right_bound
            low = max(-0.5, high - max(1, visible_count))
            self.region.setRegion((low, high))
            self.plot.setXRange(low, high, padding=0)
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
        low, high = self.region.getRegion()
        self._updating_region = True
        try:
            self.plot.setXRange(low, high, padding=0)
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
        values = tuple(self._values[key][bucket_index] for key, _label in self.SERIES)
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


class StatisticsCard(QFrame):
    """从已有统计中选三项显示，保留原始指标下标供切换平台复用。"""

    LABELS = (
        "本月使用金额",
        "历史总金额",
        "本月 Token",
        "近 7 天使用金额",
        "7日 Token",
    )
    SHORT_LABELS = {
        "本月消耗积分": "本月消耗",
        "今日消耗积分": "今日消耗",
        "本月调用次数": "本月调用",
        "累计 Token 数": "累计 Token",
        "峰值 Token 数": "峰值 Token",
        "最长任务时长": "最长任务",
    }

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("statisticsSection")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)

        self.title = bind_text(QLabel(), "使用统计")
        self.title.setObjectName("sectionTitle")
        self.title.hide()
        bind_text(self, "使用统计", method="setAccessibleName")

        columns = QHBoxLayout()
        columns.setContentsMargins(0, 0, 0, 0)
        columns.setSpacing(8)
        self._values: list[QLabel] = []
        self._names: list[QLabel] = []
        self._columns: list[QWidget] = []
        for label in self.LABELS:
            column = QWidget()
            column_layout = QVBoxLayout(column)
            column_layout.setContentsMargins(0, 0, 0, 0)
            column_layout.setSpacing(2)
            name = bind_text(ElidedLabel(), label)
            name.setObjectName("statLabel")
            name.setFixedHeight(18)
            name.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
            name.setTextFormat(Qt.TextFormat.PlainText)
            name.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
            if label == "历史总金额":
                # The provider has no lifetime total; this value is the local cache scope.
                bind_text(name, "按本机已缓存账单累计，未同步的早期账单不计入", method='setToolTip')
            value = bind_text(QLabel(), "--")
            value.setObjectName("statValue")
            value.setMinimumHeight(21)
            value.setContentsMargins(0, 0, 0, 2)
            value.setSizePolicy(QSizePolicy.Policy.Minimum, QSizePolicy.Policy.Preferred)
            value.setTextFormat(Qt.TextFormat.PlainText)
            value.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
            column_layout.addWidget(name)
            column_layout.addWidget(value)
            columns.addWidget(column, 1)
            self._columns.append(column)
            self._names.append(name)
            self._values.append(value)
        layout.addLayout(columns, 1)
        self.set_visible_columns((1, 2, 4))

    def set_visible_columns(self, indexes: Sequence[int]) -> None:
        visible = {index for index in indexes if 0 <= index < len(self._columns)}
        for index, column in enumerate(self._columns):
            column.setVisible(index in visible)

    def set_data(self, data: TokenData) -> None:
        bind_text(self.title, "使用统计")
        bind_text(self, "使用统计", method="setAccessibleName")
        for name, text in zip(self._names, self.LABELS):
            bind_text(name, text)
            bind_text(name, "按本机已缓存账单累计，未同步的早期账单不计入"
                if text == "历史总金额"
                else "", method='setToolTip')
        recent_rows = {str(row.get("date")): row for row in data.daily_usage}
        recent_dates = [date.today() - timedelta(days=offset) for offset in range(6, -1, -1)]
        recent_cost = sum(
            float(recent_rows.get(day.isoformat(), {}).get("cost_cny", 0) or 0)
            for day in recent_dates
        )
        recent_tokens = sum(
            int(recent_rows.get(day.isoformat(), {}).get("tokens", 0) or 0)
            for day in recent_dates
        )
        has_daily_data = data.today_tokens is not None
        values = (
            format_money(data.monthly_cost_cny, data.currency),
            format_money(data.total_cost_cny, data.currency),
            compact_tokens(data.monthly_usage_tokens) if data.monthly_usage_tokens is not None else "--",
            format_money(recent_cost, data.currency) if has_daily_data else "--",
            compact_tokens(recent_tokens) if has_daily_data else "--",
        )
        for label, value in zip(self._values, values):
            bind_text(label, value)
            bind_text(label, "", method='setToolTip')
        self.set_visible_columns((1, 2, 4))

    def set_quota_data(
        self,
        data: TokenData,
        *,
        provider_name: str = "",
        default_names: Sequence[str] = (),
    ) -> None:
        # 尚未连接时 data 里没有 per_provider，调用方可以补上平台名和固定的统计项名称。
        provider_name = provider_name or (
            data.per_provider[0].provider_name if data.per_provider else "Codex"
        )
        bind_text(self.title, f"{provider_name} 使用统计")
        bind_text(self, f"{provider_name} 使用统计", method="setAccessibleName")
        metrics = data.quota_statistics
        if data.statistics_source == "device" and data.daily_usage and len(metrics) >= 4 and metrics[2].raw_value is None:
            # 仅有早期会话时仍给出可核对的历史信息，不把旧记录放进近 7 天。
            last = data.daily_usage[-1]["date"]
            metrics = [
                metrics[3], QuotaMetric("活跃天数", str(len(data.daily_usage))),
                QuotaMetric("最近活动", last[5:].replace("-", "/"), last),
            ]
        if not metrics and data.per_provider and data.per_provider[0].provider_id in {"gemini", "gemini_web", "antigravity"}:
            # Google 只返回额度，不提供 Token 明细。三列直接汇总已知百分比，不能相加或当作调用次数。
            limits = [(used, w.title) for w in data.quota_windows if (used := quota_used_percent(w.used_percent)) is not None]
            default_names = ("额度项", "已用尽", "最低剩余")
            if limits:
                highest, title = max(limits)
                metrics = [
                    QuotaMetric(default_names[0], str(len(limits))),
                    QuotaMetric(default_names[1], str(sum(used >= 100 for used, _ in limits))),
                    QuotaMetric(default_names[2], f"{max(0.0, 100 - highest):.0f}%", title),
                ]
        items = [(metric.title, metric.value, metric.detail) for metric in metrics]
        source_tooltip = {
            "interface": f"来自 {provider_name} 账号统计",
            "cache": f"当前显示最近一次缓存的 {provider_name} 账号统计",
        }.get(data.statistics_source, "")
        for index, (name, value) in enumerate(zip(self._names, self._values)):
            if index < len(items):
                title, text, tooltip = items[index]
                tooltip = source_tooltip or tooltip
                short_label = self.SHORT_LABELS.get(title, title)
                bind_text(name, short_label)
                bind_text(name, "\n".join(filter(None, (title, tooltip))) if short_label != title else tooltip,
                          method='setToolTip')
                metric = metrics[index]
                bind_text(value, lambda metric=metric: (
                    tr(compact_tokens(metric.raw_value)) if metric.value_kind == "local_tokens"
                    and metric.raw_value is not None and metric.raw_value >= 10_000 else format_quota_metric(metric)
                ))
                bind_text(value, tooltip or text, method='setToolTip')
            else:
                title = default_names[index] if index < len(default_names) else "--"
                bind_text(name, self.SHORT_LABELS.get(title, title))
                bind_text(name, "", method='setToolTip')
                bind_text(value, "--")
                bind_text(value, "", method='setToolTip')
        self.set_visible_columns((0, 1, 2))


class MainPanel(QFrame):
    settings_requested = Signal()
    refresh_requested = Signal()
    close_requested = Signal()
    pin_toggled = Signal(bool)
    provider_selected = Signal(str)
    connection_requested = Signal(str)
    api_connection_requested = Signal()
    provider_configuration_changed = Signal(str, bool)

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("panelFrame")
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.setMinimumWidth(PANEL_MIN_WIDTH)
        self.setMaximumWidth(PANEL_MAX_WIDTH)
        self._theme_mode = "dark"
        self._resolved_theme = current_theme().name
        self._glass_blur = False
        self._glass_available: bool | None = None
        self._button_specs: list[tuple[QToolButton, str, QStyle.StandardPixmap, str]] = []
        self._minute_provider_id = ""
        self._quota_data: TokenData | None = None
        self._api_on_account = False
        self._minute_current_date = ""
        self._minute_current_rows: list[dict] = []
        self._minute_current_cost_rows: list[dict] = []
        self._minute_current_model_rows: list[dict] = []
        self._minute_current_status = "unavailable"
        self._speed_enabled = False
        self._speed_rows: list[dict] = []
        self._minute_usage_source = ""
        self._minute_usage_history: dict[str, list[dict]] = {}
        self._minute_cost_usage_history: dict[str, list[dict]] = {}
        self._minute_model_usage_history: dict[str, list[dict]] = {}
        self._minute_usage_days: list[str] = []
        self._minute_selected_date = ""
        self._minute_follows_latest = True
        self._daily_usage_by_date: dict[str, dict] = {}
        self._today_cost_cny: float | None = None
        self._today_tokens: int | None = None
        self._usage_card_loading = False
        self._currency = "CNY"
        self._display_provider_id = str(config_manager.get("ACTIVE_PROVIDER", "deepseek"))
        self._openai_balance_data: TokenData | None = None
        self._openai_connected = False
        self._openai_organization = ""

        root = QVBoxLayout(self)
        root.setContentsMargins(PANEL_PADDING_X, PANEL_PADDING_Y, PANEL_PADDING_X, PANEL_PADDING_Y)
        root.setSpacing(SECTION_SPACING)

        self.header = DraggableHeader()
        self.header.setObjectName("panelHeader")
        header_layout = QVBoxLayout(self.header)
        header_layout.setContentsMargins(0, 0, 0, 0)
        header_layout.setSpacing(SECTION_SPACING)

        self.header_row = QWidget()
        self.header_row.setFixedHeight(HEADER_ROW_HEIGHT)
        header_row_layout = QHBoxLayout(self.header_row)
        header_row_layout.setContentsMargins(0, 0, 0, 0)
        header_row_layout.setSpacing(6)

        bind_text(self.header, APP_DISPLAY_NAME, method="setAccessibleName")
        provider_id = str(config_manager.get("ACTIVE_PROVIDER", "deepseek"))
        # 保留选择模型和设置页复用的搜索面板，顶部仅通过胶囊入口访问。
        self.provider_quick_combo = ProviderQuickCombo(self.header)
        self.provider_quick_combo.setObjectName("headerProviderCombo")
        bind_text(self.provider_quick_combo, "快速切换数据平台", method='setAccessibleName')
        bind_text(self.provider_quick_combo, "一键切换订阅或 API 数据平台", method='setToolTip')
        self.provider_quick_combo.setFixedSize(150, 28)
        for item_id, item_name in list_providers():
            add_item(self.provider_quick_combo, item_name, item_id)
        self.provider_quick_combo.setCurrentIndex(
            max(0, self.provider_quick_combo.findData(provider_id))
        )
        self.provider_quick_combo.activated.connect(
            lambda _index: self.provider_selected.emit(str(self.provider_quick_combo.currentData() or ""))
        )
        self.provider_quick_combo.hide()

        self.pricing_badge = QLabel()
        self.pricing_badge.setObjectName("pricingBadge")
        self.pricing_badge.setProperty("pricingState", "offpeak")
        self.pricing_badge.setWordWrap(False)
        self.pricing_badge.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.pricing_badge.setFixedHeight(20)
        self.pricing_badge.hide()

        self.settings_back_button = QToolButton()
        self.settings_back_button.setObjectName("settingsBackButton")
        bind_text(self.settings_back_button, "返回面板")
        self.settings_back_button.setIcon(self.style().standardIcon(QStyle.StandardPixmap.SP_ArrowBack))
        self.settings_back_button.setIconSize(QSize(14, 14))
        self.settings_back_button.setFixedHeight(28)
        self.settings_back_button.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextBesideIcon)
        bind_text(self.settings_back_button, "返回面板", method='setAccessibleName')
        self.settings_back_button.hide()
        self.settings_back_button.clicked.connect(self._back_to_panel)
        self.settings_page_title = QLabel(tr("设置"))
        self.settings_page_title.setStyleSheet("font-size: 16px; font-weight: 600;")
        self.settings_page_title.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.settings_page_title.hide()

        self.settings_save_status = bind_text(QLabel(), "自动保存")
        self.settings_save_status.setObjectName("settingsSaveStatus")
        self.settings_save_status.setProperty("tone", "muted")
        self.settings_save_status.hide()

        self.pin_button = create_panel_tool_button(
            "pin", QStyle.StandardPixmap.SP_TitleBarShadeButton, "固定面板"
        )
        self.pin_button.setProperty("variant", "round")
        self.pin_button.setFixedSize(30, 30)
        self.pin_button.setIconSize(QSize(16, 16))
        self.pin_button.setCheckable(True)
        self.pin_button.clicked.connect(self._on_pin_clicked)
        self.set_pinned(not bool(config_manager.get("PANEL_AUTO_COLLAPSE_ON_DEACTIVATE", True)))

        self.close_button = self._round_tool_button(
            "chevron-up", QStyle.StandardPixmap.SP_TitleBarCloseButton, "收起"
        )
        self.close_button.setFixedSize(30, 30)
        self.close_button.clicked.connect(self.close_requested)

        header_row_layout.addWidget(self.settings_back_button, 1, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
        header_row_layout.addWidget(self.settings_page_title)

        self.chip_row = QWidget()
        self.chip_row.setFixedHeight(CHIP_ROW_HEIGHT)
        chip_row_layout = QHBoxLayout(self.chip_row)
        chip_row_layout.setContentsMargins(0, 0, 0, 0)
        chip_row_layout.setSpacing(6)
        self.provider_shortcuts = ProviderShortcuts(current_provider=provider_id)
        self.provider_shortcuts.selected.connect(self.provider_quick_combo.select_provider)
        self.provider_quick_combo.pins_changed.connect(self.provider_shortcuts.refresh)
        self.provider_quick_combo.configuration_changed.connect(self.provider_configuration_changed)
        self.provider_scroll = ProviderChipScroll()
        self.provider_scroll.setWidget(self.provider_shortcuts)
        self.provider_manage_button = ProviderManagerButton()
        self.provider_manage_button.clicked.connect(self.provider_quick_combo.showPopup)
        # 把快捷键绑定到实际按钮，进入设置或统计页后不抢占输入框的按键。
        self.provider_manage_button.setShortcut(QKeySequence("Ctrl+K"))
        bind_text(self.provider_manage_button, lambda: tr("管理平台") + "  Ctrl+K", method="setToolTip")
        self.provider_quick_combo.popup_anchor = self.provider_manage_button
        chip_row_layout.addWidget(self.provider_scroll, 1)
        chip_row_layout.addWidget(self.provider_manage_button)
        header_row_layout.addWidget(self.chip_row, 1)
        self.settings_save_status.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        self.settings_save_status.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        header_row_layout.addWidget(self.settings_save_status)
        header_row_layout.addWidget(self.pin_button)
        header_row_layout.addWidget(self.close_button)
        header_layout.addWidget(self.header_row)
        root.addWidget(self.header)
        # 单行标题几乎全是控件；直接监听实际命中的按钮、滚动视口和面板顶部留白。
        for surface in (self, self.provider_scroll.viewport(), self.provider_shortcuts,
                        *self.provider_shortcuts.buttons.values(), self.provider_manage_button,
                        self.pin_button, self.close_button, self.settings_back_button):
            surface.installEventFilter(self.header)

        body = QWidget()
        body.setObjectName("panelRoot")
        content = QVBoxLayout(body)
        content.setContentsMargins(0, 0, 0, 0)
        content.setSpacing(SECTION_SPACING)

        self.connection_card = PanelCard(margins=(24, 24, 24, 24), spacing=12)
        self.connection_logo = QLabel()
        self.connection_heading = QLabel()
        self.connection_heading.setObjectName("metricValue")
        self.connection_help = QLabel()
        self.connection_help.setObjectName("metricDetail")
        for label in (self.connection_logo, self.connection_heading, self.connection_help):
            label.setAlignment(Qt.AlignmentFlag.AlignCenter)
            label.setTextFormat(Qt.TextFormat.PlainText)
            label.setWordWrap(True)
            self.connection_card.layout().addWidget(label)
        self.connect_button = QPushButton()
        self.connect_button.setObjectName("primaryButton")
        self.connect_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.connect_button.clicked.connect(lambda: self.connection_requested.emit(self._display_provider_id))
        self.connection_card.layout().addWidget(self.connect_button, 0, Qt.AlignmentFlag.AlignHCenter)
        switch = bind_text(QToolButton(), "切换 AI 平台")
        switch.setObjectName("analyticsLink")
        switch.setCursor(Qt.CursorShape.PointingHandCursor)
        switch.clicked.connect(self.provider_quick_combo.showPopup)
        self.connection_card.layout().addWidget(switch, 0, Qt.AlignmentFlag.AlignHCenter)
        self.connection_card.hide()
        content.addWidget(self.connection_card, 0, Qt.AlignmentFlag.AlignVCenter)

        self.top_section = QWidget()
        self.top_section.setObjectName("topSection")
        # 两张卡按可见内容中较高的一张对齐。
        self.top_section.setSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Fixed)
        top_layout = QHBoxLayout(self.top_section)
        top_layout.setContentsMargins(0, 0, 0, 0)
        top_layout.setSpacing(SECTION_SPACING)

        self.main_card = PanelCard(margins=(15, 12, 15, 12), spacing=6)
        self.today_card = MetricCard("今日使用金额", "usage")
        self.today_card.set_variant("hero")
        self.today_card.title_label.setMinimumHeight(19)
        self.today_card.layout().setSpacing(6)
        self.quota_remaining_label = bind_text(QLabel(), "剩余")
        self.quota_remaining_label.setObjectName("metricLabel")
        self.quota_used_label = QLabel()
        self.quota_used_label.setObjectName("metricLabel")
        self.today_card.value_row.addWidget(self.quota_remaining_label, 0, Qt.AlignmentFlag.AlignBaseline)
        self.today_card.value_row.addStretch(1)
        self.today_card.value_row.addWidget(self.quota_used_label, 0, Qt.AlignmentFlag.AlignBaseline)
        self.today_card.value_row.setAlignment(self.today_card.value, Qt.AlignmentFlag.AlignBaseline)
        self.today_card.layout().removeWidget(self.today_card.detail)
        self.today_card.value_row.addWidget(self.today_card.detail, 0, Qt.AlignmentFlag.AlignBaseline)
        self.today_card.detail.setWordWrap(True)
        self.quota_remaining_label.hide()
        self.quota_used_label.hide()
        self.pricing_badge.setParent(self.today_card)
        self.today_card.title_row.addWidget(self.pricing_badge, 0, Qt.AlignmentFlag.AlignRight)
        # 主额度窗口的重置时间放在标题行右侧，省出一行给进度条和次要窗口。
        self.quota_reset_label = QLabel()
        self.quota_reset_label.setObjectName("metricLabel")
        self.quota_reset_label.setTextFormat(Qt.TextFormat.PlainText)
        self.quota_reset_label.hide()
        self.today_card.title_row.addWidget(self.quota_reset_label)
        self.quota_block = QWidget()
        quota_block_layout = QVBoxLayout(self.quota_block)
        quota_block_layout.setContentsMargins(0, 0, 0, 0)
        quota_block_layout.setSpacing(4)
        self.quota_bar = quota_progress_bar("quotaBar", 6)
        quota_block_layout.addWidget(self.quota_bar)
        self.quota_rows = [QuotaRow(), QuotaRow()]
        for row in self.quota_rows:
            quota_block_layout.addWidget(row)
        self.quota_hint = ElidedLabel()
        self.quota_hint.setObjectName("quotaHint")
        self.quota_hint.setTextFormat(Qt.TextFormat.PlainText)
        self.quota_hint.hide()
        quota_block_layout.addWidget(self.quota_hint)
        self.quota_block.hide()
        main_card_divider = QFrame()
        main_card_divider.setObjectName("divider")
        main_card_divider.setFrameShape(QFrame.Shape.HLine)
        main_card_divider.setFixedHeight(1)
        self.statistics = StatisticsCard()
        self.main_card.layout().addWidget(self.today_card)
        self.main_card.layout().addWidget(self.quota_block)
        self.main_card.layout().addWidget(main_card_divider)
        self.main_card.layout().addWidget(self.statistics)
        self.main_card.layout().addStretch(1)

        self.account_card = PanelCard(margins=(15, 13, 15, 13), spacing=5)
        self.account_title = bind_text(QLabel(), "账户")
        self.account_title.setObjectName("metricLabel")
        self.account_title.setTextFormat(Qt.TextFormat.PlainText)
        self.account_title.setFixedHeight(19)
        self.account_title.hide()
        self.balance_card = MetricCard("账户余额", "balance")
        self.balance_card.set_variant("compact")
        self.balance_card.value.setMinimumHeight(26)
        self.balance_card.detail.setWordWrap(True)
        self.openai_connection_button = bind_text(QPushButton(), "连接账户")
        self.openai_connection_button.setObjectName("openaiConnectionButton")
        self.openai_connection_button.clicked.connect(lambda: self.connection_requested.emit("openai"))
        self.balance_card.layout().insertWidget(2, self.openai_connection_button)
        self.openai_connection_button.hide()
        self.month_card = MetricCard("本月累计", "month")
        self.month_card.set_variant("row")
        self.month_card.detail.setWordWrap(True)
        self.account_art = AccountArt()
        self.reconnect_button = bind_text(QPushButton(), "重新连接")
        self.reconnect_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.reconnect_button.clicked.connect(lambda: self.connection_requested.emit(self._display_provider_id))
        self.reconnect_button.hide()
        self.account_metric = MetricCard("", "account")
        self.account_metric.set_variant("row")
        self.account_metric.hide()
        self.account_card.layout().addWidget(self.account_title)
        self.account_card.layout().addWidget(self.balance_card)
        self.account_card.layout().addWidget(self.account_art)
        self.account_card.layout().addWidget(self.reconnect_button)
        self.account_card.layout().addWidget(self.month_card)
        self.codex_api_row = QWidget()
        api_layout = QHBoxLayout(self.codex_api_row)
        api_layout.setContentsMargins(0, 0, 0, 0)
        api_layout.setSpacing(2)
        self.codex_api_title = bind_text(QLabel(), "API 余额")
        self.codex_api_title.setObjectName("metricLabel")
        self.codex_api_value = ElidedLabel()
        self.codex_api_value.setObjectName("accountRowValue")
        self.codex_api_value.setTextFormat(Qt.TextFormat.PlainText)
        self.codex_api_value.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        self.codex_api_connect = QToolButton()
        self.codex_api_connect.setObjectName("analyticsLink")
        self.codex_api_connect.setStyleSheet("padding: 0 2px; min-height: 0;")
        self.codex_api_connect.setFixedHeight(20)
        self.codex_api_connect.setCursor(Qt.CursorShape.PointingHandCursor)
        self.codex_api_connect.clicked.connect(self.api_connection_requested)
        api_layout.addWidget(self.codex_api_title)
        api_layout.addWidget(self.codex_api_value, 1)
        api_layout.addWidget(self.codex_api_connect)
        self.codex_api_row.hide()
        self.account_card.layout().addWidget(self.codex_api_row)
        self.account_card.layout().addWidget(self.account_metric)
        self._quota_details = None
        self.all_quotas_button = bind_text(QToolButton(), "全部额度")
        self.all_quotas_button.setObjectName("analyticsLink")
        bind_text(self.all_quotas_button, "查看全部额度窗口和账户指标", method="setToolTip")
        self.all_quotas_button.clicked.connect(self._show_all_quotas)
        self.all_quotas_button.hide()
        self.account_card.layout().addWidget(self.all_quotas_button, 0, Qt.AlignmentFlag.AlignLeft)
        self.account_card.layout().addStretch(1)

        self.main_card.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        self.account_card.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        top_layout.addWidget(self.main_card, 255)
        top_layout.addWidget(self.account_card, 169)
        content.addWidget(self.top_section)

        self.trend_card = PanelCard(margins=(15, 6, 15, 6))
        # 图表自带的大尺寸提示会撑出滚动区，实际高度由面板的可用空间分配。
        self.trend_card.setSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Ignored)
        self.trend = TrendCard()
        self.trend.day_requested.connect(self._open_local_analytics)
        self.trend_card.layout().addWidget(self.trend)
        content.addWidget(self.trend_card, 1)

        self.activity_card = PanelCard(margins=(13, 12, 13, 11), spacing=5)
        activity_layout = self.activity_card.layout()

        activity_header = QHBoxLayout()
        self.activity_header_layout = activity_header
        activity_header.setContentsMargins(0, 0, 0, 0)
        activity_header.setSpacing(8)
        activity_title = bind_text(QLabel(), "Token 活动")
        activity_title.setObjectName("cardTitle")
        self.activity_title = activity_title
        # 标题只占文本所需宽度，避免分时控件显示后被布局拉伸并把切换按钮推向右侧。
        activity_title.setSizePolicy(
            QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Preferred
        )
        self.activity_mode_group = QButtonGroup(self)
        self.activity_mode_group.setExclusive(True)
        self.annual_activity_button = activity_mode_button("日历", True)
        self.minute_activity_button = activity_mode_button("今日分时", False)
        self.speed_activity_button = activity_mode_button("速度", False)
        self.speed_activity_button.hide()
        self.activity_mode_group.addButton(self.annual_activity_button)
        self.activity_mode_group.addButton(self.minute_activity_button)
        self.activity_mode_group.addButton(self.speed_activity_button)
        self.annual_activity_button.clicked.connect(lambda: self._set_activity_view("annual"))
        self.minute_activity_button.clicked.connect(lambda: self._set_activity_view("minute"))
        self.speed_activity_button.clicked.connect(lambda: self._set_activity_view("speed"))
        self.activity_mode_segment = QFrame()
        self.activity_mode_segment.setObjectName("activityModeSegment")
        self.activity_mode_segment.setFixedHeight(24)
        mode_layout = QHBoxLayout(self.activity_mode_segment)
        mode_layout.setContentsMargins(2, 2, 2, 2)
        mode_layout.setSpacing(0)
        mode_layout.addWidget(self.annual_activity_button)
        mode_layout.addWidget(self.minute_activity_button)
        mode_layout.addWidget(self.speed_activity_button)

        self.minute_date_edit = MinuteDateEdit()
        self.minute_date_edit.setEnabled(False)
        self.minute_date_edit.dateChanged.connect(self._on_minute_date_changed)
        # 保留旧属性名，避免现有测试或外部调用方因复合控件替换而失效。
        self.minute_previous_button = self.minute_date_edit.previous_button
        self.minute_date_label = self.minute_date_edit.date_button
        self.minute_next_button = self.minute_date_edit.next_button
        self.minute_date_segment = self.minute_date_edit
        self.minute_controls: list[QWidget] = [self.minute_date_edit]
        self.minute_estimate_label = bind_text(QLabel(), "估算")
        self.minute_estimate_label.setObjectName("muted")
        self._minute_estimate_tooltip = "按刷新间隔均摊：两次成功刷新之间的累计 Token 差额，非平台原始分钟明细"
        bind_text(self.minute_estimate_label, self._minute_estimate_tooltip, method='setToolTip')
        self.activity_summary = bind_text(QLabel(), "暂无 Token 活动")
        self.activity_summary.setObjectName("activitySummary")
        self.activity_summary.setMinimumWidth(0)
        self.activity_summary.setAlignment(
            Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter
        )
        bind_text(self.activity_summary, self._minute_estimate_tooltip, method='setToolTip')
        self._annual_activity_summary = "暂无 Token 活动"
        self._annual_activity_tooltip = ""
        self._credit_activity_summary = "本月暂无积分统计"
        self._credit_activity_tooltip = ""
        self._activity_view = "annual"
        activity_header.addWidget(activity_title)
        activity_header.addWidget(self.activity_mode_segment)
        self.activity_header_spacer = QSpacerItem(
            0, 0, QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Minimum
        )
        activity_header.addSpacerItem(self.activity_header_spacer)
        for control in self.minute_controls:
            activity_header.addWidget(control)
            control.hide()
        activity_header.addWidget(self.minute_estimate_label)
        self.minute_estimate_label.hide()
        self.minute_legend_buttons: dict[str, QToolButton] = {}
        legend_text = {
            "PROMPT_CACHE_HIT_TOKEN": "命中缓存",
            "PROMPT_CACHE_MISS_TOKEN": "未命中",
            "RESPONSE_TOKEN": "输出",
        }
        legend_width = {
            "PROMPT_CACHE_HIT_TOKEN": 64,
            "PROMPT_CACHE_MISS_TOKEN": 54,
            "RESPONSE_TOKEN": 44,
        }
        for token_type, label in MinuteUsageChart.SERIES:
            button = QToolButton()
            button.setObjectName("minuteLegendButton")
            bind_text(button, legend_text[token_type])
            button.setCheckable(True)
            button.setChecked(True)
            button.setIconSize(QSize(7, 7))
            button.setFixedWidth(legend_width[token_type])
            button.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextBesideIcon)
            bind_text(button, f"显示/隐藏{label}（不改变原始估算数据）", method='setToolTip')
            button.clicked.connect(
                lambda checked, value=token_type: self.minute_chart.set_series_visible(value, checked)
            )
            self.minute_legend_buttons[token_type] = button
            activity_header.addWidget(button)
            button.hide()
        self.speed_legend_slot = QWidget()
        self.speed_legend_slot.setMinimumWidth(60)
        self.speed_legend_slot.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        speed_legend_layout = QHBoxLayout(self.speed_legend_slot)
        speed_legend_layout.setContentsMargins(0, 0, 0, 0)
        self.speed_legend_slot.hide()
        activity_header.addWidget(self.speed_legend_slot, 1)
        activity_header.addWidget(self.activity_summary)
        # 积分视图把标题和月度汇总收成两行放在左栏上沿；其他视图继续共用这行头部。
        self.activity_header_widget = QWidget()
        self.activity_header_widget.setLayout(activity_header)
        self.minute_details_row = QWidget()
        self.minute_details_layout = QHBoxLayout(self.minute_details_row)
        self.minute_details_layout.setContentsMargins(0, 0, 0, 0)
        self.minute_details_layout.setSpacing(5)
        self.minute_details_layout.addStretch()
        self.minute_details_row.hide()
        self._minute_details_wrapped = False

        self.activity = TokenActivityHeatmap()
        self.activity.visible_range_changed.connect(self._refresh_annual_activity_summary)
        self.activity.day_requested.connect(lambda day: self._open_local_analytics(self._display_provider_id, day))
        # 日历按卡片宽度显示最近的完整周；分时图表等到首次切换时才创建。
        self._minute_chart: MinuteUsageChart | None = None
        self._speed_chart = None
        self._credit_chart: MonthlyCreditChart | None = None
        self.activity_stack = QStackedWidget()
        self.activity_stack.setObjectName("activityStack")
        self.activity_stack.addWidget(self.activity)

        self.credits_header = QWidget()
        credits_header_layout = QHBoxLayout(self.credits_header)
        credits_header_layout.setContentsMargins(0, 0, 0, 0)
        credits_header_layout.setSpacing(8)
        self.credits_header.setFixedHeight(24)
        self.credits_title = bind_text(QLabel(), "积分活动")
        self.credits_title.setObjectName("cardTitle")
        self.credits_title.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Preferred)
        credits_header_layout.addWidget(self.credits_title)
        self.workbuddy_connect_button = QToolButton()
        self.workbuddy_connect_button.setObjectName("workbuddyConnectionButton")
        self.workbuddy_connect_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.workbuddy_connect_button.clicked.connect(lambda: self.connection_requested.emit("workbuddy"))
        self.workbuddy_connect_button.hide()
        self.today_card.title_row.addWidget(self.workbuddy_connect_button)
        self.credit_period_group = QButtonGroup(self)
        self.credit_period_buttons = []
        credit_segment = QFrame()
        credit_segment.setObjectName("activityModeSegment")
        credit_segment.setFixedHeight(24)
        credit_segment.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Fixed)
        credit_segment_layout = QHBoxLayout(credit_segment)
        credit_segment_layout.setContentsMargins(1, 1, 1, 1)
        credit_segment_layout.setSpacing(0)
        credits_header_layout.addWidget(credit_segment)
        for label in ("本月", "近 7 天"):
            button = activity_mode_button(label)
            self.credit_period_group.addButton(button)
            self.credit_period_buttons.append(button)
            credit_segment_layout.addWidget(button)
        self.credit_period_buttons[0].setChecked(True)
        self.credit_period_group.buttonClicked.connect(self._refresh_credit_sections)
        self.credits_summary = ElidedLabel()
        self.credits_summary.setObjectName("activitySummary")
        self.credits_summary.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        credits_header_layout.addWidget(self.credits_summary, 1)

        self.model_panel = ModelCreditPanel()
        self.model_panel.range_changed.connect(self._on_model_range_changed)

        self.trend_card.layout().insertWidget(0, self.credits_header)
        self.credit_empty = QLabel()
        self.credit_empty.setObjectName("muted")
        self.credit_empty.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.trend_card.layout().addWidget(self.credit_empty)
        activity_layout.addWidget(self.activity_header_widget)
        activity_layout.addWidget(self.minute_details_row)
        activity_layout.addWidget(self.activity_stack, 1)
        activity_layout.addWidget(self.model_panel, 1)
        self.credits_header.hide()
        self.credits_summary.hide()
        self.credit_empty.hide()
        self.model_panel.hide()

        self._model_range = "month"
        self._model_states: dict[str, dict] = {}
        content.addWidget(self.activity_card)
        self.middle_section = self.activity_card

        self.body_scroll = QScrollArea()
        self.body_scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.body_scroll.setWidgetResizable(True)
        self.body_scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.body_scroll.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAsNeeded)
        self.body_scroll.setWidget(body)
        body.setAutoFillBackground(False)
        self.body_scroll.viewport().setAutoFillBackground(False)
        # 平台详情、设置和本机统计共用一个窗口，保留顶部拖动、固定和收起入口。
        self.content_stack = QStackedWidget()
        self.content_stack.addWidget(self.body_scroll)
        self.content_stack.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Ignored)
        self._settings_origin = None
        root.addWidget(self.content_stack, 1)

        footer_widget = QWidget()
        footer_widget.setObjectName("statusBar")
        footer_widget.setFixedHeight(STATUS_SECTION_HEIGHT)
        footer = QHBoxLayout(footer_widget)
        footer.setContentsMargins(4, 0, 2, 0)
        footer.setSpacing(6)
        self.status_dot = StatusDot()
        self.status_text = bind_text(ElidedLabel(), "等待连接")
        self.status_text.setObjectName("statusText")
        self.updated_text = QLabel()
        self.updated_text.setObjectName("statusText")
        self.view_button = self._round_tool_button(
            "more", QStyle.StandardPixmap.SP_FileDialogListView, "切换视图"
        )
        self.view_button.setPopupMode(QToolButton.ToolButtonPopupMode.InstantPopup)
        self.view_button.setStyleSheet("QToolButton::menu-indicator { image: none; width: 0; height: 0; }")
        self.view_menu = QMenu(self.view_button)
        self.view_button.setMenu(self.view_menu)
        self.detail_action = bind_text(QAction(self), "平台详情")
        self.analytics_action = bind_text(QAction(self), "本机统计")
        for action in (self.detail_action, self.analytics_action):
            action.setCheckable(True)
            self.view_menu.addAction(action)
        self.detail_action.setChecked(True)
        self.detail_action.triggered.connect(self.show_overview)
        self.analytics_action.triggered.connect(lambda: self._open_local_analytics())
        self.refresh_button = self._round_tool_button(
            "refresh", QStyle.StandardPixmap.SP_BrowserReload, "刷新"
        )
        self.settings_button = self._round_tool_button(
            "settings", QStyle.StandardPixmap.SP_FileDialogDetailedView, "设置"
        )
        self.refresh_button.clicked.connect(self.refresh_requested)
        self.settings_button.clicked.connect(self.settings_requested)
        self.refresh_button.setShortcut(QKeySequence(Qt.Key.Key_F5))
        self.settings_button.setShortcut(QKeySequence("Ctrl+,"))

        footer.addWidget(self.status_dot)
        footer.addWidget(self.status_text)
        footer.addWidget(self.updated_text)
        footer.addStretch(1)
        footer.addWidget(self.view_button)
        footer.addWidget(self.refresh_button)
        footer.addWidget(self.settings_button)
        self._status_bar = footer_widget
        # 辅助读数只借用原有弹性空白，不参加布局尺寸计算，也不挤压两侧状态。
        self.openai_balance_text = QLabel(footer_widget)
        self.openai_balance_text.setObjectName("openaiBalanceText")
        self.openai_balance_text.setTextFormat(Qt.TextFormat.RichText)
        self.openai_balance_text.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.openai_balance_text.hide()
        footer_widget.installEventFilter(self)
        self._local_analytics_dialog = None
        self._provider_refreshing = False
        root.addWidget(footer_widget)

        configured_mode = str(config_manager.get("UI_THEME", "dark"))
        self.set_theme_mode(configured_mode, current_theme().name)
        try:
            theme_controller().changed.connect(self._on_theme_changed)
            theme_controller().opacity_preview_changed.connect(self._refresh_panel_surface)
        except RuntimeError:
            # Preserve standalone construction compatibility for callers that do
            # not own application startup; the desktop app configures this first.
            pass
        self._refresh_icons()
        self._set_activity_view("annual")
        self.refresh_language_layout()
        self.resize(PANEL_DEFAULT_WIDTH, PANEL_HEIGHT)
        if self._display_provider_id in {"workbuddy", "antigravity", "gemini", "gemini_web"}:
            # 首次加载就使用对应的积分或额度布局，避免面板先闪现金额文案。
            self.update_data(TokenData(), loading=True)

    def set_openai_balance(
        self, data: TokenData | None, *, connected: bool, organization: str = ""
    ) -> None:
        # 主代理只传当前身份校验后的快照；此处不查询、不复用上个身份的余额或成功时间。
        self._openai_balance_data = data if connected else None
        self._openai_connected = connected
        self._openai_organization = organization if connected else ""
        self._render_openai_balance()

    def _render_openai_balance(self) -> None:
        label = self.openai_balance_text
        data = self._openai_balance_data
        self.codex_api_row.setVisible(self._api_on_account)
        self.account_card.layout().setSpacing(3 if self._api_on_account else 5)
        inset = 10 if self._api_on_account else 13
        self.account_card.layout().setContentsMargins(15, inset, 15, inset)
        # Codex Credits 和 API 组织余额各有来源；切换组织或断开时先清空旧值。
        amount = format_openai_balance(data.balance_cny) if data and data.last_success_at else "--"
        stale = bool(data and data.last_success_at and openai_status_message(data))
        if self._api_on_account:
            expired = bool(data and ("AUTH_EXPIRED" in data.refresh_error_codes
                                     or any(error.code == "AUTH_EXPIRED" for error in data.errors)))
            connect = not self._openai_connected or expired
            self.codex_api_connect.setVisible(connect)
            bind_text(self.codex_api_connect, "复查" if expired else "设置")
            bind_text(self.codex_api_connect, "重新查询 API 余额" if expired else "API 连接设置", method="setAccessibleName")
            bind_text(self.codex_api_connect, "在面板内检查 API 组织连接，不会自动打开浏览器。", method="setToolTip")
            self.codex_api_value.setVisible(not connect)
            self.codex_api_value.setText("" if connect else amount)
            bind_text(self.codex_api_title, "API · 未更新" if stale and not connect else "API 余额")
            style = f"color: {current_theme().warning};" if stale else ""
            if self.codex_api_value.styleSheet() != style:
                self.codex_api_value.setStyleSheet(style)
            info = openai_balance_details(data, connected=self._openai_connected, organization=self._openai_organization)
            if self._openai_connected:
                info += "\n" + tr("已连接组织的总可用余额，可能包含赠金和充值。")
            self.codex_api_row.setToolTip("<qt>" + escape(info).replace("\n", "<br>") + "</qt>")
            self.codex_api_value.setAccessibleDescription(info)
        else:
            self.codex_api_value.clear()
            self.codex_api_value.setAccessibleDescription("")
            self.codex_api_row.setToolTip("")
        if not self._openai_connected:
            bind_text(label, "")
            bind_text(label, "", method="setToolTip")
            bind_text(label, "", method="setAccessibleName")
            bind_text(label, "", method="setAccessibleDescription")
            label.hide()
            return
        bind_text(label, lambda: (
            f'<span style="color:{current_theme().muted}">{escape(tr("API 余额"))}</span> '
            f'<span style="color:{current_theme().value};font-weight:600">{amount}</span>'
            + (f' <span style="color:{current_theme().muted}">{escape(tr("未更新"))}</span>' if stale else "")
        ))
        def details():
            return openai_balance_details(data, connected=True, organization=self._openai_organization)

        bind_text(label, lambda: "<qt>" + escape(details()).replace("\n", "<br>") + "</qt>", method="setToolTip")
        bind_text(label, lambda: f'{tr("API 余额")} {amount}' + (f' · {tr("未更新")}' if stale else ""), method="setAccessibleName")
        bind_text(label, details, method="setAccessibleDescription")
        label.setStyleSheet("font-size: 11px;")
        self._update_openai_balance_visibility()

    def _update_openai_balance_visibility(self) -> None:
        if not hasattr(self, "openai_balance_text"):
            return
        label = self.openai_balance_text
        if (self._api_on_account or not self._openai_connected or self._display_provider_id != "codex"
                or self.content_stack.currentWidget() is not self.body_scroll):
            label.hide()
            return
        layout = self._status_bar.layout()
        margins = layout.contentsMargins()
        spacing = layout.spacing()
        left = margins.left()
        left_widgets = [
            widget
            for widget in (self.status_dot, self.status_text, self.updated_text)
            if not widget.isHidden()
        ]
        for widget in left_widgets:
            widget_width = widget.width() if widget is self.status_dot else widget.sizeHint().width()
            left += widget_width + spacing
        right = self._status_bar.width() - margins.right()
        right_buttons = [
            button
            for button in (self.view_button, self.refresh_button, self.settings_button)
            if not button.isHidden()
        ]
        for button in right_buttons:
            right -= button.width() + spacing
        label.ensurePolished()
        width = label.sizeHint().width()
        fits = width <= right - left
        label.setVisible(fits)
        if fits:
            label.setGeometry(left + (right - left - width) // 2, 0, width, self._status_bar.height())

    def eventFilter(self, watched, event) -> bool:
        if watched is getattr(self, "_status_bar", None) and event.type() in {
            QEvent.Type.Resize, QEvent.Type.LayoutRequest,
        }:
            self._update_openai_balance_visibility()
        return super().eventFilter(watched, event)

    def refresh_language_layout(self) -> None:
        self._render_openai_balance()
        self.provider_shortcuts.adjustSize()
        # 外语短标签的字宽不同；按实际文字安排固定按钮，避免最小面板宽度下互相覆盖。
        chinese = current_language() == "zh-cn"
        activity_buttons = (self.annual_activity_button, self.minute_activity_button, self.speed_activity_button)
        for button, sample_width in zip(activity_buttons, (42, 64, 42)):
            button.ensurePolished()
            width = max(sample_width, button.fontMetrics().horizontalAdvance(button.text()) + 16)
            button.setFixedWidth(width)
        self.activity_mode_segment.setFixedWidth(
            sum(button.width() for button in activity_buttons if not button.isHidden()) + 4
        )
        for button, width in zip(self.minute_legend_buttons.values(), (64, 54, 44)):
            button.ensurePolished()
            button.setFixedWidth(
                width if chinese else max(38, button.fontMetrics().horizontalAdvance(button.text()) + 20)
            )
        self._refresh_annual_activity_summary()
        if hasattr(self, "model_panel"):
            for button in self.credit_period_buttons:
                button.ensurePolished()
                button.setFixedWidth(max(42, button.fontMetrics().horizontalAdvance(button.text()) + 16))
            self.model_panel.refresh_language_widths()
            if self._model_states:
                # 时段按钮和列表文字都随语言变化，重建一次右栏即可。
                self._apply_model_view()

    def show_settings(self, settings: QWidget) -> None:
        current = self.content_stack.currentWidget()
        if current is not settings:
            self._settings_origin = current
        self._settings_page = settings
        if self.content_stack.indexOf(settings) < 0:
            self.content_stack.addWidget(settings)
        self.content_stack.setCurrentWidget(settings)
        self.chip_row.hide()
        self.provider_quick_combo.hide()
        self.provider_shortcuts.hide()
        self.provider_manage_button.hide()
        self.pricing_badge.hide()
        self.settings_button.hide()
        bind_text(self.settings_back_button, "返回")
        bind_text(self.settings_back_button, "返回", method="setAccessibleName")
        self.header_row.layout().setStretchFactor(self.settings_back_button, 0)
        self.settings_page_title.show()
        self.settings_back_button.show()
        self.settings_save_status.show()
        self.view_button.hide()
        self._status_bar.hide()

    def return_from_settings(self) -> None:
        origin = self._settings_origin
        self._settings_origin = None
        if origin is not None and origin is self._local_analytics_dialog:
            self._show_data_page(origin)
        else:
            self.show_overview()

    def show_overview(self) -> None:
        self._show_data_page(self.body_scroll)

    def _show_data_page(self, page: QWidget) -> None:
        self.content_stack.setCurrentWidget(page)
        is_detail = page is self.body_scroll
        is_analytics = page is self._local_analytics_dialog
        self.settings_page_title.hide()
        self.header_row.layout().setStretchFactor(self.settings_back_button, 1)
        bind_text(self.settings_back_button, "返回面板")
        bind_text(self.settings_back_button, "返回面板", method="setAccessibleName")
        self.settings_back_button.setVisible(is_analytics)
        self.settings_save_status.hide()
        self.provider_manage_button.setVisible(not is_analytics)
        if not is_analytics:
            self.provider_shortcuts.refresh()
        self._update_provider_shortcuts_visibility()
        self._ensure_current_provider_visible()
        self.pricing_badge.setVisible(is_detail and bool(self.pricing_badge.text()))
        self.settings_button.show()
        self.view_button.show()
        self._status_bar.show()
        for widget in (self.status_dot, self.status_text, self.updated_text):
            widget.setVisible(is_detail)
        self._update_openai_balance_visibility()
        self.detail_action.setChecked(is_detail)
        self.analytics_action.setChecked(is_analytics)
        self._sync_refresh_button()

    def _back_to_panel(self) -> None:
        current = self.content_stack.currentWidget()
        if current is self.__dict__.get("_settings_page"):
            navigate_back = getattr(current, "navigate_back", None)
            if navigate_back and navigate_back():
                return
            current.reject()
        else:
            self.show_overview()

    def _open_local_analytics(self, provider_id: str = "", day: date | None = None) -> None:
        if self._local_analytics_dialog is None:
            from ui.local_analytics import LocalAnalyticsDialog

            self._local_analytics_dialog = LocalAnalyticsDialog(self, embedded=True)
            self.content_stack.addWidget(self._local_analytics_dialog)
            self._local_analytics_dialog.finished.connect(self.show_overview)
            self._local_analytics_dialog.scan_busy_changed.connect(self._sync_refresh_button)
        if day is not None:
            self._local_analytics_dialog.show_day(provider_id, day)
        else:
            self._local_analytics_dialog.restore_filters()
        self._show_data_page(self._local_analytics_dialog)

    def set_settings_save_status(self, message: str, tone: str) -> None:
        # 详细错误留在提示中，不能把共用标题栏撑宽并挤掉收起入口。
        text = "未保存" if tone == "danger" else "已自动保存" if tone == "success" else message
        bind_text(self.settings_save_status, text)
        bind_text(self.settings_save_status, message, method='setToolTip')
        bind_text(self.settings_save_status, message, method='setAccessibleDescription')
        self.settings_save_status.setProperty("tone", "muted" if tone == "success" else tone)
        self.settings_save_status.style().unpolish(self.settings_save_status)
        self.settings_save_status.style().polish(self.settings_save_status)

    @property
    def minute_chart(self) -> MinuteUsageChart:
        return self._ensure_minute_chart()

    def _ensure_minute_chart(self) -> MinuteUsageChart:
        if self._minute_chart is None:
            self._minute_chart = MinuteUsageChart()
            self.activity_stack.addWidget(self._minute_chart)
        return self._minute_chart

    def _ensure_credit_chart(self) -> MonthlyCreditChart:
        if self._credit_chart is None:
            self._credit_chart = MonthlyCreditChart()
            self.trend_card.layout().addWidget(self._credit_chart)
        return self._credit_chart

    @property
    def speed_chart(self):
        if self._speed_chart is None:
            from ui.token_speed import TokenSpeedChart

            self._speed_chart = TokenSpeedChart()
            self.activity_stack.addWidget(self._speed_chart)
            self.speed_legend_slot.layout().addWidget(self._speed_chart.legend_scroll)
        return self._speed_chart

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if hasattr(self, "provider_shortcuts"):
            self._update_provider_shortcuts_visibility()
            self._ensure_current_provider_visible()
        if hasattr(self, "activity_summary"):
            self._update_activity_header_visibility()
        self._update_openai_balance_visibility()

    def _ensure_current_provider_visible(self) -> None:
        if hasattr(self, "content_stack") and self.content_stack.currentIndex() == 0:
            self.provider_scroll.ensure_current_visible()

    def _update_provider_shortcuts_visibility(self) -> None:
        if not hasattr(self, "content_stack"):
            return
        is_detail = self.content_stack.currentIndex() == 0
        self.chip_row.setVisible(is_detail)
        self.provider_shortcuts.setVisible(is_detail)

    def preferred_height(self) -> int:
        return PANEL_HEIGHT

    def _on_minute_date_changed(self, value: QDate) -> None:
        selected_date = value.toString("yyyy-MM-dd")
        if selected_date not in self._minute_usage_days:
            return
        self._minute_selected_date = selected_date
        self._minute_follows_latest = selected_date == self._minute_current_date
        self._render_minute_date(loading=False)

    def _render_usage_card(self) -> None:
        if self._quota_data is not None:
            # 订阅平台切换分时日期时，主卡仍展示额度，不能被 API 金额卡覆盖。
            return
        selected_date = self._minute_selected_date
        show_selected_date = (
            self._activity_view in {"minute", "speed"}
            and selected_date
            and selected_date != self._minute_current_date
        )
        if show_selected_date:
            selected = QDate.fromString(selected_date, "yyyy-MM-dd")
            row = self._daily_usage_by_date.get(selected_date, {})
            self.today_card.set_title(
                selected.toString("M月d日使用金额")
                if selected.isValid()
                else "所选日期使用金额"
            )
            cost = row.get("cost_cny")
            token_count = row.get("tokens")
        else:
            self.today_card.set_title(
                "今日使用金额 (UTC)" if self._minute_provider_id == "openrouter" else "今日使用金额"
            )
            cost = self._today_cost_cny
            token_count = self._today_tokens
        token_text = (
            ""
            if self._usage_card_loading or token_count is None
            else f"{compact_tokens(int(token_count))} Token"
        )
        self.today_card.set_values(
            "--" if self._usage_card_loading else format_money(cost, self._currency),
            token_text,
            "",
        )
        self.today_card.detail.setVisible(bool(token_text))

    def _update_minute_data(self, data: TokenData, loading: bool) -> None:
        previous_current_date = self._minute_current_date
        was_following_latest = (
            self._minute_follows_latest
            or not self._minute_selected_date
            or self._minute_selected_date == previous_current_date
        )
        provider_id = (
            data.per_provider[0].provider_id
            if data.per_provider
            else str(config_manager.get("ACTIVE_PROVIDER", ""))
        )
        provider_changed = bool(
            self._minute_provider_id
            and provider_id
            and (
                provider_id != self._minute_provider_id
                or data.history_provider != getattr(self, "_minute_history_provider", data.history_provider)
            )
        )
        if provider_id:
            self._minute_provider_id = provider_id

        self._minute_current_date = data.minute_usage_date
        self._minute_current_rows = data.minute_usage
        self._minute_current_cost_rows = data.minute_cost_usage
        self._minute_current_model_rows = data.minute_model_usage
        self._minute_current_status = data.minute_usage_status
        self._minute_usage_source = data.minute_usage_source
        self._minute_history_provider = data.history_provider
        self._minute_history_complete = data.minute_history_complete
        self._minute_usage_history = dict(data.minute_usage_history)
        self._minute_cost_usage_history = dict(data.minute_cost_usage_history)
        self._minute_model_usage_history = dict(data.minute_model_usage_history)
        self._minute_usage_days = []

        current_date = QDate.fromString(data.minute_usage_date, "yyyy-MM-dd")
        if current_date.isValid():
            try:
                retention_days = max(
                    1, int(config_manager.get("MINUTE_USAGE_RETENTION_DAYS", 3))
                )
            except (TypeError, ValueError):
                retention_days = 3
            minimum_date = current_date.addDays(-(retention_days - 1))
            reported_dates = set(data.minute_usage_days)
            if data.minute_usage_status != "unavailable":
                # 当天即使只有基线、尚无明细也要可选；空数据限制仅适用于历史日期。
                reported_dates.add(data.minute_usage_date)
            selectable_dates = sorted(
                {
                    value
                    for value in reported_dates
                    if (
                        (parsed := QDate.fromString(value, "yyyy-MM-dd")).isValid()
                        and minimum_date <= parsed <= current_date
                        and (
                            value == data.minute_usage_date
                            or not data.minute_history_complete
                            or bool(self._minute_usage_history.get(value))
                        )
                    )
                }
            )
            self._minute_usage_days = selectable_dates

            if (
                provider_changed
                or not self._minute_selected_date
                or self._minute_selected_date not in self._minute_usage_days
                or (previous_current_date != data.minute_usage_date and was_following_latest)
            ):
                self._minute_selected_date = (
                    data.minute_usage_date
                    if data.minute_usage_date in self._minute_usage_days
                    else (self._minute_usage_days[-1] if self._minute_usage_days else "")
                )
            self._minute_follows_latest = (
                self._minute_selected_date == self._minute_current_date
            )

            blocker = QSignalBlocker(self.minute_date_edit)
            if self._minute_usage_days:
                available_dates = [
                    QDate.fromString(value, "yyyy-MM-dd")
                    for value in self._minute_usage_days
                ]
                self.minute_date_edit.setDateRange(
                    available_dates[0], available_dates[-1]
                )
                self.minute_date_edit.setSelectableDates(available_dates)
                self.minute_date_edit.setDate(
                    QDate.fromString(self._minute_selected_date, "yyyy-MM-dd")
                )
            else:
                # 没有可选数据时仍显示当前采样日期，但整体禁用，避免保留上个账号的旧日期。
                self.minute_date_edit.setDateRange(current_date, current_date)
                self.minute_date_edit.setSelectableDates([])
                self.minute_date_edit.setDate(current_date)
            del blocker
        else:
            self._minute_selected_date = ""
            self._minute_follows_latest = True

        self.minute_date_edit.setEnabled(
            bool(self._minute_usage_days)
            and current_date.isValid()
            and data.minute_usage_status != "unavailable"
        )
        if self._activity_view == "speed":
            self._render_speed_date(loading)
        elif self._minute_chart is not None or self._activity_view == "minute":
            self._render_minute_date(loading)
        else:
            self._render_usage_card()

    def _render_minute_date(self, loading: bool) -> None:
        if self._activity_view == "speed":
            self._render_speed_date(loading)
            return
        selected_date = self._minute_selected_date
        read_failed = False
        if (
            selected_date and selected_date != self._minute_current_date
            and not getattr(self, "_minute_history_complete", True)
            and selected_date not in self._minute_usage_history
        ):
            from data import history
            try:
                rows, costs, models = history.minute_history_for_day(
                    self._minute_history_provider, date.fromisoformat(selected_date)
                )
                # 只保留所选旧日，翻阅历史不能再次累计整个保护期的字典对象。
                self._minute_usage_history = {selected_date: rows}
                self._minute_cost_usage_history = {selected_date: costs}
                self._minute_model_usage_history = {selected_date: models}
            except (OSError, ValueError, history.sqlite3.Error):
                config_manager.logger().warning("Selected minute history could not be read")
                read_failed = True
        if selected_date == self._minute_current_date:
            rows = self._minute_current_rows
            cost_rows = self._minute_current_cost_rows
            model_rows = self._minute_current_model_rows
            status = self._minute_current_status
            status_hint = {
                "failed": "；刷新失败，当前显示最近结果",
                "storage_error": "；分时缓存读取失败",
                "adjusted": "；平台已校正当前数据",
            }.get(status, "")
            tooltip = f"选择分时日期{status_hint}"
        else:
            rows = self._minute_usage_history.get(selected_date, [])
            cost_rows = self._minute_cost_usage_history.get(selected_date, [])
            model_rows = self._minute_model_usage_history.get(selected_date, [])
            status = "recorded" if rows else "empty"
            tooltip = f"选择分时日期；当前查看 {selected_date}"
            if read_failed:
                status = "storage_error"
                tooltip = "选择分时日期；分时缓存读取失败"
        try:
            interval_minutes = int(
                config_manager.get("MINUTE_USAGE_INTERVAL_MINUTES", 5)
            )
        except (TypeError, ValueError):
            # 配置通常已经过统一校验；这里保留默认值，避免损坏的运行时状态阻断面板渲染。
            interval_minutes = 5
        chart_type = str(
            config_manager.get("MINUTE_USAGE_CHART_TYPE", "bar")
        ).strip().lower()
        if chart_type not in {"bar", "line"}:
            chart_type = "bar"
        bind_text(self.minute_date_edit.date_button, tooltip, method='setToolTip')
        bind_text(self.minute_date_edit.date_button, tooltip, method='setAccessibleName')
        self.minute_chart.set_rows(
            rows,
            status,
            loading=loading and selected_date == self._minute_current_date,
            cost_rows=cost_rows,
            interval_minutes=interval_minutes,
            chart_type=chart_type,
            currency=self._currency,
            model_rows=model_rows,
        )
        bind_text(self.activity_summary, self.minute_chart.summary_text(compact=True)
            if self._activity_view == "minute"
            else self._annual_activity_summary)
        self._render_usage_card()

    def _render_speed_date(self, loading: bool) -> None:
        rows = [row for row in self._speed_rows
                if str(row.get("usage_date")) == self._minute_selected_date]
        try:
            interval = int(config_manager.get("MINUTE_USAGE_INTERVAL_MINUTES", 5))
        except (TypeError, ValueError):
            interval = 5
        self.speed_chart.set_rows(rows, self._minute_selected_date,
                                  status=self._minute_current_status, loading=loading,
                                  interval_minutes=interval)
        count = len(self.speed_chart._rows)
        bind_text(self.activity_summary, lambda: tr("该日有效请求 {count} 条", count=count))
        self._render_usage_card()

    def _set_activity_view(self, view: str) -> None:
        if view == "speed" and not self._speed_enabled:
            view = "annual"
        if view == "credits" and self._credit_chart is None:
            # 积分活动只属于 WorkBuddy；退回无数据时仍保留额度区的原视图。
            view = "annual"
        minute_view = view == "minute"
        chart_view = view in {"minute", "speed"}
        credits_view = view == "credits"
        self._activity_view = view
        bind_text(self.activity_title, "积分活动" if credits_view else "Token 活动")
        self.activity_header_widget.setVisible(not credits_view)
        self.credits_header.setVisible(credits_view)
        self.credits_summary.setVisible(credits_view)
        self.activity_stack.setVisible(not credits_view)
        # 两个次要额度行同时出现时收紧间距，保留趋势图和时间轴的可读高度。
        dense = not self.quota_block.isHidden() and not self.quota_rows[-1].isHidden()
        inset = 7 if dense else 12
        self.main_card.layout().setContentsMargins(15, inset, 15, inset)
        self.main_card.layout().setSpacing(3 if dense else 6)
        # 积分模型列表在卡内滚动，首次排版和切换时段都保留完整的趋势区。
        trend_height = 130 if not self.trend.view_segment.isHidden() else 108
        self.trend_card.setMaximumHeight(trend_height)
        if credits_view:
            self.trend_card.setMinimumHeight(trend_height)
        else:
            self.trend_card.setMinimumHeight(86 if not self.quota_hint.isHidden() else TREND_SECTION_HEIGHT)
            self.trend.show()
            self.trend.title.show()
            self.credit_empty.hide()
            if self._credit_chart is not None:
                self._credit_chart.hide()
        self.model_panel.setVisible(credits_view)
        if not chart_view:
            self.minute_date_edit.popup.close()
        # 日历只需要标题、七行格子和边距。模型列表与分时图使用统一的活动区高度。
        self.activity_card.setFixedHeight(CALENDAR_SECTION_HEIGHT if view == "annual" else ACTIVITY_SECTION_HEIGHT)
        if minute_view:
            chart = self._ensure_minute_chart()
            self.activity_stack.setCurrentWidget(chart)
            self._render_minute_date(loading=False)
        elif view == "credits":
            self._refresh_credit_sections()
        elif view == "speed":
            self.activity_stack.setCurrentWidget(self.speed_chart)
            self._render_speed_date(loading=False)
        else:
            self.activity_stack.setCurrentWidget(self.activity)
        self.annual_activity_button.setChecked(not chart_view)
        self.minute_activity_button.setChecked(minute_view)
        self.speed_activity_button.setChecked(view == "speed")
        for control in self.minute_controls:
            control.setVisible(chart_view)
        for button in self.minute_legend_buttons.values():
            button.setVisible(minute_view)
        if view != "speed":
            if view == "credits":
                bind_text(self.activity_summary, self._credit_activity_summary)
            elif minute_view:
                bind_text(self.activity_summary, self._minute_chart.summary_text(compact=True))
            else:
                bind_text(self.activity_summary, self._annual_activity_summary)
        self._render_usage_card()
        self.activity_card.layout().invalidate()
        self._refresh_minute_control_colors()
        self._update_activity_header_visibility()
        if view == "speed":
            speed_tip = "按有效请求的输出 Token ÷ 请求耗时估算，包含首字等待；输出不足 200 Token 或耗时不足 1 秒时不计速。"
            bind_text(self.minute_estimate_label, speed_tip, method="setToolTip")
            bind_text(self.activity_summary, speed_tip, method="setToolTip")
        elif minute_view:
            bind_text(self.minute_estimate_label, self._minute_estimate_tooltip, method="setToolTip")
            bind_text(self.activity_summary, lambda: f"{tr(self._minute_estimate_tooltip)}\n{tr(self.minute_chart.summary_text())}",
                      method="setToolTip")
        elif view == "credits":
            bind_text(self.activity_summary, self._credit_activity_tooltip, method='setToolTip')
            bind_text(self.credits_summary, self._credit_activity_tooltip, method='setToolTip')
        elif self._quota_data is not None:
            bind_text(self.activity_summary, self._annual_activity_tooltip, method='setToolTip')

    def _refresh_credit_sections(self) -> None:
        if self._activity_view != "credits" or self._credit_chart is None or self._quota_data is None:
            return
        monthly = self.credit_period_buttons[0].isChecked()
        # 日期跟随当前快照，跨月后尚未刷新时仍显示原来的周期。
        first, last = self.trend._dates[0], self.trend._dates[-1]
        period = credit_month_label(last) if monthly else f"{first:%m/%d}–{last:%m/%d}"
        cached = self._quota_data.statistics_source == "cache" and (not monthly or not self._credit_chart._message)
        bind_text(self.credits_summary, tr("缓存 · {period}", period=period) if cached else period)
        self.trend.title.hide()
        self._credit_chart.setVisible(monthly)
        # 完整自然月的零、缺记录和缓存分别沿用原有提示，空序列不再撑开整幅坐标轴。
        has_week = any(self.trend._values)
        self.trend.setVisible(not monthly and has_week)
        if not monthly and not has_week:
            message = ("近 7 天暂无积分消耗" if self._quota_data.statistics_source == "interface"
                       else self._credit_chart._message or "使用明细暂不可用")
            bind_text(self.credit_empty, message)
        self.credit_empty.setVisible(not monthly and not has_week)

    def _on_model_range_changed(self, key: str) -> None:
        # 两个时段选择相互独立，切换模型时保留当前趋势。
        self._model_range = "today" if key == "today" else "month"
        self._apply_model_view(reset_scroll=True)

    def _apply_model_view(self, *, reset_scroll: bool = False) -> None:
        state = self._model_states.get(self._model_range) or {"kind": ""}
        kind = str(state.get("kind", ""))
        rows = list(state.get("rows", ()))
        period = str(state.get("period", ""))
        message = {
            "not_configured": tr("尚未连接 WorkBuddy"),
            "loading": tr("正在读取模型积分"),
            "unavailable": tr("使用明细暂不可用"),
            "no_breakdown": tr("平台未返回模型明细"),
            "stale": tr("统计待更新 · 缓存为 {month}", month=period),
            "empty": tr("本月暂无模型消耗" if self._model_range == "month" else "今日暂无模型消耗"),
        }.get(kind, "")
        count_text = ""
        count_tooltip = ""
        if kind == "ok" and rows:
            count_text = tr("{count} 个模型", count=len(rows))
            count_tooltip = tr("按同一时段全部模型积分计算占比，包含未显示的模型")
            if state.get("cached"):
                count_text += " · " + tr("缓存 · {period}", period=period)
                count_tooltip = tr("当前显示最近一次缓存的使用明细，统计截至 {period}", period=period)
        self.model_panel.set_view(
            rows,
            message=message,
            count_text=count_text,
            count_tooltip=count_tooltip,
            reset_scroll=reset_scroll,
        )

    def _update_activity_header_visibility(self) -> None:
        minute_view = self._activity_view == "minute"
        speed_view = self._activity_view == "speed"
        chart_view = self._activity_view in {"minute", "speed"}
        wrapped = chart_view
        if wrapped != self._minute_details_wrapped:
            controls = [
                self.minute_estimate_label,
                *self.minute_legend_buttons.values(),
                self.speed_legend_slot,
                self.activity_summary,
            ]
            for control in controls:
                self.activity_header_layout.removeWidget(control)
                self.minute_details_layout.removeWidget(control)
            if wrapped:
                self.minute_details_layout.insertWidget(0, self.minute_estimate_label)
                insert_pos = 1
                for button in self.minute_legend_buttons.values():
                    self.minute_details_layout.insertWidget(insert_pos, button)
                    insert_pos += 1
                self.minute_details_layout.insertWidget(insert_pos, self.speed_legend_slot, 1)
                self.minute_details_layout.addWidget(self.activity_summary)
            else:
                for control in controls:
                    self.activity_header_layout.addWidget(control)
            self._minute_details_wrapped = wrapped
            for button in self.minute_legend_buttons.values():
                button.setVisible(minute_view)
        self.minute_details_row.setVisible(wrapped)
        for button in self.minute_legend_buttons.values():
            button.setVisible(minute_view)
        self.speed_legend_slot.setVisible(speed_view)
        self.minute_estimate_label.setVisible(chart_view)
        if speed_view:
            self.activity_summary.hide()
            return
        margins = self.activity_card.layout().contentsMargins()
        # 以面板自身宽度为准：卡片宽度会被已显示的汇总撑大，滚动区视口在显示前也可能还没更新。
        available = self.width() - 2 * PANEL_PADDING_X - margins.left() - margins.right()
        scroll_bar = self.body_scroll.verticalScrollBar()
        if scroll_bar.isVisible():
            available -= scroll_bar.width()
        available = max(0, available)
        if wrapped:
            spacing = self.minute_details_layout.spacing()
            others = [
                widget
                for widget in (self.minute_estimate_label, *self.minute_legend_buttons.values())
                if not widget.isHidden()
            ]
        else:
            spacing = self.activity_header_layout.spacing()
            others = [
                widget
                for widget in (self.activity_title, self.activity_mode_segment, *self.minute_controls)
                if not widget.isHidden()
            ]
        # 布局按 max(sizeHint, minimumWidth) 分配宽度；图例按钮设置了最小宽度。
        used = sum(
            max(widget.sizeHint().width(), widget.minimumWidth()) for widget in others
        ) + spacing * len(others)
        self.activity_summary.ensurePolished()
        summary_fits = self.activity_summary.sizeHint().width() <= available - used
        self.activity_summary.setVisible(summary_fits)

    def _refresh_minute_control_colors(self) -> None:
        if self._minute_chart is None:
            return
        for token_type, button in self.minute_legend_buttons.items():
            color = self._minute_chart.legend_color(token_type)
            swatch = QPixmap(8, 8)
            swatch.fill(color)
            button.setIcon(QIcon(swatch))

    def _tool_button(
        self,
        name: str,
        standard: QStyle.StandardPixmap,
        tooltip: str,
        role: str = "",
    ) -> QToolButton:
        button = create_panel_tool_button(name, standard, tooltip, role=role)
        self._button_specs.append((button, name, standard, role))
        return button

    def _round_tool_button(
        self,
        name: str,
        standard: QStyle.StandardPixmap,
        tooltip: str,
        role: str = "",
    ) -> QToolButton:
        button = self._tool_button(name, standard, tooltip, role=role)
        button.setProperty("variant", "round")
        button.setFixedSize(28, 28)
        button.setIconSize(QSize(16, 16))
        return button

    def set_pinned(self, pinned: bool) -> None:
        pinned = bool(pinned)
        blocker = QSignalBlocker(self.pin_button)
        self.pin_button.setChecked(pinned)
        del blocker
        # 固定后换成实心图钉并用强调色，和未固定的线框图钉一眼可分。
        set_panel_tool_icon(
            self.pin_button,
            "pinned" if pinned else "pin",
            QStyle.StandardPixmap.SP_TitleBarUnshadeButton
            if pinned
            else QStyle.StandardPixmap.SP_TitleBarShadeButton,
            color=current_theme().accent if pinned else None,
        )
        bind_text(
            self.pin_button,
            "已固定：点击其他应用时不会收起，点击取消固定"
            if pinned
            else "固定面板：点击其他应用时不自动收起",
            method="setToolTip",
        )
        bind_text(self.pin_button, "取消固定面板" if pinned else "固定面板", method="setAccessibleName")

    def _on_pin_clicked(self, checked: bool) -> None:
        self.set_pinned(checked)
        self.pin_toggled.emit(bool(checked))

    def set_theme_mode(self, mode: str, resolved: str | None = None) -> None:
        """Synchronize stored theme mode and resolved palette."""
        normalized_mode = mode if mode in {"system", "light", "dark"} else "dark"
        normalized_resolved = resolved if resolved in {"light", "dark"} else current_theme().name
        if normalized_resolved not in {"light", "dark"}:
            normalized_resolved = "dark"
        self._theme_mode = normalized_mode
        self._resolved_theme = normalized_resolved

    def set_glass_blur(self, active: bool, *, available: bool | None = None) -> None:
        active = bool(active) and available is not False
        if self._glass_blur == active and self._glass_available == available:
            return
        self._glass_blur = active
        self._glass_available = available
        self._refresh_panel_surface()

    def _refresh_panel_surface(self) -> None:
        sync_panel_material(self.window(), blur=self._glass_blur, available=self._glass_available)
        self.update()

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        paint_panel_surface(
            painter, QRectF(self.rect()), blur=self._glass_blur,
            basic_transparency=self.window().property("basicPanelTransparency"),
        )
        painter.end()
        super().paintEvent(event)

    def _on_theme_changed(self, mode: str, resolved: str) -> None:
        self.set_theme_mode(mode, resolved)
        self._refresh_panel_surface()
        if not self.connection_card.isHidden():
            self.connection_logo.setPixmap(provider_icon(self._display_provider_id, 42).pixmap(42, 42))
        self.status_dot.refresh_theme()
        if self._minute_chart is not None:
            self._minute_chart.refresh_theme()
        if self._speed_chart is not None:
            self._speed_chart.refresh_theme()
        if self._credit_chart is not None:
            self._credit_chart.refresh_theme()
        self.minute_date_edit.refresh_theme()
        self._refresh_minute_control_colors()
        self._refresh_icons()
        self._render_openai_balance()
        self.update()

    def _refresh_icons(self) -> None:
        for button, name, standard, role in self._button_specs:
            set_panel_tool_icon(button, name, standard, role)
        self.set_pinned(self.pin_button.isChecked())

    def _set_status(self, text: str, role: str, updated_text: str, updated_at: datetime | None = None) -> None:
        summary = text
        quota = self._quota_data
        if role == "success":
            summary = ("接口数据" if self._display_provider_id == "codex" and quota and quota.quota_source == "interface"
                       else text.split(" · ", 1)[0])
        # 刷新失败时缓存快照可能只有错误码；来源摘要不能盖住登录、限流等恢复提示。
        show_sources = (
            self._display_provider_id == "codex" and quota is not None
            and not quota.errors and not quota.refresh_error_codes
        )
        if show_sources and role in {"success", "warning"} and quota.weekly_activity_source in {"mixed", "cache_mixed"}:
            summary = "接口 + 今日本机估算" if quota.weekly_activity_source == "mixed" else "缓存 + 今日本机估算"
        elif show_sources and role == "warning":
            # 底栏保留一条简短的来源提示；各项数据的具体来源仍由原提示展示。
            if quota.quota_source.startswith("cache"):
                summary = "缓存数据"
            elif quota.quota_source == "interface" and any(
                source.startswith("cache") for source in (quota.weekly_activity_source, quota.activity_source, quota.statistics_source)
            ):
                summary = "接口 + 缓存"
        bind_text(self.status_text, summary)
        bind_text(self.status_text, text, method="setToolTip")
        bind_text(self.status_text, text, method="setAccessibleDescription")
        self.status_dot.set_role(role)
        if role == "success" and updated_at:
            clock = updated_at.astimezone().strftime("%H:%M")
            bind_text(self.updated_text, f"· 更新于 {clock}")
        else:
            bind_text(self.updated_text, updated_text)
        bind_text(self.updated_text, text if role == "success" else "", method="setToolTip")

    def set_refreshing(self, refreshing: bool) -> None:
        self._provider_refreshing = refreshing
        self._sync_refresh_button()

    def _sync_refresh_button(self) -> None:
        # 本机扫描与平台请求可并行，共用按钮只反映当前页的任务。
        dialog = self._local_analytics_dialog
        if dialog is not None and self.content_stack.currentWidget() is dialog:
            busy = dialog.busy
            text = "正在扫描本机日志" if busy else "刷新统计"
        else:
            busy = self._provider_refreshing
            text = "刷新中" if busy else "刷新"
        self.refresh_button.setEnabled(not busy)
        bind_text(self.refresh_button, text, method="setToolTip")
        bind_text(self.refresh_button, text, method="setAccessibleName")

    def set_pricing_state(
        self, enabled: bool, is_peak: bool = False, label: str = "", tooltip: str = ""
    ) -> None:
        self.pricing_badge.setVisible(enabled and self.content_stack.currentIndex() == 0)
        self._update_provider_shortcuts_visibility()
        if not enabled:
            bind_text(self.pricing_badge, "")
            bind_text(self.pricing_badge, "", method='setToolTip')
            bind_text(self.pricing_badge, "", method='setAccessibleDescription')
            return
        bind_text(self.pricing_badge, label)
        bind_text(self.pricing_badge, tooltip, method='setToolTip')
        bind_text(self.pricing_badge, label, method='setAccessibleName')
        bind_text(self.pricing_badge, tooltip.replace("\n", "；"), method='setAccessibleDescription')
        self.pricing_badge.setProperty("pricingState", "peak" if is_peak else "offpeak")
        # Dynamic Qt properties do not automatically trigger stylesheet rematching.
        self.pricing_badge.style().unpolish(self.pricing_badge)
        self.pricing_badge.style().polish(self.pricing_badge)
        self.pricing_badge.update()

    def _render_workbuddy_credits(self, data: TokenData, loading: bool) -> None:
        """Reuse the single daily credit series for the trend, month chart and statistics."""
        today = china_today()
        daily = daily_credit_values(data.quota_statistics)
        # 只有本轮完整成功的统计才能把缺失日期补成真实的零消耗；缓存日期范围未知。
        complete = data.statistics_source == "interface"
        month_start = today.replace(day=1)
        month_values: dict[int, float] = {}
        month_total = Decimal(0)
        for offset in range((today - month_start).days + 1):
            day = month_start + timedelta(days=offset)
            value = daily.get(day)
            if value is None and not complete:
                continue
            value = value or Decimal(0)
            month_values[day.day] = float(value)
            month_total += value

        month_label = credit_month_label(today)
        if complete:
            summary = tr(
                "本月 · {month} · {total} 积分",
                month=month_label,
                total=format_credit_number(float(month_total)),
            )
            tooltip = "来自 WorkBuddy 账号统计，按中国时区自然日汇总"
        else:
            summary = tr("本月 · {month} · 统计待更新", month=month_label)
            tooltip = (
                "当前显示最近一次缓存的 WorkBuddy 积分统计"
                if daily
                else "WorkBuddy 使用明细暂不可用"
            )
        self._credit_activity_summary = summary
        self._credit_activity_tooltip = tooltip
        self._model_states = self._credit_model_states(data, daily, complete, loading)
        if self._activity_view != "credits":
            # 重新打开 WorkBuddy 面板时回到“本月”；日常刷新保留用户选择。
            self._model_range = "month"
            self.model_panel.set_period("month")
            self.credit_period_buttons[0].setChecked(True)
        self._apply_model_view()

        self.trend.set_rows(
            credit_window_rows(daily, today, complete),
            today=today,
            currency=self._currency,
            provider_id="workbuddy",
            credit_mode=True,
            empty_message="使用明细暂不可用",
        )
        bind_text(self.trend.title, tooltip, method='setToolTip')
        bind_text(self.trend.title, tooltip, method='setAccessibleDescription')
        bind_text(self.trend.plot, "", method='setToolTip')

        self._ensure_credit_chart().set_data(
            month_values,
            days=monthrange(today.year, today.month)[1],
            today=today.day,
            year=today.year,
            month=today.month,
            month_total=month_total if complete else None,
            message=self._credit_chart_message(data, daily, month_values, month_total, complete,
                                              loading),
        )
        self.statistics.set_quota_data(
            data, provider_name="WorkBuddy", default_names=WORKBUDDY_STAT_TITLES
        )
        # 只取前五项账户统计，后续日期和模型不能用作账户读数。
        stats = {item.title: item.value for item in data.quota_statistics[:len(WORKBUDDY_STAT_TITLES)]}
        active = stats.get("本月活跃天数")
        self.account_title.hide()
        self.balance_card.set_title("本月活跃" if complete or active is None else "上次记录")
        self.balance_card.set_values(f"{active} 天" if active is not None else "--")
        self.month_card.set_title("使用模型数")
        self.month_card.set_values(stats.get("使用模型数", "--"))
        for card in (self.balance_card, self.month_card):
            card.detail.hide()
            bind_text(card.value, tooltip, method="setToolTip")
            card.show()
        self._set_activity_view("credits")

    def _credit_model_states(
        self, data: TokenData, daily: dict[date, Decimal], complete: bool, loading: bool
    ) -> dict[str, dict]:
        """Per-period model rows plus the state the right column should show."""
        today = china_today()
        month_rows = credit_model_rows(data.quota_statistics, "credits")
        today_rows = credit_model_rows(data.quota_statistics, "credits_today")
        codes = {error.code for error in data.errors} | set(data.refresh_error_codes)
        not_configured = data.status == "not_configured" or "NOT_CONFIGURED" in codes
        if not_configured:
            return {"month": {"kind": "not_configured"}, "today": {"kind": "not_configured"}}
        if loading and data.last_success_at is None:
            return {"month": {"kind": "loading"}, "today": {"kind": "loading"}}
        if complete:
            # 有每日消耗却缺模型分组时，只能说明缺明细，不能报零消耗。
            used_month = any(value > 0 and day.replace(day=1) == today.replace(day=1)
                             for day, value in daily.items())
            used_today = daily.get(today, 0) > 0
            return {
                "month": {"kind": "ok" if month_rows else "no_breakdown" if used_month else "empty", "rows": month_rows},
                "today": {"kind": "ok" if today_rows else "no_breakdown" if used_today else "empty", "rows": today_rows},
            }
        # 缓存要按快照周期归属：跨月不能把上月模型当作本月，跨日不能让今日沿用昨天。
        last_day = max(daily) if daily else None
        month_label = credit_month_label(last_day or today)
        month_matches = last_day is None or (last_day.year, last_day.month) == (
            today.year, today.month
        )
        if month_matches and month_rows:
            month_state = {"kind": "ok", "rows": month_rows, "period": month_label, "cached": True}
        elif month_matches:
            month_state = {"kind": "unavailable"}
        else:
            month_state = {"kind": "stale", "period": month_label}
        if last_day == today and today_rows:
            today_state = {
                "kind": "ok", "rows": today_rows, "period": last_day.isoformat(), "cached": True,
            }
        else:
            today_state = {"kind": "unavailable"}
        return {"month": month_state, "today": today_state}

    @staticmethod
    def _credit_chart_message(
        data: TokenData,
        daily: dict[date, Decimal],
        month_values: dict[int, float],
        month_total: Decimal,
        complete: bool,
        loading: bool,
    ) -> str:
        not_configured = data.status == "not_configured" or "NOT_CONFIGURED" in (
            set(data.refresh_error_codes) | {error.code for error in data.errors}
        )
        if not_configured:
            return "尚未连接 WorkBuddy"
        if loading and data.last_success_at is None:
            return "正在读取积分明细"
        if month_values:
            # 完整的零消耗是真实结果；未知日期不会进入这份映射。
            return "" if month_total > 0 else ("本月暂无积分消耗" if complete else "使用明细暂不可用")
        if daily:
            cached = max(daily)
            return tr("统计待更新 · 缓存为 {month}", month=credit_month_label(cached))
        if complete:
            return "本月暂无积分消耗"
        if data.statistics_source == "cache":
            # 旧缓存只有汇总项没有每日项：本月缺日统计，但不能据此判断零消耗。
            return "本月暂无积分统计"
        return "使用明细暂不可用" if data.errors else "本月暂无积分统计"

    @staticmethod
    def workbuddy_status(data: TokenData, loading: bool = False) -> str:
        codes = {error.code for error in data.errors} | set(data.refresh_error_codes)
        if "AUTH_PENDING" in codes:
            return "正在复核登录状态"
        if "NOT_CONFIGURED" in codes or data.status == "not_configured":
            return "尚未连接 WorkBuddy，请在账户连接中登录"
        if "AUTH_EXPIRED" in codes:
            return "WorkBuddy 登录已失效，请重新连接"
        if "PERMISSION_DENIED" in codes:
            return "WorkBuddy 拒绝访问 · 显示最近缓存" if data.quota_source == "cache" else "WorkBuddy 拒绝访问，请在官网确认账户能否查看积分"
        if data.quota_source != "interface" and codes & {"NETWORK_TIMEOUT", "NETWORK_ERROR"}:
            return (
                "网络连接失败，显示最近缓存"
                if data.quota_source == "cache"
                else "网络连接失败，请稍后重试"
            )
        if loading and data.last_success_at is None:
            return "正在读取 WorkBuddy 积分"
        if data.quota_source == "interface":
            if data.statistics_source == "interface":
                return "连接正常 · 积分与统计已更新"
            if data.statistics_source == "cache":
                return "余额已更新 · 使用统计来自缓存"
            return "余额已更新 · 使用明细暂不可用"
        if data.quota_source == "cache":
            return "积分读取失败，显示最近缓存"
        return "积分读取失败，请稍后重试"

    def _set_annual_activity_data(self, data: TokenData) -> None:
        self.activity.allow_local_details = self._display_provider_id in {"codex", "claude", "gemini", "antigravity"}
        # 订阅活动的 cost_cny 是兼容历史结构的零占位，不能当成实际账单。
        self.activity.currency = None if self._quota_data is not None else self._currency
        self.activity.set_activity(data.daily_usage)
        self._refresh_annual_activity_summary()

    def _refresh_annual_activity_summary(self) -> None:
        days = self.activity.visible_days
        source_days = [day for day in days if day.has_source_data]
        summary = "暂无 Token 活动"
        if source_days:
            first, last = days[0].date, days[-1].date
            total = sum(day.token_count for day in source_days)
            formatted = format_codex_tokens(total) if self._display_provider_id == "codex" else compact_tokens(total)
            summary = f"{first:%m/%d}–{last:%m/%d} · {tr(formatted)}"
        self._annual_activity_summary = summary
        if self._activity_view == "annual":
            bind_text(self.activity_summary, summary)
            if hasattr(self, "body_scroll"):
                self._update_activity_header_visibility()

    def _show_connection_state(
        self, data: TokenData, provider_id: str, missing: bool, expired: bool,
    ) -> None:
        # 已有快照时仍展示上次成功的读数，只在完全无数据时收起空图表。
        provider = PROVIDERS.get(provider_id)
        models = provider_id in {"antigravity", "gemini", "gemini_web"}
        needs_login = bool(provider and (missing or expired or (models and data.errors and not data.quota_windows)))
        empty = (
            needs_login and not data.last_success_at and provider_id != "openai"
            and data.activity_source != "device"
        )
        self.connection_card.setVisible(empty)
        for section in (self.top_section, self.trend_card, self.activity_card):
            section.setVisible(not empty)
        inline = needs_login and not empty and provider_id != "workbuddy" and not (provider_id == "openai" and missing)
        self.reconnect_button.setVisible(inline)
        bind_text(self.reconnect_button, "", method="setToolTip")
        self.account_art.setVisible(bool(provider) and provider_id != "openai" and not inline)
        if inline:
            bind_text(self.reconnect_button, "重新连接" if expired else "连接账户")
        if not empty or not provider:
            return
        self.connection_logo.setPixmap(provider_icon(provider_id, 42).pixmap(42, 42))
        bind_text(self.connection_heading, lambda: tr(
            "{provider} 登录已失效" if expired else "连接 {provider}", provider=provider.name,
        ))
        bind_text(self.connection_help, "重新连接后即可继续刷新用量。" if expired else
                  "在账户连接中完成配置并测试连接，即可查看用量。")
        if models:
            bind_text(self.connection_help, provider.support_description if missing or not data.errors else data.errors[0].message)
        bind_text(self.connect_button, "重新连接" if expired else "连接账户")

    def update_data(
        self,
        data: TokenData,
        loading: bool = False,
        refreshing: bool = False,
    ) -> None:
        self._currency = str(data.currency or "CNY").upper()
        provider_id = ""
        if data.per_provider:
            provider_id = data.per_provider[0].provider_id
            provider_blocker = QSignalBlocker(self.provider_quick_combo)
            provider_index = self.provider_quick_combo.findData(provider_id)
            if provider_index >= 0:
                self.provider_quick_combo.setCurrentIndex(provider_index)
            del provider_blocker
        else:
            # 首次未配置时可能还没有平台快照，连接按钮仍要指向当前选择。
            active = str(config_manager.get("ACTIVE_PROVIDER", "")).strip().lower()
            if active in {"workbuddy", "gemini", "gemini_web", "antigravity"} or data.status == "not_configured":
                provider_id = active
        provider_cls = PROVIDERS.get(provider_id)
        openai_view = provider_id == "openai"
        if self._display_provider_id == "openai" and not openai_view:
            bind_text(self.balance_card.value, "", method="setToolTip")
            bind_text(self.balance_card.value, "", method="setAccessibleDescription")
        self._display_provider_id = provider_id
        self._api_on_account = (
            provider_id == "codex" and is_codex_pro(data.account_plan)
            and "openai" not in config_manager.get("DISABLED_PROVIDER_IDS", [])
        )
        error_codes = set(data.refresh_error_codes) | {error.code for error in data.errors}
        not_configured = data.status == "not_configured" or "NOT_CONFIGURED" in error_codes
        needs_login = provider_id == "workbuddy" and (not_configured or "AUTH_EXPIRED" in error_codes)
        self.workbuddy_connect_button.setVisible(needs_login)
        if needs_login:
            bind_text(self.workbuddy_connect_button, "连接账户" if not_configured else "重新连接")
        self.openai_connection_button.setVisible(openai_view and not_configured)
        self._update_openai_balance_visibility()
        self._speed_rows = data.token_speed_usage
        self._speed_enabled = bool(provider_cls and provider_cls.supports_token_speed
                                   and data.minute_usage_status != "unavailable")
        self.speed_activity_button.setVisible(self._speed_enabled)
        self.refresh_language_layout()
        if self._activity_view == "speed" and not self._speed_enabled:
            self._activity_view = "annual"
        if self._activity_view == "credits" and provider_id != "workbuddy":
            # 余额平台不会重写两个读数的来源提示，离开积分页时清除旧账户信息。
            self._activity_view = "annual"
            self._model_states.clear()
            for card in (self.balance_card, self.month_card):
                bind_text(card.value, "", method="setToolTip")
        self.provider_shortcuts.set_current(provider_id)
        self._ensure_current_provider_visible()
        quota_mode = bool(
            data.quota_windows
            or data.quota_metrics
            or (provider_cls and provider_cls.supports_subscription_quota)
        )
        self._quota_data = data if quota_mode else None
        # 保留标准订阅面板的三项摘要。完整模型列表复用账户详情，仅使用本轮已获取的数据。
        show_limits = provider_id in {"antigravity", "gemini", "gemini_web"} and bool(
            data.quota_windows or data.quota_metrics or data.quota_statistics
        )
        self.all_quotas_button.setVisible(show_limits)
        if show_limits:
            bind_text(self.all_quotas_button, "全部额度" if data.quota_windows or data.quota_metrics else "用量详情")
        if self._quota_details is not None and self._quota_details.isVisible():
            # 刷新可更新同一账户的详情，切换账户或平台时不保留上一份读数。
            if show_limits and (provider_id, data.account_key) == (
                self._quota_details.provider_id, self._quota_details.account_key
            ):
                self._quota_details.set_data(data)
            else:
                self._quota_details.reject()
        self.quota_bar.setVisible(provider_id != "workbuddy")
        if not quota_mode or provider_id == "workbuddy":
            set_quota_tone(self.quota_bar, self.today_card.value, "normal")
        cached = data.is_stale and data.last_success_at is not None
        self.account_title.setVisible(quota_mode or (cached and not openai_view))
        provider_name = provider_cls.name if provider_cls else ""
        art_name = " · ".join(part for part in (provider_name, data.account_plan if quota_mode else "") if part)
        self.account_art.setText(art_name.upper())
        self.account_art.setToolTip(art_name)
        self._show_connection_state(data, provider_id, not_configured, "AUTH_EXPIRED" in error_codes)
        bind_text(self.account_title, "上次记录" if cached else "账户")
        if provider_id == "antigravity" and data.account_label == "Antigravity Desktop" and not cached:
            bind_text(self.account_title, "Antigravity 桌面版")
        if cached and not quota_mode:
            self.account_art.hide()
        self.quota_hint.hide()
        self.account_metric.hide()
        self.balance_card.title_label.show()
        self.balance_card.value.setWordWrap(False)
        self.balance_card.value.setMinimumHeight(26)
        bind_text(self.today_card.title_label, "", method="setToolTip")
        self.quota_remaining_label.hide()
        self.quota_used_label.hide()
        self.trend.show()
        quota_minutes = bool(
            quota_mode and provider_cls and provider_cls.supports_exact_minute_usage
            and data.minute_usage_status != "unavailable"
        )
        self.activity_mode_segment.setVisible(not quota_mode or quota_minutes)

        if data.minute_usage_source == "local":
            bind_text(self.minute_estimate_label, "本机日志")
            self._minute_estimate_tooltip = (
                "来自本机 Codex 会话日志，按记录时间聚合；仅含本机记录，账号归属未知，不代表订阅额度或实际账单"
            )
        elif data.minute_usage_source == "provider":
            bind_text(self.minute_estimate_label, "平台明细")
            self._minute_estimate_tooltip = (
                "来自服务商请求明细，按请求发生时间聚合 Token 与实际账单金额"
            )
        else:
            bind_text(self.minute_estimate_label, "估算")
            self._minute_estimate_tooltip = (
                "按刷新间隔均摊：两次成功刷新之间的累计 Token 差额，非平台原始分钟明细"
            )
        bind_text(self.minute_estimate_label, self._minute_estimate_tooltip, method='setToolTip')

        if provider_id == "workbuddy":
            metrics = {metric.title: metric for metric in data.quota_metrics}
            primary = metrics.get("剩余积分")
            addon = metrics.get("购买积分")
            note = f"含购买积分 {addon.value}" if addon and not loading and credit_is_positive(addon.value) else ""
            self.today_card.set_title("剩余积分")
            self.today_card.set_values(primary.value if primary and not loading else "--", note)
            bind_text(self.today_card.value, note, method="setToolTip")
            self.today_card.detail.setVisible(bool(note))
            self.quota_reset_label.hide()
            for row, title in zip(self.quota_rows, ("套餐基础积分", "平台奖励积分")):
                group = metrics.get(title)
                if group and not loading:
                    row.set_credits(group)
                else:
                    row.hide()
            # 两组积分共用主卡的窄列，按较长的读数对齐进度条。
            visible_rows = [row for row in self.quota_rows if not row.isHidden()]
            if visible_rows:
                title_width = max(row.title_label.width() for row in visible_rows)
                value_width = max(row.value.width() for row in visible_rows)
                for row in visible_rows:
                    row.title_label.setFixedWidth(title_width)
                    row.value.setFixedWidth(value_width)
            self.quota_block.setVisible(bool(visible_rows))
            self._render_workbuddy_credits(data, loading)
            role = self.status_role(data, loading)
            if not loading and data.status == "partial" and data.quota_source == "interface":
                # 本轮已取得余额，只有明细失败，底栏应标记部分更新。
                role = "warning"
            self._set_status(self.workbuddy_status(data, loading or refreshing), role,
                             self.codex_update_time(data), data.last_success_at)
            self._update_openai_balance_visibility()
            return

        if quota_mode:
            self._render_subscription(data, provider_id, quota_minutes, loading, refreshing)
            return

        self._render_billing(data, provider_id, not_configured, loading, refreshing)

    def _show_quota_forecast(self, data: TokenData, windows: Sequence[QuotaWindow]) -> None:
        if data.last_success_at is None:
            return
        codex = self._display_provider_id == "codex"
        candidates = []
        for window in windows:
            if not window.resets_at or not quota_forecast_available(data, window):
                continue
            if codex:
                # 两个窗口同时限制使用量，展示余量较小的一项，不随空闲时间扣减 Token。
                tokens = data.quota_token_forecasts.get(window.id)
                if type(tokens) is int and tokens > 0:
                    candidates.append((tokens, window.title))
            else:
                remaining = forecast_seconds_left(data, window)
                if remaining and remaining < window.resets_at.timestamp() - datetime.now().timestamp():
                    candidates.append((remaining, window.title))
        if not candidates:
            return
        value, title = min(candidates)
        label = self.quota_hint

        def summary():
            if codex:
                amount = format_codex_tokens(value) if value >= 10_000 else str(value)
                return tr("{window} · 约剩 {tokens} Token", window=title, tokens=amount)
            return tr("{window} · 预计约 {minutes} 分钟后用尽", window=title, minutes=max(1, round(value / 60)))

        bind_text(label, summary)
        bind_text(label, summary, method="setAccessibleName")
        tooltip = ("按近期本机 Token 用量和同期额度变化估算。模型、缓存命中率和多账号使用都会影响结果。"
                   if codex else "按近期用量估计，可能在重置前耗尽")
        bind_text(label, tooltip, method="setToolTip")
        label.show()

    def _show_all_quotas(self) -> None:
        if self._quota_data is None:
            return
        if self._quota_details is None:
            from ui.quota_details import QuotaDetailsDialog

            self._quota_details = QuotaDetailsDialog(self)
        self._quota_details.set_data(self._quota_data)
        self._quota_details.show()

    def _render_subscription(
        self, data: TokenData, provider_id: str, quota_minutes: bool, loading: bool, refreshing: bool,
    ) -> None:
        provider_cls = PROVIDERS.get(provider_id)
        cards = (self.today_card, self.balance_card, self.month_card)
        provider_name = data.per_provider[0].provider_name if data.per_provider else (
            provider_cls.name if provider_cls else "Codex"
        )
        models = provider_id in {"gemini", "gemini_web", "antigravity"}
        metrics = list(data.quota_metrics)
        summaries: list[tuple[str, str, str, str]] = []
        visible_windows = [
            window
            for window in data.quota_windows
            if not (provider_id == "codex" and is_codex_spark_quota(window.title))
        ]
        if visible_windows and provider_id in {"codex", "claude"}:
            # 固定常驻窗口使用的两项通用读数；专属模型不能把账号周额度挤出主面板。
            primary_window, weekly = compact_quota_windows(provider_id, visible_windows)
            visible_windows.sort(key=lambda window: 0 if window is primary_window else 1 if window is weekly else 2)
        window_views = []
        for window in visible_windows[:3]:
            used = quota_used_percent(window.used_percent)
            reset_text = (
                format_codex_reset_time(window.resets_at)
                if provider_id == "codex"
                else format_reset_countdown(window.resets_at)
            )
            detail_parts = [
                "--" if used is None or loading else f"已用 {used:.0f}%",
                reset_text,
            ]
            if window.detail:
                detail_parts.append(window.detail)
            remaining = None if loading or used is None else max(0.0, 100 - used)
            window_views.append((window.title, remaining, reset_text, " · ".join(detail_parts)))
        # 主额度窗口占主卡；其余最多两个窗口在主卡里显示为细进度行，账户卡只放账户信息。
        for title, remaining, _reset_text, detail in window_views[:1]:
            summaries.append(
                (title, "--" if remaining is None else f"{remaining:.0f}%", detail, detail)
            )
        plan_first = bool(window_views and data.account_plan and provider_id != "workbuddy")
        if plan_first:
            # 套餐是账户主值；到期日和 Credits 可以同时存在，各用一行。
            summaries.append(("订阅套餐", "--" if loading else data.account_plan,
                              data.account_label if models else f"{provider_name} 订阅",
                              data.account_plan if models else ""))
            if data.account_plan_active_until:
                expiry = "--" if loading else format_plan_active_until(data.account_plan_active_until)
                summaries.append(("套餐到期", expiry, "", ""))
            self.balance_card.title_label.hide()
            # 长套餐名允许换行，数值和金额仍保持单行。
            self.balance_card.value.setWordWrap(True)
            if models:
                # 例如 Code Assist Enterprise 在窄账户卡中需要两行，避免第二行被下方卡面盖住。
                self.balance_card.value.setMinimumHeight(self.balance_card.value.fontMetrics().lineSpacing() * 2)
        for metric in metrics:
            if models and metric.title == "快照时间":
                # 采集时刻和快照来源已列在全部额度，避免挤掉主面板的活动日历。
                continue
            if metric.value_kind == "remaining_amount":
                if not summaries:
                    summaries.append((metric.title, "--" if loading else metric.value, "", ""))
                continue
            if len(summaries) >= len(cards):
                if plan_first:
                    self.account_metric.set_title(metric.title)
                    self.account_metric.set_values("--" if loading else metric.value)
                    bind_text(self.account_metric.value, metric.detail, method="setToolTip")
                    self.account_metric.show()
                break
            summaries.append(
                (metric.title, "--" if loading else metric.value, metric.detail, metric.detail)
            )
        if not plan_first and len(summaries) < len(cards) and data.account_plan:
            # 账户卡只有两格：套餐落在最后一格时把到期日并入说明，套餐、到期和 Credits 都能看到。
            plan_detail = (
                tr("{value} 到期", value=format_plan_active_until(data.account_plan_active_until))
                if data.account_plan_active_until and not loading
                and len(summaries) == len(cards) - 1
                else ""
            )
            summaries.append(
                ("订阅套餐", "--" if loading else data.account_plan, plan_detail, plan_detail)
            )
        if not plan_first and len(summaries) < len(cards) and (
            data.account_plan or data.account_plan_active_until
        ):
            expiry_date = format_plan_active_until(data.account_plan_active_until)
            summaries.append(
                (
                    "套餐到期",
                    "--" if loading else expiry_date,
                    "",
                    "",
                )
            )
        filled = len(summaries)
        while len(summaries) < len(cards):
            summaries.append((provider_name, "--", "正在读取额度" if loading else "", ""))
        for card, (title, value, detail, tooltip) in zip(cards, summaries):
            card.set_title(title)
            card.set_values(value, detail, "")
            bind_text(card.value, tooltip, method='setToolTip')
            card.detail.setVisible(bool(detail))
        # 有数据时不用“平台名 --”占位：账户信息不足两项就收起空格子；完全没有数据时仍保留占位。
        self.balance_card.setVisible(filled == 0 or filled >= 2)
        self.month_card.setVisible(filled == 0 or filled >= 3)
        if self._api_on_account and not self.account_metric.isHidden():
            # 三项明细同时存在时收起卡面已标注的订阅名称，给余额和 Credits 各留一行。
            self.balance_card.detail.hide()
        stale = bool(data.is_stale or data.quota_source.startswith("cache") or data.refresh_error_codes
                     or data.errors or data.status in {"partial", "error"})
        primary = window_views[0] if window_views else None
        self.quota_reset_label.setVisible(primary is not None)
        self.quota_block.setVisible(primary is not None)
        if primary is not None:
            self.today_card.detail.hide()
            primary_window = visible_windows[0]
            if provider_id == "gemini" or primary_window.id.startswith("cli:"):
                # 主卡保留完整模型名的提示，短标题留出右侧倒计时的位置。
                model = primary_window.title.removeprefix("Gemini CLI · ").removeprefix("gemini-")
                self.today_card.set_title(model.split("-preview")[0] or primary_window.title)
                bind_text(self.today_card.title_label, primary_window.title, method="setToolTip")
            reset = format_reset_countdown(primary_window.resets_at) if primary_window.window_minutes == 300 else primary[2]
            bind_text(self.quota_reset_label, reset)
            bind_text(self.quota_reset_label, primary[2], method="setToolTip")
            self.quota_remaining_label.setVisible(primary[1] is not None)
            self.quota_used_label.setVisible(primary[1] is not None)
            if primary[1] is not None:
                # 剩余量已截到零，已用量仍须保留服务商返回的超额比例。
                bind_text(self.quota_used_label, f"已用 {float(primary_window.used_percent):.0f}%")
            set_quota_progress(
                self.quota_bar, primary[1], value=self.today_card.value,
                stale=stale, resets_at=primary_window.resets_at,
            )
        else:
            set_quota_tone(self.quota_bar, self.today_card.value, "normal")
        for index, row in enumerate(self.quota_rows):
            if index + 1 < len(window_views):
                title, remaining, _reset_text, detail = window_views[index + 1]
                resets_at = visible_windows[index + 1].resets_at
                row.set_window(
                    title, remaining, detail, format_quota_reset_day(resets_at, codex=provider_id == "codex"),
                    stale=stale, resets_at=resets_at,
                )
            else:
                row.hide()
        if primary and not loading:
            self._show_quota_forecast(data, visible_windows if models else visible_windows[:3])

        if not primary and metrics and metrics[0].value_kind == "remaining_amount":
            self.quota_remaining_label.show()
        if data.activity_source == "device" and not primary and not metrics:
            # 未登录时仍可查看本机历史，不能用 Token 数估算账号剩余额度。
            self.today_card.set_title("订阅额度")
            self.balance_card.hide()
            self.month_card.hide()
            bind_text(self.reconnect_button, provider_cls.support_description, method="setToolTip")

        # 近 7 天拥有独立序列：只在这里合并本机当天估算，不能传给官方热力图。
        self.trend.set_rows(
            data.weekly_usage if data.activity_source == "device" else data.weekly_usage or data.daily_usage,
            currency=self._currency,
            token_mode=True,
            provider_id=provider_id,
            model_rows=data.daily_model_usage,
            model_usage_enabled=models and bool(data.daily_model_usage),
        )
        weekly_tooltip = {
            "device": "本机日志 · 账户归属未知",
            "interface": f"来自 {provider_name} 账号统计",
            "mixed": "历史数据来自 Codex 账号统计；当天 Token 为本机会话日志估算",
            "cache": "当前显示最近一次缓存的近 7 天数据",
            "cache_mixed": "历史数据来自缓存；当天 Token 为本机会话日志估算",
            "local": "接口统计暂不可用；仅当天 Token 来自本机会话日志估算",
        }.get(data.weekly_activity_source, "")
        bind_text(self.trend.title, weekly_tooltip, method='setToolTip')
        bind_text(self.trend.title, weekly_tooltip, method='setAccessibleDescription')
        bind_text(self.trend.plot, "", method='setToolTip')
        if not quota_minutes:
            self._activity_view = "annual"
        activity_tooltip = {
            "device": "本机日志 · 账户归属未知",
            "interface": f"来自 {provider_name} 账号统计，不含本机估算",
            "cache": "当前显示最近一次缓存的官方 Token 活动",
        }.get(data.activity_source, "暂无可用的官方 Token 活动")
        self._annual_activity_tooltip = activity_tooltip
        bind_text(self.activity_summary, activity_tooltip, method='setToolTip')
        self._set_annual_activity_data(data)
        if provider_cls and provider_cls.support_description and not data.daily_usage:
            self._annual_activity_summary = "平台未提供 Token 明细"
        self.statistics.set_quota_data(data, provider_name=provider_name)
        if quota_minutes:
            self._update_minute_data(data, loading)
        self._set_activity_view(self._activity_view)
        # 已有缓存时后台刷新不应让状态栏长期停在“正在更新”；只有
        # 首次加载无可展示数据时才使用加载态。
        status = self.codex_source_summary(data, loading)
        if data.activity_source == "device" and not loading:
            status = "额度未连接 · 本机日志" if not data.quota_source else "本机日志 · 账户归属未知"
            if data.errors and data.quota_source:
                status = ""
        if not status:
            status, _color = self.status_summary(data, loading or refreshing)
        self._set_status(status, self.status_role(data, loading), self.codex_update_time(data), data.last_success_at)
        self._update_openai_balance_visibility()

    def _render_billing(
        self, data: TokenData, provider_id: str, not_configured: bool, loading: bool, refreshing: bool,
    ) -> None:
        provider_cls = PROVIDERS.get(provider_id)
        openai_view = provider_id == "openai"

        def money(value):
            return "--" if loading else format_money(value, self._currency)

        def tokens(value):
            return "--" if loading or value is None else compact_tokens(int(value))

        # API billing providers retain the original amount, trend and Token activity view.
        self.quota_reset_label.hide()
        self.quota_block.hide()
        self.balance_card.show()
        self.month_card.show()
        for card in (self.today_card, self.balance_card, self.month_card):
            card.detail.hide()
        bind_text(self.activity_summary, self._minute_estimate_tooltip, method='setToolTip')

        self._usage_card_loading = loading
        self._today_cost_cny = None if openai_view else data.today_cost_cny
        self._today_tokens = None if openai_view else data.today_tokens
        self._daily_usage_by_date = {
            str(row.get("date")): row for row in data.daily_usage if row.get("date")
        }
        self.balance_card.set_title(getattr(provider_cls, "balance_label", "账户余额"))
        self.month_card.set_title("本月累计 (UTC)" if provider_id == "openrouter" else "本月累计")
        self.balance_card.set_values(
            (format_openai_balance(data.balance_cny) if data.last_success_at and not loading else "--")
            if openai_view else money(data.balance_cny),
            f"约 {tokens(data.balance_tokens)}" if data.balance_tokens
            else getattr(provider_cls, "balance_description", "账户可用余额"),
            "",
        )
        # 余额能折算 Token 时才显示说明，平台的通用描述不再占用卡片空间。
        self.balance_card.detail.setVisible(bool(data.balance_tokens) and not openai_view)
        self.month_card.set_values(
            "--" if openai_view else money(data.monthly_cost_cny),
            "--" if openai_view else tokens(data.monthly_usage_tokens),
            "",
        )
        if openai_view:
            def details():
                return openai_balance_details(data, connected=not not_configured)

            bind_text(self.balance_card.value,
                      lambda: "<qt>" + escape(details()).replace("\n", "<br>") + "</qt>",
                      method="setToolTip")
            bind_text(self.balance_card.value, details, method="setAccessibleDescription")
            message = openai_status_message(data)
            bind_text(self.balance_card.detail, message)
            self.balance_card.detail.setVisible(bool(message))

        self._set_annual_activity_data(data)

        self._update_minute_data(data, loading)
        if provider_cls and provider_cls.support_description and not provider_cls.supports_daily_usage:
            bind_text(self.activity_summary, "平台未提供 Token 明细")
        for button in self.minute_legend_buttons.values():
            button.setEnabled(data.minute_usage_status != "unavailable")
        self._refresh_minute_control_colors()

        trend_today = None
        if provider_id == "nayuto" and data.minute_usage_date:
            try:
                trend_today = date.fromisoformat(data.minute_usage_date)
            except ValueError:
                trend_today = None
        model_usage_enabled = bool(
            provider_cls and getattr(provider_cls, "supports_model_usage", False)
        )
        self.trend.set_rows(
            data.daily_usage,
            today=trend_today,
            currency=self._currency,
            model_rows=data.daily_model_usage,
            model_usage_enabled=model_usage_enabled,
            provider_id=provider_id,
        )
        trend_source = (
            "当前显示最近一次缓存的近 7 天数据"
            if provider_id == "nayuto" and data.is_stale
            else "来自 NayutoAI 用量明细"
            if provider_id == "nayuto"
            else ""
        )
        bind_text(self.trend.title, trend_source, method='setToolTip')
        bind_text(self.trend.title, trend_source, method='setAccessibleDescription')
        bind_text(self.trend.plot, "", method='setToolTip')
        self.statistics.set_data(data)
        if openai_view:
            # API 余额接口没有用量来源；不能把 TokenData 默认的零冒充真实统计。
            for value in self.statistics._values:
                bind_text(value, "--")
        status, _color = self.status_summary(data, loading or refreshing)
        if openai_view:
            status = openai_status_message(data) or "连接正常，平台未提供按日明细"
        self._set_activity_view(self._activity_view)
        self._set_status(
            status,
            self.status_role(data, loading or refreshing),
            self.relative_update_time(data),
            data.last_success_at,
        )
        self._update_openai_balance_visibility()

    @staticmethod
    def status_role(data: TokenData, loading: bool = False) -> str:
        if loading:
            return "accent"
        codes = set(data.refresh_error_codes) | {error.code for error in data.errors}
        if "NOT_CONFIGURED" in codes or data.status == "not_configured":
            return "warning"
        if codes & {"AUTH_EXPIRED", "NETWORK_TIMEOUT", "NETWORK_ERROR", "SERVER_ERROR"}:
            return "danger"
        if data.status == "partial" or codes & {"RATE_LIMITED", "PERMISSION_DENIED", "STALE_DATA", "AUTH_PENDING"}:
            return "warning"
        if data.status == "error":
            return "danger"
        is_codex = bool(
            data.per_provider and data.per_provider[0].provider_id == "codex"
        )
        if is_codex and data.quota_source and not all(
            (
                data.weekly_activity_source,
                data.activity_source,
                data.statistics_source,
            )
        ):
            return "warning"
        sources = (
            data.quota_source,
            data.weekly_activity_source,
            data.activity_source,
            data.statistics_source,
        )
        if data.is_stale or any(source.startswith("cache") for source in sources):
            return "warning"
        if data.status == "ok":
            return "success"
        return "accent"

    @staticmethod
    def codex_source_summary(data: TokenData, loading: bool = False) -> str:
        if data.errors or data.refresh_error_codes or data.status in {"not_configured", "partial", "error"}:
            return ""
        entries = (
            ("额度", data.quota_source),
            ("近 7 天", data.weekly_activity_source),
            ("热力图", data.activity_source),
            ("底部统计", data.statistics_source),
        )
        labels_by_source: dict[str, list[str]] = {}
        for label, source in entries:
            labels_by_source.setdefault(source or "unavailable", []).append(label)
        source_names = {
            "device": "本机日志",
            "interface": "接口数据",
            "local_snapshot": "本机快照",
            "cache": "缓存数据",
            "mixed": "接口 + 今日本机估算",
            "cache_mixed": "缓存 + 今日本机估算",
            "local": "今日本机估算",
            "unavailable": "暂无数据",
        }
        parts = [
            f"{'/'.join(labels)}：{source_names.get(source, source)}"
            for source, labels in labels_by_source.items()
        ]
        if not parts:
            return ""
        summary = " · ".join(parts)
        return f"正在更新 · 当前显示 {summary}" if loading else summary

    @staticmethod
    def status_summary(data: TokenData, loading: bool = False) -> tuple[str, str]:
        theme = current_theme()
        if loading:
            return "正在更新", theme.accent
        codes = set(data.refresh_error_codes) | {error.code for error in data.errors}
        if "OFFICIAL_BALANCE_FALLBACK" in codes:
            return "API Key 余额不可用，已使用网页余额", theme.warning
        if "AUTH_PENDING" in codes:
            return "正在复核登录状态", theme.warning
        if "NOT_CONFIGURED" in codes or data.status == "not_configured":
            return "尚未配置凭据，请前往设置", theme.warning
        if "AUTH_EXPIRED" in codes:
            return "认证信息已失效，请重新连接", theme.danger
        if "STALE_DATA" in codes:
            return "数据已过期，请更新来源", theme.warning
        if "RATE_LIMITED" in codes:
            return "请求过于频繁，请稍后重试", theme.warning
        if "PERMISSION_DENIED" in codes:
            return "令牌权限不足，请检查设置", theme.warning
        if codes & {"NETWORK_TIMEOUT", "NETWORK_ERROR"}:
            return "网络连接失败", theme.danger
        if "SERVER_ERROR" in codes:
            return "API 服务异常", theme.danger
        if data.status == "ok" and data.quota_windows:
            return "订阅额度已更新", theme.success
        if data.status == "ok" and data.today_tokens is None:
            return "连接正常，平台未提供按日明细", theme.success
        if data.status == "ok" and not any(day.get("tokens", 0) for day in data.daily_usage):
            return "连接正常，暂无 Token 活动", theme.success
        return {
            "ok": ("连接正常", theme.success),
            "partial": ("部分数据异常，显示可用数据", theme.warning),
            "error": ("连接异常", theme.danger),
        }.get(data.status, ("等待连接", theme.accent))

    @staticmethod
    def relative_update_time(data: TokenData) -> str:
        if not data.last_success_at:
            return "等待首次更新"
        # 持久快照可能带时区；统一到对应时钟，避免 aware/naive 时间相减失败。
        now = datetime.now(data.last_success_at.tzinfo) if data.last_success_at.tzinfo else datetime.now()
        seconds = max(0, int((now - data.last_success_at).total_seconds()))
        if seconds < 60:
            return "数据更新于刚刚"
        minutes = seconds // 60
        if minutes < 60:
            return f"数据更新于 {minutes} 分钟前"
        return f"数据更新于 {minutes // 60} 小时前"

    @staticmethod
    def codex_update_time(data: TokenData) -> str:
        text = MainPanel.relative_update_time(data)
        if text == "等待首次更新":
            return text
        sources = {
            data.quota_source,
            data.weekly_activity_source,
            data.activity_source,
            data.statistics_source,
        }
        if sources <= {"", "cache", "cache_mixed"}:
            return text.replace("数据更新于", "缓存保存于", 1)
        if data.quota_source == "interface" and any(
            source.startswith("cache") for source in sources
        ):
            return text.replace("数据更新于", "额度更新于", 1)
        return text
