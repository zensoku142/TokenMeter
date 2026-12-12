"""Google quota cards from Magpie's shared local snapshot. No gateway key required."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from api.providers.base import FetchError, Provider, ProviderQuota, QuotaMetric, QuotaWindow


def _read(filename: str) -> dict:
    with (Path.home() / ".config" / "magpie" / filename).open("rb") as stream:
        raw = stream.read(4 * 1024 * 1024 + 1)
    if len(raw) > 4 * 1024 * 1024:
        raise ValueError("Large Magpie snapshot")
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        raise ValueError("Invalid Magpie snapshot")
    return payload


def _account(provider: Provider) -> tuple[str, dict]:
    source = "gemini-web" if provider.id == "gemini_web" else "antigravity"
    selected = str(provider.config_get(f"{provider.id.upper()}_MAGPIE_USER", "")).strip().casefold()
    entries = {}
    for key, entry in _read("quotas.json").items():
        kind, _, user = key.partition("/")
        if not isinstance(entry, dict) or kind.casefold() != source:
            continue
        card = entry.get("quota")
        if not isinstance(card, dict) or card.get("disabled") or card.get("provider", kind) != source:
            continue
        user = user.strip().casefold()
        if not user or selected and selected != user or str(card.get("user") or user).casefold() != user:
            continue
        entries[user] = entry
    # 多个登录并存时不能按文件顺序猜测账号。
    if len(entries) != 1:
        raise ValueError("Select a Magpie account")
    return next(iter(entries.items()))


def magpie_identity(provider: Provider) -> str:
    try:
        user, _ = _account(provider)
        return hashlib.sha256(f"magpie/{provider.id}/{user}".encode()).hexdigest()
    except (OSError, ValueError, RecursionError):
        return ""


def _time(value):
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if not parsed.tzinfo:
        raise ValueError("Missing timezone")
    return parsed


def _detail(holds) -> str:
    if not isinstance(holds, dict):
        return ""
    routed = holds.get("routed")
    info = routed if isinstance(routed, dict) else holds
    tokens, calls, cost = info.get("tokens"), info.get("calls"), info.get("cost")
    parts = []
    if type(tokens) is int and 0 <= tokens < 2**53:
        parts.append(f"{tokens:,} Token")
    if type(calls) is int and 0 <= calls < 2**53:
        parts.append(f"{calls:,} 次调用")
    if isinstance(cost, (int, float)) and not isinstance(cost, bool) and 0 <= cost < 1e10 and (
        info is routed or info.get("priced") or cost
    ):
        parts.append(f"估算 ${cost:,.2f}")
    return " · ".join(parts)


def _history(source: str, user: str) -> dict[str, tuple[float, ...]]:
    try:
        raw = _read("quota-history.json")
        account = next((v for k, v in raw.items() if k.casefold() in (
            f"{source}|{user}", f"{source}/{user}"
        )), None)
        if not isinstance(account, dict):
            return {}
        # Magpie 新旧版本分别使用 lines 数组和按窗口名索引的映射。
        if isinstance(account.get("lines"), list):
            account = {line.get("name"): line.get("points") for line in account["lines"] if isinstance(line, dict)}
        result = {}
        for name, points in account.items():
            if not isinstance(points, list):
                continue
            readings = []
            for point in points[-96:]:
                left = point.get("left") if isinstance(point, dict) else None
                if isinstance(left, (float, int)) and not isinstance(left, bool) and 0 <= left <= 100:
                    readings.append((_time(point["at"]), left))
            result[name] = tuple(value for _, value in sorted(readings))
        return result
    except (OSError, KeyError, TypeError, ValueError, RecursionError):
        return {}


def magpie_quota(provider: Provider) -> tuple[ProviderQuota | None, FetchError | None]:
    try:
        user, entry = _account(provider)
        card = entry["quota"]
        observed = _time(card.get("readAt") or entry.get("at"))
        if not -60 <= (datetime.now(timezone.utc) - observed).total_seconds() <= 900:
            return None, FetchError("STALE_DATA", "Magpie", "请在 Magpie 中刷新额度后重试")
        windows = []
        histories = _history(provider.id.replace("_", "-"), user)
        for index, value in enumerate(card.get("windows") or []):
            if not isinstance(value, dict) or value.get("isText"):
                continue
            title = str(value.get("name") or "").strip()
            pool = str(value.get("pool") or "").strip()
            if not title or not (pool + title).isprintable() or len(pool + title) > 128:
                continue
            used = value.get("used")
            remaining = value.get("remaining")
            if (used is None and isinstance(remaining, (int, float))
                    and not isinstance(remaining, bool) and 0 <= remaining <= 100):
                used = 100 - remaining
            if not isinstance(used, (int, float)) or isinstance(used, bool) or not 0 <= used <= 100:
                continue
            spans = entry.get("spans")
            span = spans[index] if isinstance(spans, list) and index < len(spans) else {}
            ns = span.get("span") if isinstance(span, dict) else None
            minutes = ns // 60_000_000_000 if type(ns) is int and 0 < ns <= 366 * 86400 * 10**9 else None
            minutes = minutes or {"5 hours": 300, "7 days": 10_080}.get(title.lower())
            reset = None
            try:
                if value.get("resetsAt"):
                    reset = _time(value["resetsAt"])
                elif type(value.get("resetSecs")) is int and value["resetSecs"] > 0:
                    reset = observed + timedelta(seconds=value["resetSecs"])
            except (ValueError, OverflowError):
                continue
            family = {"Gemini": "gemini", "Claude & GPT": "3p", "Claude and GPT models": "3p"}.get(pool, pool or "web")
            cycle = {300: "5h", 10_080: "weekly"}.get(minutes or 0, title)
            name = " · ".join(filter(None, (pool, title)))
            # Magpie 以英文标签索引历史，界面与原生 CLI 共用相同的周期名称。
            display = name
            if family in {"gemini", "3p"} and minutes in {300, 10_080}:
                model = "Gemini" if family == "gemini" else "Claude/GPT"
                display = f"{model} · 5 小时额度" if minutes == 300 else f"{model} · 周额度"
            windows.append(QuotaWindow(
                f"{family}-{cycle}", display, used, reset, minutes, _detail(value.get("holds")), histories.get(name, ()),
            ))
        if not windows or card.get("error"):
            raise ValueError("Missing quota")
        windows.sort(key=lambda w: (not w.id.startswith("gemini-"), w.window_minutes or 10**9))
        # 仅持有脱敏标签，不把用户标识和 Magpie 原始响应带入历史缓存。
        label = user[:1] + "***"
        plan = card.get("plan")
        return ProviderQuota(
            windows=tuple(windows), plan=plan[:100] if isinstance(plan, str) else "",
            account_label=label, source="local_snapshot",
            metrics=(QuotaMetric("快照时间", observed.astimezone().strftime("%H:%M"), "Magpie"),),
        ), None
    except (OSError, ValueError, TypeError, OverflowError, RecursionError):
        return None, FetchError("NO_DATA", "Magpie", "请检查 Magpie 账号和本机额度快照")


class GeminiWebProvider(Provider):
    id = "gemini_web"
    name = "Gemini Web"
    supports_subscription_quota = True
    dashboard_url = "https://gemini.google.com/"
    support_description = "在 Magpie 中连接 Gemini Web，自动读取本机 quotas.json。Antigravity 可共用该文件。"
    credential_fields = {
        "MAGPIE_USER": {"label": "Magpie 账号（可选）", "secret": False, "optional": True,
                        "hint": "只有一个账号时留空，多个账号请填写 Magpie 中的账号名"},
    }

    def is_configured(self) -> bool:
        return bool(self.snapshot_identity())

    def snapshot_identity(self) -> str:
        return magpie_identity(self)

    def fetch_quota(self) -> tuple[ProviderQuota | None, FetchError | None]:
        return magpie_quota(self)
