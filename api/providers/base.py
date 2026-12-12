"""Shared data types and HTTP policy for platform providers."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from api.http import HttpsSession


@dataclass(frozen=True)
class FetchError:
    code: str
    source: str
    message: str


@dataclass(frozen=True)
class ProviderBalance:
    currency: str = "CNY"
    amount: Decimal | None = None
    token_estimate: int = 0


@dataclass
class ModelUsage:
    model: str
    tokens: int = 0
    cost_cny: Decimal = Decimal("0")


@dataclass
class ProviderSummary:
    month_cost: Decimal | None = None
    month_tokens: int | None = 0
    remaining_tokens: int = 0
    today_cost: Decimal | None = None
    today_tokens: int | None = None
    total_cost: Decimal | None = None


@dataclass(frozen=True)
class ExactMinuteUsage:
    """Provider-normalized request-level usage for exact minute persistence."""

    usage_dates: tuple[date, ...] = ()
    token_rows: tuple[dict[str, Any], ...] = ()
    cost_rows: tuple[dict[str, Any], ...] = ()
    complete_months: tuple[tuple[int, int], ...] = ()
    model_rows: tuple[dict[str, Any], ...] = ()
    speed_rows: tuple[dict[str, Any], ...] = ()


@dataclass(frozen=True)
class QuotaWindow:
    id: str
    title: str
    used_percent: float
    resets_at: datetime | None = None
    window_minutes: int | None = None
    detail: str = ""
    # 仅在来源提供同一额度窗口的历史读数时绘图，不从 Token 数反推额度。
    remaining_history: tuple[float, ...] = ()


@dataclass(frozen=True)
class QuotaMetric:
    title: str
    value: str
    detail: str = ""
    # 保留原格式化字段供旧调用方使用；界面切换单位时从原数值格式化，避免反推舍入值。
    raw_value: int | None = None
    value_kind: str = ""


@dataclass(frozen=True)
class ProviderQuota:
    windows: tuple[QuotaWindow, ...] = ()
    metrics: tuple[QuotaMetric, ...] = ()
    activity: tuple[tuple[str, int], ...] = ()
    statistics: tuple[QuotaMetric, ...] = ()
    account_label: str = ""
    plan: str = ""
    account_plan_active_until: datetime | None = None
    activity_source: str = ""
    weekly_activity: tuple[tuple[str, int], ...] = ()
    weekly_activity_source: str = ""
    statistics_source: str = ""
    source: str = "interface"
    statistics_error: FetchError | None = None


def _decimal(value: Any) -> Decimal:
    if value in (None, ""):
        return Decimal("0")
    try:
        result = Decimal(str(value))
        # Decimal 接受 NaN/Infinity，但它们会使 Token 转换或金额比较崩溃。
        if not result.is_finite():
            raise ValueError
        return result
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError(f"无效数值: {value!r}") from None


def safe_int(value: Any) -> int:
    try:
        return int(_decimal(value))
    except ValueError:
        return 0


def build_session(*, retry_post: bool = False) -> requests.Session:
    session = HttpsSession()
    retry_methods = {"GET", "POST"} if retry_post else {"GET"}
    retry = Retry(
        total=3,
        connect=2,
        read=2,
        backoff_factor=0.5,
        status_forcelist=(502, 503, 504),
        # 基础会话默认只重试幂等读取；只有明确的只读 POST 可由 Provider 单独启用。
        allowed_methods=frozenset(retry_methods),
        respect_retry_after_header=False,
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


class Provider:
    id = "base"
    name = "Base"
    default_currency = "CNY"
    default_base = ""
    official_api_hosts: set[str] = set()
    supports_daily_usage = False
    supports_cost = False
    supports_estimated_minute_usage = False
    supports_exact_minute_usage = False
    supports_token_speed = False
    supports_model_usage = False
    supports_cookie_acquisition = False
    supports_browser_credential_acquisition = False
    supports_subscription_quota = False
    support_description = ""
    dashboard_url = ""
    balance_label = "账户余额"
    balance_description = "账户可用余额"
    credential_fields: dict[str, dict[str, Any]] = {}

    @classmethod
    def credential_key(cls, field: str) -> str:
        # 合并配置入口后仍沿用原有的密钥名，避免把 Gemini OAuth 当成普通字段写进 JSON。
        return cls.credential_fields.get(field, {}).get("config_key") or f"{cls.id.upper()}_{field.upper()}"

    def __init__(self, config: Mapping[str, Any] | None = None) -> None:
        self._config = config
        self.history_scope: str | None = None

    def config_get(self, key: str, default: Any = None) -> Any:
        if self._config is not None:
            return self._config.get(key, default)
        from config import runtime as config_manager

        return config_manager.get(key, default)

    def is_configured(self) -> bool:
        for field, meta in self.credential_fields.items():
            if field == "BASE" or meta.get("optional"):
                continue
            if str(self.config_get(f"{self.id.upper()}_{field}", "")).strip():
                return True
        return False

    def reset_refresh_cache(self) -> None:
        """Reset data that is valid only within one refresh task."""

    def snapshot_identity(self) -> str:
        """Return a non-secret identity for account/cache isolation."""
        fields = {
            name: str(self.config_get(f"{self.id.upper()}_{name}", "")).strip()
            for name, meta in self.credential_fields.items()
            if meta.get("secret") or name == "API_PLATFORM_PH"
        }
        if not any(fields.values()):
            return ""
        # 未提供稳定账号 ID 的 API 使用凭据指纹隔离；只存指纹，不保存密钥明文。
        fields["base"] = str(self.config_get(f"{self.id.upper()}_BASE", self.default_base)).strip().rstrip("/")
        return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()

    def close(self) -> None:
        """Release provider-owned resources."""

    def fetch_balance(self) -> tuple[ProviderBalance | None, FetchError | None]:
        return None, None

    def fetch_summary(self) -> tuple[ProviderSummary | None, FetchError | None]:
        return None, None

    def fetch_quota(self) -> tuple[ProviderQuota | None, FetchError | None]:
        return None, None

    def fetch_payloads(
        self, months: list[tuple[int, int]]
    ) -> tuple[list[dict[str, Any]], list[FetchError]]:
        return [], []

    def exact_minute_usage(self) -> ExactMinuteUsage | None:
        """Return the exact-minute snapshot produced by the latest payload fetch."""

        return None
