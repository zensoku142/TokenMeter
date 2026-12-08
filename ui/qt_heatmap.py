"""Custom Token activity calendar heatmap."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from PySide6.QtCore import QPoint, QRectF, Qt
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

    def show_day(self, day: TokenActivityDay, anchor: QPoint) -> None:
        bind_text(self._title, day.date.isoformat())
        lines = [f"Token 使用量：{compact_tokens(day.token_count)}"]
        if day.amount is not None:
            lines.append(f"使用金额：¥{day.amount:.4f}".rstrip("0").rstrip("."))
        if day.request_count is not None:
            lines.append(f"请求次数：{day.request_count:,}")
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


class TokenActivityHeatmap(QWidget):
    CELL = 11
    GAP = 4
    MIN_HORIZONTAL_GAP = 2
    LEFT = 28
    TOP = 28
    BOTTOM = 0

    def __init__(self, parent: QWidget | None = None):
        super().__init__(parent)
        self.setObjectName("activityHeatmap")
        self.setMouseTracking(True)
        self._period, self._days = normalize_activity([])
        self._levels: dict[date, int] = {}
        self._hits: list[tuple[QRectF, TokenActivityDay]] = []
        self._hovered: date | None = None
        width = self.LEFT + self._period.week_count * (self.CELL + self.MIN_HORIZONTAL_GAP) + 12
        height = self.TOP + 7 * (self.CELL + self.GAP) + self.BOTTOM
        # 固定格子与月份区域的垂直尺寸；底部图例移除后不保留占位。
        self.setMinimumWidth(width)
        self.setFixedHeight(height)
        # 通过调色板设透明底色而非 WA_TranslucentBackground，避免同时开启
        # WA_NoSystemBackground 导致父面板 grab() 截图在热力图区域出现透明空洞；
        # 也不使用局部样式表，防止级联覆盖子组件 tooltip 的表面样式。
        palette = self.palette()
        palette.setColor(QPalette.ColorRole.Window, QColor(0, 0, 0, 0))
        self.setPalette(palette)
        self._tooltip = ActivityTooltip(self)
        theme_controller().changed.connect(self._on_theme_changed)

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self.update()

    @property
    def period(self) -> ActivityRange:
        return self._period

    @property
    def days(self) -> list[TokenActivityDay]:
        return self._days

    def set_activity(self, rows: list[dict[str, Any]], today: date | None = None) -> None:
        self._period, self._days = normalize_activity(rows, today)
        self._levels = activity_levels(self._days)
        width = self.LEFT + self._period.week_count * (self.CELL + self.MIN_HORIZONTAL_GAP) + 12
        self.setMinimumWidth(width)
        self.update()

    def mouseMoveEvent(self, event) -> None:
        point = event.position()
        for rect, day in self._hits:
            if rect.contains(point):
                if self._hovered != day.date:
                    self._hovered = day.date
                    self.update()
                self._tooltip.show_day(day, event.position().toPoint())
                return
        self._hovered = None
        self._tooltip.hide()
        self.update()

    def leaveEvent(self, event) -> None:
        self._hovered = None
        self._tooltip.hide()
        self.update()
        super().leaveEvent(event)

    def paintEvent(self, _event) -> None:
        theme = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        self._hits = []
        vertical_step = self.CELL + self.GAP
        # Horizontal spacing expands with the card so the year stays readable
        # without introducing a scrollbar at supported panel widths.
        horizontal_step = max(
            self.CELL + self.MIN_HORIZONTAL_GAP,
            (self.width() - self.LEFT - 12) // self._period.week_count,
        )

        painter.setFont(QFont("Microsoft YaHei UI", 8))
        painter.setPen(QColor(theme.muted))
        for weekday, label in ((0, "一"), (2, "三"), (4, "五"), (6, "日")):
            y = self.TOP + weekday * vertical_step
            painter.drawText(QRectF(0, y - 1, self.LEFT - 7, self.CELL + 2), Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter, tr(label))

        last_label_right = -100
        current = self._period.start.replace(day=1)
        if current < self._period.start:
            current = (current + timedelta(days=32)).replace(day=1)
        while current <= self._period.end:
            week, _weekday = calendar_position(current, self._period.grid_start)
            x = self.LEFT + week * horizontal_step
            label = ui_locale().monthName(current.month, ui_locale().FormatType.ShortFormat)
            width = painter.fontMetrics().horizontalAdvance(label)
            if x > last_label_right + 8:
                painter.drawText(QRectF(x, 0, width + 5, 18), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, tr(label))
                last_label_right = x + width
            current = (current + timedelta(days=32)).replace(day=1)

        for day in self._days:
            week, weekday = calendar_position(day.date, self._period.grid_start)
            rect = QRectF(
                self.LEFT + week * horizontal_step,
                self.TOP + weekday * vertical_step,
                self.CELL,
                self.CELL,
            )
            in_range = self._period.start <= day.date <= self._period.end
            if day.date > self._period.end:
                # Complete-week padding is not data; matching unused cells keeps
                # future dates present without introducing a black visual break.
                color = QColor(theme.heat[0])
            elif not in_range:
                color = QColor(theme.heat[0])
            else:
                color = QColor(theme.heat[self._levels.get(day.date, 0)])
            level = self._levels.get(day.date, 0) if in_range else 0
            if level > 0:
                # Keep the selected blue depth visible at 11 px without letting
                # the halo overpower the surrounding panel content.
                glow = QColor(color)
                glow.setAlpha(14 + level * 4)
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(glow)
                painter.drawRoundedRect(rect.adjusted(-0.8, -0.8, 0.8, 0.8), 3.2, 3.2)
                painter.setBrush(color)
            else:
                painter.setBrush(color)
            if day.date == self._hovered:
                painter.setPen(QPen(QColor(theme.border_hover), 1.5))
            elif day.date == self._period.end:
                painter.setPen(QPen(QColor(theme.accent), 1.2))
            else:
                # Heatmap cells are decorative density marks, so their edges stay
                # quieter than interactive control boundaries in both themes.
                factor = 112 if level > 0 else 108
                edge = color.lighter(factor) if theme.name == "dark" else color.darker(factor)
                painter.setPen(QPen(edge, 0.7))
            painter.drawRoundedRect(rect, 2.8, 2.8)
            if day.date <= self._period.end:
                self._hits.append((rect, day))

        painter.end()
