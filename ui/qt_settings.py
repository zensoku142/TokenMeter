"""Qt settings dialog built from the provider registry.

Provider selection is now a simple dropdown, and only the credentials of the
selected provider are shown — keeping the dialog small and focused.
"""

from __future__ import annotations

import re
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any, Callable, Union

from PySide6.QtCore import (
    QDate,
    QPointF,
    QRectF,
    QSignalBlocker,
    QSize,
    Qt,
    QThread,
    QTime,
    QTimer,
    QUrl,
    Signal,
    Slot,
)
from PySide6.QtGui import (
    QColor,
    QDesktopServices,
    QGuiApplication,
    QIcon,
    QPainter,
    QPen,
    QPixmap,
    QRegion,
)
from PySide6.QtWidgets import (
    QApplication,
    QButtonGroup,
    QCheckBox,
    QColorDialog,
    QComboBox,
    QDateEdit,
    QDialog,
    QFileDialog,
    QFormLayout,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPlainTextEdit,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSlider,
    QSpinBox,
    QStyle,
    QStyledItemDelegate,
    QStyleOptionButton,
    QStyleOptionSpinBox,
    QTabBar,
    QTabWidget,
    QTimeEdit,
    QToolButton,
    QVBoxLayout,
    QWidget,
)
from shiboken6 import isValid

from api.deepseek_pricing import normalize_offpeak_dates
from api.providers import PROVIDERS, configured_provider_ids, list_providers
from api.providers.base import FetchError
from api.providers.mimo import MiMoProvider
from api.providers.openai import OpenAIProvider
from config import account_profiles as profile_store
from config import runtime as config_manager
from core import pet_extension
from core.autostart import AutostartError, sync_autostart
from core.identity import APP_DISPLAY_NAME, GITHUB_REPOSITORY_URL
from data.store import TokenData
from ui.formatting import format_openai_balance
from ui.i18n import (
    LANGUAGES,
    add_item,
    add_tab,
    bind_text,
    configure_language,
    current_language,
    language_controller,
    tr,
)
from ui.panel_card import PanelCard
from ui.provider_picker import ProviderPicker, pinned_provider_ids
from ui.qt_backdrop import acrylic_supported
from ui.qt_theme import DARK_THEME, LIGHT_THEME, current_theme, fluent_icon, theme_controller
from ui.qt_update import AppUpdateController, PetExtensionWorker
from ui.settings_home import SettingsHome
from updater.client import (
    DownloadCancelled,
    PetReleaseInfo,
    compare_versions,
    format_bytes,
)

_PET_THUMBNAIL_DIR = Path(__file__).resolve().parents[1] / "assets" / "pet"


def _pet_character_icon(character: str) -> QIcon:
    name = {"whale": "whale-portrait.png", "bailong": "bailong-portrait.png"}.get(character, "vpet-preview.png")
    image = QPixmap(str(_PET_THUMBNAIL_DIR / name))
    if image.isNull():
        return QIcon()
    if character == "vpet":
        # 站立截图上方还有额度气泡；这里只取角色头肩，缩小时才能认出默认形象。
        image = image.copy(72, 58, 102, 114)
    return QIcon(image.scaled(28, 28, Qt.AspectRatioMode.KeepAspectRatio,
                              Qt.TransformationMode.SmoothTransformation))
_DEEPSEEK_2026_HOLIDAY_NOTICE_URLS = {
    "zh-cn": "https://www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
    "zh-tw": (
        "https://big5.www.gov.cn/gate/big5/www.gov.cn/yaowen/liebiao/202511/"
        "content_7047099.htm"
    ),
}
_DEEPSEEK_2026_HOLIDAY_NOTICE_EN_URL = (
    "https://english.www.gov.cn/policies/featured/202511/04/"
    "content_WS6909c915c6d00ca5f9a074f7.html"
)


def _deepseek_2026_holiday_notice_url() -> str:
    # 英文站使用独立内容路径；非中文界面统一打开英文页，避免落入中文或繁体网关。
    return _DEEPSEEK_2026_HOLIDAY_NOTICE_URLS.get(
        current_language(), _DEEPSEEK_2026_HOLIDAY_NOTICE_EN_URL
    )


def _theme_choice_icon(mode: str) -> QIcon:
    pixmap = QPixmap(92, 48)
    pixmap.setDevicePixelRatio(2)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    for dark in (False, True):
        if (mode == "dark" and not dark) or (mode == "light" and dark):
            continue
        painter.save()
        if mode == "system":
            painter.setClipRect(QRectF(23 if dark else 0, 0, 23, 24))
        painter.setPen(QColor("#687382" if dark else "#9BA6B3"))
        painter.setBrush(QColor("#242A34" if dark else "#E9EDF3"))
        painter.drawRoundedRect(QRectF(0.5, 0.5, 45, 23), 3, 3)
        painter.setBrush(QColor("#434C5A" if dark else "#FFFFFF"))
        painter.drawRoundedRect(QRectF(5, 7, 24, 12), 1, 1)
        painter.fillRect(QRectF(32, 7, 9, 12), QColor("#545F6E" if dark else "#CFD9E4"))
        painter.restore()
    painter.end()
    return QIcon(pixmap)


class _AccentPresetButton(QToolButton):
    def __init__(self, color: str):
        super().__init__()
        self._color = QColor(color)
        self.setFixedSize(26, 26)
        self.setCheckable(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)

    def paintEvent(self, event) -> None:
        # 色点尺寸固定，避免被全局工具按钮的默认高度和内边距拉成方块。
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        dot = QRectF(0, 0, 18, 18)
        dot.moveCenter(QRectF(self.rect()).center())
        if self.isChecked() or self.hasFocus():
            painter.setPen(QPen(QColor(current_theme().text), 1.5))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawEllipse(dot.adjusted(-3, -3, 3, 3))
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(self._color)
        painter.drawEllipse(dot)
        painter.end()


class _FocusWheelMixin:
    def __init__(self, parent=None):
        super().__init__(parent)
        # 滚动设置页时不能让悬停控件抢焦点并改值；点击或键盘聚焦后仍保留滚轮调节。
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)

    def wheelEvent(self, event) -> None:
        if not self.hasFocus():
            event.ignore()
            return
        super().wheelEvent(event)


class _SettingsSpinBox(_FocusWheelMixin, QSpinBox):
    def paintEvent(self, event) -> None:
        super().paintEvent(event)
        # 只替换箭头绘制，命中区域仍由原生样式提供，保留长按、键盘及数值边界行为。
        option = QStyleOptionSpinBox()
        self.initStyleOption(option)
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        tokens = current_theme()
        for control, step, direction in (
            (QStyle.SubControl.SC_SpinBoxUp, self.StepEnabledFlag.StepUpEnabled, -1),
            (QStyle.SubControl.SC_SpinBoxDown, self.StepEnabledFlag.StepDownEnabled, 1),
        ):
            rect = self.style().subControlRect(QStyle.ComplexControl.CC_SpinBox, option, control, self)
            center = QRectF(rect).center()
            enabled = self.isEnabled() and bool(option.stepEnabled & step)
            hovered = bool(option.activeSubControls & control)
            pressed = hovered and bool(option.state & QStyle.StateFlag.State_Sunken)
            painter.setOpacity(1.0 if enabled else 0.35)
            color = tokens.on_accent if enabled and pressed else (
                tokens.accent_text if enabled and hovered else tokens.subtext
            )
            pen = QPen(QColor(color), 1.5)
            pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
            painter.setPen(pen)
            tip = center + QPointF(0, direction * 2)
            painter.drawLine(center + QPointF(-3.5, -direction * 1.5), tip)
            painter.drawLine(tip, center + QPointF(3.5, -direction * 1.5))


class _SettingsComboBox(_FocusWheelMixin, QComboBox):
    def __init__(self, parent=None):
        super().__init__(parent)
        # 系统菜单委托会覆盖选中行的颜色和圆角，统一使用列表的主题样式。
        self.setItemDelegate(QStyledItemDelegate(self))
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def paintEvent(self, event) -> None:
        super().paintEvent(event)
        # 去掉原生箭头按钮的直角底板后，复用项目的 Fluent 箭头保留清晰的下拉提示。
        icon = fluent_icon("chevron-down", 14)
        if icon.isNull():
            icon = self.style().standardIcon(QStyle.StandardPixmap.SP_ArrowDown)
        painter = QPainter(self)
        if not self.isEnabled():
            painter.setOpacity(0.45)
        icon.paint(painter, self.width() - 24, (self.height() - 14) // 2, 14, 14)


class _SettingsTimeEdit(_FocusWheelMixin, QTimeEdit):
    pass


class _SettingsDateEdit(_FocusWheelMixin, QDateEdit):
    pass


class _SettingsTabBar(QTabBar):
    HEIGHT = 40
    INSET = 4

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setDrawBase(False)
        self.setExpanding(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFixedHeight(self.HEIGHT)

    def tabSizeHint(self, index: int) -> QSize:
        return QSize(self.fontMetrics().horizontalAdvance(self.tabText(index)) + 24, self.HEIGHT)

    def paintEvent(self, event) -> None:
        # 统一绘制轨道和选中项，避免系统页签在玻璃上残留直角底板。
        tokens = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        border = QColor(tokens.border)
        border.setAlpha(45)
        painter.setPen(QPen(border, 1))
        painter.setBrush(QColor(tokens.glass_fill))
        track = QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5)
        painter.drawRoundedRect(track, 10, 10)
        # 页签放不下时两端会出现滚动按钮：滚到按钮下面的页签不绘制，避免文字和按钮叠在一起。
        visible_tabs = QRegion(self.rect())
        for button in self.findChildren(QToolButton):
            if button.isVisible():
                visible_tabs = visible_tabs.subtracted(QRegion(button.geometry()))
        painter.setClipRegion(visible_tabs)
        for index in range(self.count()):
            rect = QRectF(self.tabRect(index)).adjusted(self.INSET, self.INSET, -self.INSET, -self.INSET)
            selected = index == self.currentIndex()
            font = self.font()
            font.setBold(selected)
            painter.setFont(font)
            if selected:
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QColor(tokens.chip_active_fill))
                painter.drawRoundedRect(rect, 7, 7)
                if self.hasFocus():
                    painter.setBrush(Qt.BrushStyle.NoBrush)
                    painter.setPen(QPen(QColor(tokens.accent_text), 1))
                    painter.drawRoundedRect(rect, 7, 7)
            painter.setPen(QColor(tokens.value if selected else tokens.subtext))
            painter.drawText(rect, Qt.AlignmentFlag.AlignCenter, tr(self.tabText(index)))


class _SettingsCheckBox(QCheckBox):
    def paintEvent(self, event) -> None:
        super().paintEvent(event)
        # 系统未选框在深色玻璃上容易消失；沿用原生命中区域，只补绘指示器。
        option = QStyleOptionButton()
        self.initStyleOption(option)
        indicator = self.style().subElementRect(
            QStyle.SubElement.SE_CheckBoxIndicator, option, self
        )
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setOpacity(1.0 if self.isEnabled() else 0.45)
        tokens = current_theme()
        if self.checkState() == Qt.CheckState.Unchecked:
            painter.setPen(QPen(QColor(tokens.accent_text if self.hasFocus() else tokens.border_hover), 1))
            painter.setBrush(QColor(tokens.surface))
            painter.drawRoundedRect(QRectF(indicator).adjusted(0.5, 0.5, -0.5, -0.5), 3, 3)
            return
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(tokens.accent))
        painter.drawRoundedRect(QRectF(indicator).adjusted(0.5, 0.5, -0.5, -0.5), 3, 3)
        pen = QPen(QColor(tokens.on_accent), 1.7)
        pen.setCapStyle(Qt.PenCapStyle.RoundCap)
        pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
        painter.setPen(pen)
        if self.checkState() == Qt.CheckState.PartiallyChecked:
            painter.drawLine(
                QPointF(indicator.left() + 3.5, indicator.center().y()),
                QPointF(indicator.right() - 3.5, indicator.center().y()),
            )
        else:
            start = QPointF(indicator.left() + 3.2, indicator.center().y())
            middle = QPointF(indicator.left() + 6.2, indicator.bottom() - 3.2)
            end = QPointF(indicator.right() - 2.8, indicator.top() + 3.5)
            painter.drawLine(start, middle)
            painter.drawLine(middle, end)


class _SettingsSwitch(QCheckBox):
    def __init__(self, text: str):
        super().__init__(text)
        # 保留复选框的键盘和无障碍语义，仅把重复的二态控件绘制成开关。
        bind_text(self, text, method='setAccessibleName')
        self.setFixedSize(50, 28)
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def hitButton(self, pos) -> bool:
        return self.rect().contains(pos)

    def paintEvent(self, event) -> None:
        tokens = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        if not self.isEnabled():
            painter.setOpacity(0.45)
        # 关闭态在灰色玻璃上容易与卡片融为一体，保留轨道轮廓以区分开关方向。
        painter.setPen(Qt.PenStyle.NoPen if self.isChecked() else QPen(QColor(tokens.subtext), 1))
        painter.setBrush(QColor(tokens.accent if self.isChecked() else tokens.disabled))
        painter.drawRoundedRect(QRectF(2, 3, 46, 22), 11, 11)
        # on_accent 是文字对比色，浅色主色会变成黑色；开关圆钮保持白色才能维持一致外观。
        painter.setBrush(QColor("#FFFFFF"))
        thumb_border = QColor(tokens.border)
        thumb_border.setAlpha(45)
        painter.setPen(QPen(thumb_border, 0.5))
        painter.drawEllipse(QRectF(28 if self.isChecked() else 4, 5, 18, 18))
        if self.hasFocus():
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(QPen(QColor(tokens.accent), 1))
            painter.drawRoundedRect(QRectF(0.5, 0.5, 49, 27), 13, 13)


class ConnectionWorker(QThread):
    finished_with_data = Signal(object)

    def __init__(self, config: Mapping[str, Any], parent=None):
        super().__init__(parent)
        self._config = config

    def run(self) -> None:
        try:
            result = TokenData.test_connection(self._config, should_stop=self.isInterruptionRequested)
        except Exception as exc:
            # 最外层也可能遇到带请求凭据的初始化/清理异常；不记录原始正文或 traceback。
            config_manager.logger().error("Connection test failed: %s", type(exc).__name__)
            result = TokenData(
                status="error",
                errors=[FetchError("UNKNOWN_ERROR", "连接测试", "查询发生异常，请稍后重试。")],
            )
        self.finished_with_data.emit(result)


@dataclass(frozen=True)
class _AcquiredCookie:
    cookie_text: str
    direct_usable: bool = True


class _CookieAcquireWorker(QThread):
    """Run the selected provider's browser collection away from the UI thread."""

    success = Signal(object)
    error = Signal(str)

    def __init__(self, provider_cls, parent=None):
        super().__init__(parent)
        self._stop_event = threading.Event()
        self._provider_cls = provider_cls
        self._cancelled = threading.Event()
        self._collect_requested = threading.Event()

    def stop_and_collect(self) -> None:
        self._collect_requested.set()
        self._stop_event.set()

    def cancel(self) -> None:
        # Provider 的停止事件负责关闭浏览器；取消状态独立保留，不能变成完成采集。
        self._cancelled.set()
        self._stop_event.set()

    def run(self) -> None:
        try:
            acquire = getattr(
                self._provider_cls, "acquire_credentials_via_chrome", None
            )
            if not callable(acquire):
                acquire = self._provider_cls.acquire_cookie_via_chrome
            if getattr(self._provider_cls, "id", "") == "openai":
                cookie = acquire(self._stop_event, cancel_event=self._cancelled)
            else:
                cookie = acquire(self._stop_event)
        except Exception as exc:  # noqa: BLE001
            if getattr(self._provider_cls, "id", "") == "openai":
                if not self._cancelled.is_set():
                    self.error.emit(PROVIDERS["openai"].acquire_error_code(exc))
            else:
                self.error.emit(self._provider_cls.describe_acquire_error(exc))
            return
        if getattr(self._provider_cls, "id", "") == "openai" and (
            self._cancelled.is_set() or not self._collect_requested.is_set()
        ):
            return
        direct_usable = True
        if getattr(self._provider_cls, "id", "") == "mimo":
            # The visible browser only proves that cookies exist. Re-open the
            # retained profile headlessly and require a real MiMo API success
            # before any draft credentials are changed.
            try:
                cookie = self._provider_cls.recover_verified_cookie_via_chrome(
                    threading.Event(),
                    headless=True,
                )
            except RuntimeError as exc:
                self.error.emit(self._provider_cls.describe_acquire_error(exc))
                return
            direct_usable = self._provider_cls.is_direct_cookie_usable(cookie)
        self.success.emit(_AcquiredCookie(cookie, direct_usable))


class _SettingsProviderPicker(ProviderPicker):
    def select_provider(self, provider_id: str) -> None:
        if self.findData(provider_id) < 0:
            return
        disabled = config_manager.get("DISABLED_PROVIDER_IDS", [])
        if provider_id != "openai" or provider_id not in disabled:
            super().select_provider(provider_id)
            return
        # 账户连接页重新启用 OpenAI 只恢复入口，不切换当前数据来源。
        self.hidePopup()
        try:
            config_manager.save_config({
                "DISABLED_PROVIDER_IDS": [value for value in disabled if value != provider_id],
            })
        except Exception:
            QMessageBox.warning(self.window(), tr("管理平台"), tr("平台启用失败，请检查数据目录后重试。"))
            return
        self.configuration_changed.emit(provider_id, False)
        self.pins_changed.emit()
        self.setCurrentIndex(self.findData(provider_id))
        self.activated.emit(self.currentIndex())
        self.textActivated.emit(self.currentText())


class SettingsWindow(QDialog):
    theme_requested = Signal(str)
    appearance_preview_requested = Signal(str, str, int)
    appearance_requested = Signal(str, str, int)
    fallback_transparency_preview_requested = Signal(str, int)
    fallback_transparency_requested = Signal(str, int)
    save_state_changed = Signal(str, str)
    pet_update_started = Signal()
    pet_update_finished = Signal()
    profile_quota_observed = Signal(str, str, str, object)
    profile_list_changed = Signal()
    navigation_changed = Signal(str)
    _SECTION_PAGES = {
        "desktop": ("悬浮与桌宠", ("悬浮与启动", "桌宠")),
        "collection": ("采集与提醒", ("采集与统计", "提醒规则")),
        "system": ("系统与数据", ("数据存储", "更新与关于")),
    }

    def __init__(
        self,
        parent=None,
        on_saved: Callable[[], None] | None = None,
        update_controller: AppUpdateController | None = None,
        embedded: bool = False,
        profile_monitor=None,
        request_api_balance: Callable[[], None] | None = None,
    ):
        super().__init__(parent)
        self._embedded = embedded
        self.setObjectName("settingsPage")
        bind_text(self, f"{APP_DISPLAY_NAME} 设置", method='setWindowTitle')
        self.setModal(False)
        if embedded:
            # 在主面板内作为普通控件显示，避免生成继承悬浮球置顶状态的独立窗口。
            self.setWindowFlags(Qt.WindowType.Widget)
            self.setStyleSheet("QDialog#settingsPage { background: transparent; }")
        else:
            self.setMinimumWidth(440)
            self.setMaximumWidth(720)
        self._base_settings_style = self.styleSheet()
        self._basic_ink_theme = ""
        self.on_saved = on_saved
        self.profile_monitor = profile_monitor
        self._request_api_balance = request_api_balance
        self._checking_api_balance = False
        self.update_controller = update_controller
        self._pet_worker: PetExtensionWorker | None = None
        self._pet_release: PetReleaseInfo | None = None
        QApplication.instance().aboutToQuit.connect(self.stop_pet_task)
        self._worker: ConnectionWorker | None = None
        self._cookie_acquire_worker: "_CookieAcquireWorker | None" = None
        QApplication.instance().aboutToQuit.connect(self.stop_connection_tasks)
        self._cookie_acquire_provider_id = ""
        self._openai_acquire_token: object | None = None
        self._openai_acquire_original: tuple[str, str] | None = None
        self._openai_collect_requested = False
        self._openai_manual_form: QWidget | None = None
        self._openai_manual_worker: ConnectionWorker | None = None
        self._credential_acquire_label = "Cookie"
        self._credential_acquire_automatic = False
        self._external_navigation_pending = False
        self._rendered_provider_id = ""
        self._viewing_connection = False
        self._provider_widgets: dict[str, Union[QLineEdit, QPlainTextEdit]] = {}
        self._provider_drafts: dict[str, dict[str, str]] = {}
        self._resolved_theme = theme_controller().resolved
        self._syncing_appearance = False
        self._autosave_ready = False
        self._saving = False
        self._save_pending = False
        self._save_timer = QTimer(self)
        self._save_timer.setSingleShot(True)
        self._save_timer.setInterval(650)
        self._save_timer.timeout.connect(self._auto_save)
        self._appearance_save_timer = QTimer(self)
        self._appearance_save_timer.setSingleShot(True)
        self._appearance_save_timer.setInterval(200)
        self._appearance_save_timer.timeout.connect(self._commit_appearance)
        self._basic_pending: tuple[str, int] | None = None
        self._basic_save_timer = QTimer(self)
        self._basic_save_timer.setSingleShot(True)
        self._basic_save_timer.setInterval(200)
        self._basic_save_timer.timeout.connect(self._commit_basic_transparency)

        root = QVBoxLayout(self)
        # 内嵌时主面板已经留出外边距，避免两次缩进挤压窄窗口中的表单。
        inset = 4 if embedded else 14
        root.setContentsMargins(inset, 4 if embedded else 12, inset, inset)
        root.setSpacing(10)
        self.save_feedback = bind_text(QLabel(self), "自动保存")
        self.save_feedback.setObjectName("settingsSaveStatus")
        self.save_feedback.setMaximumWidth(260)
        self.save_feedback.setProperty("tone", "muted")
        # 内嵌页的返回和保存状态由共用标题栏承载，不再占用一整行内容空间。
        if embedded:
            self.save_feedback.hide()
        else:
            heading = QHBoxLayout()
            self.navigation_back = bind_text(QPushButton(), "返回")
            self.navigation_back.clicked.connect(self.navigate_back)
            self.navigation_title = QLabel()
            self.navigation_title.setStyleSheet("font-size: 16px; font-weight: 600")
            heading.addWidget(self.navigation_back)
            heading.addWidget(self.navigation_title, 1)
            heading.addWidget(self.save_feedback)
            root.addLayout(heading)
        self.section_tabs = _SettingsTabBar(self)
        self.section_tabs.setObjectName("settingsSectionTabs")
        self._section_choices: tuple[str, ...] = ()
        for _ in range(2):
            self.section_tabs.addTab("")
        root.addWidget(self.section_tabs)
        self._settings_pages = {}
        self.tabs = QTabWidget(self)
        self.tabs.setObjectName("settingsTabs")
        self.tabs.setDocumentMode(True)
        self.tabs.tabBar().hide()

        # 每个分类独立滚动，长凭据和目录信息不会挤压主面板的导航。
        self.scroll_area = QScrollArea(self)
        self.scroll_area.setWidgetResizable(True)
        self.scroll_area.setFrameShape(QFrame.Shape.NoFrame)
        self.content = QWidget()
        self.scroll_area.setWidget(self.content)
        # QScrollArea.setWidget 默认开启背景填充，会遮住主面板的透明度预览。
        self.content.setAutoFillBackground(False)
        content_layout = QVBoxLayout(self.content)
        content_layout.setContentsMargins(0, 0, 0, 8)
        content_layout.setSpacing(8)
        provider_card = PanelCard(spacing=6)
        content_layout.addWidget(provider_card)
        self.connection_hint = bind_text(QLabel(), "选择平台并按提示配置，再点“测试连接”。凭据仅在本机自动保存。")
        self.connection_hint.setProperty("tone", "muted")
        self.connection_hint.setWordWrap(True)

        # 与主面板共用品牌搜索入口，供应商增多时不再依赖长下拉。
        picker_row = QHBoxLayout()
        picker_row.setContentsMargins(0, 0, 0, 0)
        picker_row.setSpacing(8)
        picker_label = bind_text(QLabel(), "数据来源")
        picker_label.setObjectName("settingsField")
        self.provider_combo = _SettingsProviderPicker()
        picker_label.setBuddy(self.provider_combo)
        for provider_id, provider_name in list_providers():
            add_item(self.provider_combo, provider_name, provider_id)
        self.provider_combo.currentIndexChanged.connect(self._on_provider_changed)
        self.provider_combo.activated.connect(self._on_provider_activated)
        self.provider_combo.configuration_changed.connect(self._on_provider_configuration_changed)
        picker_row.addWidget(picker_label)
        picker_row.addWidget(self.provider_combo, 1)
        self.manage_profiles_button = bind_text(QPushButton(), "管理多账户")
        self.manage_profiles_button.clicked.connect(lambda: self.open_account_profiles())
        picker_row.addWidget(self.manage_profiles_button)

        # Credentials card — rebuild when the selected provider changes.
        self.credentials_card = PanelCard()
        self.credentials_layout = self.credentials_card.layout()
        self._provider_widgets: dict[str, QLineEdit] = {}

        connection_actions = QHBoxLayout()
        self.test_button = bind_text(QPushButton(), "测试连接")
        self.test_button.setObjectName("settingsAction")
        self.test_button.clicked.connect(self._test_connection)
        connection_actions.addWidget(self.test_button)
        connection_actions.addStretch(1)
        self.pin_provider = QPushButton()
        self.pin_provider.setAutoDefault(False)
        self.pin_provider.setCursor(Qt.CursorShape.PointingHandCursor)
        self.pin_provider.clicked.connect(self._toggle_provider_pin)
        self.provider_combo.pins_changed.connect(self._sync_provider_pin)
        connection_actions.addWidget(self.pin_provider)
        self.openai_dashboard_link = bind_text(
            QPushButton(), lambda: tr("打开官方用量页面") + " ↗"
        )
        self.openai_dashboard_link.setObjectName("openaiDashboardLink")
        self.openai_dashboard_link.setFlat(True)
        self.openai_dashboard_link.setCursor(Qt.CursorShape.PointingHandCursor)
        self.openai_dashboard_link.clicked.connect(
            lambda: self._open_external_url(PROVIDERS["openai"].dashboard_url)
        )
        self.openai_dashboard_link.hide()
        connection_actions.addWidget(self.openai_dashboard_link, 0, Qt.AlignmentFlag.AlignRight)
        self.connection_feedback = QLabel()
        self.connection_feedback.setWordWrap(True)
        self.connection_feedback.setProperty("tone", "muted")
        self.connection_feedback.setStyleSheet("font-size: 12px;")

        provider_card.layout().addLayout(picker_row)
        provider_card.layout().addWidget(self.connection_hint)
        content_layout.addWidget(self.credentials_card)
        # 测试结果紧跟凭据，首次连接无需先滚过整段 DeepSeek 峰谷设置。
        content_layout.addLayout(connection_actions)
        content_layout.addWidget(self.connection_feedback)

        self.deepseek_peak_pricing_card = self._appearance_card("峰谷计价提示")
        peak_layout = self.deepseek_peak_pricing_card.layout()
        self.deepseek_peak_pricing_enabled = bind_text(_SettingsCheckBox(), "显示峰谷计价状态")
        self.deepseek_peak_pricing_enabled.toggled.connect(
            self._set_peak_pricing_inputs_enabled
        )
        peak_layout.addWidget(self.deepseek_peak_pricing_enabled)
        self.peak_options = QWidget()
        peak_form = QFormLayout(self.peak_options)
        peak_form.setContentsMargins(0, 0, 0, 0)
        peak_form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapAllRows)
        peak_form.setHorizontalSpacing(16)
        peak_form.setVerticalSpacing(8)
        self.deepseek_peak_period_1_start = self._peak_time_edit()
        self.deepseek_peak_period_1_end = self._peak_time_edit()
        self.deepseek_peak_period_2_start = self._peak_time_edit()
        self.deepseek_peak_period_2_end = self._peak_time_edit()
        peak_form.addRow(
            bind_text(QLabel(), "高峰时段 1"),
            self._peak_period_row(
                self.deepseek_peak_period_1_start, self.deepseek_peak_period_1_end
            ),
        )
        peak_form.addRow(
            bind_text(QLabel(), "高峰时段 2"),
            self._peak_period_row(
                self.deepseek_peak_period_2_start, self.deepseek_peak_period_2_end
            ),
        )
        weekday_row = QWidget()
        weekday_layout = QGridLayout(weekday_row)
        weekday_layout.setContentsMargins(0, 0, 0, 0)
        weekday_layout.setSpacing(10)
        self.deepseek_peak_weekday_checks = []
        for index, name in enumerate(("周一", "周二", "周三", "周四", "周五", "周六", "周日")):
            check = bind_text(_SettingsCheckBox(), name)
            self.deepseek_peak_weekday_checks.append(check)
            weekday_layout.addWidget(check, index // 3, index % 3)
        weekday_layout.setColumnStretch(3, 1)
        self.deepseek_peak_weekday_label = bind_text(QLabel(), "高峰适用日")
        peak_form.addRow(self.deepseek_peak_weekday_label, weekday_row)

        offpeak_picker = QWidget()
        offpeak_picker_layout = QHBoxLayout(offpeak_picker)
        offpeak_picker_layout.setContentsMargins(0, 0, 0, 0)
        offpeak_picker_layout.setSpacing(8)
        self.deepseek_offpeak_start_date = self._offpeak_date_edit()
        self.deepseek_offpeak_end_date = self._offpeak_date_edit()
        self.deepseek_offpeak_add_button = bind_text(QPushButton(), "添加范围")
        self.deepseek_offpeak_add_button.clicked.connect(self._add_offpeak_date_range)
        offpeak_picker_layout.addWidget(self.deepseek_offpeak_start_date)
        offpeak_picker_layout.addWidget(bind_text(QLabel(), "至"))
        offpeak_picker_layout.addWidget(self.deepseek_offpeak_end_date)
        offpeak_picker_layout.addStretch(1)
        peak_form.addRow(bind_text(QLabel(), "添加空闲日期"), offpeak_picker)
        offpeak_add_row = QHBoxLayout()
        offpeak_add_row.addWidget(self.deepseek_offpeak_add_button)
        offpeak_add_row.addStretch(1)
        peak_form.addRow("", offpeak_add_row)

        self.deepseek_offpeak_dates = QLineEdit()
        bind_text(
            self.deepseek_offpeak_dates,
            "日期用英文逗号分隔；范围格式为 YYYY-MM-DD..YYYY-MM-DD",
            method="setPlaceholderText",
        )
        self.deepseek_offpeak_dates.textEdited.connect(self._schedule_save)
        peak_form.addRow(bind_text(QLabel(), "已配置日期"), self.deepseek_offpeak_dates)

        official_actions = QWidget()
        official_actions_layout = QVBoxLayout(official_actions)
        official_actions_layout.setContentsMargins(0, 0, 0, 0)
        official_actions_layout.setSpacing(8)
        self.deepseek_offpeak_official_button = bind_text(
            QPushButton(), "载入 2026 官方节假日"
        )
        self.deepseek_offpeak_official_button.clicked.connect(
            self._load_official_offpeak_dates
        )
        self.deepseek_offpeak_source_button = bind_text(QPushButton(), "查看国务院通知")
        self.deepseek_offpeak_source_button.clicked.connect(
            lambda: self._open_external_url(_deepseek_2026_holiday_notice_url())
        )
        official_actions_layout.addWidget(self.deepseek_offpeak_official_button, 0, Qt.AlignmentFlag.AlignLeft)
        official_actions_layout.addWidget(self.deepseek_offpeak_source_button, 0, Qt.AlignmentFlag.AlignLeft)
        peak_form.addRow(bind_text(QLabel(), "官方日历"), official_actions)
        peak_layout.addWidget(self.peak_options)
        self.deepseek_peak_hint = bind_text(
            QLabel(),
            "按北京时间判断；默认周一至周五为高峰适用日，周末（含调休上班）和上方日期全天为空闲时段。日期可用英文逗号分隔，连续日期使用两个英文句点连接。",
        )
        self.deepseek_peak_hint.setWordWrap(True)
        self.deepseek_peak_hint.setProperty("tone", "muted")
        self.deepseek_peak_hint.setStyleSheet("font-size: 12px;")
        peak_layout.addWidget(self.deepseek_peak_hint)
        content_layout.addWidget(self.deepseek_peak_pricing_card)
        content_layout.addStretch(1)
        add_tab(self.tabs, self.scroll_area, "账户连接")
        self._settings_pages["账户连接"] = self.scroll_area

        # 将同属账户管理的入口相邻排列，更新与关于保留在导航末尾。
        self.account_profiles_page = None
        self._profiles_layout = self._add_settings_page("多账户", "独立管理同一平台的多个连接，不修改默认连接或 CLI 登录。")
        self._profiles_tab_index = self.tabs.count() - 1
        self.account_profiles_check = _SettingsSwitch("启用多账户")
        self._add_switch_row(
            self._profiles_layout, "启用多账户",
            "关闭后停止所有账户档案的采集与展示，保留已有配置。", self.account_profiles_check,
        )
        self.cc_switch_check = _SettingsSwitch("连接 CC Switch")
        self._add_switch_row(
            self._profiles_layout, "连接 CC Switch",
            "自动发现并采集 CC Switch 账号；关闭后停止连接和自动启动，保留账号配置。", self.cc_switch_check,
        )

        appearance_layout = self._add_settings_page("外观", "")

        self.language_combo = _SettingsComboBox()
        for language, label in LANGUAGES:
            # 语言自称保持原文，误选语言后仍能找到熟悉的选项。
            if language == "system":
                add_item(self.language_combo, label, language)
            else:
                self.language_combo.addItem(label, language)
        self.language_combo.setCurrentIndex(max(0, self.language_combo.findData(
            config_manager.get("UI_LANGUAGE", "system")
        )))
        bind_text(self.language_combo, "选择后立即生效并保存，不影响其他未提交的设置。", method="setToolTip")
        self.language_combo.currentIndexChanged.connect(self._on_language_changed)
        theme_card = self._appearance_card("主题")
        appearance_layout.addWidget(theme_card)
        # 沿用已有主题选择模型与保存/回滚信号，三枚可视按钮共用同一个当前值。
        self.theme_combo = _SettingsComboBox(theme_card)
        self.theme_combo.hide()
        bind_text(self.theme_combo, "主题与调色盘会立即应用并保存", method="setToolTip")
        choices = QHBoxLayout()
        choices.setSpacing(6)
        self._theme_choices = QButtonGroup(self)
        for index, (mode, name) in enumerate((("system", "跟随系统"), ("light", "浅色"), ("dark", "深色"))):
            add_item(self.theme_combo, name, mode)
            choice = bind_text(QToolButton(), name)
            choice.setObjectName("settingsThemeChoice")
            choice.setIcon(_theme_choice_icon(mode))
            choice.setIconSize(QSize(46, 24))
            choice.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextUnderIcon)
            choice.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
            choice.setCheckable(True)
            choice.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
            choice.setCursor(Qt.CursorShape.PointingHandCursor)
            self._theme_choices.addButton(choice, index)
            choices.addWidget(choice, 1)
        self._theme_choices.idClicked.connect(self.theme_combo.setCurrentIndex)
        theme_card.layout().addLayout(choices)

        material_card = self._appearance_card("窗口材质")
        appearance_layout.addWidget(material_card)
        self.glass_effect_check = _SettingsSwitch("使用系统磨砂")
        self._glass_control = self._appearance_row("使用系统磨砂", self.glass_effect_check)
        material_card.layout().addWidget(self._glass_control)
        self._basic_description = bind_text(QLabel(), "系统磨砂不可用，可调节背景透出的程度。")
        self._basic_description.setWordWrap(True)
        self._basic_description.setProperty("tone", "muted")
        self._basic_title = bind_text(QLabel(), "基础面板")
        material_card.layout().addWidget(self._basic_title)
        material_card.layout().addWidget(self._basic_description)
        self._solid_hint = bind_text(QLabel(), "当前使用实色背景。")
        self._solid_hint.setProperty("tone", "muted")
        material_card.layout().addWidget(self._solid_hint)
        self.panel_opacity_slider = QSlider(Qt.Orientation.Horizontal)
        self.panel_opacity_slider.setRange(70, 100)
        self.basic_transparency_slider = QSlider(Qt.Orientation.Horizontal)
        self.basic_transparency_slider.setRange(0, 25)
        self.panel_opacity_label = QLabel()
        self.basic_transparency_label = QLabel()
        for source, slider, number in (("背景不透明度", self.panel_opacity_slider, self.panel_opacity_label),
                                      ("背景透明度", self.basic_transparency_slider, self.basic_transparency_label)):
            slider.setPageStep(5)
            bind_text(slider, source, method="setAccessibleName")
            bind_text(slider, "仅调整展开面板背景，不降低文字和控件清晰度", method="setToolTip")
            number.setFixedWidth(37)
            number.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
            controls = QWidget()
            control_layout = QHBoxLayout(controls)
            control_layout.setContentsMargins(0, 0, 0, 0)
            control_layout.addWidget(slider, 1)
            control_layout.addWidget(number)
            row = self._appearance_row(source, controls)
            material_card.layout().addWidget(row)
            if slider is self.panel_opacity_slider:
                self._opacity_row = row
            else:
                self._basic_row = row
        self._material_available = acrylic_supported()
        self.glass_effect_check.toggled.connect(self._sync_material_controls)
        self.basic_transparency_slider.valueChanged.connect(self._preview_basic_transparency)
        self.basic_transparency_slider.sliderReleased.connect(self._commit_basic_transparency)

        color_card = self._appearance_card("主题色")
        appearance_layout.addWidget(color_card)
        accent_layout = QHBoxLayout()
        accent_layout.setSpacing(6)
        self._preset_buttons = {}
        for name, hex_color in (("蓝色", "#3478F6"), ("紫色", "#8B5CF6"), ("绿色", "#10B981"), ("橙色", "#F97316")):
            swatch = _AccentPresetButton(hex_color)
            swatch.setObjectName("settingsAccentPreset")
            bind_text(swatch, name, method="setAccessibleName")
            bind_text(swatch, name, method="setToolTip")
            swatch.clicked.connect(lambda _checked=False, value=hex_color: self._pick_accent_preset(value))
            self._preset_buttons[hex_color] = swatch
            accent_layout.addWidget(swatch)
        accent_layout.addStretch(1)
        self.accent_color_edit = QLineEdit()
        bind_text(self.accent_color_edit, "#RRGGBB", method="setPlaceholderText")
        self.accent_color_edit.setMaxLength(7)
        self.accent_color_edit.setMaximumWidth(98)
        bind_text(self.accent_color_edit, "输入完整的十六进制主题主色", method="setToolTip")
        self.accent_color_button = QPushButton()
        self.accent_color_button.setFixedWidth(36)
        bind_text(self.accent_color_button, "打开颜色选择器", method="setToolTip")
        bind_text(self.accent_color_button, "选择主题主色", method="setAccessibleName")
        accent_layout.addWidget(self.accent_color_edit)
        accent_layout.addWidget(self.accent_color_button)
        color_card.layout().addLayout(accent_layout)
        self.sync_accent_check = bind_text(_SettingsCheckBox(), "深浅模式使用相同主题色")
        bind_text(self.sync_accent_check, "默认同步主色；取消勾选后可分别设置，面板透明度始终独立。", method="setToolTip")
        color_card.layout().addWidget(self.sync_accent_check)
        self.ball_size_hint = bind_text(QLabel(), "悬停在悬浮球上时，滚动鼠标滚轮即可调整大小。")
        self.ball_size_hint.setWordWrap(True)
        self.ball_size_hint.setProperty("tone", "muted")
        self.reset_appearance_button = bind_text(QPushButton(), "恢复当前主题默认配置")
        bind_text(self.reset_appearance_button, "重置当前主题；开启主色同步时同时同步另一模式的主色。", method="setToolTip")
        appearance_layout.addWidget(self.reset_appearance_button, 0, Qt.AlignmentFlag.AlignRight)
        appearance_layout.addStretch(1)

        behavior_layout = self._add_settings_page("悬浮与启动", "")
        floating_card = PanelCard()
        behavior_layout.addWidget(floating_card)
        self.floating_style_combo = _SettingsComboBox()
        add_item(self.floating_style_combo, "悬浮球", "ball")
        add_item(self.floating_style_combo, "轻底细环", "light_ring")
        add_item(self.floating_style_combo, "胶囊", "pill")
        floating_card.layout().addWidget(self._appearance_row("悬浮样式", self.floating_style_combo))
        floating_card.layout().addWidget(self.ball_size_hint)
        self.ring_sources_widget = QWidget()
        ring_sources_layout = QVBoxLayout(self.ring_sources_widget)
        ring_sources_layout.setContentsMargins(0, 0, 0, 0)
        ring_sources_layout.setSpacing(10)
        for text in (
            "细环跟随收藏的平台，没有收藏时显示当前平台。",
            "外环和数字显示主额度剩余量，内环显示同组周额度。",
            "悬停在轻底细环上时，按住 Ctrl 并滚动鼠标滚轮即可调整宽度。",
        ):
            hint = bind_text(QLabel(), text)
            hint.setWordWrap(True)
            hint.setProperty("tone", "muted")
            ring_sources_layout.addWidget(hint)
        self.ring_follow_theme_check = bind_text(_SettingsCheckBox(), "圆环颜色跟随主题")
        ring_sources_layout.addWidget(self.ring_follow_theme_check)
        self.ring_color_row = QWidget()
        ring_color_layout = QHBoxLayout(self.ring_color_row)
        ring_color_layout.setContentsMargins(0, 0, 0, 0)
        ring_color_layout.addWidget(bind_text(QLabel(), "圆环自定义颜色"))
        self.ring_color_edit = QLineEdit()
        self.ring_color_edit.setMaxLength(7)
        bind_text(self.ring_color_edit, "#RRGGBB", method="setPlaceholderText")
        self.ring_color_button = bind_text(QPushButton(), "选择颜色")
        ring_color_layout.addWidget(self.ring_color_edit, 1)
        ring_color_layout.addWidget(self.ring_color_button)
        ring_sources_layout.addWidget(self.ring_color_row)
        self.ring_follow_theme_check.toggled.connect(self.ring_color_row.setHidden)
        self.ring_color_edit.textEdited.connect(self._schedule_save)
        self.ring_color_button.clicked.connect(self._choose_ring_color)
        floating_card.layout().addWidget(self.ring_sources_widget)
        self.floating_style_combo.currentIndexChanged.connect(self._sync_floating_style_controls)
        self.edge_hide_check = _SettingsSwitch("贴边自动隐藏")
        self._edge_hide_row = self._add_switch_row(
            behavior_layout, "贴边自动隐藏", "靠近屏幕边缘时隐藏悬浮球", self.edge_hide_check
        )
        self.quota_ring_counterclockwise_check = _SettingsSwitch("周额度环逆时针")
        self._ring_direction_row = self._add_switch_row(
            behavior_layout,
            "周额度环逆时针",
            "开启后逆时针显示周额度；关闭时顺时针显示",
            self.quota_ring_counterclockwise_check,
        )
        self.autostart_check = _SettingsSwitch(f"开机后自动运行 {APP_DISPLAY_NAME}")
        self._add_switch_row(
            behavior_layout, "开机自动运行", f"登录 Windows 后启动 {APP_DISPLAY_NAME}",
            self.autostart_check,
        )
        behavior_layout.addStretch(1)

        pet_layout = self._add_settings_page(
            "桌宠", "下载安装桌宠扩展包后可启用；扩展独立更新，不影响主程序。"
        )
        self._pet_tab_index = self.tabs.count() - 1
        self.vpet_check = _SettingsSwitch("启用桌宠")
        self._add_switch_row(
            pet_layout, "启用桌宠",
            "启用后显示桌宠，可选择同时显示悬浮球。", self.vpet_check
        )
        self.vpet_show_ball_check = _SettingsSwitch("同时显示悬浮球")
        self._add_switch_row(
            pet_layout, "同时显示悬浮球",
            "开启后，桌宠运行时仍显示悬浮球。", self.vpet_show_ball_check
        )
        role_card = self._appearance_card("角色")
        pet_layout.addWidget(role_card)
        self.pet_vpet_button = bind_text(QPushButton(), "安装")
        self.pet_whale_button = bind_text(QPushButton(), "下载鲸鱼娘")
        self.pet_vpet_default_button = bind_text(QPushButton(), "设为默认")
        self.pet_whale_default_button = bind_text(QPushButton(), "设为默认")
        self.pet_bailong_button = bind_text(QPushButton(), "安装")
        self.pet_bailong_default_button = bind_text(QPushButton(), "设为默认")
        self.pet_bailong_button.clicked.connect(lambda: self._manage_pet_character("bailong"))
        self.pet_bailong_default_button.clicked.connect(lambda: self._select_pet_default("bailong"))
        self.pet_vpet_button.clicked.connect(lambda: self._manage_pet_character("vpet"))
        self.pet_whale_button.clicked.connect(lambda: self._manage_pet_character("whale"))
        self.pet_vpet_default_button.clicked.connect(lambda: self._select_pet_default("vpet"))
        self.pet_whale_default_button.clicked.connect(lambda: self._select_pet_default("whale"))
        pet_role_rows = QGridLayout()
        pet_role_rows.setSpacing(8)
        pet_role_rows.setColumnStretch(1, 1)
        for index, (label, character, button, default_button) in enumerate((
            ("萝莉斯", "vpet", self.pet_vpet_button, self.pet_vpet_default_button),
            ("鲸鱼娘", "whale", self.pet_whale_button, self.pet_whale_default_button),
            ("小龙娘", "bailong", self.pet_bailong_button, self.pet_bailong_default_button),
        )):
            portrait = QLabel()
            portrait.setPixmap(_pet_character_icon(character).pixmap(34, 34))
            title = bind_text(QLabel(), label)
            title.setWordWrap(True)
            title.setObjectName("settingsField")
            for action in (button, default_button):
                bind_text(action, label, method="setAccessibleDescription")
            pet_role_rows.addWidget(portrait, index, 0)
            pet_role_rows.addWidget(title, index, 1)
            pet_role_rows.addWidget(button, index, 2)
            pet_role_rows.addWidget(default_button, index, 3)
        role_card.layout().addLayout(pet_role_rows)
        self.pet_character_hint = bind_text(QLabel(), "选择默认角色后在下次启用桌宠时生效；多开请使用桌宠右键菜单。")
        self.pet_character_hint.setWordWrap(True)
        self.pet_character_hint.setProperty("tone", "muted")
        role_card.layout().addWidget(self.pet_character_hint)
        pet_update_card = self._appearance_card("桌宠更新")
        pet_update_layout = pet_update_card.layout()
        self.pet_version_label = QLabel()
        self.pet_version_label.setWordWrap(True)
        self.pet_version_label.setProperty("tone", "muted")
        pet_update_layout.addWidget(self._appearance_row("当前版本", self.pet_version_label))
        self.pet_channel_combo = _SettingsComboBox()
        add_item(self.pet_channel_combo, "正式版", "stable")
        add_item(self.pet_channel_combo, "体验版", "prerelease")
        pet_update_layout.addWidget(self._appearance_row("更新通道", self.pet_channel_combo))
        self.pet_channel_combo.activated.connect(self._on_pet_channel_changed)
        self.pet_status_label = QLabel()
        self.pet_status_label.setWordWrap(True)
        self.pet_status_label.setProperty("tone", "muted")
        pet_update_layout.addWidget(self.pet_status_label)
        pet_actions = QHBoxLayout()
        pet_actions.setSpacing(6)
        self.pet_uninstall_button = bind_text(QPushButton(), "卸载桌宠扩展包")
        self.pet_cancel_button = bind_text(QPushButton(), "取消下载")
        self.pet_check_button = bind_text(QPushButton(), "检查更新")
        self.pet_update_button = bind_text(QPushButton(), "下载并更新")
        self.pet_uninstall_button.clicked.connect(self._uninstall_pet)
        self.pet_cancel_button.clicked.connect(self._cancel_pet_download)
        self.pet_check_button.clicked.connect(lambda: self._start_pet_task("check"))
        self.pet_update_button.clicked.connect(self._update_pet)
        pet_actions.addStretch(1)
        self.pet_update_button.setObjectName("settingsAction")
        for button in (self.pet_update_button, self.pet_check_button, self.pet_cancel_button):
            pet_actions.addWidget(button)
        pet_update_layout.addLayout(pet_actions)
        pet_uninstall_row = QHBoxLayout()
        pet_uninstall_row.addWidget(self.pet_uninstall_button)
        pet_uninstall_row.addStretch(1)
        pet_update_layout.addLayout(pet_uninstall_row)
        pet_layout.addWidget(pet_update_card)
        self.pet_source_label = bind_text(QLabel(), lambda: tr(
            "桌宠源码来源：{link}",
            link='<a href="https://github.com/LorisYounger/VPet">LorisYounger/VPet</a>',
        ))
        self.pet_source_label.setWordWrap(True)
        self.pet_source_label.setOpenExternalLinks(True)
        pet_layout.addWidget(self.pet_source_label)
        self.bailong_source_label = bind_text(QLabel(), lambda: tr(
            "小龙娘角色素材来源：{link}（v0.5.1，35 段透明动画）",
            link='<a href="https://github.com/jingh12312-rgb/bailong-desktop-pet">'
                 'jingh12312-rgb/bailong-desktop-pet</a>',
        ))
        self.bailong_source_label.setWordWrap(True)
        self.bailong_source_label.setOpenExternalLinks(True)
        pet_layout.addWidget(self.bailong_source_label)
        pet_layout.addStretch(1)

        runtime_layout = self._add_settings_page("采集与统计", "")
        runtime_card = PanelCard()
        runtime_layout.addWidget(runtime_card)
        self.refresh_seconds = _SettingsSpinBox()
        self.refresh_seconds.setRange(5, 3600)
        bind_text(self.refresh_seconds, " 秒", method='setSuffix')
        runtime_card.layout().addWidget(self._appearance_row("刷新间隔", self.refresh_seconds))
        source_card = self._appearance_card("后台采集")
        runtime_layout.addWidget(source_card)
        background_provider_widget = QWidget()
        # 供应商增多时按行排布，避免后台同步选项把设置窗口撑出屏幕。
        background_provider_layout = QGridLayout(background_provider_widget)
        background_provider_layout.setContentsMargins(0, 0, 0, 0)
        background_provider_layout.setVerticalSpacing(3)
        background_provider_layout.setHorizontalSpacing(12)
        self.background_provider_checks: dict[str, QCheckBox] = {}
        for index, (provider_id, provider_name) in enumerate(list_providers()):
            check = bind_text(_SettingsCheckBox(), provider_name)
            bind_text(check, "勾选后，即使不是当前数据来源也会在后台定时获取", method='setToolTip')
            self.background_provider_checks[provider_id] = check
            background_provider_layout.addWidget(check, index // 3, index % 3)
        source_layout = source_card.layout()
        hint = bind_text(QLabel(), "勾选的平台和账户会在后台定时刷新。细环显示的平台由收藏决定。")
        hint.setWordWrap(True)
        hint.setProperty("tone", "muted")
        source_layout.addWidget(hint)
        source_layout.addWidget(background_provider_widget)
        self.ring_profile_choices = QVBoxLayout()
        self.ring_profile_choices.setContentsMargins(0, 0, 0, 0)
        self.ring_profile_checks = {}
        source_layout.addLayout(self.ring_profile_choices)
        self._refresh_ring_profile_choices()
        self.profile_list_changed.connect(self._refresh_ring_profile_choices)
        chart_card = PanelCard(spacing=6)
        runtime_layout.addWidget(chart_card)
        self.minute_usage_interval_minutes = _SettingsSpinBox()
        self.minute_usage_interval_minutes.setRange(1, 60)
        bind_text(self.minute_usage_interval_minutes, " 分钟", method='setSuffix')
        bind_text(self.minute_usage_interval_minutes, "仅合并分时图的展示粒度，底层分钟数据和刷新频率保持不变", method='setToolTip')
        chart_card.layout().addWidget(self._appearance_row("分时统计间隔", self.minute_usage_interval_minutes))
        self.minute_usage_chart_type = _SettingsComboBox()
        add_item(self.minute_usage_chart_type, "柱状图", "bar")
        add_item(self.minute_usage_chart_type, "折线图", "line")
        bind_text(self.minute_usage_chart_type, "切换今日分时主图和全天导航的展示样式", method='setToolTip')
        chart_card.layout().addWidget(self._appearance_row("分时图表样式", self.minute_usage_chart_type))
        self.minute_usage_retention_days = _SettingsSpinBox()
        self.minute_usage_retention_days.setRange(1, 365)
        bind_text(self.minute_usage_retention_days, " 天", method='setSuffix')
        bind_text(self.minute_usage_retention_days, "界面展示最近 N 天分时估算数据；本地数据保留双倍宽限期，超过 2N 天后才自动清理", method='setToolTip')
        chart_card.layout().addWidget(self._appearance_row("分时数据保留天数", self.minute_usage_retention_days))
        runtime_layout.addStretch(1)

        storage_layout = self._add_settings_page("数据存储", "")
        language_card = PanelCard()
        language_card.layout().addWidget(self._appearance_row("Language / 语言", self.language_combo))
        storage_layout.addWidget(language_card)
        directory_card = self._appearance_card("应用数据目录")
        storage_layout.addWidget(directory_card)
        data_dir_layout = QHBoxLayout()
        data_dir_layout.setSpacing(8)
        self.data_dir_edit = QLineEdit()
        self.data_dir_edit.setReadOnly(True)
        bind_text(self.data_dir_edit, "应用数据目录", method="setAccessibleName")
        bind_text(self.data_dir_edit, "配置、数据库、日志、更新缓存和专用浏览器会话的保存目录", method='setToolTip')
        self.data_dir_browse_button = bind_text(QPushButton(), "选择…")
        self.data_dir_browse_button.setObjectName("settingsAction")
        self.data_dir_browse_button.clicked.connect(self._choose_data_dir)
        self.data_dir_default_button = bind_text(QPushButton(), "恢复默认")
        self.data_dir_default_button.clicked.connect(self._restore_default_data_dir)
        directory_card.layout().addWidget(self.data_dir_edit)
        data_dir_layout.addStretch(1)
        data_dir_layout.addWidget(self.data_dir_browse_button)
        data_dir_layout.addWidget(self.data_dir_default_button)
        self.data_dir_status = QLabel()
        self.data_dir_status.setWordWrap(True)
        self.data_dir_status.setProperty("tone", "muted")
        directory_card.layout().addWidget(self.data_dir_status)
        directory_card.layout().addLayout(data_dir_layout)
        storage_layout.addStretch(1)

        update_page_layout = self._add_settings_page("更新与关于", "")
        self.update_card = self._appearance_card("软件更新")
        update_layout = self.update_card.layout()
        self.current_version_label = QLabel()
        self.current_version_label.setProperty("tone", "muted")
        self.auto_check_updates = _SettingsSwitch("启动后自动检查")
        bind_text(self.auto_check_updates, "同时检查已安装的桌宠扩展，确认后更新。", method="setToolTip")
        self.update_channel_combo = _SettingsComboBox()
        add_item(self.update_channel_combo, "正式版", "stable")
        add_item(self.update_channel_combo, "预发布版", "prerelease")
        self.update_status_label = QLabel()
        self.update_status_label.setWordWrap(True)
        self.update_status_label.setProperty("tone", "muted")
        update_layout.addWidget(self._appearance_row("当前版本", self.current_version_label))
        update_layout.addWidget(self._appearance_row("启动后自动检查", self.auto_check_updates))
        update_layout.addWidget(self._appearance_row("更新通道", self.update_channel_combo))
        update_layout.addWidget(self.update_status_label)

        update_actions = QHBoxLayout()
        update_actions.setContentsMargins(0, 0, 0, 0)
        update_actions.setSpacing(8)
        self.check_updates_button = bind_text(QPushButton(), "检查更新")
        self.check_updates_button.setObjectName("settingsAction")
        self.check_updates_button.clicked.connect(self._check_updates)
        self.skip_update_button = bind_text(QPushButton(), "跳过当前版本")
        self.skip_update_button.clicked.connect(self._skip_current_update)
        self.project_homepage_button = bind_text(QPushButton(), "GitHub 项目主页")
        self.project_homepage_button.clicked.connect(self._open_project_homepage)
        update_actions.addStretch(1)
        update_actions.addWidget(self.skip_update_button)
        update_actions.addWidget(self.check_updates_button)
        update_layout.addLayout(update_actions)
        update_page_layout.addWidget(self.update_card)
        # 常驻入口比弹窗索要 Star 更克制，也让安装版用户能随时找到源码和反馈渠道。
        project_hint = bind_text(QLabel(), "如果 TokenMeter 对你有帮助，欢迎在 GitHub 点 Star，帮助更多人发现它。")
        project_hint.setWordWrap(True)
        project_hint.setProperty("tone", "muted")
        project_card = self._appearance_card(APP_DISPLAY_NAME)
        project_card.layout().addWidget(project_hint)
        project_card.layout().addWidget(self.project_homepage_button, 0, Qt.AlignmentFlag.AlignRight)
        update_page_layout.addWidget(project_card)
        update_page_layout.addStretch(1)

        reminder_layout = self._add_settings_page("提醒规则", "")
        self.quota_alert_check = _SettingsSwitch("低额度提醒")
        self.quota_forecast_check = _SettingsSwitch("显示额度消耗预测")
        self.codex_reset_alert_check = _SettingsSwitch("Codex 公开重置提醒")
        alert_options = QWidget()
        for control, hint in (
            (self.quota_alert_check, "仅在成功刷新后提醒，同一低额度状态不会重复打扰。"),
            (self.codex_reset_alert_check, "显示 TIBO 社区重置动态并提醒新消息，不代表个人额度到账。"),
            (self.quota_forecast_check, "至少积累 10 分钟有效样本后显示估计；不会推算剩余请求数。"),
        ):
            card = self._add_switch_row(reminder_layout, control.text(), hint, control)
            if control is self.quota_alert_check:
                card.layout().addWidget(alert_options)

        # 恢复和静默只作用于低额度提醒。关闭父开关仅收起选项，保留用户上次的阈值和静默时间。
        options = QVBoxLayout(alert_options)
        options.setContentsMargins(0, 0, 0, 0)
        options.setSpacing(6)
        divider = QFrame()
        divider.setObjectName("divider")
        divider.setFixedHeight(1)
        options.addWidget(divider)
        self.quota_alert_threshold = _SettingsSpinBox()
        self.quota_alert_threshold.setRange(1, 50)
        self.quota_alert_threshold.setSuffix("%")
        self.quota_alert_threshold.setFixedWidth(96)
        bind_text(self.quota_alert_threshold, "提醒阈值", method="setAccessibleName")
        options.addWidget(self._appearance_row("剩余不高于", self.quota_alert_threshold))
        self.quota_recovery_check = _SettingsCheckBox()
        self.quota_alert_threshold.valueChanged.connect(self._update_recovery_label)
        self._update_recovery_label(self.quota_alert_threshold.value())
        bind_text(self.quota_recovery_check, "需先启用低额度提醒；只在成功获取恢复后的额度时通知。", method="setToolTip")
        options.addWidget(self.quota_recovery_check)
        self.quota_quiet_check = bind_text(_SettingsCheckBox(), "额度通知静默时段")
        options.addWidget(self.quota_quiet_check)
        self.quota_quiet_start = self._peak_time_edit()
        self.quota_quiet_end = self._peak_time_edit()
        quiet_row = self._peak_period_row(self.quota_quiet_start, self.quota_quiet_end)
        options.addWidget(quiet_row)
        for switch, dependent in ((self.quota_alert_check, alert_options), (self.quota_quiet_check, quiet_row)):
            switch.toggled.connect(dependent.setEnabled)
            switch.toggled.connect(dependent.setVisible)
            dependent.setEnabled(False)
            dependent.hide()
        reminder_layout.addStretch(1)
        self.home = SettingsHome()
        home_scroll = QScrollArea()
        home_scroll.setFrameShape(QFrame.Shape.NoFrame)
        home_scroll.setWidgetResizable(True)
        home_scroll.setWidget(self.home)
        self.home.setAutoFillBackground(False)
        add_tab(self.tabs, home_scroll, "设置")
        self._settings_pages["设置"] = home_scroll
        self.home.page_requested.connect(self.open_section)
        # 「+N」只展开已配置列表，主面板「+」仍可直接添加新平台。
        self.home.more.clicked.connect(lambda: self.provider_combo.showPopup(configured_only=True))
        self.home.provider_requested.connect(self._view_provider_connection)
        self.section_tabs.currentChanged.connect(self._switch_section_tab)
        self.tabs.currentChanged.connect(self._ensure_account_profiles)

        root.addWidget(self.tabs, 1)
        self.tabs.currentChanged.connect(self._sync_navigation)
        self._load_values()
        self.theme_combo.currentIndexChanged.connect(self._on_theme_changed)
        self.sync_accent_check.toggled.connect(self._on_accent_sync_changed)
        self.accent_color_edit.textChanged.connect(self._on_appearance_edited)
        self.accent_color_edit.editingFinished.connect(self._finish_accent_edit)
        self.accent_color_button.clicked.connect(self._choose_accent_color)
        self.panel_opacity_slider.valueChanged.connect(self._on_appearance_edited)
        self.panel_opacity_slider.sliderReleased.connect(self._commit_appearance)
        self.reset_appearance_button.clicked.connect(self._reset_appearance)
        theme_controller().changed.connect(self._on_theme_state_changed)
        self._bind_update_controller()
        self._refresh_pet_controls()
        self._sync_window_size()
        self._connect_autosave()
        self._autosave_ready = True
        self.show_home()
        controller = language_controller()
        if controller is not None:
            controller.changed.connect(self._on_language_state_changed)

    def _ensure_account_profiles(self, index):
        if index != self._profiles_tab_index or self.account_profiles_page is not None:
            return
        # 档案管理属于账户设置；仅切换到此页时加载，避免打开外观设置也启动账号采集。
        from ui.account_profiles import AccountProfilesPage

        self.account_profiles_page = AccountProfilesPage(
            self, embedded_settings=True, monitor=self.profile_monitor)
        self.account_profiles_page.quota_observed.connect(self.profile_quota_observed)
        self.account_profiles_page.profiles_changed.connect(self.profile_list_changed)
        self.account_profiles_page.layout().setContentsMargins(0, 0, 0, 0)
        # 档案列表的滚动区会自动填充不透明背景，嵌入设置时让它透出同一张玻璃卡片。
        self.account_profiles_page.content.setAutoFillBackground(False)
        self.account_profiles_page.empty.setProperty("tone", "muted")
        profiles_card = PanelCard()
        profiles_card.layout().addWidget(self.account_profiles_page)
        self._profiles_layout.addWidget(profiles_card, 1)
        self._sync_window_size()

    def show_home(self) -> None:
        home = self._settings_pages["设置"]
        if self.tabs.currentWidget() is home:
            self._sync_navigation()
        else:
            self.tabs.setCurrentWidget(home)

    def open_section(self, route: str) -> None:
        if route in self._SECTION_PAGES:
            title = self._SECTION_PAGES[route][1][0]
        else:
            title = {"connections": "账户连接", "appearance": "外观"}[route]
        page = self._settings_pages[title]
        page.verticalScrollBar().setValue(0)
        self.tabs.setCurrentWidget(page)

    def navigate_back(self) -> bool:
        current = self.tabs.currentWidget()
        if current is self._settings_pages["设置"]:
            return False
        self.flush_pending_saves()
        if current is self._settings_pages["多账户"]:
            self.open_section("connections")
        else:
            self.show_home()
        return True

    def _switch_section_tab(self, index: int) -> None:
        if 0 <= index < len(self._section_choices):
            self.tabs.setCurrentWidget(self._settings_pages[self._section_choices[index]])

    def _sync_navigation(self, *_args) -> None:
        current = self.tabs.currentWidget()
        if current is not self.scroll_area and (self._openai_acquire_token is not None or self._openai_manual_form is not None):
            # 返回首页不会隐藏整个设置窗口，离开时也要撤销验证任务并清空临时输入。
            self.cancel_openai_acquisition()
        title = next(name for name, page in self._settings_pages.items() if current is page)
        self._section_choices = ()
        for heading, choices in self._SECTION_PAGES.values():
            if title in choices:
                self._section_choices = choices
                with QSignalBlocker(self.section_tabs):
                    for index, name in enumerate(choices):
                        self.section_tabs.setTabText(index, tr(name))
                    self.section_tabs.setCurrentIndex(choices.index(title))
                title = heading
                break
        self.section_tabs.setVisible(bool(self._section_choices))
        is_home = current is self._settings_pages["设置"]
        if not self._embedded:
            self.navigation_back.setVisible(not is_home)
            self.navigation_title.setText(tr(title))
        if is_home:
            self._refresh_home_state()
        elif current is self.scroll_area:
            # 从主面板切换收藏后，连接页可能仍复用上次的表单。
            self._sync_provider_pin()
        self.navigation_changed.emit(tr(title))
        self._sync_window_size()

    def _refresh_home_state(self) -> None:
        if not self.isVisible() or self.tabs.currentWidget() is not self._settings_pages["设置"]:
            return
        # 与平台选择器共用本机连接判定；不测试网络、不加载或重建任何凭据输入框。
        sources = configured_provider_ids()
        appearance = f"{self.theme_combo.currentText()} · {self.material_display_name()}"
        floating = self.floating_style_combo.currentText()
        floating += " · " + tr("开机自启" if self.autostart_check.isChecked() else "开机自启已关")
        if self.vpet_check.isChecked():
            floating += " · " + tr("桌宠已开")
        alerts = sum(check.isChecked() and check.isEnabled() for check in (
            self.quota_alert_check, self.quota_recovery_check, self.codex_reset_alert_check,
        ))
        collection = tr("每 {seconds} 秒刷新", seconds=self.refresh_seconds.value()) + " · " + (
            tr("已启用 {count} 项提醒", count=alerts) if alerts else tr("提醒已关")
        )
        storage = tr("待迁移数据目录" if config_manager.pending_data_dir() else "本地存储")
        system = " · ".join((
            dict(LANGUAGES)[current_language()], self.update_channel_combo.currentText(), storage,
        ))
        self.home.set_state(sources, appearance, floating, collection, system)

    def keyPressEvent(self, event) -> None:
        if (event.key() == Qt.Key.Key_Escape
                and not event.modifiers() & Qt.KeyboardModifier.ShiftModifier
                and self.navigate_back()):
            event.accept()
            return
        super().keyPressEvent(event)

    def open_account_profiles(self, profile_id=None):
        self.tabs.setCurrentIndex(self._profiles_tab_index)
        self._ensure_account_profiles(self._profiles_tab_index)
        self.account_profiles_page.reload_profiles()
        if profile_id:
            self.account_profiles_page.show_details(profile_id)

    def _sync_profile_controls(self) -> None:
        self.cc_switch_check.setEnabled(self.account_profiles_check.isChecked())
        try:
            profiles = profile_store.load_profiles()
        except (OSError, ValueError):
            profiles = []
        for profile in profiles:
            check = self.ring_profile_checks.get(profile["id"])
            if check is not None:
                # 只禁用选项，保留勾选，重新开启后继续使用原来的展示选择。
                check.setEnabled(profile_store.is_profile_enabled(profile))
        if self.account_profiles_page is not None:
            self.account_profiles_page.reload_profiles()

    def _refresh_pet_controls(self, message: str = "") -> None:
        busy = self._pet_worker is not None
        manifest = pet_extension.installed_manifest()
        characters = pet_extension.installed_characters()
        supports_characters = isinstance(manifest.get("character_resources"), dict) if manifest else False
        removable = any(path.exists() for path in pet_extension.removable_directories())
        selected = pet_extension.selected_character()
        # 只有校验完整的已安装扩展包才允许启用，不能把开发构建或旧安装目录当成下载完成。
        available = manifest is not None
        self.vpet_check.setEnabled(available and not busy)
        if not available:
            # 状态刷新只纠正显示，不触发自动保存去改写其他设置。
            with QSignalBlocker(self.vpet_check):
                self.vpet_check.setChecked(False)
        self.pet_uninstall_button.setEnabled(not busy and removable)
        for character, button, default_button in (
            ("vpet", self.pet_vpet_button, self.pet_vpet_default_button),
            ("whale", self.pet_whale_button, self.pet_whale_default_button),
            ("bailong", self.pet_bailong_button, self.pet_bailong_default_button),
        ):
            bind_text(button, "卸载" if character in characters else "安装")
            button.setEnabled(not busy and (not removable or supports_characters))
            button.setToolTip("" if not removable or supports_characters else
                              tr("请先更新桌宠扩展，才能单独管理角色"))
            bind_text(default_button, "当前默认" if character == selected and character in characters
                      else "设为默认")
            default_button.setEnabled(not busy and character in characters and character != selected)
        cancellable = busy and self._pet_worker.operation not in {"uninstall", "remove-character"}
        self.pet_cancel_button.setVisible(cancellable)
        self.pet_cancel_button.setEnabled(True)
        self.pet_check_button.setVisible(not cancellable)
        self.pet_check_button.setEnabled(not busy)
        self.pet_channel_combo.setEnabled(not busy)
        version = str(manifest.get("version") or "") if manifest else ""
        update_available = removable and self._pet_release is not None and (
            not version or compare_versions(version, self._pet_release.version) < 0
        )
        self.pet_update_button.setVisible(update_available)
        self.pet_update_button.setEnabled(not busy and removable and update_available)
        # 更新替换下载、取消替换检查，避免任务状态变化后把同一行挤成四五个按钮。
        self.pet_uninstall_button.setVisible(removable)
        role_names = "、".join(name for role, name in (("vpet", "萝莉斯"), ("whale", "鲸鱼娘"), ("bailong", "小龙娘"))
                              if role in characters)
        bind_text(self.pet_version_label, (f"v{version}（已安装：{role_names}）"
                                           if role_names else f"v{version}") if version else (
            "旧版（无版本号）" if manifest is not None else
            "不可用" if removable else "未安装"
        ))
        if not message:
            message = (
                tr("发现桌宠新版本 v{version}，可单独更新。",
                   version=self._pet_release.version) if update_available else
                "桌宠已是当前主程序可用的最新版本。" if available and self._pet_release is not None else
                "尚未检查桌宠更新。" if available else
                "桌宠扩展包不完整，请卸载后重新下载。" if removable else
                "未安装桌宠扩展包；默认使用原有悬浮球和面板，按需下载。"
            )
        bind_text(self.pet_status_label, message)

    def _select_pet_default(self, character: str) -> None:
        try:
            pet_extension.save_selected_character(character)
        except (OSError, ValueError) as exc:
            self._set_feedback(self.pet_character_hint,
                               tr("角色选择保存失败：{error}", error=str(exc)), "danger")
        else:
            self._set_feedback(self.pet_character_hint, "角色选择已保存；下次启用桌宠时生效。", "success")
            self._refresh_pet_controls()

    def _on_pet_channel_changed(self, _index: int) -> None:
        self._pet_release = None
        if self.update_controller is not None:
            self.update_controller.reset_pet_channel()
        self._refresh_pet_controls("尚未检查桌宠更新。")

    def _update_pet(self) -> None:
        if self._pet_worker is not None or self._pet_release is None:
            return
        installed = pet_extension.installed_manifest() or {}
        current = installed.get("version")
        if current and compare_versions(current, self._pet_release.version) >= 0:
            return
        answer = QMessageBox.question(
            self, tr("更新桌宠扩展包"),
            tr("将更新桌宠至 v{version}，期间暂停桌宠；主程序和主题保持不变。是否继续？",
               version=self._pet_release.version),
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        )
        if answer == QMessageBox.StandardButton.Yes:
            self._start_pet_task("update")

    def start_pet_update(self, release: PetReleaseInfo) -> None:
        if (self._pet_worker is not None
                or not any(path.exists() for path in pet_extension.removable_directories())):
            return
        manifest = pet_extension.installed_manifest() or {}
        version = manifest.get("version")
        if version and compare_versions(version, release.version) >= 0:
            return
        # 自动提示已取得确认；复用同一下载/回滚流程，并直接展示桌宠页的进度与取消入口。
        self._pet_release = release
        self.tabs.setCurrentIndex(self._pet_tab_index)
        self._start_pet_task("update")

    def _manage_pet_character(self, character: str) -> None:
        if self._pet_worker is not None:
            return
        installed = pet_extension.installed_characters()
        if character in installed and len(installed) == 1:
            self._uninstall_pet()
            return
        if not installed:
            answer = QMessageBox.question(
                self, tr("下载桌宠扩展包"),
                tr("将从 GitHub 下载所选角色和桌宠运行时，安装完成后可手动启用。是否继续？"),
                QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
                QMessageBox.StandardButton.No,
            )
            if answer == QMessageBox.StandardButton.Yes:
                self._start_pet_task("install", character)
            return
        adding = character not in installed
        name = {"whale": "鲸鱼娘", "bailong": "小龙娘"}.get(character, "萝莉斯")
        action = "下载" if adding else "删除"
        answer = QMessageBox.question(
            self, tr("管理桌宠角色"),
            tr("将{action}{name}；操作期间暂停桌宠，其它已安装角色会保留。是否继续？",
               action=action, name=name),
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        )
        if answer == QMessageBox.StandardButton.Yes:
            self._start_pet_task("add-character" if adding else "remove-character", character)

    def _uninstall_pet(self) -> None:
        if self._pet_worker is not None:
            return
        answer = QMessageBox.question(
            self, tr("卸载桌宠扩展包"),
            tr("卸载将关闭桌宠并恢复悬浮球；保留账户、用量数据和桌宠偏好。是否继续？"),
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        )
        if answer != QMessageBox.StandardButton.Yes or self._pet_worker is not None:
            return
        if self.update_controller is not None and self.update_controller.is_downloading():
            # 确认框期间主程序可能开始下载；在改写启用偏好之前再次检查互斥条件。
            QMessageBox.information(self, tr("软件更新"), tr("当前已有下载任务正在进行。"))
            return
        try:
            # 先持久化关闭状态并通知主窗口停止子进程，再删除文件，避免占用和重启后反复报错。
            config_manager.save_config({"VPET_ENABLED": False})
            self.vpet_check.setChecked(False)
            if self.on_saved:
                self.on_saved()
        except Exception as exc:
            self._refresh_pet_controls(f"桌宠扩展操作失败：{exc}")
            return
        self._start_pet_task("uninstall")

    def _start_pet_task(self, operation: str, character: str | None = None) -> None:
        if self._pet_worker is not None:
            return
        if operation == "update" and character is None:
            installed = pet_extension.installed_characters()
            if len(installed) == 1:
                character = next(iter(installed))
        if self.update_controller is not None:
            if self.update_controller.is_downloading():
                QMessageBox.information(self, tr("软件更新"), tr("当前已有下载任务正在进行。"))
                return
            # 安装器退出主程序前不能与扩展替换交叉执行，也不要在手动任务中弹出自动提示。
            self.update_controller.pet_task_active = True
        worker = PetExtensionWorker(
            operation, self, release=self._pet_release, character=character,
            channel=str(self.pet_channel_combo.currentData() or "stable"),
        )
        self._pet_worker = worker
        worker.progress_changed.connect(self._pet_progress)
        worker.finished.connect(self._pet_task_finished)
        if operation in {"update", "add-character", "remove-character"}:
            # 只暂停宿主，不改 VPET_ENABLED；失败后也能按原偏好恢复旧桌宠。
            self.pet_update_started.emit()
        self._refresh_pet_controls({
            "install": "正在下载桌宠扩展包…", "update": "正在更新桌宠扩展包…",
            "uninstall": "正在卸载桌宠扩展包…", "check": "正在检查桌宠更新…",
            "add-character": "正在下载桌宠角色…", "remove-character": "正在删除桌宠角色…",
        }[operation])
        worker.start()

    def _pet_progress(self, payload: dict) -> None:
        bind_text(self.pet_status_label,
                  f"正在下载桌宠：{format_bytes(int(payload.get('downloaded') or 0))} / "
                  f"{format_bytes(int(payload.get('total') or 0))}")

    def _cancel_pet_download(self) -> None:
        if self._pet_worker is not None and self._pet_worker.operation not in {"uninstall", "remove-character"}:
            self._pet_worker.requestInterruption()
            self.pet_cancel_button.setEnabled(False)
            bind_text(self.pet_status_label, "正在取消下载…")

    def _pet_task_finished(self) -> None:
        worker = self._pet_worker
        if worker is None:
            return
        # finished 到达后再释放线程引用，设置页关闭或后台任务结束都不会销毁运行中的 QThread。
        self._pet_worker = None
        if isinstance(worker.error, DownloadCancelled):
            message = "已取消下载，继续使用原有面板。"
        elif worker.error is not None:
            message = f"桌宠扩展操作失败：{worker.error}"
        elif worker.operation == "check":
            self._pet_release = worker.release
            installed = pet_extension.installed_manifest() or {}
            current = installed.get("version")
            message = (tr("发现桌宠新版本 v{version}，可单独更新。", version=worker.release.version)
                       if worker.release and current and compare_versions(current, worker.release.version) < 0
                       else "桌宠已是当前主程序可用的最新版本。" if current
                       else tr("找到桌宠版本 v{version}，可选择角色安装。", version=worker.release.version)
                       if worker.release else "未找到与当前主程序兼容的桌宠版本。")
        elif worker.operation == "install":
            message = "桌宠扩展包已安装，可打开上方开关启用。"
        elif worker.operation == "update":
            message = "桌宠扩展已更新，主程序和主题保持不变。"
        elif worker.operation == "add-character":
            message = "角色已安装，可设为默认角色。"
        elif worker.operation == "remove-character":
            message = "角色已删除，其它已安装角色保持可用。"
        else:
            message = "桌宠扩展包已卸载，已恢复悬浮球，原有面板保持不变。"
        if worker.operation in {"update", "add-character", "remove-character"}:
            self.pet_update_finished.emit()
        worker.deleteLater()
        self._refresh_pet_controls(message)
        if self.update_controller is not None:
            self.update_controller.pet_task_active = False
            self.update_controller.check_pet_updates()

    def stop_pet_task(self) -> None:
        if self._pet_worker is not None:
            # 网络有超时，解压逐块响应取消；退出前等临时文件清理完，防止留下半安装目录。
            self._pet_worker.requestInterruption()
            self._pet_worker.wait()

    def _add_settings_page(self, title: str, description: str) -> QVBoxLayout:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 8)
        layout.setSpacing(10)
        if description:
            hint = bind_text(QLabel(), description)
            hint.setWordWrap(True)
            hint.setProperty("tone", "muted")
            layout.addWidget(hint)
        scroll = QScrollArea(self)
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        scroll.setWidget(page)
        page.setAutoFillBackground(False)
        add_tab(self.tabs, scroll, title)
        self._settings_pages[title] = scroll
        return layout

    @staticmethod
    def _add_switch_row(layout, title: str, hint: str, control: QCheckBox) -> PanelCard:
        row = PanelCard()
        row_layout = QHBoxLayout()
        row_layout.setSpacing(12)
        row.layout().addLayout(row_layout)
        labels = QVBoxLayout()
        labels.setSpacing(3)
        label = bind_text(QLabel(), title)
        label.setObjectName("settingsRowTitle")
        label.setWordWrap(True)
        label.setBuddy(control)
        detail = bind_text(QLabel(), hint)
        detail.setWordWrap(True)
        detail.setProperty("tone", "muted")
        labels.addWidget(label)
        labels.addWidget(detail)
        row_layout.addLayout(labels, 1)
        row_layout.addWidget(control)
        bind_text(control, hint, method='setToolTip')
        bind_text(control, hint, method="setAccessibleDescription")
        layout.addWidget(row)
        return row

    def _connect_autosave(self) -> None:
        # 只监听用户操作，加载配置、切换草稿和后台同步凭据不能再次触发写盘。
        for control in self.findChildren(QCheckBox):
            if control is not self.sync_accent_check:
                control.clicked.connect(self._schedule_save)
        for control in self.findChildren(QComboBox):
            if control not in (self.theme_combo, self.language_combo):
                control.activated.connect(self._schedule_save)
        for control in self.findChildren(QSpinBox):
            control.setKeyboardTracking(False)
            control.valueChanged.connect(
                lambda _value, target=control: self._schedule_save() if target.hasFocus() else None
            )
            control.editingFinished.connect(self._schedule_save)
        for control in self.findChildren(QTimeEdit):
            control.setKeyboardTracking(False)
            control.timeChanged.connect(
                lambda _value, target=control: self._schedule_save() if target.hasFocus() else None
            )
            control.editingFinished.connect(self._schedule_save)

    def _sync_floating_style_controls(self, *_args) -> None:
        rings = self.floating_style_combo.currentData() == "light_ring"
        ball = self.floating_style_combo.currentData() == "ball"
        self.ring_sources_widget.setVisible(rings)
        self.ball_size_hint.setVisible(ball)
        self._edge_hide_row.setVisible(not rings)
        self.edge_hide_check.setEnabled(not rings)

    def _update_recovery_label(self, threshold: int) -> None:
        # 与托盘的恢复判定一致，预留 5 个百分点，避免在阈值附近来回提醒。
        bind_text(self.quota_recovery_check,
                  lambda: tr("剩余超过 {threshold}% 时提醒恢复", threshold=threshold + 5))

    def _select_color(self, initial: QColor, title: str) -> QColor:
        dialog = QColorDialog(initial, self)
        try:
            dialog.setWindowTitle(title)
            parent = self.window()
            if parent.windowFlags() & Qt.WindowType.WindowStaysOnTopHint:
                dialog.setWindowFlag(Qt.WindowType.WindowStaysOnTopHint, True)
            # 内嵌设置页可能生成中间原生窗口；显式归属置顶面板，避免选色窗口被面板遮住。
            parent.winId()
            dialog.winId()
            if dialog.windowHandle() is not None:
                dialog.windowHandle().setTransientParent(parent.windowHandle())
            if dialog.exec() == QDialog.DialogCode.Accepted:
                return dialog.selectedColor()
            return QColor()
        finally:
            # 模态循环中父窗口可能已销毁；仍有效时释放对话框，避免重复打开后累积。
            if isValid(dialog):
                dialog.deleteLater()

    def _choose_ring_color(self) -> None:
        selected = self._select_color(QColor(self.ring_color_edit.text()), tr("圆环自定义颜色"))
        if selected.isValid():
            self.ring_color_edit.setText(selected.name().upper())
            self._schedule_save()

    def _refresh_ring_profile_choices(self) -> None:
        selected = [key for key, check in self.ring_profile_checks.items() if check.isChecked()]
        if not self.ring_profile_checks:
            selected = config_manager.get("BACKGROUND_PROFILE_IDS", [])
        while self.ring_profile_choices.count():
            item = self.ring_profile_choices.takeAt(0)
            item.widget().deleteLater()
        self.ring_profile_checks = {}
        try:
            profiles = profile_store.load_profiles()
        except (OSError, ValueError):
            profiles = []
        for profile in profiles:
            check = _SettingsCheckBox()
            bind_text(check, lambda p=profile: tr(PROVIDERS[p["provider"]].name) + " · " + p["name"])
            check.setChecked(profile["id"] in selected)
            check.setEnabled(profile_store.is_profile_enabled(profile))
            self.ring_profile_checks[profile["id"]] = check
            self.ring_profile_choices.addWidget(check)
            if getattr(self, "_autosave_ready", False):
                check.clicked.connect(self._schedule_save)

    def _schedule_save(self, *_args) -> None:
        if not self._autosave_ready:
            return
        self._save_pending = True
        self._set_feedback(self.save_feedback, "等待保存…", "muted")
        self._save_timer.start()

    def _auto_save(self) -> None:
        # 确认地址等模态对话框会启动嵌套事件循环，避免定时器重入并重复弹窗。
        if self._saving:
            self._save_timer.start()
            return
        self._save_timer.stop()
        base_editor = self._provider_widgets.get("BASE")
        if isinstance(base_editor, QLineEdit) and base_editor.hasFocus() and base_editor.isModified():
            # 地址尚在输入时不触发信任确认，等 editingFinished 再保存完整地址。
            return
        self._save_pending = False
        self._saving = True
        try:
            values = self._values()
            current = config_manager.all_config()
            scheduled_dir = config_manager.pending_data_dir() or config_manager.CONFIG_DIR
            if (
                all(current.get(key) == value for key, value in values.items())
                and Path(self._selected_data_dir).resolve(strict=False)
                == Path(scheduled_dir).resolve(strict=False)
            ):
                self._set_feedback(self.save_feedback, "已自动保存", "success")
                return
            self._save()
        except Exception as exc:
            message = "自动保存失败，原有连接未更改。" if self._rendered_provider_id == "openai" else f"自动保存失败：{exc}"
            self._set_feedback(self.save_feedback, message, "danger")
        finally:
            self._saving = False

    def flush_pending_saves(self) -> None:
        # 返回或退出时不能丢失防抖窗口内的最后一次修改。
        focused = self.focusWidget()
        if focused is not None:
            # 先完成输入框的失焦提交，避免关闭后才排入新的保存定时器。
            focused.clearFocus()
        if self._appearance_save_timer.isActive():
            self._commit_appearance(force=True)
        if self._basic_pending is not None:
            self._commit_basic_transparency(force=True)
        if self._save_pending:
            self._auto_save()

    def reject(self) -> None:
        self.cancel_openai_acquisition()
        self.flush_pending_saves()
        super().reject()

    def hideEvent(self, event) -> None:
        # 内嵌设置返回主面板或随父窗口隐藏时，同样撤销本次连接。
        self.cancel_openai_acquisition()
        super().hideEvent(event)

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._refresh_pet_controls()
        self._refresh_home_state()
        self._sync_window_size()

    def stop_connection_tasks(self) -> None:
        self.cancel_openai_acquisition()
        # 结果信号可能早于线程 finished；从 QObject 子对象收集，不能只依赖已清空的 _worker 指针。
        workers: list[QThread] = [worker for worker in self.findChildren(ConnectionWorker)]
        for worker in workers:
            worker.requestInterruption()
        cookie_worker = self._cookie_acquire_worker
        if cookie_worker is not None:
            if self._cookie_acquire_provider_id != "openai":
                cookie_worker.stop_and_collect()
            workers.append(cookie_worker)
        # 不强杀 Python/Qt 线程；等待当前有限时查询或浏览器收尾，避免销毁仍运行的 QThread。
        for worker in workers:
            if worker.isRunning():
                worker.wait()

    def deactivation_is_protected(self) -> bool:
        """Keep settings alive while an action it started legitimately owns focus."""
        return self._cookie_acquire_worker is not None or self._external_navigation_pending

    def finish_external_navigation(self) -> None:
        self._external_navigation_pending = False

    def _open_external_url(self, url: str) -> None:
        # 设置页主动打开的网页会抢走主面板焦点；记录来源，避免被普通失焦策略误判为离开设置。
        self._external_navigation_pending = True
        if not QDesktopServices.openUrl(QUrl(url)):
            self._external_navigation_pending = False

    def _bind_update_controller(self) -> None:
        if self.update_controller is None:
            bind_text(self.current_version_label, "v开发模式")
            bind_text(self.update_status_label, "当前窗口未接入更新控制器。")
            self.skip_update_button.setEnabled(False)
            return
        bind_text(self.current_version_label, self.update_controller.version_text())
        self.update_controller.status_changed.connect(self._set_update_status)
        self.update_controller.latest_release_changed.connect(self._on_latest_release_changed)
        self.update_controller.latest_pet_release_changed.connect(self._on_pet_release_changed)
        self._set_update_status(self.update_controller.status_text())
        self._on_latest_release_changed(self.update_controller.latest_release())
        self._on_pet_release_changed(self.update_controller.latest_pet_release())

    def _on_pet_release_changed(self, release: PetReleaseInfo | None) -> None:
        if self._pet_worker is None:
            self._pet_release = release
            self._refresh_pet_controls()

    def _set_update_status(self, text: str) -> None:
        bind_text(self.update_status_label, text)

    def _on_latest_release_changed(self, release) -> None:
        self.skip_update_button.setEnabled(release is not None)

    def _on_provider_changed(self, _index: int) -> None:
        self._remember_visible_credentials()
        provider_id = self.provider_combo.currentData()
        self._render_credentials(provider_id)

    def _on_provider_activated(self, _index: int) -> None:
        self._viewing_connection = False

    def _sync_provider_pin(self) -> None:
        provider_id = self.provider_combo.currentData()
        bind_text(self.pin_provider, "取消固定" if provider_id in pinned_provider_ids() else "固定到顶部和细环")
        self.pin_provider.setEnabled(provider_id not in config_manager.get("DISABLED_PROVIDER_IDS", []))

    def _toggle_provider_pin(self) -> None:
        provider_id = self.provider_combo.currentData()
        if not self.provider_combo.set_pinned(provider_id, provider_id not in pinned_provider_ids()):
            self._set_feedback(self.connection_feedback, "常用平台保存失败，请检查数据目录", "warning")

    def reload_provider_configuration(self, provider_id: str, removed: bool) -> None:
        # 删除后清掉对应草稿与延迟保存，避免一次失焦把刚删除的密钥写回凭据库。
        self._save_timer.stop()
        self._save_pending = False
        if self._rendered_provider_id != provider_id:
            self._remember_visible_credentials()
        self._provider_drafts.pop(provider_id, None)
        if provider_id == "openai":
            # 删除、重新添加或外部换凭据均使旧任务失效，包括凭据相同的删除再添加。
            self.cancel_openai_acquisition()
        if removed and provider_id != "openai" and self._cookie_acquire_provider_id == provider_id and self._cookie_acquire_worker is not None:
            # 停止本次采集，避免删除后仍等待浏览器；禁用检查会丢弃收尾阶段返回的凭据。
            self._cookie_acquire_worker.stop_and_collect()
        check = self.background_provider_checks.get(provider_id)
        if check is not None:
            blocker = QSignalBlocker(check)
            if removed:
                check.setChecked(False)
            check.setEnabled(not removed)
            bind_text(check, "请先在全部平台中重新启用此平台。" if removed else "", method="setToolTip")
            del blocker
        blocker = QSignalBlocker(self.provider_combo)
        self.provider_combo.setCurrentIndex(max(0, self.provider_combo.findData(config_manager.get("ACTIVE_PROVIDER", "deepseek"))))
        del blocker
        self._render_credentials(self.provider_combo.currentData())
        self._refresh_home_state()

    def _on_provider_configuration_changed(self, provider_id: str, removed: bool) -> None:
        self.reload_provider_configuration(provider_id, removed)
        if self.on_saved:
            self.on_saved()

    @staticmethod
    def _peak_time_edit() -> QTimeEdit:
        editor = _SettingsTimeEdit()
        editor.setDisplayFormat("HH:mm")
        editor.setTime(QTime(0, 0))
        editor.setFixedWidth(92)
        return editor

    @staticmethod
    def _offpeak_date_edit() -> QDateEdit:
        editor = _SettingsDateEdit()
        editor.setCalendarPopup(True)
        editor.setDisplayFormat("yyyy-MM-dd")
        editor.setDate(QDate.currentDate())
        editor.setFixedWidth(126)
        return editor

    def _add_offpeak_date_range(self) -> None:
        start = self.deepseek_offpeak_start_date.date()
        end = self.deepseek_offpeak_end_date.date()
        if start > end:
            self._set_feedback(self.save_feedback, "开始日期不能晚于结束日期。", "danger")
            return
        start_text = start.toString("yyyy-MM-dd")
        end_text = end.toString("yyyy-MM-dd")
        self._merge_offpeak_dates(
            start_text if start == end else f"{start_text}..{end_text}"
        )

    def _load_official_offpeak_dates(self) -> None:
        self._merge_offpeak_dates(
            str(config_manager.DEFAULT_CONFIG["DEEPSEEK_OFFPEAK_DATES"])
        )

    def _merge_offpeak_dates(self, added: str) -> None:
        current = self.deepseek_offpeak_dates.text().strip()
        try:
            normalized = normalize_offpeak_dates(",".join(filter(None, (current, added))))
        except ValueError as exc:
            self._set_feedback(self.save_feedback, str(exc), "danger")
            return
        self.deepseek_offpeak_dates.setText(normalized)
        self._schedule_save()

    @staticmethod
    def _peak_period_row(start: QTimeEdit, end: QTimeEdit) -> QWidget:
        row = QWidget()
        layout = QHBoxLayout(row)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(8)
        layout.addWidget(start)
        layout.addWidget(bind_text(QLabel(), "至"))
        layout.addWidget(end)
        layout.addStretch(1)
        return row

    def _set_peak_pricing_inputs_enabled(self, enabled: bool) -> None:
        # 与低额度提醒一致，关闭时收起从属表单，保留用户已填写的时段和日期。
        self.peak_options.setEnabled(enabled)
        self.peak_options.setVisible(enabled)
        self.deepseek_peak_hint.setVisible(enabled)

    def _on_theme_changed(self, _index: int) -> None:
        if self._basic_pending is not None:
            self._commit_basic_transparency(force=True)
        if self._appearance_save_timer.isActive():
            self._commit_appearance()
        mode = str(self.theme_combo.currentData() or "dark")
        self.theme_requested.emit(mode)

    def _on_language_changed(self, _index: int) -> None:
        from PySide6.QtWidgets import QApplication

        controller = language_controller()
        if controller is None:
            controller = configure_language(QApplication.instance(), config_manager.get("UI_LANGUAGE", "system"))
            controller.changed.connect(self._on_language_state_changed)
        previous = controller.preference
        requested = str(self.language_combo.currentData() or "system")
        try:
            config_manager.save_ui_language(requested)
        except Exception:
            config_manager.logger().exception("Language preference could not be saved")
            blocker = QSignalBlocker(self.language_combo)
            self.language_combo.setCurrentIndex(self.language_combo.findData(previous))
            del blocker
            self.set_theme_feedback("语言切换失败，已恢复原设置。", "danger")
            return
        controller.set_language(requested)
        self.set_theme_feedback("语言已切换。", "success")

    def _on_language_state_changed(self, preference: str, _resolved: str) -> None:
        blocker = QSignalBlocker(self.language_combo)
        self.language_combo.setCurrentIndex(self.language_combo.findData(preference))
        del blocker
        self._sync_navigation()

    def _on_theme_state_changed(self, mode: str, resolved: str) -> None:
        self.set_theme_mode(mode, resolved)
        self._refresh_home_state()

    def _on_accent_sync_changed(self, enabled: bool) -> None:
        if self._appearance_save_timer.isActive():
            # 切联动策略前提交当前颜色，避免防抖中的编辑按新策略保存到错误的模式。
            self._commit_appearance()
        controller = theme_controller()
        color, opacity = controller.appearance(self._resolved_theme)
        try:
            config_manager.save_ui_appearance(
                self._resolved_theme, color, opacity, sync_accent=enabled
            )
        except Exception:
            config_manager.logger().exception("Accent sync preference could not be saved")
            blocker = QSignalBlocker(self.sync_accent_check)
            self.sync_accent_check.setChecked(controller.sync_accent)
            del blocker
            self.set_theme_feedback("主题外观保存失败，已恢复原设置。", "danger")
            return
        controller.set_accent_sync(enabled)
        self.set_theme_feedback("主题外观已保存。", "success")

    def set_theme_mode(self, mode: str, resolved: str | None = None) -> None:
        """Synchronize the selector without requesting the same change again."""

        if resolved != self._resolved_theme and self._basic_pending is not None:
            self._commit_basic_transparency(force=True)
        if resolved in {"light", "dark"}:
            self._resolved_theme = resolved
        index = self.theme_combo.findData(mode)
        if index < 0:
            index = self.theme_combo.findData("dark")
        blocker = QSignalBlocker(self.theme_combo)
        self.theme_combo.setCurrentIndex(index)
        del blocker
        self._theme_choices.button(index).setChecked(True)
        blocker = QSignalBlocker(self.sync_accent_check)
        self.sync_accent_check.setChecked(theme_controller().sync_accent)
        del blocker
        self._set_appearance_controls(self._resolved_theme)
        self.set_basic_transparency_value(
            self._resolved_theme, theme_controller().basic_transparency(self._resolved_theme)
        )
        theme = current_theme()
        self.openai_dashboard_link.setStyleSheet(f"""
            QPushButton#openaiDashboardLink {{
                background: transparent; border: 1px solid transparent; border-radius: 4px;
                color: {theme.subtext}; font-size: 12px; padding: 4px 2px; min-height: 24px;
            }}
            QPushButton#openaiDashboardLink:hover {{ color: {theme.text}; text-decoration: underline; }}
            QPushButton#openaiDashboardLink:focus {{ border-color: {theme.accent}; }}
        """)

    def _set_appearance_controls(
        self,
        theme_name: str,
        color: str | None = None,
        opacity: int | None = None,
    ) -> None:
        if color is None or opacity is None:
            color, opacity = theme_controller().appearance(theme_name)
        normalized = QColor(color).name(QColor.NameFormat.HexRgb).upper()
        self._syncing_appearance = True
        try:
            color_blocker = QSignalBlocker(self.accent_color_edit)
            opacity_blocker = QSignalBlocker(self.panel_opacity_slider)
            self.accent_color_edit.setText(normalized)
            self.panel_opacity_slider.setValue(int(opacity))
            del color_blocker, opacity_blocker
            bind_text(self.panel_opacity_label, f"{int(opacity)}%")
            self._refresh_accent_swatch(normalized)
        finally:
            self._syncing_appearance = False

    @staticmethod
    def _valid_accent_color(value: str) -> bool:
        return re.fullmatch(r"#[0-9A-Fa-f]{6}", value.strip()) is not None

    def _refresh_accent_swatch(self, color: str) -> None:
        self.accent_color_button.setStyleSheet(
            f"background-color: {color}; border: 1px solid palette(mid);"
        )
        for value, button in self._preset_buttons.items():
            button.setChecked(value == color or (value == "#3478F6" and color == LIGHT_THEME.accent))

    def _pick_accent_preset(self, color: str) -> None:
        self.accent_color_edit.setText(color)
        self._commit_appearance()

    @staticmethod
    def _appearance_card(title: str) -> PanelCard:
        card = PanelCard()
        heading = bind_text(QLabel(), title)
        heading.setObjectName("cardTitle")
        card.layout().addWidget(heading)
        return card

    @staticmethod
    def _appearance_row(title: str, control: QWidget) -> QWidget:
        row = QWidget()
        layout = QHBoxLayout(row)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(12)
        label = bind_text(QLabel(), title)
        label.setObjectName("settingsField")
        label.setBuddy(control)
        label.setWordWrap(True)
        layout.addWidget(label, 1)
        if isinstance(control, (QSpinBox, QComboBox, QPushButton)):
            # 同列数字和选项统一宽度，保留提醒阈值等已指定尺寸的控件。
            if control.minimumWidth() != control.maximumWidth():
                control.setFixedWidth(max(160, control.minimumSizeHint().width()))
            layout.addWidget(control)
        else:
            layout.addWidget(control, 0 if isinstance(control, (QLabel, QCheckBox)) else 2)
        return row

    def set_material_available(self, available: bool) -> None:
        changed = self._material_available != bool(available)
        self._material_available = bool(available)
        self.setProperty("materialAvailable", self._material_available)
        self._sync_material_controls()
        if changed:
            self._refresh_home_state()

    def material_display_name(self) -> str:
        if self._material_available:
            return tr("磨砂" if self.glass_effect_check.isChecked() else "实色")
        return tr("微透" if self.basic_transparency_slider.value() else "实色")

    def _sync_material_controls(self) -> None:
        available = self._material_available
        selected = self.glass_effect_check.isChecked()
        # 用户主动关闭原生材质与系统无法提供材质是两种状态；切换时保留各自已选值。
        self._glass_control.setVisible(available)
        self.glass_effect_check.setEnabled(available)
        self._solid_hint.setVisible(available and not selected)
        self._opacity_row.setVisible(available and selected)
        self._basic_title.setVisible(not available)
        self._basic_description.setVisible(not available)
        self._basic_row.setVisible(not available)
        self._update_basic_ink()

    def _update_basic_ink(self) -> None:
        theme = self._resolved_theme if not self._material_available and self.basic_transparency_slider.value() else ""
        if theme == self._basic_ink_theme:
            return
        self._basic_ink_theme = theme
        # 普通透明会透出后方的锐利明暗边缘；只在材质或主题切换时提高辅助文字对比度。
        color = "#414854" if theme == "light" else "#D8DBE2"
        ink = f'QDialog#settingsPage QLabel[tone="muted"] {{ color: {color}; }}' if theme else ""
        self.setStyleSheet(self._base_settings_style + ink)

    def set_basic_transparency_value(self, theme: str, value: int) -> None:
        if self._resolved_theme != theme:
            return
        blocker = QSignalBlocker(self.basic_transparency_slider)
        self.basic_transparency_slider.setValue(value)
        self.basic_transparency_label.setText(f"{self.basic_transparency_slider.value()}%")
        del blocker
        self._update_basic_ink()

    def _preview_basic_transparency(self, value: int) -> None:
        theme = self._resolved_theme
        self.basic_transparency_label.setText(f"{value}%")
        self._update_basic_ink()
        self._basic_pending = (theme, value)
        self.fallback_transparency_preview_requested.emit(theme, value)
        self._basic_save_timer.start()

    def _commit_basic_transparency(self, *, force: bool = False) -> None:
        if self.basic_transparency_slider.isSliderDown() and not force:
            self._basic_save_timer.start()
            return
        self._basic_save_timer.stop()
        if self._basic_pending is not None:
            theme, value = self._basic_pending
            self._basic_pending = None
            self.fallback_transparency_requested.emit(theme, value)

    def _on_appearance_edited(self, _value=None) -> None:
        bind_text(self.panel_opacity_label, f"{self.panel_opacity_slider.value()}%")
        if self._syncing_appearance:
            return
        color = self.accent_color_edit.text().strip()
        if not self._valid_accent_color(color):
            return
        normalized = color.upper()
        self._refresh_accent_swatch(normalized)
        opacity = self.panel_opacity_slider.value()
        self.appearance_preview_requested.emit(
            self._resolved_theme, normalized, opacity
        )
        # 拖动滑块时先连续预览，停顿后再写盘，避免高频替换配置文件。
        self._appearance_save_timer.start()

    def _finish_accent_edit(self) -> None:
        if not self._valid_accent_color(self.accent_color_edit.text()):
            self._appearance_save_timer.stop()
            self._set_appearance_controls(self._resolved_theme)
            self.set_theme_feedback("请输入 #RRGGBB 格式的主题色。", "danger")
            return
        self._commit_appearance()

    def _commit_appearance(self, *, force: bool = False) -> None:
        # 拖动中的停顿也不写盘；保留计时器状态，让关闭设置时仍能提交最后的值。
        if self.panel_opacity_slider.isSliderDown() and not force:
            self._appearance_save_timer.start()
            return
        self._appearance_save_timer.stop()
        color = self.accent_color_edit.text().strip().upper()
        if not self._valid_accent_color(color):
            return
        self.appearance_requested.emit(
            self._resolved_theme,
            color,
            self.panel_opacity_slider.value(),
        )

    def _choose_accent_color(self) -> None:
        # Qt 色板是进程级状态；按槽位恢复，旧配置缺少的槽位保持默认白色。
        saved_colors = config_manager.get("UI_CUSTOM_COLORS", [])
        previous_colors = []
        for index in range(QColorDialog.customCount()):
            color = QColor(saved_colors[index] if index < len(saved_colors) else "#FFFFFF")
            QColorDialog.setCustomColor(index, color)
            previous_colors.append(color.name(QColor.NameFormat.HexRgb).upper())
        initial = QColor(self.accent_color_edit.text().strip())
        selected = self._select_color(initial, "选择主题主色")
        if selected.isValid():
            self.accent_color_edit.setText(
                selected.name(QColor.NameFormat.HexRgb).upper()
            )
            self._commit_appearance()

        # “添加到自定义颜色”独立于选择主题色，即使取消选色也要保留新增色板。
        custom_colors = [
            QColorDialog.customColor(index).name(QColor.NameFormat.HexRgb).upper()
            for index in range(QColorDialog.customCount())
        ]
        if custom_colors != previous_colors:
            try:
                config_manager.save_ui_custom_colors(custom_colors)
            except Exception as exc:
                self.set_theme_feedback(f"自定义颜色保存失败：{exc}", "danger")
            else:
                if not selected.isValid():
                    self.set_theme_feedback("自定义颜色已保存。", "success")

    def _reset_appearance(self) -> None:
        base = LIGHT_THEME if self._resolved_theme == "light" else DARK_THEME
        self._set_appearance_controls(self._resolved_theme, base.accent, 100)
        self.appearance_preview_requested.emit(
            self._resolved_theme, base.accent, 100
        )
        self.appearance_requested.emit(self._resolved_theme, base.accent, 100)
        # 按主题恢复基本面板偏好，避免明暗两套透明度互相覆盖。
        default = 12 if self._resolved_theme == "light" else 16
        self.set_basic_transparency_value(self._resolved_theme, default)
        self._preview_basic_transparency(default)
        self._commit_basic_transparency(force=True)

    def set_theme_feedback(self, message: str, tone: str = "muted") -> None:
        self._set_feedback(self.save_feedback, message, tone)

    def _set_feedback(self, label: QLabel, message: str, tone: str) -> None:
        label.setProperty("tone", tone)
        bind_text(label, message)
        bind_text(label, message, method='setToolTip')
        label.style().unpolish(label)
        label.style().polish(label)
        label.update()
        if label is self.connection_feedback:
            label.setVisible(bool(message))
        if label is self.connection_feedback and message:
            # 测试按钮常在视口底部；等结果文案完成布局后滚动显示，避免即时失败看起来没有反应。
            # 以控件作为回调上下文，设置页关闭后不再访问已销毁的滚动区域。
            QTimer.singleShot(0, label, lambda: self.scroll_area.ensureWidgetVisible(label, 0, 12))
        if label is self.save_feedback:
            self.save_state_changed.emit(message, tone)

    def open_provider(self, provider_id: str, start_cookie_acquisition: bool = False) -> None:
        """Open a connection in the panel without launching a browser."""

        self._viewing_connection = False
        index = self.provider_combo.findData(provider_id)
        if index >= 0:
            self.provider_combo.setCurrentIndex(index)
        self.tabs.setCurrentIndex(0)
        self.scroll_area.verticalScrollBar().setValue(0)
        # 兼容旧快捷入口的参数，但只有用户亲自点击浏览器授权按钮才允许发起网页登录。
        if (start_cookie_acquisition and provider_id == "openai" and index >= 0
                and self.test_button.isEnabled() and all(self._openai_credentials_snapshot())):
            self._test_connection()

    def _view_provider_connection(self, provider_id: str) -> None:
        self.open_provider(provider_id)
        # 首页胶囊用于查看连接。之后保存其他设置时不要把它误当成切换主面板。
        self._viewing_connection = True

    def _sync_window_size(self) -> None:
        # 内嵌设置由主面板布局分配空间，切换页签或平台时不能自行调整窗口尺寸。
        if self._embedded:
            return
        # 隐藏的长表单不应把设置首页撑高，独立入口也沿用主面板的起始宽度。
        page = self.tabs.currentWidget().widget()
        content_size = page.sizeHint()
        screen = self.screen() or QGuiApplication.primaryScreen()
        if screen is not None:
            # Win10 在高缩放或任务栏较高时，可用工作区会明显变小；这里限制
            # 对话框高度并保留滚动，避免底部按钮被裁到屏幕外却无法操作。
            max_height = max(360, screen.availableGeometry().height() - 80)
        else:
            max_height = content_size.height()
        target_width = self.width() if self.isVisible() else 460
        nav_height = 82 + (self.section_tabs.height() if self._section_choices else 0)
        target_height = min(max(440, content_size.height() + nav_height), max_height)
        self.resize(target_width, target_height)

    def _begin_cookie_acquire(self) -> None:
        provider_cls = PROVIDERS.get(self._rendered_provider_id)
        if not provider_cls or not (
            getattr(provider_cls, "supports_cookie_acquisition", False)
            or getattr(provider_cls, "supports_browser_credential_acquisition", False)
        ):
            return
        if self._cookie_acquire_worker is not None or self._openai_manual_form is not None:
            return
        self._cookie_acquire_provider_id = self._rendered_provider_id
        if self._rendered_provider_id == "openai":
            if "openai" in config_manager.get("DISABLED_PROVIDER_IDS", []):
                return
            self._checking_api_balance = False
            self.test_button.setEnabled(False)
            self._api_balance_value.clear()
            self._set_feedback(self.connection_feedback, "", "muted")
            self._openai_acquire_token = object()
            self._openai_acquire_original = self._openai_credentials_snapshot()
            self._openai_collect_requested = False
        self._cookie_acquire_button.setEnabled(False)
        bind_text(self._cookie_acquire_button, "正在打开浏览器…")
        bind_text(self._cookie_acquire_status, "正在打开浏览器，请在浏览器中完成登录。")
        worker = _CookieAcquireWorker(provider_cls, self)
        self._cookie_acquire_worker = worker
        if self._rendered_provider_id == "openai":
            token = self._openai_acquire_token
            worker.success.connect(
                lambda acquired, task=token: self._apply_acquired_cookie("openai", acquired, task)
            )
            worker.error.connect(
                lambda message, task=token: self._cookie_acquire_failed(message, task)
            )
            worker.finished.connect(lambda: self._cleanup_cookie_acquire_worker(worker))
        else:
            worker.success.connect(
                lambda cookie, provider_id=self._rendered_provider_id: self._apply_acquired_cookie(
                    provider_id, cookie
                )
            )
            worker.error.connect(self._cookie_acquire_failed)
            worker.finished.connect(self._cleanup_cookie_acquire_worker)
        worker.start()

        def _after_browser_open() -> None:
            if provider_cls.id == "openai":
                if self._cookie_acquire_worker is worker and self._openai_task_is_current(token):
                    self._update_openai_acquire_controls(
                        None if self._openai_collect_requested else
                        "请在专用 Chrome 中登录并选好组织，看到余额后回到此处点击“完成采集”。"
                    )
                return
            if self._rendered_provider_id == "openai":
                return
            if self._cookie_acquire_worker is worker and worker.isRunning():
                self._cookie_finish_button.setVisible(
                    not self._credential_acquire_automatic
                )
                if self._credential_acquire_automatic:
                    bind_text(self._cookie_acquire_status, f"浏览器已打开，请登录；程序将自动捕获并验证 {self._credential_acquire_label}。")
                else:
                    self._cookie_finish_button.setEnabled(True)
                    bind_text(self._cookie_acquire_status, "浏览器已打开，请登录后回到本窗口点击“完成采集”。")

        if provider_cls.id == "openai":
            QTimer.singleShot(500, self, _after_browser_open)
        else:
            QTimer.singleShot(500, _after_browser_open)

    def _finish_cookie_acquire(self) -> None:
        if self._cookie_acquire_worker is None:
            return
        if "openai" in (self._rendered_provider_id, self._cookie_acquire_provider_id):
            if self._rendered_provider_id != self._cookie_acquire_provider_id:
                return
            if not self._openai_task_is_current(self._openai_acquire_token):
                self.cancel_openai_acquisition()
                return
            if self._openai_collect_requested:
                return
            self._openai_collect_requested = True
            self._update_openai_acquire_controls("正在关闭专用浏览器并独立验证，成功后才保存连接。")
        else:
            bind_text(self._cookie_acquire_status, f"正在读取 {self._credential_acquire_label}…")
        self._cookie_acquire_worker.stop_and_collect()

    @staticmethod
    def _openai_credentials_snapshot() -> tuple[str, str]:
        return (config_manager.get("OPENAI_AUTH", ""), config_manager.get("OPENAI_ORGANIZATION", ""))

    def _openai_task_is_current(self, token: object | None) -> bool:
        return (
            token is not None
            and token is self._openai_acquire_token
            and self._cookie_acquire_worker is not None
            and self._cookie_acquire_provider_id == "openai"
            and "openai" not in config_manager.get("DISABLED_PROVIDER_IDS", [])
            and self._openai_acquire_original == self._openai_credentials_snapshot()
        )

    def _update_openai_acquire_controls(self, message: str | None = None) -> None:
        if self._rendered_provider_id != "openai" or self._cookie_acquire_button is None:
            return
        busy = self._cookie_acquire_worker is not None and self._cookie_acquire_provider_id == "openai"
        active = busy and self._openai_acquire_token is not None
        connected = all(self._openai_credentials_snapshot())
        manual = self._openai_manual_form is not None
        self._openai_manual_button.setEnabled(not busy)
        bind_text(self._openai_manual_button, "取消" if manual else "手动填写")
        self._cookie_acquire_button.setVisible(not manual)
        self._cookie_acquire_button.setEnabled(not busy)
        bind_text(self._cookie_acquire_button, "正在连接…" if busy else "浏览器授权…")
        self.test_button.setVisible(connected and not manual)
        self.test_button.setEnabled(connected and not manual and not busy and not self._checking_api_balance
                                    and self._worker is None and self.credentials_card.isEnabled())
        self._cookie_finish_button.setVisible(active and not self._openai_collect_requested)
        self._cookie_finish_button.setEnabled(active and not self._openai_collect_requested)
        if message is not None:
            bind_text(self._cookie_acquire_status, message)

    def show_api_balance(self, data: TokenData | None, *, pending: bool) -> None:
        if self._rendered_provider_id != "openai" or self._openai_acquire_token is not None:
            return
        # 复用面板的同一笔查询。切走、删除或重新授权后，旧读数不能覆盖新的连接提示。
        if not self._checking_api_balance and not pending:
            return
        self._checking_api_balance = pending
        self._update_openai_acquire_controls()
        self._api_balance_value.clear()
        if pending:
            self._set_feedback(self.connection_feedback, "正在通过已保存的连接查询余额…", "muted")
        elif data is not None:
            from ui.provider_overview import openai_status_message

            status = openai_status_message(data)
            if status:
                self._set_feedback(self.connection_feedback, status, "warning")
            else:
                self._api_balance_value.setText(format_openai_balance(data.balance_cny))
                self._set_feedback(self.connection_feedback, "", "muted")
        else:
            self._set_feedback(self.connection_feedback, "", "muted")

    def cancel_openai_acquisition(self) -> None:
        # 先撤销任务身份，再唤醒 Provider 关闭浏览器；其返回值不再有保存权限。
        if self._openai_manual_form is not None:
            self._openai_manual_button.setChecked(False)
        self._openai_acquire_token = None
        self._openai_acquire_original = None
        self._openai_collect_requested = False
        if self._cookie_acquire_provider_id == "openai" and self._cookie_acquire_worker is not None:
            self._cookie_acquire_worker.cancel()
            self._update_openai_acquire_controls("连接已取消，原有连接未更改。")

    def _toggle_openai_manual(self, opened: bool) -> None:
        self._checking_api_balance = False
        self._set_feedback(self.connection_feedback, "", "muted")
        if opened:
            # 使用独立的空表单，不回填本机凭据，也不挂到通用草稿和失焦自动保存上。
            form = self._openai_manual_form = QWidget()
            layout = QVBoxLayout(form)
            layout.setContentsMargins(0, 0, 0, 0)
            layout.setSpacing(8)
            auth_row, auth = self._build_credential_row(
                "授权令牌 · Authorization", "填写有权查询余额的 Bearer 令牌", True, False,
            )
            org_row, org = self._build_credential_row(
                "组织 ID · OpenAI-Organization", "填写领取赠金的组织 ID", True, False,
            )
            assert isinstance(auth, QLineEdit) and isinstance(org, QLineEdit)
            self._manual_auth, self._manual_org = auth, org
            # 在输入框下保留查找路径，粘贴后占位符消失也能核对字段来源。
            for row, editor, guide in (
                (auth_row, auth, "已有令牌可省略 Bearer 前缀。没有可用令牌？点「取消」再选「浏览器授权…」，登录并选择组织后点「完成采集」。"),
                (org_row, org, "打开组织设置，切换到领取赠金的组织，在 General 中复制 Organization ID。请勿填写项目 ID。"),
            ):
                help_text = bind_text(QLabel(), guide)
                help_text.setProperty("tone", "muted")
                help_text.setWordWrap(True)
                help_text.setStyleSheet("font-size: 12px;")
                bind_text(editor, guide, method="setAccessibleDescription")
                row.layout().addWidget(help_text)
                layout.addWidget(row)

            actions = QHBoxLayout()
            org_link = bind_text(QToolButton(), lambda: tr("打开组织设置") + " ↗")
            org_link.setObjectName("analyticsLink")
            org_link.setCursor(Qt.CursorShape.PointingHandCursor)
            org_link.clicked.connect(
                lambda: self._open_external_url("https://platform.openai.com/settings/organization/general")
            )
            actions.addWidget(org_link)
            actions.addStretch(1)
            save = bind_text(QPushButton(), "验证并保存")
            save.setObjectName("settingsAction")
            save.setAutoDefault(False)
            save.clicked.connect(self._verify_openai_manual)
            actions.addWidget(save)
            layout.addLayout(actions)
            self.credentials_layout.addWidget(form)
            self._manual_auth.setFocus()
        elif self._openai_manual_form is not None:
            if self._openai_manual_worker is not None:
                self._openai_manual_worker.requestInterruption()
                self._openai_manual_worker = None
            self._openai_acquire_original = None
            self._manual_auth.setText("")
            self._manual_org.setText("")
            self._openai_manual_form.hide()
            self._openai_manual_form.deleteLater()
            self._openai_manual_form = None
        self._update_openai_acquire_controls()
        self._sync_window_size()

    def _verify_openai_manual(self) -> None:
        if (self._openai_manual_form is None or self._openai_manual_worker is not None
                or "openai" in config_manager.get("DISABLED_PROVIDER_IDS", [])):
            return
        values = OpenAIProvider.manual_credential_values(self._manual_auth.text(), self._manual_org.text())
        if not values:
            self._set_feedback(self.connection_feedback, "请检查授权令牌和组织 ID，每项只填一行。", "warning")
            return
        self._openai_acquire_original = self._openai_credentials_snapshot()
        self._openai_manual_form.setEnabled(False)
        self._set_feedback(self.connection_feedback, "正在验证余额查询权限…", "muted")
        # 独立请求只带本次输入，不能借用旧组织配置或读取缓存来判定验证成功。
        candidate = {"ACTIVE_PROVIDER": "openai", "OPENAI_AUTH": values["AUTH"],
                     "OPENAI_ORGANIZATION": values["ORGANIZATION"]}
        worker = self._openai_manual_worker = ConnectionWorker(MappingProxyType(candidate), self)
        worker.finished_with_data.connect(self._finish_openai_manual)
        worker.finished.connect(worker.deleteLater)
        worker.start()

    @Slot(object)
    def _finish_openai_manual(self, result: TokenData) -> None:
        worker = self._openai_manual_worker
        # 切换页面、删除连接或重新打开表单后，迟到的成功结果不能覆盖新连接。
        if worker is None or worker is not self.sender() or self._openai_manual_form is None:
            return
        self._openai_manual_worker = None
        self._openai_manual_form.setEnabled(True)
        if ("openai" in config_manager.get("DISABLED_PROVIDER_IDS", [])
                or self._openai_acquire_original != self._openai_credentials_snapshot()):
            self.cancel_openai_acquisition()
            self._set_feedback(self.connection_feedback, "配置已变化，请重新测试连接。", "warning")
            return
        self._openai_acquire_original = None
        if result.status != "ok" or result.errors or result.refresh_error_codes or result.is_stale:
            from ui.provider_overview import openai_status_message

            self._set_feedback(self.connection_feedback, openai_status_message(result), "danger")
            return
        self._save_openai_connection(worker._config["OPENAI_AUTH"], worker._config["OPENAI_ORGANIZATION"])

    def _apply_openai_credentials(self, acquired: _AcquiredCookie | str, token: object | None) -> None:
        if not self._openai_task_is_current(token):
            if token is not None and token is self._openai_acquire_token:
                self.cancel_openai_acquisition()
            return
        if not self._openai_collect_requested:
            return
        try:
            if isinstance(acquired, str):
                acquired = _AcquiredCookie(acquired)
            values = PROVIDERS["openai"].acquired_credential_values(acquired.cookie_text)
            if not acquired.direct_usable or set(values) != {"AUTH", "ORGANIZATION"} or not all(values.values()):
                raise ValueError
        except Exception:
            self._cookie_acquire_failed("", token)
            return
        if not self._openai_task_is_current(token):
            self.cancel_openai_acquisition()
            return
        # 任务只消费一次，且不得先更新草稿；字段原子替换与回滚由 save_config 负责。
        self._openai_acquire_token = None
        self._openai_acquire_original = None
        self._openai_collect_requested = False
        self._save_openai_connection(values["AUTH"], values["ORGANIZATION"])

    def _save_openai_connection(self, auth: str, organization: str) -> None:
        try:
            config_manager.save_config({"OPENAI_AUTH": auth, "OPENAI_ORGANIZATION": organization})
        except Exception:
            config_manager.logger().error("OpenAI API connection could not be saved")
            message = "连接已验证，但安全保存失败；原有连接未更改，请重试。"
            if self._openai_manual_form is not None:
                self._set_feedback(self.connection_feedback, message, "danger")
            else:
                self._update_openai_acquire_controls(message)
            return
        if self._openai_manual_form is not None:
            self._openai_manual_button.setChecked(False)
            self._api_balance_value.clear()
        self._provider_drafts.pop("openai", None)
        self._update_openai_acquire_controls("OpenAI API 连接已验证并安全保存。")
        if self.on_saved:
            self.on_saved()
        # 内嵌连接页可见时普通 Codex 定时刷新会跳过 API 余额，首次授权后立即同步到卡片和细环。
        if self._request_api_balance and self._rendered_provider_id == "openai":
            self._request_api_balance()

    def _apply_acquired_cookie(
        self,
        provider_id: str,
        acquired: _AcquiredCookie | str,
        acquisition_token: object | None = None,
    ) -> None:
        if provider_id == "openai":
            self._apply_openai_credentials(acquired, acquisition_token)
            return
        # 用户可能在采集线程结束前删除平台；迟到的浏览器结果不能恢复已删除的配置。
        if provider_id in config_manager.get("DISABLED_PROVIDER_IDS", []):
            return
        provider_cls = PROVIDERS.get(provider_id)
        if not provider_cls:
            return
        if isinstance(acquired, str):
            # Preserve the existing direct-call seam used by older UI paths and
            # tests; worker-originated results carry explicit validation state.
            acquired = _AcquiredCookie(acquired)
        cookie_text = acquired.cookie_text
        mapper = getattr(provider_cls, "acquired_credential_values", None)
        values = (
            mapper(cookie_text)
            if callable(mapper)
            else provider_cls.acquired_cookie_values(cookie_text)
        )
        if not values:
            return
        if not acquired.direct_usable:
            # A valid Chromium session may rely on storage-backed refresh state.
            # Do not replace a usable persisted Cookie with a value that requests
            # cannot replay; the provider will use the retained browser instead.
            self._cookie_acquire_button.setEnabled(True)
            bind_text(self._cookie_acquire_button, "浏览器授权…")
            self._cookie_finish_button.setVisible(False)
            bind_text(self._cookie_acquire_status, "专用浏览器会话已验证；Cookie 无法由程序直连，当前凭据未覆盖。")
            return
        saved_automatically = False
        if provider_id == "workbuddy" or bool(getattr(provider_cls, "credential_acquisition_automatic", False)):
            secure_values = {
                f"{provider_id.upper()}_{field.upper()}": value
                for field, value in values.items()
            }
            try:
                config_manager.save_config(secure_values)
            except Exception:
                config_manager.logger().error(
                    "Browser credential could not be saved: provider=%s",
                    provider_id,
                )
                if self._rendered_provider_id == provider_id:
                    self._cookie_acquire_button.setEnabled(True)
                    bind_text(self._cookie_acquire_status, f"{self._credential_acquire_label} 已验证，但安全保存失败。")
                return
            saved_automatically = True
        # Use the verified values only after an immediate save has succeeded.
        self._provider_drafts.setdefault(provider_id, {}).update(values)
        if self._rendered_provider_id != provider_id:
            if saved_automatically and self.on_saved:
                self.on_saved()
            elif not saved_automatically:
                self._schedule_save()
            return
        for field, value in values.items():
            widget = self._provider_widgets.get(field)
            if isinstance(widget, QPlainTextEdit):
                widget.setPlainText(value)
            elif isinstance(widget, QLineEdit):
                widget.setText(value)
        self._cookie_acquire_button.setEnabled(True)
        bind_text(self._cookie_acquire_button, "浏览器授权…")
        self._cookie_finish_button.setVisible(False)
        bind_text(self._cookie_acquire_status, f"{self._credential_acquire_label} 已验证并安全保存。"
            if saved_automatically
            else f"{self._credential_acquire_label} 已自动填入，正在保存。")
        if saved_automatically and self.on_saved:
            self.on_saved()
        elif not saved_automatically:
            self._schedule_save()

    def sync_persisted_cookie(self, provider_id: str, cookie_text: str) -> None:
        """Keep an open settings draft aligned with an externally renewed cookie."""

        provider_cls = PROVIDERS.get(provider_id)
        if not provider_cls:
            return
        values = provider_cls.acquired_cookie_values(cookie_text)
        if not values:
            return
        self._provider_drafts.setdefault(provider_id, {}).update(values)
        if self._rendered_provider_id != provider_id:
            return
        for field, value in values.items():
            widget = self._provider_widgets.get(field)
            if isinstance(widget, QPlainTextEdit):
                widget.setPlainText(value)
            elif isinstance(widget, QLineEdit):
                widget.setText(value)
        if self._cookie_acquire_status is not None:
            bind_text(self._cookie_acquire_status, "Cookie 已在后台自动续期并保存。")

    def _cookie_acquire_failed(self, message: str, acquisition_token: object | None = None) -> None:
        if acquisition_token is not None or self._cookie_acquire_provider_id == "openai":
            if not self._openai_task_is_current(acquisition_token):
                return
            self._openai_acquire_token = None
            self._openai_acquire_original = None
            self._openai_collect_requested = False
            # 只解析固定白名单错误码；原始异常/信号文本仍不得回显或记录。
            provider = PROVIDERS["openai"]
            code = provider.acquire_error_code(RuntimeError(message))
            reason = provider.describe_acquire_error(RuntimeError(code))
            self._update_openai_acquire_controls(
                f"OpenAI API 连接失败：{reason} [{code}]；原有连接未更改。"
            )
            config_manager.logger().warning("OpenAI API connection failed: code=%s", code)
            return
        if self._rendered_provider_id == getattr(self, "_cookie_acquire_provider_id", ""):
            self._cookie_acquire_button.setEnabled(True)
            bind_text(self._cookie_acquire_button, "浏览器授权…")
            self._cookie_finish_button.setVisible(False)
            bind_text(self._cookie_acquire_status, str(message))
        config_manager.logger().warning("cookie acquire failed: %s", str(message))

    def _cleanup_cookie_acquire_worker(self, finished_worker=None) -> None:
        worker = finished_worker if finished_worker is not None else self._cookie_acquire_worker
        if worker is not None:
            worker.deleteLater()
        if worker is not self._cookie_acquire_worker:
            return
        self._cookie_acquire_worker = None
        if self._cookie_acquire_provider_id == "openai":
            message = "连接已结束，原有连接未更改。" if self._openai_acquire_token is not None else None
            self._openai_acquire_token = None
            self._openai_acquire_original = None
            self._openai_collect_requested = False
            self._update_openai_acquire_controls(message)

    def _remember_visible_credentials(self) -> None:
        if not self._rendered_provider_id or self._rendered_provider_id == "openai":
            return
        draft: dict[str, str] = {}
        for field, widget in self._provider_widgets.items():
            if isinstance(widget, QPlainTextEdit):
                draft[field] = widget.toPlainText().strip()
            else:
                draft[field] = widget.text().strip()
        # 小米 MiMo：若 Cookie 中已自带 ``api-platform_ph`` 且用户没有显式填
        # 写过对应的输入框，则自动回填，避免用户重复复制相同内容。
        if self._rendered_provider_id == "mimo":
            cookie_value = draft.get("COOKIE", "") or ""
            ph_widget = self._provider_widgets.get("API_PLATFORM_PH")
            if cookie_value and ph_widget is not None:
                ph_in_cookie = MiMoProvider.extract_cookie_value(cookie_value, "api-platform_ph")
                if ph_in_cookie:
                    current_ph = (
                        ph_widget.toPlainText().strip()
                        if isinstance(ph_widget, QPlainTextEdit)
                        else ph_widget.text().strip()
                    )
                    if not current_ph:
                        if isinstance(ph_widget, QPlainTextEdit):
                            ph_widget.setPlainText(ph_in_cookie)
                        else:
                            ph_widget.setText(ph_in_cookie)
                        draft["API_PLATFORM_PH"] = ph_in_cookie
        self._provider_drafts[self._rendered_provider_id] = draft

    def _render_credentials(self, provider_id: str) -> None:
        if self._openai_manual_form is not None:
            self.cancel_openai_acquisition()
        self._checking_api_balance = False
        # Clear any existing widgets.
        while self.credentials_layout.count():
            item = self.credentials_layout.takeAt(0)
            widget = item.widget()
            if widget is not None:
                widget.setParent(None)
                # 切换供应商会反复重建凭据表单；脱离父控件后也要释放旧控件。
                widget.deleteLater()
        self._provider_widgets = {}
        self._cookie_acquire_button = None
        self._cookie_finish_button = None
        self._cookie_acquire_status = None
        self.openai_dashboard_link.setVisible(provider_id == "openai")
        local_login = provider_id in {"antigravity", "codex", "claude", "cursor"}
        self.connection_hint.setVisible(not local_login and provider_id != "openai")
        self.test_button.setVisible(provider_id != "openai")

        provider_cls = PROVIDERS.get(provider_id)
        if not provider_cls:
            return
        # Read from the in-memory cache (already populated by a prior
        # `load_config()` call) to avoid touching Win32 credential APIs
        # from potentially non-main threads.
        cached = config_manager.all_config()
        draft = self._provider_drafts.get(provider_id, {})
        upper_id = provider_id.upper()

        # 字段和说明是类元数据；构建表单无需创建带网络会话的 Provider。
        custom = local_login and any(
            draft.get(field, cached.get(provider_cls.credential_key(field), ""))
            for field in provider_cls.credential_fields
        )
        header_text = "本机登录" if local_login and not custom else f"{provider_cls.name} 凭据"
        header = bind_text(QLabel(), header_text)
        header.setObjectName("cardTitle")
        if provider_id == "openai":
            bind_text(header, "API 余额")
            line = QWidget()
            title_row = QHBoxLayout(line)
            title_row.setContentsMargins(0, 0, 0, 0)
            title_row.addWidget(header, 1)
            self._api_balance_value = QLabel()
            self._api_balance_value.setObjectName("metricValue")
            self._api_balance_value.setTextFormat(Qt.TextFormat.PlainText)
            title_row.addWidget(self._api_balance_value)
            self.credentials_layout.addWidget(line)
        else:
            self.credentials_layout.addWidget(header)

        description = getattr(provider_cls, "support_description", "")
        if local_login and not custom and provider_id != "antigravity":
            description = f"先在 {provider_cls.name} 登录，然后点击“测试连接”。默认读取本机登录，无需填写凭据。"
        if description and (provider_id != "openai" or not all(self._openai_credentials_snapshot())):
            support_label = bind_text(QLabel(), description)
            support_label.setObjectName("providerSupportDescription")
            support_label.setWordWrap(True)
            support_label.setProperty("tone", "muted")
            self.credentials_layout.addWidget(support_label)
        dashboard_url = getattr(provider_cls, "dashboard_url", "")
        if dashboard_url and provider_id != "openai":
            dashboard_button = bind_text(QPushButton(), "打开官方用量页面")
            dashboard_button.setObjectName("providerDashboardButton")
            dashboard_button.clicked.connect(
                lambda _checked=False, url=dashboard_url: self._open_external_url(url)
            )
            self.credentials_layout.addWidget(dashboard_button, 0, Qt.AlignmentFlag.AlignLeft)

        if provider_id == "openai":
            self._openai_manual_button = bind_text(QPushButton(), "手动填写")
            self._openai_manual_button.setCheckable(True)
            self._openai_manual_button.setAutoDefault(False)
            self._openai_manual_button.toggled.connect(self._toggle_openai_manual)
            self._add_cookie_acquire_row(
                provider_cls.name, provider_cls.credential_acquisition_label,
                provider_cls.credential_acquisition_automatic, manual_button=self._openai_manual_button,
            )
        fields_layout = self.credentials_layout
        if local_login:
            # 本机登录无需手填。只折叠空表单，已配置的路径、手动凭据和未保存草稿仍可核对。
            advanced = bind_text(QToolButton(), "高级设置")
            advanced.setObjectName("loginAdvanced")
            advanced.setCheckable(True)
            advanced.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextBesideIcon)
            advanced.setArrowType(Qt.ArrowType.RightArrow)
            advanced.setCursor(Qt.CursorShape.PointingHandCursor)
            self.credentials_layout.addWidget(advanced, 0, Qt.AlignmentFlag.AlignLeft)
            fields = QWidget()
            fields_layout = QVBoxLayout(fields)
            fields_layout.setContentsMargins(0, 0, 0, 0)
            fields.hide()
            self.credentials_layout.addWidget(fields)
            advanced.toggled.connect(fields.setVisible)
            advanced.toggled.connect(lambda opened: advanced.setArrowType(
                Qt.ArrowType.DownArrow if opened else Qt.ArrowType.RightArrow
            ))
            advanced.setChecked(custom)
        for field, meta in (provider_cls.credential_fields or {}).items():
            if provider_id == "openai" and meta.get("browser_only"):
                continue
            label = str(meta.get("label") or field)
            hint = str(meta.get("hint") or "")
            secret = bool(meta.get("secret"))
            multiline = bool(meta.get("multiline"))
            directory = bool(meta.get("directory"))
            row_widget, edit = self._build_credential_row(
                label, hint, secret, multiline, directory
            )
            key = provider_cls.credential_key(field)
            initial = draft.get(field, str(cached.get(key, "")))
            if directory and initial:
                initial_path = Path(initial).expanduser()
                if initial_path.name.lower() == "auth.json":
                    initial = str(initial_path.parent)
            if isinstance(edit, QPlainTextEdit):
                edit.setPlainText(initial)
            else:
                edit.setText(initial)
            self._provider_widgets[field] = edit
            fields_layout.addWidget(row_widget)
            supports_cookie = (
                field == "COOKIE"
                and getattr(provider_cls, "supports_cookie_acquisition", False)
            )
            supports_credential = (
                bool(meta.get("browser_acquisition"))
                and getattr(
                    provider_cls, "supports_browser_credential_acquisition", False
                )
            )
            if supports_cookie or supports_credential:
                self._add_cookie_acquire_row(
                    provider_cls.name,
                    str(getattr(provider_cls, "credential_acquisition_label", "Cookie")),
                    bool(
                        getattr(
                            provider_cls, "credential_acquisition_automatic", False
                        )
                    ),
                )
        # 小米 MiMo：若 Cookie 中已含 ``api-platform_ph`` 则自动回填，
        # 避免用户再去 URL 里复制一次；若用户此前已经填写过
        # ``api-platform_ph`` 或 cookie 里没有，则保持原样。
        if provider_id == "mimo":
            cookie_widget = self._provider_widgets.get("COOKIE")
            ph_widget = self._provider_widgets.get("API_PLATFORM_PH")
            if cookie_widget is not None and ph_widget is not None:
                cookie_text = (
                    cookie_widget.toPlainText().strip()
                    if isinstance(cookie_widget, QPlainTextEdit)
                    else cookie_widget.text().strip()
                )
                ph_text = (
                    ph_widget.toPlainText().strip()
                    if isinstance(ph_widget, QPlainTextEdit)
                    else ph_widget.text().strip()
                )
                if cookie_text and not ph_text:
                    ph_in_cookie = MiMoProvider.extract_cookie_value(cookie_text, "api-platform_ph")
                    if ph_in_cookie:
                        if isinstance(ph_widget, QPlainTextEdit):
                            ph_widget.setPlainText(ph_in_cookie)
                        else:
                            ph_widget.setText(ph_in_cookie)
        self._rendered_provider_id = provider_id
        self._sync_provider_pin()
        if provider_id == "openai":
            if self._openai_acquire_token is not None:
                message = (
                    "正在关闭专用浏览器并独立验证，成功后才保存连接。"
                    if self._openai_collect_requested
                    else "请在专用 Chrome 中登录并选好组织，看到余额后回到此处点击“完成采集”。"
                )
            else:
                message = (
                    "已保存连接，桌面端自动复用。仅换组织或授权失效时需要重新授权。"
                    if all(self._openai_credentials_snapshot())
                    else "本机尚未授权，可手动填写或使用浏览器授权。"
                )
            bind_text(self._cookie_acquire_status, message)
        elif self._cookie_acquire_button is not None:
            # 已保存不代表本次验证成功。普通刷新复用连接，只有用户明确重连才打开登录窗口。
            web_saved = any(cached.get(f"{upper_id}_{key}") for key in ("AUTH", "COOKIE"))
            if web_saved:
                bind_text(self._cookie_acquire_status, "已保存连接，刷新时自动复用。仅在登录失效或换账号时重新连接。")
            elif provider_id == "deepseek" and cached.get("DEEPSEEK_API_KEY"):
                bind_text(self._cookie_acquire_status, "只查余额时仅填 API Key，无需网页登录；查看用量明细需平台登录。")
        enabled = provider_id not in cached.get("DISABLED_PROVIDER_IDS", [])
        # 已移除平台的草稿不会保存；禁用表单并给出恢复入口，避免允许输入后静默丢弃。
        self.credentials_card.setEnabled(enabled)
        self.openai_dashboard_link.setEnabled(enabled)
        if self._worker is None:
            bind_text(self.test_button, "查询余额" if provider_id == "openai" and self._request_api_balance else "测试连接")
        if provider_id == "openai":
            self._update_openai_acquire_controls()
        else:
            self.test_button.setEnabled(enabled and self._worker is None)
        self._set_feedback(self.connection_feedback, "" if enabled else "请先在全部平台中重新启用此平台。", "muted")
        self.deepseek_peak_pricing_card.setVisible(provider_id == "deepseek")
        for editor in self._provider_widgets.values():
            if isinstance(editor, QPlainTextEdit):
                editor.textChanged.connect(
                    lambda target=editor: self._schedule_save() if target.document().isModified() else None
                )
            else:
                editor.textEdited.connect(self._schedule_save)
                editor.editingFinished.connect(lambda target=editor: self._finish_credential_edit(target))
        self._sync_window_size()

    def _finish_credential_edit(self, editor: QLineEdit) -> None:
        # setText 也可能引发失焦信号；只提交真实输入，避免回填草稿或测试数据时误保存。
        if editor.isModified():
            editor.setModified(False)
            self._schedule_save()

    def _add_cookie_acquire_row(
        self, provider_name: str, credential_label: str = "Cookie", automatic: bool = False,
        *, manual_button: QPushButton | None = None,
    ) -> None:
        self._credential_acquire_label = credential_label
        self._credential_acquire_automatic = automatic
        row = QWidget()
        layout = QHBoxLayout(row)
        layout.setContentsMargins(0, 2, 0, 2)
        layout.setSpacing(8)
        self._cookie_acquire_button = bind_text(QPushButton(), "浏览器授权…")
        self._cookie_acquire_button.setAutoDefault(False)
        bind_text(self._cookie_acquire_button, f"打开浏览器登录 {provider_name} 后读取 {credential_label}", method='setToolTip')
        self._cookie_acquire_button.clicked.connect(self._begin_cookie_acquire)
        self._cookie_finish_button = bind_text(QPushButton(), "完成采集")
        self._cookie_finish_button.setVisible(False)
        self._cookie_finish_button.clicked.connect(self._finish_cookie_acquire)
        self._cookie_acquire_status = bind_text(QLabel(), f"通过独立浏览器登录后，可将 {credential_label} 自动填回此处。")
        self._cookie_acquire_status.setWordWrap(True)
        self._cookie_acquire_status.setProperty("tone", "muted")
        self._cookie_acquire_status.setStyleSheet("font-size: 12px;")
        layout.addWidget(self._cookie_acquire_status, 1)
        if manual_button is not None:
            layout.addWidget(manual_button)
        layout.addWidget(self._cookie_acquire_button)
        layout.addWidget(self._cookie_finish_button)
        self.credentials_layout.addWidget(row)

    def _build_credential_row(
        self,
        label: str,
        hint: str,
        secret: bool,
        multiline: bool,
        directory: bool = False,
    ) -> tuple[QWidget, Union[QLineEdit, QPlainTextEdit]]:
        wrapper = QWidget()
        layout = QVBoxLayout(wrapper)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(3)
        label_widget = bind_text(QLabel(), label)
        label_widget.setStyleSheet("font-size: 13px;")
        layout.addWidget(label_widget)
        input_row = QHBoxLayout()
        input_row.setContentsMargins(0, 0, 0, 0)
        input_row.setSpacing(8)
        if multiline:
            editor: Union[QLineEdit, QPlainTextEdit] = QPlainTextEdit()
            # 给长凭据保留多行输入，同时让默认窗口第一屏能看到测试连接按钮。
            editor.setFixedHeight(60)
        else:
            editor = QLineEdit()
        label_widget.setBuddy(editor)
        bind_text(editor, label, method="setAccessibleName")
        bind_text(editor, hint or "未填写", method='setPlaceholderText')
        if hint:
            bind_text(editor, hint, method="setToolTip")
        if secret and isinstance(editor, QLineEdit):
            editor.setEchoMode(QLineEdit.EchoMode.Password)
        if directory and isinstance(editor, QLineEdit):
            editor.setReadOnly(True)
            browse_button = bind_text(QPushButton(), "选择…")
            browse_button.setObjectName("credentialDirectoryBrowseButton")
            browse_button.clicked.connect(
                lambda _checked=False, target=editor, title=label: self._choose_credential_directory(
                    target, title
                )
            )
            default_button = bind_text(QPushButton(), "使用默认")
            default_button.setObjectName("credentialDirectoryDefaultButton")
            default_button.clicked.connect(
                lambda _checked=False, target=editor: target.clear()
            )
            default_button.clicked.connect(self._schedule_save)
        input_row.addWidget(editor, 1)
        if directory and isinstance(editor, QLineEdit):
            input_row.addWidget(browse_button)
            input_row.addWidget(default_button)
        layout.addLayout(input_row)
        return wrapper, editor

    def _choose_credential_directory(self, editor: QLineEdit, label: str) -> None:
        current = editor.text().strip()
        initial = Path(current).expanduser() if current else Path.home() / ".codex"
        if initial.name.lower() == "auth.json":
            initial = initial.parent
        selected = QFileDialog.getExistingDirectory(
            self, tr(f"选择{label}"), str(initial)
        )
        if selected:
            editor.setText(selected)
            self._schedule_save()

    def _load_values(self) -> None:
        values = config_manager.load_config()
        self.refresh_seconds.setValue(max(5, int(values.get("REFRESH_INTERVAL", 60_000)) // 1000))
        self.minute_usage_interval_minutes.setValue(
            int(values.get("MINUTE_USAGE_INTERVAL_MINUTES", 5))
        )
        chart_type = str(values.get("MINUTE_USAGE_CHART_TYPE", "bar"))
        self.minute_usage_chart_type.setCurrentIndex(
            max(0, self.minute_usage_chart_type.findData(chart_type))
        )
        self.minute_usage_retention_days.setValue(
            int(values.get("MINUTE_USAGE_RETENTION_DAYS", 3))
        )
        background_provider_ids = set(values.get("BACKGROUND_PROVIDER_IDS", []))
        self.quota_alert_check.setChecked(bool(values.get("QUOTA_ALERT_ENABLED", False)))
        self.quota_alert_threshold.setValue(int(values.get("QUOTA_ALERT_THRESHOLD", 10)))
        self.quota_recovery_check.setChecked(bool(values.get("QUOTA_RECOVERY_ALERT_ENABLED", False)))
        self.quota_forecast_check.setChecked(bool(values.get("QUOTA_FORECAST_ENABLED", False)))
        self.quota_quiet_check.setChecked(bool(values.get("QUOTA_QUIET_ENABLED", False)))
        self.quota_quiet_start.setTime(QTime.fromString(str(values.get("QUOTA_QUIET_START", "22:00")), "HH:mm"))
        self.quota_quiet_end.setTime(QTime.fromString(str(values.get("QUOTA_QUIET_END", "08:00")), "HH:mm"))
        for provider_id, check in self.background_provider_checks.items():
            check.setChecked(provider_id in background_provider_ids)
            enabled = provider_id not in values.get("DISABLED_PROVIDER_IDS", [])
            check.setEnabled(enabled)
            bind_text(check, "" if enabled else "请先在全部平台中重新启用此平台。", method="setToolTip")
        self.set_theme_mode(
            str(values.get("UI_THEME", "dark")), theme_controller().resolved
        )
        color_key = f"UI_{self._resolved_theme.upper()}_ACCENT_COLOR"
        opacity_key = f"UI_{self._resolved_theme.upper()}_PANEL_OPACITY"
        base = LIGHT_THEME if self._resolved_theme == "light" else DARK_THEME
        self._set_appearance_controls(
            self._resolved_theme,
            str(values.get(color_key, base.accent)),
            int(values.get(opacity_key, 100)),
        )
        self.sync_accent_check.setChecked(bool(values.get("UI_SYNC_ACCENT_COLOR", True)))
        self.glass_effect_check.setChecked(bool(values.get("UI_GLASS_EFFECT", True)))
        self.set_basic_transparency_value(
            self._resolved_theme, int(values.get(f"UI_{self._resolved_theme.upper()}_BASIC_TRANSPARENCY",
                                                12 if self._resolved_theme == "light" else 16))
        )
        self.set_material_available(self._material_available)
        self.edge_hide_check.setChecked(bool(values.get("EDGE_HIDE_ENABLED", True)))
        self.codex_reset_alert_check.setChecked(bool(values.get("CODEX_RESET_ALERT_ENABLED", False)))
        self.ring_follow_theme_check.setChecked(bool(values.get("FLOATING_RING_FOLLOW_THEME", True)))
        self.ring_color_edit.setText(str(values.get("FLOATING_RING_COLOR", "#2F72E8")))
        self.ring_color_row.setHidden(self.ring_follow_theme_check.isChecked())
        self.floating_style_combo.setCurrentIndex(max(
            0, self.floating_style_combo.findData(values.get("FLOATING_STYLE", "ball"))))
        self._sync_floating_style_controls()
        for profile_id, check in self.ring_profile_checks.items():
            check.setChecked(profile_id in values.get("BACKGROUND_PROFILE_IDS", []))
        self.account_profiles_check.setChecked(bool(values.get("ACCOUNT_PROFILES_ENABLED", False)))
        self.cc_switch_check.setChecked(bool(values.get("CC_SWITCH_ENABLED", True)))
        self._sync_profile_controls()
        self.quota_ring_counterclockwise_check.setChecked(
            bool(values.get("QUOTA_WEEKLY_RING_COUNTERCLOCKWISE", False))
        )
        self.vpet_check.setChecked(bool(values.get("VPET_ENABLED", False)))
        self.vpet_show_ball_check.setChecked(bool(values.get("VPET_SHOW_BALL", False)))
        self.pet_channel_combo.setCurrentIndex(max(
            0, self.pet_channel_combo.findData(str(values.get("PET_UPDATE_CHANNEL", "stable")))))
        self.autostart_check.setChecked(bool(values.get("AUTO_START_ENABLED", False)))
        self.deepseek_peak_pricing_enabled.setChecked(
            bool(values.get("DEEPSEEK_PEAK_PRICING_ENABLED", False))
        )
        self.deepseek_offpeak_dates.setText(str(values.get("DEEPSEEK_OFFPEAK_DATES", "")))
        peak_weekdays = {
            int(day) for day in values.get("DEEPSEEK_PEAK_WEEKDAYS", (0, 1, 2, 3, 4))
        }
        for index, check in enumerate(self.deepseek_peak_weekday_checks):
            check.setChecked(index in peak_weekdays)
        for editor, key, fallback in (
            (
                self.deepseek_peak_period_1_start,
                "DEEPSEEK_PEAK_PERIOD_1_START",
                "09:00",
            ),
            (
                self.deepseek_peak_period_1_end,
                "DEEPSEEK_PEAK_PERIOD_1_END",
                "12:00",
            ),
            (
                self.deepseek_peak_period_2_start,
                "DEEPSEEK_PEAK_PERIOD_2_START",
                "14:00",
            ),
            (
                self.deepseek_peak_period_2_end,
                "DEEPSEEK_PEAK_PERIOD_2_END",
                "18:00",
            ),
        ):
            parsed = QTime.fromString(str(values.get(key, fallback)), "HH:mm")
            editor.setTime(
                parsed if parsed.isValid() else QTime.fromString(fallback, "HH:mm")
            )
        self._set_peak_pricing_inputs_enabled(
            self.deepseek_peak_pricing_enabled.isChecked()
        )
        selected_data_dir = config_manager.pending_data_dir() or config_manager.CONFIG_DIR
        self._selected_data_dir = selected_data_dir
        self.data_dir_edit.setText(str(selected_data_dir))
        migration_error = config_manager.data_dir_migration_error()
        if migration_error:
            self._set_feedback(
                self.data_dir_status,
                f"上次迁移失败，仍在使用原目录：{migration_error}",
                "danger",
            )
        elif config_manager.pending_data_dir() is not None:
            self._set_feedback(
                self.data_dir_status, "目录变更将在重启后执行。", "muted"
            )
        else:
            self._set_feedback(
                self.data_dir_status, "更改后需重启；迁移完成前不会删除原目录。", "muted"
            )
        self.auto_check_updates.setChecked(bool(values.get("UPDATE_AUTO_CHECK_ENABLED", True)))
        update_channel = str(values.get("UPDATE_CHANNEL", "stable"))
        update_index = max(0, self.update_channel_combo.findData(update_channel))
        self.update_channel_combo.setCurrentIndex(update_index)
        active_id = str(values.get("ACTIVE_PROVIDER", "")).lower()
        target_index = 0
        for index in range(self.provider_combo.count()):
            if self.provider_combo.itemData(index) == active_id:
                target_index = index
                break
        self.provider_combo.setCurrentIndex(target_index)
        self._render_credentials(self.provider_combo.currentData())

    def _values(self) -> dict[str, Any]:
        self._remember_visible_credentials()
        values: dict[str, Any] = {
            "REFRESH_INTERVAL": self.refresh_seconds.value() * 1000,
            "MINUTE_USAGE_CHART_TYPE": str(
                self.minute_usage_chart_type.currentData() or "bar"
            ),
            "MINUTE_USAGE_INTERVAL_MINUTES": self.minute_usage_interval_minutes.value(),
            "MINUTE_USAGE_RETENTION_DAYS": self.minute_usage_retention_days.value(),
            "ACTIVE_PROVIDER": (
                config_manager.get("ACTIVE_PROVIDER", "deepseek")
                if self._viewing_connection or self.provider_combo.currentData() == "openai"
                else str(self.provider_combo.currentData() or "")
            ),
            "QUOTA_ALERT_ENABLED": self.quota_alert_check.isChecked(),
            "QUOTA_ALERT_THRESHOLD": self.quota_alert_threshold.value(),
            "QUOTA_RECOVERY_ALERT_ENABLED": self.quota_recovery_check.isChecked(),
            "QUOTA_FORECAST_ENABLED": self.quota_forecast_check.isChecked(),
            "QUOTA_QUIET_ENABLED": self.quota_quiet_check.isChecked(),
            "QUOTA_QUIET_START": self.quota_quiet_start.time().toString("HH:mm"),
            "QUOTA_QUIET_END": self.quota_quiet_end.time().toString("HH:mm"),
            "BACKGROUND_PROVIDER_IDS": [
                provider_id
                for provider_id, check in self.background_provider_checks.items()
                if check.isChecked()
            ],
            "UI_THEME": str(self.theme_combo.currentData() or "dark"),
            "UI_GLASS_EFFECT": self.glass_effect_check.isChecked(),
            "EDGE_HIDE_ENABLED": self.edge_hide_check.isChecked(),
            "FLOATING_STYLE": str(self.floating_style_combo.currentData() or "ball"),
            "BACKGROUND_PROFILE_IDS": [pid for pid, check in self.ring_profile_checks.items() if check.isChecked()],
            "ACCOUNT_PROFILES_ENABLED": self.account_profiles_check.isChecked(),
            "CC_SWITCH_ENABLED": self.cc_switch_check.isChecked(),
            "CODEX_RESET_ALERT_ENABLED": self.codex_reset_alert_check.isChecked(),
            "FLOATING_RING_FOLLOW_THEME": self.ring_follow_theme_check.isChecked(),
            "FLOATING_RING_COLOR": self.ring_color_edit.text().strip(),
            "QUOTA_WEEKLY_RING_COUNTERCLOCKWISE": (
                self.quota_ring_counterclockwise_check.isChecked()
            ),
            "VPET_ENABLED": self.vpet_check.isChecked(),
            "VPET_SHOW_BALL": self.vpet_show_ball_check.isChecked(),
            "PET_UPDATE_CHANNEL": str(self.pet_channel_combo.currentData() or "stable"),
            "AUTO_START_ENABLED": self.autostart_check.isChecked(),
            "UPDATE_AUTO_CHECK_ENABLED": self.auto_check_updates.isChecked(),
            "UPDATE_CHANNEL": str(self.update_channel_combo.currentData() or "stable"),
            "DEEPSEEK_PEAK_PRICING_ENABLED": self.deepseek_peak_pricing_enabled.isChecked(),
            "DEEPSEEK_PEAK_PERIOD_1_START": self.deepseek_peak_period_1_start.time().toString(
                "HH:mm"
            ),
            "DEEPSEEK_PEAK_PERIOD_1_END": self.deepseek_peak_period_1_end.time().toString(
                "HH:mm"
            ),
            "DEEPSEEK_PEAK_PERIOD_2_START": self.deepseek_peak_period_2_start.time().toString(
                "HH:mm"
            ),
            "DEEPSEEK_PEAK_PERIOD_2_END": self.deepseek_peak_period_2_end.time().toString(
                "HH:mm"
            ),
            "DEEPSEEK_PEAK_WEEKDAYS": [
                index
                for index, check in enumerate(self.deepseek_peak_weekday_checks)
                if check.isChecked()
            ],
            "DEEPSEEK_OFFPEAK_DATES": self.deepseek_offpeak_dates.text().strip(),
        }
        # Persist credentials for all registered providers. The currently
        # selected provider is read from the on-screen inputs; other
        # providers keep their existing in-memory values so switching
        # between providers does not wipe credentials.
        existing = config_manager.all_config()
        for provider_id, _provider_name in list_providers():
            provider_cls = PROVIDERS[provider_id]
            fields = list((getattr(provider_cls, "credential_fields", {}) or {}).keys())
            for field in fields:
                key = provider_cls.credential_key(field)
                if key in values:
                    continue
                if provider_id == "openai" or provider_id in existing.get("DISABLED_PROVIDER_IDS", []):
                    # OpenAI 仅接受整组验证并保存的凭据，不能由草稿或普通自动保存覆盖。
                    values[key] = str(existing.get(key, ""))
                elif field in self._provider_drafts.get(provider_id, {}):
                    values[key] = self._provider_drafts[provider_id][field]
                else:
                    values[key] = str(existing.get(key, ""))
        return values

    def _check_updates(self) -> None:
        if self.update_controller is None:
            self._set_update_status("当前运行环境未启用在线更新。")
            return
        self.update_controller.check_for_updates(manual=True, parent=self)

    def _skip_current_update(self) -> None:
        if self.update_controller is None:
            self._set_update_status("当前运行环境未启用在线更新。")
            return
        self.update_controller.skip_available_version(self)

    def _open_project_homepage(self) -> None:
        self._open_external_url(GITHUB_REPOSITORY_URL)

    def _choose_data_dir(self) -> None:
        selected = QFileDialog.getExistingDirectory(
            self,
            tr("选择应用数据目录"),
            str(self._selected_data_dir),
        )
        if not selected:
            return
        self._selected_data_dir = selected
        self.data_dir_edit.setText(str(self._selected_data_dir))
        self._set_feedback(
            self.data_dir_status, "将在下次启动时迁移全部应用数据。", "muted"
        )
        self._schedule_save()

    def _restore_default_data_dir(self) -> None:
        self._selected_data_dir = config_manager.DEFAULT_CONFIG_DIR.resolve(strict=False)
        self.data_dir_edit.setText(str(self._selected_data_dir))
        self._set_feedback(
            self.data_dir_status, "将在下次启动时恢复默认目录。", "muted"
        )
        self._schedule_save()

    def _save(self) -> None:
        self._save_timer.stop()
        self._save_pending = False
        values = self._values()
        for key, value in values.items():
            if (
                key.endswith("_BASE") and value
                and not config_manager.is_official_base_url(value, key.removesuffix("_BASE").lower())
                and value != config_manager.get(key, "")
            ):
                # 自动保存仅对新地址询问信任，避免修改无关开关时重复弹窗。
                result = QMessageBox.question(
                    self,
                    tr("非官方 API 地址"),
                    tr(f"{key} 会接收当前平台凭据，确认信任并继续吗？"),
                )
                if result != QMessageBox.StandardButton.Yes:
                    self._set_feedback(self.save_feedback, "未保存：请确认或恢复 API 地址。", "danger")
                    return
        try:
            selected_data_dir = config_manager.validate_data_dir_target(
                self._selected_data_dir
            )
        except (OSError, ValueError) as exc:
            self._set_feedback(self.save_feedback, f"应用数据目录不可用：{exc}", "danger")
            return
        previous_autostart = bool(config_manager.get("AUTO_START_ENABLED", False))
        requested_autostart = bool(values.get("AUTO_START_ENABLED", False))
        autostart_changed = previous_autostart != requested_autostart
        try:
            # 启动项可能被系统或安全软件移除；每次保存都按当前偏好重新对账。
            sync_autostart(requested_autostart)
        except AutostartError as exc:
            self._set_feedback(self.save_feedback, f"开机自启设置失败：{exc}", "danger")
            return
        try:
            # 确认对话框可能运行嵌套事件循环；不能用弹窗前的快照撤销刚完成的 OpenAI 连接。
            current = config_manager.all_config()
            for key in ("OPENAI_AUTH", "OPENAI_ORGANIZATION"):
                if key in values:
                    values[key] = current.get(key, "")
            config_manager.save_config(values)
        except Exception as exc:
            if autostart_changed:
                try:
                    # 配置未保存时恢复原启动行为，避免开关与持久化状态不一致。
                    sync_autostart(previous_autostart)
                except AutostartError:
                    config_manager.logger().warning(
                        "Windows autostart state could not be rolled back"
                    )
            message = "保存失败，配置已回滚。" if self._rendered_provider_id == "openai" else f"保存失败，配置已回滚：{exc}"
            self._set_feedback(self.save_feedback, message, "danger")
            return
        scheduled_data_dir = (
            config_manager.pending_data_dir() or config_manager.CONFIG_DIR
        ).resolve(strict=False)
        data_dir_changed = selected_data_dir != scheduled_data_dir
        if data_dir_changed:
            try:
                config_manager.schedule_data_dir_change(selected_data_dir)
            except (OSError, ValueError) as exc:
                self._set_feedback(
                    self.save_feedback,
                    f"配置已保存，但应用数据目录变更失败：{exc}",
                    "danger",
                )
                return
        self._set_feedback(
            self.save_feedback,
            "已自动保存",
            "success",
        )
        if self.update_controller is not None:
            self.update_controller.reload_cached_release()
        self._sync_profile_controls()
        if self.on_saved:
            self.on_saved()
        if data_dir_changed:
            QMessageBox.information(
                self,
                tr("重启后迁移"),
                tr("全部应用数据将在下次启动时迁移。迁移成功后才会切换目录，并清理原数据目录。"),
            )

    def _test_connection(self) -> None:
        if self._rendered_provider_id == "openai" and self._request_api_balance:
            self._request_api_balance()
            return
        try:
            values = self._values()
            if self._rendered_provider_id:
                # 测试目标独立于当前来源；这份快照不写入配置。
                values["ACTIVE_PROVIDER"] = self._rendered_provider_id
            candidate = config_manager.validate_config(values)
        except Exception as exc:
            self._set_feedback(
                self.connection_feedback, f"请先修正配置：{exc}", "danger"
            )
            return
        for key, value in candidate.items():
            if key.endswith("_BASE") and value and not config_manager.is_official_base_url(
                value, key.removesuffix("_BASE").lower()
            ):
                result = QMessageBox.question(
                    self,
                    tr("非官方 API 地址"),
                    tr(f"{key} 会接收当前平台凭据，确认信任并测试连接吗？"),
                )
                if result != QMessageBox.StandardButton.Yes:
                    return
        self.test_button.setEnabled(False)
        bind_text(self.test_button, "测试中…")
        self._set_feedback(
            self.connection_feedback, "正在使用当前输入的凭据测试连接…", "muted"
        )
        # MappingProxyType makes accidental mutation in the worker fail immediately;
        # validation has already produced an independent merged configuration copy.
        self._worker = ConnectionWorker(MappingProxyType(candidate), self)
        self._worker.finished_with_data.connect(self._connection_result)
        self._worker.finished.connect(self._worker.deleteLater)
        self._worker.start()

    def _connection_result(self, data: TokenData) -> None:
        self.test_button.setEnabled(self.credentials_card.isEnabled())
        worker = self._worker
        self._worker = None
        bind_text(self.test_button, "查询余额" if self._rendered_provider_id == "openai" and self._request_api_balance else "测试连接")
        if self._rendered_provider_id == "openai":
            self._update_openai_acquire_controls()
        if worker is not None:
            tested = worker._config
            provider_id = str(tested.get("ACTIVE_PROVIDER", ""))
            current = self._values()
            # 从设置首页查看其他平台时，测试目标是当前表单，保存用的主平台保持不变。
            # 切换表单或改动凭据后，旧结果不能替新连接背书。
            if (
                self._rendered_provider_id != provider_id
                or provider_id in config_manager.get("DISABLED_PROVIDER_IDS", [])
                or any(current.get(key) != value for key, value in tested.items() if (
                    key.startswith(provider_id.upper() + "_")
                    or (provider_id == "antigravity" and key.startswith("GEMINI_"))
                ))
            ):
                self._set_feedback(self.connection_feedback, "配置已变化，请重新测试连接。", "muted")
                return
        if data.status in {"ok", "partial"}:
            if data.status == "ok":
                desktop = (data.per_provider and data.per_provider[0].provider_id == "antigravity"
                           and data.per_provider[0].account_label == "Antigravity Desktop")
                self._set_feedback(self.connection_feedback, "已连接 Antigravity 桌面版。" if desktop else "连接成功。", "success")
            elif any(error.code == "PARTIAL_QUOTA" for error in data.errors):
                self._set_feedback(self.connection_feedback, "已连接部分来源，其他来源暂不可用", "warning")
            else:
                # Collect all error messages from providers that had issues.
                error_messages: list[str] = []
                for per in data.per_provider:
                    for err in per.errors:
                        error_messages.append(f"[{per.provider_name}] {err.message}")
                detail = "\n".join(error_messages) if error_messages else "未知错误"
                self._set_feedback(
                    self.connection_feedback, f"连接失败：\n{detail}", "danger"
                )
        else:
            message = data.errors[0].message if data.errors else "连接失败"
            if data.status == "not_configured" and data.per_provider and data.per_provider[0].provider_id == "antigravity":
                message = "未检测到可用的反重力连接，请打开并登录 Antigravity 桌面版后重试"
            self._set_feedback(self.connection_feedback, message, "danger")
