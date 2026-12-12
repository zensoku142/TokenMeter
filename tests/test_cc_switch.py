import json
import sqlite3
from datetime import datetime
from unittest.mock import Mock

import pytest
from PySide6.QtWidgets import QApplication, QPushButton

from api import cc_switch
from api.providers.codex import CodexProvider
from config import account_profiles as store
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG
from data.store import TokenData

ENABLED_CONFIG = {**DEFAULT_CONFIG, "ACCOUNT_PROFILES_ENABLED": True}


@pytest.fixture
def cc_accounts(tmp_path, monkeypatch):
    path = tmp_path / "cc-switch.db"
    monkeypatch.setattr(cc_switch, "database_path", lambda: path)
    monkeypatch.setattr(config_manager, "CONFIG_DIR", tmp_path / "tokenmeter")
    # CONFIG_PATH is initialized separately; isolate it too so clean CI never reads real user settings.
    monkeypatch.setattr(config_manager, "CONFIG_PATH", tmp_path / "config.json")
    monkeypatch.setattr(config_manager, "LEGACY_CONFIG_PATH", tmp_path / "legacy-config.py")
    monkeypatch.setattr(config_manager, "_config", dict(ENABLED_CONFIG))
    monkeypatch.setattr(cc_switch, "_retry_after", 0)
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE providers (app_type, name, meta, sort_index, created_at)")
        for index, account_id in enumerate(("personal", "work", "personal", "api-key")):
            binding = {"source": "managed_account", "authProvider": "codex_oauth", "accountId": account_id}
            if account_id == "api-key":
                binding["authProvider"] = "api_key"
            db.execute("INSERT INTO providers VALUES (?, ?, ?, ?, ?)",
                       ("codex", account_id, json.dumps({"authBinding": binding}), index, index))
        db.execute("INSERT INTO providers VALUES ('claude', 'Other', '{}', 9, 9)")
    return path


def test_discovery_only_reads_configured_codex_bindings(cc_accounts):
    before = cc_accounts.read_bytes()
    assert cc_switch.codex_accounts() == [
        {"id": "personal", "name": "personal"}, {"id": "work", "name": "work"},
    ]
    assert cc_accounts.read_bytes() == before
    assert cc_switch.account_identity("personal") != cc_switch.account_identity("work")
    assert cc_switch.account_identity("missing") == ""


def test_no_configuration_does_not_create_database_or_launch_cc(tmp_path, monkeypatch):
    path = tmp_path / "missing.db"
    monkeypatch.setattr(cc_switch, "database_path", lambda: path)
    launch = Mock()
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    assert cc_switch.codex_accounts() == []
    with pytest.raises(RuntimeError, match="CC_SWITCH_NOT_CONFIGURED"):
        cc_switch.connect()
    assert not path.exists()
    launch.assert_not_called()


@pytest.mark.parametrize("saved, expected", [
    ({"CODEX_HOME": "C:/existing"}, False),
    ({"ACCOUNT_PROFILES_ENABLED": False}, False),
    ({"ACCOUNT_PROFILES_ENABLED": True}, True),
])
def test_profile_setting_defaults_off_and_preserves_saved_choice(cc_accounts, monkeypatch, saved, expected):
    config_manager.CONFIG_PATH.write_text(json.dumps(saved), encoding="utf-8")
    monkeypatch.setattr(config_manager, "_read_credential", lambda _key: "")
    assert config_manager.load_config()["ACCOUNT_PROFILES_ENABLED"] is expected
    assert cc_switch.is_enabled() is expected


def test_missing_runtime_profile_setting_keeps_connections_off(cc_accounts, monkeypatch):
    monkeypatch.setattr(config_manager, "_config", {})
    manual = store.save_profile("codex", "Manual", {"HOME": "C:/manual"})
    discover = Mock(wraps=cc_switch.codex_accounts)
    monkeypatch.setattr(cc_switch, "codex_accounts", discover)
    assert not store.is_profile_enabled(manual)
    assert not cc_switch.is_enabled()
    assert store.import_cc_switch_profiles() == 0
    discover.assert_not_called()


def test_fresh_profile_setting_stays_off_until_enabled_in_settings(cc_accounts, monkeypatch):
    from ui.qt_settings import SettingsWindow

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", dict(DEFAULT_CONFIG))
    monkeypatch.setattr(config_manager, "_read_credential", lambda _key: "")
    monkeypatch.setattr(config_manager, "_write_credential", lambda _key, _value: None)
    monkeypatch.setattr("ui.qt_settings.sync_autostart", Mock())
    config_manager.CONFIG_DIR.mkdir()
    loaded = config_manager.load_config()
    assert loaded["ACCOUNT_PROFILES_ENABLED"] is False
    assert json.loads(config_manager.CONFIG_PATH.read_text(encoding="utf-8"))["ACCOUNT_PROFILES_ENABLED"] is False
    manual = store.save_profile("codex", "Manual", {"HOME": "C:/manual"})
    discover = Mock(wraps=cc_switch.codex_accounts)
    monkeypatch.setattr(cc_switch, "codex_accounts", discover)

    window = SettingsWindow()
    window.open_account_profiles()
    assert not window.account_profiles_check.isChecked()
    assert not window.cc_switch_check.isEnabled()
    assert not window.account_profiles_page.isEnabled()
    assert store.load_profiles() == [manual]
    assert store.load_profiles(enabled_only=True) == []
    discover.assert_not_called()

    window.account_profiles_check.click()
    window.flush_pending_saves()
    assert window.account_profiles_page.isEnabled()
    assert len(store.load_profiles(enabled_only=True)) == 3
    assert config_manager.load_config()["ACCOUNT_PROFILES_ENABLED"] is True
    reopened = SettingsWindow()
    assert reopened.account_profiles_check.isChecked()
    window._autosave_ready = reopened._autosave_ready = False
    app.processEvents()


def test_profile_import_is_idempotent_and_preserves_default_connection(cc_accounts, monkeypatch):
    monkeypatch.setattr(config_manager, "_config", {**ENABLED_CONFIG, "CODEX_HOME": "default-home"})
    assert store.import_cc_switch_profiles() == 2
    profiles = store.load_profiles()
    first, second = profiles
    assert store.import_cc_switch_profiles() == 0
    assert first["fields"] == {"CC_SWITCH_ACCOUNT_ID": "personal"}
    assert store.profile_config(first)["CODEX_CC_SWITCH_ACCOUNT_ID"] == "personal"
    assert store.profile_config(first)["CODEX_HOME"] == ""
    assert TokenData.account_key_for_config(store.profile_config(first)) != TokenData.account_key_for_config(store.profile_config(second))
    before = cc_accounts.read_bytes()
    store.delete_profile(first["id"])
    assert cc_accounts.read_bytes() == before
    assert config_manager.get("CODEX_HOME") == "default-home"
    assert "token" not in json.dumps(store.load_profiles()).lower()


@pytest.mark.parametrize("key", ["ACCOUNT_PROFILES_ENABLED", "CC_SWITCH_ENABLED"])
def test_disabled_cc_preserves_profiles_without_importing_or_connecting(cc_accounts, monkeypatch, key):
    monkeypatch.setattr(config_manager, "_config", dict(ENABLED_CONFIG))
    store.import_cc_switch_profiles()
    profiles = store.load_profiles()
    manual = store.save_profile("codex", "Manual", {"HOME": "C:/manual"})
    config_manager._config[key] = False
    discover = Mock(wraps=cc_switch.codex_accounts)
    endpoint = Mock()
    launch = Mock()
    monkeypatch.setattr(cc_switch, "codex_accounts", discover)
    monkeypatch.setattr(cc_switch, "_endpoint", endpoint)
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    assert store.import_cc_switch_profiles() == 0
    discover.assert_not_called()
    assert store.load_profiles(enabled_only=True) == ([manual] if key == "CC_SWITCH_ENABLED" else [])
    assert store.load_profiles() == profiles + [manual]
    with pytest.raises(RuntimeError, match="CC_SWITCH_DISABLED"):
        cc_switch.connect()
    endpoint.assert_not_called()
    launch.assert_not_called()
    config_manager._config[key] = True
    assert store.import_cc_switch_profiles() == 0
    assert store.load_profiles(enabled_only=True) == profiles + [manual]


@pytest.mark.parametrize("key", [None, "ACCOUNT_PROFILES_ENABLED", "CC_SWITCH_ENABLED"])
def test_disabled_cc_does_not_start_background_work_on_launch(cc_accounts, monkeypatch, key):
    from ui.qt_update import AppUpdateController
    from ui.qt_widget import FloatingWidget

    app = QApplication.instance() or QApplication([])
    values = {**ENABLED_CONFIG, key: False} if key else dict(DEFAULT_CONFIG)
    monkeypatch.setattr(config_manager, "_config", values)
    monkeypatch.setattr(FloatingWidget, "refresh", Mock())
    monkeypatch.setattr(FloatingWidget, "_sync_codex_reset_news", lambda self: None)
    monkeypatch.setattr(AppUpdateController, "schedule_startup_check", lambda self: None)
    discover = Mock(wraps=cc_switch.codex_accounts)
    monkeypatch.setattr(cc_switch, "codex_accounts", discover)
    launch = Mock()
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    pool = Mock()
    monkeypatch.setattr("ui.qt_widget.QThreadPool.globalInstance", lambda: pool)
    widget = FloatingWidget()
    try:
        widget._periodic_background_refresh()
        assert store.load_profiles() == []
        assert widget._vpet_profile_in_flight == {}
        pool.start.assert_not_called()
        discover.assert_not_called()
        launch.assert_not_called()
    finally:
        widget._closed = True
        widget.deleteLater()
        app.processEvents()


@pytest.mark.parametrize("key", ["ACCOUNT_PROFILES_ENABLED", "CC_SWITCH_ENABLED"])
def test_disabling_cc_drops_queued_work_and_late_results(cc_accounts, monkeypatch, key):
    from ui.account_profiles import AccountProfilesPage
    from ui.qt_update import AppUpdateController
    from ui.qt_widget import FloatingWidget

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", dict(ENABLED_CONFIG))
    monkeypatch.setattr(FloatingWidget, "refresh", Mock())
    monkeypatch.setattr(FloatingWidget, "_sync_codex_reset_news", lambda self: None)
    monkeypatch.setattr(AppUpdateController, "schedule_startup_check", lambda self: None)
    tasks = []
    pool = Mock()
    pool.start.side_effect = tasks.append
    monkeypatch.setattr("ui.qt_widget.QThreadPool.globalInstance", lambda: pool)
    fetch = Mock()
    monkeypatch.setattr("ui.qt_widget._fetch_tokens_safely", fetch)
    widget = FloatingWidget()
    try:
        page = AccountProfilesPage(monitor=widget)
        profiles = store.load_profiles()
        assert len(tasks) == 2 and len(page.cards) == 2
        config_manager._config[key] = False
        page.reload_profiles()
        widget._on_vpet_profiles_changed()
        for task in tasks:
            task.run()
        app.processEvents()
        fetch.assert_not_called()
        # 已实际发出的请求也可能迟到；关闭的账号不能重新进入缓存或展示列表。
        first = profiles[0]
        widget._accept_profile_result(first["id"], first["revision"], TokenData(
            account_key=TokenData.account_key_for_config(store.profile_config(first)), last_success_at=datetime.now()))
        assert not widget._vpet_profile_results and not widget._vpet_profiles
        assert not widget._vpet_profile_in_flight and not page.cards
        assert not any(source["id"].startswith("profile:") for source in widget._vpet_source_options)
        config_manager._config[key] = True
        widget._on_vpet_profiles_changed()
        page.reload_profiles()
        assert len(tasks) == 4 and len(page.cards) == 2
        assert store.load_profiles() == profiles
    finally:
        widget._closed = True
        widget.deleteLater()
        app.processEvents()


def test_settings_switches_persist_and_restore_profile_selections(cc_accounts, monkeypatch):
    from ui.qt_settings import SettingsWindow

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", dict(ENABLED_CONFIG))
    monkeypatch.setattr(config_manager, "_read_credential", lambda _key: "")
    monkeypatch.setattr(config_manager, "_write_credential", lambda _key, _value: None)
    monkeypatch.setattr("ui.qt_settings.sync_autostart", Mock())
    config_manager.CONFIG_DIR.mkdir()
    monkeypatch.setattr(config_manager, "CONFIG_PATH", config_manager.CONFIG_DIR / "config.json")
    store.import_cc_switch_profiles()
    manual = store.save_profile("codex", "Manual", {"HOME": "C:/manual"})
    profiles = store.load_profiles()
    selected = [profile["id"] for profile in profiles]
    config_manager.save_config({"BACKGROUND_PROFILE_IDS": selected, "CODEX_HOME": "C:/default"})
    window = SettingsWindow()
    window.open_account_profiles()
    window.cc_switch_check.click()
    window.flush_pending_saves()
    assert not config_manager.get("CC_SWITCH_ENABLED")
    assert set(window.account_profiles_page.cards) == {manual["id"]}
    assert not window.ring_profile_checks[profiles[0]["id"]].isEnabled()
    assert window.ring_profile_checks[manual["id"]].isEnabled()
    window.account_profiles_check.click()
    window.flush_pending_saves()
    assert not window.cc_switch_check.isEnabled()
    assert not window.account_profiles_page.cards
    assert not window.account_profiles_page.isEnabled()
    saved = json.loads(config_manager.CONFIG_PATH.read_text(encoding="utf-8"))
    assert saved["CC_SWITCH_ENABLED"] is saved["ACCOUNT_PROFILES_ENABLED"] is False
    assert saved["BACKGROUND_PROFILE_IDS"] == selected
    reopened = SettingsWindow()
    reopened.open_account_profiles()
    assert not reopened.account_profiles_check.isChecked()
    assert not reopened.cc_switch_check.isChecked()
    reopened.account_profiles_check.click()
    reopened.flush_pending_saves()
    assert set(reopened.account_profiles_page.cards) == {manual["id"]}
    reopened.cc_switch_check.click()
    reopened.flush_pending_saves()
    assert set(reopened.account_profiles_page.cards) == set(selected)
    assert store.load_profiles() == profiles
    assert config_manager.get("BACKGROUND_PROFILE_IDS") == selected
    assert config_manager.get("CODEX_HOME") == "C:/default"
    window._autosave_ready = reopened._autosave_ready = False
    app.processEvents()


@pytest.mark.parametrize("url,ws,title", [
    ("https://example.com", "ws://127.0.0.1:9222/x", "CC Switch"),
    ("http://tauri.localhost", "ws://example.com:9222/x", "CC Switch"),
    ("http://tauri.localhost", "ws://127.0.0.1:9223/x", "CC Switch"),
    ("http://tauri.localhost", "ws://127.0.0.1:9222/x", "Other app"),
])
def test_bridge_rejects_unrelated_or_remote_targets(monkeypatch, url, ws, title):
    monkeypatch.setattr(cc_switch, "_http_json", lambda *args: [
        {"type": "page", "title": title, "url": url, "webSocketDebuggerUrl": ws},
    ])
    with pytest.raises(RuntimeError, match="CC_SWITCH_NOT_CONNECTED"):
        cc_switch._endpoint(9222)


def test_connect_attaches_to_existing_bridge_without_restarting_cc(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "_saved_port", lambda: 9222)
    monkeypatch.setattr(cc_switch, "_endpoint", lambda port: "ws://127.0.0.1:9222/page")
    launch = Mock()
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    cc_switch.connect()
    launch.assert_not_called()


def test_bridge_accepts_observed_legacy_cc_window_title(monkeypatch):
    monkeypatch.setattr(cc_switch, "_http_json", lambda *args: [
        {"type": "page", "title": "Claude Code 供应商切换器", "url": "http://tauri.localhost/",
         "webSocketDebuggerUrl": "ws://127.0.0.1:9222/page"},
    ])
    assert cc_switch._endpoint(9222) == "ws://127.0.0.1:9222/page"


def test_running_non_bridge_cc_is_not_relaunched(cc_accounts, monkeypatch):
    endpoint = Mock(side_effect=OSError())
    monkeypatch.setattr(cc_switch, "_endpoint", endpoint)
    monkeypatch.setattr(cc_switch, "_CDP_PORT_RANGE", range(9222, 9224))
    monkeypatch.setattr(cc_switch, "_executable", lambda: "C:/CC Switch/cc-switch.exe")
    monkeypatch.setattr(cc_switch.cc_switch_windows, "is_running", lambda _: True)
    launch = Mock()
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    with pytest.raises(RuntimeError, match="CC_SWITCH_RESTART_REQUIRED"):
        cc_switch.connect()
    # 重新运行 CC 会触发其单实例回调，让已隐藏的窗口重新弹出。
    launch.assert_not_called()
    with pytest.raises(RuntimeError, match="CC_SWITCH_RESTART_REQUIRED"):
        cc_switch.connect()
    launch.assert_not_called()


def test_cc_single_instance_race_still_requires_restart(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "_endpoint", Mock(side_effect=OSError()))
    monkeypatch.setattr(cc_switch, "_CDP_PORT_RANGE", range(9222, 9224))
    monkeypatch.setattr(cc_switch, "_executable", lambda: "C:/CC Switch/cc-switch.exe")
    monkeypatch.setattr(cc_switch.cc_switch_windows, "is_running", lambda _: False)
    monkeypatch.setattr(cc_switch, "pick_free_cdp_port", lambda: 9222)
    monkeypatch.setattr(cc_switch, "_silent_startup_enabled", lambda: True)
    process = Mock()
    process.poll.return_value = 0
    launch = Mock(return_value=process)
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)

    # 检查进程后若 CC 恰好被用户打开，单实例子进程退出时仍使用原有错误和退避。
    with pytest.raises(RuntimeError, match="CC_SWITCH_RESTART_REQUIRED"):
        cc_switch.connect()
    with pytest.raises(RuntimeError, match="CC_SWITCH_RESTART_REQUIRED"):
        cc_switch.connect()
    launch.assert_called_once()
    process.terminate.assert_not_called()
    process.kill.assert_not_called()


@pytest.mark.parametrize("content,expected", [
    ('{"silentStartup": true}', True),
    ('{"silentStartup": false}', False),
    ('{"silentStartup": "true"}', False),
    ("invalid", False),
])
def test_cc_silent_startup_setting_is_read_without_modification(cc_accounts, content, expected):
    settings = cc_accounts.parent / "settings.json"
    settings.write_text(content, encoding="utf-8")
    assert cc_switch._silent_startup_enabled() is expected
    assert settings.read_text(encoding="utf-8") == content


def test_quota_request_delegates_refresh_to_cc_and_cleans_up_job(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "_endpoint", lambda port: "ws://127.0.0.1:9222/page")
    connection = Mock()
    quota = {"success": True, "tiers": [{"name": "seven_day", "utilization": 93}]}
    connection.call.side_effect = [{}, {"result": {"value": {"done": True, "quota": quota}}}, {}]
    monkeypatch.setattr(cc_switch, "_CdpConnection", lambda endpoint: connection)
    assert cc_switch.fetch_codex_quota("work") == quota
    start = connection.call.call_args_list[0].args[1]["expression"]
    assert "get_codex_oauth_quota" in start and 'accountId:"work"' in start
    assert "access_token" not in start and "refresh_token" not in start
    assert "delete globalThis[" in connection.call.call_args_list[-1].args[1]["expression"]
    connection.close.assert_called_once()


def test_bridge_rejection_does_not_expose_cc_error_text(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "_endpoint", lambda port: "ws://127.0.0.1:9222/page")
    connection = Mock()
    connection.call.side_effect = [{}, {"result": {"value": {"done": True, "failed": True}}}, {}]
    monkeypatch.setattr(cc_switch, "_CdpConnection", lambda endpoint: connection)
    with pytest.raises(RuntimeError, match="^CC_SWITCH_QUERY_FAILED$"):
        cc_switch.fetch_codex_quota("personal")
    connection.close.assert_called_once()


def test_codex_cc_path_never_reads_default_cli_or_shared_logs(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "fetch_codex_quota", lambda account_id: {
        "success": True, "credentialStatus": "valid", "tiers": [
            {"name": "five_hour", "utilization": 23, "resetsAt": None},
            {"name": "seven_day", "utilization": 93, "resetsAt": "2026-11-03T12:00:00Z"},
        ], "creditsBalance": 7,
    })
    provider = CodexProvider({"CODEX_CC_SWITCH_ACCOUNT_ID": "personal"})
    provider._credentials = Mock(side_effect=AssertionError("must not use default auth"))
    provider._local_activity = Mock(side_effect=AssertionError("must not scan shared logs"))
    try:
        assert provider.is_configured()
        assert provider.local_usage_scope == ""
        assert provider.exact_minute_usage() is None
        quota, error = provider.fetch_quota()
        assert error is None
        assert [window.used_percent for window in quota.windows] == [23, 93]
        assert [window.window_minutes for window in quota.windows] == [300, 10080]
        assert quota.windows[1].resets_at.utcoffset().total_seconds() == 0
        assert not quota.activity and not quota.weekly_activity
    finally:
        provider.close()


@pytest.mark.parametrize("status, expected", [("refresh_pending", "SERVER_ERROR"), ("expired", "AUTH_EXPIRED")])
def test_cc_switch_pending_renewal_does_not_request_sign_in(cc_accounts, monkeypatch, status, expected):
    monkeypatch.setattr(cc_switch, "fetch_codex_quota", lambda account_id: {
        "success": False, "credentialStatus": status,
    })
    provider = CodexProvider({"CODEX_CC_SWITCH_ACCOUNT_ID": "personal"})
    try:
        quota, error = provider.fetch_quota()
        assert quota is None and error.code == expected
    finally:
        provider.close()


@pytest.mark.parametrize("used", [True, -1, 101, float("nan"), "23"])
def test_invalid_cc_quota_is_not_reported_as_remaining_allowance(cc_accounts, monkeypatch, used):
    monkeypatch.setattr(cc_switch, "fetch_codex_quota", lambda _: {
        "success": True, "tiers": [{"name": "seven_day", "utilization": used}],
    })
    provider = CodexProvider({"CODEX_CC_SWITCH_ACCOUNT_ID": "personal"})
    try:
        quota, error = provider.fetch_quota()
        assert quota is None and error.code == "INVALID_RESPONSE"
    finally:
        provider.close()


def test_missing_cc_account_does_not_fall_back_to_cli(cc_accounts):
    provider = CodexProvider({"CODEX_CC_SWITCH_ACCOUNT_ID": "missing"})
    provider._credentials = Mock(side_effect=AssertionError("must not use default auth"))
    try:
        assert not provider.is_configured()
        assert not provider.snapshot_identity()
        quota, error = provider.fetch_quota()
        assert quota is None and error.code == "NOT_CONFIGURED"
    finally:
        provider.close()


def test_profiles_ui_hides_cc_when_unconfigured_and_refreshes_without_editor(cc_accounts, monkeypatch):
    from ui import account_profiles

    app = QApplication.instance() or QApplication([])
    normal = store.save_profile("codex", "CLI", {"HOME": "C:/isolated"})
    page = account_profiles.AccountProfilesPage()
    # 页面加载直接发现 CC 账号，不再要求先点击连接按钮或手动导入。
    profile = next(p for p in store.load_profiles() if p["fields"].get("CC_SWITCH_ACCOUNT_ID"))
    assert len(page.profiles) == 3
    assert all(button.text() != "连接 CC Switch" for button in page.findChildren(QPushButton))
    editor = Mock(side_effect=AssertionError("CC account must not open an editor"))
    monkeypatch.setattr(account_profiles, "ProfileEditor", editor)
    tasks = []
    pool = Mock()
    pool.start.side_effect = tasks.append
    monkeypatch.setattr(account_profiles.QThreadPool, "globalInstance", lambda: pool)
    button = page.cards[profile["id"]].findChild(QPushButton, "overviewConnection")
    assert button.text() == "刷新"
    assert page.cards[normal["id"]].findChild(QPushButton, "overviewConnection").text() == "账户连接"
    page._due[profile["id"]] = float("inf")
    button.click()
    assert len(tasks) == 1 and tasks[0].profile_id == profile["id"]
    assert not button.isEnabled()
    button.click()
    assert len(tasks) == 1
    editor.assert_not_called()
    monkeypatch.setattr(cc_switch, "codex_accounts", lambda: [])
    page.reload_profiles()
    app.processEvents()


def test_missing_port_record_recovers_existing_cc_bridge_without_launch(cc_accounts, monkeypatch):
    def endpoint(port, **_kwargs):
        if port != 9223:
            raise OSError
        return "ws://127.0.0.1:9223/page"

    monkeypatch.setattr(cc_switch, "_endpoint", endpoint)
    monkeypatch.setattr(cc_switch, "_CDP_PORT_RANGE", range(9222, 9225))
    launch = Mock()
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    assert cc_switch._saved_port() == 0
    cc_switch.connect()
    assert cc_switch._saved_port() == 9223
    # 新的采集进程只靠保存的端口即可恢复，不依赖上一轮的内存状态。
    cc_switch.connect()
    launch.assert_not_called()


def test_first_fetch_automatically_starts_cc_when_no_bridge_exists(cc_accounts, monkeypatch):
    monkeypatch.setattr(cc_switch, "_CDP_PORT_RANGE", range(9222, 9224))
    monkeypatch.setattr(cc_switch, "_executable", lambda: "C:/CC Switch/cc-switch.exe")
    monkeypatch.setattr(cc_switch.cc_switch_windows, "is_running", lambda _: False)
    monkeypatch.setattr(cc_switch, "pick_free_cdp_port", lambda: 9222)
    process = Mock()
    launch = Mock(return_value=process)
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)
    worker = Mock()
    monkeypatch.setattr(cc_switch.threading, "Thread", worker)

    def endpoint(port, **kwargs):
        if not launch.called:
            raise OSError
        return "ws://127.0.0.1:9222/page"

    monkeypatch.setattr(cc_switch, "_endpoint", endpoint)
    connection = Mock()
    connection.call.side_effect = [{}, {"result": {"value": {
        "done": True, "quota": {"success": True, "tiers": []},
    }}}, {}]
    monkeypatch.setattr(cc_switch, "_CdpConnection", lambda endpoint: connection)
    assert cc_switch.fetch_codex_quota("work")["success"]
    assert launch.call_count == 1
    assert cc_switch._saved_port() == 9222
    assert "127.0.0.1" in launch.call_args.kwargs["env"]["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"]
    if cc_switch.os.name == "nt":
        assert worker.call_args.kwargs["args"] == (process,)
        worker.return_value.start.assert_called_once()


def test_cc_configured_for_silent_startup_needs_no_window_intervention(cc_accounts, monkeypatch):
    (cc_accounts.parent / "settings.json").write_text('{"silentStartup": true}', encoding="utf-8")
    monkeypatch.setattr(cc_switch, "_CDP_PORT_RANGE", range(9222, 9223))
    monkeypatch.setattr(cc_switch, "_executable", lambda: "C:/CC Switch/cc-switch.exe")
    monkeypatch.setattr(cc_switch.cc_switch_windows, "is_running", lambda _: False)
    monkeypatch.setattr(cc_switch, "pick_free_cdp_port", lambda: 9222)
    launch = Mock(return_value=Mock())
    monkeypatch.setattr(cc_switch.subprocess, "Popen", launch)

    def endpoint(port, **_kwargs):
        if not launch.called:
            raise OSError
        return "ws://127.0.0.1:9222/page"

    monkeypatch.setattr(cc_switch, "_endpoint", endpoint)
    worker = Mock()
    monkeypatch.setattr(cc_switch.threading, "Thread", worker)

    cc_switch.connect()

    launch.assert_called_once()
    worker.assert_not_called()


def test_bridge_disconnect_preserves_last_successful_quota_across_restart(cc_accounts, monkeypatch):
    quota = {"success": True, "tiers": [{"name": "seven_day", "utilization": 84}]}
    fetch = Mock(return_value=quota)
    monkeypatch.setattr(cc_switch, "fetch_codex_quota", fetch)
    config = {"ACTIVE_PROVIDER": "codex", "CODEX_CC_SWITCH_ACCOUNT_ID": "personal",
              "_ACCOUNT_PROFILE_ID": "profile"}
    default = TokenData(account_key="default-account")
    monkeypatch.setattr(TokenData, "_provider_snapshots", {"codex": default})
    first = TokenData.fetch(config=config, lightweight=True, include_minute_history=False)
    assert first.status == "ok" and first.quota_windows[0].used_percent == 84
    restored = TokenData.persisted_snapshot(config)
    assert restored is not None and restored.account_key == first.account_key
    assert TokenData._provider_snapshots["codex"] is default
    fetch.side_effect = RuntimeError("CC_SWITCH_NOT_CONNECTED")
    stale = TokenData.fetch(config=config, lightweight=True, include_minute_history=False)
    assert stale.refresh_error_codes == ("NETWORK_ERROR",)
    assert stale.quota_windows[0].used_percent == 84
    assert stale.is_stale and stale.quota_source == "cache"
    assert stale.last_success_at == first.last_success_at


def test_cc_accounts_refresh_before_panel_creation_and_continue_while_page_hidden(cc_accounts, monkeypatch):
    from api.providers.base import QuotaWindow
    from ui.qt_settings import SettingsWindow
    from ui.qt_update import AppUpdateController
    from ui.qt_widget import FloatingWidget

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", {**ENABLED_CONFIG, "FLOATING_STYLE": "ball", "VPET_ENABLED": False})
    # 设置页会重新读取配置；模拟已明确启用多账户的用户。
    config_manager.CONFIG_PATH.write_text('{"ACCOUNT_PROFILES_ENABLED": true}', encoding="utf-8")
    monkeypatch.setattr(FloatingWidget, "refresh", Mock())
    monkeypatch.setattr(FloatingWidget, "_sync_codex_reset_news", lambda self: None)
    monkeypatch.setattr(AppUpdateController, "schedule_startup_check", lambda self: None)
    tasks = []
    pool = Mock()
    pool.start.side_effect = tasks.append
    monkeypatch.setattr("ui.qt_widget.QThreadPool.globalInstance", lambda: pool)
    widget = FloatingWidget()
    try:
        profiles = store.load_profiles()
        assert widget.panel is None and widget._settings_window is None
        assert len(profiles) == len(tasks) == 2
        assert widget._background_refresh_timer.isActive()
        assert widget._background_refresh_timer.interval() == 60_000
        widget._periodic_background_refresh()
        assert len(tasks) == 2
        for index, profile in enumerate(profiles):
            result = TokenData(status="ok", last_success_at=datetime.now(),
                               account_key=TokenData.account_key_for_config(store.profile_config(profile)),
                               quota_windows=[QuotaWindow("week", "每周额度", 84 + index * 10)])
            widget._finish_vpet_profile(profile["id"], profile["revision"], result)
        window = SettingsWindow(profile_monitor=widget)
        widget._settings_window = window
        assert window.account_profiles_page is None
        window.open_account_profiles()
        page = window.account_profiles_page
        assert len(page.results) == 2
        assert [page.results[p["id"]].quota_windows[0].used_percent for p in profiles] == [84, 94]
        page.refresh_profiles()
        assert len(tasks) == 2 and not page._queue
        assert not page.isVisible()
        widget._vpet_profile_due = {}
        widget._periodic_background_refresh()
        assert len(tasks) == 4
        # 面板隐藏后仍更新同一份结果；重开页面不会重新排一批请求。
        updated = TokenData(status="ok", last_success_at=datetime.now(),
                            account_key=page.results[profiles[0]["id"]].account_key,
                            quota_windows=[QuotaWindow("week", "每周额度", 95)])
        widget._finish_vpet_profile(profiles[0]["id"], profiles[0]["revision"], updated)
        assert page.results[profiles[0]["id"]] is updated
        page.reload_profiles()
        assert len(tasks) == 4
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()
        app.processEvents()


def test_cc_background_restores_account_cache_before_first_network_result(cc_accounts, monkeypatch):
    from api.providers.base import QuotaWindow
    from ui.account_profiles import AccountProfilesPage
    from ui.qt_update import AppUpdateController
    from ui.qt_widget import FloatingWidget

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", {**ENABLED_CONFIG, "FLOATING_STYLE": "ball", "VPET_ENABLED": False})
    monkeypatch.setattr(FloatingWidget, "refresh", Mock())
    monkeypatch.setattr(FloatingWidget, "_sync_codex_reset_news", lambda self: None)
    monkeypatch.setattr(AppUpdateController, "schedule_startup_check", lambda self: None)
    monkeypatch.setattr("ui.qt_widget.QThreadPool.globalInstance", Mock(return_value=Mock()))

    def cached(config):
        if config.get("CODEX_CC_SWITCH_ACCOUNT_ID"):
            return TokenData(status="ok", is_stale=True, quota_source="cache",
                             last_success_at=datetime.now(),
                             account_key=TokenData.account_key_for_config(config),
                             quota_windows=[QuotaWindow("week", "每周额度", 90)])

    monkeypatch.setattr(TokenData, "persisted_snapshot", cached)
    widget = FloatingWidget()
    try:
        page = AccountProfilesPage(monitor=widget)
        assert len(page.results) == 2
        assert len(widget._vpet_profile_in_flight) == 2
        assert all(result.quota_source == "cache" for result in page.results.values())
        profiles = store.load_profiles()
        profiles[0]["revision"] = "a" * 32
        store._write_profiles(profiles)
        page.reload_profiles()
        assert profiles[0]["id"] not in page.results
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()
        app.processEvents()


def test_background_profile_results_arrive_through_real_thread_pool(cc_accounts, monkeypatch, qtbot):
    from PySide6.QtCore import QThread

    from api.providers.base import QuotaWindow
    from ui.qt_update import AppUpdateController
    from ui.qt_widget import FloatingWidget

    app = QApplication.instance() or QApplication([])
    monkeypatch.setattr(config_manager, "_config", {**ENABLED_CONFIG, "FLOATING_STYLE": "ball", "VPET_ENABLED": False})
    monkeypatch.setattr(FloatingWidget, "refresh", Mock())
    monkeypatch.setattr(FloatingWidget, "_sync_codex_reset_news", lambda self: None)
    monkeypatch.setattr(AppUpdateController, "schedule_startup_check", lambda self: None)

    def fetch(config, lightweight=False):
        return TokenData(status="ok", last_success_at=datetime.now(),
                         account_key=TokenData.account_key_for_config(config),
                         quota_windows=[QuotaWindow("week", "每周额度", 84)])

    monkeypatch.setattr("ui.qt_widget._fetch_tokens_safely", fetch)
    threads = []
    accept = FloatingWidget._accept_profile_result

    def accepted(self, *args):
        threads.append(QThread.currentThread())
        accept(self, *args)

    monkeypatch.setattr(FloatingWidget, "_accept_profile_result", accepted)
    widget = FloatingWidget()
    try:
        qtbot.waitUntil(lambda: not widget._vpet_profile_in_flight, timeout=5000)
        assert widget.panel is None and widget._settings_window is None
        assert len(widget._vpet_profile_results) == 2
        assert len(threads) == 2 and all(thread == app.thread() for thread in threads)
    finally:
        widget._closed = True
        widget.hide()
        widget.deleteLater()
        app.processEvents()
