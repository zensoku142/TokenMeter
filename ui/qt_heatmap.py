"""Custom Token activity calendar heatmap."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from PySide6.QtCore import QPoint, QRectF, Qt, Signal
from PySide6.QtGui import QColor, QFont, QPainter, QPalette, QPen
from PySide6.QtWidgets import QFrame, QLabel, QVBoxLayout, QWidget

from ui.activity import (
    ActivityRange,
    TokenActivityDay,
    activity_levels,
    calendar_position,
    compact_tokens,
    normalize_activity,
)
from ui.formatting import format_activity_money
from ui.i18n import bind_text, tr, ui_locale
from ui.qt_theme import current_theme, theme_controller


class ActivityTooltip(QFrame):
    def __init__(self, parent: QWidget):
        super().__init__(parent)
        self.setObjectName("activityTooltip")
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 9, 12, 9)
        layout.setSpacing(4)
        self._title = QLabel()
        self._title.setStyleSheet("font-weight: 700;")
        self._body = QLabel()
        self._body.setProperty("tone", "muted")
        layout.addWidget(self._title)
        layout.addWidget(self._body)
        self.hide()
        theme_controller().changed.connect(self._on_theme_changed)

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.style().unpolish(self)
        self.style().polish(self)
        self.update()

    def show_day(
        self, day: TokenActivityDay, anchor: QPoint, *, show_local: bool = False, currency: str | None = "CNY",
    ) -> None:
        bind_text(self._title, day.date.isoformat())
        lines = [f"Token 使用量：{compact_tokens(day.token_count)}"]
        if currency and day.amount is not None:
            lines.append(f"使用金额：{format_activity_money(day.amount, currency)}")
        if day.request_count is not None:
            lines.append(f"请求次数：{day.request_count:,}")
        if show_local:
            lines.append("点击查看当天的本机统计")
        bind_text(self._body, "\n".join(lines))
        self.adjustSize()
        parent_rect = self.parentWidget().rect()
        x = anchor.x() + 12
        y = anchor.y() + 12
        if x + self.width() > parent_rect.right() - 8:
            x = anchor.x() - self.width() - 12
        if y + self.height() > parent_rect.bottom() - 8:
            y = anchor.y() - self.height() - 12
        self.move(max(8, x), max(8, y))
        self.show()
        self.raise_()


HEAT_ALPHAS = (0.28, 0.45, 0.62, 0.8, 1.0)


def heat_color(theme, level: int) -> QColor:
    """空格子是玻璃上的淡色，有用量的格子是半透明强调色，档位越高越实，背后的模糊能透出来。"""
    if level <= 0:
        return QColor(theme.glass_fill)
    color = QColor(theme.accent)
    color.setAlphaF(HEAT_ALPHAS[min(level, len(HEAT_ALPHAS)) - 1])
    return color


class TokenActivityHeatmap(QWidget):
    visible_range_changed = Signal()
    day_requested = Signal(object)

    CELL = 9
    GAP = 3
    MIN_HORIZONTAL_GAP = 3
    LEFT = 2
    TOP = 16
    BOTTOM = 0

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("activityHeatmap")
        self.setMouseTracking(True)
        self._period, self._days = normalize_activity([])
        self._levels: dict[date, int] = {}
        self._hits: list[tuple[QRectF, TokenActivityDay]] = []
        self._hovered: date | None = None
        self._pressed_day: date | None = None
        self.allow_local_details = False
        self.currency: str | None = "CNY"
        self._tooltip = ActivityTooltip(self)
        height = self.TOP + 7 * (self.CELL + self.GAP) + self.BOTTOM
        self.setMinimumWidth(2 * self.LEFT + self.CELL)
        self.setFixedHeight(height)
        # 通过调色板设透明底色而非 WA_TranslucentBackground，避免同时开启
        # WA_NoSystemBackground 导致父面板 grab() 截图在热力图区域出现透明空洞；
        # 也不使用局部样式表，防止级联覆盖子组件 tooltip 的表面样式。
        palette = self.palette()
        palette.setColor(QPalette.ColorRole.Window, QColor(0, 0, 0, 0))
        self.setPalette(palette)
        theme_controller().changed.connect(self._on_theme_changed)

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.update()

    @property
    def period(self) -> ActivityRange:
        return self._period

    @property
    def days(self) -> list[TokenActivityDay]:
        return self._days

    def _first_visible_week(self) -> int:
        available = self.width() - 2 * self.LEFT + self.MIN_HORIZONTAL_GAP
        fits = max(1, available // (self.CELL + self.MIN_HORIZONTAL_GAP))
        return max(0, self._period.week_count - fits)

    @property
    def visible_days(self) -> list[TokenActivityDay]:
        return [day for day in self._days[self._first_visible_week() * 7:]
                if self._period.start <= day.date <= self._period.end]

    def set_activity(self, rows: list[dict[str, Any]], today: date | None = None) -> None:
        # 平台切换后不能沿用上一批数据的命中区域或提示，绘制时再绑定新日期。
        self._clear_hover()
        self._pressed_day = None
        self._hits.clear()
        self._period, self._days = normalize_activity(rows, today)
        self._levels = activity_levels(self._days)
        self.update()

    def mouseMoveEvent(self, event) -> None:
        point = event.position()
        for rect, day in self._hits:
            if rect.contains(point):
                if self._hovered != day.date:
                    self._hovered = day.date
                    clickable = self.allow_local_details and day.has_source_data
                    self.setCursor(Qt.CursorShape.PointingHandCursor if clickable else Qt.CursorShape.ArrowCursor)
                    # 同一小格内移动无需反复排版与重绘浮层。
                    self._tooltip.show_day(day, point.toPoint(), show_local=clickable, currency=self.currency)
                    self.update()
                return
        self._clear_hover()

    def _local_day_at(self, point) -> date | None:
        return next((day.date for rect, day in self._hits if day.has_source_data and rect.contains(point)), None)

    def mousePressEvent(self, event) -> None:
        if self.allow_local_details and event.button() == Qt.MouseButton.LeftButton:
            self._pressed_day = self._local_day_at(event.position())
            if self._pressed_day:
                return
        super().mousePressEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            # 相邻格仅相隔几像素，拖到其他日期时取消，避免误跳转。
            day, self._pressed_day = self._pressed_day, None
            if self.allow_local_details and day and day == self._local_day_at(event.position()):
                self._clear_hover()
                self.day_requested.emit(day)
                return
        super().mouseReleaseEvent(event)

    def _clear_hover(self) -> None:
        if self._hovered is None:
            return
        self._hovered = None
        self.unsetCursor()
        self._tooltip.hide()
        self.update()

    def leaveEvent(self, event) -> None:
        self._clear_hover()
        super().leaveEvent(event)

    def resizeEvent(self, event) -> None:
        # 视口变窄可能把悬停日期移出可见范围，先清掉旧提示和命中位置。
        self._clear_hover()
        self._hits.clear()
        super().resizeEvent(event)
        if event.oldSize().width() != event.size().width():
            self.visible_range_changed.emit()

    def paintEvent(self, _event) -> None:
        theme = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        self._hits = []
        vertical_step = self.CELL + self.GAP
        # 按固定格子密度从最近一周向前取列，把余下像素分给列间距，左右边距相等。
        available_width = self.width() - 2 * self.LEFT
        first_week = self._first_visible_week()
        visible_weeks = self._period.week_count - first_week
        horizontal_step = (available_width - self.CELL) / max(1, visible_weeks - 1)

        font = QFont("Microsoft YaHei UI")
        font.setPixelSize(10)
        painter.setFont(font)
        painter.setPen(QColor(theme.muted))

        last_label_right = -100
        current = max(self._period.start, self._period.grid_start + timedelta(weeks=first_week))
        next_month = (current.replace(day=1) + timedelta(days=32)).replace(day=1)
        if current.day != 1 and next_month <= self._period.end:
            next_week, _ = calendar_position(next_month, self._period.grid_start)
            leading = ui_locale().monthName(current.month, ui_locale().FormatType.ShortFormat)
            if (next_week - first_week) * horizontal_step < painter.fontMetrics().horizontalAdvance(leading) + 8:
                # 开头只露出几天时，给马上开始的新月份留出标签位置。
                current = next_month
        while current <= self._period.end:
            week, _weekday = calendar_position(current, self._period.grid_start)
            label = tr(ui_locale().monthName(current.month, ui_locale().FormatType.ShortFormat))
            width = painter.fontMetrics().horizontalAdvance(label)
            x = min(self.LEFT + (week - first_week) * horizontal_step, self.width() - self.LEFT - width)
            if x > last_label_right + 8:
                painter.drawText(QRectF(x, 0, width + 1, 12), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, label)
                last_label_right = x + width
            current = (current.replace(day=1) + timedelta(days=32)).replace(day=1)

        for day in self._days[first_week * 7:]:
            week, weekday = calendar_position(day.date, self._period.grid_start)
            rect = QRectF(
                self.LEFT + (week - first_week) * horizontal_step,
                self.TOP + weekday * vertical_step,
                self.CELL,
                self.CELL,
            )
            in_range = self._period.start <= day.date <= self._period.end
            # 补齐整周的未来日期和范围外的日期不是数据，和空格子同色。
            painter.setBrush(heat_color(theme, self._levels.get(day.date, 0) if in_range else 0))
            if day.date == self._hovered:
                painter.setPen(QPen(QColor(theme.border_hover), 1.5))
            elif day.date == self._period.end:
                painter.setPen(QPen(QColor(theme.accent), 1.2))
            else:
                # 格子不加描边和光晕，保持干净的平面色块。
                painter.setPen(Qt.PenStyle.NoPen)
            painter.drawRoundedRect(rect, 2, 2)
            if day.date <= self._period.end:
                self._hits.append((rect, day))

        painter.end()
