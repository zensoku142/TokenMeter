"""One Google connection, with independent quota windows for each available client."""

from __future__ import annotations

import hashlib
from dataclasses import replace

from api.providers.antigravity import AntigravityProvider
from api.providers.base import FetchError, Provider, ProviderQuota
from api.providers.gemini import GeminiProvider
from api.providers.magpie import GeminiWebProvider


class GoogleProvider(Provider):
    # 沿用原 ID，让已有 Antigravity 的缓存、细环和快捷入口继续生效。
    id = "antigravity"
    name = "Gemini"
    supports_subscription_quota = True
    dashboard_url = AntigravityProvider.dashboard_url
    support_description = AntigravityProvider.support_description
    credential_fields = {
        **AntigravityProvider.credential_fields,
        "WEB_MAGPIE_USER": {
            **GeminiWebProvider.credential_fields["MAGPIE_USER"],
            "label": "Gemini Web · Magpie 账号（可选）",
            "config_key": "GEMINI_WEB_MAGPIE_USER",
        },
        **{field: {**meta, "config_key": f"GEMINI_{field}"} for field, meta in GeminiProvider.credential_fields.items()},
    }

    def __init__(self, config=None):
        super().__init__(config)
        self.sources = []
        for client in (AntigravityProvider, GeminiWebProvider, GeminiProvider):
            # 独立账户档案只读明确填写的来源，不能混入其他客户端的默认登录。
            if self.config_get("_ACCOUNT_PROFILE_ID") and not any(
                self.config_get(f"{client.id.upper()}_{field}") for field in client.credential_fields
                if field != "PROJECT_ID"
            ):
                continue
            self.sources.append(client(config))

    def close(self) -> None:
        for source in self.sources:
            source.close()

    def is_configured(self) -> bool:
        return any(source.is_configured() for source in self.sources)

    def snapshot_identity(self) -> str:
        # 任一来源无法区分账号时，仅显示当前读数。新增、删减或切换登录都应使组合缓存失效。
        keys = [(source.id, source.snapshot_identity()) for source in self.sources if source.is_configured()]
        if not keys or not all(key for _, key in keys):
            return ""
        if len(keys) == 1:
            return keys[0][1]
        return hashlib.sha256(repr(keys).encode()).hexdigest()

    def fetch_quota(self) -> tuple[ProviderQuota | None, FetchError | None]:
        results = []
        errors = []
        for source in self.sources:
            if not source.is_configured():
                continue
            quota, error = source.fetch_quota()
            if error:
                errors.append(error)
            if quota:
                results.append((source, quota))
        if not results:
            return None, errors[0] if errors else FetchError("NOT_CONFIGURED", self.name, self.support_description)

        # 主卡和细环跟随首个有效来源，各来源独立标识；保留具体模型和周期，绝不合计百分比。
        primary, first = results[0]
        windows = []
        for source, quota in results:
            for window in quota.windows:
                if source.id == "gemini_web":
                    window = replace(window, id="web-" + window.id.removeprefix("web-"), title=f"Gemini Web · {window.title}")
                elif source.id == "gemini":
                    window = replace(window, id="cli:" + window.id, title=f"Gemini CLI · {window.title}")
                windows.append(window)
        # 单个客户端过期不能触发整个连接的认证暂停，其他可用额度应继续刷新。
        warning = replace(errors[0], code="PARTIAL_QUOTA") if errors else None
        label = first.account_label
        if primary.id != "antigravity":
            label = " · ".join(filter(None, (primary.name, label)))
        return replace(first, windows=tuple(windows), account_label=label, statistics_error=warning), None
