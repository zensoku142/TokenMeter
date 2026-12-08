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


class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_ubyte),
        ("BatteryFlag", ctypes.c_ubyte),
        ("BatteryLifePercent", ctypes.c_ubyte),
        ("SystemStatusFlag", ctypes.c_ubyte),
        ("BatteryLifeTime", wintypes.DWORD),
        ("BatteryFullLifeTime", wintypes.DWORD),
    ]


WCA_ACCENT_POLICY = 19
ACCENT_DISABLED = 0
ACCENT_ENABLE_ACRYLICBLURBEHIND = 4
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_DONOTROUND = 1
DWMWCP_ROUND = 2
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
    """Return False when system transparency is disabled, remote, or in battery saver."""
    # 这些情况下 DWM 不画模糊，只剩几乎透明的底色，文字会看不清。
    if sys.platform != "win32":
        return False
    import winreg

    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        ) as key:
            value, _reg_type = winreg.QueryValueEx(key, "EnableTransparency")
            if value == 0:
                return False
    except OSError:
        pass

    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        get_metrics = user32.GetSystemMetrics
        get_metrics.argtypes = (ctypes.c_int,)
        get_metrics.restype = ctypes.c_int
        if get_metrics(SM_REMOTESESSION) != 0:
            return False

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        get_power_status = kernel32.GetSystemPowerStatus
        get_power_status.argtypes = (ctypes.POINTER(SYSTEM_POWER_STATUS),)
        get_power_status.restype = wintypes.BOOL
        status = SYSTEM_POWER_STATUS()
        if get_power_status(ctypes.byref(status)) and (status.SystemStatusFlag & 1):
            return False
    except (AttributeError, OSError):
        return False
    return True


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
        _set_dwm_attribute(
            dwm,
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_DONOTROUND,
        )
        return False
    except (AttributeError, OSError, TypeError, ValueError):
        return False
