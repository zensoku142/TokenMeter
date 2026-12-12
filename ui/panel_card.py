"""Shared glass card for the main panel and the lightweight ring popup."""

from html import escape

from PySide6.QtCore import QEvent, QPoint, QRect, QRectF, QSize, Qt
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QFrame, QLabel, QToolTip, QVBoxLayout, QWidget

from ui.qt_backdrop import set_window_acrylic
from ui.qt_theme import current_theme, fallback_card_background, paint_glass_panel, theme_controller


def sync_panel_material(window: QWidget, *, blur: bool, available: bool | None) -> None:
    # 透明度与原生磨砂属于顶层窗口，内卡读取同一份状态，避免预览或切换主题后出现两种底色。
    transparency = None
    if available is not None and not blur:
        transparency = 0 if available else theme_controller().basic_transparency(current_theme().name)
    window.setProperty("basicPanelTransparency", transparency)
    window.setProperty("nativePanelGlass", blur)


class CompactBackdrop(QWidget):
    """异形悬浮窗的磨砂底层，只覆盖轮廓内的读数区域。"""

    def __init__(self, owner: QWidget):
        # DWM 会模糊整个窗口矩形，忽略 Qt 的异形遮罩。磨砂底层与前景分开，
        # 不参与鼠标命中和焦点切换，避免圆角与贴边凹弧外出现模糊方块。
        flags = (Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint
                 | Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowDoesNotAcceptFocus
                 | Qt.WindowType.WindowTransparentForInput)
        super().__init__(owner.parentWidget(), flags)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        self.setAttribute(Qt.WidgetAttribute.WA_QuitOnClose, False)
        self._offset = QPoint()
        owner.installEventFilter(self)
        owner.destroyed.connect(self.deleteLater)

    def place(self, owner: QWidget, rect: QRect) -> None:
        self._offset = rect.topLeft()
        self.setGeometry(rect.translated(owner.pos()))

    def show_behind(self, owner: QWidget, rect: QRect) -> bool:
        self.place(owner, rect)
        self.show()
        if not set_window_acrylic(int(self.winId()), True):
            self.hide()
            return False
        owner.raise_()
        return True

    def eventFilter(self, watched, event):
        # 同时跟随手动移动、贴边动画和托盘隐藏，移动期间不重复申请磨砂。
        if self.isVisible():
            if event.type() == QEvent.Type.Move:
                self.move(event.pos() + self._offset)
            elif event.type() == QEvent.Type.Hide:
                self.hide()
        return False


class PanelCard(QFrame):
    """玻璃上的浮起卡片：一层很薄的白色，深色主题比玻璃略亮，浅色主题比玻璃更白。"""

    def __init__(
        self,
        parent: QWidget | None = None,
        *,
        margins: tuple[int, int, int, int] = (14, 12, 14, 12),
        spacing: int = 8,
    ):
        super().__init__(parent)
        self.setObjectName("panelCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(*margins)
        layout.setSpacing(spacing)

    def paintEvent(self, event) -> None:
        tokens = current_theme()
        # 内嵌设置卡也读取同一顶层窗口的材质，动态创建的卡片无需单独维护状态。
        window = self.window()
        transparency = window.property("basicPanelTransparency")
        if transparency is None and window.property("materialAvailable") is False:
            transparency = theme_controller().basic_transparency(tokens.name)
        light = tokens.name == "light"
        fill = QColor(tokens.card_fill)
        highlight, border = tokens.card_highlight, tokens.card_border
        if transparency is not None:
            fill = fallback_card_background(tokens, int(transparency))
            highlight = "#FFFFFF" if light else "#515864"
            border = "#D0D6DE" if light else "#454B57"
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        paint_glass_panel(
            painter,
            QRectF(self.rect()),
            8,
            fill,
            tokens,
            highlight=QColor(highlight),
            border=QColor(border),
            acrylic=window.property("nativePanelGlass") is True,
        )
        painter.end()
        super().paintEvent(event)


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
