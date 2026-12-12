"""Complete subscription quota details without adding requests or copying credentials."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from PySide6.QtCore import QSize, Qt
from PySide6.QtGui import QDesktopServices, QIcon
from PySide6.QtWidgets import (
    QDialog,
    QDialogButtonBox,
    QFrame,
    QHBoxLayout,
    QLabel,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QVBoxLayout,
    QWidget,
)

from api.providers import PROVIDERS
from data.store import TokenData
from ui.formatting import (
    forecast_seconds_left,
    format_quota_metric,
    ordered_quota_windows,
    quota_forecast_available,
    quota_percent,
    quota_reset_text,
    quota_tone,
    quota_used_percent,
)
from ui.i18n import bind_text, tr
from ui.panel_card import ElidedLabel, PanelCard
from ui.provider_branding import provider_icon
from ui.provider_overview import LocalUsageSummary, provider_status_message, set_quota_tone
from ui.qt_theme import ThemeTokens, current_theme, theme_controller

_SOURCE_NAMES = {
    "device": "本机日志 · 账户归属未知",
    "interface": "接口数据", "local_snapshot": "本机快照", "cache": "缓存数据",
    "mixed": "接口 + 今日本机估算", "cache_mixed": "缓存 + 今日本机估算",
    "local": "今日本机估算",
}


class QuotaDetailsDialog(QDialog):
    def __init__(self, parent=None, *, title_source: str = "全部额度"):
        super().__init__(parent)
        self._title_source = title_source
        self.setObjectName("quotaDetailsDialog")
        self.setWindowModality(Qt.WindowModality.WindowModal)
        bind_text(self, title_source, method="setWindowTitle")
        self.setMinimumSize(380, 300)
        self.resize(560, min(680, self.screen().availableGeometry().height() - 72))
        self.provider_id = ""
        self.account_key = ""
        self._data: TokenData | None = None
        self._rows_signature: tuple[object, ...] | None = None
        self._period = 7
        self._dynamic_details: list[tuple[QLabel, Callable[[], str]]] = []
        self._theme_tokens: ThemeTokens | None = None
        layout = QVBoxLayout(self)
        layout.setContentsMargins(20, 18, 20, 16)
        layout.setSpacing(10)
        header = QHBoxLayout()
        self.brand = QLabel()
        self.brand.setFixedSize(30, 30)
        self.title = QLabel()
        self.title.setObjectName("quotaDetailsTitle")
        self.title.setWordWrap(True)
        self.title.setTextFormat(Qt.TextFormat.PlainText)
        header.addWidget(self.brand)
        header.addWidget(self.title, 1)
        self.plan = ElidedLabel()
        self.plan.setTextFormat(Qt.TextFormat.PlainText)
        self.plan.setMaximumWidth(155)
        self.plan.setObjectName("quotaPlan")
        header.addWidget(self.plan)
        layout.addLayout(header)
        self.updated = QLabel()
        self.updated.setTextFormat(Qt.TextFormat.PlainText)
        self.updated.setWordWrap(True)
        self.updated.setObjectName("quotaDetailsUpdated")
        layout.addWidget(self.updated)
        self.notice = QLabel()
        self.notice.setWordWrap(True)
        self.notice.setObjectName("quotaDetailsNotice")
        layout.addWidget(self.notice)
        self.scroll_area = QScrollArea()
        self.scroll_area.setWidgetResizable(True)
        self.scroll_area.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll_area.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        layout.addWidget(self.scroll_area, 1)
        footer = QHBoxLayout()
        self.dashboard_button = bind_text(QPushButton(), "打开官方用量页面")
        self.dashboard_button.setObjectName("dashboardLink")
        self.dashboard_button.clicked.connect(self._open_dashboard)
        footer.addWidget(self.dashboard_button)
        footer.addStretch()
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Close)
        # 英文等较长按钮文案仍需保留主题内边距，防止运行中换语言后裁切 Close。
        close = buttons.button(QDialogButtonBox.StandardButton.Close)
        close.setMinimumWidth(92)
        close.setObjectName("closeDetails")
        buttons.rejected.connect(self.reject)
        footer.addWidget(buttons)
        layout.addLayout(footer)
        self.rows: list[QFrame] = []
        self._gauges: list[tuple[QProgressBar, QLabel, float, datetime | None]] = []
        theme_controller().changed.connect(self.refresh_theme)
        self.refresh_theme()

    @property
    def progress_bars(self) -> list[QProgressBar]:
        return [bar for bar, *_ in self._gauges]

    def _refresh_quota_tones(self, data: TokenData) -> None:
        # 数值没变时，缓存状态、用户阈值和周期仍可能变化，不必为此重建整页。
        stale = bool(provider_status_message(data))
        for bar, label, remaining, resets_at in self._gauges:
            set_quota_tone(bar, label, quota_tone(remaining, stale=stale, resets_at=resets_at))

    def _open_dashboard(self) -> None:
        provider = PROVIDERS.get(self.provider_id)
        if provider and provider.dashboard_url:
            from PySide6.QtCore import QUrl

            QDesktopServices.openUrl(QUrl(provider.dashboard_url))

    def _new_card(
        self, parent_layout: QVBoxLayout, title: str,
        value: str | Callable[[], str], detail: str | Callable[[], str],
    ) -> tuple[QVBoxLayout, QLabel]:
        card = PanelCard(margins=(15, 12, 15, 12), spacing=6)
        layout = card.layout()
        # PanelCard 始终创建垂直布局，Qt 的 layout() 仅声明为可空的基类。
        assert isinstance(layout, QVBoxLayout)
        heading = QHBoxLayout()
        name = bind_text(QLabel(), title)
        name.setObjectName("quotaDetailName")
        # 标题/明细来自平台；按纯文本展示，不能把上游字符串解释成富文本或图片。
        name.setTextFormat(Qt.TextFormat.PlainText)
        name.setWordWrap(True)
        name.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        name.setMinimumWidth(0)
        # 连续模型 ID/额度文本不能撑宽滚动区；忽略文本固有宽度后交由换行计算高度。
        name.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        label = bind_text(QLabel(), value)
        label.setTextFormat(Qt.TextFormat.PlainText)
        label.setObjectName("quotaDetailValue")
        label.setWordWrap(True)
        label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        heading.addWidget(name, 1)
        heading.addWidget(label, 1)
        layout.addLayout(heading)
        if detail:
            text = bind_text(QLabel(), detail)
            text.setTextFormat(Qt.TextFormat.PlainText)
            text.setObjectName("quotaDetailDescription")
            text.setWordWrap(True)
            text.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
            text.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
            layout.addWidget(text)
            if callable(detail):
                self._dynamic_details.append((text, detail))
        parent_layout.addWidget(card)
        self.rows.append(card)
        return layout, label

    def set_data(self, data: TokenData) -> None:
        provider_id = data.per_provider[0].provider_id if data.per_provider else ""
        same_account = (self.provider_id, self.account_key) == (provider_id, data.account_key)
        if not same_account:
            self._period = 7 if data.local_breakdown.get(7) else 30 if data.local_breakdown.get(30) else 0
        scroll_position = self.scroll_area.verticalScrollBar().value() if same_account else 0
        self._data = data
        self.provider_id = provider_id
        self.account_key = data.account_key
        provider = PROVIDERS.get(self.provider_id)
        name = data.per_provider[0].provider_name if data.per_provider else ""
        def title() -> str:
            label = "用量详情" if data.activity_source == "device" and not data.quota_source else self._title_source
            return f"{tr(name)} · {tr(label)}" if name else tr(label)

        bind_text(self.title, title)
        bind_text(self, title, method="setWindowTitle")
        bind_text(self.plan, data.account_plan)
        self.plan.setVisible(bool(data.account_plan))
        bind_text(self.plan, lambda: " · ".join(filter(None, (tr("订阅套餐"), data.account_plan, data.account_label))),
                  method="setToolTip")
        self.dashboard_button.setVisible(bool(provider and provider.dashboard_url))
        updated = data.last_success_at.astimezone().strftime("%Y-%m-%d %H:%M:%S") if data.last_success_at else ""
        source = _SOURCE_NAMES.get(data.quota_source, "暂无数据")
        bind_text(self.updated, lambda: "  ·  ".join(filter(None, (
            tr(data.account_label), tr(source),
            tr("最后成功更新：{timestamp}", timestamp=updated) if updated else tr("等待首次更新"),
        ))))
        has_quota = bool(data.quota_windows or data.quota_metrics or data.quota_statistics)
        message = (
            "当前显示缓存额度，最新状态请刷新或查看官方页面"
            if data.quota_source.startswith("cache") and has_quota
            else "部分数据未能更新，请留意下方数据来源" if (data.errors or data.is_stale) and has_quota
            else "暂无可用额度，请检查账户配置或查看官方页面" if not has_quota
            else ""
        )
        # 与总览共用恢复文案；错误码优先，避免失效凭据只提示用户不断刷新。
        if data.errors or data.refresh_error_codes:
            message = provider_status_message(data)
        if data.statistics_source == "device" and not updated:
            bind_text(self.updated, "额度未连接 · 本机日志")
        bind_text(self.notice, message)
        self.notice.setVisible(bool(message))
        # TokenData/列表会原地更新；复制冻结窗口和指标的元组，才能准确识别行内容与账号变化。
        signature = (
            provider_id, data.account_key,
            # Python 的 True/False 等于 1/0，但布尔百分比无效，不能复用之前的合法进度条。
            tuple((window, isinstance(window.used_percent, bool)) for window in data.quota_windows),
            tuple(data.quota_metrics),
            data.account_plan, data.account_label, tuple(data.quota_statistics), data.statistics_source,
            self._period, bool(data.local_breakdown), tuple(data.local_breakdown.get(self._period, ())),
            data.quota_forecast_enabled, tuple(data.quota_forecasts.items()),
            bool(data.is_stale or data.errors or data.refresh_error_codes or data.quota_source not in {"interface", "local_snapshot"}) if data.quota_forecast_enabled else False,
        )
        if signature == self._rows_signature:
            # 未变额度保留滚动位置和文字选择，但倒计时仍随本轮刷新重新计算。
            for label, detail_source in self._dynamic_details:
                bind_text(label, detail_source)
            self._refresh_quota_tones(data)
            self.refresh_theme()
            return
        # 每次替换的是完整展示快照；删除旧行可避免刷新后混入上一账号或上一周期的窗口。
        old = self.scroll_area.takeWidget()
        if old is not None:
            old.deleteLater()
        self.rows = []
        self._gauges = []
        self._dynamic_details = []
        content = QWidget()
        content_layout = QVBoxLayout(content)
        content_layout.setContentsMargins(0, 0, 4, 0)
        content_layout.setSpacing(12)
        for window in ordered_quota_windows(provider_id, data.quota_windows):
            used = quota_used_percent(window.used_percent)
            remaining = max(0.0, 100 - used) if used is not None else None

            def value(amount=remaining) -> str:
                return quota_percent(amount, label="剩余") if amount is not None else "--"

            # 保留原始窗口作动态绑定；切换语言时重算每段文字，避免拼接后的半翻译状态。
            def detail(current=window, percent=used) -> str:
                forecast = ""
                if quota_forecast_available(data, current):
                    seconds = forecast_seconds_left(data, current)
                    if seconds == 0:
                        forecast = tr("近期无明显消耗")
                    elif seconds is not None:
                        forecast = tr("按近期速度估计还可持续使用约 {minutes} 分钟，实际消耗会变化",
                                      minutes=max(1, round(seconds / 60)))
                timing = "  ·  ".join(filter(None, (
                    quota_percent(percent, label="已用") if percent is not None else "",
                    quota_reset_text(current.resets_at),
                )))
                return "\n".join(filter(None, (timing, tr(current.detail), forecast)))

            row, label = self._new_card(content_layout, window.title, value, detail)
            label.setObjectName("quotaRemaining")
            if remaining is not None:
                progress = QProgressBar()
                progress.setRange(0, 1000)
                progress.setValue(round(remaining * 10))
                progress.setTextVisible(False)
                progress.setFixedHeight(7)
                bind_text(progress, window.title, method="setAccessibleName")
                # 剩余量截到零，仍保留原始超额百分比供读屏和明细核对。
                bind_text(progress, lambda amount=remaining, percent=used: (
                    tr("剩余 {remaining}%", remaining=f"{amount:g}") + " · " + tr("已用 {value}%", value=f"{percent:g}")
                ), method="setAccessibleDescription")
                bind_text(label, progress.accessibleDescription, method="setToolTip")
                if quota_forecast_available(data, window) and forecast_seconds_left(data, window) is None:
                    bind_text(progress, "有效样本不足，暂无法估计", method="setToolTip")
                row.insertWidget(1, progress)
                self._gauges.append((progress, label, remaining, window.resets_at))
        self._refresh_quota_tones(data)
        for metric in data.quota_metrics:
            self._new_card(
                content_layout, metric.title,
                lambda current=metric: format_quota_metric(current), metric.detail,
            )
        if data.local_breakdown or any(m.value_kind == "local_tokens" for m in data.quota_statistics):
            self._add_local_usage(content_layout, data)
        for metric in data.quota_statistics:
            if metric.value_kind == "local_tokens":
                continue
            # 统计接口可单独回退缓存，不能沿用顶部额度来源而误标为最新数据。
            def statistic_detail(current=metric, source=data.statistics_source) -> str:
                return " · ".join(filter(None, (
                    tr(current.detail), tr(_SOURCE_NAMES.get(source, "暂无数据")),
                )))

            self._new_card(
                content_layout, metric.title,
                lambda current=metric: format_quota_metric(current), statistic_detail,
            )
        content_layout.addStretch()
        self.scroll_area.setWidget(content)
        # 同账号自动刷新不能把正在阅读的长列表跳回顶部；切换账号时从新列表开头展示。
        self.scroll_area.verticalScrollBar().setValue(scroll_position)
        self._rows_signature = signature
        self.refresh_theme()

    def _select_period(self, days: int) -> None:
        if self._data is not None and self._period != days:
            self._period = days
            self.set_data(self._data)

    def _add_local_usage(self, layout: QVBoxLayout, data: TokenData) -> None:
        # 账户额度和设备用量分开标注。点击时段只切换本轮聚合结果，不重扫会话。
        local = QVBoxLayout()
        local.setSpacing(5)
        title = bind_text(QLabel(), "本机日志")
        title.setObjectName("sectionTitle")
        local.addWidget(title)
        note = bind_text(QLabel(), "本机日志不区分账号。美元金额按公开 API 价格估算，缺少价格时仅显示用量。")
        note.setObjectName("quotaDetailDescription")
        note.setWordWrap(True)
        local.addWidget(note)
        layout.addLayout(local)
        stats = [m for m in data.quota_statistics if m.value_kind == "local_tokens"]
        if stats and (not data.local_breakdown or any(m.raw_value is not None for m in stats[:3])):
            summary = LocalUsageSummary()
            summary.set_data(data)
            layout.addWidget(summary)
        if not data.local_breakdown:
            return
        header = QHBoxLayout()
        selected = {7: "7日 Token", 30: "30日 Token", 0: "累计 Token 数"}[self._period]
        total = next((m for m in stats if m.title == selected), None)
        details = QVBoxLayout()
        details.setSpacing(1)
        count = bind_text(ElidedLabel(), lambda: f"{total.value} Token" if total and total.raw_value is not None else tr(selected))
        count.setObjectName("quotaDetailValue")
        count.setTextFormat(Qt.TextFormat.PlainText)
        details.addWidget(count)
        if total and total.detail:
            calls = bind_text(QLabel(), total.detail)
            calls.setTextFormat(Qt.TextFormat.PlainText)
            calls.setObjectName("quotaDetailDescription")
            calls.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
            calls.setWordWrap(True)
            details.addWidget(calls)
        header.addLayout(details, 1)
        tabs = QFrame()
        tabs.setObjectName("usagePeriods")
        periods = QHBoxLayout(tabs)
        periods.setContentsMargins(3, 3, 3, 3)
        periods.setSpacing(2)
        for days, text in ((7, "最近 7 天"), (30, "最近 30 天"), (0, "全部")):
            button = bind_text(QPushButton(), text)
            button.setObjectName("usagePeriod")
            button.setCursor(Qt.CursorShape.PointingHandCursor)
            button.setAutoDefault(False)
            button.setCheckable(True)
            button.setAutoExclusive(True)
            button.setChecked(self._period == days)
            button.clicked.connect(lambda _checked=False, value=days: self._select_period(value))
            periods.addWidget(button)
        header.addWidget(tabs, 0, Qt.AlignmentFlag.AlignVCenter)
        layout.addLayout(header)
        breakdown = data.local_breakdown.get(self._period, ())
        if not breakdown:
            layout.addWidget(bind_text(QLabel(), "暂无本机统计"))
        for kind, name in (("model", "模型用量"), ("session", "用量最高的会话")):
            group = [metric for metric in breakdown if metric.value_kind == kind]
            if not group:
                continue
            heading = bind_text(QLabel(), name)
            heading.setObjectName("sectionTitle")
            layout.addWidget(heading)
            maximum = group[0].raw_value or 1
            for metric in group:
                card, _ = self._new_card(layout, metric.title, metric.value, metric.detail)
                if kind == "model":
                    bar = QProgressBar()
                    bar.setRange(0, 1000)
                    bar.setValue(round(1000 * (metric.raw_value or 0) / maximum))
                    bar.setFixedHeight(5)
                    bar.setTextVisible(False)
                    bar.setObjectName("localModelBar")
                    card.addWidget(bar)

    def refresh_theme(self, *_args) -> None:
        tokens = current_theme()
        if self.provider_id:
            icon = provider_icon(self.provider_id, 30)
            self.brand.setPixmap(icon.pixmap(QSize(30, 30)))
            self.setWindowIcon(icon)
        else:
            self.brand.clear()
            self.setWindowIcon(QIcon())
        # 重装同一 QSS 会同步重算所有额度行；仅主题变化时重设，新增行会自动继承已有样式。
        if tokens == self._theme_tokens:
            return
        self.setStyleSheet(f"""
QDialog#quotaDetailsDialog {{ background: {tokens.glass_tint}; }}
QLabel {{ background: transparent; color: {tokens.text}; font-family: "Microsoft YaHei UI", "Segoe UI"; }}
QLabel#quotaDetailsTitle, QLabel#quotaRemaining {{ font-size: 18px; font-weight: 600; color: {tokens.value}; }}
QLabel#quotaPlan {{ background: {tokens.chip_fill}; border-radius: 10px; padding: 4px 10px; font-weight: 600; }}
QLabel#quotaDetailsUpdated, QLabel#quotaDetailDescription, QLabel#statLabel, QLabel#localCost {{ color: {tokens.subtext}; }}
QLabel#quotaDetailsNotice {{ color: {tokens.warning}; background: {tokens.glass_fill}; border-radius: 8px; padding: 8px; }}
QLabel#quotaDetailName {{ font-size: 13px; font-weight: 600; }}
QLabel#quotaDetailValue {{ font-size: 14px; font-weight: 600; color: {tokens.value}; }}
QLabel#quotaRemaining[tone="low"] {{ color: {tokens.warning}; }}
QLabel#quotaRemaining[tone="empty"] {{ color: {tokens.danger}; }}
QLabel#quotaRemaining[tone="stale"] {{ color: {tokens.muted}; }}
QScrollArea, QScrollArea > QWidget > QWidget {{ background: transparent; }}
QProgressBar {{ border: 0; border-radius: 3px; background: {tokens.glass_fill_active}; }}
QProgressBar::chunk {{ border-radius: 3px; background: {tokens.success}; }}
QProgressBar#localModelBar::chunk {{ background: {tokens.accent}; }}
QFrame#usagePeriods {{ background: {tokens.glass_fill}; border-radius: 11px; }}
QPushButton#usagePeriod, QPushButton#dashboardLink, QPushButton#closeDetails {{
    color: {tokens.subtext}; background: transparent; border: 0; padding: 0 8px; border-radius: 8px; min-height: 26px;
}}
QPushButton#usagePeriod:checked {{ color: {tokens.value}; background: {tokens.chip_active_fill}; font-weight: 600; }}
QPushButton#usagePeriod:hover, QPushButton#dashboardLink {{ color: {tokens.accent_text}; }}
QPushButton#dashboardLink {{ min-height: 32px; }}
QPushButton#closeDetails, QPushButton#dashboardLink:hover {{ color: {tokens.value}; background: {tokens.button_fill}; min-height: 32px; }}
QPushButton#closeDetails:hover {{ background: {tokens.glass_fill_active}; }}
QPushButton:focus {{ border: 1px solid {tokens.accent_text}; }}
QProgressBar[tone="low"]::chunk {{ background: {tokens.warning}; }}
QProgressBar[tone="stale"]::chunk {{ background: {tokens.muted}; }}
""")
        self._theme_tokens = tokens
