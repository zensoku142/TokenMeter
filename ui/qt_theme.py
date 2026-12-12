"""Application theme tokens, controller, and shared painted assets."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from random import Random
from typing import Literal, SupportsFloat, TypeAlias

from PySide6.QtCore import QObject, QPointF, QRectF, Qt, Signal
from PySide6.QtGui import (
    QBrush,
    QColor,
    QFont,
    QFontDatabase,
    QGuiApplication,
    QIcon,
    QImage,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPalette,
    QPen,
    QPixmap,
)

ThemeMode: TypeAlias = Literal["system", "light", "dark"]


@dataclass(frozen=True, slots=True)
class ThemeTokens:
    name: Literal["light", "dark"]
    window: str
    surface: str
    elevated: str
    border: str
    border_hover: str
    text: str
    value: str
    subtext: str
    muted: str
    disabled: str
    accent: str
    accent_hover: str
    accent_soft: str
    accent_text: str
    on_accent: str
    selection: str
    success: str
    warning: str
    danger: str
    shadow: str
    heat: tuple[str, ...]
    panel_opacity: int
    glass_tint: str
    acrylic_tint: str
    glass_border: str
    glass_highlight: str
    rail_fill: str
    chart: str
    glass_fill: str
    glass_fill_hover: str
    card_fill: str
    card_border: str
    card_highlight: str
    glass_fill_active: str
    chip_fill: str
    chip_active_fill: str
    chip_active_border: str
    button_fill: str


LIGHT_THEME = ThemeTokens(
    name="light",
    window="#F7F7F8",
    surface="#FFFFFF",
    elevated="#FFFFFF",
    border="#90949B",
    border_hover="#707782",
    text="#25272B",
    value="#111318",
    subtext="#535A66",
    muted="#565D69",
    disabled="#A8ADB5",
    accent="#2F72E8",
    accent_hover="#1E61D2",
    accent_soft="#E9F1FF",
    accent_text="#1755B8",
    on_accent="#FFFFFF",
    selection="#2076FA",
    success="#087A4A",
    warning="#946000",
    danger="#C43B4D",
    shadow="#24111827",
    heat=("#F0F3F8", "#DCE8FB", "#B7D0F8", "#84AEF3", "#4E88ED", "#2F72E8"),
    panel_opacity=100,
    glass_tint="#F8F9FC",
    acrylic_tint="#C3FCFDFF",
    glass_border="#B3FFFFFF",
    glass_highlight="#E6FFFFFF",
    rail_fill="#E6FAFAFC",
    chart="#111114",
    glass_fill="#12111318",
    glass_fill_hover="#17111114",
    card_fill="#85FFFFFF",
    card_border="#BFFFFFFF",
    card_highlight="#D9FFFFFF",
    glass_fill_active="#1C111114",
    chip_fill="#73FFFFFF",
    chip_active_fill="#F2FFFFFF",
    chip_active_border="#14111318",
    button_fill="#8CFFFFFF",
)

DARK_THEME = ThemeTokens(
    name="dark",
    window="#151515",
    surface="#1D1D1D",
    elevated="#242424",
    border="#6A6A6A",
    border_hover="#858585",
    text="#E6E6E6",
    value="#FAFAFA",
    subtext="#B4B4BA",
    muted="#A8A8AE",
    disabled="#55555B",
    accent="#3478F6",
    accent_hover="#5A93FA",
    accent_soft="#20304A",
    accent_text="#8AB8FF",
    on_accent="#FFFFFF",
    selection="#2076FA",
    success="#18C77A",
    warning="#F2AB3B",
    danger="#FF6477",
    shadow="#6E000000",
    heat=("#242424", "#28364E", "#294C7A", "#2B62A7", "#2F76D7", "#3B82F6"),
    panel_opacity=100,
    glass_tint="#16161C",
    acrylic_tint="#B005050B",
    glass_border="#29FFFFFF",
    glass_highlight="#33FFFFFF",
    rail_fill="#E6222228",
    chart="#FFFFFF",
    glass_fill="#12FFFFFF",
    glass_fill_hover="#1FFFFFFF",
    card_fill="#0FFFFFFF",
    card_border="#1AFFFFFF",
    card_highlight="#12FFFFFF",
    glass_fill_active="#29FFFFFF",
    chip_fill="#14FFFFFF",
    chip_active_fill="#38FFFFFF",
    chip_active_border="#24FFFFFF",
    button_fill="#1AFFFFFF",
)


# These names remain import-compatible while new UI code reads ThemeTokens at
# paint time. They deliberately resolve to the dark palette used before startup.
C_MASK = "#010101"
C_DEEP = DARK_THEME.window
C_PANEL = DARK_THEME.window
C_SURFACE = DARK_THEME.surface
C_CARD = DARK_THEME.elevated
C_CARD_DEEP = DARK_THEME.surface
C_BORDER = DARK_THEME.border
C_DIVIDER = DARK_THEME.border
C_GLASS_CARD = DARK_THEME.surface
C_GLASS_CARD_HOVER = DARK_THEME.elevated
C_GLASS_BORDER = DARK_THEME.border
C_GLASS_BORDER_HOVER = DARK_THEME.border_hover
C_CARD_HOVER = DARK_THEME.elevated
C_ACCENT = DARK_THEME.accent
C_BRIGHT_BLUE = DARK_THEME.accent_hover
C_HIGHLIGHT_BLUE = DARK_THEME.accent_hover
C_PALE_BLUE = DARK_THEME.accent_hover
C_DEEP_BLUE = DARK_THEME.accent
C_LOW_BLUE = DARK_THEME.accent_soft
C_ACCENT_2 = DARK_THEME.accent_hover
C_TEXT = DARK_THEME.text
C_VALUE = DARK_THEME.value
C_SUBTEXT = DARK_THEME.subtext
C_TIME = DARK_THEME.muted
C_MUTED = DARK_THEME.muted
C_DISABLED = DARK_THEME.disabled
C_ROW_BG = DARK_THEME.surface
C_GREEN = DARK_THEME.success
C_YELLOW = DARK_THEME.warning
C_RED = DARK_THEME.danger
C_HEAT = DARK_THEME.heat

PANEL_PADDING = 14
SECTION_SPACING = 8
CARD_PADDING = 12
CARD_RADIUS = 8
CONTROL_RADIUS = 9
HEADER_HEIGHT = 54
METRIC_CARD_HEIGHT = 100
ACTIVITY_CARD_HEIGHT = 176
LOWER_CARD_HEIGHT = 128
STATUS_BAR_HEIGHT = 38


def _mix_color(first: str, second: str, second_weight: float) -> str:
    """Blend two opaque colors while retaining the selected accent's hue."""
    left = QColor(first)
    right = QColor(second)
    weight = max(0.0, min(1.0, float(second_weight)))
    mixed = QColor(
        round(left.red() * (1 - weight) + right.red() * weight),
        round(left.green() * (1 - weight) + right.green() * weight),
        round(left.blue() * (1 - weight) + right.blue() * weight),
    )
    return mixed.name(QColor.NameFormat.HexRgb).upper()


def _relative_luminance(color: str) -> float:
    value = QColor(color)

    def linear(channel: float) -> float:
        return (
            channel / 12.92
            if channel <= 0.04045
            else ((channel + 0.055) / 1.055) ** 2.4
        )

    red, green, blue = (
        linear(channel)
        for channel in (value.redF(), value.greenF(), value.blueF())
    )
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast(first: str, second: str) -> float:
    lighter, darker = sorted(
        (_relative_luminance(first), _relative_luminance(second)), reverse=True
    )
    return (lighter + 0.05) / (darker + 0.05)


def _readable_accent(accent: str, surface: str, theme_name: str) -> str:
    if _contrast(accent, surface) >= 4.5:
        return accent
    target = "#000000" if theme_name == "light" else "#FFFFFF"
    for step in range(1, 11):
        candidate = _mix_color(accent, target, step / 10)
        if _contrast(candidate, surface) >= 4.5:
            return candidate
    return target


def derive_theme_tokens(
    base: ThemeTokens,
    accent_color: str,
    panel_opacity: int = 100,
) -> ThemeTokens:
    """Derive every non-semantic accent role from one user-selected color."""
    accent = QColor(str(accent_color).strip())
    if not accent.isValid() or accent.alpha() != 255:
        raise ValueError("Accent color must be an opaque #RRGGBB color")
    normalized = accent.name(QColor.NameFormat.HexRgb).upper()
    opacity = int(panel_opacity)
    if not 70 <= opacity <= 100:
        raise ValueError("Panel opacity must be between 70 and 100")
    if normalized == base.accent.upper():
        # 精确复用既有派生色，保证用户未自定义时与当前版本像素级一致。
        return replace(base, panel_opacity=opacity)

    hover_target = "#000000" if base.name == "light" else "#FFFFFF"
    heat_base = base.heat[0]
    heat = (
        heat_base,
        *(
            _mix_color(heat_base, normalized, weight)
            for weight in (0.18, 0.36, 0.56, 0.76)
        ),
        normalized,
    )
    black_contrast = _contrast("#000000", normalized)
    white_contrast = _contrast("#FFFFFF", normalized)
    soft = _mix_color(base.surface, normalized, 0.16)
    return replace(
        base,
        accent=normalized,
        accent_hover=_mix_color(normalized, hover_target, 0.16),
        accent_soft=soft,
        # 小号强调文字常落在选中态底色上，按实际背景校准可读性。
        accent_text=_readable_accent(normalized, soft, base.name),
        on_accent="#000000" if black_contrast > white_contrast else "#FFFFFF",
        selection=normalized,
        heat=heat,
        chart=normalized,
        panel_opacity=opacity,
    )


def panel_background(
    color: str,
    theme: ThemeTokens | None = None,
    *,
    blur: bool = False,
) -> QColor:
    """Return a translucent panel background without fading foreground content."""
    tokens = theme or current_theme()
    if blur:
        # DWM 只模糊后景。底色留出足够透色空间，让墙纸的冷暖穿过卡片，同时维持主题的明暗层次。
        result = QColor(tokens.acrylic_tint)
        minimum = result.alpha()
        alpha = round(minimum + (235 - minimum) * (tokens.panel_opacity - 70) / 30)
    else:
        result = QColor(color)
        alpha = round(255 * tokens.panel_opacity / 100)
    result.setAlpha(alpha)
    return result


def fallback_panel_background(theme: ThemeTokens, transparency: int) -> QColor:
    color = QColor("#F1F3F6" if theme.name == "light" else "#22252D")
    color.setAlpha(round(255 * (100 - transparency) / 100))
    return color


def fallback_card_background(theme: ThemeTokens, transparency: int) -> QColor:
    light = theme.name == "light"
    if transparency == 0:
        return QColor("#FFFFFF" if light else "#2D313A")
    # 半透明底板上再盖一层卡面，图表与小字下方比卡片间隙更稳；前景控件本身保持不透明。
    return QColor(255, 255, 255, 148) if light else QColor(66, 72, 83, 87)


def _rgba_css(color: str) -> str:
    value = QColor(color)
    return f"rgba({value.red()}, {value.green()}, {value.blue()}, {value.alpha()})"


def chart_color(tokens: ThemeTokens, strength: float) -> QColor:
    """Return the chart ink at ``strength`` opacity (clamped to 0–1)."""
    color = QColor(tokens.chart)
    color.setAlphaF(max(0.0, min(1.0, float(strength))))
    return color


def chart_bar_colors(
    values: Sequence[SupportsFloat],
    tokens: ThemeTokens,
    highlight: int | None = None,
) -> list[QColor]:
    """Value-proportional bar colors: 0.28 + 0.64 × value / peak; the highlighted bar is fully opaque."""
    numbers = [max(0.0, float(value)) for value in values]
    peak = max(numbers, default=0.0)
    colors = []
    for index, value in enumerate(numbers):
        if index == highlight:
            strength = 1.0
        elif peak <= 0:
            strength = 0.28
        else:
            strength = 0.28 + 0.64 * value / peak
        colors.append(chart_color(tokens, strength))
    return colors


@lru_cache(maxsize=1)
def _glass_grain() -> QPixmap:
    # 缓存一张可平铺的灰度图；滚动、拖动和透明度预览时无需按窗口面积重新生成噪点。
    pixels = Random(26).randbytes(128 * 128)
    tile = QImage(pixels, 128, 128, 128, QImage.Format.Format_Grayscale8)
    return QPixmap.fromImage(tile)


def paint_glass_panel(
    painter: QPainter,
    rect: QRectF | QPainterPath,
    radius: float,
    fill: QColor,
    tokens: ThemeTokens,
    *,
    highlight: QColor | None = None,
    border: QColor | None = None,
    grain: bool = False,
    acrylic: bool = False,
    sheen: bool = False,
) -> None:
    """Paint a rounded glass surface with a thin gradient rim."""
    if isinstance(rect, QPainterPath):
        # 细环贴边时保留两端凹弧，只复用面板的材质。
        path = rect
    else:
        path = QPainterPath()
        path.addRoundedRect(QRectF(rect).adjusted(0.5, 0.5, -0.5, -0.5), radius, radius)
    # 小字号与图表覆盖在同一层玻璃上，降低纹理强度，保留系统背景模糊。
    grain_opacity = (0.032 if tokens.name == "light" else 0.025) if grain else 0.0
    _paint_glass_path(painter, path, fill, tokens, highlight, border, grain_opacity, acrylic=acrylic, sheen=sheen)


def paint_panel_surface(
    painter: QPainter, rect: QRectF | QPainterPath, *, blur: bool, basic_transparency: int | None,
) -> None:
    # 主面板与细环弹卡共用同一层底色，透明度只影响背景，不降低文字和进度条的对比度。
    tokens = current_theme()
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    if basic_transparency is not None:
        light = tokens.name == "light"
        paint_glass_panel(
            painter, rect, 8, fallback_panel_background(tokens, basic_transparency), tokens,
            border=QColor("#CBD1D9" if light else "#424852"),
            highlight=QColor("#FFFFFF" if light else "#515864"),
        )
        return
    # Windows 亚克力自带颗粒，关闭原生模糊时由 Qt 补上同一层材质。
    paint_glass_panel(
        painter, rect, 8, panel_background(tokens.glass_tint, tokens, blur=blur), tokens,
        grain=not blur, acrylic=blur, sheen=True,
    )


def paint_quota_ring(
    painter: QPainter, rect: QRectF, remaining: float | None, tone: str,
    color: str, width: float, *, counterclockwise: bool = False,
) -> None:
    theme = current_theme()
    active = {"low": theme.warning, "empty": theme.danger, "stale": theme.muted}.get(tone, color)
    # 耗尽时没有弧长，用红色空轨区别于没有读数的灰轨。
    track = QColor(theme.danger if tone == "empty" else theme.glass_fill_active)
    if tone == "empty":
        track.setAlpha(150)
    painter.setBrush(Qt.BrushStyle.NoBrush)
    painter.setPen(QPen(track, width))
    painter.drawEllipse(rect)
    if remaining is not None and remaining > 0:
        pen = QPen(QColor(active), width)
        pen.setCapStyle(Qt.PenCapStyle.RoundCap)
        painter.setPen(pen)
        span = round(remaining * 3.6 * 16)
        painter.drawArc(rect, 90 * 16, span if counterclockwise else -span)


def paint_compact_glass(
    painter: QPainter, path: QPainterPath, tokens: ThemeTokens, *,
    blur: bool = False, basic_transparency: int | None = None,
) -> None:
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    shadow = QColor(tokens.shadow)
    for width, alpha in ((5, 16), (3, 28)):
        shadow.setAlpha(alpha)
        painter.strokePath(path, QPen(shadow, width))
    paint_panel_surface(painter, path, blur=blur, basic_transparency=basic_transparency)


def _paint_glass_path(
    painter: QPainter, path: QPainterPath, fill: QColor, tokens: ThemeTokens,
    highlight: QColor | None, border: QColor | None, grain_opacity: float,
    *, acrylic: bool = False, sheen: bool = False,
) -> None:
    painter.save()
    bounds = path.boundingRect()
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(fill)
    painter.drawPath(path)
    if grain_opacity:
        painter.save()
        painter.setClipPath(path)
        painter.setOpacity(grain_opacity)
        # SourceAtop 只改变颜色；颗粒不能把用户选择的透明度重新填实。
        painter.setCompositionMode(QPainter.CompositionMode.CompositionMode_SourceAtop)
        painter.drawTiledPixmap(bounds.toRect(), _glass_grain())
        painter.restore()
    if sheen:
        # 沿用主面板顶部 219 个逻辑像素的高光，短弹窗只截取同一段渐变，不按高度压缩。
        gloss = QLinearGradient(bounds.topLeft(), bounds.topLeft() + QPointF(0, 219))
        gloss.setColorAt(0, QColor(255, 255, 255, 26))
        gloss.setColorAt(1, QColor(255, 255, 255, 0))
        painter.fillPath(path, gloss)
    # 边缘顶部亮，向下逐渐过渡为普通描边。
    rim_highlight = QColor(highlight) if highlight is not None else QColor(tokens.glass_highlight)
    rim_border = border if border is not None else QColor(tokens.glass_border)
    if acrylic:
        # 样窗的高光只落在顶部 8px。高光与原描边叠加后一次画出，圆角处不会叠出灰边。
        rim = QLinearGradient(bounds.topLeft(), bounds.topLeft() + QPointF(0, 8))
        rim_highlight.setAlpha(round(rim_highlight.alpha() + rim_border.alpha() * (1 - rim_highlight.alphaF())))
    else:
        rim = QLinearGradient(bounds.topLeft(), bounds.bottomLeft())
        rim.setColorAt(0.4, rim_border)
    rim.setColorAt(0.0, rim_highlight)
    rim.setColorAt(1.0, rim_border)
    painter.strokePath(path, QPen(QBrush(rim), 1))
    painter.restore()


def _panel_css(color: str, theme: ThemeTokens) -> str:
    value = panel_background(color, theme)
    return f"rgba({value.red()}, {value.green()}, {value.blue()}, {value.alpha()})"


def _theme_tokens(theme: ThemeTokens | str | None) -> ThemeTokens:
    if isinstance(theme, ThemeTokens):
        return theme
    if theme == "light":
        return LIGHT_THEME
    if theme in (None, "dark"):
        return DARK_THEME if theme == "dark" else current_theme()
    raise ValueError("Theme must be light or dark")


def build_app_style(theme: ThemeTokens | str | None = None) -> str:
    """Build the complete application QSS for one resolved theme."""
    tokens = _theme_tokens(theme)
    panel_note = "#DCDEE4" if tokens.name == "dark" else tokens.subtext
    panel_link = tokens.accent_text
    offpeak = QColor(tokens.success)
    # 保持默认蓝色选中态的白字，同时避免极浅自定义主色导致白字不可见。
    activity_text = "#FFFFFF" if _contrast("#FFFFFF", tokens.selection) >= 4.0 else "#000000"
    panel_surface = _panel_css(tokens.surface, tokens)
    panel_elevated = _panel_css(tokens.elevated, tokens)
    divider = QColor(tokens.border)
    divider_color = f"rgba({divider.red()}, {divider.green()}, {divider.blue()}, 82)"
    glass_fill = QColor(tokens.glass_fill)
    glass_fill_css = f"rgba({glass_fill.red()}, {glass_fill.green()}, {glass_fill.blue()}, {glass_fill.alpha()})"
    glass_fill_hover = QColor(tokens.glass_fill_hover)
    glass_fill_hover_css = (
        f"rgba({glass_fill_hover.red()}, {glass_fill_hover.green()}, "
        f"{glass_fill_hover.blue()}, {glass_fill_hover.alpha()})"
    )
    pinned_fill = QColor(tokens.accent)
    pinned_fill_css = f"rgba({pinned_fill.red()}, {pinned_fill.green()}, {pinned_fill.blue()}, 56)"
    glass_fill_active = QColor(tokens.glass_fill_active)
    glass_fill_active_css = (
        f"rgba({glass_fill_active.red()}, {glass_fill_active.green()}, "
        f"{glass_fill_active.blue()}, {glass_fill_active.alpha()})"
    )
    # 平台胶囊、分段控件和圆形按钮：浅色是白色玻璃，深色是白色薄染；选中项更实并带细描边。
    chip_css, chip_on_css, round_button_css = (
        _rgba_css(color)
        for color in (
            tokens.chip_fill,
            tokens.chip_active_fill,
            tokens.button_fill,
        )
    )
    return f"""
QWidget {{
    color: {tokens.text};
    font-family: "Microsoft YaHei UI";
    font-size: 12px;
}}
QWidget#panelRoot {{
    background: transparent;
}}
QDialog {{
    background: {tokens.window};
}}
QFrame#panelFrame {{
    background: transparent;
    border: 0;
    border-radius: 8px;
}}
QFrame#panelCard {{
    background: transparent;
    border: 0;
}}
QWidget#panelHeader, QWidget#topSection {{
    background: transparent;
    border: 0;
}}
QFrame#card {{
    background: {panel_surface};
    border: 1px solid {tokens.border};
    border-radius: 8px;
}}
QFrame#card:hover {{
    background: {panel_elevated};
    border-color: {tokens.border_hover};
}}
QFrame#activityTooltip {{
    background: {tokens.elevated};
    border: 1px solid {tokens.border_hover};
    border-radius: 9px;
}}
QTabWidget::pane {{
    border: 1px solid {tokens.border};
    border-radius: 12px;
    top: -1px;
}}
QTabBar::tab {{
    min-height: 30px;
    padding: 0 14px;
    color: {tokens.subtext};
    background: transparent;
    border: 1px solid transparent;
    border-bottom: 2px solid transparent;
}}
QTabBar::tab:selected {{
    color: {tokens.text};
    border-bottom-color: {tokens.accent};
}}
QTabBar::tab:hover {{ color: {tokens.text}; }}
QTabWidget#settingsTabs::pane {{ border: 0; top: 0; }}
QTabWidget#settingsTabs QTabBar {{ background: transparent; font-size: 13px; }}
QTabWidget#settingsTabs QTabBar::scroller {{ width: 56px; }}
QTabWidget#settingsTabs QTabBar QToolButton {{
    min-width: 0;
    min-height: 0;
    margin: 9px 2px;
    padding: 0;
    border: 0;
    border-radius: 12px;
    background: {glass_fill_css};
}}
QTabWidget#settingsTabs QTabBar QToolButton:hover {{ background: {glass_fill_hover_css}; }}
QTabWidget#settingsTabs QTabBar QToolButton:disabled {{ background: transparent; }}
QTabBar#settingsSectionTabs {{ font-size: 13px; }}
QDialog#settingsPage QScrollBar::add-page:vertical,
QDialog#settingsPage QScrollBar::sub-page:vertical {{ background: transparent; }}
QDialog#settingsPage QFrame#panelCard {{
    border: 2px solid {"rgba(39, 56, 84, 45)" if tokens.name == "light" else "transparent"};
    border-radius: 10px;
}}
QDialog#settingsPage QLabel[tone="muted"] {{ color: {"#CCD0D8" if tokens.name == "dark" else tokens.subtext}; }}
QDialog#settingsPage QLabel#settingsRowTitle, QDialog#settingsPage QLabel#cardTitle {{
    color: {tokens.value};
}}
QDialog#settingsPage QLabel#cardTitle {{ font-size: 14px; }}
QDialog#settingsPage QLabel#settingsField {{ font-size: 13px; }}
QDialog[objectName="settingsPage"] QPushButton, QDialog#settingsPage QToolButton#loginAdvanced {{
    background: {round_button_css};
    border: 1px solid transparent;
    border-radius: 9px;
    color: {tokens.text};
}}
QDialog[objectName="settingsPage"] QPushButton:hover, QDialog#settingsPage QToolButton#loginAdvanced:hover {{
    background: {glass_fill_active_css};
}}
QDialog[objectName="settingsPage"] QPushButton:focus, QDialog#settingsPage QToolButton#loginAdvanced:focus {{
    border-color: {tokens.accent_text};
}}
QDialog[objectName="settingsPage"] QPushButton:disabled {{ color: {tokens.disabled}; }}
QDialog#settingsPage QToolButton#loginAdvanced, QDialog#settingsPage QPushButton#providerDashboardButton {{
    color: {tokens.accent_text}; background: transparent; min-height: 26px; padding: 0 6px;
}}
QDialog#settingsPage QPushButton#providerDashboardButton:hover {{ background: {glass_fill_hover_css}; }}
QPushButton#settingsAction {{
    color: {tokens.accent_text};
    background: {tokens.accent_soft};
    border: 1px solid transparent;
    border-radius: 8px;
    min-height: 32px;
    font-weight: 600;
}}
QPushButton#settingsAction:hover, QPushButton#settingsAction:focus {{
    border-color: {tokens.accent_text};
}}
QPushButton#settingsAction:pressed {{ background: {tokens.selection}; color: {activity_text}; }}
QPushButton#settingsAction:disabled {{ background: {glass_fill_css}; color: {tokens.disabled}; }}
QPushButton#settingsHomeRoute {{
    background: transparent;
    border: 1px solid transparent;
    padding: 0;
    min-height: 66px;
    border-radius: 6px;
}}
QPushButton#settingsHomeRoute:hover {{ background: {glass_fill_css}; }}
QPushButton#settingsHomeRoute:pressed {{ background: {glass_fill_active_css}; }}
QPushButton#settingsHomeRoute:focus {{ border-color: {tokens.accent_text}; }}
QWidget#settingsHome QToolButton#providerChip {{
    min-height: 28px;
    max-height: 28px;
    padding: 0 5px;
    background: {glass_fill_css};
    font-size: 11px;
}}
QWidget#settingsHome QToolButton#providerChip:hover {{ background: {glass_fill_active_css}; }}
QToolButton#settingsThemeChoice {{
    min-height: 54px;
    padding: 6px 4px;
    background: {glass_fill_css};
    border: 1px solid transparent;
    border-radius: 8px;
    color: {tokens.text};
}}
QToolButton#settingsThemeChoice:hover {{ background: {glass_fill_hover_css}; }}
QToolButton#settingsThemeChoice:checked {{
    border: 2px solid {tokens.accent};
    color: {tokens.accent_text};
    background: {tokens.accent_soft};
}}
QToolButton#settingsThemeChoice:focus {{ border-color: {tokens.accent_text}; }}
QDialog#settingsPage QSlider::groove:horizontal {{
    height: 5px; background: {divider_color}; border-radius: 2px;
}}
QDialog#settingsPage QSlider::sub-page:horizontal {{
    background: {tokens.accent}; border-radius: 2px;
}}
QDialog#settingsPage QSlider::handle:horizontal {{
    background: {tokens.accent}; border: 3px solid {tokens.surface};
    width: 10px; margin: -6px 0; border-radius: 8px;
}}
QDialog#settingsPage QSlider::handle:horizontal:focus {{ border-color: {tokens.accent_text}; }}
QDialog#settingsPage QLineEdit, QDialog#settingsPage QPlainTextEdit,
QDialog#settingsPage QComboBox, QDialog#settingsPage QSpinBox,
QDialog#settingsPage QTimeEdit, QDialog#settingsPage QDateEdit {{
    background: {"rgba(26, 28, 35, 154)" if tokens.name == "dark" else tokens.surface};
    border: 1px solid {"rgba(255, 255, 255, 40)" if tokens.name == "dark" else divider_color};
    border-radius: 9px;
}}
QDialog#settingsPage QLineEdit:focus, QDialog#settingsPage QPlainTextEdit:focus,
QDialog#settingsPage QComboBox:focus, QDialog#settingsPage QSpinBox:focus,
QDialog#settingsPage QTimeEdit:focus, QDialog#settingsPage QDateEdit:focus {{ border-color: {tokens.accent}; }}
QDialog#settingsPage QTimeEdit, QDialog#settingsPage QDateEdit {{
    min-height: 30px;
    padding-left: 8px;
}}
QDialog#settingsPage QComboBox {{ padding-right: 28px; }}
QDialog#settingsPage QComboBox::drop-down {{ border: 0; width: 24px; }}
QDialog#settingsPage QComboBox::down-arrow {{ width: 0; height: 0; }}
/* Qt 会自动扣除箭头按钮宽度，这里只留文字间距，避免重复预留导致百分比被裁切。 */
QDialog#settingsPage QSpinBox {{ padding: 5px 4px 5px 10px; }}
QDialog#settingsPage QSpinBox::up-button,
QDialog#settingsPage QSpinBox::down-button {{
    subcontrol-origin: border;
    width: 26px;
    height: 14px;
    margin-right: 4px;
    border: 0;
    border-radius: 4px;
    background: transparent;
}}
QDialog#settingsPage QSpinBox::up-button {{
    subcontrol-position: top right;
    margin-top: 3px;
}}
QDialog#settingsPage QSpinBox::down-button {{
    subcontrol-position: bottom right;
    margin-bottom: 3px;
}}
QDialog#settingsPage QSpinBox::up-button:hover,
QDialog#settingsPage QSpinBox::down-button:hover {{ background: {tokens.accent_soft}; }}
QDialog#settingsPage QSpinBox::up-button:pressed,
QDialog#settingsPage QSpinBox::down-button:pressed {{ background: {tokens.selection}; }}
QDialog#settingsPage QSpinBox::up-button:disabled,
QDialog#settingsPage QSpinBox::down-button:disabled,
QDialog#settingsPage QSpinBox::up-button:off,
QDialog#settingsPage QSpinBox::down-button:off {{ background: transparent; }}
/* 箭头由设置数字框按主题绘制，避免原生立体按钮和字体差异。 */
QDialog#settingsPage QSpinBox::up-arrow,
QDialog#settingsPage QSpinBox::down-arrow {{ width: 0; height: 0; }}
QLabel#settingsRowTitle {{ font-size: 14px; font-weight: 600; }}
QLabel#settingsSaveStatus {{ font-size: 11px; }}
QLabel#panelTitle {{ color: {tokens.subtext}; font-size: 13px; font-weight: 400; }}
QComboBox#headerProviderCombo {{
    background: transparent;
    border: 0;
    padding: 0;
    font-size: 12px;
}}
QToolButton#settingsBackButton {{
    min-height: 26px;
    max-height: 26px;
    padding: 0 12px 0 8px;
    color: {tokens.text};
    background: {glass_fill_css};
    border: 1px solid transparent;
    border-radius: 14px;
    font-size: 12px;
}}
QToolButton#settingsBackButton:hover {{ background: {glass_fill_hover_css}; }}
QToolButton#settingsBackButton:focus {{ border-color: {tokens.accent}; }}
QFrame#headerProviderPopup {{
    background: transparent;
    border: 0;
}}
QAbstractItemView#headerProviderView {{
    color: {tokens.text};
    background: {tokens.elevated};
    border: 0;
    border-radius: 10px;
    padding: 5px;
    outline: 0;
    selection-background-color: transparent;
    selection-color: {tokens.text};
}}
QLabel#panelSubtitle {{ color: {tokens.text}; font-size: 16px; font-weight: 400; }}
QLabel#pricingBadge {{
    color: {tokens.success};
    background: rgba({offpeak.red()}, {offpeak.green()}, {offpeak.blue()}, {31 if tokens.name == "light" else 46});
    border: 1px solid transparent;
    border-radius: 9px;
    padding: 2px 7px;
    font-size: 11px;
    font-weight: 600;
}}
QLabel#pricingBadge[pricingState="peak"] {{
    color: {tokens.warning};
    background: {glass_fill_css};
    border-color: {tokens.warning};
}}
QLabel#cardTitle {{
    color: {tokens.text};
    font-size: 12px;
    font-weight: 600;
}}
QLabel#metricLabel, QLabel#statLabel {{
    color: {tokens.subtext};
    font-size: 11px;
    font-weight: 400;
}}
QToolButton#workbuddyConnectionButton {{
    color: {tokens.accent_text};
    background: transparent;
    border: 0;
    border-radius: 6px;
    padding: 0 6px;
    min-height: 0;
    font-size: 12px;
    font-weight: 500;
}}
QToolButton#workbuddyConnectionButton:hover {{ background: {tokens.accent_soft}; }}
QToolButton#workbuddyConnectionButton:focus {{ border: 1px solid {tokens.accent}; }}
QLabel#metricIcon {{
    background: {tokens.accent_soft};
    border: 1px solid {tokens.border};
    border-radius: 9px;
}}
QLabel#heroValue {{ color: {tokens.value}; font-size: 30px; font-weight: 700; }}
QLabel#metricValue {{ color: {tokens.value}; font-size: 20px; font-weight: 700; }}
QLabel#accountRowValue {{ color: {tokens.text}; font-size: 12px; font-weight: 600; }}
QLabel#statValue {{ color: {tokens.value}; font-size: 16px; font-weight: 700; }}
QLabel#metricDetail {{
    color: {tokens.subtext};
    font-size: 11px;
}}
QLabel#quotaRowValue {{ color: {tokens.value}; font-size: 12px; font-weight: 600; }}
QProgressBar#quotaBar, QProgressBar#quotaMiniBar {{
    background: {glass_fill_active_css};
    border: 0;
}}
QProgressBar#quotaBar, QProgressBar#quotaBar::chunk {{ border-radius: 3px; }}
QProgressBar#quotaMiniBar, QProgressBar#quotaMiniBar::chunk {{ border-radius: 2px; }}
QProgressBar#quotaBar::chunk, QProgressBar#quotaMiniBar::chunk {{ background: {tokens.success}; }}
QProgressBar#quotaBar[tone="stale"]::chunk, QProgressBar#quotaMiniBar[tone="stale"]::chunk {{
    background: {tokens.muted};
}}
QLabel#quotaRowValue[tone="low"], QLabel#quotaHint {{
    color: {tokens.warning};
    font-weight: 600;
    font-size: 12px;
}}
QLabel#quotaRowValue[tone="empty"] {{ color: {tokens.danger}; font-weight: 700; }}
QLabel#heroValue[tone="low"] {{ color: {tokens.warning}; }}
QLabel#heroValue[tone="empty"] {{ color: {tokens.danger}; }}
QLabel#heroValue[tone="stale"], QLabel#quotaRowValue[tone="stale"] {{ color: {tokens.muted}; }}
QProgressBar#quotaBar[tone="low"]::chunk, QProgressBar#quotaMiniBar[tone="low"]::chunk {{
    background: {tokens.warning};
}}
QProgressBar#quotaBar[tone="empty"]::chunk, QProgressBar#quotaMiniBar[tone="empty"]::chunk {{
    background: {tokens.danger};
}}
QLabel#muted, QLabel[tone="muted"] {{
    color: {tokens.subtext};
    font-size: 12px;
}}
QLabel#activitySummary {{
    color: {tokens.subtext};
    font-size: 10px;
}}
QLabel[tone="success"] {{ color: {tokens.success}; }}
QLabel[tone="warning"] {{ color: {tokens.warning}; }}
QLabel[tone="danger"] {{ color: {tokens.danger}; }}
QLabel#sectionTitle {{ color: {tokens.value}; font-size: 14px; font-weight: 700; }}
QLabel#statusText {{ color: {tokens.muted}; font-size: 11px; }}
QWidget#panelRoot QLabel, QWidget#panelHeader QPushButton, QWidget#panelHeader QToolButton,
QWidget#statusBar QLabel {{ font-family: "Microsoft YaHei UI", "Segoe UI"; }}
QWidget#panelRoot QLabel#metricLabel {{ font-size: 12px; }}
QWidget#panelRoot QLabel#activitySummary {{ font-size: 11px; }}
QWidget#panelRoot QLabel#metricLabel, QWidget#panelRoot QLabel#statLabel,
QWidget#panelRoot QLabel#metricDetail, QWidget#panelRoot QLabel#activitySummary,
QWidget#panelRoot QLabel#muted, QWidget#panelRoot QLabel[tone="muted"],
QWidget#statusBar QLabel#statusText {{ color: {panel_note}; font-size: 12px; }}
/* 三列统计与较大的指标值保持层级，最窄窗口也能完整容纳常用名称。 */
QWidget#panelRoot QLabel#statLabel {{ font-size: 11px; }}
QWidget#panelRoot QToolButton#workbuddyConnectionButton {{ color: {panel_link}; }}
QLabel#minuteUsageState {{ color: {tokens.subtext}; font-size: 12px; }}
QLabel#minuteDateLabel {{ color: {tokens.subtext}; font-size: 11px; }}
QFrame#divider {{ background: {divider_color}; border: 0; }}
QWidget#statusBar {{ border-top: 0; }}
QPushButton, QToolButton {{
    min-height: 32px;
    padding: 0 12px;
    color: {tokens.subtext};
    background: {tokens.surface};
    border: 1px solid {tokens.border};
    border-radius: {CONTROL_RADIUS}px;
}}
QPushButton:hover, QToolButton:hover {{
    color: {tokens.text};
    background: {tokens.elevated};
    border-color: {tokens.border_hover};
}}
QPushButton:pressed, QToolButton:pressed {{ background: {tokens.accent_soft}; }}
QPushButton:focus, QToolButton:focus {{ border-color: {tokens.accent}; }}
QPushButton:disabled, QToolButton:disabled {{ color: {tokens.disabled}; }}
QToolButton#panelToolButton {{
    min-width: 32px;
    max-width: 32px;
    min-height: 32px;
    max-height: 32px;
    padding: 0;
    background: transparent;
    border: 1px solid transparent;
    border-radius: {CONTROL_RADIUS}px;
}}
QToolButton#panelToolButton:hover {{
    background: {glass_fill_hover_css};
    border-color: transparent;
}}
QToolButton#panelToolButton:pressed {{
    background: {tokens.accent_soft};
    border-color: {tokens.border_hover};
}}
QToolButton#panelToolButton:focus {{ border-color: {tokens.accent}; }}
QToolButton#panelToolButton[role="close"]:hover {{
    color: {tokens.danger};
    background: {glass_fill_hover_css};
    border-color: {tokens.danger};
}}
QToolButton#panelToolButton[variant="round"] {{
    min-width: 26px;
    max-width: 26px;
    min-height: 26px;
    max-height: 26px;
    padding: 0;
    background: {round_button_css};
    border: 1px solid transparent;
    border-radius: 14px;
}}
QToolButton#panelToolButton[variant="round"]:hover {{
    background: {glass_fill_hover_css};
    border-color: transparent;
}}
QFrame#panelHeader QToolButton#panelToolButton[variant="round"] {{
    min-width: 28px; max-width: 28px; min-height: 28px; max-height: 28px; border-radius: 15px;
}}
QToolButton#panelToolButton[variant="round"]:pressed {{
    color: {tokens.value};
    background: {glass_fill_active_css};
    border-color: transparent;
}}
QToolButton#panelToolButton[variant="round"]:checked {{
    background: {pinned_fill_css};
    border-color: transparent;
}}
QToolButton#panelToolButton[variant="round"]:focus {{
    border-color: {tokens.accent};
}}
QToolButton#providerChip, QPushButton#providerChip {{
    min-height: 28px;
    max-height: 28px;
    padding: 0 12px 0 8px;
    color: {tokens.text};
    background: {chip_css};
    border: 1px solid transparent;
    border-radius: 15px;
    font-size: 12px;
}}
QPushButton#providerChip {{ padding: 0 8px; font-weight: 400; }}
QPushButton#providerChip:!checked {{ padding: 0 3px; border-radius: 12px; }}
QToolButton#providerChip:hover, QPushButton#providerChip:hover {{
    background: {glass_fill_hover_css};
}}
QToolButton#providerChip:checked, QPushButton#providerChip:checked {{
    color: {tokens.value};
    background: {chip_on_css};
    border-color: {panel_link};
}}
QToolButton#analyticsLink {{
    color: {panel_link};
    background: transparent;
    font-weight: 500;
    font-size: 12px;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 0 6px;
    min-height: 20px;
}}
QToolButton#analyticsLink:hover {{ background: {glass_fill_hover_css}; }}
QToolButton#analyticsLink:focus {{ border-color: {tokens.accent}; }}
QToolButton#quotaDetailsButton {{
    color: {panel_link};
    background: {chip_css};
    border: 1px solid transparent;
    border-radius: 9px;
    min-height: 28px;
    padding: 0 6px;
    font-weight: 600;
}}
QToolButton#quotaDetailsButton:hover {{ background: {glass_fill_hover_css}; }}
QToolButton#quotaDetailsButton:focus {{ border-color: {panel_link}; }}
QToolButton#providerChip:focus, QPushButton#providerChip:focus {{
    border-color: {tokens.accent};
}}
QFrame#activityModeSegment {{
    background: {chip_css};
    border: 1px solid transparent;
    border-radius: 12px;
}}
QWidget#minuteDateEdit {{
    background: {glass_fill_css};
    border: 1px solid transparent;
    border-radius: 12px;
}}
QToolButton#activityModeButton {{
    min-height: 20px;
    max-height: 20px;
    padding: 0;
    color: {tokens.subtext};
    background: transparent;
    border: 0;
    border-radius: 11px;
    font-size: 11px;
}}
QToolButton#activityModeButton:checked {{
    color: {tokens.value};
    background: {chip_on_css};
}}
QPushButton#activityModeButton {{
    min-height: 18px;
    max-height: 18px;
    padding: 0;
    color: {panel_note};
    background: transparent;
    border: 1px solid transparent;
    border-radius: 10px;
    font-size: 11px;
}}
QPushButton#activityModeButton:checked {{ background: {chip_on_css}; color: {tokens.value}; }}
QPushButton#activityModeButton:focus {{ border-color: {tokens.accent}; }}
QLabel#modelCreditName {{ color: {tokens.text}; font-size: 12px; }}
QLabel#modelCreditValue {{ color: {tokens.value}; font-size: 12px; font-weight: 600; }}
QLabel#modelCreditShare {{ color: {panel_note}; font-size: 10px; }}
QProgressBar#modelCreditBar {{
    background: {glass_fill_css};
    border: 0;
    border-radius: 2px;
}}
QProgressBar#modelCreditBar::chunk {{
    background: {tokens.accent};
    border-radius: 2px;
}}
QToolButton#minuteDatePreviousButton,
QToolButton#minuteDateTextButton,
QToolButton#minuteDateNextButton {{
    min-height: 22px;
    max-height: 22px;
    padding: 0;
    color: {tokens.text};
    background: transparent;
    border: 0;
    border-radius: 0;
    font-size: 11px;
}}
QToolButton#minuteDatePreviousButton {{
    border-top-left-radius: 11px;
    border-bottom-left-radius: 11px;
}}
QToolButton#minuteDateNextButton {{
    border-top-right-radius: 11px;
    border-bottom-right-radius: 11px;
}}
QToolButton#minuteDatePreviousButton:hover,
QToolButton#minuteDateTextButton:hover,
QToolButton#minuteDateNextButton:hover {{
    color: {tokens.value};
    background: {tokens.accent_soft};
}}
QToolButton#minuteDatePreviousButton:pressed,
QToolButton#minuteDateTextButton:pressed,
QToolButton#minuteDateNextButton:pressed {{
    color: {tokens.on_accent};
    background: {tokens.accent};
}}
QToolButton#minuteDatePreviousButton:disabled,
QToolButton#minuteDateTextButton:disabled,
QToolButton#minuteDateNextButton:disabled {{
    color: {tokens.disabled};
    background: transparent;
}}
QFrame#minuteCalendarPopup {{
    color: {tokens.text};
    background: {tokens.elevated};
    border: 1px solid {tokens.border};
    border-radius: 8px;
}}
QLabel#minuteCalendarMonth {{
    color: {tokens.value};
    background: transparent;
    border: 0;
    font-size: 12px;
}}
QToolButton#minuteCalendarNavButton {{
    min-width: 28px;
    max-width: 28px;
    min-height: 26px;
    max-height: 26px;
    padding: 0;
    color: {tokens.accent_text};
    background: transparent;
    border: 0;
    border-radius: 5px;
    font-size: 16px;
}}
QToolButton#minuteCalendarNavButton:hover {{
    background: {tokens.accent_soft};
}}
QToolButton#minuteCalendarNavButton:disabled {{
    color: {tokens.disabled};
    background: transparent;
}}
QCalendarWidget#minuteCalendar {{
    color: {tokens.text};
    background: transparent;
    border: 0;
}}
QCalendarWidget#minuteCalendar QAbstractItemView {{
    color: {tokens.text};
    background: transparent;
    alternate-background-color: transparent;
    selection-background-color: transparent;
    selection-color: {tokens.text};
    border: 0;
    outline: 0;
    font-size: 11px;
}}
QToolButton#minuteLegendButton,
QToolButton#speedLegendButton {{
    min-height: 22px;
    padding: 0;
    color: {tokens.subtext};
    background: transparent;
    border: 0;
    font-size: 11px;
}}
QToolButton#minuteLegendButton:!checked {{
    color: {tokens.disabled};
}}
QScrollArea#speedLegendScroll {{ background: transparent; border: 0; }}
QToolButton#speedLegendButton {{ min-height: 19px; padding: 0 4px; border-radius: 8px; }}
QToolButton#speedLegendButton[speedSelected="true"] {{ color: {tokens.subtext}; font-weight: bold; }}
QToolButton#speedLegendButton[speedSelected="false"] {{ color: {tokens.muted}; font-weight: normal; }}
QFrame#minuteTooltip {{
    color: {tokens.text};
    background: {tokens.elevated};
    border: 1px solid {tokens.border_hover};
    border-radius: 6px;
}}
QLabel#minuteTooltipTitle,
QLabel#minuteTooltipValue {{
    color: {tokens.text};
    background: transparent;
    border: 0;
    font-size: 12px;
}}
QLabel#minuteTooltipTitle {{ font-weight: 600; }}
QLabel#minuteTooltipMuted {{
    color: {tokens.subtext};
    background: transparent;
    border: 0;
    font-size: 11px;
}}
QLabel#minuteTooltipCost {{
    color: {tokens.accent};
    background: transparent;
    border: 0;
    font-size: 11px;
    font-weight: 600;
}}
QPushButton#primaryButton {{
    color: {tokens.on_accent};
    background: {tokens.accent};
    border-color: {tokens.accent};
    font-weight: 600;
}}
QPushButton#primaryButton:hover {{ background: {tokens.accent_hover}; }}
QLineEdit, QPlainTextEdit, QSpinBox, QComboBox {{
    color: {tokens.text};
    background: {tokens.surface};
    border: 1px solid {tokens.border};
    border-radius: {CONTROL_RADIUS}px;
    padding: 8px 10px;
    selection-background-color: {tokens.accent};
}}
QLineEdit:hover, QPlainTextEdit:hover, QSpinBox:hover, QComboBox:hover {{
    border-color: {tokens.border_hover};
}}
QLineEdit:focus, QPlainTextEdit:focus, QSpinBox:focus, QComboBox:focus {{
    border-color: {tokens.accent};
}}
QComboBox QAbstractItemView {{
    color: {tokens.text};
    background: {tokens.glass_tint};
    border: 1px solid {divider_color};
    border-radius: 10px;
    selection-background-color: {tokens.accent_soft};
    selection-color: {tokens.accent_text};
    outline: 0;
    padding: 4px;
}}
QComboBox QAbstractItemView::item {{
    padding: 5px 10px;
    min-height: 22px;
    border-radius: 7px;
}}
QComboBox QAbstractItemView::item:hover {{
    background: {glass_fill_hover_css};
}}
QComboBox QAbstractItemView::item:selected {{ background: {tokens.accent_soft}; color: {tokens.accent_text}; }}
QScrollArea {{ background: transparent; border: 0; }}
QScrollBar:horizontal {{ background: transparent; height: 6px; }}
QScrollBar:vertical {{ background: transparent; width: 6px; }}
QScrollBar::handle:horizontal {{ background: {divider_color}; min-width: 36px; border-radius: 3px; }}
QScrollBar::handle:vertical {{ background: {divider_color}; min-height: 36px; border-radius: 3px; }}
QScrollBar::handle:hover {{ background: {tokens.border_hover}; }}
QScrollBar::add-page, QScrollBar::sub-page {{ background: transparent; }}
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal {{ width: 0; }}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height: 0; }}
QMenu {{
    color: {tokens.text};
    background: {tokens.glass_tint};
    border: 1px solid {divider_color};
    border-radius: 10px;
    padding: 6px;
}}
QMenu::item {{
    padding: 7px 24px 7px 12px;
    border-radius: 6px;
}}
QMenu::item:selected {{
    color: {tokens.value};
    background: {tokens.accent_soft};
}}
QMenu::item:disabled {{ color: {tokens.disabled}; }}
QMenu::separator {{
    height: 1px;
    background: {divider_color};
    margin: 5px 8px;
}}
QToolTip {{
    color: {tokens.text};
    background: {tokens.elevated};
    border: 1px solid {tokens.border_hover};
    border-radius: {CONTROL_RADIUS}px;
    padding: 8px;
}}
"""


def build_qt_palette(theme: ThemeTokens | str | None = None) -> QPalette:
    """Return a native-widget palette aligned with the application QSS."""
    tokens = _theme_tokens(theme)
    palette = QPalette()
    roles = {
        QPalette.ColorRole.Window: tokens.window,
        QPalette.ColorRole.WindowText: tokens.text,
        QPalette.ColorRole.Base: tokens.surface,
        QPalette.ColorRole.AlternateBase: tokens.elevated,
        QPalette.ColorRole.ToolTipBase: tokens.elevated,
        QPalette.ColorRole.ToolTipText: tokens.text,
        QPalette.ColorRole.Text: tokens.text,
        QPalette.ColorRole.Button: tokens.surface,
        QPalette.ColorRole.ButtonText: tokens.text,
        QPalette.ColorRole.BrightText: tokens.danger,
        QPalette.ColorRole.Highlight: tokens.accent,
        QPalette.ColorRole.HighlightedText: tokens.on_accent,
        QPalette.ColorRole.Link: tokens.accent,
        QPalette.ColorRole.LinkVisited: tokens.accent_hover,
        QPalette.ColorRole.PlaceholderText: tokens.muted,
        QPalette.ColorRole.Light: tokens.elevated,
        QPalette.ColorRole.Midlight: tokens.surface,
        QPalette.ColorRole.Mid: tokens.border,
        QPalette.ColorRole.Dark: tokens.border_hover,
        QPalette.ColorRole.Shadow: tokens.shadow,
    }
    for role, color in roles.items():
        palette.setColor(role, QColor(color))
    for role in (
        QPalette.ColorRole.WindowText,
        QPalette.ColorRole.Text,
        QPalette.ColorRole.ButtonText,
        QPalette.ColorRole.PlaceholderText,
    ):
        palette.setColor(QPalette.ColorGroup.Disabled, role, QColor(tokens.disabled))
    return palette


class ThemeController(QObject):
    """Resolve theme preference and apply it to a running QApplication."""

    changed = Signal(str, str)
    opacity_preview_changed = Signal()

    def __init__(
        self,
        app: QGuiApplication,
        mode: ThemeMode | str = "dark",
        *,
        light_accent: str = LIGHT_THEME.accent,
        dark_accent: str = DARK_THEME.accent,
        light_panel_opacity: int = 100,
        dark_panel_opacity: int = 100,
        light_basic_transparency: int = 12,
        dark_basic_transparency: int = 16,
        sync_accent: bool = False,
        parent: QObject | None = None,
    ) -> None:
        super().__init__(parent)
        self._app = app
        self._style_hints = app.styleHints()
        self._mode: ThemeMode = "dark"
        self._resolved: Literal["light", "dark"] = "dark"
        self._appearances = {
            "light": (str(light_accent), int(light_panel_opacity)),
            "dark": (str(light_accent if sync_accent else dark_accent), int(dark_panel_opacity)),
        }
        self._sync_accent = bool(sync_accent)
        self._basic_transparencies = {"light": 12, "dark": 16}
        self.set_basic_transparency("light", light_basic_transparency)
        self.set_basic_transparency("dark", dark_basic_transparency)
        self._tokens = DARK_THEME
        self._applied = False
        self._setting_mode = False
        self._style_hints.colorSchemeChanged.connect(self._system_scheme_changed)
        self.set_mode(mode)

    @property
    def mode(self) -> ThemeMode:
        return self._mode

    @property
    def resolved(self) -> Literal["light", "dark"]:
        return self._resolved

    @property
    def tokens(self) -> ThemeTokens:
        return self._tokens

    def appearance(self, theme_name: str) -> tuple[str, int]:
        normalized = str(theme_name).strip().lower()
        if normalized not in {"light", "dark"}:
            raise ValueError("Resolved theme must be light or dark")
        return self._appearances[normalized]

    @property
    def sync_accent(self) -> bool:
        return self._sync_accent

    def basic_transparency(self, theme_name: str) -> int:
        if theme_name not in self._basic_transparencies:
            raise ValueError("Resolved theme must be light or dark")
        return self._basic_transparencies[theme_name]

    def set_basic_transparency(self, theme_name: str, value: int) -> None:
        previous = self.basic_transparency(theme_name)
        value = int(value)
        if not 0 <= value <= 25:
            raise ValueError("Basic transparency must be between 0 and 25")
        if previous != value:
            self._basic_transparencies[theme_name] = value
            if theme_name == self._resolved:
                self.opacity_preview_changed.emit()

    def set_accent_sync(self, enabled: bool) -> None:
        if self._sync_accent == enabled:
            return
        self._sync_accent = enabled
        if enabled:
            # 开启同步时以当前显示的主色为准，只同步颜色，不覆盖另一模式的透明度。
            other = "light" if self._resolved == "dark" else "dark"
            self._appearances[other] = (
                self._appearances[self._resolved][0], self._appearances[other][1]
            )
        self.changed.emit(self._mode, self._resolved)

    def preview_appearance(self, theme_name: str, accent_color: str, panel_opacity: int) -> None:
        normalized = str(theme_name).strip().lower()
        if normalized == self._resolved and accent_color.upper() == self._tokens.accent.upper():
            # 透明度只影响背景；拖动期间不重设全局 QSS，也不广播图表和控件主题刷新。
            base = LIGHT_THEME if normalized == "light" else DARK_THEME
            self._tokens = derive_theme_tokens(base, accent_color, panel_opacity)
            self.opacity_preview_changed.emit()
            return
        self.set_appearance(theme_name, accent_color, panel_opacity)

    def set_appearance(
        self,
        theme_name: str,
        accent_color: str,
        panel_opacity: int,
    ) -> None:
        """Update one resolved theme and refresh visible widgets when active."""
        normalized = str(theme_name).strip().lower()
        if normalized not in {"light", "dark"}:
            raise ValueError("Resolved theme must be light or dark")
        base = LIGHT_THEME if normalized == "light" else DARK_THEME
        tokens = derive_theme_tokens(base, accent_color, panel_opacity)
        appearance = (tokens.accent, tokens.panel_opacity)
        other = "light" if normalized == "dark" else "dark"
        other_appearance = (
            (tokens.accent, self._appearances[other][1])
            if self._sync_accent else self._appearances[other]
        )
        # 保存失败时配置可能未变，但仍需撤销仅存在于绘制令牌中的透明度预览。
        if (
            self._appearances[normalized] == appearance
            and self._appearances[other] == other_appearance
            and (normalized != self._resolved or self._tokens == tokens)
        ):
            return
        self._appearances[normalized] = appearance
        self._appearances[other] = other_appearance
        if self._resolved != normalized and not self._sync_accent:
            return
        self._apply(self._resolved)
        self.changed.emit(self._mode, self._resolved)

    def set_mode(self, mode: ThemeMode | str) -> None:
        normalized = str(mode).strip().lower()
        if normalized not in {"system", "light", "dark"}:
            raise ValueError("Theme mode must be system, light, or dark")

        previous = (self._mode, self._resolved)
        self._mode = normalized  # type: ignore[assignment]
        self._setting_mode = True
        try:
            if normalized == "system":
                # Removing Qt's override is necessary for later Windows theme changes
                # to reach colorSchemeChanged instead of being masked by a forced mode.
                self._style_hints.unsetColorScheme()
                resolved = self._resolved_from_scheme(self._style_hints.colorScheme())
            else:
                scheme = (
                    Qt.ColorScheme.Light if normalized == "light" else Qt.ColorScheme.Dark
                )
                self._style_hints.setColorScheme(scheme)
                resolved = normalized
        finally:
            self._setting_mode = False
        self._apply(resolved)
        if self._applied and previous != (self._mode, self._resolved):
            self.changed.emit(self._mode, self._resolved)

    def _resolved_from_scheme(
        self, scheme: Qt.ColorScheme
    ) -> Literal["light", "dark"]:
        if scheme == Qt.ColorScheme.Light:
            return "light"
        if scheme == Qt.ColorScheme.Dark:
            return "dark"
        # Some platforms briefly report Unknown while the native palette changes.
        # Dark is the safe startup default; afterwards retain the visible theme.
        return self._resolved if self._applied else "dark"

    def _system_scheme_changed(self, scheme: Qt.ColorScheme) -> None:
        if self._mode != "system" or self._setting_mode:
            return
        resolved = self._resolved_from_scheme(scheme)
        if resolved == self._resolved and self._applied:
            return
        self._apply(resolved)
        self.changed.emit(self._mode, self._resolved)

    def _apply(self, resolved: str) -> None:
        self._resolved = "light" if resolved == "light" else "dark"
        base = LIGHT_THEME if self._resolved == "light" else DARK_THEME
        accent, panel_opacity = self._appearances[self._resolved]
        tokens = derive_theme_tokens(base, accent, panel_opacity)
        self._tokens = tokens
        self._app.setPalette(build_qt_palette(tokens))
        # QApplication owns setStyleSheet; QGuiApplication is used in the type
        # annotation so the controller can still be tested with compatible apps.
        self._app.setStyleSheet(build_app_style(tokens))  # type: ignore[attr-defined]
        self._applied = True


_THEME_CONTROLLER: ThemeController | None = None


def configure_theme(
    app: QGuiApplication,
    mode: ThemeMode | str,
    *,
    light_accent: str = LIGHT_THEME.accent,
    dark_accent: str = DARK_THEME.accent,
    light_panel_opacity: int = 100,
    dark_panel_opacity: int = 100,
    light_basic_transparency: int = 12,
    dark_basic_transparency: int = 16,
    sync_accent: bool = False,
) -> ThemeController:
    """Configure and apply the application-wide theme before widgets are built."""
    global _THEME_CONTROLLER
    if _THEME_CONTROLLER is None or _THEME_CONTROLLER._app is not app:
        _THEME_CONTROLLER = ThemeController(
            app,
            mode,
            light_accent=light_accent,
            dark_accent=dark_accent,
            light_panel_opacity=light_panel_opacity,
            dark_panel_opacity=dark_panel_opacity,
            light_basic_transparency=light_basic_transparency,
            dark_basic_transparency=dark_basic_transparency,
            sync_accent=sync_accent,
        )
    else:
        # 整组配置载入期间先关闭联动，避免先写入的一种颜色覆盖另一种。
        _THEME_CONTROLLER.set_accent_sync(False)
        _THEME_CONTROLLER.set_appearance("light", light_accent, light_panel_opacity)
        _THEME_CONTROLLER.set_appearance(
            "dark", light_accent if sync_accent else dark_accent, dark_panel_opacity
        )
        _THEME_CONTROLLER.set_mode(mode)
        _THEME_CONTROLLER.set_basic_transparency("light", light_basic_transparency)
        _THEME_CONTROLLER.set_basic_transparency("dark", dark_basic_transparency)
        _THEME_CONTROLLER.set_accent_sync(sync_accent)
    return _THEME_CONTROLLER


def theme_controller() -> ThemeController:
    global _THEME_CONTROLLER
    if _THEME_CONTROLLER is None:
        app = QGuiApplication.instance()
        if app is None:
            raise RuntimeError("Theme has not been configured")
        # Standalone widget tests do not use the App bootstrap; lazily applying
        # dark keeps those constructors compatible without creating an app here.
        _THEME_CONTROLLER = ThemeController(app, "dark")
    return _THEME_CONTROLLER


def current_theme() -> ThemeTokens:
    if _THEME_CONTROLLER is None:
        return DARK_THEME
    return _THEME_CONTROLLER.tokens


# Existing imports keep a stable dark style until configure_theme() takes over.
APP_STYLE = build_app_style(DARK_THEME)


def model_usage_color(model: str, *, single: bool = False) -> QColor:
    tokens = current_theme()
    if single:
        return QColor(tokens.accent)
    base = QColor(tokens.accent)
    base_hue = base.hslHue() if base.hslHue() >= 0 else 345
    stable = sum((index + 1) * ord(char) for index, char in enumerate(model))
    hue = (base_hue + stable % 281) % 360
    return QColor.fromHsl(hue, 150, 172 if tokens.name == "dark" else 116)


_FLUENT_GLYPHS = {
    "settings": "\ue713",
    "palette": "\ue790",
    "desktop": "\ue7f4",
    "bell": "\uea8f",
    "folder": "\ue8b7",
    "chevron-right": "\ue76c",
    "refresh": "\ue72c",
    "close": "\ue711",
    "sun": "\ue706",
    "moon": "\ue708",
    "check": "\ue73e",
    "chevron-down": "\ue70d",
    "pin": "\ue718",
    "pinned": "\ue842",
    "chevron-up": "\ue70e",
}


@lru_cache(maxsize=1)
def _fluent_icon_family() -> str | None:
    available = {family.casefold(): family for family in QFontDatabase.families()}
    for candidate in ("Segoe Fluent Icons", "Segoe MDL2 Assets"):
        if candidate.casefold() in available:
            return available[candidate.casefold()]
    return None


def fluent_icon(
    name: str,
    size: int = 18,
    active_color: str | None = None,
    color: str | None = None,
) -> QIcon:
    """Return a Windows Fluent line icon with consistent normal/hover states."""
    if name in {"views", "more"}:
        # 几何视图图标不依赖系统图标字体，与标题栏相同的颜色和笔画在所有机器上稳定显示。
        icon = QIcon()
        tokens = current_theme()
        for mode, color in ((QIcon.Mode.Normal, tokens.subtext), (QIcon.Mode.Active, tokens.accent_hover)):
            pixmap = QPixmap(size, size)
            pixmap.fill(Qt.GlobalColor.transparent)
            painter = QPainter(pixmap)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setPen(QPen(QColor(color), 1.3))
            if name == "more":
                painter.setBrush(QColor(color))
                for x in (size * 0.25, size * 0.5, size * 0.75):
                    painter.drawEllipse(QPointF(x, size / 2), 1, 1)
            else:
                cell = (size - 7) / 2
                for x in (2, size / 2 + 1.5):
                    for y in (2, size / 2 + 1.5):
                        painter.drawRoundedRect(QRectF(x, y, cell, cell), 1, 1)
            painter.end()
            icon.addPixmap(pixmap, mode)
        return icon
    family = _fluent_icon_family()
    glyph = _FLUENT_GLYPHS.get(name)
    if family is None or glyph is None:
        return QIcon()

    tokens = current_theme()
    active = active_color or tokens.accent_hover
    icon = QIcon()
    for mode, pen_color in (
        (QIcon.Mode.Normal, color or tokens.subtext),
        (QIcon.Mode.Active, active),
        (QIcon.Mode.Selected, active),
        (QIcon.Mode.Disabled, tokens.muted),
    ):
        pixmap = QPixmap(size, size)
        pixmap.fill(Qt.GlobalColor.transparent)
        painter = QPainter(pixmap)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        font = QFont(family)
        font.setPixelSize(size - 1)
        painter.setFont(font)
        painter.setPen(QColor(pen_color))
        painter.drawText(pixmap.rect(), Qt.AlignmentFlag.AlignCenter, glyph)
        painter.end()
        icon.addPixmap(pixmap, mode)
    return icon


def metric_icon(name: str, size: int = 18) -> QPixmap:
    """Draw metric-card icons as a small, dependency-free line set."""
    pixmap = QPixmap(size, size)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    pen = QPen(QColor(current_theme().accent_hover))
    pen.setWidthF(1.5)
    pen.setCapStyle(Qt.PenCapStyle.RoundCap)
    pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
    painter.setPen(pen)
    painter.setBrush(Qt.BrushStyle.NoBrush)

    if name == "usage":
        painter.drawRoundedRect(QRectF(2.5, 4.0, size - 5.0, size - 7.0), 2, 2)
        painter.drawLine(QPointF(3.5, 7.0), QPointF(size - 3.5, 7.0))
        painter.drawLine(QPointF(5.0, size - 5.0), QPointF(8.0, size - 5.0))
    elif name == "balance":
        painter.drawRoundedRect(QRectF(2.5, 4.0, size - 5.0, size - 7.0), 2, 2)
        painter.drawRoundedRect(QRectF(size - 8.0, 7.0, 5.5, 4.5), 1.5, 1.5)
        painter.drawPoint(QPointF(size - 5.0, 9.25))
    else:
        painter.drawRoundedRect(QRectF(2.5, 3.5, size - 5.0, size - 6.0), 2, 2)
        painter.drawLine(QPointF(3.0, 7.0), QPointF(size - 3.0, 7.0))
        painter.drawLine(QPointF(6.0, 2.5), QPointF(6.0, 5.0))
        painter.drawLine(QPointF(size - 6.0, 2.5), QPointF(size - 6.0, 5.0))
        painter.drawLine(QPointF(6.0, 10.0), QPointF(8.0, 10.0))
        painter.drawLine(QPointF(10.0, 10.0), QPointF(12.0, 10.0))
    painter.end()
    return pixmap


def app_icon(size: int = 64) -> QIcon:
    """Load the shared TokenMeter icon used by windows, tray, and branding."""
    icon_path = Path(__file__).resolve().parents[1] / "assets" / "TokenMeter.ico"
    icon = QIcon(str(icon_path))
    if not icon.isNull():
        return icon

    # Keep startup resilient in partial source checkouts or malformed packages;
    # release builds include the ICO explicitly through packaging/pyinstaller/TokenMeter.spec.
    pixmap = QPixmap(size, size)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    center = QPointF(size / 2, size / 2)
    radius = size / 2 - 4
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(C_CARD))
    painter.drawEllipse(center, radius, radius)
    painter.setPen(QPen(QColor(77, 124, 255, 180), max(1.0, size / 64)))
    for end in (
        QPointF(size / 2, 5), QPointF(size - 8, size / 4),
        QPointF(size - 8, size * 3 / 4), QPointF(size / 2, size - 5),
        QPointF(8, size * 3 / 4), QPointF(8, size / 4),
    ):
        painter.drawLine(center, end)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(C_ACCENT))
    dot = max(4.0, size / 10)
    painter.drawEllipse(QRectF(center.x() - dot, center.y() - dot, dot * 2, dot * 2))
    painter.end()
    return QIcon(pixmap)
