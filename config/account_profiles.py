"""Independent monitor profiles; secrets stay in Windows Credential Manager."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from uuid import uuid4

from api import cc_switch
from api.providers import PROVIDERS
from config import credentials
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG, REMOVED_PROVIDER_IDS, connection_id
from config.store import validate_value


def _path() -> Path:
    return config_manager.CONFIG_DIR / "account-profiles.json"


def _valid_id(value) -> bool:
    return isinstance(value, str) and len(value) == 32 and all(char in "0123456789abcdef" for char in value)


def is_profile_enabled(profile) -> bool:
    if not config_manager.get("ACCOUNT_PROFILES_ENABLED", False):
        return False
    if profile["provider"] == "codex" and profile["fields"].get("CC_SWITCH_ACCOUNT_ID"):
        return cc_switch.is_enabled()
    return True


def load_profiles(*, enabled_only=False) -> list[dict]:
    path = _path()
    if not path.exists():
        return []
    with path.open("rb") as stream:
        raw = stream.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError("Profile file too large")
    profiles = json.loads(raw)
    if not isinstance(profiles, list):
        raise ValueError("Invalid profile file")
    result = []
    seen = set()
    for profile in profiles:
        # 已下架平台的历史档案不再监控，但不能阻止其他账户档案加载。
        if isinstance(profile, dict) and profile.get("provider") in REMOVED_PROVIDER_IDS:
            continue
        if isinstance(profile, dict) and profile.get("provider") in ("gemini", "gemini_web"):
            # 档案 ID 和凭据版本不变，旧版 OAuth 可按原密钥名继续读取。
            if profile["provider"] == "gemini_web" and isinstance(profile.get("fields"), dict):
                profile["fields"]["WEB_MAGPIE_USER"] = profile["fields"].pop("MAGPIE_USER", "")
            profile["provider"] = connection_id(profile["provider"])
        if (not isinstance(profile, dict) or not _valid_id(profile.get("id"))
                or not _valid_id(profile.get("revision")) or profile.get("provider") not in PROVIDERS
                or not isinstance(profile.get("fields"), dict) or not isinstance(profile.get("name"), str)
                or profile["id"] in seen):
            raise ValueError("Invalid profile entry")
        seen.add(profile["id"])
        # 保留全部档案供管理和再次启用；采集与展示共用同一开关过滤，避免关闭后仍后台请求。
        if not enabled_only or is_profile_enabled(profile):
            result.append(profile)
    return result


def _write_profiles(profiles):
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    payload = json.dumps(profiles, ensure_ascii=False, indent=2)
    if len(payload.encode("utf-8")) > 1024 * 1024:
        raise ValueError("Profile file too large")
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(payload)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _secret_key(profile, field):
    return f"PROFILE_{profile['id']}_{profile['revision']}_{field}"


def profile_fields(profile) -> dict[str, str]:
    values = {}
    provider = PROVIDERS[profile["provider"]]
    for field, meta in provider.credential_fields.items():
        default = DEFAULT_CONFIG.get(provider.credential_key(field), "")
        values[field] = credentials.read_credential(_secret_key(profile, field)) if meta.get("secret") else str(profile["fields"].get(field, default))
    return values


def _clear_secrets(profile):
    for field, meta in PROVIDERS[profile["provider"]].credential_fields.items():
        if meta.get("secret"):
            try:
                credentials.write_credential(_secret_key(profile, field), "")
            except OSError:
                config_manager.logger().warning("Profile credential cleanup failed")


def save_profile(provider: str, name: str, fields: dict[str, str], profile_id: str | None = None) -> dict:
    if provider not in PROVIDERS or not name.strip():
        raise ValueError("Provider and name required")
    profiles = load_profiles()
    old = next((profile for profile in profiles if profile["id"] == profile_id), None)
    if profile_id is not None and old is None:
        raise ValueError("Profile not found")
    metadata = PROVIDERS[provider].credential_fields
    normalized = {}
    for field in metadata:
        key = PROVIDERS[provider].credential_key(field)
        normalized[field] = str(validate_value(key, str(fields.get(field, DEFAULT_CONFIG.get(key, ""))).strip()))
    if not any(normalized[field] for field, meta in metadata.items()
               if meta.get("secret") or meta.get("directory") or field.endswith(("_FILE", "MAGPIE_USER"))):
        # 档案必须明确指定登录来源，不能静默退回全局默认账号或其他 CLI 登录。
        raise ValueError("Explicit credentials or login path required")
    profile = {"id": profile_id or uuid4().hex, "revision": uuid4().hex, "provider": provider,
               "name": name.strip()[:80], "fields": {field: value for field, value in normalized.items() if not metadata[field].get("secret")}}
    try:
        # 每次保存使用新的凭据版本；元数据原子替换前不覆盖旧凭据，失败时原档案仍可使用。
        for field, value in normalized.items():
            if metadata[field].get("secret") and value:
                credentials.write_credential(_secret_key(profile, field), value)
        updated = [profile if item["id"] == profile["id"] else item for item in profiles]
        if old is None:
            updated.append(profile)
        _write_profiles(updated)
    except Exception:
        _clear_secrets(profile)
        raise
    if old is not None:
        _clear_secrets(old)
    return profile


def delete_profile(profile_id: str) -> None:
    profiles = load_profiles()
    old = next((profile for profile in profiles if profile["id"] == profile_id), None)
    if old is None:
        return
    _write_profiles([profile for profile in profiles if profile["id"] != profile_id])
    _clear_secrets(old)


def profile_config(profile) -> dict:
    provider = profile["provider"]
    values = dict(DEFAULT_CONFIG)
    for field, value in profile_fields(profile).items():
        values[PROVIDERS[provider].credential_key(field)] = value
    values["ACTIVE_PROVIDER"] = provider
    values["_ACCOUNT_PROFILE_ID"] = profile["id"]
    if provider == "codex" and profile["fields"].get("CC_SWITCH_ACCOUNT_ID"):
        values["CODEX_CC_SWITCH_ACCOUNT_ID"] = profile["fields"]["CC_SWITCH_ACCOUNT_ID"]
    values["QUOTA_FORECAST_ENABLED"] = config_manager.get("QUOTA_FORECAST_ENABLED", False)
    return values


def import_cc_switch_profiles() -> int:
    if not cc_switch.is_enabled():
        return 0
    profiles = load_profiles()
    existing = {profile["fields"].get("CC_SWITCH_ACCOUNT_ID") for profile in profiles
                if profile["provider"] == "codex"}
    added = 0
    for account in cc_switch.codex_accounts():
        if account["id"] in existing:
            continue
        profiles.append({"id": uuid4().hex, "revision": uuid4().hex, "provider": "codex",
                         "name": account["name"][:80],
                         "fields": {"CC_SWITCH_ACCOUNT_ID": account["id"]}})
        existing.add(account["id"])
        added += 1
    if added:
        # 整批原子保存，重复连接不会创建重复档案，也不改用户自己命名的档案。
        _write_profiles(profiles)
    return added
