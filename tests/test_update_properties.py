"""Generated regressions for release selection, upgrade notes and update cleanup."""

from itertools import permutations, product
from pathlib import Path

import pytest

from updater import client as updater

# Explicit precedence, independent of the updater's parser and comparison operator.
VERSIONS = ("1.9.9", "1.10.0-beta.2", "1.10.0-beta.10", "1.10.0", "1.10.1", "2.0.0")


def _payload(version, names=None):
    base = f"https://github.com/{updater.GITHUB_REPOSITORY}/releases/download/v{version}/"
    if names is None:
        names = [f"TokenMeter-Setup-v{version}-x64.exe", "SHA256SUMS.txt"]
    return {
        "tag_name": f"v{version}", "body": version,
        "assets": [
            {"name": name, "browser_download_url": base + name, "digest": "sha256:" + "a" * 64,
             "updated_at": "2026-01-02T10:00:00Z"}
            for name in names
        ],
    }


@pytest.mark.parametrize("installed", ["", "a" * 64, "b" * 64])
def test_installer_identity_only_matters_at_equal_precedence(installed, monkeypatch):
    # e250145: a new installer can update the same version, never downgrade it.
    state = {}
    monkeypatch.setattr(updater.config_manager, "load_update_state", state.copy)
    monkeypatch.setattr(updater.config_manager, "save_update_state", state.update)
    monkeypatch.setattr(updater, "installed_setup_sha256", lambda _: installed)
    client = updater.GitHubReleaseClient()
    with client._session:
        for (i, current), (j, remote) in product(enumerate(VERSIONS), repeat=2):
            monkeypatch.setattr(client, "_request_json", lambda _, v=remote: [_payload(v)])
            result = client.check_for_updates("v" + current, "prerelease", use_cache=False)
            hotfix = i == j and installed == "b" * 64
            assert result.update_available == (i < j or hotfix), (current, remote)
            assert result.latest_release.is_hotfix == hotfix, (current, remote)
            if not result.update_available:
                assert result.message.endswith(f" v{current}")
            cached = client.check_for_updates(current, "prerelease", use_cache=True)
            assert cached.cached
            assert cached.latest_release == result.latest_release
            assert cached.update_available == result.update_available


@pytest.mark.parametrize("channel", ["stable", "prerelease"])
def test_notes_cover_only_the_upgrade_interval_in_descending_order(channel, monkeypatch):
    # f81fa2d: order, duplicate versions and pet releases must not change the upgrade notes.
    latest = updater._release_from_payload(_payload(VERSIONS[-1]))
    history = [{"tag_name": f"v{v}", "body": v} for v in VERSIONS]
    extras = [history[3], {"tag_name": "pet-v1.11.0", "name": "1.11.0"}, _payload("3.0.0")]
    client = updater.GitHubReleaseClient()
    with client._session:
        for order in permutations(history[1:5]):
            page = [*order, *extras, history[0], history[-1]]
            monkeypatch.setattr(client, "_request_json", lambda _, rows=page: rows)
            for i, current in enumerate(VERSIONS[:-1]):
                result = client._with_update_notes(current, latest, channel)
                expected = [f"## v{v}\n\n{v}" for v in reversed(VERSIONS[i + 1:])
                            if channel == "prerelease" or "-" not in v]
                assert result.update_notes == "\n\n".join(expected)
                assert not result.notes_incomplete
                assert result.setup_asset == latest.setup_asset


def test_legacy_updaters_cannot_replace_a_matching_installer():
    # 464ac4a retired the two-executable protocol that accepted both names in 88c18d8.
    setup = "TokenMeter-Setup-v1.2.3-x64.exe"
    others = ["TokenSpiderUpdater-v1.2.3-windows-x64.exe", "TokenScopeUpdater-v1.2.3-windows-x64.exe",
              "TokenMeter-Setup-v1.2.4-x64.exe", "SHA256SUMS.txt"]
    for order in permutations(others):
        with pytest.raises(updater.UpdateError, match="安装包"):
            updater._release_from_payload(_payload("1.2.3", order))
        for position in range(len(order) + 1):
            names = (*order[:position], setup, *order[position:])
            assert updater._release_from_payload(_payload("1.2.3", names)).setup_asset.name == setup


def test_cleanup_requires_a_relative_strict_descendant(tmp_path):
    # 8660120: in a tree without symlinks, parent steps can cancel any nested cache path.
    root = tmp_path / "updates"
    for depth, parents in product(range(5), repeat=2):
        path = Path(*(["subdir"] * depth + [".."] * parents))
        assert updater.is_safe_cleanup_path(path, root) == (depth > parents), path
        assert not updater.is_safe_cleanup_path(root / path, root)
