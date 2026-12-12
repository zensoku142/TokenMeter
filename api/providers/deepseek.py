"""DeepSeek provider built on the project's existing API clients."""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import Any

import api.deepseek as platform_api
import api.deepseek_official as official_api
from api import browser_cookie
from api.deepseek import APIError
from api.providers.base import (
    FetchError,
    Provider,
    ProviderBalance,
    ProviderSummary,
    _decimal,
    safe_int,
)
from config import runtime as config_manager

TOKEN_TYPES = {
    "PROMPT_CACHE_HIT_TOKEN",
    "PROMPT_CACHE_MISS_TOKEN",
    "RESPONSE_TOKEN",
}
_DEEPSEEK_ACQUIRE_URL = "https://platform.deepseek.com/usage"


def _fetch_error(source: str, exc: Exception) -> FetchError:
    if isinstance(exc, APIError):
        return FetchError(exc.code, source, exc.message)
    if isinstance(exc, (KeyError, TypeError, ValueError, InvalidOperation)):
        return FetchError("INVALID_RESPONSE", source, "DeepSeek 返回结构已变化")
    config_manager.logger().exception("DeepSeek request failed: source=%s", source)
    return FetchError("UNKNOWN_ERROR", source, "读取 DeepSeek 数据时发生未知错误")


def _append_usage(
    by_date: dict[str, dict[str, dict[str, Any]]],
    payload: dict[str, Any],
    *,
    is_cost: bool,
) -> None:
    days = payload.get("days")
    if not isinstance(days, list):
        raise ValueError("days 字段不是列表")
    for day in days:
        if not isinstance(day, dict):
            continue
        usage_date = str(day.get("date", "")).strip()
        if not usage_date:
            continue
        items = day.get("data", [])
        if not isinstance(items, list):
            continue
        date_bucket = by_date.setdefault(usage_date, {})
        for item in items:
            if not isinstance(item, dict):
                continue
            model = str(item.get("model", "unknown")).strip() or "unknown"
            model_entry = date_bucket.setdefault(model, {"model": model, "usage": []})
            usages = item.get("usage", [])
            if not isinstance(usages, list):
                continue
            if is_cost:
                # DeepSeek 的费用接口沿用 Token 类型名，但 amount 表示人民币金额；
                # 归一为 cost_cny，避免下游把小数金额误算成 Token。
                cost = Decimal("0")
                for usage in usages:
                    if not isinstance(usage, dict) or usage.get("type") not in {
                        *TOKEN_TYPES,
                        "cost_cny",
                    }:
                        continue
                    try:
                        cost += _decimal(usage.get("amount"))
                    except ValueError:
                        config_manager.logger().warning("Skipped malformed DeepSeek cost row")
                model_entry["usage"].append({"type": "cost_cny", "amount": str(cost)})
                continue
            for usage in usages:
                if not isinstance(usage, dict) or usage.get("type") not in TOKEN_TYPES:
                    continue
                try:
                    amount = safe_int(usage.get("amount"))
                except (TypeError, ValueError):
                    continue
                model_entry["usage"].append({"type": usage["type"], "amount": amount})


def _merge_payloads(
    amount_payload: dict[str, Any] | None,
    cost_payload: dict[str, Any] | None,
) -> dict[str, Any]:
    by_date: dict[str, dict[str, dict[str, Any]]] = {}
    if amount_payload is not None:
        _append_usage(by_date, amount_payload, is_cost=False)
    if cost_payload is not None:
        _append_usage(by_date, cost_payload, is_cost=True)
    days = [
        {"date": usage_date, "data": list(models.values())}
        for usage_date, models in sorted(by_date.items())
    ]
    return {"days": days, "total": []}


class DeepSeekProvider(Provider):
    id = "deepseek"
    name = "DeepSeek"
    default_currency = "CNY"
    default_base = "https://platform.deepseek.com"
    official_api_hosts = {"platform.deepseek.com", "api.deepseek.com"}
    supports_daily_usage = True
    supports_cost = True
    supports_estimated_minute_usage = True
    supports_browser_credential_acquisition = True
    credential_acquisition_label = "平台 Token"
    stable_history_identity_prefix = "deepseek-jwt-v1-"
    supports_credential_history_adoption = True
    credential_fields = {
        "API_KEY": {
            "label": "API Key（可选）",
            "secret": True,
            "optional": True,
            "hint": "只查余额时仅填 API Key，无需网页登录；查看用量明细需平台登录。",
        },
        "AUTH": {
            "label": "Bearer Token",
            "secret": True,
            "browser_acquisition": True,
            "hint": "平台登录 Token；可粘贴原始值或完整 Bearer 值（推荐一键获取）",
        },
        "COOKIE": {
            "label": "Cookie",
            "secret": True,
            "optional": True,
            "multiline": True,
            "hint": "仅用于兼容旧版平台接口；新版用量接口仍需 Bearer Token",
        },
        "BASE": {
            "label": "平台地址",
            "secret": False,
            "hint": "默认 https://platform.deepseek.com",
        },
    }

    def __init__(self, config: Mapping[str, Any] | None = None) -> None:
        super().__init__(config)
        self._summary_cache: dict[str, Any] | None = None
        self._summary_error: Exception | None = None
        # 每个 Provider 独占 Cookie 和连接池，设置测试不能污染后台刷新会话。
        self._platform_session = platform_api.build_session()
        self._official_session = official_api.build_session()
        # 官方 Key 可独立查询余额，没有网页授权时不要尝试分时或历史同步。
        if self._balance_only():
            self.supports_daily_usage = False
            self.supports_estimated_minute_usage = False

    def _balance_only(self) -> bool:
        return bool(str(self.config_get("DEEPSEEK_API_KEY", "")).strip()) and not self._has_platform_credentials()

    def reset_refresh_cache(self) -> None:
        # 摘要仅在同一轮余额与摘要读取间复用；上一轮异常也不能污染下一轮。
        self._summary_cache = None
        self._summary_error = None

    def snapshot_identity(self) -> str:
        subject = platform_api.platform_token_subject(self.config_get("DEEPSEEK_AUTH", ""))
        if subject:
            # 登录 Token 会续签变化；JWT subject 才是同一平台账号的稳定身份。
            digest = hashlib.sha256(f"deepseek-platform:{subject}".encode()).hexdigest()
            return f"deepseek-jwt-v1-{digest}"
        return super().snapshot_identity()

    def legacy_snapshot_identity(self) -> str:
        """Return the pre-v1 credential fingerprint for one-time history adoption."""
        return super().snapshot_identity()

    def close(self) -> None:
        self._platform_session.close()
        self._official_session.close()

    @staticmethod
    def acquired_cookie_values(cookie: str) -> dict[str, str]:
        return {"COOKIE": browser_cookie.normalize_cookie(cookie)}

    @staticmethod
    def acquired_credential_values(value: str) -> dict[str, str]:
        authorization = platform_api.normalize_authorization(value)
        return {"AUTH": authorization} if authorization else {}

    @staticmethod
    def acquire_cookie_via_chrome(
        stop_event: threading.Event,
        use_edge: bool = False,
        user_data_dir: str | None = None,
    ) -> str:
        return browser_cookie.acquire_cookie_via_chrome(
            stop_event,
            acquire_url=_DEEPSEEK_ACQUIRE_URL,
            profile_name="deepseek-chrome",
            allowed_domains=("platform.deepseek.com", "deepseek.com"),
            cookie_names=None,
            empty_cookie_error="DEEPSEEK_COOKIE_EMPTY",
            use_edge=use_edge,
            user_data_dir=user_data_dir
            or str(config_manager.CONFIG_DIR / "deepseek-chrome"),
        )

    @staticmethod
    def acquire_credentials_via_chrome(
        stop_event: threading.Event,
        use_edge: bool = False,
        user_data_dir: str | None = None,
    ) -> str:
        session = browser_cookie.open_chrome_session(
            stop_event,
            acquire_url=_DEEPSEEK_ACQUIRE_URL,
            profile_name="deepseek-chrome",
            use_edge=use_edge,
            user_data_dir=user_data_dir
            or str(config_manager.CONFIG_DIR / "deepseek-chrome"),
        )
        try:
            if not stop_event.wait(timeout=180):
                raise RuntimeError("DEEPSEEK_AUTH_EMPTY")
            headers = session.capture_request_headers(
                url_prefix="https://platform.deepseek.com/api/v0/",
                timeout_seconds=10.0,
            )
            authorization = platform_api.normalize_authorization(
                next(
                    (
                        value
                        for key, value in headers.items()
                        if str(key).lower() == "authorization"
                    ),
                    "",
                )
            )
            if not authorization:
                raise RuntimeError("DEEPSEEK_AUTH_EMPTY")
            result = session.fetch_json(
                url="https://platform.deepseek.com/api/v0/users/get_user_summary",
                headers={
                    "Accept": "application/json",
                    "Authorization": authorization,
                    "x-client-platform": "web",
                },
                allowed_domains=("platform.deepseek.com", "deepseek.com"),
            )
            payload = result.payload
            if result.status_code in {401, 403} or not isinstance(payload, dict):
                raise RuntimeError("DEEPSEEK_AUTH_INVALID")
            data = payload.get("data")
            outer_code = payload.get("code", 0)
            biz_code = data.get("biz_code", 0) if isinstance(data, dict) else None
            biz_data = data.get("biz_data") if isinstance(data, dict) else None
            if (
                result.status_code != 200
                or outer_code not in (0, "0", None)
                or biz_code not in (0, "0", None)
                or not isinstance(biz_data, dict)
            ):
                raise RuntimeError("DEEPSEEK_AUTH_INVALID")
            return authorization
        finally:
            session.close()

    @staticmethod
    def describe_acquire_error(exc: Exception) -> str:
        code = str(exc) if isinstance(exc, RuntimeError) else "ACQUIRE_UNEXPECTED"
        messages = {
            "CHROME_NOT_FOUND": "未检测到 Chrome 或 Edge，请先安装浏览器，或手动粘贴平台 Token",
            "USER_DATA_DIR_FAILED": "无法创建浏览器用户数据目录",
            "NO_FREE_CDP_PORT": "无法分配浏览器调试端口",
            "CHROME_LAUNCH_FAILED": "浏览器启动失败，请检查权限或安全软件",
            "BROWSER_NOT_READY": "浏览器调试接口未就绪，请稍后重试",
            "DEEPSEEK_COOKIE_EMPTY": "当前浏览器会话尚未登录 DeepSeek，请登录后再采集",
            "DEEPSEEK_AUTH_EMPTY": "未捕获到 DeepSeek 平台 Token，请确认已登录后再点击完成采集",
            "DEEPSEEK_AUTH_INVALID": "捕获到的 DeepSeek 平台 Token 验证失败，请重新登录",
            "ACQUIRE_UNEXPECTED": "采集 DeepSeek 平台 Token 时出现未预期错误",
        }
        return messages.get(code, f"采集失败：{code}")

    def _has_platform_credentials(self) -> bool:
        return bool(
            str(self.config_get("DEEPSEEK_AUTH", "")).strip()
            or str(self.config_get("DEEPSEEK_COOKIE", "")).strip()
        )

    def is_configured(self) -> bool:
        return self._has_platform_credentials() or bool(
            str(self.config_get("DEEPSEEK_API_KEY", "")).strip()
        )

    def _summary(self) -> dict[str, Any]:
        # 同一轮余额和摘要共用一次平台请求，避免无 API Key 时重复拉取摘要。
        if self._summary_cache is None and self._summary_error is None:
            try:
                self._summary_cache = platform_api.get_user_summary(
                    self._config, session=self._platform_session
                )
            except Exception as exc:
                self._summary_error = exc
        if self._summary_error is not None:
            raise self._summary_error
        return self._summary_cache or {}

    def fetch_balance(self) -> tuple[ProviderBalance | None, FetchError | None]:
        official_warning: FetchError | None = None
        if str(self.config_get("DEEPSEEK_API_KEY", "")).strip():
            try:
                payload = official_api.get_balance(
                    self._config, session=self._official_session
                )
                infos = payload.get("balance_infos", [])
                if not isinstance(infos, list):
                    raise ValueError("balance_infos 字段不是列表")
                for info in infos:
                    if isinstance(info, dict) and info.get("currency") == "CNY":
                        return ProviderBalance("CNY", _decimal(info.get("total_balance"))), None
                raise ValueError("官方余额接口未返回人民币余额")
            except Exception as exc:
                if not self._has_platform_credentials():
                    # 保留官方接口的超时、权限等具体结果，不能把它改报为缺少网页登录。
                    return None, _fetch_error("账户余额", exc)
                config_manager.logger().warning(
                    "DeepSeek official balance unavailable: code=%s",
                    getattr(exc, "code", type(exc).__name__),
                )
                official_warning = FetchError(
                    "OFFICIAL_BALANCE_FALLBACK",
                    "账户余额",
                    "API Key 余额接口不可用，当前余额来自网页账户摘要",
                )

        if not self._has_platform_credentials():
            return None, FetchError("NOT_CONFIGURED", "账户余额", "未配置 DeepSeek 平台 Token/Cookie")
        try:
            summary = self._summary()
            wallets = summary.get("normal_wallets", [])
            if not isinstance(wallets, list):
                raise ValueError("normal_wallets 字段不是列表")
            for wallet in wallets:
                if isinstance(wallet, dict) and wallet.get("currency") == "CNY":
                    return ProviderBalance(
                        "CNY",
                        _decimal(wallet.get("balance")),
                        safe_int(wallet.get("token_estimation")),
                    ), official_warning
            return None, FetchError("NO_DATA", "账户余额", "DeepSeek 未返回人民币余额")
        except Exception as exc:
            return None, _fetch_error("账户余额", exc)

    def fetch_summary(self) -> tuple[ProviderSummary | None, FetchError | None]:
        if self._balance_only():
            return None, None
        if not self._has_platform_credentials():
            return None, FetchError("NOT_CONFIGURED", "账户摘要", "未配置 DeepSeek 平台 Token/Cookie")
        try:
            summary = self._summary()
            monthly_costs = summary.get("monthly_costs")
            month_cost: Decimal | None = None
            if isinstance(monthly_costs, list) and monthly_costs:
                first = monthly_costs[0]
                if isinstance(first, dict):
                    month_cost = _decimal(first.get("amount"))
            total_cost: Decimal | None = None
            total_costs = summary.get("total_costs")
            if isinstance(total_costs, list):
                for item in total_costs:
                    if isinstance(item, dict) and item.get("currency") == "CNY":
                        total_cost = _decimal(item.get("amount"))
                        break
            return ProviderSummary(
                month_cost=month_cost,
                month_tokens=(
                    safe_int(summary.get("monthly_token_usage"))
                    if "monthly_token_usage" in summary
                    else None
                ),
                total_cost=total_cost,
            ), None
        except Exception as exc:
            return None, _fetch_error("账户摘要", exc)

    def fetch_payloads(
        self, months: list[tuple[int, int]]
    ) -> tuple[list[dict[str, Any]], list[FetchError]]:
        if self._balance_only():
            return [], []
        if not self._has_platform_credentials():
            return [], [FetchError("NOT_CONFIGURED", "用量明细", "未配置 DeepSeek 平台 Token/Cookie")]
        payloads: list[dict[str, Any]] = []
        errors: list[FetchError] = []
        for month, year in dict.fromkeys(months):
            amount_data: dict[str, Any] | None = None
            cost_data: dict[str, Any] | None = None
            try:
                amount_data = platform_api.get_usage_amount(
                    month, year, self._config, session=self._platform_session
                )
            except Exception as exc:
                errors.append(_fetch_error("Token 明细", exc))
            try:
                cost_data = platform_api.get_usage_cost(
                    month, year, self._config, session=self._platform_session
                )
            except Exception as exc:
                errors.append(_fetch_error("费用明细", exc))
            if amount_data is None and cost_data is None:
                continue
            try:
                payload = _merge_payloads(amount_data, cost_data)
                payload["_month"] = (month, year)
                payload["_complete"] = amount_data is not None and cost_data is not None
                payloads.append(payload)
            except Exception as exc:
                errors.append(_fetch_error("用量解析", exc))
        return payloads, errors


__all__ = ["DeepSeekProvider"]
