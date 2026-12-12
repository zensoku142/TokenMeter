"""On-demand multi-provider overview using existing collection snapshots."""

from __future__ import annotations

import re
from html import escape

from PySide6.QtCore import QPointF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QPainter, QPen, QPolygonF
from PySide6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QLayout,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QVBoxLayout,
    QWidget,
)
from shiboken6 import isValid

from api.providers import PROVIDERS
from data.store import TokenData
from ui.activity import compact_tokens
from ui.formatting import (
    compact_quota_windows,
    format_money,
    format_openai_balance,
    format_quota_metric,
    format_reset_countdown,
    quota_percent,
    quota_reset_text,
    quota_tone,
    quota_used_percent,
)
from ui.i18n import bind_text, tr
from ui.panel_card import ElidedLabel, PanelCard
from ui.provider_branding import provider_icon
from ui.qt_theme import current_theme, theme_controller


def openai_status_message(data: TokenData | None) -> str:
    # 只按错误码生成说明，禁止回显异常消息、响应正文或请求头。
    if data is None:
        return "等待首次更新"
    codes = set(data.refresh_error_codes) | {error.code for error in data.errors}
    reasons = (
        ({"AUTH_PENDING"}, "正在复核登录状态"),
        ({"NOT_CONFIGURED"}, "未连接，请连接账户"),
        ({"AUTH_EXPIRED"}, "登录已失效，请重新连接"),
        ({"FORBIDDEN", "PERMISSION_DENIED"}, "该组织不可访问或权限不足，请确认所选组织"),
        ({"RATE_LIMITED"}, "接口限流，稍后自动重试"),
        ({"NETWORK_TIMEOUT"}, "连接超时，请稍后重试"),
        ({"NETWORK_ERROR"}, "网络连接失败，请稍后重试"),
        ({"SERVER_ERROR"}, "服务暂时异常，请稍后重试"),
        ({"INVALID_RESPONSE"}, "余额数据异常，请稍后重试"),
    )
    for matches, reason in reasons:
        if codes & matches:
            break
    else:
        if data.status == "not_configured":
            reason = "未连接，请连接账户"
        elif codes or data.errors or data.status in {"partial", "error"}:
            reason = "余额读取失败，请稍后重试"
        elif data.is_stale or data.quota_source.startswith("cache"):
            reason = "当前显示上次记录，请留意成功更新时间"
        else:
            return "等待首次更新" if data.last_success_at is None else ""
    return ("未更新：" if data.last_success_at is not None else "") + reason


def openai_balance_details(
    data: TokenData | None, *, connected: bool = True, organization: str = ""
) -> str:
    # 优先使用主代理的脱敏显示名；防止误传的原始 org-ID 进入提示或无障碍文本。
    amount = format_openai_balance(data.balance_cny) if connected and data and data.last_success_at else "--"
    organization = ((data.account_label if data else "") or organization) if connected else ""
    organization = re.sub(r"org-[A-Za-z0-9_-]+", lambda match: "org-…" + (
        match.group()[-4:] if len(match.group()) > 11 else ""
    ), organization)
    updated = data.last_success_at.strftime("%Y-%m-%d %H:%M:%S %Z").strip() if data and data.last_success_at else ""
    return "\n".join(filter(None, (
        f"{tr('API 余额')} {amount} · USD",
        f"{tr('所属组织')}：{organization}" if organization else "",
        tr("最后成功更新：{timestamp}", timestamp=updated) if updated else tr("等待首次更新"),
        tr(openai_status_message(data)) if connected else tr("未连接，请连接账户"),
    )))


def provider_status_message(data: TokenData | None, *, provider_id: str = "") -> str:
    """Use error codes, never raw responses, for a safe recovery explanation."""
    if provider_id == "openai":
        return openai_status_message(data)
    if data is None:
        return "尚未采集，等待自动更新"
    codes = set(data.refresh_error_codes) | {error.code for error in data.errors}
    if "AUTH_PENDING" in codes:
        return "正在复核登录状态"
    if codes & {"PERMISSION_DENIED", "FORBIDDEN"}:
        return "令牌权限不足，请检查设置"
    if "AUTH_EXPIRED" in codes:
        return "登录已失效，请重新连接；下方仅为上次记录"
    if "NOT_CONFIGURED" in codes:
        return "请检查账户连接配置"
    if "ACCOUNT_ID_UNAVAILABLE" in codes:
        return "该数据源未提供可验证的账号身份"
    if "RATE_LIMITED" in codes:
        return "接口限流，自动采集将在退避结束后重试"
    if data.is_stale or data.quota_source.startswith("cache"):
        return "当前显示上次记录，请留意成功更新时间"
    if data.errors or data.refresh_error_codes or data.status in {"partial", "error"}:
        return "部分数据未能更新，请留意下方数据来源"
    if data.last_success_at is None:
        return "等待首次更新"
    return ""


def set_quota_tone(bar: QProgressBar, value: QLabel | None, tone: str) -> None:
    # 耗尽后的进度条没有可见色块，数值也要标出状态。只刷新变化的控件，保留阅读位置。
    for widget in (bar, value):
        if widget is not None and widget.property("tone") != tone:
            widget.setProperty("tone", tone)
            widget.style().unpolish(widget)
            widget.style().polish(widget)
            widget.update()


class _QuotaHistory(QWidget):
    """细环主周期的实测剩余额度，纵轴固定 0–100%。"""

    readings: tuple[float, ...] = ()

    def paintEvent(self, event):
        if len(self.readings) < 2:
            return
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        theme = current_theme()
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(theme.accent_soft))
        painter.drawRoundedRect(self.rect(), 6, 6)
        painter.setPen(QPen(QColor(theme.accent), 2))
        painter.drawPolyline(QPolygonF([
            QPointF(6 + i * (self.width() - 12) / (len(self.readings) - 1),
                    4 + (100 - value) * (self.height() - 8) / 100)
            for i, value in enumerate(self.readings)
        ]))
        painter.end()


class LocalUsageSummary(PanelCard):
    """悬停和详情共用同一组本机时段，金额缺失时不补零。"""

    def __init__(self):
        super().__init__(margins=(12, 10, 12, 10))
        columns = QHBoxLayout()
        self.layout().addLayout(columns)
        self.columns = []
        for _ in range(3):
            column = QVBoxLayout()
            column.setSpacing(2)
            labels = []
            for name in ("statLabel", "statValue", "localCost"):
                label = ElidedLabel()
                label.setObjectName(name)
                label.setTextFormat(Qt.TextFormat.PlainText)
                label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
                column.addWidget(label)
                labels.append(label)
            columns.addLayout(column, 1)
            self.columns.append(labels)

    def set_data(self, data: TokenData | None):
        stats = [m for m in data.quota_statistics if m.value_kind == "local_tokens"] if data else []
        # 只有早期日志时明确显示累计量，不在三个近期时段反复显示横线。
        if len(stats) > 3 and all(m.raw_value is None for m in stats[:3]):
            stats = stats[3:4]
        self.setVisible(bool(stats))
        for i, (name, value, cost) in enumerate(self.columns):
            if i >= len(stats):
                for label in (name, value, cost):
                    label.hide()
                continue
            metric = stats[i]
            bind_text(name, metric.title)
            bind_text(value, lambda m=metric: tr(compact_tokens(m.raw_value))
                      if m.raw_value is not None and m.raw_value >= 10_000 else m.value)
            bind_text(cost, metric.detail.partition(" · ")[2])
            for label in (name, value, cost):
                label.setVisible(label is not cost or bool(cost.text()))
                bind_text(label, lambda m=metric: "\n".join(filter(None, (
                    tr("本机日志 · 账户归属未知"), m.value, tr(m.detail),
                ))), method="setToolTip")


class ProviderOverview(QWidget):
    back_requested = Signal()
    refresh_requested = Signal()
    auto_refresh_requested = Signal()
    auto_refresh_stopped = Signal()
    provider_selected = Signal(str)
    connection_requested = Signal(str)

    def __init__(self, parent=None, *, window_limit=2, compact=False):
        super().__init__(parent)
        self._compact = compact
        self._window_limit = max(1, min(2, window_limit))
        self.setObjectName("providerOverview")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 12, 16, 12)
        toolbar = QHBoxLayout()
        self.back_button = bind_text(QPushButton(), "返回面板")
        self.back_button.clicked.connect(self.back_requested)
        self.back_button.hide()
        title = bind_text(QLabel(), "平台总览")
        title.setObjectName("sectionTitle")
        toolbar.addWidget(title, 1)
        self.refresh_button = bind_text(QPushButton(), "刷新总览")
        self.refresh_button.clicked.connect(self.refresh_requested)
        toolbar.addWidget(self.refresh_button)
        self.manage_button = bind_text(QPushButton(), "账户连接")
        self.manage_button.clicked.connect(lambda: self.connection_requested.emit(""))
        toolbar.addWidget(self.manage_button)
        layout.addLayout(toolbar)
        self.hint = bind_text(QLabel(), "仅展示本机已配置平台；各平台额度和币种分别计算")
        self.hint.setWordWrap(True)
        layout.addWidget(self.hint)
        self.scroll = QScrollArea()
        self.scroll.setWidgetResizable(True)
        self.scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.content = QWidget()
        self.cards_layout = QVBoxLayout(self.content)
        self.cards_layout.setSizeConstraint(QLayout.SizeConstraint.SetMinAndMaxSize)
        self.cards_layout.setContentsMargins(0, 0, 6, 0)
        self.cards_layout.setSpacing(8)
        self.empty = bind_text(QLabel(), "尚未配置平台，请打开账户连接")
        self.empty.setWordWrap(True)
        self.cards_layout.addWidget(self.empty)
        self.cards_layout.addStretch()
        self.scroll.setWidget(self.content)
        layout.addWidget(self.scroll, 1)
        self.cards: dict[str, QFrame] = {}
        self._entry_providers: dict[str, str] = {}
        self._style_key = None
        self._icons_dirty = True
        self._auto_timer = QTimer(self)
        self._auto_timer.setInterval(60_000)
        self._auto_timer.timeout.connect(self.auto_refresh_requested)
        theme_controller().changed.connect(self.refresh_theme)
        self.refresh_theme()

    def showEvent(self, event):
        super().showEvent(event)
        self._auto_timer.start()
        # 首次创建时先完成信号连接并绘制缓存，再启动自动采集。
        QTimer.singleShot(0, self._request_visible_refresh)

    def _request_visible_refresh(self):
        # 窗口可能在零延时回调执行前被销毁。
        if isValid(self) and self.isVisible():
            self.auto_refresh_requested.emit()

    def hideEvent(self, event):
        self._auto_timer.stop()
        self.auto_refresh_stopped.emit()
        super().hideEvent(event)

    def set_refreshing(self, refreshing: bool) -> None:
        self.refresh_button.setEnabled(not refreshing)
        bind_text(self.refresh_button, "正在刷新" if refreshing else "刷新总览")

    def set_data(self, snapshots: dict[str, TokenData | None], *, providers: dict[str, str] | None = None, labels: dict[str, str] | None = None) -> None:
        entries = {key: (providers or {}).get(key, key) for key in snapshots}
        self._icons_dirty = self._icons_dirty or entries != self._entry_providers
        self._entry_providers = entries
        snapshots = {key: value for key, value in snapshots.items() if self._entry_providers[key] in PROVIDERS}
        # 保留已有卡片和滚动位置；刷新不得让用户正在阅读的行跳到顶部。
        for provider_id in set(self.cards) - snapshots.keys():
            card = self.cards.pop(provider_id)
            self.cards_layout.removeWidget(card)
            card.deleteLater()
        self.empty.setVisible(not snapshots)
        for index, (entry_id, data) in enumerate(snapshots.items()):
            provider_id = self._entry_providers[entry_id]
            if entry_id not in self.cards:
                card = QFrame()
                card.setObjectName("overviewCard")
                card_layout = QVBoxLayout(card)
                card_layout.setContentsMargins(14, 10, 14, 10)
                heading = QHBoxLayout()
                brand = QLabel()
                brand.setFixedSize(24, 24)
                heading.addWidget(brand)
                name = self._label()
                name.setObjectName("overviewProviderName")
                bind_text(name, PROVIDERS[provider_id].name)
                heading.addWidget(name, 1)
                details = bind_text(QPushButton(), "详情")
                details.clicked.connect(lambda _checked=False, pid=entry_id: self.provider_selected.emit(pid))
                heading.addWidget(details)
                connection = bind_text(QPushButton(), "账户连接")
                connection.setObjectName("overviewConnection")
                connection.clicked.connect(lambda _checked=False, pid=entry_id: self.connection_requested.emit(pid))
                heading.addWidget(connection)
                card_layout.addLayout(heading)
                if self._compact:
                    card_layout.setContentsMargins(16, 14, 16, 14)
                    card_layout.setSpacing(9)
                    card.plan = ElidedLabel()
                    card.plan.setObjectName("quotaPlan")
                    card.plan.setTextFormat(Qt.TextFormat.PlainText)
                    card.plan.setMaximumWidth(146)
                    heading.addWidget(card.plan)
                for name in ("overviewSummary", "overviewStatus", "overviewTimestamp"):
                    label = self._label()
                    label.setObjectName(name)
                    card_layout.addWidget(label)
                gauges = QWidget()
                gauge_layout = QVBoxLayout(gauges)
                padding = 0 if self._compact else 4
                gauge_layout.setContentsMargins(0, padding, 0, padding)
                gauge_layout.setSpacing(14)
                card._gauges = []
                for _ in range(2):
                    row = QWidget()
                    row_layout = QVBoxLayout(row)
                    row_layout.setContentsMargins(0, 0, 0, 0)
                    row_layout.setSpacing(4)
                    line = QHBoxLayout()
                    label, value, reset = (self._label() for _ in range(3))
                    label.setObjectName("overviewWindow")
                    reset.setObjectName("overviewReset")
                    value.setObjectName("overviewValue")
                    value.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
                    # 百分比始终单行，模型全名可以换行。
                    value.setWordWrap(False)
                    value.setSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Preferred)
                    line.addWidget(label, 1)
                    line.addWidget(value)
                    row_layout.addLayout(line)
                    bar = QProgressBar()
                    bar.setRange(0, 1000)
                    bar.setTextVisible(False)
                    bar.setFixedHeight(6 if self._compact else 8)
                    row_layout.addWidget(bar)
                    row_layout.addWidget(reset)
                    gauge_layout.addWidget(row)
                    card._gauges.append((row, label, value, bar, reset))
                if self._compact:
                    card_layout.addWidget(gauges)
                    card.history_title = self._label()
                    card.history_title.setObjectName("overviewReset")
                    card_layout.addWidget(card.history_title)
                    card.history_line = _QuotaHistory()
                    card.history_line.setFixedHeight(38)
                    bind_text(card.history_line, "剩余额度历史", method="setToolTip")
                    card_layout.addWidget(card.history_line)
                    card.periods = LocalUsageSummary()
                    card_layout.addWidget(card.periods)
                else:
                    card_layout.insertWidget(2, gauges)
                self.cards[entry_id] = card
                self.cards_layout.insertWidget(index + 1, card)
            card = self.cards[entry_id]
            alias = (labels or {}).get(entry_id, "")
            bind_text(card.findChild(QLabel, "overviewProviderName"), lambda pid=provider_id, title=alias: tr(PROVIDERS[pid].name) + (" · " + title if title else ""))
            card_layout = card.layout()
            # 复用只读快照供语言切换重算摘要，不复制其中的完整历史记录。
            summary, status, timestamp = (card.findChild(QLabel, name) for name in (
                "overviewSummary", "overviewStatus", "overviewTimestamp",
            ))
            bind_text(summary, lambda pid=provider_id, value=data: self._summary(pid, value))
            available = bool(data and data.last_success_at)
            subscription = PROVIDERS[provider_id].supports_subscription_quota
            openai_view = provider_id == "openai"
            if openai_view:
                not_configured = bool(data and (data.status == "not_configured" or "NOT_CONFIGURED" in (
                    set(data.refresh_error_codes) | {error.code for error in data.errors}
                )))
                bind_text(card.findChild(QPushButton, "overviewConnection"), "连接账户" if not_configured else "账户连接")
                bind_text(card, lambda value=data: "<qt>" + escape(openai_balance_details(value)).replace("\n", "<br>") + "</qt>", method="setToolTip")
                bind_text(card, lambda value=data: openai_balance_details(value), method="setAccessibleDescription")
            windows = data.quota_windows if data else []
            if self._compact:
                # 悬停卡与双环必须展示同一模型组，不能拼接两个不同模型组各自最紧的周期。
                if windows:
                    primary, weekly = compact_quota_windows(provider_id, windows)
                    if provider_id == "gemini" or primary.id.startswith("cli:"):
                        windows = windows[:2]
                    else:
                        windows = [primary, weekly] if weekly else [primary]
                plan = data.account_plan if data else ""
                bind_text(card.plan, plan)
                card.plan.setVisible(bool(plan))
                card.history_line.readings = windows[0].remaining_history if windows else ()
                card.history_line.setVisible(len(card.history_line.readings) > 1)
                card.history_title.setVisible(len(card.history_line.readings) > 1)
                if card.history_line.readings:
                    bind_text(card.history_title, lambda name=windows[0].title: tr(name) + " · " + tr("剩余额度历史"))
                card.history_line.update()
                card.periods.set_data(data if data and data.statistics_source == "device" else None)
            else:
                windows = sorted(windows, key=lambda w: quota_used_percent(w.used_percent) or 0, reverse=True)
            # 未知或缺失额度不绘制进度；过期读数用灰色并保留醒目的状态说明。
            summary.setVisible(not available or (subscription and not windows))
            message = provider_status_message(data, provider_id=provider_id)
            for position, (row, label, value, bar, reset) in enumerate(card._gauges):
                row.setVisible(available and (position == 0 if openai_view else
                               not subscription or position < min(len(windows), self._window_limit)))
                if not available:
                    continue
                if subscription and position < len(windows):
                    window = windows[position]
                    used = quota_used_percent(window.used_percent)
                    remaining = max(0, 100 - used) if used is not None else None
                    bind_text(label, window.title)
                    bind_text(value, lambda amount=remaining: quota_percent(amount, label="剩余") if amount is not None else "--")
                    bar.setVisible(remaining is not None)
                    bar.setValue(round(remaining * 10) if remaining is not None else 0)
                    tone = quota_tone(remaining, stale=bool(message), resets_at=window.resets_at)
                    set_quota_tone(bar, value, tone)
                    bind_text(bar, window.title, method="setAccessibleName")
                    bind_text(bar, lambda amount=remaining: tr("剩余 {remaining}%", remaining=f"{amount:g}") if amount is not None else "--", method="setAccessibleDescription")
                    bind_text(value, bar.accessibleDescription, method="setToolTip")
                    def detail(current=window, percent=used) -> str:
                        countdown = quota_reset_text(current.resets_at)
                        if self._compact:
                            return "\n".join(filter(None, (countdown, tr(current.detail))))
                        if percent is None:
                            return countdown
                        return tr("已用 {value}%", value=f"{percent:g}") + " · " + countdown
                    bind_text(reset, detail)
                    reset.show()
                elif not subscription:
                    bind_text(label, PROVIDERS[provider_id].balance_label if position == 0 else "今日使用金额")
                    value.setText(format_openai_balance(data.balance_cny) if openai_view and position == 0
                                  else "--" if openai_view else
                                  format_money(data.balance_cny if position == 0 else data.today_cost_cny, data.currency))
                    bar.hide()
                    reset.hide()
            if available and subscription and len(windows) > self._window_limit:
                bind_text(summary, lambda count=len(windows) - self._window_limit: tr("还有 {count} 个额度窗口，请查看详情", count=count))
                summary.show()
            bind_text(status, message)
            status.setVisible(bool(message))
            updated = data.last_success_at.astimezone() if data and data.last_success_at else None
            source = ("缓存数据" if data.quota_source.startswith("cache") else
                      "本机快照" if data.quota_source == "local_snapshot" else "接口数据") if data else ""

            def full_timestamp(value=updated, origin=source):
                if not value:
                    return tr("等待首次更新")
                return tr("最后成功更新：{timestamp}", timestamp=value.strftime("%Y-%m-%d %H:%M:%S")) + " · " + tr(origin)

            if self._compact:
                bind_text(card.findChild(QLabel, "overviewProviderName"), full_timestamp, method="setToolTip")
                origin = data.account_label if data and provider_id == "antigravity" else ""
                bind_text(timestamp, lambda label=origin, stamp=updated, kind=source:
                          f"{tr(label or kind)}  ·  {stamp:%m/%d %H:%M}" if stamp else "")
                timestamp.setVisible(bool(updated))
            else:
                bind_text(timestamp, full_timestamp)
        self.refresh_theme()

        # 新卡片不再靠重设 QSS 隐式触发布局；显式更新滚动范围，保留当前阅读位置。
        self.cards_layout.activate()

    @staticmethod
    def _label() -> QLabel:
        label = QLabel()
        # 平台名称和窗口标题来自接口，禁止 Qt 自动解释为 HTML。
        label.setTextFormat(Qt.TextFormat.PlainText)
        label.setWordWrap(True)
        label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        return label

    @staticmethod
    def _summary(provider_id: str, data: TokenData | None) -> str:
        if data is None or data.last_success_at is None:
            return "--"
        provider = PROVIDERS[provider_id]
        if provider_id == "openai":
            return f"{tr(provider.balance_label)} · {format_openai_balance(data.balance_cny)}"
        if provider.supports_subscription_quota:
            # 最紧张的窗口先展示，不能只取接口前两项而漏掉受限模型。
            windows = sorted(data.quota_windows, key=lambda w: quota_used_percent(w.used_percent) or 0, reverse=True)
            rows = []
            for window in windows[:2]:
                used = quota_used_percent(window.used_percent)
                remaining = tr("剩余 {remaining}%", remaining=f"{max(0, 100 - used):g}") if used is not None else "--"
                reset = tr(format_reset_countdown(window.resets_at)) if window.resets_at else tr("平台未提供重置时间")
                rows.append(f"{tr(window.title)} · {remaining} · {reset}")
            if len(windows) > 2:
                rows.append(tr("还有 {count} 个额度窗口，请查看详情", count=len(windows) - 2))
            if not rows and data.quota_metrics:
                return "\n".join(f"{tr(metric.title)} · {format_quota_metric(metric)}" for metric in data.quota_metrics[:2])
            return "\n".join(rows) or tr("暂无可用额度，请查看详情")
        return "\n".join((
            f"{tr(provider.balance_label)} · {format_money(data.balance_cny, data.currency)}",
            f"{tr('今日使用金额')} · {format_money(data.today_cost_cny, data.currency)}",
        ))

    def refresh_theme(self, *_args) -> None:
        tokens = current_theme()
        key = (tokens.name, tokens.surface, tokens.elevated, tokens.border, tokens.text,
               tokens.subtext, tokens.accent, tokens.success, tokens.warning, tokens.danger, tokens.muted)
        changed = key != self._style_key
        if not changed and not self._icons_dirty:
            return
        border = QColor(tokens.border)
        divider = f"rgba({border.red()}, {border.green()}, {border.blue()}, 82)"
        # 数据更新不应重新 polish 整个看板；仅主题变化时设置 QSS，新增卡片只补图标。
        if changed:
            self._style_key = key
            self.setStyleSheet(f"""
            QWidget#providerOverview {{ background: transparent; color: {tokens.text}; }}
            QFrame#overviewCard {{ background: {tokens.surface}; border: 1px solid {divider}; border-radius: 8px; }}
            QFrame#overviewCard QLabel {{ background: transparent; color: {tokens.text}; border: none; }}
            QFrame#overviewCard QLabel#overviewProviderName {{ font-size: 16px; font-weight: 600; }}
            QFrame#overviewCard QLabel#overviewWindow {{ font-size: 13px; font-weight: 600; }}
            QFrame#overviewCard QLabel#quotaPlan {{ background: {tokens.chip_fill}; border-radius: 9px; padding: 3px 9px; font-weight: 600; }}
            QFrame#overviewCard QLabel#statLabel, QFrame#overviewCard QLabel#localCost {{ color: {tokens.subtext}; font-size: 11px; }}
            QFrame#overviewCard QLabel#overviewValue {{ font-size: 16px; font-weight: 600; }}
            QFrame#overviewCard QLabel#overviewValue[tone="low"], QFrame#overviewCard QLabel#overviewStatus {{ color: {tokens.warning}; }}
            QFrame#overviewCard QLabel#overviewValue[tone="empty"] {{ color: {tokens.danger}; }}
            QFrame#overviewCard QLabel#overviewValue[tone="stale"] {{ color: {tokens.muted}; }}
            QFrame#overviewCard QLabel#overviewTimestamp {{ color: {tokens.subtext}; font-size: 12px; padding-bottom: 8px; border-bottom: 1px solid {divider}; }}
            QFrame#overviewCard QProgressBar {{ background: {divider}; border: 0; border-radius: 4px; }}
            QFrame#overviewCard QProgressBar::chunk {{ background: {tokens.success}; border-radius: 4px; }}
            QFrame#overviewCard QProgressBar[tone="low"]::chunk {{ background: {tokens.warning}; }}
            QFrame#overviewCard QProgressBar[tone="stale"]::chunk {{ background: {tokens.muted}; }}
            QWidget#providerOverview QPushButton {{ min-height: 28px; padding: 0 12px; border: 1px solid {divider}; border-radius: 9px; }}
        """)
        for entry_id, card in self.cards.items():
            provider_id = self._entry_providers[entry_id]
            card.layout().itemAt(0).layout().itemAt(0).widget().setPixmap(provider_icon(provider_id, 24).pixmap(24, 24))
        self._icons_dirty = False
