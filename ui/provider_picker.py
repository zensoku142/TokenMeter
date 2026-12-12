"""Searchable, branded provider selection shared by the panel and settings."""

from __future__ import annotations

from math import cos, pi, sin

from PySide6.QtCore import (
    QEasingCurve,
    QEvent,
    QPoint,
    QPointF,
    QPropertyAnimation,
    QRectF,
    QSize,
    Qt,
    QTimer,
    QVariantAnimation,
    Signal,
)
from PySide6.QtGui import (
    QColor,
    QGuiApplication,
    QIcon,
    QLinearGradient,
    QPainter,
    QPen,
    QPolygonF,
)
from PySide6.QtWidgets import (
    QAbstractItemView,
    QButtonGroup,
    QComboBox,
    QFrame,
    QGraphicsOpacityEffect,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListView,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QStyle,
    QStyledItemDelegate,
    QToolButton,
    QToolTip,
    QVBoxLayout,
    QWidget,
)

from api.providers import PROVIDERS, configured_provider_ids
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG, SECRET_KEYS, connection_id
from ui.i18n import bind_text, language_controller, tr
from ui.provider_branding import (
    provider_icon,
    provider_search_terms,
    provider_short_name,
)
from ui.qt_theme import current_theme, theme_controller

_DEFAULT_PINS = ("codex", "claude", "cursor")


def pinned_provider_ids(layout: dict | None = None) -> list[str]:
    if layout is None:
        layout = config_manager.load_panel_layout_state()
    values = layout.get("pinned_providers", _DEFAULT_PINS)
    if not isinstance(values, (list, tuple)):
        values = _DEFAULT_PINS
    disabled = config_manager.get("DISABLED_PROVIDER_IDS", [])
    ids = (connection_id(value) for value in values if isinstance(value, str))
    return list(dict.fromkeys(pid for pid in ids if pid in PROVIDERS and pid not in disabled))


class _ProviderCardDelegate(QStyledItemDelegate):
    hovered_pin: str | None = None
    pressed_pin: str | None = None

    @staticmethod
    def pin_rect(rect):
        # 绘制和命中检测共用 40px 热区，避免误点到平台切换。
        return QRectF(rect.right() - 45, rect.center().y() - 20, 40, 40)

    def paint(self, painter, option, index) -> None:
        provider_id, connected, pinned = index.data(Qt.ItemDataRole.UserRole)
        tokens = current_theme()
        selected = bool(option.state & QStyle.StateFlag.State_Selected)
        hovered = bool(option.state & QStyle.StateFlag.State_MouseOver)
        rect = QRectF(option.rect).adjusted(4, 4, -4, -4)
        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        border = QColor(tokens.accent_text if selected else tokens.card_border)
        painter.setPen(QPen(border, 1))
        painter.setBrush(QColor(tokens.accent_soft if selected else tokens.glass_fill_hover if hovered else tokens.chip_fill))
        painter.drawRoundedRect(rect, 12, 12)
        icon_rect = rect.adjusted(12, (rect.height() - 26) / 2, 0, 0).toRect()
        icon_rect.setSize(QSize(26, 26))
        provider_icon(provider_id, 26).paint(painter, icon_rect)
        # 收藏采用矢量星形；品牌标记始终来自独立的品牌 SVG 资产。
        star_rect = self.pin_rect(option.rect)
        hovered_pin = self.hovered_pin == provider_id
        pressed_pin = hovered_pin and self.pressed_pin == provider_id
        if hovered_pin:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(tokens.accent if pressed_pin else tokens.glass_fill_active))
            painter.drawEllipse(star_rect.adjusted(4, 4, -4, -4))
        center = star_rect.center()
        points = QPolygonF([
            QPointF(center.x() + (7 if n % 2 == 0 else 3.1) * cos(-pi / 2 + n * pi / 5),
                    center.y() + (7 if n % 2 == 0 else 3.1) * sin(-pi / 2 + n * pi / 5))
            for n in range(10)
        ])
        star_color = QColor(tokens.on_accent if pressed_pin else tokens.accent_text if pinned or hovered_pin else tokens.muted)
        painter.setPen(QPen(star_color, 1.4))
        painter.setBrush(star_color if pinned else Qt.BrushStyle.NoBrush)
        painter.drawPolygon(points)
        font = option.font
        font.setPixelSize(14)
        font.setBold(True)
        painter.setFont(font)
        painter.setPen(QColor(tokens.value))
        text = rect.adjusted(49, 10, -43, -10)
        name = painter.fontMetrics().elidedText(provider_short_name(provider_id), Qt.TextElideMode.ElideRight, int(text.width()))
        painter.drawText(text, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop, name)
        label = index.data(Qt.ItemDataRole.StatusTipRole) or tr("已配置" if connected else "未配置")
        font.setPixelSize(11)
        font.setBold(False)
        painter.setFont(font)
        painter.setPen(QColor(tokens.success if connected else tokens.accent_text))
        painter.drawText(text, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignBottom, label)
        painter.restore()


class _ProviderPopup(QFrame):
    closed = Signal()

    def hideEvent(self, event) -> None:
        super().hideEvent(event)
        self.closed.emit()


class ProviderPicker(QComboBox):
    """Keep the existing combo data/signals while replacing its long native menu."""

    pins_changed = Signal()
    configuration_changed = Signal(str, bool)
    connection_requested = Signal(str)

    def __init__(self, parent: QWidget | None = None, *, quick=False):
        super().__init__(parent)
        self._quick = quick
        self._popup_open = False
        self._configured: set[str] = set()
        self._disabled: set[str] = set()
        self.remove_buttons: dict[str, QToolButton] = {}
        self._pins: list[str] = []
        self._filter = "all"
        self.popup_anchor: QWidget = self
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setMinimumHeight(28)
        self.popup = _ProviderPopup(self, Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint)
        self.popup.setObjectName("providerPickerPopup")
        self.popup.closed.connect(self._popup_closed)
        layout = QVBoxLayout(self.popup)
        layout.setContentsMargins(16, 14, 16, 12)
        layout.setSpacing(10)
        title_row = QHBoxLayout()
        title = bind_text(QLabel(), "切换 AI 平台" if quick else "管理连接")
        title.setObjectName("providerPickerTitle")
        title_row.addWidget(title)
        title_row.addStretch()
        self.count_label = QLabel()
        self.count_label.setObjectName("providerPickerCount")
        title_row.addWidget(self.count_label)
        layout.addLayout(title_row)
        self.search = QLineEdit()
        self.search.setObjectName("providerPickerSearch")
        self.search.setClearButtonEnabled(True)
        bind_text(self.search, "搜索平台名称，如 Claude、Cursor", method="setPlaceholderText")
        bind_text(self.search, "搜索 AI 平台", method="setAccessibleName")
        self.search.textChanged.connect(self._populate)
        layout.addWidget(self.search)
        tabs = QFrame()
        tabs.setObjectName("providerFilters")
        filters = QHBoxLayout(tabs)
        filters.setContentsMargins(3, 3, 3, 3)
        filters.setSpacing(2)
        self.filter_buttons: dict[str, QToolButton] = {}
        group = QButtonGroup(self)
        group.setExclusive(True)
        for key, label in (("all", "全部平台"), ("configured", "已配置"), ("pinned", "常用平台")):
            button = bind_text(QToolButton(), label)
            button.setCheckable(True)
            button.setObjectName("providerPickerFilter")
            button.setFixedHeight(26)
            button.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
            button.setCursor(Qt.CursorShape.PointingHandCursor)
            button.clicked.connect(lambda _checked=False, selected=key: self._set_filter(selected))
            group.addButton(button)
            filters.addWidget(button, 1)
            self.filter_buttons[key] = button
        layout.addWidget(tabs)
        self.grid = QListWidget()
        self.grid.setObjectName("providerPickerGrid")
        self.grid.setViewMode(QListView.ViewMode.IconMode)
        self.grid.setFlow(QListView.Flow.LeftToRight)
        self.grid.setWrapping(True)
        self.grid.setResizeMode(QListView.ResizeMode.Adjust)
        self.grid.setMovement(QListView.Movement.Static)
        self.grid.setSelectionMode(QAbstractItemView.SelectionMode.SingleSelection)
        self.grid.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.grid.setVerticalScrollMode(QAbstractItemView.ScrollMode.ScrollPerPixel)
        self.grid.setMouseTracking(True)
        # 保留具体委托类型；Qt 的 itemDelegate() 只声明基类，无法描述自定义收藏状态。
        self._card_delegate = _ProviderCardDelegate(self.grid)
        self.grid.setItemDelegate(self._card_delegate)
        bind_text(self.grid, "AI 平台列表", method="setAccessibleName")
        self.grid.itemClicked.connect(self._activate_item)
        self.grid.itemActivated.connect(self._activate_item)
        self._grid_viewport = self.grid.viewport()
        self.search.installEventFilter(self)
        self.grid.installEventFilter(self)
        self._grid_viewport.installEventFilter(self)
        self.grid.verticalScrollBar().valueChanged.connect(self._position_remove_buttons)
        layout.addWidget(self.grid, 1)
        self.empty_label = bind_text(QLabel(), "没有匹配的平台，试试其他名称或查看全部平台")
        self.empty_label.setWordWrap(True)
        self.empty_label.setObjectName("providerPickerEmpty")
        self.empty_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        layout.addWidget(self.empty_label)
        self.hint = QLabel()
        self.hint.setWordWrap(True)
        self.hint.setObjectName("providerPickerHint")
        footer = QHBoxLayout()
        footer.addWidget(self.hint, 1)
        if quick:
            manage = bind_text(QPushButton(), "管理连接")
            manage.setObjectName("manageConnection")
            manage.setCursor(Qt.CursorShape.PointingHandCursor)
            manage.clicked.connect(self._manage_connection)
            footer.addWidget(manage)
        layout.addLayout(footer)
        self.currentIndexChanged.connect(self._selection_changed)
        theme_controller().changed.connect(self.refresh_theme)
        controller = language_controller()
        if controller is not None:
            controller.changed.connect(self.refresh_language)
        self.refresh_theme()

    def _selection_changed(self, *_args) -> None:
        self.setToolTip(str(self.currentText()))
        self.update()

    def _set_filter(self, selected: str) -> None:
        self._filter = selected
        self.filter_buttons[selected].setChecked(True)
        self._populate()

    def _populate(self, *_args) -> None:
        self._card_delegate.hovered_pin = None
        self._card_delegate.pressed_pin = None
        self._grid_viewport.unsetCursor()
        query = self.search.text().strip().casefold()
        if query and self._filter != "all":
            # 搜索面向所有可接入平台，不能因默认的已配置筛选而隐藏用户正在找的品牌。
            self._filter = "all"
            self.filter_buttons["all"].setChecked(True)
        for button in self.remove_buttons.values():
            button.hide()
            button.deleteLater()
        self.remove_buttons.clear()
        self.grid.clear()
        indices = list(range(self.count()))
        # 已连接和收藏项优先，顺序稳定；搜索只读内存，不能每次按键探测凭据或网络。
        indices.sort(key=lambda index: (
            str(self.itemData(index)) not in self._configured,
            str(self.itemData(index)) not in self._pins, index,
        ))
        for index in indices:
            provider_id = str(self.itemData(index))
            if provider_id not in PROVIDERS:
                continue
            connected = provider_id in self._configured
            pinned = provider_id in self._pins
            if self._filter == "configured" and not connected or self._filter == "pinned" and not pinned:
                continue
            terms = f"{self.itemText(index)} {provider_id} {provider_search_terms(provider_id)}".casefold()
            if query and not all(word in terms for word in query.split()):
                continue
            item = QListWidgetItem(provider_short_name(provider_id))
            item.setData(Qt.ItemDataRole.UserRole, (provider_id, connected, pinned))
            item.setSizeHint(self.grid.gridSize())
            status = tr("已移除" if provider_id in self._disabled else "已配置" if connected else "添加连接")
            item.setData(Qt.ItemDataRole.StatusTipRole, status)
            item.setData(Qt.ItemDataRole.AccessibleTextRole, f"{self.itemText(index)} · {status}")
            item.setToolTip(f"{self.itemText(index)}\n{tr(PROVIDERS[provider_id].support_description)}")
            if provider_id in self._disabled:
                item.setToolTip(item.toolTip() + "\n" + tr("选择此平台可重新启用监控；已删除的凭据需重新配置。"))
            self.grid.addItem(item)
            if connected and not self._quick:
                button = bind_text(QToolButton(self._grid_viewport), "删除")
                button.setObjectName("providerRemoveButton")
                button.setFixedSize(52, 24)
                button.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
                button.setCursor(Qt.CursorShape.PointingHandCursor)
                button.installEventFilter(self)
                bind_text(button, lambda current=provider_id: tr("删除 {provider} 配置", provider=PROVIDERS[current].name), method="setAccessibleName")
                bind_text(button, "删除配置", method="setToolTip")
                button.clicked.connect(lambda _checked=False, current=provider_id: self._remove_provider(current))
                self.remove_buttons[provider_id] = button
            if provider_id == self.currentData():
                self.grid.setCurrentItem(item)
        if self.grid.currentRow() < 0 and self.grid.count():
            self.grid.setCurrentRow(0)
        self.empty_label.setVisible(self.grid.count() == 0)
        self.grid.setVisible(self.grid.count() > 0)
        bind_text(self.count_label, f"{self.grid.count()} 个平台")
        self.grid.doItemsLayout()
        self._position_remove_buttons()

    def _position_remove_buttons(self, *_args) -> None:
        # 按卡片的实际视口位置摆放独立按钮；滚动或筛选后不能覆盖到另一平台的卡片。
        for row in range(self.grid.count()):
            item = self.grid.item(row)
            button = self.remove_buttons.get(item.data(Qt.ItemDataRole.UserRole)[0])
            if button is not None:
                rect = self.grid.visualItemRect(item)
                button.move(rect.right() - button.width() - 44, rect.bottom() - button.height() - 7)
                button.show()
                button.raise_()

    def _remove_selected(self) -> None:
        item = self.grid.currentItem()
        if item is None or not item.data(Qt.ItemDataRole.UserRole)[1]:
            return
        self._remove_provider(item.data(Qt.ItemDataRole.UserRole)[0])

    def _remove_provider(self, provider_id: str) -> None:
        if provider_id not in self._configured:
            return
        self.hidePopup()
        answer = QMessageBox.question(
            self.window(), tr("删除平台配置"),
            tr("删除 {provider} 的配置并停止监控？本机 CLI 登录和历史记录会保留。", provider=PROVIDERS[provider_id].name),
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        )
        if answer != QMessageBox.StandardButton.Yes:
            return
        captured = config_manager.all_config()
        prefix = provider_id.upper() + "_"
        credential_keys = {
            PROVIDERS[provider_id].credential_key(name) for name in PROVIDERS[provider_id].credential_fields
        } | {key for key in SECRET_KEYS if key.startswith(prefix)}
        # 清除凭据及登录路径，也覆盖旧版凭据字段；计价时段等平台偏好仍可供重新配置时使用。
        values = {key: DEFAULT_CONFIG.get(key, "") for key in credential_keys}
        values["DISABLED_PROVIDER_IDS"] = list(dict.fromkeys([*captured.get("DISABLED_PROVIDER_IDS", []), provider_id]))
        values["BACKGROUND_PROVIDER_IDS"] = [value for value in captured.get("BACKGROUND_PROVIDER_IDS", []) if value != provider_id]
        if captured.get("ACTIVE_PROVIDER") == provider_id:
            remaining = configured_provider_ids({**captured, **values})
            fallback = next((value for value in PROVIDERS if value not in values["DISABLED_PROVIDER_IDS"]), provider_id)
            values["ACTIVE_PROVIDER"] = next(iter(remaining), fallback)
        try:
            config_manager.save_config(values)
        except Exception:
            QMessageBox.warning(self.window(), tr("删除平台配置"), tr("配置删除失败，请检查数据目录后重试。"))
            return
        self.configuration_changed.emit(provider_id, True)
        self.pins_changed.emit()

    def _manage_connection(self) -> None:
        self.hidePopup()
        self.connection_requested.emit(str(self.currentData() or ""))

    def _activate_item(self, item: QListWidgetItem) -> None:
        if not self._popup_open:
            return
        provider_id, connected, pinned = item.data(Qt.ItemDataRole.UserRole)
        if self._quick:
            if not connected:
                # 已移除的平台先沿用原有的重新启用流程，连接表单才允许保存凭据。
                if provider_id in self._disabled:
                    self.select_provider(provider_id)
                    if provider_id in config_manager.get("DISABLED_PROVIDER_IDS", []):
                        return
                self.hidePopup()
                self.connection_requested.emit(provider_id)
                return
            # 只有从主面板「＋」主动添加才固定入口。切换已有标签、查看设置不改变收藏。
            if not pinned and not self.set_pinned(provider_id, True):
                bind_text(self.hint, "常用平台保存失败，请检查数据目录")
                return
        self.select_provider(provider_id)

    def select_provider(self, provider_id: str) -> None:
        index = self.findData(provider_id)
        if index < 0:
            return
        # 先关闭弹层再通知设置页重建表单，避免删除仍持有焦点的弹层子控件。
        self.hidePopup()
        disabled = config_manager.all_config().get("DISABLED_PROVIDER_IDS", [])
        if provider_id in disabled:
            try:
                # 重新启用与选中属于同一次操作；一次保存避免先刷新旧平台、再切到目标平台。
                config_manager.save_config({
                    "DISABLED_PROVIDER_IDS": [value for value in disabled if value != provider_id],
                    "ACTIVE_PROVIDER": provider_id,
                })
            except Exception:
                QMessageBox.warning(self.window(), tr("管理平台"), tr("平台启用失败，请检查数据目录后重试。"))
                return
            self.configuration_changed.emit(provider_id, False)
            self.pins_changed.emit()
        self.setCurrentIndex(index)
        self.activated.emit(index)
        self.textActivated.emit(self.currentText())

    def _toggle_pin(self, item: QListWidgetItem) -> None:
        provider_id = item.data(Qt.ItemDataRole.UserRole)[0]
        if provider_id in config_manager.get("DISABLED_PROVIDER_IDS", []):
            # 删除后的快捷入口保持关闭；收藏不应隐式恢复监控，也不能误报为落盘失败。
            bind_text(self.hint, "请先在全部平台中重新启用此平台。")
            return
        pinned = provider_id not in self._pins
        if not self.set_pinned(provider_id, pinned):
            bind_text(self.hint, "常用平台保存失败，请检查数据目录")
            return
        self._populate()
        bind_text(self.hint, lambda: tr(
            "已收藏 {provider}" if pinned else "已取消收藏 {provider}",
            provider=provider_short_name(provider_id),
        ))

    def set_pinned(self, provider_id: str, pinned: bool) -> bool:
        if provider_id not in PROVIDERS or provider_id in config_manager.get("DISABLED_PROVIDER_IDS", []):
            return False
        state = config_manager.load_panel_layout_state()
        pins = pinned_provider_ids(state)
        # 收藏只写布局。连接页和「＋」可能交替打开，按最新列表设置目标状态，不能盲目反转。
        if pinned and provider_id not in pins:
            pins.insert(0, provider_id)
        elif not pinned and provider_id in pins:
            pins.remove(provider_id)
        config_manager.save_panel_layout_state({**state, "pinned_providers": pins})
        self._pins = pinned_provider_ids()
        if self._pins != pins:
            return False
        self.pins_changed.emit()
        return True

    def eventFilter(self, watched, event) -> bool:
        # Qt 在构造/释放子控件时也会同步发事件，不能回调尚未建立或已销毁的列表。
        if not hasattr(self, "_grid_viewport"):
            return super().eventFilter(watched, event)
        if event.type() == QEvent.Type.FocusIn and watched in self.remove_buttons.values():
            # 独立按钮不是列表索引控件；键盘聚焦时主动滚到所属卡片，避免焦点落在视口外。
            for row in range(self.grid.count()):
                item = self.grid.item(row)
                if self.remove_buttons.get(item.data(Qt.ItemDataRole.UserRole)[0]) is watched:
                    self.grid.setCurrentItem(item)
                    self.grid.scrollToItem(item)
                    break
        if watched is self._grid_viewport and event.type() == QEvent.Type.Resize:
            self.grid.doItemsLayout()
            self._position_remove_buttons()
        if watched is self._grid_viewport and event.type() == QEvent.Type.Leave:
            self._card_delegate.hovered_pin = None
            self._grid_viewport.unsetCursor()
            self._grid_viewport.update()
        if watched is self._grid_viewport and event.type() in (
            QEvent.Type.MouseMove, QEvent.Type.ToolTip,
            QEvent.Type.MouseButtonPress, QEvent.Type.MouseButtonRelease,
        ):
            position = event.pos() if event.type() == QEvent.Type.ToolTip else event.position().toPoint()
            item = self.grid.itemAt(position)
            delegate = self._card_delegate
            over_pin = item is not None and delegate.pin_rect(self.grid.visualItemRect(item)).contains(position)
            provider_id = item.data(Qt.ItemDataRole.UserRole)[0] if over_pin and item is not None else None
            delegate.hovered_pin = provider_id
            self._grid_viewport.setCursor(Qt.CursorShape.PointingHandCursor if item else Qt.CursorShape.ArrowCursor)
            self._grid_viewport.update()
            if event.type() == QEvent.Type.ToolTip and over_pin:
                label = "请先在全部平台中重新启用此平台。" if provider_id in self._disabled else "取消收藏" if provider_id in self._pins else "收藏"
                QToolTip.showText(event.globalPos(), tr(label), self._grid_viewport)
                return True
            if event.type() == QEvent.Type.MouseButtonPress and event.button() == Qt.MouseButton.LeftButton:
                delegate.pressed_pin = provider_id
                if over_pin:
                    return True
            if event.type() == QEvent.Type.MouseButtonRelease and event.button() == Qt.MouseButton.LeftButton:
                pressed_pin = delegate.pressed_pin
                delegate.pressed_pin = None
                # 必须在同一收藏热区按下并松开；拖出按钮时取消，不能误收藏或切换平台。
                if pressed_pin is not None:
                    if pressed_pin == provider_id and item is not None:
                        self._toggle_pin(item)
                    return True
                if over_pin:
                    return True
        if event.type() == QEvent.Type.KeyPress:
            if (watched is self.grid or watched in self.remove_buttons.values()) and event.key() == Qt.Key.Key_Delete:
                self._remove_selected()
                return True
            if event.key() == Qt.Key.Key_Escape:
                self.hidePopup()
                return True
            if watched is self.search and event.key() in (Qt.Key.Key_Down, Qt.Key.Key_Return, Qt.Key.Key_Enter):
                if self.grid.count():
                    self.grid.setCurrentRow(0)
                    if event.key() == Qt.Key.Key_Down:
                        self.grid.setFocus()
                    else:
                        self._activate_item(self.grid.item(0))
                return True
            if watched in (self.grid, self.search) and event.key() == Qt.Key.Key_D and event.modifiers() & Qt.KeyboardModifier.ControlModifier:
                if self.grid.currentItem() is not None:
                    self._toggle_pin(self.grid.currentItem())
                return True
        return super().eventFilter(watched, event)

    def showPopup(self, *, configured_only=False) -> None:
        if self._popup_open:
            self.hidePopup()
            return
        captured_config = config_manager.all_config()
        self._configured = set(configured_provider_ids(captured_config))
        self._disabled = set(captured_config.get("DISABLED_PROVIDER_IDS", []))
        self._pins = pinned_provider_ids()
        bind_text(self.hint, "选择已配置的平台后固定到顶部和细环，点星标取消。" if self._quick
                  else "Enter 切换 · Ctrl+D 收藏 · Esc 关闭")
        self.search.clear()
        anchor = self.popup_anchor
        below = anchor.mapToGlobal(QPoint(0, anchor.height() + 6))
        screen = QGuiApplication.screenAt(below) or anchor.screen()
        available = screen.availableGeometry()
        width = min(500, available.width() - 16)
        columns = 2 if width >= 460 else 1
        self.grid.setGridSize(QSize((width - 44) // columns, 68))
        self._set_filter("configured" if configured_only else "all")
        # 打开时按可见行数定高。搜索和切换筛选时保持锚点与高度，避免键入时弹窗跳动。
        rows = max(1, (self.grid.count() + columns - 1) // columns)
        height = min(536, 188 + rows * self.grid.gridSize().height(), available.height() - 16)
        self.popup.setFixedSize(width, height)
        left = below.x() + anchor.width() - width if self._quick else below.x()
        x = max(available.left() + 8, min(left, available.right() - width - 7))
        y = below.y()
        if y + height > available.bottom() - 8:
            y = max(available.top() + 8, anchor.mapToGlobal(QPoint()).y() - height - 6)
        self.popup.move(x, y)
        self._popup_open = True
        self.popup.show()
        self._position_remove_buttons()
        self.search.setFocus(Qt.FocusReason.PopupFocusReason)
        self.update()

    def hidePopup(self) -> None:
        self.popup.hide()
        self._popup_open = False
        self.update()

    def _popup_closed(self) -> None:
        self._popup_open = False
        self.update()

    def keyPressEvent(self, event) -> None:
        if event.key() in (Qt.Key.Key_Space, Qt.Key.Key_Down, Qt.Key.Key_Return, Qt.Key.Key_Enter):
            self.showPopup()
            event.accept()
        elif event.text() and not event.modifiers() & (Qt.KeyboardModifier.ControlModifier | Qt.KeyboardModifier.AltModifier):
            self.showPopup()
            self.search.setText(event.text())
            event.accept()
        else:
            super().keyPressEvent(event)

    def wheelEvent(self, event) -> None:
        # 浏览设置页时滚轮应滚动页面，不能静默切换当前账号平台。
        event.ignore()

    def paintEvent(self, _event) -> None:
        tokens = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        selected = self._popup_open or self.hasFocus()
        painter.setPen(QPen(QColor(tokens.accent_text if selected else tokens.glass_border), 1))
        painter.setBrush(QColor(tokens.accent_soft if selected else tokens.chip_fill))
        painter.drawRoundedRect(QRectF(self.rect()).adjusted(.5, .5, -.5, -.5), 9, 9)
        provider_id = str(self.currentData() or "")
        provider_icon(provider_id, 20).paint(painter, 9, (self.height() - 20) // 2, 20, 20)
        painter.setPen(QColor(tokens.value))
        text = provider_short_name(provider_id) if provider_id in PROVIDERS else self.currentText()
        painter.drawText(self.rect().adjusted(36, 0, -24, 0), Qt.AlignmentFlag.AlignVCenter,
                         self.fontMetrics().elidedText(text, Qt.TextElideMode.ElideRight, self.width() - 60))
        center = QPointF(self.width() - 13, self.height() / 2)
        painter.setPen(QPen(QColor(tokens.subtext), 1.5))
        painter.drawPolyline(QPolygonF([center + QPointF(-3, -1), center + QPointF(0, 2), center + QPointF(3, -1)]))

    def refresh_theme(self, *_args) -> None:
        tokens = current_theme()
        self.popup.setStyleSheet(f"""
QFrame#providerPickerPopup {{ background: {tokens.glass_tint}; border: 1px solid {tokens.glass_border}; border-radius: 14px; }}
QLabel {{ background: transparent; border: none; color: {tokens.subtext}; }}
QLabel#providerPickerTitle {{ color: {tokens.value}; font-size: 16px; font-weight: 600; }}
QLineEdit#providerPickerSearch {{ background: {tokens.glass_fill}; color: {tokens.text}; border: 1px solid {tokens.card_border}; border-radius: 10px; padding: 8px 10px; }}
QLineEdit#providerPickerSearch:focus {{ border-color: {tokens.accent}; }}
QFrame#providerFilters {{ background: {tokens.glass_fill}; border: 0; border-radius: 11px; }}
QToolButton#providerPickerFilter, QPushButton#manageConnection {{ background: transparent; color: {tokens.subtext}; border: 0; border-radius: 8px; padding: 0 6px; min-height: 26px; }}
QToolButton#providerPickerFilter:checked {{ background: {tokens.chip_active_fill}; color: {tokens.value}; font-weight: 600; }}
QToolButton#providerPickerFilter:hover, QPushButton#manageConnection {{ color: {tokens.accent_text}; }}
QPushButton#manageConnection:hover {{ background: {tokens.glass_fill_hover}; }}
QLabel#providerPickerHint {{ font-size: 11px; }}
QToolButton#providerRemoveButton {{ color: {tokens.subtext}; background: transparent; border: 0; padding: 0; font-size: 11px; min-width: 0; min-height: 0; }}
QToolButton#providerRemoveButton:hover {{ color: {tokens.danger}; background: {tokens.surface}; border-radius: 5px; }}
QToolButton#providerRemoveButton:disabled {{ color: {tokens.subtext}; }}
QToolButton#providerRemoveButton:focus {{ border: 1px solid {tokens.accent}; border-radius: 6px; }}
QListWidget#providerPickerGrid {{ background: transparent; border: none; outline: none; padding: 0; }}
QListWidget#providerPickerGrid::item {{ border: none; }}
""")
        self.grid.viewport().update()
        self.update()

    def refresh_language(self, *_args) -> None:
        if self._popup_open:
            self._populate()
        self.update()


class ProviderShortcuts(QWidget):
    selected = Signal(str)

    def __init__(self, parent=None, *, current_provider: str = ""):
        super().__init__(parent)
        self.setObjectName("providerShortcuts")
        self._layout = QHBoxLayout(self)
        self._layout.setContentsMargins(0, 0, 0, 0)
        self._layout.setSpacing(6)
        self._provider_ids: list[str] = []
        self._current = current_provider
        self._pins: list[str] = []
        self._temporary_positions: dict[str, int] = {}
        self._reorder_button: QPushButton | None = None
        self._reorder_point: QPoint | None = None
        self._drop_slot: int | None = None
        self._scroll_step = 0
        self._reorder_scroll = QTimer(self)
        self._reorder_scroll.setInterval(35)
        self._reorder_scroll.timeout.connect(self._scroll_for_reorder)
        self._selection = QVariantAnimation(self)
        self._selection.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._selection.setDuration(160)
        self._selection.valueChanged.connect(lambda _: self.update())
        self._group = QButtonGroup(self)
        self._group.setExclusive(True)
        self.buttons: dict[str, QPushButton] = {}
        theme_controller().changed.connect(self._render)
        self.refresh()

    def set_current(self, provider_id: str) -> None:
        selected = self.buttons.get(provider_id)
        if provider_id == self._current and (selected is None or selected.isChecked()):
            return
        # 切换临时平台可能重建按钮，先记录位置，不持有旧控件或延迟更新账号数据。
        old = self.buttons.get(self._current)
        start = QRectF(old.geometry()) if old is not None else QRectF()
        if self._selection.state() == QVariantAnimation.State.Running:
            start = self._selection.currentValue()
            self._selection.stop()
        self._current = provider_id
        self._render()
        button = self.buttons.get(provider_id)
        if self.isVisible() and button is not None and not start.isEmpty() and start != button.geometry():
            self._selection.setStartValue(start)
            self._selection.setEndValue(QRectF(button.geometry()))
            self._selection.start()

    def refresh(self, *_args) -> None:
        layout = config_manager.load_panel_layout_state()
        self._pins = pinned_provider_ids(layout)
        self._temporary_positions = self._load_positions(layout)
        self._render()

    @staticmethod
    def _load_positions(layout: dict) -> dict[str, int]:
        positions = layout.get("provider_shortcut_positions")
        if not isinstance(positions, dict):
            return {}
        return {pid: slot for pid, slot in positions.items() if pid in PROVIDERS and type(slot) is int and 0 <= slot < len(PROVIDERS)}

    def _visible_ids(self, pins: list[str], positions: dict[str, int]) -> list[str]:
        provider_ids = pins.copy()
        if self._current in PROVIDERS and self._current not in provider_ids and self._current not in config_manager.get("DISABLED_PROVIDER_IDS", []):
            # 临时显示的当前平台也能排序，单独记位置以免拖动时改变收藏状态。
            provider_ids.insert(positions.get(self._current, 0), self._current)
        return provider_ids

    def _render(self, *_args) -> None:
        # 用量刷新只更新选中态；收藏变化时才重新读文件，主题变化只重新绘制图标。
        provider_ids = self._visible_ids(self._pins, self._temporary_positions)
        if self._provider_ids != provider_ids:
            self._selection.stop()
            self.finish_reorder()
            while self._layout.count():
                item = self._layout.takeAt(0)
                if item is not None and (widget := item.widget()) is not None:
                    if isinstance(widget, QPushButton):
                        self._group.removeButton(widget)
                    widget.hide()
                    widget.deleteLater()
            self.buttons.clear()
            self._provider_ids = provider_ids
            for provider_id in provider_ids:
                # 样窗使用 QPushButton 居中布置图标和文字，左右由同一组内边距控制。
                button = QPushButton()
                button.setObjectName("providerChip")
                button.setCheckable(True)
                button.setAutoDefault(False)
                self._group.addButton(button)
                button.setFixedHeight(30)
                button.setIconSize(QSize(16, 16))
                button.setCursor(Qt.CursorShape.PointingHandCursor)
                button.clicked.connect(lambda _checked=False, value=provider_id: self.selected.emit(value))
                bind_text(button, PROVIDERS[provider_id].name, method="setToolTip")
                bind_text(button, PROVIDERS[provider_id].name, method="setAccessibleName")
                self._layout.addWidget(button)
                button.show()
                self.buttons[provider_id] = button
        dense = len(provider_ids) >= 7
        self._layout.setSpacing(2 if dense else 6)
        icon_width = 26 if dense else 34
        for provider_id, button in self.buttons.items():
            # 默认宽度只能排下三个完整名称。平台增多时保留当前名称和全部品牌图标。
            compact = len(provider_ids) > 3 and provider_id != self._current
            button.setMaximumWidth(icon_width if compact else 160)
            # Codex 与 OpenAI 使用同一图标，收起名称时仍需区分订阅和 API 账户。
            api = compact and provider_id == "openai"
            bind_text(button, "API" if api else "" if compact else provider_short_name(provider_id))
            button.setIcon(QIcon() if api else provider_icon(provider_id, 16))
            button.setChecked(provider_id == self._current)
        self._layout.activate()
        self.resize(self.sizeHint())
        self.adjustSize()

    def _reorder_view(self):
        viewport = self.parentWidget()
        scroll = viewport.parentWidget() if viewport is not None else None
        return scroll if isinstance(scroll, ProviderChipScroll) else None

    def start_reorder(self, button: QPushButton, point: QPoint) -> bool:
        scroll = self._reorder_view()
        if len(self._provider_ids) < 2 or scroll is None:
            return False
        viewport = scroll.viewport()
        if not viewport.rect().contains(viewport.mapFromGlobal(point)):
            return False
        self._reorder_button = button
        self._selection.stop()
        button.setDown(False)
        button.setCursor(Qt.CursorShape.ClosedHandCursor)
        self.move_reorder(point)
        return True

    @property
    def is_reordering(self) -> bool:
        return self._reorder_button is not None

    def move_reorder(self, point: QPoint) -> None:
        if self._reorder_button is None:
            return
        self._reorder_point = point
        self._drop_slot = None
        self._scroll_step = 0
        scroll = self._reorder_view()
        if scroll is not None:
            viewport = scroll.viewport()
            cursor = viewport.mapFromGlobal(point)
            if viewport.rect().contains(cursor):
                x = self.mapFromGlobal(point).x()
                centers = (button.geometry().center().x() for button in self.buttons.values())
                moving_right = x > self._reorder_button.geometry().center().x()
                slot = sum(center < x or (moving_right and center == x) for center in centers)
                origin = self._layout.indexOf(self._reorder_button)
                if slot not in (origin, origin + 1):
                    self._drop_slot = slot
                bar = scroll.horizontalScrollBar()
                # 需要把标签拖到溢出区时，在视口边缘继续滚动而不依赖鼠标再次移动。
                if cursor.x() < 18 and bar.value() > bar.minimum():
                    self._scroll_step = -8
                elif cursor.x() >= viewport.width() - 18 and bar.value() < bar.maximum():
                    self._scroll_step = 8
        if self._scroll_step and not self._reorder_scroll.isActive():
            self._reorder_scroll.start()
        elif not self._scroll_step:
            self._reorder_scroll.stop()
        self.update()

    def _scroll_for_reorder(self) -> None:
        scroll = self._reorder_view()
        if scroll is None or self._reorder_point is None:
            self._reorder_scroll.stop()
            return
        bar = scroll.horizontalScrollBar()
        bar.setValue(bar.value() + self._scroll_step)
        self.move_reorder(self._reorder_point)

    def finish_reorder(self, point: QPoint | None = None) -> None:
        button = self._reorder_button
        if button is None:
            return
        if point is not None:
            self.move_reorder(point)
        slot = self._drop_slot if point is not None else None
        self._reorder_button = self._reorder_point = None
        self._drop_slot = None
        self._reorder_scroll.stop()
        button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.update()
        if slot is None:
            return
        origin = self._layout.indexOf(button)
        if origin < 0:
            return
        ordered = self._provider_ids.copy()
        ordered.insert(slot - int(slot > origin), ordered.pop(origin))

        layout = config_manager.load_panel_layout_state()
        pins = pinned_provider_ids(layout)
        positions = self._load_positions(layout)
        if self._visible_ids(pins, positions) != self._provider_ids:
            # 拖动期间收藏或启用状态发生变化，按最新状态重建，避免覆盖并行修改。
            self.refresh()
            return
        visible_pins = set(pins).intersection(ordered)
        reordered_pins = iter(pid for pid in ordered if pid in visible_pins)
        layout["pinned_providers"] = [next(reordered_pins) if pid in visible_pins else pid for pid in pins]
        if self._current in ordered and self._current not in visible_pins:
            positions[self._current] = ordered.index(self._current)
            layout["provider_shortcut_positions"] = positions
        config_manager.save_panel_layout_state(layout)
        positions_before = {pid: item.pos() for pid, item in self.buttons.items()}
        self.refresh()
        # 排序已保存后再移动新按钮，动画跟随按钮销毁，不影响下一次重新排序。
        for pid, item in self.buttons.items():
            origin_pos = positions_before.get(pid)
            if origin_pos is None or origin_pos == item.pos():
                continue
            move = QPropertyAnimation(item, b"pos", item)
            move.setStartValue(origin_pos)
            move.setEndValue(item.pos())
            move.setEasingCurve(QEasingCurve.Type.OutCubic)
            move.setDuration(160)
            move.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)

    def paintEvent(self, event) -> None:
        super().paintEvent(event)
        if self._selection.state() == QVariantAnimation.State.Running:
            painter = QPainter(self)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            fill = QColor(current_theme().accent)
            fill.setAlpha(round(58 * (1 - self._selection.currentTime() / self._selection.duration())))
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(fill)
            painter.drawRoundedRect(self._selection.currentValue(), 15, 15)
            painter.end()
        slot = self._drop_slot
        if slot is None:
            return
        if slot == 0:
            x = 0
        elif slot == len(self._provider_ids):
            x = self.width() - 2
        else:
            left = self.buttons[self._provider_ids[slot - 1]].geometry()
            right = self.buttons[self._provider_ids[slot]].geometry()
            x = (left.right() + right.left()) // 2
        painter = QPainter(self)
        painter.fillRect(x, 4, 2, self.height() - 8, QColor(current_theme().accent))
        painter.end()


class ProviderChipScroll(QScrollArea):
    """Horizontally scrollable provider chip strip with right-edge opacity fade."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setFrameShape(QFrame.Shape.NoFrame)
        self.setWidgetResizable(False)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setFixedHeight(30)
        self.viewport().setAutoFillBackground(False)
        self._fade_effect = QGraphicsOpacityEffect(self.viewport())
        self._fade_effect.setEnabled(False)
        self.viewport().setGraphicsEffect(self._fade_effect)
        bar = self.horizontalScrollBar()
        bar.valueChanged.connect(self._update_fade)
        bar.rangeChanged.connect(self._update_fade)

    def setWidget(self, widget: QWidget) -> None:
        previous = self.widget()
        if previous is not None:
            previous.removeEventFilter(self)
        super().setWidget(widget)
        # QScrollArea 会把内容控件设为自动填充背景；胶囊行必须透出面板玻璃。
        widget.setAutoFillBackground(False)
        widget.installEventFilter(self)
        self._update_fade()

    def eventFilter(self, watched, event) -> bool:
        if watched is self.widget() and event.type() == QEvent.Type.Resize:
            self._update_fade()
        return super().eventFilter(watched, event)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        # 首次展开时主面板先选平台，随后滚动区才得到真实宽度；此时才能定位末端的当前项。
        self.ensure_current_visible()
        self._update_fade()

    def ensure_current_visible(self) -> None:
        shortcuts = self.widget()
        if isinstance(shortcuts, ProviderShortcuts) and not shortcuts.is_reordering:
            current = shortcuts.buttons.get(shortcuts._current)
            if current is not None:
                self.ensureWidgetVisible(current, 24, 0)

    def wheelEvent(self, event) -> None:
        delta = event.angleDelta().y() or event.angleDelta().x()
        if delta:
            bar = self.horizontalScrollBar()
            bar.setValue(bar.value() - delta)
            event.accept()
            return
        super().wheelEvent(event)

    def _update_fade(self, *_args) -> None:
        content = self.widget()
        viewport_width = self.viewport().width()
        bar = self.horizontalScrollBar()
        overflows = content is not None and (bar.maximum() > 0 or content.width() > viewport_width)
        can_scroll_right = overflows and bar.value() < bar.maximum()
        if can_scroll_right and viewport_width > 0:
            gradient = QLinearGradient(0, 0, float(viewport_width), 0)
            fade_start = max(0.0, (viewport_width - 36) / viewport_width)
            gradient.setColorAt(0.0, QColor(0, 0, 0, 255))
            gradient.setColorAt(fade_start, QColor(0, 0, 0, 255))
            gradient.setColorAt(1.0, QColor(0, 0, 0, 0))
            self._fade_effect.setOpacityMask(gradient)
            self._fade_effect.setEnabled(True)
        else:
            self._fade_effect.setEnabled(False)


class ProviderManagerButton(QToolButton):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setFixedSize(30, 30)
        self.setStyleSheet(
            "QToolButton { min-width: 30px; max-width: 30px; min-height: 30px; max-height: 30px;"
            " padding: 0; border: 0; background: transparent; }"
        )
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        bind_text(self, "管理平台", method="setToolTip")
        bind_text(self, "管理平台", method="setAccessibleName")

    def paintEvent(self, event) -> None:
        tokens = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setPen(QPen(QColor(tokens.accent), 1) if self.hasFocus() else Qt.PenStyle.NoPen)
        painter.setBrush(
            QColor(tokens.glass_fill_hover)
            if self.underMouse() or self.hasFocus()
            else QColor(tokens.button_fill)
        )
        painter.drawEllipse(QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5))
        painter.setPen(QPen(QColor(tokens.subtext), 1.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        center = QPointF(self.rect().center())
        painter.drawLine(center + QPointF(-5, 0), center + QPointF(5, 0))
        painter.drawLine(center + QPointF(0, -5), center + QPointF(0, 5))
