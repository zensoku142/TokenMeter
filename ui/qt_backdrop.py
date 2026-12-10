"""Optional Windows 11 acrylic backdrop support with a no-op safe fallback."""

from __future__ import annotations

import ctypes
import sys
from ctypes import wintypes

from PySide6.QtGui import QColor, QGuiApplication


class ACCENT_POLICY(ctypes.Structure):
    _fields_ = [
        ("AccentState", ctypes.c_int),
        ("AccentFlags", ctypes.c_int),
        ("GradientColor", ctypes.c_uint),
        ("AnimationId", ctypes.c_int),
    ]


class WINDOWCOMPOSITIONATTRIBDATA(ctypes.Structure):
    _fields_ = [
        ("Attribute", ctypes.c_int),
        ("Data", ctypes.POINTER(ACCENT_POLICY)),
        ("SizeOfData", ctypes.c_size_t),
    ]


WCA_ACCENT_POLICY = 19
ACCENT_DISABLED = 0
ACCENT_ENABLE_ACRYLICBLURBEHIND = 4
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_DONOTROUND = 1
DWMWCP_ROUND = 2
DWMWA_BORDER_COLOR = 34
DWMWA_COLOR_DEFAULT = 0xFFFFFFFF
DWMWA_COLOR_NONE = 0xFFFFFFFE
SM_REMOTESESSION = 0x1000


def _acrylic_gradient(tint: str) -> int:
    """AABBGGRR with alpha 1: DWM pulls the backdrop luminosity toward this color; Qt paints the visible tint."""
    color = QColor(tint)
    return 0x01000000 | (color.blue() << 16) | (color.green() << 8) | color.red()


def _set_dwm_attribute(dwm, hwnd: int, attribute: int, value: int) -> bool:
    native_value = ctypes.c_int(value)
    result = dwm.DwmSetWindowAttribute(
        wintypes.HWND(hwnd),
        wintypes.DWORD(attribute),
        ctypes.byref(native_value),
        ctypes.sizeof(native_value),
    )
    return result == 0


def acrylic_supported() -> bool:
    """Return True only when running on Windows 11 with the native Windows QPA platform."""
    if sys.platform != "win32":
        return False
    if QGuiApplication.platformName() != "windows":
        return False
    try:
        return sys.getwindowsversion().build >= 22000
    except (AttributeError, OSError):
        return False


def transparency_allowed() -> bool:
    """Return False in a remote desktop session, where DWM does not draw the acrylic blur."""
    # 远程桌面里系统不画模糊，只剩几乎透明的底色，文字会看不清。
    # 关闭系统"透明效果"后这种模糊实测仍会绘制，所以不检查透明效果和节电模式。
    if sys.platform != "win32":
        return False
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        get_metrics = user32.GetSystemMetrics
        get_metrics.argtypes = (ctypes.c_int,)
        get_metrics.restype = ctypes.c_int
        return get_metrics(SM_REMOTESESSION) == 0
    except (AttributeError, OSError):
        return False


def set_window_acrylic(hwnd: int, enabled: bool, tint: str = "#000000") -> bool:
    """Enable or disable Windows 11 acrylic blur-behind for a native window handle."""
    if sys.platform != "win32" or not hwnd:
        return False
    try:
        dwm = ctypes.WinDLL("dwmapi", use_last_error=True)
        dwm.DwmSetWindowAttribute.argtypes = (
            wintypes.HWND,
            wintypes.DWORD,
            ctypes.c_void_p,
            wintypes.DWORD,
        )
        dwm.DwmSetWindowAttribute.restype = ctypes.c_long

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        set_composition = user32.SetWindowCompositionAttribute
        set_composition.argtypes = (
            wintypes.HWND,
            ctypes.POINTER(WINDOWCOMPOSITIONATTRIBDATA),
        )
        set_composition.restype = wintypes.BOOL

        if enabled:
            _set_dwm_attribute(
                dwm,
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DWMWCP_ROUND,
            )
            # 系统给圆角窗口加的 1px 深灰描边会在玻璃外圈画出一道灰线，改由面板自己画浅色边缘。
            _set_dwm_attribute(dwm, hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE)
            policy = ACCENT_POLICY(
                ACCENT_ENABLE_ACRYLICBLURBEHIND,
                2,
                _acrylic_gradient(tint),
                0,
            )
            data = WINDOWCOMPOSITIONATTRIBDATA(
                WCA_ACCENT_POLICY,
                ctypes.pointer(policy),
                ctypes.sizeof(policy),
            )
            return bool(set_composition(wintypes.HWND(hwnd), ctypes.byref(data)))

        policy = ACCENT_POLICY(ACCENT_DISABLED, 0, 0, 0)
        data = WINDOWCOMPOSITIONATTRIBDATA(
            WCA_ACCENT_POLICY,
            ctypes.pointer(policy),
            ctypes.sizeof(policy),
        )
        set_composition(wintypes.HWND(hwnd), ctypes.byref(data))
        _set_dwm_attribute(dwm, hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT)
        _set_dwm_attribute(
            dwm,
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_DONOTROUND,
        )
        return False
    except (AttributeError, OSError, TypeError, ValueError):
        return False
