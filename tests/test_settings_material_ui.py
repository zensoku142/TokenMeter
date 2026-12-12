import os

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from config.defaults import DEFAULT_CONFIG
from ui.qt_settings import SettingsWindow
from ui.qt_theme import configure_theme


def test_material_controls_preserve_independent_dark_and_light_values(monkeypatch):
    app = QApplication.instance() or QApplication([])
    theme = configure_theme(app, "dark", light_basic_transparency=12, dark_basic_transparency=16)
    monkeypatch.setattr("ui.qt_settings.config_manager.load_config", DEFAULT_CONFIG.copy)
    window = SettingsWindow()
    previews = []
    saves = []
    window.fallback_transparency_preview_requested.connect(
        lambda mode, value: (previews.append((mode, value)), theme.set_basic_transparency(mode, value))
    )
    window.fallback_transparency_requested.connect(lambda mode, value: saves.append((mode, value)))
    window.set_material_available(False)
    window.set_theme_mode("dark", "dark")
    slider = window.basic_transparency_slider
    assert not window._basic_row.isHidden() and window._glass_control.isHidden()
    assert (slider.minimum(), slider.maximum(), slider.value()) == (0, 25, 16)
    slider.setSliderDown(True)
    slider.setValue(25)
    QTest.qWait(240)
    assert previews == [("dark", 25)] and not saves
    slider.setSliderDown(False)
    assert saves == [("dark", 25)]
    window.set_theme_mode("light", "light")
    assert slider.value() == 12
    window.set_theme_mode("dark", "dark")
    assert slider.value() == 25

    window.set_material_available(True)
    window.glass_effect_check.setChecked(False)
    assert window._basic_row.isHidden() and window._opacity_row.isHidden()
    assert not window._solid_hint.isHidden()
    window.glass_effect_check.setChecked(True)
    assert not window._opacity_row.isHidden() and window._basic_row.isHidden()
    window.set_material_available(False)
    assert slider.value() == 25 and not window._basic_row.isHidden()
    slider.setValue(0)
    assert window.material_display_name() == "实色"
    window.flush_pending_saves()
    assert saves[-1] == ("dark", 0)
    window.close()


def test_home_can_open_connections_and_pages_from_keyboard():
    from ui.settings_home import SettingsHome

    app = QApplication.instance() or QApplication([])
    configure_theme(app, "dark")
    home = SettingsHome()
    providers = []
    pages = []
    home.provider_requested.connect(providers.append)
    home.page_requested.connect(pages.append)
    home.show()
    home.set_state(["codex", "claude"], "dark", "ball", "60s", "stable")
    app.processEvents()
    assert home._chips["codex"].isVisible()
    QTest.keyClick(home._chips["codex"], Qt.Key.Key_Space)
    QTest.keyClick(home._buttons["appearance"], Qt.Key.Key_Space)
    assert providers == ["codex"] and pages == ["appearance"]
    home.set_state([], "light", "pill", "90s", "stable")
    assert home.chip_scroll.isHidden() and home._states["collection"].text() == "90s"
    home.close()
