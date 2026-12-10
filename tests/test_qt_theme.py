from decimal import Decimal
import os
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import pytest
from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QImage, QPainter, QPalette
from PySide6.QtWidgets import QApplication, QMenu

from ui.qt_theme import (
    DARK_THEME,
    LIGHT_THEME,
    ThemeController,
    app_icon,
    build_app_style,
    chart_bar_colors,
    chart_color,
    configure_theme,
    current_theme,
    derive_theme_tokens,
    paint_glass_panel,
    panel_background,
)


APP = QApplication.instance() or QApplication([])


def test_app_icon_loads_tokenmeter_asset_at_small_and_window_sizes():
    icon = app_icon(64)

    assert not icon.isNull()
    assert not icon.pixmap(16, 16).isNull()
    assert not icon.pixmap(64, 64).isNull()


def _relative_luminance(color: str) -> float:
    value = QColor(color)
    channels = (value.redF(), value.greenF(), value.blueF())

    def linear(channel: float) -> float:
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4

    red, green, blue = (linear(channel) for channel in channels)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast(foreground: str, background: str) -> float:
    first = _relative_luminance(foreground)
    second = _relative_luminance(background)
    lighter, darker = max(first, second), min(first, second)
    return (lighter + 0.05) / (darker + 0.05)


def test_theme_tokens_meet_readability_and_focus_contrast():
    for tokens in (LIGHT_THEME, DARK_THEME):
        assert _contrast(tokens.text, tokens.surface) >= 4.5
        assert _contrast(tokens.subtext, tokens.surface) >= 4.5
        assert _contrast(tokens.muted, tokens.window) >= 4.5
        assert _contrast(tokens.accent, tokens.surface) >= 3.0
        assert _contrast(tokens.border, tokens.surface) >= 3.0
        assert _contrast(tokens.border_hover, tokens.surface) >= 3.0
        assert len(tokens.heat) == 6


def test_default_appearance_preserves_existing_tokens_and_custom_accent_derives_all_levels():
    assert derive_theme_tokens(LIGHT_THEME, LIGHT_THEME.accent, 100) == LIGHT_THEME
    assert derive_theme_tokens(DARK_THEME, DARK_THEME.accent, 100) == DARK_THEME

    custom = derive_theme_tokens(DARK_THEME, "#D14C2F", 82)

    assert custom.accent == "#D14C2F"
    assert custom.heat[-1] == custom.accent
    assert len(set(custom.heat)) == 6
    assert custom.accent_hover != custom.accent
    assert custom.accent_soft != custom.accent
    assert custom.selection == custom.accent
    assert custom.panel_opacity == 82
    assert panel_background(custom.window, custom).alpha() == round(255 * 0.82)


def test_opacity_preview_skips_global_style_and_can_restore_saved_appearance():
    app = _FakeApplication(Qt.ColorScheme.Dark)
    controller = ThemeController(app, "dark")
    changes = []
    previews = []
    controller.changed.connect(lambda *args: changes.append(args))
    controller.opacity_preview_changed.connect(lambda: previews.append(controller.tokens.panel_opacity))
    with patch.object(app, "setStyleSheet", wraps=app.setStyleSheet) as style:
        for opacity in (95, 85, 70):
            controller.preview_appearance("dark", DARK_THEME.accent, opacity)
        style.assert_not_called()
        assert previews == [95, 85, 70]
        assert changes == []
        assert controller.appearance("dark")[1] == 100
        # 保存失败回退到原值时，即便已存配置相等，也必须撤销最后一次预览。
        controller.set_appearance("dark", DARK_THEME.accent, 100)
        assert controller.tokens.panel_opacity == 100
        style.assert_called_once()


def test_custom_appearance_reapplies_same_mode_and_keeps_light_dark_independent():
    app = _FakeApplication(Qt.ColorScheme.Dark)
    controller = ThemeController(app, "dark")
    changes = []
    controller.changed.connect(lambda mode, resolved: changes.append((mode, resolved)))

    controller.set_appearance("dark", "#D14C2F", 84)
    controller.set_appearance("light", "#198754", 92)

    assert controller.tokens.accent == "#D14C2F"
    assert controller.tokens.panel_opacity == 84
    assert controller.appearance("light") == ("#198754", 92)
    assert changes == [("dark", "dark")]

    controller.set_mode("light")
    assert controller.tokens.accent == "#198754"
    assert controller.tokens.panel_opacity == 92


@pytest.mark.parametrize("mode", ["light", "dark", "system"])
def test_synced_accent_survives_mode_changes_and_keeps_opacity_independent(mode):
    app = _FakeApplication(Qt.ColorScheme.Dark)
    controller = ThemeController(
        app, mode, light_accent="#E88298", dark_accent="#E88298",
        light_panel_opacity=80, dark_panel_opacity=95, sync_accent=True,
    )
    controller.set_appearance("light", "#3154A2", 82)
    for selected in ("light", "dark", "system"):
        controller.set_mode(selected)
        assert controller.tokens.accent == "#3154A2"
        assert controller.tokens.heat[-1] == "#3154A2"
    controller._system_scheme_changed(Qt.ColorScheme.Light)
    assert controller.tokens.accent == "#3154A2"
    assert controller.tokens.panel_opacity == 82
    controller._system_scheme_changed(Qt.ColorScheme.Dark)
    assert controller.tokens.accent == "#3154A2"
    assert controller.tokens.panel_opacity == 95

    controller.set_accent_sync(False)
    controller.set_appearance("light", "#E88298", 82)
    assert controller.tokens.accent == "#3154A2"
    controller.set_mode("light")
    assert controller.tokens.accent == "#E88298"
    controller.set_accent_sync(True)
    controller.set_mode("dark")
    assert controller.tokens.accent == "#E88298"
    assert controller.tokens.panel_opacity == 95


def test_minute_tooltip_cost_uses_each_theme_accent():
    for tokens in (LIGHT_THEME, DARK_THEME):
        style = build_app_style(tokens)
        cost_rule = style.split("QLabel#minuteTooltipCost", 1)[1].split("}", 1)[0]
        assert f"color: {tokens.accent};" in cost_rule


def test_activity_selected_mode_uses_chip_fill_and_value_text():
    for tokens in (LIGHT_THEME, DARK_THEME):
        style = build_app_style(tokens)
        checked_rule = style.split("QToolButton#activityModeButton:checked", 1)[1].split("}", 1)[0]
        fill = QColor(tokens.chip_active_fill)
        assert f"color: {tokens.value};" in checked_rule
        assert (
            f"background: rgba({fill.red()}, {fill.green()}, {fill.blue()}, {fill.alpha()});"
            in checked_rule
        )


def test_model_range_selected_mode_uses_the_specified_blue_and_white_text():
    style = build_app_style(LIGHT_THEME)
    checked_rule = style.split("QToolButton#modelRangeButton:checked", 1)[1].split("}", 1)[0]

    assert "color: #FFFFFF;" in checked_rule
    assert "background: #2076FA;" in checked_rule


@pytest.mark.parametrize("base", [LIGHT_THEME, DARK_THEME])
@pytest.mark.parametrize("accent, expected_text", [
    ("#2076FA", "#FFFFFF"), ("#3478F6", "#FFFFFF"),
    ("#3154A2", "#FFFFFF"), ("#FFADFA", "#000000"),
    ("#FFE58A", "#000000"), ("#FFFFFF", "#000000"),
])
def test_model_range_selected_mode_remains_readable_with_custom_accent(base, accent, expected_text):
    tokens = derive_theme_tokens(base, accent)
    style = build_app_style(tokens)
    checked_rule = style.split("QToolButton#modelRangeButton:checked", 1)[1].split("}", 1)[0]

    assert f"color: {expected_text};" in checked_rule
    assert f"background: {tokens.selection};" in checked_rule
    assert _contrast(expected_text, tokens.selection) >= 4.0


def test_context_menu_palette_tracks_light_and_dark_theme():
    menu = QMenu()
    menu.addAction("显示/隐藏")
    try:
        for mode, tokens in (("light", LIGHT_THEME), ("dark", DARK_THEME)):
            configure_theme(APP, mode)
            menu.show()
            APP.processEvents()
            palette = menu.palette()
            assert palette.color(QPalette.ColorRole.Window) == QColor(tokens.surface)
            assert palette.color(QPalette.ColorRole.WindowText) == QColor(tokens.text)
            assert tokens.surface in APP.styleSheet()
    finally:
        menu.close()
        configure_theme(APP, "dark")


def test_existing_menu_switches_theme_without_reconstruction():
    controller = configure_theme(APP, "dark")
    menu = QMenu()
    menu.addAction("刷新")
    original_identity = id(menu)
    dark_color = menu.palette().color(QPalette.ColorRole.Window)

    controller.set_mode("light")
    APP.processEvents()

    assert id(menu) == original_identity
    assert current_theme() == LIGHT_THEME
    assert menu.palette().color(QPalette.ColorRole.Window) != dark_color
    assert LIGHT_THEME.window in build_app_style()
    menu.close()
    controller.set_mode("dark")


class _FakeSignal:
    def __init__(self) -> None:
        self.callback = None

    def connect(self, callback) -> None:
        self.callback = callback


class _FakeStyleHints:
    def __init__(self, scheme: Qt.ColorScheme) -> None:
        self.scheme = scheme
        self.colorSchemeChanged = _FakeSignal()
        self.forced_scheme = None

    def colorScheme(self) -> Qt.ColorScheme:
        return self.scheme

    def setColorScheme(self, scheme: Qt.ColorScheme) -> None:
        self.forced_scheme = scheme

    def unsetColorScheme(self) -> None:
        self.forced_scheme = None


class _FakeApplication:
    def __init__(self, scheme: Qt.ColorScheme) -> None:
        self.hints = _FakeStyleHints(scheme)
        self.palette = None
        self.style_sheet = ""

    def styleHints(self) -> _FakeStyleHints:
        return self.hints

    def setPalette(self, palette: QPalette) -> None:
        self.palette = palette

    def setStyleSheet(self, style_sheet: str) -> None:
        self.style_sheet = style_sheet


def test_system_mode_unknown_rules_and_live_switching():
    app = _FakeApplication(Qt.ColorScheme.Unknown)
    controller = ThemeController(app, "system")
    changes = []
    controller.changed.connect(lambda mode, resolved: changes.append((mode, resolved)))

    assert controller.mode == "system"
    assert controller.resolved == "dark"
    controller._system_scheme_changed(Qt.ColorScheme.Light)
    assert controller.resolved == "light"
    controller._system_scheme_changed(Qt.ColorScheme.Unknown)
    assert controller.resolved == "light"
    assert changes == [("system", "light")]


def test_explicit_mode_ignores_system_change_notifications():
    app = _FakeApplication(Qt.ColorScheme.Dark)
    controller = ThemeController(app, "dark")
    controller._system_scheme_changed(Qt.ColorScheme.Light)

    assert controller.mode == "dark"
    assert controller.resolved == "dark"


def test_panel_background_blur_opacity_mapping():
    full = derive_theme_tokens(DARK_THEME, DARK_THEME.accent, 100)
    low = derive_theme_tokens(DARK_THEME, DARK_THEME.accent, 70)

    assert panel_background(full.glass_tint, full, blur=True).alpha() == 140
    assert panel_background(low.glass_tint, low, blur=True).alpha() == 102
    assert panel_background(full.glass_tint, full, blur=False).alpha() == 255
    assert panel_background(low.glass_tint, low, blur=False).alpha() == round(255 * 0.70)
    # 浅色玻璃在系统模糊上只盖 0%–15%。
    light_full = derive_theme_tokens(LIGHT_THEME, LIGHT_THEME.accent, 100)
    light_low = derive_theme_tokens(LIGHT_THEME, LIGHT_THEME.accent, 70)
    assert panel_background(light_full.glass_tint, light_full, blur=True).alpha() == 38
    assert panel_background(light_low.glass_tint, light_low, blur=True).alpha() == 0


def test_glass_worst_case_background_contrast():
    # 来自 Windows 11 26200 实测：亚克力亮度归一后的最坏背景色（深色背白、浅色背黑）。
    worst_backdrops = (
        (DARK_THEME, (60, 60, 61)),
        (LIGHT_THEME, (224, 224, 226)),
    )
    for tokens, back_rgb in worst_backdrops:
        tint = QColor(tokens.glass_tint)
        for alpha in (0.15, 0.30):
            effective = QColor(
                round(alpha * tint.red() + (1.0 - alpha) * back_rgb[0]),
                round(alpha * tint.green() + (1.0 - alpha) * back_rgb[1]),
                round(alpha * tint.blue() + (1.0 - alpha) * back_rgb[2]),
            ).name()
            for role in (tokens.value, tokens.text, tokens.subtext, tokens.muted):
                assert _contrast(role, effective) >= 4.5
            for role in (tokens.success, tokens.warning, tokens.danger):
                assert _contrast(role, effective) >= 3.0


def test_paint_glass_panel_is_flat_with_gradient_rim():
    image = QImage(64, 64, QImage.Format.Format_ARGB32_Premultiplied)
    image.fill(Qt.GlobalColor.transparent)
    fill = QColor(DARK_THEME.glass_tint)
    fill.setAlpha(76)

    painter = QPainter(image)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    paint_glass_panel(painter, QRectF(0, 0, 64, 64), 8, fill, DARK_THEME)
    painter.end()

    interior_colors = set()
    for y in range(4, 60):
        for x in range(4, 60):
            pixel = image.pixelColor(x, y)
            assert abs(pixel.alpha() - 76) <= 1
            interior_colors.add((pixel.red(), pixel.green(), pixel.blue()))
    assert len(interior_colors) == 1
    assert image.pixelColor(32, 0).lightness() > image.pixelColor(32, 63).lightness()


def test_chart_color_and_bar_colors_scale_with_value_and_highlight():
    assert chart_color(DARK_THEME, -0.5).alpha() == 0
    assert chart_color(DARK_THEME, 1.5).alpha() == 255

    bars = chart_bar_colors([Decimal("0"), Decimal("5"), Decimal("10")], DARK_THEME, highlight=1)
    assert len(bars) == 3
    assert bars[2].alpha() == chart_color(DARK_THEME, 0.92).alpha()
    assert bars[1].alpha() == 255
    assert bars[0].alpha() == chart_color(DARK_THEME, 0.28).alpha()

    zeros = chart_bar_colors([Decimal("0"), Decimal("0")], LIGHT_THEME)
    expected_zero_alpha = chart_color(LIGHT_THEME, 0.28).alpha()
    assert [color.alpha() for color in zeros] == [expected_zero_alpha, expected_zero_alpha]


def test_derive_theme_tokens_updates_chart_only_for_custom_accent():
    dark_default = derive_theme_tokens(DARK_THEME, DARK_THEME.accent, 100)
    light_default = derive_theme_tokens(LIGHT_THEME, LIGHT_THEME.accent, 100)
    assert dark_default.chart == "#FFFFFF"
    assert light_default.chart == "#111114"

    custom = derive_theme_tokens(DARK_THEME, "#D14C2F", 85)
    assert custom.chart == "#D14C2F"
    assert custom.heat[0] == DARK_THEME.heat[0]
    assert custom.heat[-1] == "#D14C2F"
    assert len(set(custom.heat)) == 6


def test_build_app_style_uses_glass_fill_for_segmented_controls():
    for tokens in (DARK_THEME, LIGHT_THEME):
        style = build_app_style(tokens)
        # 活动分段控件和平台胶囊同用 chip 底；积分时段切换仍是玻璃控件底。
        for selector, color in (
            ("QFrame#activityModeSegment", tokens.chip_fill),
            ("QFrame#modelRangeSegment", tokens.glass_fill),
        ):
            fill = QColor(color)
            expected = (
                f"background: rgba({fill.red()}, {fill.green()}, {fill.blue()}, {fill.alpha()});"
            )
            rule = style.split(selector, 1)[1].split("}", 1)[0]
            assert expected in rule
            assert f"background: {tokens.surface};" not in rule
