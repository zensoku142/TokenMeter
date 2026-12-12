"""Compact single/multi-provider floating rings using existing quota snapshots."""

from decimal import Decimal, InvalidOperation
from html import escape

from PySide6.QtCore import (
    QEasingCurve,
    QElapsedTimer,
    QEvent,
    QPoint,
    QPropertyAnimation,
    QRectF,
    Qt,
    QTimer,
    QVariantAnimation,
    Signal,
)
from PySide6.QtGui import (
    QAction,
    QColor,
    QCursor,
    QFont,
    QFontMetrics,
    QPainter,
    QPainterPath,
    QPen,
    QTransform,
)
from PySide6.QtWidgets import (
    QAbstractButton,
    QApplication,
    QFrame,
    QLabel,
    QMenu,
    QPushButton,
    QScrollArea,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from api.codex_resets import reset_news
from api.providers import PROVIDERS
from config import runtime as config_manager
from config import state
from data.store import TokenData
from ui.formatting import (
    WEEKLY_QUOTA_ALERTS,
    _currency_prefix,
    compact_quota_windows,
    format_money,
    format_openai_balance,
    format_quota_metric,
    quota_tone,
    quota_used_percent,
)
from ui.i18n import bind_text, language_controller, tr
from ui.panel_card import CompactBackdrop, sync_panel_material
from ui.provider_branding import provider_icon
from ui.provider_overview import ProviderOverview, openai_balance_details, provider_status_message
from ui.qt_backdrop import acrylic_supported, set_window_acrylic, transparency_allowed
from ui.qt_theme import current_theme, paint_compact_glass, paint_panel_surface, theme_controller

_MIN_RAIL_WIDTH = 40
_MAX_RAIL_WIDTH = 120
_DEFAULT_RAIL_WIDTH = 58


def ring_value(provider_id: str, data: TokenData | None) -> tuple[str, float | None]:
    if data is None or data.last_success_at is None:
        return "--", None
    if provider_id == "openai":
        return format_openai_balance(data.balance_cny), None
    if data.quota_windows:
        primary, _ = compact_quota_windows(provider_id, data.quota_windows)
        used = quota_used_percent(primary.used_percent)
        remaining = max(0.0, 100 - used) if used is not None else None
        return (f"{remaining:g}%", remaining) if remaining is not None else ("--", None)
    if PROVIDERS[provider_id].supports_subscription_quota:
        metric = next((item for item in data.quota_metrics
                       if item.value_kind in {"unlimited", "credits", "remaining_amount"} or item.value in {"不限量", "不限额"}), None)
        return (format_quota_metric(metric), None) if metric else ("--", None)
    # 金额没有可用总额，不能伪造为百分比进度。
    return format_money(data.balance_cny, data.currency), None


def _compact_amount(value, digits: int = 2) -> str:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return "--"
    if not amount.is_finite():
        return "--"
    scales = ((10**12, "T"), (10**9, "B"), (10**6, "M"), (1000, "k"))
    for index, (scale, suffix) in enumerate(scales):
        if abs(amount) >= scale:
            divided = f"{amount / scale:.{digits}f}"
            if index > 0 and abs(Decimal(divided)) >= 1000:
                # 999999.99 不能进位成“1000k”，改用更大的进位单位。
                scale, suffix = scales[index - 1]
                divided = f"{amount / scale:.{digits}f}"
            return divided.rstrip("0").rstrip(".") + suffix
    return f"{amount:.{digits}f}".rstrip("0").rstrip(".")


def _round_amount(value) -> str:
    """保留完整量级但去掉小数的写法；解析失败时返回空串由调用方跳过。"""
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return ""
    if not amount.is_finite():
        return ""
    return f"{amount:.0f}"


class _RingItem(QAbstractButton):
    def __init__(self, rail, provider_id, entry_id, label):
        super().__init__(rail)
        self.rail = rail
        self.provider_id = provider_id
        self.entry_id = entry_id
        self.label = label
        self.value = "--"
        self.display_value = "--"
        # 取整后的完整量与更粗的近似写法（123k），只在放不下时逐级兜底。
        self.rounded_value = ""
        self.coarse_value = ""
        self.remaining = None
        self.stale = False
        self._tone = "normal"
        self._weekly_tone = "normal"
        self._keyboard_focus = False
        self._lift = QVariantAnimation(self)
        self._lift.setStartValue(0.0)
        self._lift.setEndValue(1.0)
        self._lift.setDuration(130)
        self._lift.setEasingCurve(QEasingCurve.Type.InOutSine)
        self._lift.valueChanged.connect(lambda _: self.update())
        self.setFixedHeight(62)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        bind_text(self, "拖动可移动窗口；长按后上下拖动可排序。", method="setToolTip")
        self.clicked.connect(lambda: rail.provider_selected.emit(entry_id))
        self.refresh_theme()

    @property
    def weekly_warning(self) -> bool:
        return self._weekly_tone in WEEKLY_QUOTA_ALERTS

    def refresh_theme(self):
        # 直接使用项目品牌资源；彩色图标保留原色，单色图标跟随主题文字颜色。
        self._brand_icon = provider_icon(self.provider_id, 22)
        self.update()

    def set_data(self, data):
        self.value, self.remaining = ring_value(self.provider_id, data)
        self.display_value = self.value
        self.rounded_value = ""
        self.coarse_value = ""
        if data is not None and data.last_success_at is not None and not data.quota_windows:
            if PROVIDERS[self.provider_id].supports_subscription_quota:
                metric = next((m for m in data.quota_metrics
                               if m.value_kind in {"unlimited", "credits", "remaining_amount"} or m.value in {"不限量", "不限额"}), None)
                if (metric is not None and metric.value_kind in {"credits", "remaining_amount"}
                        and self.value == format_quota_metric(metric)):
                    # 常驻栏只留紧凑数值，完整积分和单位仍保留在详情及无障碍名称中。
                    self.display_value = _compact_amount(metric.value)
                    self.rounded_value = _round_amount(metric.value)
                    self.coarse_value = _compact_amount(metric.value, digits=0)
            elif data.balance_cny is not None and abs(data.balance_cny) >= 1000:
                prefix = "$" if self.provider_id == "openai" else _currency_prefix(data.currency)
                self.display_value = prefix + _compact_amount(data.balance_cny)
                self.rounded_value = prefix + _round_amount(data.balance_cny)
                self.coarse_value = prefix + _compact_amount(data.balance_cny, digits=0)
        status = provider_status_message(data, provider_id=self.provider_id)
        primary, week = (compact_quota_windows(self.provider_id, data.quota_windows)
                         if data and data.last_success_at and data.quota_windows else (None, None))
        self._tone = quota_tone(self.remaining, stale=bool(status),
                                resets_at=primary.resets_at if primary else None)
        self.stale = self._tone == "stale"
        if self.stale and not status:
            status = "当前显示上次记录，请留意成功更新时间"
        self._weekly_tone = "normal"
        warning = ""
        used = quota_used_percent(week.used_percent) if week else None
        if week and used is not None:
            remaining = max(0.0, 100 - used)
            self._weekly_tone = quota_tone(remaining, stale=self.stale, resets_at=week.resets_at)
            if self.weekly_warning:
                warning = tr("{window}：剩余 {remaining}%", window=WEEKLY_QUOTA_ALERTS[self._weekly_tone],
                             remaining=f"{remaining:g}")
        label = tr(PROVIDERS[self.provider_id].name) + (" · " + self.label if self.label else "")
        reading = (tr("{window}：剩余 {remaining}%", window=primary.title, remaining=f"{self.remaining:g}")
                   if primary and self.remaining is not None else self.value)
        self.setAccessibleName(label + " · " + reading)
        if self.provider_id == "openai":
            bind_text(self, lambda: openai_balance_details(data), method="setAccessibleDescription")
            bind_text(self, lambda: "<qt>" + escape(openai_balance_details(data)).replace("\n", "<br>")
                      + "<br>" + escape(tr("拖动可移动窗口；长按后上下拖动可排序。")) + "</qt>", method="setToolTip")
        else:
            description = " · ".join(filter(None, (warning, tr(status))))
            self.setAccessibleDescription(description)
            # 复用同一按钮时要清掉上一轮告警，尤其是断网退回缓存后。
            self.setToolTip("\n".join(filter(None, (description, tr("拖动可移动窗口；长按后上下拖动可排序。")))))
        self.update()

    def value_candidates(self) -> tuple[str, ...]:
        """完整值 → 取整完整值 → k/M 两位小数 → k/M 整数位。"""
        candidates = [self.value]
        for candidate in (self.rounded_value, self.display_value, self.coarse_value):
            if candidate and candidate not in candidates:
                candidates.append(candidate)
        return tuple(candidates)

    @staticmethod
    def _fits(font: QFont, text: str, pixel_size: int, available: int) -> bool:
        probe = QFont(font)
        probe.setPixelSize(pixel_size)
        return QFontMetrics(probe).horizontalAdvance(text) <= available

    def fitted_value(self, base: QFont, available: int) -> tuple[str, int]:
        """挑“最完整同时放得下”的写法：先保字号，再保精度。

        完整值与取整值最少 12px；再放不下才退到 k/M，避免 42px 细环出现被省略号
        截断的读数。完整数值仍在详情与无障碍名中。
        """
        minimum = 10 if self.rail._rail_width < _DEFAULT_RAIL_WIDTH else 12
        tiers: list[tuple[str, int]] = []
        for text in (self.value, self.rounded_value):
            if text and all(text != existing for existing, _ in tiers):
                tiers.append((text, 12))
        for text, floor in ((self.display_value, 12), (self.coarse_value, minimum)):
            if text and all(text != existing for existing, _ in tiers):
                tiers.append((text, floor))
        for text, floor in tiers:
            for size in range(14, floor - 1, -1):
                if self._fits(base, text, size, available):
                    return text, size
        return (tiers[-1][0] if tiers else "--"), minimum

    def paintEvent(self, event):
        theme = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        # 缩窄时缩小圆环而不是裁掉边缘；扩宽只增加文字空间，保持原有行高。
        diameter = min(38, self.width() - 4)
        ring = QRectF((self.width() - diameter) / 2, 4, diameter, diameter)
        # 只让图标和圆环轻微上浮，数字始终对齐；长按排序时继续跟手。
        lift = self._lift.currentValue()
        if lift:
            ring.translate(0, -1.5 * lift)
            tint = QColor(theme.accent)
            tint.setAlpha(round(42 * lift))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(tint)
            painter.drawEllipse(ring)
            painter.setBrush(Qt.BrushStyle.NoBrush)
        track = QColor(theme.border)
        track.setAlpha(95)
        openai = self.provider_id == "openai"
        painter.setPen(QPen(track, 1.6 if openai else 3.2))
        if openai:
            # 圆环在六点钟方向留出缺口，给 API 标签两侧留白。
            gap_half_angle = 28
            painter.drawArc(ring, (-90 + gap_half_angle) * 16, (360 - 2 * gap_half_angle) * 16)
        else:
            painter.drawEllipse(ring)
        if self.remaining is not None:
            accent = QColor(theme.accent if config_manager.get("FLOATING_RING_FOLLOW_THEME", True)
                            else config_manager.get("FLOATING_RING_COLOR", theme.accent))
            if self.stale:
                accent = QColor(theme.muted)
            elif self._tone == "low":
                accent = QColor(theme.warning)
            pen = QPen(accent, 3.2)
            pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            painter.setPen(pen)
            painter.drawArc(ring, 90 * 16, -round(min(100, self.remaining) * 3.6 * 16))
        icon_size = round(22 * diameter / 38)
        self._brand_icon.paint(painter, round(ring.center().x() - icon_size / 2),
                               round(ring.center().y() - icon_size / 2), icon_size, icon_size)
        if openai:
            label_font = QFont("Segoe UI")
            label_font.setPixelSize(8)
            label_font.setWeight(QFont.Weight.DemiBold)
            painter.setFont(label_font)
            painter.setPen(QColor(theme.subtext))
            label = QRectF(ring.left(), ring.bottom() - 6, ring.width(), 10)
            painter.drawText(label, Qt.AlignmentFlag.AlignCenter, "API")
        font = QFont("Segoe UI")
        font.setPixelSize(14)
        font.setWeight(QFont.Weight.Medium)
        painter.setFont(font)
        value_color = {"low": theme.warning, "empty": theme.danger, "stale": theme.muted}
        painter.setPen(QColor(value_color.get(self._tone, theme.value)))
        available = self.width() - 4
        text, pixel_size = self.fitted_value(font, available)
        if pixel_size != 14:
            # 窄宽度先缩字号；仍放不下时上面的 fitted_value 已退到紧凑写法。
            font.setPixelSize(pixel_size)
            painter.setFont(font)
        text = QFontMetrics(font).elidedText(text, Qt.TextElideMode.ElideRight, available)
        painter.drawText(QRectF(0, 46, self.width(), 17), Qt.AlignmentFlag.AlignCenter, text)
        if self.stale:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(theme.warning))
            painter.drawEllipse(QRectF(ring.right() - 3, 3, 5, 5))
        elif self.weekly_warning:
            # 右上角只画窄叹号，40px 贴边时也不会挡住主进度和品牌图标；圆点仍专指旧读数。
            pen = QPen(QColor(theme.danger if self._weekly_tone == "empty" else theme.warning), 2)
            pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            painter.setPen(pen)
            x = round(ring.right())
            painter.drawLine(x, 2, x, 5)
            painter.drawPoint(x, 9)
        if self.hasFocus() and self._keyboard_focus and not self.rail._dragging:
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(QPen(QColor(theme.accent), 1, Qt.PenStyle.DotLine))
            painter.drawRoundedRect(QRectF(self.rect()).adjusted(1, 1, -1, -1), 10, 10)

    def enterEvent(self, event):
        super().enterEvent(event)
        if not self.rail._dragging:
            self._lift.setDirection(QVariantAnimation.Direction.Forward)
            self._lift.start()
            self.rail.show_details(self.entry_id)

    def focusInEvent(self, event):
        self._keyboard_focus = event.reason() in {
            Qt.FocusReason.TabFocusReason, Qt.FocusReason.BacktabFocusReason,
            Qt.FocusReason.ShortcutFocusReason,
        }
        super().focusInEvent(event)

    def leaveEvent(self, event):
        if self._lift.currentTime():
            self._lift.setDirection(QVariantAnimation.Direction.Backward)
            self._lift.start()
        else:
            # 快速掠过时可能尚未绘制第一帧，取消待启动的高亮。
            self._lift.stop()
        self.rail.schedule_details_hide()
        super().leaveEvent(event)

    def hideEvent(self, event):
        self._lift.stop()
        self._lift.setCurrentTime(0)
        super().hideEvent(event)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.rail.start_drag(event.globalPosition().toPoint(), self.entry_id)
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        if event.buttons() & Qt.MouseButton.LeftButton:
            point = event.globalPosition().toPoint()
            origin = self.rail._drag_origin
            if origin is not None:
                delta = point - origin
                if not self.rail._gesture and delta.manhattanLength() >= QApplication.startDragDistance():
                    # 普通拖动优先移动窗口；只有先长按再纵向拖动才排序，并锁定本次手势。
                    reorder = (len(self.rail.items) > 1 and abs(delta.y()) > abs(delta.x())
                               and self.rail._drag_clock.elapsed() >= QApplication.startDragTime())
                    self.rail._gesture = "reorder" if reorder else "move"
                if self.rail._gesture == "reorder":
                    self.rail.reorder_at(self.entry_id, point)
                else:
                    self.rail.move_drag(point)
                if self.rail._dragging:
                    # 已处理的拖动不能冒泡到窗口，否则排序也会把整个窗口带走。
                    self.setDown(False)
                    event.accept()
                    return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton and self.rail.finish_drag():
            # 拖动结束不能再触发点击，否则松手就会打开主面板。
            self.setDown(False)
            event.accept()
            return
        super().mouseReleaseEvent(event)


class _RingWindow(QFrame):
    """细环和悬浮卡沿用主面板的磨砂开关与透明度回退规则。"""

    def __init__(self, parent, flags):
        super().__init__(parent, flags)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        self._blur = False
        self._available = False
        theme_controller().opacity_preview_changed.connect(self._refresh_surface)
        theme_controller().changed.connect(self._refresh_surface)

    def showEvent(self, event):
        super().showEvent(event)
        supported = acrylic_supported()
        self._available = supported and transparency_allowed()
        enabled = self._available and bool(config_manager.get("UI_GLASS_EFFECT", True))
        if supported:
            applied = self._set_acrylic(enabled)
            if enabled:
                self._available = applied
        self._blur = enabled and self._available
        self._refresh_surface()

    def _set_acrylic(self, enabled):
        return set_window_acrylic(int(self.winId()), enabled)

    def _refresh_surface(self):
        sync_panel_material(self, blur=self._blur, available=self._available)
        self.update()


class _RingPopup(_RingWindow):
    def __init__(self, parent, flags):
        super().__init__(parent, flags)
        self.setObjectName("ringPopup")
        self._slide = QPropertyAnimation(self, b"pos", self)
        self._slide.setDuration(135)
        self._slide.setEasingCurve(QEasingCurve.Type.OutCubic)

    def show_at(self, target, switching):
        # 只在同侧条目之间滑动。首次显示、公告展开和刷新不能从旧位置飞过来。
        if switching and self.isVisible() and target.x() == self.x() and target != self.pos():
            self._slide.stop()
            self._slide.setStartValue(self.pos())
            self._slide.setEndValue(target)
            self._slide.start()
        elif self._slide.state() != QPropertyAnimation.State.Running or target != self._slide.endValue():
            self._slide.stop()
            self.move(target)
        self.show()

    def hideEvent(self, event):
        self._slide.stop()
        super().hideEvent(event)

    def paintEvent(self, event):
        painter = QPainter(self)
        paint_panel_surface(
            painter, QRectF(self.rect()), blur=self._blur,
            basic_transparency=self.property("basicPanelTransparency"),
        )
        painter.end()

    def style_card(self, style):
        # 总览外框只负责布局，让面板背景和内部的额度卡分别绘制。
        theme = current_theme()
        self.setStyleSheet(style + f"""
            QFrame#ringPopup QFrame#overviewCard {{ background: transparent; border: 0; }}
            QFrame#ringPopup QLabel#overviewReset {{ color: {theme.subtext}; font-size: 12px; }}
            QFrame#ringPopup QLabel#overviewValue {{ font-size: 18px; }}
            QFrame#ringPopup QProgressBar, QFrame#ringPopup QProgressBar::chunk {{ border-radius: 2px; }}
        """)


class LightRingWidget(_RingWindow):
    provider_selected = Signal(str)
    settings_requested = Signal()
    refresh_requested = Signal()
    quit_requested = Signal()
    auto_refresh_requested = Signal()
    auto_refresh_stopped = Signal()

    def __init__(self, parent=None):
        flags = (Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint
                 | Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowDoesNotAcceptFocus
                 | Qt.WindowType.NoDropShadowWindowHint)
        super().__init__(parent, flags)
        self._outline = QPainterPath()
        self._outline_side = None
        self._backdrop = None
        bind_text(self, "轻底细环", method="setWindowTitle")
        self.items = {}
        self._entry_providers = {}
        self._labels = {}
        self._snapshots = {}
        self._hovered = ""
        self._dragging = False
        self._gesture = ""
        self._drag_origin = None
        self._drag_clock = QElapsedTimer()
        self._position_loaded = False
        saved_width = state.load_dict(config_manager.PANEL_LAYOUT_PATH).get("light_ring_width")
        self._rail_width = (saved_width if type(saved_width) is int and _MIN_RAIL_WIDTH <= saved_width <= _MAX_RAIL_WIDTH
                            else _DEFAULT_RAIL_WIDTH)
        self._wheel_delta = 0
        self._reset_payload = None
        self._reset_enabled = False
        self._row_animations = {}
        self._drag_entry = ""
        self._drag_item_offset = 31
        self.setFixedSize(58, 94)
        root = self._root_layout = QVBoxLayout(self)
        root.setContentsMargins(1, 8, 1, 8)
        self.scroll = QScrollArea()
        self.scroll.installEventFilter(self)
        self.scroll.viewport().installEventFilter(self)
        self.scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll.setWidgetResizable(True)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.scroll.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.content = QWidget()
        self.content.installEventFilter(self)
        self.rows = QVBoxLayout(self.content)
        self.rows.setContentsMargins(3, 0, 3, 0)
        self.rows.setSpacing(8)
        self.scroll.setWidget(self.content)
        root.addWidget(self.scroll)
        self.popup = _RingPopup(self, flags)
        popup_layout = QVBoxLayout(self.popup)
        popup_layout.setContentsMargins(0, 0, 0, 0)
        self.details = ProviderOverview(self.popup, compact=True)
        self.details.hide()
        self._leave_timer = QTimer(self)
        self._leave_timer.setSingleShot(True)
        self._leave_timer.timeout.connect(self._hide_details_if_outside)
        self._width_save_timer = QTimer(self)
        self._width_save_timer.setSingleShot(True)
        self._width_save_timer.setInterval(400)
        self._width_save_timer.timeout.connect(self._save_width)
        self._timer = QTimer(self)
        self._timer.setInterval(60_000)
        self._timer.timeout.connect(self.auto_refresh_requested)
        self._snap_animation = QPropertyAnimation(self, b"pos", self)
        self._snap_animation.setDuration(180)
        self._snap_animation.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._snap_animation.finished.connect(self._finish_snap)
        self._drag_glow = QVariantAnimation(self)
        self._drag_glow.setStartValue(0.0)
        self._drag_glow.setEndValue(1.0)
        self._drag_glow.setDuration(120)
        self._drag_glow.setEasingCurve(QEasingCurve.Type.InOutSine)
        self._drag_glow.valueChanged.connect(lambda _: self.update())
        theme_controller().changed.connect(self.refresh_theme)
        controller = language_controller()
        if controller is not None:
            controller.changed.connect(self.refresh_theme)
        self.refresh_theme()

    def selected_providers(self):
        return [key for key in self.items if not key.startswith("profile:")]

    def selected_sources(self):
        return list(self.items)

    def set_sources(self, provider_ids, *, providers=None, labels=None):
        if self._dragging:
            # 定时刷新不能在排序过程中重建被鼠标抓住的条目。
            return
        entries = {key: (providers or {}).get(key, key) for key in provider_ids}
        ids = list(dict.fromkeys(key for key in provider_ids if entries[key] in PROVIDERS))
        saved = state.load_dict(config_manager.PANEL_LAYOUT_PATH).get("light_ring_order", [])
        if isinstance(saved, list):
            ids = list(dict.fromkeys([key for key in saved if isinstance(key, str) and key in ids] + ids))
        names = {key: (labels or {}).get(key, "") for key in ids}
        if ids == self.selected_sources() and entries == self._entry_providers and names == self._labels:
            return
        self._entry_providers = entries
        self._labels = names
        self.popup.hide()
        self._hovered = ""
        for animation in self._row_animations.values():
            animation.stop()
            animation.deleteLater()
        self._row_animations.clear()
        for item in self.items.values():
            self.rows.removeWidget(item)
            item.deleteLater()
        self.items = {}
        for pid in ids:
            item = _RingItem(self, entries[pid], pid, names[pid])
            item.installEventFilter(self)
            self.items[pid] = item
            self.rows.addWidget(item)
        self._resize_to_content()
        if self.isVisible():
            self.auto_refresh_requested.emit()

    def set_data(self, snapshots):
        self._snapshots = {pid: snapshots.get(pid) for pid in self.items}
        for pid, item in self.items.items():
            item.set_data(self._snapshots[pid])
        self._resize_to_content()
        if self.popup.isVisible() and self._hovered in self.items:
            self.show_details(self._hovered)

    def _resize_to_content(self):
        if hasattr(self, "_snap_animation") and self._snap_animation.state() == QPropertyAnimation.State.Running:
            return
        # 单个平台的长金额或积分不能撑宽用户选择的宽度。
        width = self._rail_width
        area = self.screen().availableGeometry()
        right = self.x() + self.width()
        anchored_right = self._position_loaded and abs(right - (area.right() + 1)) <= 2
        # 扩宽时自由位置可能被工作区约束到边缘；先按最终位置留出肩部空间。
        target_x = area.right() + 1 - width if anchored_right else max(
            area.left(), min(self.x(), area.right() + 1 - width))
        if not self._position_loaded:
            side = "right"
        elif target_x <= area.left() + 1:
            side = "left"
        elif target_x + width >= area.right():
            side = "right"
        else:
            side = ""
        margin = 22 if side else 8
        # 内容避开屏幕内侧的阴影，窄栏中也不能盖住边缘或截断文字。
        self._root_layout.setContentsMargins(3 if side == "right" else 1, margin,
                                             3 if side == "left" else 1, margin)
        row_margin = 0 if width < _DEFAULT_RAIL_WIDTH else 3
        self.rows.setContentsMargins(row_margin, 0, row_margin, 0)
        self.content.setMinimumHeight(max(1, len(self.items) * 70 - 8))
        self.setFixedSize(width, min(self.content.minimumHeight() + margin * 2, max(96, area.height() - 32)))
        if anchored_right:
            self.move(area.right() + 1 - self.width(), self.y())
        if self._position_loaded:
            self._clamp_position()

    def _clamp_position(self, snap=False, animate=False):
        area = self.screen().availableGeometry()
        x = max(area.left(), min(self.x(), area.right() + 1 - self.width()))
        y = max(area.top(), min(self.y(), area.bottom() + 1 - self.height()))
        if snap:
            if x - area.left() <= 20:
                x = area.left()
            elif area.right() + 1 - x - self.width() <= 20:
                x = area.right() + 1 - self.width()
        target = QPoint(x, y)
        if animate and target != self.pos():
            self._snap_animation.stop()
            self._snap_animation.setStartValue(self.pos())
            self._snap_animation.setEndValue(target)
            self._snap_animation.start()
        else:
            self.move(target)

    def _edge_side(self):
        if not self._position_loaded:
            return "right"
        area = self.screen().availableGeometry()
        if abs(self.x() - area.left()) <= 1:
            return "left"
        if abs(self.x() + self.width() - area.right() - 1) <= 1:
            return "right"
        return ""

    def showEvent(self, event):
        if not self._position_loaded:
            position = state.load_dict(config_manager.PANEL_LAYOUT_PATH).get("light_ring_position")
            if (isinstance(position, list) and len(position) == 2
                    and all(isinstance(value, int) for value in position)):
                self.move(*position)
            else:
                area = self.screen().availableGeometry()
                self.move(area.right() + 1 - self.width(), area.center().y() - self.height() // 2)
            self._position_loaded = True
        self._resize_to_content()
        self._clamp_position()
        self._sync_outline()
        super().showEvent(event)
        self._timer.start()
        # 信号接好、窗口完成显示后再启动采集，悬停只读取缓存。
        QTimer.singleShot(0, self._request_refresh)

    def _request_refresh(self):
        if self.isVisible():
            self.auto_refresh_requested.emit()

    def hideEvent(self, event):
        self._drag_glow.stop()
        self._drag_glow.setCurrentTime(0)
        if self._width_save_timer.isActive():
            self._width_save_timer.stop()
            self._save_width()
        self.popup.hide()
        self._timer.stop()
        self._snap_animation.stop()
        self._leave_timer.stop()
        self.auto_refresh_stopped.emit()
        super().hideEvent(event)

    def eventFilter(self, watched, event):
        if event.type() == QEvent.Type.Wheel and self._resize_with_wheel(event):
            return True
        return super().eventFilter(watched, event)

    def wheelEvent(self, event):
        if not self._resize_with_wheel(event):
            super().wheelEvent(event)

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            # 留白和条目间隙也可移动窗口，避免用户只能抓住狭窄的图标区域。
            self.start_drag(event.globalPosition().toPoint())
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        if event.buttons() & Qt.MouseButton.LeftButton and self._drag_origin is not None:
            self.move_drag(event.globalPosition().toPoint())
            event.accept()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.finish_drag()
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def _resize_with_wheel(self, event):
        if not event.modifiers() & Qt.KeyboardModifier.ControlModifier:
            self._wheel_delta = 0
            return False
        event.accept()
        if self._dragging:
            return True
        # 累积高精度滚轮的小步长；普通滚轮事件仍交给滚动区处理。
        delta = event.angleDelta().y() or event.pixelDelta().y() * 8
        self._wheel_delta += delta
        steps = int(self._wheel_delta / 120)
        self._wheel_delta -= steps * 120
        width = max(_MIN_RAIL_WIDTH, min(_MAX_RAIL_WIDTH, self._rail_width + steps * 2))
        if width == self._rail_width:
            return True
        if self._snap_animation.state() == QPropertyAnimation.State.Running:
            self._snap_animation.stop()
            self._clamp_position(snap=True)
        self._rail_width = width
        self._resize_to_content()
        self._width_save_timer.start()
        if self.popup.isVisible() and self._hovered in self.items:
            self.show_details(self._hovered)
        return True

    def _save_width(self):
        values = {"light_ring_width": self._rail_width}
        if self._position_loaded:
            # 右侧贴边会随宽度改变横坐标，必须与宽度一起保存以便重启后仍贴边。
            values["light_ring_position"] = [self.x(), self.y()]
        try:
            state.merge_dict(config_manager.PANEL_LAYOUT_PATH, values)
        except OSError:
            config_manager.logger().warning("Light ring width could not be saved")

    def start_drag(self, point, entry_id=""):
        self._snap_animation.stop()
        self._drag_clock.start()
        self._drag_origin = point
        self._window_origin = self.pos()
        self._dragging = False
        self._gesture = ""
        self._drag_entry = entry_id
        item = self.items.get(entry_id)
        self._drag_item_offset = point.y() - item.mapToGlobal(QPoint()).y() if item is not None else 31

    def move_drag(self, point):
        if self._drag_origin is None:
            return
        delta = point - self._drag_origin
        if not self._dragging and delta.manhattanLength() < QApplication.startDragDistance():
            return
        if not self._dragging:
            self._drag_glow.setDirection(QVariantAnimation.Direction.Forward)
            self._drag_glow.start()
        self._dragging = True
        self._gesture = "move"
        self.popup.hide()
        self.move(self._window_origin + delta)

    def finish_drag(self):
        dragged = self._dragging
        gesture = self._gesture
        self._drag_origin = None
        self._dragging = False
        self._gesture = ""
        if dragged:
            if self._drag_glow.currentTime():
                self._drag_glow.setDirection(QVariantAnimation.Direction.Backward)
                self._drag_glow.start()
            else:
                self._drag_glow.stop()
            if gesture == "reorder":
                item = self.items.get(self._drag_entry)
                if item is not None:
                    self._animate_row(self._drag_entry, item.pos(), QPoint(item.x(), list(self.items).index(self._drag_entry) * 70))
                try:
                    state.merge_dict(config_manager.PANEL_LAYOUT_PATH, {"light_ring_order": self.selected_sources()})
                except OSError:
                    config_manager.logger().warning("Light ring order could not be saved")
            else:
                self._clamp_position(snap=True, animate=True)
                if self._snap_animation.state() != QPropertyAnimation.State.Running:
                    self._finish_snap()
        return dragged

    def _finish_snap(self):
        self._resize_to_content()
        self.save_position()
        self.update()

    def reorder_at(self, entry_id, point):
        if entry_id not in self.items:
            return
        self._dragging = True
        self._gesture = "reorder"
        self._drag_entry = entry_id
        self.popup.hide()
        others = [key for key in self.items if key != entry_id]
        y = point.y() - self.content.mapToGlobal(QPoint()).y() - self._drag_item_offset
        index = max(0, min(len(others), round(y / 70)))
        order = others[:index] + [entry_id] + others[index:]
        if order != list(self.items):
            previous = {key: item.pos() for key, item in self.items.items()}
            for animation in self._row_animations.values():
                animation.stop()
                animation.deleteLater()
            self._row_animations.clear()
            self.rows.insertWidget(index, self.items[entry_id])
            self.items = {key: self.items[key] for key in order}
            self.rows.activate()
            # 邻项从当前位置平滑让位，被拖动的条目则直接跟随鼠标。
            for key in others:
                self._animate_row(key, previous[key], self.items[key].pos())
        dragged = self.items[entry_id]
        dragged.move(dragged.x(), max(0, min(y, max(0, self.content.height() - dragged.height()))))
        dragged.raise_()

    def _animate_row(self, key, start, target):
        previous = self._row_animations.pop(key, None)
        if previous is not None:
            previous.stop()
            previous.deleteLater()
        if start == target:
            return
        animation = QPropertyAnimation(self.items[key], b"pos", self)
        animation.setDuration(160)
        animation.setEasingCurve(QEasingCurve.Type.OutCubic)
        animation.setStartValue(start)
        animation.setEndValue(target)
        self.items[key].move(start)
        self._row_animations[key] = animation
        animation.finished.connect(lambda: self._finish_row_animation(key, animation))
        animation.start()

    def _finish_row_animation(self, key, animation):
        if self._row_animations.get(key) is animation:
            self._row_animations.pop(key, None)
        animation.deleteLater()

    def set_reset_news(self, payload, *, enabled):
        self._reset_payload = payload
        self._reset_enabled = enabled
        if self.popup.isVisible() and self._hovered in self.items:
            self.show_details(self._hovered)

    def save_position(self):
        if not self._position_loaded:
            return
        try:
            state.merge_dict(config_manager.PANEL_LAYOUT_PATH, {"light_ring_position": [self.x(), self.y()]})
        except OSError:
            config_manager.logger().warning("Light ring position could not be saved")

    def show_details(self, provider_id):
        if self._dragging or provider_id not in self.items or not self.isVisible():
            return
        switching = self._hovered != provider_id
        self._hovered = provider_id
        self._leave_timer.stop()
        layout = self.popup.layout()
        while layout.count():
            previous = layout.takeAt(0).widget()
            previous.hide()
            self.details.cards_layout.insertWidget(1, previous)
        self.details.set_data({provider_id: self._snapshots.get(provider_id)},
                              providers=self._entry_providers, labels=self._labels)
        card = self.details.cards[provider_id]
        for button in card.findChildren(QPushButton):
            button.hide()
        if self._entry_providers.get(provider_id, provider_id) == "codex":
            self._update_reset_news(card)
        # 只借用总览卡片的展示和格式化，不把总览滚动区及其留白带进悬停窗口。
        self.details.cards_layout.removeWidget(card)
        layout.addWidget(card)
        card.show()
        card.setFixedWidth(330)
        card.ensurePolished()
        card.layout().invalidate()
        # 按固定宽度下的换行高度收紧窗口，不能沿用总览滚动区的最小高度或留白。
        content_height = max(card.minimumSizeHint().height(),
                             card.heightForWidth(330) if card.hasHeightForWidth() else card.sizeHint().height())
        height = min(content_height, self.screen().availableGeometry().height() - 24)
        self.popup.setFixedSize(330, height)
        area = self.screen().availableGeometry()
        x = self.x() - self.popup.width() - 12
        if x < area.left():
            x = self.x() + self.width() + 12
        point = self.items[provider_id].mapToGlobal(QPoint(0, 0))
        y = max(area.top(), min(point.y(), area.bottom() + 1 - self.popup.height()))
        target = QPoint(max(area.left(), min(x, area.right() + 1 - self.popup.width())), y)
        self.popup.show_at(target, switching)
        self.schedule_details_hide()

    def _update_reset_news(self, card):
        button = card.findChild(QToolButton, "resetNewsButton")
        footer = card.findChild(QLabel, "publicResetNews")
        forecast = card.findChild(QLabel, "publicResetTime")
        if button is None:
            button = bind_text(QToolButton(card), "公告")
            button.setObjectName("resetNewsButton")
            button.setCursor(Qt.CursorShape.PointingHandCursor)
            button.setCheckable(True)
            button.clicked.connect(lambda: self.show_details(self._hovered))
            card.layout().itemAt(0).layout().addWidget(button)
            forecast = QLabel(card)
            forecast.setObjectName("publicResetTime")
            forecast.setWordWrap(True)
            forecast.setTextFormat(Qt.TextFormat.PlainText)
            card.layout().addWidget(forecast)
            footer = QLabel(card)
            footer.setObjectName("publicResetNews")
            footer.setWordWrap(True)
            footer.setOpenExternalLinks(True)
            card.layout().addWidget(footer)
        # 新一轮悬停只显示额度和有效预告，历史、来源与说明按需展开。
        if not self.popup.isVisible() or not self._reset_enabled:
            button.setChecked(False)
        button.setVisible(self._reset_enabled)
        footer.setVisible(button.isChecked())
        try:
            news = reset_news(self._reset_payload) if self._reset_enabled and self._reset_payload else None
        except (TypeError, ValueError, AttributeError):
            news = None
        lines = news["lines"] if news else ["公开重置动态暂不可用"]
        theme = current_theme()
        color = theme.accent_text
        button.setStyleSheet(f"color: {color}; background: transparent; border: 0; padding: 0 3px; min-height: 20px;")
        button.setToolTip("\n".join(tr(line) for line in lines))
        upcoming = news["upcoming"] if news else []
        forecast.setText("\n".join(f"{tr(label)}   {time}" for label, time in upcoming))
        forecast.setStyleSheet(f"font-size: 12px; font-weight: 600; color: {color};")
        forecast.setVisible(bool(upcoming))
        # 展开来源后保留预告行，只追加倒计时，避免把同一个窗口再列一次。
        text = "".join(escape(tr(line)) + "<br>" for line in (lines[2:] if upcoming else lines))
        links = f'<a style="color:{color}" href="https://tibo.cc/">TIBO</a> · <a style="color:{color}" href="https://codex-resets.com/">Codex Resets</a>'
        if news and news["source_url"]:
            links += f' · <a style="color:{color}" href="' + escape(news["source_url"], quote=True) + '">' + escape(tr("原公告")) + '</a>'
        footer.setText(text + links + "<br>" + escape(tr("社区动态，不代表个人额度到账")))
        footer.setStyleSheet(f"font-size: 11px; color: {theme.subtext};")

    def schedule_details_hide(self):
        self._leave_timer.start(600)

    def _hide_details_if_outside(self):
        cursor = QCursor.pos()
        if self.geometry().contains(cursor) or (self.popup.isVisible() and self.popup.geometry().contains(cursor)):
            self._leave_timer.start(600)
        else:
            self.popup.hide()

    def refresh_theme(self, *_args):
        self.scroll.setStyleSheet("QScrollArea { background: transparent; border: 0; } QScrollArea > QWidget > QWidget { background: transparent; }")
        self.details.refresh_theme()
        self.popup.style_card(self.details.styleSheet())
        for item in self.items.values():
            item.refresh_theme()
            item.set_data(self._snapshots.get(item.entry_id))
        self._resize_to_content()
        if self.popup.isVisible() and self._hovered in self.items:
            self.show_details(self._hovered)
        self.update()

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self._sync_outline()

    def moveEvent(self, event):
        super().moveEvent(event)
        # 拖动和吸附动画中只在切换贴边状态时重建轮廓。
        if self._outline_side != self._edge_side():
            self._sync_outline()

    def _set_acrylic(self, enabled):
        if not enabled:
            return False
        if self._backdrop is None:
            self._backdrop = CompactBackdrop(self)
        return self._backdrop.show_behind(self, self._backdrop_rect())

    def _backdrop_rect(self):
        if self._outline_side:
            left, right = (1, 3) if self._outline_side == "left" else (3, 1)
            return self.rect().adjusted(left, 15, -right, -15)
        return self.rect().adjusted(4, 4, -4, -4)

    def _sync_outline(self):
        side = self._edge_side()
        self._outline_side = side
        path = QPainterPath()
        if side:
            # 上下凹弧与屏幕边缘相接；离开边缘后不保留伸出的肩部。
            width, height, shoulder, radius, inset = self.width(), self.height(), 14, 20, 2
            path.moveTo(width, 0)
            path.quadTo(width, shoulder, width - shoulder, shoulder)
            path.lineTo(radius + inset, shoulder)
            # 直边内移，为窗口内保留阴影空间；原来画在 x=0 时外侧阴影会被窗口裁掉。
            path.quadTo(inset, shoulder, inset, shoulder + radius)
            path.lineTo(inset, height - shoulder - radius)
            path.quadTo(inset, height - shoulder, radius + inset, height - shoulder)
            path.lineTo(width - shoulder, height - shoulder)
            path.quadTo(width, height - shoulder, width, height)
            path.closeSubpath()
            if side == "left":
                path = QTransform().translate(width, 0).scale(-1, 1).map(path)
        else:
            path.addRoundedRect(QRectF(self.rect()).adjusted(2, 2, -2, -2), 20, 20)
        self._outline = path
        if self._backdrop is not None:
            self._backdrop.place(self, self._backdrop_rect())
        self.update()

    def paintEvent(self, event):
        painter = QPainter(self)
        theme = current_theme()
        paint_compact_glass(
            painter, self._outline, theme, blur=self._blur,
            basic_transparency=self.property("basicPanelTransparency"),
        )
        if self._drag_glow.currentValue():
            rim = QColor(theme.accent_text)
            rim.setAlpha(round(self._drag_glow.currentValue() * 175))
            painter.strokePath(self._outline, QPen(rim, 1.5))

    def contextMenuEvent(self, event):
        menu = QMenu(self)
        for title, signal in (("刷新", self.refresh_requested), ("设置", self.settings_requested), ("退出", self.quit_requested)):
            action = bind_text(QAction(menu), title)
            action.triggered.connect(signal.emit)
            menu.addAction(action)
        menu.exec(event.globalPos())

    def closeEvent(self, event):
        self._snap_animation.stop()
        self._clamp_position(snap=True)
        self.save_position()
        self.popup.hide()
        self._timer.stop()
        self._snap_animation.stop()
        self._leave_timer.stop()
        super().closeEvent(event)
