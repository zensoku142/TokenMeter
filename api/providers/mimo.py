"""Xiaomi MiMo platform provider.

Uses the platform API at ``platform.xiaomimimo.com`` to fetch balance,
monthly usage summary, and per-day usage details — all authenticated via
browser cookie.

A ``acquire_cookie_via_chrome`` helper is provided so the settings dialog
can launch the user's own Chrome/Edge and let them log in through the
browser, then return the required ``api-platform_*`` cookie strings
directly back into the credential UI. That helper uses only the Python
standard library (``subprocess``, ``http.client``, ``socket``, ``json``)
and does not require Playwright or any third-party package.
"""

from __future__ import annotations

import threading
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import (
    parse_qsl,
    urlencode,
    unquote,
    urlsplit,
    urlunsplit,
)

import requests

from config import runtime as config_manager
from api import browser_cookie
from api.providers.base import (
    FetchError,
    Provider,
    ProviderBalance,
    ProviderSummary,
    build_session,
    _decimal,
)

_MIMO_PLATFORM = "https://platform.xiaomimimo.com"
# 浏览器获取 Cookie 时打开的目标页面。
MIMO_ACQUIRE_URL = f"{_MIMO_PLATFORM}/console/usage"
# 需要从浏览器上下文中提取的 cookie 名称；与 cookie_tool 保持一致。
MIMO_ACQUIRE_KEYS = (
    "api-platform_ph",
    "api-platform_serviceToken",
    "api-platform_slh",
    "userId",
)
# 匹配 ``domain`` 字段；MiMo 平台 cookie 落在平台域名或其子域上。
MIMO_ACQUIRE_DOMAINS = ("platform.xiaomimimo.com", ".xiaomimimo.com", ".platform.xiaomimimo.com")


@dataclass(frozen=True)
class _BrowserContextResult:
    """Validated MiMo response and refreshed browser cookie snapshot.

    This object is intentionally short-lived. Its credential fields must not be
    logged, rendered, or persisted unless a direct Cookie-only request succeeds.
    """

    data: Any
    cookie: str
    api_platform_ph: str


class MiMoProvider(Provider):
    id = "mimo"
    name = "小米 MiMo"
    default_currency = "CNY"
    default_base = _MIMO_PLATFORM
    official_api_hosts = {"platform.xiaomimimo.com"}
    # TokenScope2 的接口会同时返回余额 (balance)、月度费用和逐日用量，
    # 所以这里把 supports 开关打开，让 data.store 可以走通用路径，
    # 与 DeepSeek 一致聚合 today_cost_cny / today_tokens / daily_usage。
    supports_daily_usage = True
    supports_cost = True
    supports_estimated_minute_usage = True
    supports_cookie_acquisition = True
    credential_fields = {
        "COOKIE": {
            "label": "Cookie",
            "secret": True,
            "multiline": True,
            "hint": "登录 platform.xiaomimimo.com 后复制浏览器 Cookie",
        },
        "API_PLATFORM_PH": {
            "label": "api-platform_ph",
            "secret": False,
            "hint": "浏览器请求 URL 中 ?api-platform_ph= 后面的值",
        },
        "API_KEY": {
            "label": "推理 API Key（用量查询不使用）",
            "secret": True,
            "optional": True,
            "hint": "仅保留旧配置，不会发送到控制台用量接口",
        },
        "BASE": {
            "label": "平台地址",
            "secret": False,
            "hint": "默认 https://platform.xiaomimimo.com",
        },
    }

    def __init__(self, config: Mapping[str, Any] | None = None) -> None:
        super().__init__(config)
        # MiMo 唯一的 POST 是月度用量明细查询，不修改账户状态，可安全保留瞬时失败重试。
        self._session = build_session(retry_post=True)
        self._browser_cookie = ""
        self._browser_api_platform_ph = ""
        self._recovery_error = ""

    def reset_refresh_cache(self) -> None:
        self._recovery_error = ""

    def close(self) -> None:
        self._session.close()

    # ------------------------------------------------------------------ helpers
    normalize_cookie = staticmethod(browser_cookie.normalize_cookie)

    @staticmethod
    def extract_cookie_value(raw: str, name: str) -> str:
        """在 ``k=v; k2=v2`` 字符串中定位 ``name`` 的值。

        会去掉值周围的双引号；未找到返回空字符串。对 ``api-platform_ph``
        这类值可能含 ``/``、``=``、百分编码，因此按第一个 ``=`` 分割。
        """
        for token in " ".join(str(raw).splitlines()).split(";"):
            token = token.strip()
            if not token or "=" not in token:
                continue
            key, _, value = token.partition("=")
            if key.strip() == name:
                return value.strip().strip('"')
        return ""

    @staticmethod
    def acquired_cookie_values(cookie: str) -> dict[str, str]:
        normalized = browser_cookie.normalize_cookie(cookie)
        return {
            "COOKIE": normalized,
            "API_PLATFORM_PH": MiMoProvider.extract_cookie_value(
                normalized, "api-platform_ph"
            ),
        }

    def is_configured(self) -> bool:
        # 推理 Key 不参与用量查询，单独保留旧 Key 时不应触发空会话续期。
        return bool(self._cookie_value())

    def _cookie_value(self) -> str:
        return self._browser_cookie or str(self.config_get("MIMO_COOKIE", "")).strip()

    def _api_platform_ph_value(self) -> str:
        cookie_ph = self.extract_cookie_value(self.normalize_cookie(self._cookie_value()), "api-platform_ph")
        if cookie_ph:
            return cookie_ph
        return self._browser_api_platform_ph or str(
            self.config_get("MIMO_API_PLATFORM_PH", "")
        ).strip()

    # --------------------------------------------------------- chrome helpers
    @staticmethod
    def default_user_data_dir() -> str:
        """返回浏览器独立用户数据目录（默认 ``%APPDATA%/TokenSpider/mimo-chrome``）。"""
        return str(config_manager.CONFIG_DIR / "mimo-chrome")

    # 保留原有静态方法入口，避免与实际采集使用的浏览器探测逻辑分叉。
    find_chrome_executable = staticmethod(browser_cookie.find_chrome_executable)
    pick_free_cdp_port = staticmethod(browser_cookie.pick_free_cdp_port)

    @staticmethod
    def acquire_cookie_via_chrome(
        stop_event: threading.Event,
        use_edge: bool = False,
        user_data_dir: str | None = None,
        auto_collect: bool = False,
        headless: bool = False,
        total_timeout_seconds: float | None = None,
    ) -> str:
        return browser_cookie.acquire_cookie_via_chrome(
            stop_event,
            acquire_url=MIMO_ACQUIRE_URL,
            profile_name="mimo-chrome",
            allowed_domains=("xiaomimimo.com",),
            # Manual collection keeps every valid first-party cookie. MiMo can
            # add session fields without TokenMeter silently dropping them.
            cookie_names=None if not auto_collect else MIMO_ACQUIRE_KEYS,
            empty_cookie_error="MIMO_COOKIE_EMPTY",
            use_edge=use_edge,
            user_data_dir=user_data_dir or MiMoProvider.default_user_data_dir(),
            auto_collect=auto_collect,
            headless=headless,
            total_timeout_seconds=total_timeout_seconds,
        )

    @staticmethod
    def _browser_headers(headers: dict[str, str]) -> dict[str, str]:
        """Keep only authentication-relevant headers for a same-origin fetch."""

        result: dict[str, str] = {"accept": "*/*", "content-type": "application/json", "x-timezone": "Asia/Shanghai"}
        for name, value in headers.items():
            normalized = str(name).lower()
            if normalized == "authorization" or normalized.startswith("x-"):
                result[str(name)] = str(value)
        return result

    @staticmethod
    def _append_ph(url: str, ph: str) -> str:
        value = ph.strip().strip('"').strip()
        if not value:
            return url
        parsed = urlsplit(url)
        query = [
            (name, item)
            for name, item in parse_qsl(parsed.query, keep_blank_values=True)
            if name != "api-platform_ph"
        ]
        # 浏览器复制值可能已经包含 %XX；先解码再统一编码，可阻止 &, # 等字符改写查询结构。
        query.append(("api-platform_ph", unquote(value)))
        return urlunsplit(parsed._replace(query=urlencode(query)))

    @classmethod
    def _check_browser_response(cls, status_code: int, payload: Any) -> Any:
        if status_code == 403:
            raise RuntimeError("PERMISSION_DENIED")
        if status_code == 401:
            raise RuntimeError("AUTH_EXPIRED")
        if status_code == 429:
            raise RuntimeError("RATE_LIMITED")
        if status_code >= 500:
            raise RuntimeError("SERVER_ERROR")
        if not 200 <= status_code < 300:
            raise RuntimeError(f"HTTP_{status_code}")
        if not isinstance(payload, dict):
            raise RuntimeError("INVALID_RESPONSE")
        if payload.get("code") in (401, "401"):
            raise RuntimeError("AUTH_EXPIRED")
        if payload.get("code") not in (0, "0", None):
            raise RuntimeError("API_ERROR")
        data = payload.get("data")
        if not isinstance(data, (dict, list)):
            raise RuntimeError("INVALID_RESPONSE")
        return data

    @classmethod
    def _fetch_browser_context(
        cls,
        *,
        path: str,
        body: dict[str, Any] | None = None,
        base_url: str = _MIMO_PLATFORM,
        stop_event: threading.Event | None = None,
        user_data_dir: str | None = None,
        headless: bool = True,
    ) -> _BrowserContextResult:
        """Fetch one API endpoint inside the retained MiMo browser profile."""

        event = stop_event or threading.Event()
        session = browser_cookie.open_chrome_session(
            event,
            acquire_url=MIMO_ACQUIRE_URL,
            profile_name="mimo-chrome",
            user_data_dir=user_data_dir or cls.default_user_data_dir(),
            headless=headless,
        )
        try:
            # Reloading lets the site refresh a browser-only session before we
            # issue our own request. The captured values never leave memory.
            request_headers = session.capture_request_headers(
                url_prefix=f"{base_url}/api/",
                timeout_seconds=5.0,
            )
            cookie_before = session.cookies(allowed_domains=("xiaomimimo.com",))
            ph = cls.extract_cookie_value(cookie_before, "api-platform_ph")
            response = session.fetch_json(
                url=cls._append_ph(f"{base_url}{path}", ph),
                method="POST" if body is not None else "GET",
                body=body,
                headers=cls._browser_headers(request_headers),
                allowed_domains=("xiaomimimo.com",),
            )
            data = cls._check_browser_response(response.status_code, response.payload)
            fresh_ph = cls.extract_cookie_value(response.cookie, "api-platform_ph") or ph
            return _BrowserContextResult(data, response.cookie, fresh_ph)
        finally:
            session.close()

    @classmethod
    def recover_verified_cookie_via_chrome(
        cls,
        stop_event: threading.Event,
        *,
        headless: bool = True,
        user_data_dir: str | None = None,
    ) -> str:
        """Return a complete Cookie snapshot only after a browser-side API success."""

        context = cls._fetch_browser_context(
            path="/api/v1/balance",
            stop_event=stop_event,
            user_data_dir=user_data_dir,
            headless=headless,
        )
        if not context.cookie:
            raise RuntimeError("MIMO_COOKIE_EMPTY")
        return context.cookie

    @classmethod
    def is_direct_cookie_usable(cls, cookie: str) -> bool:
        """Return whether a collected Cookie can be replayed outside Chromium.

        A browser-only session is still useful to the fallback path, but must not
        overwrite the stored Cookie credentials as if it were replayable.
        """

        normalized = cls.normalize_cookie(cookie)
        if not normalized:
            return False
        provider = cls(
            {
                "MIMO_COOKIE": normalized,
                "MIMO_API_PLATFORM_PH": cls.extract_cookie_value(
                    normalized, "api-platform_ph"
                ),
                "MIMO_BASE": _MIMO_PLATFORM,
            }
        )
        try:
            response = provider._session.get(
                provider._url("/api/v1/balance"),
                headers=provider._platform_headers(),
                timeout=(5, 15),
            )
            provider._check_response(response)
            return True
        except (requests.RequestException, RuntimeError, ValueError, TypeError):
            return False
        finally:
            provider.close()

    # ---------------------------------------------------------- chrome errors
    ACQUIRE_ERROR_MESSAGES = {
        "CHROME_NOT_FOUND": "未检测到 Chrome 或 Edge，请先安装浏览器，或手动粘贴 Cookie",
        "USER_DATA_DIR_FAILED": "无法创建浏览器用户数据目录",
        "NO_FREE_CDP_PORT": "无法分配调试端口（9222~9322）",
        "CHROME_LAUNCH_FAILED": "浏览器启动失败，请检查权限或安全软件是否拦截",
        "BROWSER_NOT_READY": "浏览器调试接口未就绪，请稍后重试",
        "CDP_CONN_CLOSED": "浏览器调试连接意外关闭",
        "CDP_WS_HANDSHAKE_FAILED": "浏览器调试握手失败",
        "CDP_INVALID_JSON": "浏览器调试返回非 JSON 响应",
        "CDP_UNEXPECTED_FRAME": "浏览器调试返回未预期帧类型",
        "CDP_INVALID_RESPONSE": "浏览器调试返回 cookies 结构异常",
        "CDP_UNEXPECTED_RESPONSE": "浏览器调试响应字段缺失",
        "CDP_PAYLOAD_TOO_LARGE": "调试请求体积过大",
        "CDP_COMMAND_FAILED": "浏览器无法执行 MiMo 会话验证请求",
        "CDP_COMMAND_TIMEOUT": "浏览器会话验证超时",
        "CDP_HTTP_404": "调试接口未就绪（404）",
        "MIMO_COOKIE_EMPTY": "当前浏览器会话尚未登录 MiMo，请登录后再采集",
        "AUTH_EXPIRED": "MiMo 浏览器会话未能通过平台验证，请在专用浏览器中重新登录后重试",
        "BROWSER_CONTEXT_ONLY": "MiMo 会话仅能在专用浏览器中使用，Cookie 不会覆盖当前配置",
        "ACQUIRE_UNEXPECTED": "采集 Cookie 时出现未预期错误",
    }

    @classmethod
    def describe_acquire_error(cls, exc: Exception) -> str:
        code = str(exc) if isinstance(exc, RuntimeError) else "ACQUIRE_UNEXPECTED"
        return cls.ACQUIRE_ERROR_MESSAGES.get(code, f"采集失败：{code}")

    def _base_url(self) -> str:
        custom = str(self.config_get("MIMO_BASE", "")).strip()
        # 迁移早期版本默认指向 api.xiaomimimo.com；用量/余额端点只在 platform
        # platform.xiaomimimo.com 提供，因此把旧默认值替换为当前默认值。
        if custom in {"https://api.xiaomimimo.com", "api.xiaomimimo.com"}:
            custom = ""
        return custom or _MIMO_PLATFORM

    def _platform_headers(self) -> dict[str, str]:
        cookie_raw = self._cookie_value()
        cookie = self.normalize_cookie(cookie_raw)
        # 若 Cookie 中已经自带 ``api-platform_ph``，以它为准，不再向 Cookie
        # 头注入额外值；否则尝试从 ``MIMO_API_PLATFORM_PH`` 注入。两种方式
        # 只会取一个，避免在 Cookie 中出现重复的 api-platform_ph 项。
        ph = self.extract_cookie_value(cookie, "api-platform_ph")
        if not ph:
            ph = self._api_platform_ph_value()
            if ph:
                # 去外层引号，防止把 """" 拼到请求头里。
                ph_decoded = ph.strip().strip('"').strip().replace("%2F", "/").replace("%3D", "=")
                cookie = f'{cookie}; api-platform_ph="{ph_decoded}"'
        return {
            "accept": "*/*",
            "accept-language": "zh",
            "content-type": "application/json",
            "x-timezone": "Asia/Shanghai",
            "origin": self._base_url(),
            "sec-ch-ua": '"Google Chrome";v="149", "Chromium";v="149", '
            '"Not)A;Brand";v="24"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            "sec-fetch-site": "same-origin",
            "cookie": cookie,
            "referer": f"{self._base_url()}/console/usage",
            "user-agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/149.0.0.0 Safari/537.36"
            ),
        }

    def _url(self, path: str) -> str:
        """构造完整 URL，并安全附加 ``api-platform_ph``。"""
        base = self._base_url()
        url = f"{base}{path}"
        ph = self._api_platform_ph_value()
        return self._append_ph(url, ph)

    def _get(self, path: str) -> Any:
        if not self.is_configured():
            raise RuntimeError("NOT_CONFIGURED")
        try:
            response = self._session.get(
                self._url(path),
                headers=self._platform_headers(),
                timeout=(5, 15),
            )
        except requests.Timeout as exc:
            raise RuntimeError("NETWORK_TIMEOUT") from exc
        except requests.RequestException as exc:
            raise RuntimeError("NETWORK_ERROR") from exc
        try:
            return self._check_response(response)
        except RuntimeError as exc:
            if str(exc) != "AUTH_EXPIRED":
                raise
        return self._recover_request(path)

    def _post(self, path: str, body: dict[str, Any]) -> Any:
        if not self.is_configured():
            raise RuntimeError("NOT_CONFIGURED")
        try:
            response = self._session.post(
                self._url(path),
                json=body,
                headers=self._platform_headers(),
                timeout=(5, 15),
            )
        except requests.Timeout as exc:
            raise RuntimeError("NETWORK_TIMEOUT") from exc
        except requests.RequestException as exc:
            raise RuntimeError("NETWORK_ERROR") from exc
        try:
            return self._check_response(response)
        except RuntimeError as exc:
            if str(exc) != "AUTH_EXPIRED":
                raise
        return self._recover_request(path, body)

    def _recover_request(self, path: str, body: dict[str, Any] | None = None) -> Any:
        # 同一轮可能还要读摘要和多个历史月份。恢复失败后只保留错误，避免反复启动浏览器。
        if self._recovery_error:
            raise RuntimeError(self._recovery_error)
        try:
            return self._fetch_in_browser(path=path, body=body)
        except RuntimeError as recovery_exc:
            code = str(recovery_exc)
            # 只有复核也明确拒绝登录才算失效。浏览器未就绪、验证超时等都不能证明账号已退出。
            if code in {"AUTH_EXPIRED", "MIMO_COOKIE_EMPTY"}:
                self._recovery_error = "AUTH_EXPIRED"
            elif code in {
                "NETWORK_ERROR", "NETWORK_TIMEOUT", "RATE_LIMITED", "SERVER_ERROR",
                "INVALID_RESPONSE", "PERMISSION_DENIED",
            }:
                self._recovery_error = code
            else:
                self._recovery_error = "UNKNOWN_ERROR"
            raise RuntimeError(self._recovery_error) from recovery_exc

    def _fetch_in_browser(self, *, path: str, body: dict[str, Any] | None = None) -> Any:
        """Use the retained browser only after the normal Cookie request is rejected."""

        account = self.extract_cookie_value(self._cookie_value(), "userId")
        # 浏览器由多个账户共用；无法确认同一 userId 时不能把浏览器数据记到原账户。
        if not account:
            raise RuntimeError("AUTH_EXPIRED")
        context = self._fetch_browser_context(path=path, body=body, base_url=self._base_url())
        if self.extract_cookie_value(context.cookie, "userId") != account:
            raise RuntimeError("AUTH_EXPIRED")
        # Keep a fresh, complete snapshot for this provider instance. It can make
        # subsequent direct requests work, but is never persisted implicitly.
        self._browser_cookie = context.cookie
        self._browser_api_platform_ph = context.api_platform_ph
        return context.data

    @staticmethod
    def _check_response(response: requests.Response) -> Any:
        if response.status_code == 403:
            raise RuntimeError("PERMISSION_DENIED")
        if response.status_code == 401:
            raise RuntimeError("AUTH_EXPIRED")
        if response.status_code == 429:
            raise RuntimeError("RATE_LIMITED")
        if response.status_code >= 500:
            raise RuntimeError("SERVER_ERROR")
        if not response.ok:
            raise RuntimeError(f"HTTP_{response.status_code}")
        try:
            payload = response.json()
        except requests.JSONDecodeError as exc:
            raise RuntimeError("INVALID_RESPONSE") from exc
        if not isinstance(payload, dict):
            raise RuntimeError("INVALID_RESPONSE")
        if payload.get("code") in (401, "401"):
            raise RuntimeError("AUTH_EXPIRED")
        if payload.get("code") not in (0, "0", None):
            raise RuntimeError("API_ERROR")
        data = payload.get("data")
        if not isinstance(data, (dict, list)):
            raise RuntimeError("INVALID_RESPONSE")
        return data

    @staticmethod
    def _error(source: str, exc: Exception) -> FetchError:
        code = str(exc)
        messages = {
            "NOT_CONFIGURED": "尚未配置 MiMo Cookie",
            "AUTH_EXPIRED": "MiMo 登录状态已失效，请重新复制 Cookie",
            "PERMISSION_DENIED": "MiMo 拒绝访问，请检查账户权限",
            "NETWORK_TIMEOUT": "连接 MiMo 超时",
            "NETWORK_ERROR": "无法连接 MiMo",
            "RATE_LIMITED": "MiMo 请求过于频繁，请稍后重试",
            "SERVER_ERROR": "MiMo 服务暂时异常",
            "INVALID_RESPONSE": "MiMo 返回结构已变化",
            "UNKNOWN_ERROR": "MiMo 暂时无法复核登录状态，稍后自动重试",
            "API_ERROR": "MiMo 返回业务错误",
        }
        return FetchError(code, source, messages.get(code, f"MiMo 请求失败（{code}）"))

    # -------------------------------------------------------------- fetches
    def fetch_balance(self) -> tuple[ProviderBalance | None, FetchError | None]:
        try:
            data = self._get("/api/v1/balance")
        except Exception as exc:
            return None, self._error("MiMo 余额", exc)
        balance_str = str(data.get("balance", "0") or "0")
        currency = str(data.get("currency", "CNY") or "CNY")
        balance = _decimal(balance_str)
        # 账户为按量付费模式时，平台不返回套餐剩余 token；
        # 以 amount 作为余额主字段，让 UI 的账户余额/费用部分正常展示。
        return ProviderBalance(
            currency=currency,
            amount=balance,
            token_estimate=0,
        ), None

    def fetch_summary(self) -> tuple[ProviderSummary | None, FetchError | None]:
        try:
            data = self._get("/api/v1/usage")
        except Exception as exc:
            return None, self._error("MiMo 用量", exc)
        cost_usage = data.get("costUsage") or {}
        token_usage = data.get("tokenUsage") or {}
        month_cost = _decimal(cost_usage.get("currentMonthCost"))
        month_tokens = int(str(token_usage.get("totalToken", 0) or 0))
        return ProviderSummary(
            month_cost=month_cost,
            month_tokens=month_tokens,
            remaining_tokens=0,
        ), None

    def fetch_payloads(
        self, months: list[tuple[int, int]]
    ) -> tuple[list[dict[str, Any]], list[FetchError]]:
        """抓取指定月份的每日用量，合并为标准 ``{days, total}`` 结构。

        每一行包含：date/model/consumedAmount/inputHitToken/inputMissToken/
        outputToken/totalToken。按日期聚合后交给 data.store 做统一展示。
        """
        payloads: list[dict[str, Any]] = []
        errors: list[FetchError] = []
        for month, year in sorted(set(months)):
            try:
                rows = self._post(
                    "/api/v1/usage/detail/list",
                    {"year": year, "month": month},
                )
            except RuntimeError as exc:
                errors.append(self._error("MiMo 用量明细", exc))
                continue
            except Exception as exc:
                errors.append(self._error("MiMo 用量明细", exc))
                continue
            if not isinstance(rows, list):
                errors.append(FetchError("INVALID_RESPONSE", "MiMo 用量明细", "返回格式错误"))
                continue
            by_date: dict[str, dict[str, Any]] = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                day_str = str(row.get("date", ""))
                if not day_str:
                    continue
                if day_str not in by_date:
                    by_date[day_str] = {"date": day_str, "data": []}
                model = str(row.get("model", "unknown"))
                consumed = str(row.get("consumedAmount", "0") or "0")
                input_hit = int(row.get("inputHitToken", 0) or 0)
                input_miss = int(row.get("inputMissToken", 0) or 0)
                output = int(row.get("outputToken", 0) or 0)
                by_date[day_str]["data"].append({
                    "model": model,
                    "usage": [
                        {"type": "PROMPT_CACHE_HIT_TOKEN", "amount": str(input_hit)},
                        {"type": "PROMPT_CACHE_MISS_TOKEN", "amount": str(input_miss)},
                        {"type": "RESPONSE_TOKEN", "amount": str(output)},
                        {"type": "cost_cny", "amount": consumed},
                    ],
                })
            days = sorted(by_date.values(), key=lambda d: d["date"])
            payloads.append(
                {
                    "days": days,
                    "total": [],
                    "_month": (month, year),
                    "_complete": True,
                }
            )
        return payloads, errors


__all__ = ["MiMoProvider"]
