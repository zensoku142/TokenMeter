from __future__ import annotations

import os
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# 仅在独立截图进程隔离用户目录，避免真实收藏、账号和本机记录进入公开图片。
if __name__ == "__main__":
    sandbox = tempfile.TemporaryDirectory(prefix="tokenmeter-captures-")
    os.environ.update(APPDATA=sandbox.name, LOCALAPPDATA=sandbox.name, USERPROFILE=sandbox.name,
                      HOME=sandbox.name, CODEX_HOME=sandbox.name, CLAUDE_CONFIG_DIR=sandbox.name)
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
if os.name == "nt":
    os.environ.setdefault("QT_QPA_FONTDIR", (Path(os.environ["WINDIR"]) / "Fonts").as_posix())
os.environ.setdefault("QT_SCALE_FACTOR", "2")

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication

from api.providers.base import QuotaMetric, QuotaWindow
from config import runtime as config_manager
from config.defaults import DEFAULT_CONFIG
from data.local_usage import LocalUsage
from data.store import PerProviderData, TokenData
from ui.formatting import format_codex_tokens
from ui.i18n import configure_language
from ui.qt_panel import PANEL_DEFAULT_WIDTH, MainPanel
from ui.qt_theme import DARK_THEME, LIGHT_THEME, configure_theme

OUTPUT_DIR = ROOT / "site" / "assets"
LOCALES = ("zh-cn", "zh-tw", "en", "ja", "ko")


def codex_demo() -> TokenData:
    # 图表以系统当天为窗口终点；演示日期随采集日平移，避免旧示例落在可见区间外。
    today = date.today()
    daily_usage = []
    for offset in range(364, -1, -1):
        day = today - timedelta(days=offset)
        # A deterministic cadence keeps the annual activity view dense but repeatable.
        active = (day.toordinal() * 17 + day.month * 13) % 11
        tokens = 0 if active < 2 else (active + 2) * 7_800_000
        daily_usage.append({"date": day.isoformat(), "tokens": tokens, "cost_cny": 0})

    weekly_tokens = [32_000_000, 48_000_000, 41_000_000, 64_000_000, 52_000_000, 29_000_000, 43_000_000]
    weekly_usage = [
        {
            "date": (today - timedelta(days=6 - index)).isoformat(),
            "tokens": tokens,
            "cost_cny": 0,
        }
        for index, tokens in enumerate(weekly_tokens)
    ]
    daily_usage[-7:] = weekly_usage
    total = sum(row["tokens"] for row in daily_usage)
    peak = max(row["tokens"] for row in daily_usage)
    reset = datetime.combine(today + timedelta(days=4), datetime.min.time(), tzinfo=timezone.utc)
    active_until = datetime.combine(today + timedelta(days=30), datetime.min.time(), tzinfo=timezone.utc)
    windows = [QuotaWindow("codex-weekly", "每周额度", 35, resets_at=reset)]
    statistics = [
        QuotaMetric("累计 Token 数", format_codex_tokens(total), raw_value=total, value_kind="tokens"),
        QuotaMetric("峰值 Token 数", format_codex_tokens(peak), raw_value=peak, value_kind="tokens"),
        QuotaMetric("最长任务时长", "52分 35秒", raw_value=3_155, value_kind="seconds"),
        QuotaMetric("当前连续天数", "7 天", raw_value=7, value_kind="days"),
        QuotaMetric("最长连续天数", "27 天", raw_value=27, value_kind="days"),
    ]
    provider = PerProviderData(
        "codex",
        "Codex",
        quota_windows=windows,
        quota_statistics=statistics,
        account_plan="Pro",
        account_plan_active_until=active_until,
        quota_source="interface",
        weekly_activity_source="interface",
        activity_source="interface",
        statistics_source="interface",
        status="ok",
    )
    return TokenData(
        status="ok",
        last_success_at=datetime.now(),
        quota_windows=windows,
        quota_statistics=statistics,
        account_plan="Pro",
        account_plan_active_until=active_until,
        quota_source="interface",
        weekly_activity_source="interface",
        activity_source="interface",
        statistics_source="interface",
        daily_usage=daily_usage,
        weekly_usage=weekly_usage,
        per_provider=[provider],
    )


def deepseek_demo() -> TokenData:
    today = date.today()
    costs = [Decimal("2.18"), Decimal("2.83"), Decimal("2.51"), Decimal("3.46"), Decimal("3.02"), Decimal("1.94"), Decimal("3.94")]
    daily_usage = [
        {
            "date": (today - timedelta(days=6 - index)).isoformat(),
            "tokens": 160_000 + index * 37_000,
            "cost_cny": cost,
        }
        for index, cost in enumerate(costs)
    ]
    minute_usage = []
    minute_cost_usage = []
    for index, minute in enumerate(range(0, 24 * 60, 60)):
        cache_hit = 3_400 + ((index * 7) % 9) * 620
        cache_miss = 2_100 + ((index * 5) % 7) * 540
        output = 1_200 + ((index * 3) % 8) * 410
        minute_usage.extend(
            (
                {"minute": minute, "token_type": "PROMPT_CACHE_HIT_TOKEN", "token_amount": cache_hit},
                {"minute": minute, "token_type": "PROMPT_CACHE_MISS_TOKEN", "token_amount": cache_miss},
                {"minute": minute, "token_type": "RESPONSE_TOKEN", "token_amount": output},
            )
        )
        minute_cost_usage.append(
            {"minute": minute, "cost_cny": Decimal(cache_hit + cache_miss + output) / Decimal("100000")}
        )

    today_tokens = sum(row["token_amount"] for row in minute_usage)
    daily_usage[-1]["tokens"] = today_tokens
    provider = PerProviderData(
        "deepseek",
        "DeepSeek",
        balance_cny=128.64,
        monthly_cost_cny=50.69,
        monthly_usage_tokens=9_742_800,
        today_cost_cny=3.94,
        today_tokens=today_tokens,
        total_cost_cny=570.92,
        status="ok",
    )
    return TokenData(
        currency="CNY",
        status="ok",
        last_success_at=datetime.now(),
        balance_cny=128.64,
        balance_tokens=12_864_000,
        monthly_cost_cny=50.69,
        monthly_usage_tokens=9_742_800,
        today_cost_cny=3.94,
        today_tokens=today_tokens,
        total_cost_cny=570.92,
        daily_usage=daily_usage,
        minute_usage=minute_usage,
        minute_cost_usage=minute_cost_usage,
        minute_usage_status="estimated",
        minute_usage_date=today.isoformat(),
        minute_usage_days=[today.isoformat()],
        minute_usage_source="estimated",
        per_provider=[provider],
    )


def render_panel(app: QApplication, locale: str, theme: str, kind: str) -> Path:
    config_manager._config = {**DEFAULT_CONFIG, "ACTIVE_PROVIDER": "deepseek" if kind == "deepseek" else "codex"}
    configure_language(app, locale)
    configure_theme(
        app,
        theme,
        light_accent=LIGHT_THEME.accent,
        dark_accent=DARK_THEME.accent,
        light_panel_opacity=100,
        dark_panel_opacity=100,
    )

    panel = MainPanel()
    panel.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose, False)
    data = deepseek_demo() if kind == "deepseek" else codex_demo()
    if kind == "token-speed":
        start = datetime.combine(date.today(), datetime.min.time()).replace(hour=9)
        data.minute_usage_date = start.date().isoformat()
        data.minute_usage_days = [data.minute_usage_date]
        data.minute_usage_status = "recorded"
        data.minute_usage_source = "local"
        data.token_speed_usage = [
            dict(usage_date=start.date(), timestamp=(start + timedelta(minutes=i)).isoformat(),
                 model="gpt-5", output_tokens=300 + (i * 137 % 660), duration_ms=10000,
                 first_token_ms=850 + i % 120)
            for i in range(120)
        ]
    panel.update_data(data)
    if kind == "deepseek":
        panel._set_activity_view("minute")
    elif kind == "token-speed":
        panel._set_activity_view("speed")
    elif kind == "analytics":
        # 在显示窗口前交付合成记录，阻止显示事件启动实际的本机日志扫描。
        panel._open_local_analytics()
        analytics = panel._local_analytics_dialog
        analytics.chart_mode.setCurrentIndex(analytics.chart_mode.findData("daily"))
        rows = []
        for i in range(7):
            day = (date.today() - timedelta(days=6 - i)).isoformat()
            for j, model in enumerate(("gpt-5", "sonnet", "gemini")):
                n = (3 + (i * 7 + j * 3) % 11) * 160_000
                rows.append(LocalUsage(("codex", "claude", "gemini")[j], "sample", "demo", day,
                                       model, n, n // 5, n // 2, 0, n + n // 5))
        analytics._finished(rows, 0, False)
    # 官网使用实际展开尺寸，避免宽版预览掩盖默认宽度下的截断。
    height = panel.preferred_height()
    panel.setFixedSize(PANEL_DEFAULT_WIDTH, height)
    panel.show()
    for _ in range(4):
        app.processEvents()

    stem = f"panel-{theme if kind == 'codex' else kind}"
    suffix = "" if locale == "zh-cn" else f"-{locale}"
    output = OUTPUT_DIR / f"{stem}{suffix}.webp"
    pixmap = panel.grab()
    if not pixmap.save(str(output), "WEBP", 94):
        raise RuntimeError(f"Unable to save {output}")
    expected = (PANEL_DEFAULT_WIDTH * 2, height * 2)
    if (pixmap.width(), pixmap.height()) != expected:
        raise RuntimeError(f"Unexpected render size for {output}: {pixmap.width()}x{pixmap.height()}, expected {expected[0]}x{expected[1]}")
    panel.close()
    panel.deleteLater()
    app.processEvents()
    return output


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    app = QApplication.instance() or QApplication([])
    outputs = []
    for locale in LOCALES:
        outputs.extend(
            (
                render_panel(app, locale, "light", "codex"),
                render_panel(app, locale, "dark", "codex"),
                render_panel(app, locale, "dark", "deepseek"),
                render_panel(app, locale, "light", "analytics"),
                render_panel(app, locale, "dark", "token-speed"),
            )
        )
    print("\n".join(str(path.relative_to(ROOT)) for path in outputs))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
