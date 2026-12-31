"""在有完整 Git 历史的工作区重放已退役的行为。只用合成数据，不加载旧版应用。"""
from __future__ import annotations

import ast
import builtins
import itertools
import json
import os
import re
import subprocess
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock
from zoneinfo import ZoneInfoNotFoundError


@cache
def historical(blob):
    result = subprocess.run(["git", "--no-replace-objects", "cat-file", "blob", blob],
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, check=False,
                            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"))
    if result.returncode:
        raise unittest.SkipTest(f"Requires the original Git object {blob}")
    return result.stdout.decode("utf-8-sig")


def function(blob, name, *, owner=None, **context):
    # 只编译下面固定文件对象中已核对的单个函数。网络、注册表和凭据后端均不导入。
    tree = ast.parse(historical(blob))
    if owner:
        tree, = (n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == owner)
    node, = (n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == name)
    context["__builtins__"] = {key: getattr(builtins, key) for key in (
        "isinstance", "dict", "list", "tuple", "str", "int", "float", "set", "len",
        "ValueError", "TypeError", "OSError", "Exception", "type", "any", "all",
        "bool", "min", "max", "abs", "range", "sorted", "enumerate", "round")}
    exec(compile(ast.Module(body=[node], type_ignores=[]), blob, "exec"), context)
    return context[name]


class LegacyContracts(unittest.TestCase):
    def test_release_inputs_select_notes_by_component_and_keep_the_correct_repository(self):
        # 检查真实发布输入。旧安装器默认值可滞后，构建脚本会通过编译参数覆盖。
        for rev, repo, pet in [
            ("73048e56212d15e22455f7dd54d31ee8ced00793", "chenyifei142/TokenSpider", False),
            ("a7a7d6b56d7b415c0b7716d4eae0f8e64123d256", "zensoku142/TokenSpider", False),
            ("0ad467bad780380db14b7667c45094db46f9b240", "zensoku142/TokenMeter", False),
            ("0745161bf8fd20e6d89e899b9831e07a6d5505d1", "zensoku142/TokenMeter", False),
            ("5dc15ecc3cd09f85b8cd0e1c58eb08df8e380cdd", "zensoku142/TokenMeter", False),
            ("edfb819682d23f30ce302835e981c37e4dd1db97", "zensoku142/TokenMeter", True),
            ("99b751e1bcf12033c6ef35fdcc78e8baa6ce3851", "zensoku142/TokenMeter", True),
        ]:
            identity = historical(rev + (":app_identity.py" if repo.endswith("Spider") else ":core/identity.py"))
            self.assertIn(f'GITHUB_REPOSITORY = "{repo}"', identity)
            version = re.search(r'APP_VERSION = "([^"]+)"', identity)[1]
            if pet:
                target = json.loads(historical(rev + ":pet_host/extension.json"))
                self.assertEqual(target["min_app_version"], version)
                tag = "pet-v" + target["version"]
            else:
                tag = "v" + version
            self.assertTrue(historical(f"{rev}:release-notes/{tag}.md").strip())
            if repo.endswith("Meter"):
                self.assertIn("/DMyAppVersion={APP_VERSION}", historical(rev + ":scripts/build_release.py"))
            else:
                for filename in ["version_info.txt", "updater_version_info.txt"]:
                    info = historical(f"{rev}:{filename}")
                    self.assertIn("filevers=(" + version.replace(".", ", ") + ", 0)", info)

    def test_malformed_history_items_do_not_discard_valid_neighbors(self):
        rows = function("918685a2357dca8128f840f6e70369439a8e8c2b", "_rows",
                        date=date, Decimal=Decimal, InvalidOperation=InvalidOperation)
        good = {"type": "hit", "amount": "1.25"}
        for value in [None, "", "NaN", "Infinity", "-Infinity", "bad", {}, True]:
            for order in itertools.permutations([good, None, {"type": "hit", "amount": value}]):
                items = [None, {"usage": list(order), "model": " model "}]
                batch = [{"days": [None, {"date": "2025-02-29", "data": items},
                                    {"date": "2024-02-29", "data": items}]}]
                self.assertEqual(list(rows(batch)), [("2024-02-29", "model", "hit", Decimal("1.25"))])

    def test_minute_dates_are_inclusive_and_expired_history_is_not_selectable(self):
        threshold = function("d58bb5c15093573b1f57b9d295ecd5da1ed2da56",
                             "_minute_usage_retention_threshold", timedelta=timedelta)
        selectable = function("c174874ebf867c6fe7494f38f63ad8c9b8631ec0", "isDateSelectable")

        class Day(date):
            def toString(self, _):
                return self.isoformat()

        for today, length in itertools.product([Day(2024, 3, 1), Day(2025, 1, 1)], [1, 2, 3, 30, 365]):
            first = Day.fromisoformat(threshold(today, length))
            widget = SimpleNamespace(minimumDate=lambda v=first: v, maximumDate=lambda v=today: v)
            for days in [None, set(), {first.isoformat(), today.isoformat()}]:
                widget._selectable_dates = days
                for i in range(-1, length + 1):
                    expected = 0 <= i < length and (days is None or bool(days) and i in [0, length - 1])
                    self.assertEqual(selectable(widget, today - timedelta(days=i)), expected)
        for n in [-1, 0]:
            with self.assertRaises(ValueError):
                threshold(today, n)

    def test_deepseek_calendar_reports_whole_local_months(self):
        blob = "761d99d9b9f6cbeda5207b204ed9a003b7b34c2c"
        month = function(blob, "_month_range", datetime=datetime, timezone=timezone, timedelta=timedelta)
        day = function(blob, "_bucket_date", datetime=datetime, timezone=timezone, timedelta=timedelta)
        for year, index in itertools.product([2023, 2024], range(1, 13)):
            start, end, offset = month(index, year)
            first = date(year, index, 1)
            after = (first + timedelta(days=32)).replace(day=1)
            self.assertEqual(end - start, (after - first).days * 86400)
            for local in [-43200, -12600, 0, 20700, 28800, 50400]:
                for at, expected in [(start - 1, first - timedelta(days=1)), (start, first),
                                     (end - 1, after - timedelta(days=1)), (end, after)]:
                    self.assertEqual(day(at + offset - local, local), expected.isoformat())

    def test_profile_and_switch_require_their_own_opt_in(self):
        config, switch = {}, Mock()
        enabled = function("cf1f49abe0c70fd1c001ae8aa06be44b44f68bc8", "is_profile_enabled",
                           config_manager=config, cc_switch=switch)
        for multi, linked, active, provider in itertools.product([False, True], [False, True], [False, True], ["codex", "claude"]):
            config["ACCOUNT_PROFILES_ENABLED"] = multi
            switch.is_enabled.return_value = active
            row = {"provider": provider, "fields": {"CC_SWITCH_ACCOUNT_ID": "account" if linked else ""}}
            self.assertEqual(enabled(row), multi and (provider != "codex" or not linked or active))

    def test_cleared_or_renewed_mimo_context_uses_the_current_exact_field(self):
        blob = "47e1c34540f10f2fde5a030d8f6894aa5e3f6c47"
        account = SimpleNamespace(normalize_cookie=function(blob, "normalize_cookie", staticmethod=staticmethod),
                                  extract_cookie_value=function(blob, "extract_cookie_value", staticmethod=staticmethod),
                                  config_get=lambda *_: "saved")
        select = function(blob, "_api_platform_ph_value")
        for inline, acquired, separator in itertools.product(["", "new%2Ftoken=="], ["", "session"], ["; ", ";\n", ";\t"]):
            account._browser_api_platform_ph = acquired
            fields = ["old_api-platform_ph=ignore", f'api-platform_ph="{inline}"', "other=x"]
            for order in itertools.permutations(fields):
                account._cookie_value = Mock(return_value=separator.join(order))
                self.assertEqual(select(account), inline or acquired or "saved")

    def test_connection_probes_close_their_own_provider_even_on_failure(self):
        for config, fails in itertools.product(["one", "two"], [False, True]):
            provider, cls = Mock(), Mock()
            connect = function("88f995d3d68390a1e2ec23e0657d402c0c64d559", "test_connection",
                               active_providers={config: [provider]}.get, getattr=getattr, classmethod=lambda f: f)
            if fails:
                cls._test_connection_with_provider.side_effect = ValueError
                with self.assertRaises(ValueError):
                    connect(cls, config)
            else:
                connect(cls, config)
            cls._test_connection_with_provider.assert_called_once_with(provider)
            provider.reset_refresh_cache.assert_called_once_with()
            provider.close.assert_called_once_with()

    def test_account_selection_is_repeatable_and_closes_each_source(self):
        providers = {name: [Mock(identity=name)] for name in ("one", "two")}
        key = function("af5f312db0e68cb41c6e58157e1b8b8a510884d2", "account_key_for_config",
                       active_providers=lambda name: providers.get(name, []), classmethod=lambda f: f)
        cls = SimpleNamespace(_snapshot_identity=lambda provider: provider.identity)
        for order in itertools.product(["one", "two", ""], repeat=4):
            for [source] in providers.values():
                source.close.reset_mock()
            self.assertEqual([key(cls, name) for name in order], list(order))
            for name, [source] in providers.items():
                self.assertEqual(source.close.call_count, order.count(name))

    def test_comparison_rows_keep_their_bounds_and_distinguish_cross_year_labels(self):
        blob = "93b02981ae64f4f3e1aa0cc38df41c7b00c7a19c"
        fit = function(blob, "updateEditorGeometry")
        language, locale = Mock(), Mock()
        period = function(blob, "_period_range", current_language=language, QDate=date, ui_locale=lambda: locale)
        locale.toString.side_effect = lambda day, pattern: day.strftime("%Y-%m-%d" if "yyyy" in pattern else "%m-%d")
        start, end = date(2024, 12, 31), date(2025, 1, 1)
        for lang, width in itertools.product(["zh-cn", "zh-tw", "en", "ja", "ko"], [120, 360, 1080]):
            editor, language.return_value = Mock(), lang
            rect = (7, 25, width, 42)
            fit(None, editor, SimpleNamespace(rect=rect), 0)
            editor.setGeometry.assert_called_once_with(rect)
            self.assertEqual(period(start, end, show_year=True), "2024-12-31 – 2025-01-01")
            self.assertEqual(period(start, end), "12-31 – 01-01")

    def test_legacy_cleanup_only_accepts_relative_descendants(self):
        safe = function("83292a58e0e632de1fd2188513b7f3906545928d", "is_safe_cleanup_path")
        with TemporaryDirectory() as directory:
            root = Path(directory) / "cache"
            for pieces in itertools.product([".", "..", "a", "b"], repeat=4):
                child = Path(*pieces)
                relative = os.path.relpath(root / child, root)
                self.assertEqual(safe(child, root), relative != "." and Path(relative).parts[0] != "..")
                self.assertFalse(safe(root / child, root))

    def test_same_version_update_needs_two_distinct_builds(self):
        available = function("61f0cd2b7868a512cf8e9e2c5805e6c14653d4de", "_update_availability",
                             compare_versions=lambda a, b: (a > b) - (a < b))
        for version, installed, remote in itertools.product([1, 2, 3], ["", "a", "b"], ["", "a", "b"]):
            release = SimpleNamespace(version=version, setup_asset=SimpleNamespace(sha256=remote))
            patch = version == 2 and {installed, remote} == {"a", "b"}
            self.assertEqual(available(2, installed, release), (version > 2 or patch, patch))

    def test_release_notes_ignore_order_drafts_old_and_pet_releases(self):
        class Version(int):
            prerelease = False
            normalized = int.__str__

        combine = function("12a2c57bedd860c5a05ee0e41a024e8915dc747a", "_with_update_notes",
                           SemVer=SimpleNamespace(parse=Version), _release_version_from_payload=lambda v: v["id"],
                           PET_RELEASE_TAG_PREFIX="pet-", GITHUB_RELEASES_API_URL="fixture", MAX_RELEASE_NOTES_PAGES=10,
                           MAX_METADATA_BYTES=2097152, RELEASE_CHANNEL_PRERELEASE="beta", UpdateError=ValueError,
                           requests=SimpleNamespace(RequestException=OSError), replace=lambda _, **fields: fields)
        release = SimpleNamespace(semver=Version(4), body="four")
        ignored = [{"id": 2, "draft": True}, {"id": 2, "prerelease": True}, {"id": 2, "tag_name": "pet-1"}]
        for ids in itertools.permutations([1, 2, 3, 4, 5]):
            rows = ignored + [{"id": i, "body": str(i)} for i in ids]
            result = combine(SimpleNamespace(_request_json=Mock(return_value=rows)), 1, release, "stable")
            self.assertEqual(result, {"notes_incomplete": False, "update_notes": "## v4\n\nfour\n\n## v3\n\n3\n\n## v2\n\n2"})

    def test_update_dialog_stays_with_the_visible_owner(self):
        app, owner, parent = Mock(), Mock(), Mock()
        choose = function("71c1732af918699ece764879cfd6f91881770c89", "_dialog_parent",
                          QApplication=app, getattr=getattr)
        compact = owner._compact_overview
        for owned, transient, visible, explicit in itertools.product([False, True], repeat=4):
            modal = app.activeModalWidget.return_value
            modal.parentWidget.return_value = owner if owned else None
            modal.windowHandle.return_value.transientParent.return_value = owner if transient else None
            compact.isVisible.return_value = visible
            target = modal if owned and transient else compact if visible else parent if explicit else owner
            self.assertIs(choose(SimpleNamespace(_owner=owner), parent if explicit else None), target)

    def test_pending_project_is_rendered_once_before_hiding(self):
        hide = function("94275e37f78150b433d230c41b0d69ff3e72c785", "hideEvent", super=Mock)
        for pending, hides in itertools.product([False, True], [1, 2, 5]):
            panel = Mock()
            timer = panel._project_timer
            timer.isActive.side_effect = lambda active=pending, t=timer: active and not t.stop.called
            for _ in range(hides):
                hide(panel, None)
            self.assertEqual(panel.render.call_count, int(pending))
            self.assertEqual(panel._auto_timer.stop.call_count, hides)
            self.assertEqual(panel.hover_tooltip.hide.call_count, hides)

    def test_blur_saves_before_collapse_and_respects_all_blockers(self):
        app, config = Mock(), {}
        collapse = function("fa1ca96eee7b02d82b46a9ae2edf4637af6cc5ae", "_collapse_after_deactivation",
                            QApplication=app, config_manager=config)
        for mask in range(256):
            calls = []
            config["PANEL_AUTO_COLLAPSE_ON_DEACTIVATE"] = not mask & 1
            app.activeModalWidget.return_value = True if mask & 2 else None
            app.activePopupWidget.return_value = True if mask & 4 else None
            widget = SimpleNamespace(_expanded=not mask & 8, _transitioning=mask & 16, _drag_started=mask & 32,
                                     isActiveWindow=lambda m=mask: m & 64, _has_settings_child=lambda m=mask: m & 128,
                                     _settings_window=SimpleNamespace(reject=lambda log=calls: log.append("save")),
                                     collapse_panel=lambda log=calls: log.append("close"))
            collapse(widget)
            self.assertEqual(calls, [] if mask & 127 else ["save", "close"] if mask & 128 else ["close"])

    def test_legacy_settings_size_clamps_to_available_area(self):
        resize = function("4d30248528e26603c53b7f203b017654794e6108", "_sync_window_size")
        for screen, width, height in itertools.product([440, 600, 768, 1080], [200, 360, 800], [280, 500, 1200]):
            window = Mock()
            window.minimumWidth.return_value = 320
            window.maximumWidth.return_value = 560
            window.screen.return_value.availableGeometry.return_value.height.return_value = screen
            size = window.content.sizeHint.return_value
            size.width.return_value, size.height.return_value = width, height
            resize(window)
            window.resize.assert_called_once_with(sorted([320, width, 560])[1], min(height, screen - 80))

    def test_opacity_only_changes_preview_without_global_theme_refresh(self):
        preview = function("08857ad467dca72175c807c8880d83ec9e58f2e6", "preview_appearance",
                           LIGHT_THEME="light", DARK_THEME="dark",
                           derive_theme_tokens=lambda _, accent, n: SimpleNamespace(accent=accent, opacity=n))
        for mode, accent in itertools.product(["light", "dark"], ["#abcdef", "#123456"]):
            widget = Mock(_resolved="dark", _tokens=SimpleNamespace(accent="#ABCDEF"))
            quick = mode == "dark" and accent == "#abcdef"
            for opacity in range(101):
                preview(widget, mode, accent, opacity)
                if quick:
                    self.assertEqual(widget._tokens.opacity, opacity)
            self.assertEqual(widget.opacity_preview_changed.emit.call_count, 101 if quick else 0)
            self.assertEqual(widget.set_appearance.call_count, 0 if quick else 101)

    def test_theme_notifications_accept_absent_plain_and_custom_dialogs(self):
        blob = "ca3c59527b246ecd95374a6e1253fab1fc692309"
        sync = function(blob, "_sync_theme_controls", getattr=getattr, callable=callable)
        notify = function(blob, "_set_theme_feedback", getattr=getattr, callable=callable)
        for visible, custom in itertools.product([False, True], repeat=2):
            dialog = Mock() if custom else SimpleNamespace()
            dialog.isVisible = Mock(return_value=visible)
            for attached in [None, dialog]:
                owner = SimpleNamespace(panel=Mock(), _settings_window=attached)
                sync(owner, "auto", "dark")
                notify(owner, "test", "ok")
                owner.panel.set_theme_mode.assert_called_once_with("auto", "dark")
                owner.panel.set_theme_feedback.assert_called_once_with("test", "ok")
            if custom:
                dialog.set_theme_mode.assert_called_once_with("auto")
                self.assertEqual(dialog.set_theme_feedback.called, visible)

    def test_minute_switches_allow_today_without_rows_but_not_empty_history(self):
        class Day(date):
            def isValid(self):
                return True

            def addDays(self, n):
                return self + timedelta(days=n)

        calendar = SimpleNamespace(fromString=lambda text, _: Day.fromisoformat(text))
        apply = function("e2b0c27e1c7e1ec69676709b45a1e4c244c4e875", "_update_minute_data",
                         QDate=calendar, config_manager={}, QSignalBlocker=lambda _: None)
        today, yesterday = "2024-03-01", "2024-02-29"
        for available, history, changed in itertools.product([False, True], repeat=3):
            panel = Mock(_minute_provider_id="a", _minute_current_date=today,
                         _minute_follows_latest=False, _minute_selected_date=yesterday)
            data = SimpleNamespace(per_provider=[SimpleNamespace(provider_id="b" if changed else "a")],
                                   minute_usage_date=today, minute_usage=[], minute_cost_usage=[],
                                   minute_usage_status="ok" if available else "unavailable",
                                   minute_usage_history={yesterday: [1] if history else []},
                                   minute_cost_usage_history={}, minute_usage_days=[yesterday, "2024-02-28"])
            apply(panel, data, False)
            choices = ([yesterday] if history else []) + ([today] if available else [])
            self.assertEqual(panel._minute_usage_days, choices)
            self.assertEqual(panel._minute_selected_date, today if available and (changed or not history)
                             else yesterday if history else "")
            panel.minute_date_edit.setEnabled.assert_called_once_with(available)

    def test_shortcuts_show_new_unpinned_icons_before_the_first_measurement(self):
        providers = ["codex", "openai", "claude", "mimo", "zai", "cursor", "deepseek"]
        render = function("3833aa75025f25c4238a4482a49e86c33981beef", "_render",
                          PROVIDERS=dict.fromkeys(providers, Mock()), config_manager={}, Qt=Mock(),
                          bind_text=Mock(), QSize=Mock(), provider_icon=Mock(), QToolButton=Mock,
                          QLabel=Mock, current_theme=Mock(), QColor=Mock())
        for current, pins in itertools.product(providers, [[], providers[:3], providers[1:]]):
            panel = Mock(_current=current, _pins=pins, _provider_ids=[], buttons={})
            panel._layout.count.return_value = 0
            render(panel)
            key = "codex" if current == "openai" else current
            self.assertIn(key, panel.buttons)
            self.assertLessEqual(len(panel.buttons), 5)
            for name, button in panel.buttons.items():
                button.show.assert_called_once_with()
                button.setChecked.assert_called_with(name == key)

    def test_docking_uses_ball_extent_and_clamps_vertical_position(self):
        save = Mock()
        snap = function("dc82f8c7999633b49e4ee4a784def63aa29dc04d", "_try_edge_snap",
                        config_manager=save, QPoint=lambda x, y: (x, y))
        for width, side, gap, y in itertools.product([44, 88, 124], ["left", "right"], [-1, 0, 35, 36, 37], [-1, 40, 650]):
            panel = Mock(_expanded=False)
            panel._work_area.return_value = SimpleNamespace(left=-900, right=0, top=10, bottom=600)
            panel._compact_size.return_value = width
            x = -900 if side == "left" else -width
            panel.x.return_value, panel.y.return_value = x + (gap if side == "left" else -gap), y
            self.assertEqual(snap(panel), gap <= 36)
            if gap <= 36:
                self.assertEqual(panel._edge_direction, side)
                save.save_widget_position.assert_called_with(x, min(max(10, y), 600 - width))
            else:
                panel._edge_unsnap.assert_called_once_with()

    def test_speed_legend_restores_themed_selection_and_keeps_full_accessible_names(self):
        blob = "0fc3fd861aafe2c00c3b567086173f3197d4633a"
        update = function(blob, "_update_legend", QToolButton=Mock, QSize=Mock(), Qt=Mock(),
                          current_theme=Mock(), QColor=Mock(), QPixmap=Mock(), QIcon=Mock(), bind_text=Mock())
        names = ["short", "a" * 24, "b" * 25, "名字" * 50]
        panel = Mock(legend_buttons={}, _model_colors=dict.fromkeys(names, "blue"))
        for selected in names:
            panel._selected_model = selected
            update(panel, names)
            for name, button in panel.legend_buttons.items():
                button.setAccessibleName.assert_called_with(name)
                button.setText.assert_called_with(name if len(name) <= 24 else name[:21] + "…")
                button.setChecked.assert_called_with(name == selected)
                button.font.return_value.setBold.assert_called_with(name == selected)
        update(panel, [])
        self.assertEqual(panel.legend_buttons, {})

    def test_dense_minute_bars_use_the_same_compressed_positions_as_hover(self):
        plot = function("72910e055b9dcba4606da4b95b287b87d449a454", "minute_view",
                        _rect=Mock(), sum=sum, zip=zip, getattr=getattr, QLinearGradient=Mock(),
                        QColor=Mock(), current_theme=Mock(), QBrush=Mock(), pg=Mock(),
                        _top=lambda n: n, style_plot=Mock())
        for step, edge in itertools.product([1, 5, 30, 60], [False, True]):
            keys = list(range(0, 1440, step))
            chart = Mock(SERIES=[("n", "input")], _display_bucket_indexes=keys, _bars={}, _lines={},
                         _line_points={}, _bar_width=.7, _bucket_display_positions=dict(zip(keys, range(len(keys)))),
                         _values={"n": {k: 1 + k for k in keys}}, _interval_minutes=1,
                         _bucket_centers={k: k + .5 for k in keys})
            chart.height.return_value = 170
            plot(chart, edge=edge)
            options = chart._design_total.setOpts.call_args.kwargs
            self.assertEqual(options["x"], list(range(len(keys))))
            self.assertEqual(options["height"], [k + 1 for k in keys])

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
                local = datetime.fromisoformat(start + "T16:00:00+00:00") + timedelta(seconds=second)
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
                                _write_json=Mock(), validate_config=lambda x: x, logger=Mock(return_value=log),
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
        blob = "436644bcaaba599e80fd92a3b5990390856a41b3"
        text = historical(blob)
        for name in ["hovered_pin", "pressed_pin"]:
            self.assertIn(f"{name}: str | None = None", text)
        self.assertIn("self._card_delegate = _ProviderCardDelegate(", text)
        bounds = function(blob, "pin_rect", staticmethod=staticmethod, QRectF=lambda r: r)
        for w, h in itertools.product([90, 220, 512], [46, 72, 105]):
            rect = SimpleNamespace(width=lambda width=w: width, height=lambda height=h: height,
                                   adjusted=lambda x, y, r, b, width=w, height=h: (width + r - x, height + b - y))
            self.assertEqual(bounds(rect), (40, 40))

    def test_spinbox_arrows_preserve_native_controls_and_disabled_states(self):
        painter, style, widget = Mock(), Mock(), Mock()
        style.SubControl.SC_SpinBoxUp, style.SubControl.SC_SpinBoxDown = 1, 2
        style.StateFlag.State_Sunken = 1
        widget.StepEnabledFlag.StepUpEnabled, widget.StepEnabledFlag.StepDownEnabled = 1, 2
        widget.isEnabled.return_value = True
        widget.style.return_value.subControlRect.return_value.center.return_value = 0j
        option = SimpleNamespace()
        paint = function("9192fce31eb3cb0d1a2c19dc4394e403250ccffc", "paintEvent", owner="_SettingsSpinBox",
                         QPainter=painter, QStyle=style, QStyleOptionSpinBox=lambda: option, Qt=Mock(),
                         current_theme=Mock(), QPen=Mock(), QColor=Mock(), QRectF=lambda r: r, QPointF=complex, super=Mock)
        for flags, hover, pressed in itertools.product(range(4), range(4), range(2)):
            option.stepEnabled, option.activeSubControls, option.state = flags, hover, pressed
            output = painter.return_value
            output.reset_mock()
            paint(widget, None)
            self.assertEqual([c.args[0] for c in output.setOpacity.call_args_list],
                             [1 if flags & step else .35 for step in (1, 2)])
            lines = output.drawLine.call_args_list
            self.assertEqual([lines[i].args[1] for i in [0, 2]], [-2j, 2j])
            for first, second in zip(lines[::2], lines[1::2]):
                self.assertEqual(first.args[1], second.args[0])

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
                             canvas=SimpleNamespace(getpixel=Mock(return_value=pixel)), RigError=ValueError)
            if length == 4:
                self.assertEqual(alpha((0, 0)), 3)
            else:
                with self.assertRaises(ValueError):
                    alpha((0, 0))

    def test_qt_popup_styles_own_both_sides_of_the_contrast(self):
        style = historical("cf0c34ec0af7d3adaa62aa973a44007f7ba91473")
        colors = dict(re.findall(r'^(C_\w+) = "#([0-9A-F]{6})"', style, re.MULTILINE))
        def luminance(name):
            rgb = bytes.fromhex(colors[name])
            linear = [v / 3294.6 if v <= 10 else ((v / 255 + .055) / 1.055) ** 2.4 for v in rgb]
            return sum(v * w for v, w in zip(linear, (.2126, .7152, .0722)))
        for selector in ["QMenu", "QMenu::item:selected"]:
            rule = style.split("\n" + selector + " {{", 1)[1].split("\n}}", 1)[0]
            fields = dict(re.findall(r"(color|background): \{(C_\w+)\};", rule))
            light, dark = sorted(map(luminance, [fields["color"], fields["background"]]), reverse=True)
            self.assertGreaterEqual((light + .05) / (dark + .05), 4.5)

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
