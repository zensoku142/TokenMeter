"""Read Antigravity model limits from the desktop app, CLI or a local snapshot."""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone
from functools import cached_property, lru_cache
from os import get_exec_path
from pathlib import Path
from typing import Any

from api import antigravity_desktop
from api.providers.base import FetchError, Provider, ProviderQuota, QuotaMetric, QuotaWindow
from api.providers.magpie import magpie_identity, magpie_quota

_LIMITS = {
    "gemini-5h": ("Gemini · 5 小时额度", 300),
    "gemini-weekly": ("Gemini · 周额度", 10_080),
    "3p-5h": ("Claude/GPT · 5 小时额度", 300),
    "3p-weekly": ("Claude/GPT · 周额度", 10_080),
}


def _run_agy(executable: Path, *args: str) -> bytes:
    # 仅在用户主目录运行固定的只读命令，不加载当前工程的配置，不打开交互终端。
    result = subprocess.run(
        [str(executable), *args], cwd=Path.home(), stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True,
        timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return result.stdout


@lru_cache(maxsize=4)
def _supports_usage(executable: Path, modified_ns: int) -> bool:
    # 旧版可能把未知子命令当作提示词。仅在安装或更新后查版本，日常刷新只跑一次 usage。
    version = re.search(rb"\b[vV]?(\d+)\.(\d+)\.(\d+)\b", _run_agy(executable, "--version"))
    return bool(version and tuple(map(int, version.groups())) >= (1, 5, 22))


class AntigravityProvider(Provider):
    id = "antigravity"
    name = "Antigravity"
    supports_subscription_quota = True
    support_description = "打开并登录 Antigravity 桌面版，保持运行，直接点“测试连接”。无需安装 CLI 或填写凭据。"
    dashboard_url = "https://antigravity.google/docs/cli/commands/usage/"
    credential_fields = {
        "STATUSLINE_FILE": {
            "label": "状态栏快照文件（可选）", "secret": False, "optional": True,
            "hint": "留空自动识别桌面版或 CLI。指定文件后仅读取该快照，15 分钟后过期。",
        },
        "MAGPIE_USER": {
            "label": "Magpie 账号（可选）", "secret": False, "optional": True,
            "hint": "填入账号名可改用本机 Magpie 额度。快照文件优先。",
        },
    }

    def _snapshot_path(self) -> Path:
        value = str(self.config_get("ANTIGRAVITY_STATUSLINE_FILE", "")).strip()
        return Path(value).expanduser() if value else Path.home() / ".gemini" / "antigravity-cli" / "tokenmeter-usage.json"

    @cached_property
    def _desktop_hub(self) -> Path | None:
        # 显式指定的文件或 Magpie 账号不能被正在运行的另一个登录覆盖。
        if any(str(self.config_get(key, "")).strip() for key in (
            "ANTIGRAVITY_STATUSLINE_FILE", "ANTIGRAVITY_MAGPIE_USER",
        )):
            return None
        return antigravity_desktop.active_hub()

    @cached_property
    def _use_magpie(self) -> bool:
        # 显式来源优先。自动发现时仅在没有原生来源的情况下读取 Magpie，失败后不串用别的账号。
        if str(self.config_get("ANTIGRAVITY_STATUSLINE_FILE", "")).strip():
            return False
        if str(self.config_get("ANTIGRAVITY_MAGPIE_USER", "")).strip():
            return True
        return not self._desktop_hub and not self._cli_path and not self._snapshot_path().is_file() and bool(magpie_identity(self))

    @cached_property
    def _cli_path(self) -> Path | None:
        if str(self.config_get("ANTIGRAVITY_STATUSLINE_FILE", "")).strip():
            return None
        # 只在绝对安装目录查找原生程序，排除当前目录隐式搜索和同名批处理文件。
        directories = [Path.home() / ".local" / "bin"]
        if os.environ.get("LOCALAPPDATA"):
            directories.insert(0, Path(os.environ["LOCALAPPDATA"]) / "agy" / "bin")
        directories.extend(map(Path, get_exec_path()))
        for directory in directories:
            if directory.is_absolute() and not directory.drive.startswith("\\\\") and (directory / "agy.exe").is_file():
                return directory / "agy.exe"
        return None

    def is_configured(self) -> bool:
        try:
            if self._use_magpie:
                return bool(magpie_identity(self))
            return self._desktop_hub is not None or self._cli_path is not None or self._snapshot_path().is_file()
        except OSError:
            return False

    def _read_snapshot(self) -> tuple[dict[str, Any], datetime]:
        with self._snapshot_path().open("rb") as handle:
            raw = handle.read(64 * 1024 + 1)
        if len(raw) > 64 * 1024:
            raise ValueError("Snapshot too large")
        payload = json.loads(raw)
        if (
            not isinstance(payload, dict) or type(payload.get("schema_version")) is not int
            or payload["schema_version"] != 1 or payload.get("product") != self.id
            or not isinstance(payload.get("quota"), dict) or len(payload["quota"]) > 64
        ):
            raise ValueError("Invalid snapshot")
        observed = datetime.fromisoformat(str(payload.get("observed_at", "")).replace("Z", "+00:00"))
        if observed.tzinfo is None or observed > datetime.now(timezone.utc) + timedelta(minutes=1):
            raise ValueError("Invalid observation time")
        return payload, observed.astimezone(timezone.utc)

    def snapshot_identity(self) -> str:
        try:
            if self._use_magpie:
                return magpie_identity(self)
            # 桌面版和 CLI 的额度响应均无稳定账号标识，只显示本轮读数。
            if self._desktop_hub or self._cli_path:
                return ""
            payload, _ = self._read_snapshot()
            scope = payload.get("account_scope")
            if not isinstance(scope, str) or not scope.strip():
                return ""
            # 文件位置和账号共同隔离缓存；没有账号字段时只显示本轮读数，不复用跨会话缓存。
            identity = [str(self._snapshot_path().resolve()), scope.strip()]
            return hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        except (OSError, ValueError, TypeError, OverflowError, RecursionError):
            return ""

    @staticmethod
    def _error(code: str) -> FetchError:
        messages = {
            "NOT_CONFIGURED": "未检测到可用的反重力连接，请打开并登录 Antigravity 桌面版后重试",
            "DESKTOP_ERROR": "反重力桌面服务暂不可用，请确认已登录并保持桌面版运行后刷新",
            "DESKTOP_EMPTY": "反重力桌面版未返回可用额度，请在桌面版查看模型额度后刷新",
            "CLI_VERSION": "请更新 Antigravity CLI 至 1.5.22 或更高版本",
            "CLI_ERROR": "请用 Google 账号登录 Antigravity CLI，并确认 agy usage --json 可以运行",
            "NETWORK_TIMEOUT": "Antigravity CLI 查询超时，请稍后重试",
            "FILE_ERROR": "无法读取 Antigravity 状态栏快照文件",
            "INVALID_RESPONSE": "Antigravity 额度数据格式无效",
            "NO_DATA": "Antigravity 尚未提供额度，请在 CLI 中使用 /usage 后刷新",
            "STALE_DATA": "Antigravity 状态栏超过 15 分钟未更新，请在 CLI 中使用 /usage 后刷新",
        }
        return FetchError(code, "Antigravity 额度", messages[code])

    @staticmethod
    def _read_usage(executable: Path) -> dict[str, Any]:
        raw = _run_agy(executable, "usage", "--json")
        if len(raw) > 1024 * 1024:
            raise ValueError("Invalid usage size")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError("Invalid usage")
        if result.get("status") != "SUCCESS":
            raise subprocess.SubprocessError("Usage failed")
        command = result.get("command")
        if not isinstance(command, dict) or command.get("name") != "usage":
            raise ValueError("Invalid command")
        return AntigravityProvider._quota_buckets(command.get("data"))

    @staticmethod
    def _quota_buckets(data: Any) -> dict[str, Any]:
        if not isinstance(data, dict) or not ("groups" in data or "buckets" in data):
            raise ValueError("Invalid usage")
        groups = data.get("groups", [])
        if not isinstance(groups, list):
            raise ValueError("Invalid groups")
        # 桌面服务使用驼峰字段，CLI 使用下划线字段。只保留两者共同的额度数据。
        quotas = {}
        for group in [*groups, data]:
            buckets = group.get("buckets") if isinstance(group, dict) else None
            if not isinstance(buckets, list):
                continue
            for bucket in buckets:
                if not isinstance(bucket, dict):
                    continue
                identifier = bucket.get("bucketId") or bucket.get("id")
                if isinstance(identifier, str):
                    quotas[identifier] = {
                        "remaining_fraction": bucket.get("remainingFraction", bucket.get("remaining_fraction")),
                        "remaining_amount": bucket.get("remainingAmount", bucket.get("remaining_amount")),
                        "reset_time": bucket.get("resetTime", bucket.get("reset_time")),
                        "disabled": bucket.get("disabled"),
                    }
        if len(quotas) > 64:
            raise ValueError("Too many limits")
        return quotas

    def fetch_quota(self) -> tuple[ProviderQuota | None, FetchError | None]:
        try:
            if self._use_magpie:
                return magpie_quota(self)
            desktop = self._desktop_hub
            executable = None if desktop else self._cli_path
            plan = ""
            observed = None
            metrics = []
            if desktop:
                try:
                    quotas = self._quota_buckets(antigravity_desktop.read_quota(desktop))
                except (OSError, http.client.HTTPException):
                    # 客户端退出或重启时不要静默改读另一个账号的 CLI 数据。
                    return None, self._error("DESKTOP_ERROR")
            elif executable:
                if not _supports_usage(executable, executable.stat().st_mtime_ns):
                    return None, self._error("CLI_VERSION")
                quotas = self._read_usage(executable)
            else:
                payload, observed = self._read_snapshot()
                if datetime.now(timezone.utc) - observed > timedelta(minutes=15):
                    return None, self._error("STALE_DATA")
                quotas = payload["quota"]
                plan = payload.get("plan")
            windows = []
            # 固定 Gemini 短周期为首选；只有周额度时直接展示，其他模型组仍保留独立窗口。
            for identifier in dict.fromkeys((*_LIMITS, *quotas)):
                value = quotas.get(identifier)
                if not isinstance(identifier, str) or not 1 <= len(identifier) <= 160 or not identifier.isprintable():
                    continue
                if not isinstance(value, dict) or value.get("disabled"):
                    continue
                reset = value.get("reset_time")
                try:
                    resets_at = datetime.fromisoformat(reset.replace("Z", "+00:00")) if reset not in (None, "") else None
                    if resets_at is not None and resets_at.tzinfo is None:
                        raise ValueError("Reset timezone missing")
                    # 未启动的窗口可能以 Unix 纪元占位，不能将它显示为已经重置。
                    if resets_at is not None and resets_at.timestamp() <= 0:
                        resets_at = None
                except (AttributeError, TypeError, ValueError, OverflowError):
                    continue
                title, minutes = _LIMITS.get(identifier, (identifier, None))
                remaining = value.get("remaining_fraction")
                amount = value.get("remaining_amount")
                if isinstance(remaining, (int, float)) and not isinstance(remaining, bool) and 0 <= remaining <= 1:
                    windows.append(QuotaWindow(identifier, title, (1 - remaining) * 100, resets_at, minutes))
                elif remaining is None and type(amount) is int and 0 <= amount < 2**63:
                    reset_text = resets_at.astimezone().strftime("%m/%d %H:%M") if resets_at else ""
                    metrics.append(QuotaMetric(title, str(amount), reset_text, value_kind="remaining_amount"))
            if not windows and not metrics:
                return None, self._error("DESKTOP_EMPTY" if desktop else "NO_DATA")
            if observed is not None:
                metrics.append(QuotaMetric("快照时间", observed.strftime("%H:%M"), observed.strftime("%Y-%m-%d UTC")))
            return ProviderQuota(
                windows=tuple(windows), source="interface" if desktop or executable else "local_snapshot",
                account_label="Antigravity Desktop" if desktop else "",
                plan=" ".join(plan.split())[:128] if isinstance(plan, str) else "",
                metrics=tuple(metrics),
            ), None
        except subprocess.TimeoutExpired:
            return None, self._error("NETWORK_TIMEOUT")
        except subprocess.SubprocessError:
            return None, self._error("CLI_ERROR")
        except FileNotFoundError:
            return None, self._error("NOT_CONFIGURED")
        except OSError:
            return None, self._error("CLI_ERROR" if self._cli_path else "FILE_ERROR")
        except (ValueError, TypeError, OverflowError, RecursionError):
            return None, self._error("INVALID_RESPONSE")
