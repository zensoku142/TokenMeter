"""Configuration and visible data contracts for the expanded provider registry."""

from datetime import date, datetime
from decimal import Decimal
from unittest.mock import Mock, patch

import pytest
import requests
from PySide6.QtWidgets import QApplication, QLabel, QLineEdit, QPushButton, QToolButton

from api.providers import PROVIDERS, get_provider
from api.providers.api_balance import MoonshotProvider, OpenRouterProvider
from api.providers.base import Provider, ProviderSummary, QuotaWindow, _decimal, safe_int
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG, FIELD_META, PROVIDER_IDS, SECRET_KEYS
from config.store import public_values, validate_config
from data import history
from data.store import PerProviderData, TokenData
from scripts.claude_statusline import make_snapshot, write_snapshot
from ui.i18n import configure_language
from ui.qt_panel import MainPanel
from ui.qt_settings import SettingsWindow
from ui.qt_theme import configure_theme


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(config_manager, "_config", DEFAULT_CONFIG.copy())
    monkeypatch.setattr(config_manager, "load_config", lambda: config_manager.all_config())
    monkeypatch.setattr(config_manager, "pending_data_dir", lambda: None)
    monkeypatch.setattr(config_manager, "data_dir_migration_error", lambda: "")
    monkeypatch.setattr(history, "DB_PATH", tmp_path / "usage.db")
    monkeypatch.setattr(TokenData, "_provider_snapshots", {})
    monkeypatch.setattr(TokenData, "_last_snapshot", None)
    app = QApplication.instance() or QApplication([])
    configure_language(app, "zh-cn")
    configure_theme(app, "dark")
    return app


@pytest.mark.parametrize("detail_cost", [None, 0, 2])
def test_live_aggregation_does_not_persist_missing_cost_as_token_amount(isolated, detail_cost):
    class TokenOnlyProvider(Provider):
        id = "token-only"
        name = "Token only"
        supports_daily_usage = True
        supports_cost = True

        def is_configured(self):
            return True

        def fetch_payloads(self, _months):
            usages = [{"type": "RESPONSE_TOKEN", "amount": 700}]
            if detail_cost is not None:
                usages.append({"type": "cost_cny", "amount": detail_cost})
            return [{"days": [{"date": "2026-09-07", "data": [{"model": "model", "usage": usages}]}]}], []

    provider = TokenOnlyProvider({})
    TokenData._provider_snapshots["token-only"] = TokenData(
        last_success_at=datetime(2026, 9, 6),
        per_provider=[PerProviderData("token-only", "Token only", today_cost_cny=9, weekly_cost_cny=9)],
    )
    provider.fetch_summary = Mock(return_value=(ProviderSummary(today_cost=Decimal("5")), None))
    data = TokenData._fetch_with_provider(provider, date(2026, 9, 7))
    assert data.status == "ok"
    assert data.today_tokens == 700
    assert data.today_cost_cny == (5 if detail_cost is None else detail_cost)
    assert data.weekly_cost_cny == detail_cost
    assert history.total_cost("token-only") == Decimal(detail_cost or 0)


def test_registry_configuration_and_secret_storage_are_in_sync():
    assert tuple(PROVIDERS) == PROVIDER_IDS
    for provider_id, provider_cls in PROVIDERS.items():
        values = validate_config({"ACTIVE_PROVIDER": provider_id, "BACKGROUND_PROVIDER_IDS": [provider_id]})
        assert values["ACTIVE_PROVIDER"] == provider_id
        for field, meta in provider_cls.credential_fields.items():
            key = provider_cls.credential_key(field)
            assert key in DEFAULT_CONFIG
            if meta.get("secret"):
                assert key in SECRET_KEYS
                assert FIELD_META[key]["secret"]
                assert key not in public_values({key: "synthetic-secret"})


@pytest.mark.parametrize("source", ["antigravity", "gemini"])
@pytest.mark.parametrize("language,theme", [("zh-cn", "dark"), ("en", "light")])
def test_google_quotas_use_standard_subscription_layout_and_all_limits(isolated, source, language, theme):
    provider_id = "antigravity"
    configure_language(isolated, language)
    configure_theme(isolated, theme)
    panel = MainPanel()
    panel.resize(440, panel.height())
    windows = [
        QuotaWindow("gemini-5h", "Gemini · 5 小时额度", 10, window_minutes=300),
        QuotaWindow("gemini-weekly", "Gemini · 周额度", 30, window_minutes=10_080),
        QuotaWindow("3p-5h", "Claude/GPT · 5 小时额度", 40, window_minutes=300),
        QuotaWindow("3p-weekly", "Claude/GPT · 周额度", 100, window_minutes=10_080),
    ] if source == "antigravity" else [
        QuotaWindow(f"cli:{i}", f"Gemini CLI · gemini-{i}-flash-lite-preview", i * 10) for i in range(1, 6)
    ]
    data = TokenData(
        status="ok", last_success_at=datetime.now(), quota_source="interface",
        account_plan="Code Assist Enterprise" if source == "gemini" else "",
        per_provider=[PerProviderData(provider_id, PROVIDERS[provider_id].name)],
        quota_windows=windows,
    )
    panel.update_data(data)
    panel.show()
    isolated.processEvents()
    assert panel.today_card.value.text() == "90%"
    assert all(widget.isVisible() for widget in (
        panel.statistics, panel.account_card, panel.trend_card, panel.activity_card, *panel.quota_rows,
    ))
    assert panel.activity_stack.currentWidget() is panel.activity
    assert panel.body_scroll.horizontalScrollBar().maximum() == 0
    assert panel.all_quotas_button.isVisible()
    panel.all_quotas_button.click()
    isolated.processEvents()
    dialog = panel._quota_details
    assert dialog.isVisible() and len(dialog.progress_bars) == len(windows)
    assert dialog.progress_bars[-1].value() == (100 - windows[-1].used_percent) * 10
    data.quota_windows = windows[:1]
    panel.update_data(data)
    assert len(dialog.progress_bars) == 1
    panel.update_data(TokenData(per_provider=[PerProviderData("codex", "Codex")]))
    assert not dialog.isVisible() and not panel.all_quotas_button.isVisible()
    panel.close()


def test_one_google_entry_keeps_legacy_settings_and_hides_manual_fields(isolated, monkeypatch):
    original = validate_config({
        "ACTIVE_PROVIDER": "gemini_web",
        "BACKGROUND_PROVIDER_IDS": ["gemini", "antigravity", "gemini_web"],
        "GEMINI_PROJECT_ID": "demo-project", "GEMINI_ACCESS_TOKEN": "synthetic",
        "GEMINI_WEB_MAGPIE_USER": "demo-web", "ANTIGRAVITY_MAGPIE_USER": "demo-ag",
    })
    assert original["ACTIVE_PROVIDER"] == "antigravity"
    assert original["BACKGROUND_PROVIDER_IDS"] == ["antigravity"]
    monkeypatch.setattr(config_manager, "_config", original)
    window = SettingsWindow()
    window._autosave_ready = False
    window._save_timer.stop()
    window.open_provider("antigravity")
    window.show()
    isolated.processEvents()
    assert window.provider_combo.findData("gemini") == window.provider_combo.findData("gemini_web") == -1
    assert window.provider_combo.currentText() == "Gemini"
    assert window.test_button.isVisible()
    advanced = window.findChild(QToolButton, "googleAdvanced")
    assert not advanced.isChecked()
    assert not any(field.isVisible() for field in window._provider_widgets.values())
    advanced.click()
    assert all(field.isVisible() for field in window._provider_widgets.values())
    assert window._provider_widgets["PROJECT_ID"].text() == "demo-project"
    window._provider_widgets["ACCESS_TOKEN"].setText("changed")
    advanced.click()
    values = window._values()
    assert values["GEMINI_ACCESS_TOKEN"] == "changed"
    assert values["GEMINI_WEB_MAGPIE_USER"] == "demo-web"
    assert values["ANTIGRAVITY_MAGPIE_USER"] == "demo-ag"
    assert "changed" not in str(public_values(values))
    window.close()


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity", "sNaN"])
def test_shared_numbers_reject_nonfinite_values(value):
    with pytest.raises(ValueError):
        _decimal(value)
    assert safe_int(value) == 0


def test_openrouter_refresh_keeps_key_scope_and_unknown_token_totals(isolated):
    provider = OpenRouterProvider({"OPENROUTER_API_KEY": "synthetic-key"})
    provider._session.get = Mock(return_value=Mock(status_code=200))
    provider._session.get.return_value.json.return_value = {"data": {
        "limit_remaining": 6.25, "usage_daily": 0.1, "usage_monthly": 1.2, "usage": 3.75,
    }}
    try:
        data = TokenData._fetch_with_provider(provider, date.today())
        assert data.status == "ok"
        assert data.balance_cny == 6.25
        assert data.currency == "USD"
        assert data.monthly_usage_tokens is None
        assert data.today_tokens is None
        assert data.total_cost_cny == 3.75
        assert provider._session.get.call_count == 1
        provider._session.get.return_value.json.return_value = {"data": {"limit_remaining": None}}
        provider.reset_refresh_cache()
        TokenData._provider_snapshots.clear()
        TokenData._last_snapshot = None
        incomplete = TokenData._fetch_with_provider(provider, date.today())
        assert incomplete.total_cost_cny is None
    finally:
        provider.close()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_new_provider_settings_keep_secrets_masked_and_explain_support(isolated, theme):
    configure_theme(isolated, theme)
    window = SettingsWindow()
    window._autosave_ready = False
    window._save_timer.stop()
    for provider_id in ("claude", "antigravity"):
        index = window.provider_combo.findData(provider_id)
        assert index >= 0
        window.provider_combo.setCurrentIndex(index)
        assert window.findChild(QLabel, "providerSupportDescription").text()
        assert window.findChild(QPushButton, "providerDashboardButton") is not None
        for field, meta in PROVIDERS[provider_id].credential_fields.items():
            editor = window._provider_widgets[field]
            if meta.get("secret"):
                assert isinstance(editor, QLineEdit)
                assert editor.echoMode() == QLineEdit.EchoMode.Password
    assert set(window.background_provider_checks) == set(PROVIDER_IDS)
    layout = next(iter(window.background_provider_checks.values())).parentWidget().layout()
    assert layout.columnCount() == 3
    assert layout.itemAtPosition(2, 2).widget() is window.background_provider_checks["antigravity"]
    assert "gemini" not in window.background_provider_checks and "gemini_web" not in window.background_provider_checks
    # 表单保存仅需元数据，不能为每个供应商创建未关闭的网络连接池。
    with patch("api.providers.api_balance.build_session", side_effect=AssertionError("session leak")):
        window._values()


@pytest.mark.parametrize("value", ["1e1000", "-1e1000"])
def test_out_of_range_balance_cannot_enter_float_cache(value):
    provider = OpenRouterProvider({"OPENROUTER_API_KEY": "synthetic-key"})
    provider._session.get = Mock(return_value=Mock(status_code=200))
    provider._session.get.return_value.json.return_value = {"data": {"limit_remaining": value}}
    try:
        balance, error = provider.fetch_balance()
        assert balance is None
        assert error.code == "INVALID_RESPONSE"
    finally:
        provider.close()


def test_moonshot_international_cached_amount_keeps_currency_offline(isolated):
    provider = MoonshotProvider({
        "MOONSHOT_API_KEY": "synthetic-key", "MOONSHOT_BASE": "https://api.moonshot.ai/v1",
    })
    provider._session.get = Mock(return_value=Mock(status_code=200))
    provider._session.get.return_value.json.return_value = {
        "code": 0, "status": True, "data": {"available_balance": "12.34"},
    }
    try:
        first = TokenData._fetch_with_provider(provider, date.today())
        assert first.currency == "USD"
        provider.reset_refresh_cache()
        provider._session.get.side_effect = requests.ConnectionError("synthetic")
        offline = TokenData._fetch_with_provider(provider, date.today())
        assert offline.is_stale
        assert offline.balance_cny == 12.34
        assert offline.currency == "USD"
        assert offline.last_success_at == first.last_success_at
    finally:
        provider.close()


def test_claude_snapshot_is_labelled_as_local_with_compact_time(isolated, tmp_path):
    import time

    path = tmp_path / "statusline.json"
    write_snapshot(path, make_snapshot({"rate_limits": {
        "five_hour": {"used_percentage": 25, "resets_at": time.time() + 3600},
        "seven_day": {"used_percentage": 61, "resets_at": time.time() + 86400},
    }}))
    provider = get_provider("claude", {"CLAUDE_STATUSLINE_FILE": str(path)})
    data = TokenData._fetch_with_provider(provider, date.today())
    assert data.quota_source == "local_snapshot"
    assert len(data.quota_metrics[0].value) == 5
    assert "UTC" in data.quota_metrics[0].detail
    panel = MainPanel()
    panel.update_data(data)
    assert "本机快照" in panel.status_text.text()
    assert panel.activity_summary.text() == "平台未提供 Token 明细"
