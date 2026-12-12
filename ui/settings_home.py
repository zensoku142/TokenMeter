"""Settings landing page. Navigation and configuration writes belong to SettingsWindow."""

from collections.abc import Iterable

from PySide6.QtCore import QEvent, QSize, Qt, Signal
from PySide6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QPushButton,
    QSizePolicy,
    QStyle,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from api.providers import PROVIDERS
from ui.i18n import bind_text, tr
from ui.panel_card import PanelCard
from ui.provider_branding import provider_icon, provider_short_name
from ui.provider_picker import ProviderChipScroll
from ui.qt_theme import current_theme, fluent_icon


class SettingsHome(QWidget):
    page_requested = Signal(str)
    provider_requested = Signal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setObjectName("settingsHome")
        self._providers: tuple[str, ...] = ()
        self._chips: dict[str, QToolButton] = {}
        self._states: dict[str, QLabel] = {}
        self._buttons: dict[str, QPushButton] = {}
        self._icons: dict[str, QLabel] = {}
        self._arrows: list[QLabel] = []
        self._icon_theme = ""
        root = QVBoxLayout(self)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)
        accounts = PanelCard(margins=(14, 14, 14, 14), spacing=12)
        root.addWidget(accounts)
        head = QHBoxLayout()
        info = QVBoxLayout()
        info.setSpacing(3)
        title = bind_text(QLabel(), "平台与账户")
        title.setObjectName("sectionTitle")
        title.setWordWrap(True)
        info.addWidget(title)
        self.count = QLabel()
        self.count.setWordWrap(True)
        self.count.setProperty("tone", "muted")
        info.addWidget(self.count)
        head.addLayout(info, 1)
        self.manage = QPushButton()
        self.manage.setObjectName("settingsAction")
        self.manage.setAutoDefault(False)
        self.manage.setCursor(Qt.CursorShape.PointingHandCursor)
        self.manage.clicked.connect(lambda: self.page_requested.emit("connections"))
        head.addWidget(self.manage)
        accounts.layout().addLayout(head)
        self.chip_scroll = ProviderChipScroll()
        self.chip_scroll.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.chip_strip = QWidget()
        self.chip_layout = QHBoxLayout(self.chip_strip)
        self.chip_layout.setContentsMargins(0, 0, 0, 0)
        self.chip_layout.setSpacing(6)
        self.chip_scroll.setWidget(self.chip_strip)
        accounts.layout().addWidget(self.chip_scroll)
        self.more = QToolButton(self.chip_strip)
        self.more.setObjectName("providerChip")
        self.more.setCursor(Qt.CursorShape.PointingHandCursor)
        self.more.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.more.clicked.connect(lambda: self.page_requested.emit("connections"))
        self.more.hide()
        self.chip_scroll.viewport().installEventFilter(self)

        for heading, links in (
            ("桌面显示", (("appearance", "外观"), ("desktop", "悬浮与桌宠"))),
            ("应用", (("collection", "采集与提醒"), ("system", "系统与数据"))),
        ):
            root.addSpacing(16)
            caption = bind_text(QLabel(), heading)
            caption.setProperty("tone", "muted")
            caption.setContentsMargins(4, 0, 0, 0)
            root.addWidget(caption)
            root.addSpacing(6)
            card = PanelCard(margins=(4, 4, 4, 4), spacing=0)
            for index, (route, title) in enumerate(links):
                if index:
                    divider = QFrame()
                    divider.setObjectName("divider")
                    divider.setFixedHeight(1)
                    line = QHBoxLayout()
                    line.setContentsMargins(58, 0, 10, 0)
                    line.addWidget(divider)
                    card.layout().addLayout(line)
                button = QPushButton()
                button.setObjectName("settingsHomeRoute")
                button.setAutoDefault(False)
                button.setCursor(Qt.CursorShape.PointingHandCursor)
                button.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
                button.clicked.connect(lambda _=False, r=route: self.page_requested.emit(r))
                bind_text(button, title, method="setAccessibleName")
                row = QHBoxLayout(button)
                row.setContentsMargins(10, 6, 12, 6)
                row.setSpacing(12)
                icon = QLabel()
                icon.setFixedSize(36, 36)
                icon.setAlignment(Qt.AlignmentFlag.AlignCenter)
                self._icons[route] = icon
                labels = QVBoxLayout()
                labels.setSpacing(2)
                labels.setAlignment(Qt.AlignmentFlag.AlignVCenter)
                name = bind_text(QLabel(), title)
                name.setObjectName("settingsRowTitle")
                name.setWordWrap(True)
                state = QLabel()
                state.setWordWrap(True)
                state.setProperty("tone", "muted")
                arrow = QLabel()
                self._arrows.append(arrow)
                for child in (icon, name, state, arrow):
                    # 整行按钮统一接收鼠标和键盘事件，状态文字不单独截取点击。
                    child.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
                row.addWidget(icon)
                labels.addWidget(name)
                labels.addWidget(state)
                row.addLayout(labels, 1)
                row.addWidget(arrow)
                self._states[route] = state
                self._buttons[route] = button
                card.layout().addWidget(button)
            root.addWidget(card)
        root.addStretch(1)
        self.set_state([], "", "", "", "")

    def _refresh_icons(self) -> None:
        theme = current_theme()
        if self._icon_theme == theme.name:
            return
        self._icon_theme = theme.name
        arrow = fluent_icon("chevron-right", 13)
        if arrow.isNull():
            arrow = self.style().standardIcon(QStyle.StandardPixmap.SP_ArrowRight)
        for label in self._arrows:
            label.setPixmap(arrow.pixmap(13, 13))
        for route, glyph, light, dark in (
            ("appearance", "palette", "#6941BD", "#CFB4FF"),
            ("desktop", "desktop", "#1766B3", "#98CEFF"),
            ("collection", "bell", "#975000", "#FFD18B"),
            ("system", "folder", "#007363", "#83E1CC"),
        ):
            color = dark if theme.name == "dark" else light
            icon = fluent_icon(glyph, 19, color=color)
            label = self._icons[route]
            label.setVisible(not icon.isNull())
            label.setPixmap(icon.pixmap(19, 19))
            label.setStyleSheet(f"background: #20{color[1:]}; border-radius: 10px;")

    def eventFilter(self, watched, event) -> bool:
        if event.type() == QEvent.Type.Resize and watched is self.chip_scroll.viewport():
            self._fit_chips()
        return super().eventFilter(watched, event)

    def _fit_chips(self) -> None:
        # 平台名称宽度不同，缩窄窗口时预留「+N」的位置，不让末尾入口被渐隐遮住。
        remaining = len(self._providers)
        space = self.chip_scroll.viewport().width()
        gap = self.chip_layout.spacing()
        for chip in self._chips.values():
            self.more.setText(f"+{remaining - 1}")
            reserve = self.more.sizeHint().width() + gap if remaining > 1 else 0
            width = chip.sizeHint().width()
            fits = width + reserve <= space
            chip.setVisible(fits)
            if fits:
                remaining -= 1
                space -= width + gap
            else:
                space = 0
        self.more.setText(f"+{remaining}")
        self.more.setVisible(remaining > 0)
        self.chip_layout.activate()
        self.chip_strip.adjustSize()

    def set_state(
        self, provider_ids: Iterable[str], appearance_text: str, floating_text: str,
        collection_text: str, system_text: str,
    ) -> None:
        ids = tuple(dict.fromkeys(pid for pid in provider_ids if pid in PROVIDERS))
        self._refresh_icons()
        bind_text(self.manage, "管理连接" if ids else "添加连接")
        # 首页只检测本机配置，登录过期或离线时不能据此判断连接是否正常。
        bind_text(self.count, lambda: tr("已配置 {count} 个平台", count=len(ids)) if ids
                  else tr("添加常用平台，查看额度或余额。"))
        self.chip_scroll.setVisible(bool(ids))
        if ids != self._providers:
            self._providers = ids
            self.chip_layout.removeWidget(self.more)
            self.more.hide()
            while self.chip_layout.count():
                widget = self.chip_layout.takeAt(0).widget()
                widget.hide()
                widget.deleteLater()
            self._chips.clear()
            for pid in ids[:4]:
                chip = bind_text(QToolButton(), provider_short_name(pid))
                chip.setObjectName("providerChip")
                chip.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextBesideIcon)
                chip.setIconSize(QSize(14, 14))
                chip.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
                chip.setCursor(Qt.CursorShape.PointingHandCursor)
                bind_text(chip, PROVIDERS[pid].name, method="setToolTip")
                bind_text(chip, PROVIDERS[pid].name, method="setAccessibleName")
                chip.clicked.connect(lambda _=False, p=pid: self.provider_requested.emit(p))
                self._chips[pid] = chip
                self.chip_layout.addWidget(chip)
                chip.show()
            for method in ("setAccessibleName", "setToolTip"):
                bind_text(self.more, lambda: tr("显示全部 {count} 个平台", count=len(self._providers)),
                          method=method)
            self.chip_layout.addWidget(self.more)
            # 连接按钮在页面显示后才创建，显式按视觉顺序排在分类入口之前。
            previous = self.manage
            for button in (*self._chips.values(), self.more, self._buttons["appearance"]):
                QWidget.setTabOrder(previous, button)
                previous = button
        for pid, chip in self._chips.items():
            chip.setIcon(provider_icon(pid, 14))
        self._fit_chips()
        for route, state in (("appearance", appearance_text), ("desktop", floating_text),
                             ("collection", collection_text), ("system", system_text)):
            self._states[route].setText(state)
            self._buttons[route].setAccessibleDescription(state)
