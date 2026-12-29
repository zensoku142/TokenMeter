"""在有完整 Git 历史的工作区重放已退役的行为。只用合成数据，不加载旧版应用。"""
from __future__ import annotations

import ast
import builtins
import itertools
import os
import re
import subprocess
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock
from zoneinfo import ZoneInfoNotFoundError


def historical(blob):
    result = subprocess.run(["git", "--no-replace-objects", "cat-file", "blob", blob],
                            cwd=Path(__file__).resolve().parents[1], capture_output=True,
                            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"))
    if result.returncode:
        raise unittest.SkipTest(f"Requires the original Git object {blob}")
    return result.stdout.decode("utf-8-sig")


def function(blob, name, **context):
    # 只编译下面固定文件对象中已核对的单个函数。网络、注册表和凭据后端均不导入。
    tree = ast.parse(historical(blob))
    node, = (n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == name)
    context["__builtins__"] = {key: getattr(builtins, key) for key in (
        "isinstance", "dict", "list", "tuple", "str", "int", "float", "set", "len",
        "ValueError", "TypeError", "OSError", "Exception", "type", "any", "all")}
    exec(compile(ast.Module(body=[node], type_ignores=[]), blob, "exec"), context)
    return context[name]


class LegacyContracts(unittest.TestCase):
    def test_old_release_installed_every_direct_test_requirement(self):
        workflow = historical("f7cadda46e79b46aa25b656329e1b283c308f21c")
        installs = [line.split() for line in workflow.splitlines() if "pip install" in line]
        for dep in ["pytest", "pyinstaller", "requirements.txt"]:
            self.assertTrue(any(dep in step for step in installs))

    def test_cookie_expiry_includes_epoch_and_exact_deadline(self):
        select = function("ced6165c86d2226acd510edc34f3fb0b09b827cd", "_unexpired_cookies")
        for now in [0, 1, 3600, 2**31, 2**32]:
            stamps = [-1, 0, now - 1, now, now + 1, now + 0.5]
            for order in [stamps, stamps[::-1]]:
                rows = [{"expires": str(n)} for n in order]
                expected = [row for row, n in zip(rows, order) if n < 0 or n > now]
                self.assertEqual(select(rows, now), expected)
                self.assertEqual(select(expected, now), expected)

    def test_missing_zone_database_keeps_the_same_mimo_day(self):
        convert = function("34a41f3716304415aa90b3640b8628a70ce65869", "provider_observed_at",
                           ZoneInfo=Mock(side_effect=ZoneInfoNotFoundError()), timezone=timezone,
                           timedelta=timedelta, ZoneInfoNotFoundError=ZoneInfoNotFoundError)
        for start in ["2024-02-29", "2025-12-31", "2026-03-08"]:
            for hours, second in itertools.product([-10, 0, 5, 8, 14], [-1, 0, 1]):
                local = datetime.fromisoformat(start).replace(tzinfo=timezone.utc) + timedelta(hours=16, seconds=second)
                got = convert("mimo", local.astimezone(timezone(timedelta(hours=hours))))
                self.assertEqual(got, local)
                self.assertEqual(got.date(), (local + timedelta(hours=8)).date())

    def test_legacy_updater_selects_exact_version_independent_of_asset_order(self):
        identity = ast.parse(historical("b167c0ec025e4b9217001a6d643358ec9c259115"))
        names = {n.targets[0].id: ast.literal_eval(n.value) for n in identity.body
                 if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
                 and n.targets[0].id.endswith("UPDATER_RELEASE_ASSET_TEMPLATE")}
        blob = "2412fb1b382cd543a8f169b729ecf4d20ef12a1b"
        pattern, = (ast.literal_eval(n.value.args[0]) for n in ast.parse(historical(blob)).body
                    if isinstance(n, ast.Assign) and ast.unparse(n.targets[0]) == "_UPDATER_NAME_RE")
        select = function(blob, "_select_updater_asset",
                          _asset_from_payload=lambda a: a, UpdateError=ValueError,
                          _UPDATER_NAME_RE=re.compile(pattern, re.IGNORECASE), **names)
        for version in ["1.1.0", "1.2.0-rc.1", "10.20.0"]:
            new, old = (SimpleNamespace(name=names[p + "UPDATER_RELEASE_ASSET_TEMPLATE"].format(
                version=version).swapcase()) for p in ["", "LEGACY_"])
            for order in itertools.permutations([new, old, SimpleNamespace(name="unrelated.exe")]):
                self.assertIs(select(version, order), new)
                self.assertIs(select(version, [a for a in order if a is not new]), old)
                with self.assertRaises(ValueError):
                    select(version + ".0", order)

    def test_autostart_toggles_are_idempotent_and_clean_legacy_run(self):
        with TemporaryDirectory() as path:
            target = Path(path) / "fixture.lnk"
            clean = Mock()
            toggle = function("e7718beff6ed34931d271f16bfb63a610c1acd69", "set_autostart_enabled",
                              _require_windows_registry=Mock(), _startup_shortcut_path=lambda: target,
                              _write_startup_shortcut=lambda p: p.touch(), _delete_legacy_run_value=clean)
            for trace in itertools.product([False, True], repeat=5):
                clean.reset_mock()
                for enabled in trace:
                    toggle(enabled)
                    self.assertEqual(target.is_file(), enabled)
                self.assertEqual(clean.call_count, len(trace))

    def test_rollback_and_save_errors_never_log_private_values(self):
        for fail_at in range(1, 4):
            log = Mock()
            marker = "SYNTHETIC_PRIVATE_"
            keys = [marker + str(i) for i in range(3)]
            writer = Mock(side_effect=[None] * (fail_at - 1) + [ValueError(marker)] * 4)
            clock = Mock()
            clock.now.return_value.strftime.return_value = "20261229"
            with TemporaryDirectory() as path:
                save = function("4d93fd3a2fc32ac240be5d8c8be35c24d64c1d02", "save_config",
                                datetime=clock, CONFIG_DIR=Path(path), _config=dict.fromkeys(keys, marker),
                                SECRET_KEYS=keys, _write_credential=writer, _public_values=lambda _: {},
                                _write_json=Mock(), validate_config=lambda x: x, logger=lambda: log,
                                ensure_config_file=Mock())
                with self.assertRaises(ValueError):
                    save(dict.fromkeys(keys, marker + "changed"))
                self.assertEqual(writer.call_count, fail_at + len(keys))
                self.assertTrue(log.error.called)
                self.assertNotIn(marker, str(log.mock_calls))

    def test_provider_lists_preserve_first_occurrences(self):
        choices = ["codex", "claude", "mimo"]
        validate = function("cd4d450168b285364016fc06c01ce4ef9b134c03", "validate_value",
                            FIELD_META={"items": {"kind": "provider_list", "choices": choices}})
        for order in itertools.product(choices, repeat=5):
            expected = list(dict.fromkeys(order))
            for raw in [list(order), order, ", ".join(order).upper()]:
                self.assertEqual(validate("items", raw), expected)
            with self.assertRaises(ValueError):
                validate("items", (*order, "unknown"))

    def test_pinned_fields_are_optional_text_and_the_delegate_is_concrete(self):
        text = historical("436644bcaaba599e80fd92a3b5990390856a41b3")
        for name in ["hovered_pin", "pressed_pin"]:
            self.assertIn(f"{name}: str | None = None", text)
        self.assertIn("self._card_delegate = _ProviderCardDelegate(", text)

    def test_blue_palette_upgrade_is_idempotent_and_preserves_explicit_choices(self):
        light, dark = "UI_LIGHT_ACCENT_COLOR", "UI_DARK_ACCENT_COLOR"
        defaults = {light: "#176F68", dark: "#79E3D2", "UI_SYNC_ACCENT_COLOR": False,
                    "UI_CUSTOM_COLORS": [], "ACTIVE_PROVIDER": "codex",
                    "BACKGROUND_PROVIDER_IDS": [], "DISABLED_PROVIDER_IDS": []}
        migrate = function("2f964e62e90391eafe70fa9e1f5894a780be7b37", "validate_config",
                           DEFAULT_CONFIG=defaults, FIELD_META={}, PROVIDER_IDS=["codex"],
                           REMOVED_PROVIDER_IDS=[], configured_periods=Mock(), validate_value=lambda k, v: v)
        for color, explicit, custom in itertools.product(["#2F72E8", "#3478f6", "#234156"], [True, False], [[], ["#234156"]]):
            source = {light: color, dark: color, "UI_CUSTOM_COLORS": custom}
            if explicit:
                source["UI_PALETTE_VERSION"] = 2
            out = migrate(source)
            upgraded = not explicit and not custom and color != "#234156"
            self.assertEqual([out[light], out[dark]], [defaults[light], defaults[dark]] if upgraded else [color, color])
            self.assertEqual(migrate(out), out)

    def test_rgba_check_accepts_only_four_component_pixels(self):
        for length in range(7):
            pixel = tuple(range(length))
            alpha = function("4631195e9855b91bf17c597042821c48959feff5", "alpha_at",
                             canvas=SimpleNamespace(getpixel=lambda _: pixel), RigError=ValueError)
            if length == 4:
                self.assertEqual(alpha((0, 0)), 3)
            else:
                with self.assertRaises(ValueError):
                    alpha((0, 0))

    def test_qt_popup_styles_own_both_sides_of_the_contrast(self):
        style = historical("cf0c34ec0af7d3adaa62aa973a44007f7ba91473")
        for selector in ["QMenu", "QMenu::item:selected"]:
            rule = style.split("\n" + selector + " {{", 1)[1].split("\n}}", 1)[0]
            for prop in ["color", "background"]:
                self.assertRegex(rule, prop + r": \{C_[A-Z_]+\};")

    def test_portable_bundles_ship_opengl_and_icon_without_excluding_required_modules(self):
        for i, blob in enumerate(["b2f42b72ae62be489d428cc832ab1c63fcadc21a", "ec2a95621af1cd95cdb837eadf331bfe045cc387"]):
            tree = ast.parse(historical(blob))
            opts = {n.arg: ast.literal_eval(n.value) for n in ast.walk(tree)
                    if isinstance(n, ast.keyword) and n.arg in ("hiddenimports", "excludes", "icon")}
            for module in ["PySide6.QtOpenGL", "PySide6.QtOpenGLWidgets"]:
                self.assertIn(module, opts["hiddenimports"])
            self.assertIn("assets/TokenSpider.ico", opts["icon"])
            if i:
                for module in ["imageview", "multiprocess", "parametertree"]:
                    self.assertNotIn("pyqtgraph." + module, opts["excludes"])
