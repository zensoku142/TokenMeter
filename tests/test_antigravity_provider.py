"""Antigravity CLI usage and statusline snapshots without exposing CLI context."""

import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import Mock

import pytest

from api import antigravity_desktop
from api.providers import configured_provider_ids
from api.providers.antigravity import AntigravityProvider
from api.providers.base import QuotaWindow
from config.store import validate_config
from data.store import TokenData
from scripts.antigravity_statusline import make_snapshot, write_snapshot
from ui.formatting import compact_quota_windows


def usage_response():
    return {"status": "SUCCESS", "command": {"name": "usage", "data": {"groups": [
        {"name": "Claude and GPT models", "buckets": [
            {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 0.15},
            {"id": "3p-5h", "window": "5h", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"},
        ]},
        {"name": "Gemini Models", "buckets": [
            {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.6},
            {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0, "reset_time": "2099-02-02T00:00:00Z"},
        ]},
    ]}}, "response": "PRIVATE-CLI-OUTPUT"}


@pytest.fixture
def agy(tmp_path, monkeypatch):
    binary = tmp_path / "CLI with spaces" / "agy.exe"
    binary.parent.mkdir()
    binary.touch()
    monkeypatch.setattr("api.providers.antigravity.get_exec_path", lambda: [str(binary.parent)])
    runner = Mock(side_effect=[
        subprocess.CompletedProcess([], 0, stdout=b"Antigravity CLI v1.5.22\n"),
        subprocess.CompletedProcess([], 0, stdout=json.dumps(usage_response()).encode()),
    ])
    monkeypatch.setattr(subprocess, "run", runner)
    return runner


def test_one_google_connection_fetches_both_families_without_login_file(agy):
    config = validate_config({"ACTIVE_PROVIDER": "antigravity"})
    assert "antigravity" in configured_provider_ids(config)
    agy.assert_not_called()
    data = TokenData.fetch(config=config)
    assert data.status == "ok" and not data.account_key
    assert [call.args[0][1:] for call in agy.call_args_list] == [["--version"], ["usage", "--json"]]
    for call in agy.call_args_list:
        assert Path(call.args[0][0]).is_absolute()
        assert call.kwargs["timeout"] and call.kwargs["stdin"] == subprocess.DEVNULL
        assert not call.kwargs.get("shell")
    assert [w.id for w in data.quota_windows] == ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"]
    assert [w.used_percent for w in data.quota_windows] == [100, 40, 0, 85]
    assert data.quota_windows[0].resets_at == datetime(2099, 2, 2, tzinfo=timezone.utc)
    assert data.quota_windows[2].resets_at is None
    assert "PRIVATE" not in repr(data)
    assert TokenData.persisted_snapshot(config) is None
    assert TokenData.cached_snapshot("antigravity", "") is None
    assert compact_quota_windows("antigravity", data.quota_windows) == tuple(data.quota_windows[:2])
    # 两个模型组独立限流，不能把别组的周额度配给 Gemini。
    assert compact_quota_windows("antigravity", data.quota_windows[::3])[1] is None
    agy.side_effect = [subprocess.CompletedProcess([], 0, stdout=json.dumps(usage_response()).encode())]
    assert TokenData.fetch(config=config).status == "ok"
    assert agy.call_count == 3 and agy.call_args.args[0][1:] == ["usage", "--json"]


def test_explicit_snapshot_and_disabled_connection_never_run_cli(agy, provider):
    save(provider)
    assert provider.fetch_quota()[0].source == "local_snapshot"
    assert "antigravity" not in configured_provider_ids({"DISABLED_PROVIDER_IDS": ["antigravity"]})
    agy.assert_not_called()


@pytest.fixture
def desktop(monkeypatch):
    folder = Path.home() / ".gemini" / "antigravity" / "daemon"
    folder.mkdir(parents=True)
    hub = {"pid": 1234, "httpPort": 61234, "csrfToken": "synthetic-handshake"}
    (folder / "hub_live.json").write_text(json.dumps(hub))
    (folder / "hub_old.json").write_text(json.dumps(dict(hub, pid=999)))
    (folder / "hub_broken.json").write_text("{")
    monkeypatch.setattr(antigravity_desktop, "_desktop_process", lambda pid: pid == 1234)
    monkeypatch.setattr(antigravity_desktop, "_owns_loopback", lambda pid, port: (pid, port) == (1234, 61234))
    connection = Mock()
    response = connection.return_value.getresponse.return_value
    response.status = 200
    response.read.return_value = json.dumps({"response": {"groups": [{"buckets": [
        {"bucketId": "gemini-weekly", "remainingFraction": 1, "resetTime": "2099-01-01T00:00:00Z"},
    ]}]}}).encode()
    monkeypatch.setattr("http.client.HTTPConnection", connection)
    return connection


def test_logged_in_desktop_supports_test_connection_and_refresh_without_cli(desktop):
    config = validate_config({"ACTIVE_PROVIDER": "antigravity"})
    assert "antigravity" in configured_provider_ids(config)
    desktop.assert_not_called()
    result = TokenData.test_connection(config)
    assert result.status == "ok" and result.per_provider[0].account_label == "Antigravity Desktop"
    data = TokenData.fetch(config=config)
    assert data.status == "ok" and not data.account_key
    assert data.account_label == "Antigravity Desktop"
    assert data.quota_windows == [QuotaWindow(
        "gemini-weekly", "Gemini · 周额度", 0, datetime(2099, 1, 1, tzinfo=timezone.utc), 10_080,
    )]
    assert desktop.call_count == 2
    desktop.assert_called_with("127.0.0.1", 61234, timeout=5)
    request = desktop.return_value.request.call_args
    assert request.args == ("POST", "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary")
    assert request.kwargs["body"] == b"{}"
    assert "synthetic-handshake" not in repr(data) + repr(result)
    assert TokenData.persisted_snapshot(config) is None


def test_desktop_does_not_override_explicit_sources_or_invoke_the_cli(desktop, agy, provider):
    save(provider)
    assert provider.fetch_quota()[0].source == "local_snapshot"
    desktop.assert_not_called()
    assert AntigravityProvider({}).fetch_quota()[0].account_label == "Antigravity Desktop"
    agy.assert_not_called()


def test_desktop_checks_port_owner_before_sending_request(desktop, monkeypatch):
    monkeypatch.setattr(antigravity_desktop, "_owns_loopback", lambda *_: False)
    quota, error = AntigravityProvider({}).fetch_quota()
    assert quota is None and error.code == "DESKTOP_ERROR"
    desktop.return_value.request.assert_not_called()
    desktop.return_value.close.assert_called_once()


@pytest.mark.parametrize("status", [302, 401, 500])
def test_desktop_does_not_follow_redirects_or_print_session_data(desktop, status):
    response = desktop.return_value.getresponse.return_value
    response.status = status
    quota, error = AntigravityProvider({}).fetch_quota()
    assert quota is None and error.code == "DESKTOP_ERROR"
    assert "synthetic-handshake" not in repr(error)
    response.read.assert_not_called()
    desktop.assert_called_once()


def test_desktop_accepts_flat_buckets_preserving_zero_but_not_missing_values(desktop):
    response = desktop.return_value.getresponse.return_value
    response.read.return_value = json.dumps({"buckets": [
        {"bucketId": "3p-5h", "remainingFraction": 0},
        {"bucketId": "gemini-weekly", "remainingFraction": 0.1, "disabled": True},
        {"bucketId": "gemini-5h"},
    ]}).encode()
    quota, error = AntigravityProvider({}).fetch_quota()
    assert error is None and [(w.id, w.used_percent) for w in quota.windows] == [("3p-5h", 100)]


def test_leftover_desktop_files_are_ignored_after_exit(desktop, monkeypatch):
    monkeypatch.setattr(antigravity_desktop, "_desktop_process", lambda *_: False)
    assert not AntigravityProvider({}).is_configured()
    desktop.assert_not_called()


def test_default_snapshot_keeps_count_and_drops_disabled_bucket_without_agy():
    client = AntigravityProvider({})
    snapshot = make_snapshot(payload(quota={
        "3p-5h": {"remaining_fraction": 0.75, "disabled": True},
        "gemini-weekly": {"remaining_amount": 0, "reset_time": "2099-02-02T00:00:00Z"},
    }))
    save(client, snapshot)
    quota, error = client.fetch_quota()
    assert client.is_configured() and error is None and not quota.windows
    assert quota.metrics[0].value_kind == "remaining_amount"
    assert quota.metrics[0].value == "0" and quota.metrics[0].detail
    assert "3p-5h" not in snapshot["quota"]


@pytest.mark.parametrize("failure,code", [
    (subprocess.TimeoutExpired("PRIVATE", 1), "NETWORK_TIMEOUT"),
    (subprocess.CalledProcessError(1, "PRIVATE"), "CLI_ERROR"),
    (subprocess.CompletedProcess([], 0, stdout=b"PRIVATE"), "INVALID_RESPONSE"),
    (subprocess.CompletedProcess([], 0, stdout=b'{"status":"ERROR","response":"PRIVATE"}'), "CLI_ERROR"),
    (subprocess.CompletedProcess([], 0, stdout=b'{"status":"SUCCESS","command":{}}'), "INVALID_RESPONSE"),
])
def test_unsupported_or_failed_usage_does_not_echo_output(agy, failure, code):
    agy.side_effect = [subprocess.CompletedProcess([], 0, stdout=b"1.5.28"), failure]
    quota, error = AntigravityProvider({}).fetch_quota()
    assert quota is None and error.code == code
    assert "PRIVATE" not in repr(error)


def test_old_cli_never_receives_usage_as_a_prompt(agy):
    agy.side_effect = [subprocess.CompletedProcess([], 0, stdout=b"1.5.21")]
    assert AntigravityProvider({}).fetch_quota()[1].code == "CLI_VERSION"
    assert agy.call_count == 1


def test_weekly_only_and_count_limits_do_not_invent_percentages(agy):
    raw = usage_response()
    raw["command"]["data"]["groups"] = [{"buckets": [
        {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.5},
        {"id": "gemini-5h", "window": "5h", "disabled": True, "remaining_fraction": 0},
        {"id": "bad", "remaining_fraction": True},
        {"id": "empty"},
        {"id": "requests", "remaining_amount": 12},
    ]}]
    agy.side_effect = [subprocess.CompletedProcess([], 0, stdout=b"1.5.25"),
                       subprocess.CompletedProcess([], 0, stdout=json.dumps(raw).encode())]
    quota, error = AntigravityProvider({}).fetch_quota()
    assert error is None and len(quota.windows) == 1
    assert quota.windows[0].id == "gemini-weekly" and quota.windows[0].window_minutes == 10080
    assert [(m.title, m.value) for m in quota.metrics] == [("requests", "12")]


def payload(**changes):
    return {"product": "antigravity", "email": "user@example.test", "plan_tier": "Pro",
            "quota": {"gemini-weekly": {"remaining_fraction": 0.75, "reset_time": "2099-01-01T00:00:00Z"}},
            **changes}


@pytest.fixture
def provider(tmp_path):
    return AntigravityProvider({"ANTIGRAVITY_STATUSLINE_FILE": str(tmp_path / "quota.json")})


def save(provider, data=None):
    snapshot = make_snapshot(payload()) if data is None else data
    write_snapshot(provider._snapshot_path(), snapshot)
    return snapshot


def test_snapshot_export_preserves_quota_but_not_email_transcripts_or_tokens(provider):
    snapshot = make_snapshot(payload(cwd="PRIVATE-DIRECTORY", transcript_path="PRIVATE-TRANSCRIPT",
                                     access_token="PRIVATE-TOKEN", context_window={"used_percentage": 90}))
    serialized = json.dumps(snapshot)
    assert "user@example.test" not in serialized
    assert "PRIVATE" not in serialized
    assert "context_window" not in snapshot
    assert len(snapshot["account_scope"]) == 64
    save(provider, snapshot)
    quota, error = provider.fetch_quota()
    assert error is None and quota.source == "local_snapshot"
    assert quota.windows[0].used_percent == 25
    assert quota.windows[0].window_minutes == 10_080
    assert quota.windows[0].resets_at == datetime(2099, 1, 1, tzinfo=timezone.utc)
    assert quota.plan == "Pro"


@pytest.mark.parametrize("remaining", [None, True, False, -0.1, 1.1, "0.5", [], {}, float("nan"), float("inf"), 10**400])
def test_invalid_fraction_cannot_become_full_quota(provider, remaining):
    values = payload(quota={"bad": {"remaining_fraction": remaining}, "good": {"remaining_fraction": 0}})
    exported = make_snapshot(values)
    assert list(exported["quota"]) == ["good"]
    # 同时验证直接改写快照的坏值，不能只依赖采集脚本校验。
    exported["quota"]["bad"] = values["quota"]["bad"]
    provider._snapshot_path().write_text(json.dumps(exported), encoding="utf-8")
    quota, error = provider.fetch_quota()
    assert error is None
    assert [(window.id, window.used_percent) for window in quota.windows] == [("good", 100)]


def test_optional_relative_reset_is_anchored_at_snapshot_time(provider):
    snapshot = make_snapshot(payload(quota={"model": {"remaining_fraction": 0.5, "reset_in_seconds": 60}}))
    save(provider, snapshot)
    quota, error = provider.fetch_quota()
    assert error is None
    observed = datetime.fromisoformat(snapshot["observed_at"])
    assert quota.windows[0].resets_at == observed + timedelta(seconds=60)


def test_absent_reset_stays_unknown_and_empty_payload_clears_previous_quota(provider):
    save(provider, make_snapshot(payload(quota={"model": {"remaining_fraction": 1}})))
    quota, error = provider.fetch_quota()
    assert error is None and quota.windows[0].resets_at is None
    save(provider, make_snapshot(payload(quota=None)))
    quota, error = provider.fetch_quota()
    assert quota is None and error.code == "NO_DATA"


@pytest.mark.parametrize("delta,code", [(timedelta(minutes=-16), "STALE_DATA"), (timedelta(minutes=2), "INVALID_RESPONSE")])
def test_snapshot_freshness_is_checked(provider, delta, code):
    snapshot = make_snapshot(payload())
    snapshot["observed_at"] = (datetime.now(timezone.utc) + delta).isoformat()
    save(provider, snapshot)
    assert provider.fetch_quota()[1].code == code


@pytest.mark.parametrize("data", [{}, [], {"product": "claude"}, payload(quota=[]), payload(quota="bad")])
def test_wrong_statusline_input_is_rejected(data):
    with pytest.raises(ValueError):
        make_snapshot(data)


def test_account_and_file_location_isolate_cache_and_missing_scope_disables_reuse(provider, tmp_path, monkeypatch):
    save(provider)
    first = provider.snapshot_identity()
    save(provider, make_snapshot(payload(email="other@example.test")))
    assert provider.snapshot_identity() != first
    save(provider, make_snapshot(payload(email="")))
    assert provider.snapshot_identity() == ""
    monkeypatch.setattr(TokenData, "_provider_snapshots", {"antigravity": TokenData(
        quota_windows=[QuotaWindow("old-account", "Old", 99)],
    )})
    assert TokenData.cached_snapshot("antigravity", "") is None
    assert TokenData._base_snapshot("antigravity", "").quota_windows == []
    explicit = make_snapshot(payload(email=""), "account-alias")
    save(provider, explicit)
    assert provider.snapshot_identity()
    other = AntigravityProvider({"ANTIGRAVITY_STATUSLINE_FILE": str(tmp_path / "other.json")})
    save(other, explicit)
    assert other.snapshot_identity() != provider.snapshot_identity()


def test_snapshot_timestamp_label_is_normalized_to_utc(provider):
    snapshot = make_snapshot(payload())
    now = datetime.now(timezone.utc).replace(microsecond=0)
    snapshot["observed_at"] = now.astimezone(timezone(timedelta(hours=8))).isoformat()
    save(provider, snapshot)
    quota, error = provider.fetch_quota()
    assert error is None
    assert quota.metrics[0].value == now.strftime("%H:%M")


@pytest.mark.parametrize("reset", ["invalid", "2026-01-01T00:00:00", True, {}, []])
def test_malformed_reset_does_not_drop_other_valid_buckets(provider, reset):
    data = payload(quota={"bad": {"remaining_fraction": 0.5, "reset_time": reset},
                          "good": {"remaining_fraction": 0.25}})
    snapshot = make_snapshot(data)
    assert list(snapshot["quota"]) == ["good"]
    snapshot["quota"]["bad"] = data["quota"]["bad"]
    save(provider, snapshot)
    quota, error = provider.fetch_quota()
    assert error is None and [window.id for window in quota.windows] == ["good"]


def test_missing_oversized_and_bad_files_return_sanitized_errors(provider):
    assert not provider.is_configured()
    assert provider.fetch_quota()[1].code == "NOT_CONFIGURED"
    for content in ("PRIVATE-TOKEN", "x" * (64 * 1024 + 1), "[" * 10000 + "]" * 10000):
        provider._snapshot_path().write_text(content, encoding="utf-8")
        quota, error = provider.fetch_quota()
        assert quota is None and error.code == "INVALID_RESPONSE"
        assert "PRIVATE" not in error.message


def test_script_runs_standalone_from_another_directory_without_network(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts" / "antigravity_statusline.py"
    target = tmp_path / "quota.json"
    result = subprocess.run([sys.executable, str(script), "--output", str(target)],
                            input=json.dumps(payload()), text=True, capture_output=True, cwd=tmp_path, timeout=10)
    assert result.returncode == 0, result.stderr
    assert "75%" in result.stdout
    assert "user@example.test" not in result.stdout + result.stderr + target.read_text(encoding="utf-8")
