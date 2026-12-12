"""Lightweight display formatting shared by the ball and full panel."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from math import ceil, isfinite
from typing import TYPE_CHECKING

from config import runtime as config_manager
from ui.activity import compact_tokens
from ui.i18n import current_language, tr

if TYPE_CHECKING:
    from api.providers.base import QuotaWindow
    from data.store import TokenData

_SHANGHAI_TIMEZONE = timezone(timedelta(hours=8))
WEEKLY_QUOTA_ALERTS = {"low": "周额度偏低", "empty": "周额度已用尽"}


def is_codex_pro(plan: str) -> bool:
    # 套餐名只决定展示位置，不代表已领取赠金，也不能由它推算美元余额。
    return str(plan or "").casefold().replace("-", "").replace("_", "").replace(" ", "") in {"pro", "prolite"}


def compact_quota_windows(
    provider_id: str, windows: Sequence[QuotaWindow]
) -> tuple[QuotaWindow, QuotaWindow | None]:
    """为三种常驻样式从非空窗口列表中选出同一组主读数和周额度。"""
    if provider_id in {"antigravity", "gemini_web"}:
        # 各模型组独立限流，周额度必须与主窗口属于同一组。
        primary = windows[0]
        weekly_id = primary.id.removesuffix("-5h") + "-weekly"
        weekly = next((w for w in windows if w.id == weekly_id), None) if primary.id.endswith("-5h") else None
        return primary, weekly
    if provider_id not in {"codex", "claude"}:
        return windows[0], None
    # 专属模型的额度耗尽不代表整个账号受限。通用窗口优先，不依赖 API 返回顺序。
    account = [w for w in windows if not w.id.startswith(("codex-extra-", "seven_day_", "weekly_scoped-"))]
    primary = next((w for w in account if w.window_minutes == 300), None)
    if primary is None:
        return (account or windows)[0], None
    return primary, next((w for w in account if w.window_minutes == 10_080), None)


def ordered_quota_windows(provider_id: str, windows: Sequence[QuotaWindow]) -> list[QuotaWindow]:
    """主面板与详情均先展示双环对应的窗口，其他模型沿用接口顺序。"""
    if not windows:
        return []
    primary, weekly = compact_quota_windows(provider_id, windows)
    return sorted(windows, key=lambda w: 0 if w is primary else 1 if w is weekly else 2)


def quota_used_percent(value) -> float | None:
    # 各展示面及提醒共用校验；未知值不能参与减法或被夹成满额，超过 100% 则保留真实超用量。
    if isinstance(value, bool):
        return None
    try:
        used = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return used if isfinite(used) and used >= 0 else None


def quota_percent(value: float, *, label: str = "") -> str:
    # 常规读数保留一位小数。临界值避免四舍五入成用尽或满额，原值留在提示中。
    number = f"{value:.1f}".removesuffix(".0")
    if value > 0 and number == "0":
        number = "<0.1"
    elif value < 100 and number == "100":
        number = ">99.9"
    if label == "剩余":
        return tr("剩余 {remaining}%", remaining=number)
    if label == "已用":
        return tr("已用 {value}%", value=number)
    return number + "%"


def quota_tone(
    remaining: float | None, *, stale: bool = False, resets_at: datetime | None = None
) -> str:
    # 与低额度通知一致，旧周期的读数不能在重置后继续触发告警。
    if stale or (resets_at is not None and resets_at <= datetime.now(resets_at.tzinfo)):
        return "stale"
    if remaining is None:
        return "normal"
    if remaining <= 0:
        return "empty"
    threshold = config_manager.get("QUOTA_ALERT_THRESHOLD", 10)
    if type(threshold) is not int or not 1 <= threshold <= 50:
        threshold = 10
    return "low" if remaining <= threshold else "normal"


def quota_forecast_available(data: TokenData, window: QuotaWindow) -> bool:
    # 缓存可能保留上次的预测值，重置或刷新失败后不能再拿它推算可用时间。
    return bool(
        data.quota_forecast_enabled
        and not data.is_stale
        and not data.errors
        and not data.refresh_error_codes
        and data.quota_source in {"interface", "local_snapshot"}
        and (window.resets_at is None or window.resets_at > datetime.now(window.resets_at.tzinfo))
    )


def forecast_seconds_left(data: TokenData, window: QuotaWindow) -> float | None:
    """将采样时的估计值折算到当前时刻，0 只表示近期没有明显消耗。"""
    seconds = data.quota_forecasts.get(window.id)
    if seconds is None or not isfinite(seconds) or seconds < 0 or data.last_success_at is None:
        return None
    if seconds == 0:
        return 0
    # 展开面板和重新查看账户详情不能重启倒计时；跨过估计时刻后等待新样本。
    remaining = seconds - max(0, datetime.now().timestamp() - data.last_success_at.timestamp())
    return remaining if remaining > 0 else None


def format_quota_metric(metric) -> str:
    if metric.raw_value is None or current_language() == "zh-cn":
        return tr(metric.value)
    value = metric.raw_value
    if metric.value_kind == "tokens":
        if current_language() == "en":
            for scale, suffix in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
                if abs(value) >= scale:
                    return f"{value / scale:.1f}".rstrip("0").rstrip(".") + suffix
            return str(value)
        return tr(format_codex_tokens(value))
    if metric.value_kind == "days":
        return tr("{n} 天", n=value)
    if metric.value_kind == "seconds":
        hours, remainder = divmod(max(0, value), 3600)
        minutes, seconds = divmod(remainder, 60)
        return (
            tr("{hours}时 {minutes}分", hours=hours, minutes=minutes)
            if hours else tr("{minutes}分 {seconds}秒", minutes=minutes, seconds=seconds)
        )
    return tr(metric.value)


def _currency_prefix(currency: str) -> str:
    normalized = str(currency or "CNY").strip().upper()
    return {"CNY": "¥", "USD": "$", "EUR": "€", "GBP": "£"}.get(
        normalized, f"{normalized} "
    )


def format_money(value: float | Decimal | None, currency: str = "CNY") -> str:
    if value is None:
        return "--"
    amount = float(value)
    decimals = 4 if 0 < abs(amount) < 0.01 else 2
    return f"{_currency_prefix(currency)}{amount:.{decimals}f}"


def format_activity_money(value: float, currency: str) -> str:
    return f"{_currency_prefix(currency)}{value:.4f}".rstrip("0").rstrip(".")


def format_openai_balance(value: float | Decimal | None) -> str:
    # 仅 OpenAI API 余额固定美元两位，其他平台保留原有小额精度。
    if value is None or isinstance(value, bool):
        return "--"
    try:
        amount = Decimal(str(value))
        if not amount.is_finite():
            return "--"
        if amount == 0:
            return "$0.00"
        # 不足一美分的非零读数不能冒充服务端确认的零余额。
        rounded = f"{amount:.2f}"
        if rounded in {"0.00", "-0.00"}:
            return "<$0.01" if amount > 0 else ">-$0.01"
        return f"${rounded}"
    except (ValueError, ArithmeticError):
        return "--"


def format_minute_money(
    value: float | Decimal | None, currency: str = "CNY"
) -> str:
    if value is None:
        return "--"
    if str(currency or "").strip().upper() == "USD":
        return f"${Decimal(str(value)):.4f}"
    return format_money(value, currency)


def format_token_axis(value: float) -> str:
    return compact_tokens(int(round(value)))


def format_codex_tokens(value: int | float) -> str:
    amount = int(round(value))
    denominator, suffix = (
        (100_000_000, "亿") if abs(amount) >= 100_000_000 else (10_000, "万")
    )
    text = f"{amount / denominator:.1f}".rstrip("0").rstrip(".")
    return f"{text or '0'}{suffix}"


def format_money_axis(value: float, currency: str = "CNY") -> str:
    absolute = abs(value)
    if absolute >= 100:
        return f"{_currency_prefix(currency)}{value:,.0f}"
    decimals = 4 if 0 < absolute < 0.01 else 2
    return f"{_currency_prefix(currency)}{value:.{decimals}f}"


def format_reset_countdown(value: datetime | None, now: datetime | None = None, *, compact: bool = False) -> str:
    if value is None:
        return "重置时间未知"
    current = now or datetime.now(value.tzinfo)
    if value.tzinfo is not None and current.tzinfo is None:
        current = current.replace(tzinfo=value.tzinfo)
    elif value.tzinfo is None and current.tzinfo is not None:
        current = current.replace(tzinfo=None)
    seconds = max(0, int((value - current).total_seconds()))
    if seconds <= 0:
        return "即将重置"
    minutes = max(1, ceil(seconds / 60))
    days, minutes = divmod(minutes, 24 * 60)
    hours, minutes = divmod(minutes, 60)
    if days:
        if compact:
            return f"{days}天后重置"
        return f"{days} 天 {hours} 小时后重置"
    if hours:
        if compact:
            return f"{hours}小时后重置"
        return f"{hours} 小时 {minutes} 分钟后重置"
    if compact:
        return f"{minutes}分后重置"
    return f"{minutes} 分钟后重置"


def quota_reset_text(value: datetime | None) -> str:
    if not value:
        return tr("平台未提供重置时间")
    # 周期已过时仍可查看上次的重置时刻，避免把旧额度说成即将重置。
    countdown = "未更新" if quota_tone(None, resets_at=value) == "stale" else format_reset_countdown(value)
    return f"{value.astimezone():%m/%d %H:%M}  ·  {tr(countdown)}"


def format_codex_reset_time(value: datetime | None, *, compact: bool = False) -> str:
    if value is None:
        return "重置时间未知"
    local_value = (
        value.astimezone(_SHANGHAI_TIMEZONE) if value.tzinfo is not None else value
    )
    if compact:
        return f"{local_value.month}月{local_value.day}日{local_value:%H:%M}"
    return f"{local_value.month}月{local_value.day}日 {local_value:%H:%M}重置"


def format_quota_reset_day(value: datetime | None, *, codex: bool) -> str:
    if value is None:
        return ""
    # Codex 的完整重置时间按北京时间展示；跨午夜时，细进度行也必须显示同一天。
    if value.tzinfo is not None:
        value = value.astimezone(_SHANGHAI_TIMEZONE if codex else None)
    return value.strftime("%m/%d")


def format_plan_active_until(value: datetime | None) -> str:
    if value is None:
        return "--"
    local_value = value.astimezone() if value.tzinfo is not None else value
    return local_value.strftime("%m-%d")


def is_codex_spark_quota(title: str) -> bool:
    normalized = "".join(str(title or "").casefold().split())
    return "codex-spark" in normalized
