"""TokenMeter real-time LLM API usage monitor."""

from __future__ import annotations

import ctypes
import sys
from ctypes import wintypes

from config import runtime as config_manager
from core.autostart import AutostartError, autostart_command, sync_autostart
from core.identity import APP_DISPLAY_NAME, APP_VERSION, SINGLE_INSTANCE_MUTEX

__version__ = APP_VERSION

ERROR_ALREADY_EXISTS = 183


def _acquire_single_instance():
    if sys.platform != "win32":
        return True
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    handle = kernel32.CreateMutexW(None, False, SINGLE_INSTANCE_MUTEX)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error() == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        return None
    # Keep the legacy mutex name so upgraded builds still prevent duplicate
    # instances from older TokenSpider binaries using the same user profile.
    return handle


def _release_single_instance(handle) -> None:
    if sys.platform == "win32" and handle:
        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle(handle)


def _handle_exception(exc_type, exc, traceback) -> None:
    if issubclass(exc_type, KeyboardInterrupt):
        sys.__excepthook__(exc_type, exc, traceback)
        return
    config_manager.logger().critical(
        "Unhandled application error", exc_info=(exc_type, exc, traceback)
    )


class App:
    def __init__(self):
        from PySide6.QtWidgets import QApplication

        from ui.i18n import configure_language
        from ui.qt_theme import app_icon, configure_theme
        from ui.qt_tray import SystemTray
        from ui.qt_widget import FloatingWidget

        instance = QApplication.instance()
        self.qt_app = instance if isinstance(instance, QApplication) else QApplication(sys.argv)
        self.qt_app.setQuitOnLastWindowClosed(False)
        self.qt_app.setApplicationName(APP_DISPLAY_NAME)
        configure_language(self.qt_app, config_manager.get("UI_LANGUAGE", "system"))
        configure_theme(
            self.qt_app,
            config_manager.get("UI_THEME", "dark"),
            light_accent=config_manager.get("UI_LIGHT_ACCENT_COLOR", "#2F72E8"),
            dark_accent=config_manager.get("UI_DARK_ACCENT_COLOR", "#3478F6"),
            light_panel_opacity=config_manager.get("UI_LIGHT_PANEL_OPACITY", 100),
            dark_panel_opacity=config_manager.get("UI_DARK_PANEL_OPACITY", 100),
            light_basic_transparency=config_manager.get("UI_LIGHT_BASIC_TRANSPARENCY", 12),
            dark_basic_transparency=config_manager.get("UI_DARK_BASIC_TRANSPARENCY", 16),
            sync_accent=config_manager.get("UI_SYNC_ACCENT_COLOR", True),
        )
        self.qt_app.setWindowIcon(app_icon(64))
        self.widget = FloatingWidget(tray_icon=None)
        self.tray = SystemTray(self)
        self.widget.tray = self.tray

    def run(self):
        sys.excepthook = _handle_exception
        config_manager.logger().info("%s %s started", APP_DISPLAY_NAME, __version__)
        self.tray.run()
        try:
            return self.qt_app.exec()
        finally:
            self.tray.stop()
            config_manager.logger().info("%s stopped", APP_DISPLAY_NAME)


def _smoke_test() -> int:
    """Validate the packaged Qt runtime and real UI without credentials or network requests."""
    try:
        from PySide6.QtWidgets import QApplication

        from ui.qt_ball import FloatingUsageBall
        from ui.qt_panel import MainPanel
        from ui.qt_theme import configure_theme

        app = QApplication.instance() or QApplication([])
        # Qt 的 instance() 也可能返回非图形应用；自检必须在真正的 QApplication 上执行。
        if not isinstance(app, QApplication):
            return 1
        configure_theme(app, "dark")
        ball = FloatingUsageBall(88)
        panel = MainPanel()
        try:
            ball.show()
            panel.resize(820, 564)
            panel.show()
            app.processEvents()
            return 0 if not ball.grab().isNull() and not panel.grab().isNull() else 1
        finally:
            panel.close()
            ball.close()
            app.processEvents()
    except Exception:
        # 无控制台打包程序的 stderr 可能为空；必须以非零状态退出，不能停留在错误弹窗里被误判为成功。
        if sys.stderr is not None:
            import traceback

            traceback.print_exc()
        return 1


def main() -> int:
    # 自检先于单实例锁和配置初始化，既避免被已运行实例短路，也不读取账户或修改启动项。
    if "--smoke-test" in sys.argv:
        return _smoke_test()
    instance_handle = _acquire_single_instance()
    if instance_handle is None:
        from ui.i18n import startup_running_message

        # 重复启动只读语言偏好，不执行数据迁移、凭据初始化或启动项同步。
        message = startup_running_message(APP_DISPLAY_NAME, config_manager.read_ui_language_preference())
        ctypes.windll.user32.MessageBoxW(None, message, APP_DISPLAY_NAME, 0x40)
        return 0
    try:
        config_manager.initialize()
        try:
            sync_autostart(bool(config_manager.get("AUTO_START_ENABLED", False)))
        except AutostartError as exc:
            # 注册表异常不能阻止手动启动；设置页保存时仍会给出可见错误。
            config_manager.logger().warning(
                "Windows autostart state could not be synchronized: %s; command=%r",
                exc,
                autostart_command(),
                exc_info=True,
            )
        # 更新清理依赖已解析的数据目录，但必须先于 QApplication 执行。
        from updater.client import cleanup_pending_update

        cleanup_pending_update()
        return int(App().run())
    finally:
        _release_single_instance(instance_handle)


if __name__ == "__main__":
    raise SystemExit(main())
