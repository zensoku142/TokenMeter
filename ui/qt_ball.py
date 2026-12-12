"""Custom-painted floating usage ball."""

from __future__ import annotations

import logging
import math
from datetime import datetime
from functools import lru_cache

from PySide6.QtCore import (
    QEasingCurve,
    QElapsedTimer,
    QPoint,
    QPointF,
    QRectF,
    Qt,
    QTimer,
    QVariantAnimation,
    Signal,
)
from PySide6.QtGui import (
    QColor,
    QFont,
    QFontMetrics,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QRadialGradient,
    QRegion,
)
from PySide6.QtWidgets import QWidget

from config import runtime as config_manager
from ui.formatting import WEEKLY_QUOTA_ALERTS, quota_tone
from ui.i18n import bind_text, tr
from ui.panel_card import CompactBackdrop, sync_panel_material
from ui.qt_backdrop import acrylic_supported, transparency_allowed
from ui.qt_theme import (
    DARK_THEME,
    LIGHT_THEME,
    current_theme,
    paint_compact_glass,
    paint_panel_surface,
    theme_controller,
)

logger = logging.getLogger(__name__)

DESIGN_SIZE = 120

# 液体手感参数集中在这里，避免调试波动时在事件和绘制代码间追逐魔法数字。
LIQUID_NODE_COUNT = 14
SPRING_STRENGTH = 48.0
DAMPING = 6.4
WAVE_SPREAD = 44.0
MOUSE_IMPULSE_STRENGTH = 0.075
MOUSE_SPLIT_MIN_WIDTH = 1.8
MOUSE_SPLIT_MAX_WIDTH = 3.5
DRAG_INERTIA_STRENGTH = 0.0045
MAX_WAVE_HEIGHT = 0.16
SETTLE_HEIGHT_THRESHOLD = 0.0012
SETTLE_VELOCITY_THRESHOLD = 0.006
POINTER_SAMPLE_INTERVAL_MS = 8
POINTER_VELOCITY_FILTER = 0.3
ACTIVE_FRAME_INTERVAL_MS = 16
IDLE_FRAME_INTERVAL_MS = 40
IDLE_WAVE_PRIMARY_AMPLITUDE = 1.85
IDLE_WAVE_SECONDARY_AMPLITUDE = 0.55
IDLE_WAVE_TERTIARY_AMPLITUDE = 0.22
IDLE_WEIGHT_ACTIVE = 0.28
HIGH_LEVEL_FLOW_START = 0.80
INTERNAL_FLOW_DECAY = 1.8
INTERNAL_FLOW_VELOCITY_DECAY = 3.2
HIGH_LEVEL_SURFACE_START = 0.90
FULL_LEVEL_OBSERVATION_BAND_PX = 7.0

# Codex 使用独立的轻量液面模型。坐标、速度和加速度都按球直径归一化，
# 因此用户缩放悬浮球后仍保持相同手感。
CODEX_FIXED_STEP_SECONDS = 1 / 120
CODEX_MAX_FRAME_SECONDS = 0.05
CODEX_MAX_SUBSTEPS = 6
CODEX_TILT_LIMIT = math.radians(12)
CODEX_GRAVITY_REFERENCE = 30.0
CODEX_TILT_FREQUENCY = 11.5
CODEX_TILT_DAMPING_RATIO = 0.62
CODEX_ACCELERATION_DECAY = 7.0
CODEX_TARGET_FILTER_RATE = 11.0
CODEX_ACCELERATION_LIMIT = 48.0
CODEX_JERK_LIMIT = 320.0
CODEX_VELOCITY_TAU = 0.055
CODEX_ACCELERATION_TAU = 0.075
CODEX_STOP_TIME = 0.085
# 小球缩放后也要有清晰可见的波峰；约 4.6 秒一个周期，面积校正保持额度水位不变。
CODEX_IDLE_SPEED = 3.8
CODEX_IDLE_AMPLITUDE_PX = 3.5
CODEX_DYNAMIC_AMPLITUDE_PX = 1.2
CODEX_AREA_SAMPLES = 128
CODEX_SURFACE_SAMPLES = 64
PILL_WIDTH = 240
PILL_HEIGHT = 36


class CodexLiquidMotion:
    """Fixed-step, acceleration-driven motion for the Codex liquid surface."""

    def __init__(self) -> None:
        self.angle = 0.0
        self.angular_velocity = 0.0
        self.target_angle = 0.0
        self.external_acceleration_x = 0.0
        self.external_acceleration_y = 0.0
        self._accumulator = 0.0

    def reset(self) -> None:
        self.angle = 0.0
        self.angular_velocity = 0.0
        self.target_angle = 0.0
        self.external_acceleration_x = 0.0
        self.external_acceleration_y = 0.0
        self._accumulator = 0.0

    @property
    def activity(self) -> float:
        return max(
            abs(self.angle),
            abs(self.angular_velocity) * 0.08,
            abs(self.target_angle),
            abs(self.external_acceleration_x) / CODEX_ACCELERATION_LIMIT,
            abs(self.external_acceleration_y) / CODEX_ACCELERATION_LIMIT,
        )

    @property
    def settled(self) -> bool:
        return (
            abs(self.angle) < math.radians(0.08)
            and abs(self.angular_velocity) < math.radians(0.6)
            and abs(self.target_angle) < math.radians(0.05)
            and abs(self.external_acceleration_x) < 0.04
            and abs(self.external_acceleration_y) < 0.04
        )

    def apply_container_acceleration(
        self,
        acceleration_x: float,
        acceleration_y: float = 0.0,
    ) -> None:
        self.external_acceleration_x = max(
            -CODEX_ACCELERATION_LIMIT,
            min(CODEX_ACCELERATION_LIMIT, float(acceleration_x)),
        )
        self.external_acceleration_y = max(
            -CODEX_ACCELERATION_LIMIT,
            min(CODEX_ACCELERATION_LIMIT, float(acceleration_y)),
        )

    def _fixed_step(self, dt: float) -> None:
        self.external_acceleration_x *= math.exp(-CODEX_ACCELERATION_DECAY * dt)
        self.external_acceleration_y *= math.exp(-CODEX_ACCELERATION_DECAY * dt)
        effective_gravity = max(
            CODEX_GRAVITY_REFERENCE * 0.55,
            CODEX_GRAVITY_REFERENCE - self.external_acceleration_y * 0.35,
        )
        desired_angle = max(
            -CODEX_TILT_LIMIT,
            min(
                CODEX_TILT_LIMIT,
                math.atan2(self.external_acceleration_x, effective_gravity),
            ),
        )
        target_alpha = 1 - math.exp(-CODEX_TARGET_FILTER_RATE * dt)
        self.target_angle += (desired_angle - self.target_angle) * target_alpha

        angular_acceleration = (
            CODEX_TILT_FREQUENCY**2 * (self.target_angle - self.angle)
            - 2
            * CODEX_TILT_DAMPING_RATIO
            * CODEX_TILT_FREQUENCY
            * self.angular_velocity
        )
        self.angular_velocity += angular_acceleration * dt
        self.angle += self.angular_velocity * dt
        if not math.isfinite(self.angle) or not math.isfinite(self.angular_velocity):
            self.reset()
            return
        self.angle = max(-CODEX_TILT_LIMIT, min(CODEX_TILT_LIMIT, self.angle))

    def step(self, elapsed_seconds: float) -> None:
        frame = max(0.0, min(CODEX_MAX_FRAME_SECONDS, float(elapsed_seconds)))
        self._accumulator += frame
        substeps = 0
        while (
            self._accumulator >= CODEX_FIXED_STEP_SECONDS
            and substeps < CODEX_MAX_SUBSTEPS
        ):
            self._fixed_step(CODEX_FIXED_STEP_SECONDS)
            self._accumulator -= CODEX_FIXED_STEP_SECONDS
            substeps += 1
        if substeps == CODEX_MAX_SUBSTEPS:
            self._accumulator = min(self._accumulator, CODEX_FIXED_STEP_SECONDS)


class LiquidSurfaceState:
    """Fourteen-point free surface that creates fluid-looking separation cheaply."""

    def __init__(self, node_count: int = LIQUID_NODE_COUNT) -> None:
        self.node_count = node_count
        self.heights = [0.0] * node_count
        self.velocities = [0.0] * node_count
        self.idle_phase = 0.0
        self.idle_speed = 1.0
        self.idle_weight = 1.0
        self.drag_tilt = 0.0
        self.vertical_compression = 0.0

    def reset(self) -> None:
        self.heights[:] = [0.0] * self.node_count
        self.velocities[:] = [0.0] * self.node_count
        self.idle_phase = 0.0
        self.idle_speed = 1.0
        self.idle_weight = 1.0
        self.drag_tilt = 0.0
        self.vertical_compression = 0.0

    def clear_motion(self) -> None:
        self.heights[:] = [0.0] * self.node_count
        self.velocities[:] = [0.0] * self.node_count
        self.drag_tilt = 0.0
        self.vertical_compression = 0.0

    @property
    def activity(self) -> float:
        return max(
            max((abs(value) for value in self.heights), default=0.0),
            max((abs(value) for value in self.velocities), default=0.0) * 0.12,
            abs(self.drag_tilt),
            abs(self.vertical_compression),
        )

    @property
    def settled(self) -> bool:
        return (
            max((abs(value) for value in self.heights), default=0.0) < SETTLE_HEIGHT_THRESHOLD
            and max((abs(value) for value in self.velocities), default=0.0)
            < SETTLE_VELOCITY_THRESHOLD
            and abs(self.drag_tilt) < SETTLE_HEIGHT_THRESHOLD
            and abs(self.vertical_compression) < SETTLE_HEIGHT_THRESHOLD
        )

    def disturb(
        self,
        node_position: float,
        normalized_speed: float,
        direction_x: float,
    ) -> None:
        speed = max(0.0, min(7.0, normalized_speed))
        if speed <= 0:
            return
        width = min(
            MOUSE_SPLIT_MAX_WIDTH,
            MOUSE_SPLIT_MIN_WIDTH + speed * 0.28,
        )
        strength = min(0.46, speed * MOUSE_IMPULSE_STRENGTH)
        self.idle_weight = min(self.idle_weight, IDLE_WEIGHT_ACTIVE)
        direction = 1.0 if direction_x >= 0 else -1.0
        for index in range(self.node_count):
            offset = index - node_position
            distance = abs(offset)
            if distance > width * 1.2:
                continue
            # 中间向下、两肩向上；前肩略高、尾侧略深，形成分流而非单点橡皮筋凹陷。
            trough = math.exp(-((distance / max(0.01, width * 0.42)) ** 2))
            crest = math.exp(-(((distance - width * 0.72) / max(0.01, width * 0.22)) ** 2))
            directional_crest = 1.14 if offset * direction > 0 else 0.92
            trailing_wake = (
                math.exp(-(((offset + direction * width * 0.32) / (width * 0.34)) ** 2)) * 0.16
            )
            self.velocities[index] += strength * (
                trough + trailing_wake - crest * 0.82 * directional_crest
            )

    def add_drag_acceleration(self, acceleration_x: float, acceleration_y: float) -> None:
        tilt_impulse = acceleration_x * DRAG_INERTIA_STRENGTH
        compression_impulse = acceleration_y * DRAG_INERTIA_STRENGTH * 0.55
        self.idle_weight = min(self.idle_weight, 0.22)
        self.drag_tilt = max(
            -MAX_WAVE_HEIGHT * 2.25,
            min(
                MAX_WAVE_HEIGHT * 2.25,
                self.drag_tilt + acceleration_x * DRAG_INERTIA_STRENGTH,
            ),
        )
        self.vertical_compression = max(
            -MAX_WAVE_HEIGHT,
            min(
                MAX_WAVE_HEIGHT,
                self.vertical_compression + acceleration_y * DRAG_INERTIA_STRENGTH * 0.55,
            ),
        )
        for index in range(self.node_count):
            centered = index / (self.node_count - 1) - 0.5
            compression_shape = 1 - centered * centered * 4 - 2 / 3
            self.velocities[index] += (
                tilt_impulse * centered * 1.7 + compression_impulse * compression_shape * 0.8
            )

    def step(self, elapsed_seconds: float) -> None:
        dt = max(0.001, min(0.05, elapsed_seconds))
        self.idle_phase += dt * self.idle_speed
        previous = list(self.heights)
        velocity_damping = math.exp(-DAMPING * dt)
        target_idle_weight = 1.0 if self.activity < 0.012 else IDLE_WEIGHT_ACTIVE
        blend_rate = 1.6 if target_idle_weight > self.idle_weight else 8.0
        self.idle_weight += (target_idle_weight - self.idle_weight) * (
            1 - math.exp(-blend_rate * dt)
        )

        for index in range(self.node_count):
            progress = index / (self.node_count - 1)
            centered = progress - 0.5
            drag_target = self.drag_tilt * centered * 2
            # 上下加速度使用零均值的弧形目标，只产生压缩/回弹，不篡改平均额度。
            compression_shape = 1 - centered * centered * 4 - 2 / 3
            target = drag_target + self.vertical_compression * compression_shape
            left = previous[index - 1] if index > 0 else previous[index]
            right = previous[index + 1] if index < self.node_count - 1 else previous[index]
            neighbor_force = (left + right - previous[index] * 2) * WAVE_SPREAD
            acceleration = (target - previous[index]) * SPRING_STRENGTH + neighbor_force
            self.velocities[index] = (self.velocities[index] + acceleration * dt) * velocity_damping
            self.heights[index] = max(
                -MAX_WAVE_HEIGHT,
                min(
                    MAX_WAVE_HEIGHT,
                    previous[index] + self.velocities[index] * dt,
                ),
            )

        # 浮动只改变液面形状，平均高度必须继续精确表达真实额度。
        mean_height = sum(self.heights) / self.node_count
        mean_velocity = sum(self.velocities) / self.node_count
        self.heights[:] = [height - mean_height for height in self.heights]
        self.velocities[:] = [velocity - mean_velocity for velocity in self.velocities]
        self.drag_tilt *= math.exp(-5.4 * dt)
        self.vertical_compression *= math.exp(-7.0 * dt)


class FloatingUsageBall(QWidget):
    pressed = Signal(QPoint)
    dragged = Signal(QPoint)
    released = Signal(QPoint)
    resize_requested = Signal(int)

    def __init__(self, size: int = 88, parent: QWidget | None = None):
        super().__init__(parent)
        self.setFixedSize(size, size)
        self.setMouseTracking(True)
        self.setCursor(Qt.CursorShape.OpenHandCursor)
        self._today = "--"
        self._balance = "--"
        self._primary_label = "今日使用"
        self._secondary_label = "余额"
        self._quota_mode = False
        self._quota_remaining: float | None = None
        self._quota_value_text = ""
        self._quota_reset_text = ""
        self._quota_reset_clock = ""
        self._quota_title = "周额度"
        self._quota_secondary_remaining: float | None = None
        self._quota_secondary_title = ""
        self._quota_secondary_reset_text = ""
        self._quota_secondary_counterclockwise = False
        self._quota_tone = "normal"
        self._quota_secondary_tone = "normal"
        self._wave_phase = 0.0
        self._liquid_surface = LiquidSurfaceState()
        self._pointer_last_local: QPointF | None = None
        self._pointer_smoothed_velocity = QPointF()
        self._pointer_clock = QElapsedTimer()
        self._drag_last_global: QPointF | None = None
        self._drag_last_velocity = QPointF()
        self._drag_clock = QElapsedTimer()
        self._motion_provider_id = ""
        self._codex_motion = CodexLiquidMotion()
        self._container_motion_active = False
        self._container_last_position: QPointF | None = None
        self._container_velocity = QPointF()
        self._container_acceleration = QPointF()
        self._container_clock = QElapsedTimer()
        self._wave_clock = QElapsedTimer()
        self._wave_clock.start()
        self._wave_timer = QTimer(self)
        self._wave_timer.setTimerType(Qt.TimerType.PreciseTimer)
        self._wave_timer.setInterval(ACTIVE_FRAME_INTERVAL_MS)
        self._wave_timer.timeout.connect(self._advance_wave)
        self._quota_geometry_cache: dict[float, tuple[QRectF, QPainterPath]] = {}
        self._water_gradient_cache: dict[
            tuple[str, str, float, float], QLinearGradient
        ] = {}
        self._quota_font_cache: dict[int, QFont] = {}
        self._debug_profile: dict[str, tuple[int, int]] = {}
        self._wheel_delta_remainder = 0
        self._water_shine_gradient = QLinearGradient(-36, 0, 36, 0)
        self._water_shine_gradient.setColorAt(0.0, QColor(255, 255, 255, 0))
        self._water_shine_gradient.setColorAt(0.38, QColor(255, 255, 255, 4))
        self._water_shine_gradient.setColorAt(0.5, QColor(225, 247, 255, 26))
        self._water_shine_gradient.setColorAt(0.62, QColor(255, 255, 255, 4))
        self._water_shine_gradient.setColorAt(1.0, QColor(255, 255, 255, 0))
        self._deep_flow_gradient = QLinearGradient(-44, 0, 44, 0)
        self._refresh_deep_flow_gradient()
        self._internal_flow_center = QPointF(DESIGN_SIZE / 2, DESIGN_SIZE / 2)
        self._internal_flow_direction = QPointF(1, 0)
        self._internal_flow_velocity = QPointF()
        self._internal_flow_strength = 0.0
        self._internal_flow_age = 0.0
        self._glass_highlight_path = QPainterPath(QPointF(23, 47))
        self._glass_highlight_path.cubicTo(
            QPointF(27, 29),
            QPointF(43, 18),
            QPointF(68, 17),
        )
        self._peak_highlight = False
        self._hovered = False
        self._active = False
        self._blur = False
        self._available = False
        self._backdrop: CompactBackdrop | None = None
        self._press = QVariantAnimation(self)
        self._press.setStartValue(0.0)
        self._press.setEndValue(1.0)
        self._press.valueChanged.connect(lambda _: self.update())
        theme_controller().changed.connect(self._on_theme_changed)
        theme_controller().opacity_preview_changed.connect(self._refresh_surface)

    def _on_theme_changed(self, _mode: str, _resolved: str) -> None:
        self._water_gradient_cache.clear()
        self._refresh_deep_flow_gradient()
        self._refresh_surface()

    def _refresh_surface(self) -> None:
        sync_panel_material(self, blur=self._blur, available=self._available)
        self.update()

    def _backdrop_rect(self):
        # 只在圆内的读数区域启用矩形系统磨砂，外圈用径向渐变过渡到玻璃边缘。
        inset = math.ceil(self.width() * (0.21 if self._peak_highlight else 0.18))
        return self.rect().adjusted(inset, inset, -inset, -inset)

    def _animate_press(self, pressed: bool) -> None:
        # 只缩放绘制内容，鼠标命中区域和拖拽锚点始终跟随真实窗口。
        start = self._press.currentValue()
        self._press.stop()
        self._press.setStartValue(start)
        self._press.setEndValue(1.0 if pressed else 0.0)
        self._press.setDuration(100 if pressed else 175)
        self._press.setEasingCurve(QEasingCurve.Type.OutCubic if pressed else QEasingCurve.Type.OutBack)
        self._press.start()

    @staticmethod
    def _water_top_color(theme) -> QColor:
        default = LIGHT_THEME if theme.name == "light" else DARK_THEME
        if theme.accent.upper() == default.accent.upper():
            return QColor("#73BDFF" if theme.name == "light" else "#5CA6FF")
        return QColor(theme.accent).lighter(138 if theme.name == "light" else 126)

    def _refresh_deep_flow_gradient(self) -> None:
        theme = current_theme()
        default = LIGHT_THEME if theme.name == "light" else DARK_THEME
        deep = (
            QColor(8, 35, 98)
            if theme.accent.upper() == default.accent.upper()
            else QColor(theme.accent).darker(175)
        )
        self._deep_flow_gradient = QLinearGradient(-44, 0, 44, 0)
        for position, alpha in (
            (0.0, 0),
            (0.38, 3),
            (0.5, 24),
            (0.62, 3),
            (1.0, 0),
        ):
            color = QColor(deep)
            color.setAlpha(alpha)
            self._deep_flow_gradient.setColorAt(position, color)

    def _record_debug_profile(self, name: str, elapsed_ns: int) -> None:
        if not logger.isEnabledFor(logging.DEBUG):
            return
        count, total_ns = self._debug_profile.get(name, (0, 0))
        count += 1
        total_ns += elapsed_ns
        if count >= 120:
            logger.debug(
                "Codex water ball %s average: %.3f ms",
                name,
                total_ns / count / 1_000_000,
            )
            count, total_ns = 0, 0
        self._debug_profile[name] = (count, total_ns)

    @property
    def realistic_motion_enabled(self) -> bool:
        return self._motion_provider_id == "codex"

    def _reset_container_motion(self) -> None:
        self._container_motion_active = False
        self._container_last_position = None
        self._container_velocity = QPointF()
        self._container_acceleration = QPointF()
        self._codex_motion.reset()

    def set_motion_provider(self, provider_id: str) -> None:
        provider_id = str(provider_id or "").strip().lower()
        if provider_id == self._motion_provider_id:
            return
        self._motion_provider_id = provider_id
        self._reset_container_motion()
        self._liquid_surface.clear_motion()
        if self._quota_remaining is not None and self._quota_remaining > 0:
            self._liquid_surface.idle_speed = (
                CODEX_IDLE_SPEED
                if self.realistic_motion_enabled
                else self._idle_flow_speed(self._quota_remaining / 100)
            )
            self._ensure_animation()
        self.update()

    def begin_container_motion(self, position: QPointF) -> bool:
        if (
            not self.realistic_motion_enabled
            or not self._quota_mode
            or self._quota_remaining is None
            or self._quota_remaining <= 0
        ):
            return False
        self._container_motion_active = True
        self._container_last_position = QPointF(position)
        self._container_velocity = QPointF()
        self._container_acceleration = QPointF()
        self._container_clock.restart()
        self._ensure_animation()
        return True

    def sample_container_motion(
        self,
        position: QPointF,
        elapsed_seconds: float | None = None,
    ) -> bool:
        if not self._container_motion_active or self._container_last_position is None:
            return False
        explicit_elapsed = elapsed_seconds is not None
        if elapsed_seconds is None:
            elapsed_ms = self._container_clock.elapsed()
            if 0 <= elapsed_ms < POINTER_SAMPLE_INTERVAL_MS:
                return False
            self._container_clock.restart()
            elapsed_seconds = 0.016 if elapsed_ms <= 0 else elapsed_ms / 1000
        dt = max(0.008, min(CODEX_MAX_FRAME_SECONDS, float(elapsed_seconds)))
        delta = QPointF(position) - self._container_last_position
        self._container_last_position = QPointF(position)
        side = max(1.0, min(self.width(), self.height()))
        raw_velocity = QPointF(
            max(-10.0, min(10.0, delta.x() / side / dt)),
            max(-10.0, min(10.0, delta.y() / side / dt)),
        )
        velocity_alpha = 1 - math.exp(-dt / CODEX_VELOCITY_TAU)
        previous_velocity = QPointF(self._container_velocity)
        velocity = QPointF(
            previous_velocity.x()
            + (raw_velocity.x() - previous_velocity.x()) * velocity_alpha,
            previous_velocity.y()
            + (raw_velocity.y() - previous_velocity.y()) * velocity_alpha,
        )
        raw_acceleration = QPointF(
            (velocity.x() - previous_velocity.x()) / dt,
            (velocity.y() - previous_velocity.y()) / dt,
        )
        acceleration_alpha = 1 - math.exp(-dt / CODEX_ACCELERATION_TAU)
        candidate_x = self._container_acceleration.x() + (
            raw_acceleration.x() - self._container_acceleration.x()
        ) * acceleration_alpha
        candidate_y = self._container_acceleration.y() + (
            raw_acceleration.y() - self._container_acceleration.y()
        ) * acceleration_alpha
        max_delta = CODEX_JERK_LIMIT * dt
        acceleration = QPointF(
            self._container_acceleration.x()
            + max(
                -max_delta,
                min(max_delta, candidate_x - self._container_acceleration.x()),
            ),
            self._container_acceleration.y()
            + max(
                -max_delta,
                min(max_delta, candidate_y - self._container_acceleration.y()),
            ),
        )
        acceleration.setX(
            max(-CODEX_ACCELERATION_LIMIT, min(CODEX_ACCELERATION_LIMIT, acceleration.x()))
        )
        acceleration.setY(
            max(-CODEX_ACCELERATION_LIMIT, min(CODEX_ACCELERATION_LIMIT, acceleration.y()))
        )
        self._container_velocity = velocity
        self._container_acceleration = acceleration
        self._codex_motion.apply_container_acceleration(
            acceleration.x(), acceleration.y()
        )

        # Windows 拖动顶层窗口时普通定时器可能暂停，拖动采样同时推进固定步长状态。
        wave_elapsed_ms = self._wave_clock.restart()
        frame_seconds = (
            dt
            if explicit_elapsed or wave_elapsed_ms <= 0
            else min(wave_elapsed_ms, 50) / 1000
        )
        self._step_animation_state(frame_seconds)
        self.repaint()
        self._ensure_animation()
        return True

    def end_container_motion(
        self,
        position: QPointF,
        elapsed_seconds: float | None = None,
    ) -> bool:
        if not self._container_motion_active:
            return False
        position = QPointF(position)
        if self._container_last_position is not None and position != self._container_last_position:
            self.sample_container_motion(position, elapsed_seconds)
        stop_acceleration_x = max(
            -CODEX_ACCELERATION_LIMIT,
            min(CODEX_ACCELERATION_LIMIT, -self._container_velocity.x() / CODEX_STOP_TIME),
        )
        stop_acceleration_y = max(
            -CODEX_ACCELERATION_LIMIT,
            min(CODEX_ACCELERATION_LIMIT, -self._container_velocity.y() / CODEX_STOP_TIME),
        )
        self._codex_motion.apply_container_acceleration(
            stop_acceleration_x, stop_acceleration_y
        )
        self._container_acceleration = QPointF(stop_acceleration_x, stop_acceleration_y)
        self._container_motion_active = False
        self._container_last_position = None
        self._container_velocity = QPointF()
        self._ensure_animation()
        return True

    def set_values(self, today: str, balance: str) -> None:
        if self._today == today and self._balance == balance:
            return
        self._today = today
        self._balance = balance
        self.update()

    def set_labels(self, primary: str, secondary: str) -> None:
        primary = str(primary)[:8]
        secondary = str(secondary)[:8]
        if (self._primary_label, self._secondary_label) == (primary, secondary):
            return
        self._primary_label = primary
        self._secondary_label = secondary
        self.update()

    @staticmethod
    def _compact_reset_text(value: str) -> str:
        return (
            str(value).replace(" 天 ", "天 ").replace(" 小时", "小时").replace(" 分钟", "分钟")[:10]
        )

    def set_quota_state(
        self,
        remaining_percent: float | None,
        reset_text: str,
        title: str = "周额度",
        *,
        value_text: str = "",
        reset_clock: str = "",
        secondary_remaining_percent: float | None = None,
        secondary_title: str = "",
        secondary_reset_text: str = "",
        stale: bool = False,
        resets_at: datetime | None = None,
        secondary_resets_at: datetime | None = None,
    ) -> None:
        try:
            raw_remaining = float(remaining_percent) if remaining_percent is not None else float("nan")
            # 非有限值参与 min/max 可能被误夹成满额；与面板/桌宠统一显示未知。
            remaining = (
                max(0.0, min(100.0, raw_remaining))
                if math.isfinite(raw_remaining) and not isinstance(remaining_percent, bool)
                else None
            )
        except (ValueError, TypeError, OverflowError):
            remaining = None
        try:
            raw_secondary = (
                float(secondary_remaining_percent)
                if secondary_remaining_percent is not None
                else float("nan")
            )
            secondary_remaining = (
                max(0.0, min(100.0, raw_secondary))
                if math.isfinite(raw_secondary)
                and not isinstance(secondary_remaining_percent, bool)
                else None
            )
        except (ValueError, TypeError, OverflowError):
            secondary_remaining = None
        compact_reset = self._compact_reset_text(reset_text)
        reset_clock = str(reset_clock).strip()[:5]
        compact_title = str(title).replace("每周额度", "周额度")[:8] or "周额度"
        compact_secondary_title = str(secondary_title).replace("每周额度", "周额度")[:8]
        secondary_reset_text = str(secondary_reset_text).strip()
        # 文本额度仅在没有百分比时显示，保持液面为空，避免把“不限量”伪装成满额。
        quota_text = str(value_text).strip() if remaining is None else ""
        # 阈值和缓存状态可能变化，即使读数相同也要重算颜色。绘制动画帧时不再访问配置。
        tone = quota_tone(remaining, stale=stale, resets_at=resets_at)
        secondary_tone = quota_tone(
            secondary_remaining, stale=tone == "stale", resets_at=secondary_resets_at
        )
        state = (
            remaining,
            compact_reset,
            reset_clock,
            compact_title,
            quota_text,
            secondary_remaining,
            compact_secondary_title,
            secondary_reset_text,
            tone,
            secondary_tone,
        )
        if self._quota_mode and state == (
            self._quota_remaining,
            self._quota_reset_text,
            self._quota_reset_clock,
            self._quota_title,
            self._quota_value_text,
            self._quota_secondary_remaining,
            self._quota_secondary_title,
            self._quota_secondary_reset_text,
            self._quota_tone,
            self._quota_secondary_tone,
        ):
            # 相同读数仍可能出现在动画被中断后；可见时恢复定时器，不重复重置物理状态。
            if self.isVisible() and remaining is not None and remaining > 0:
                self._ensure_animation()
            return
        self._quota_mode = True
        (
            self._quota_remaining,
            self._quota_reset_text,
            self._quota_reset_clock,
            self._quota_title,
            self._quota_value_text,
            self._quota_secondary_remaining,
            self._quota_secondary_title,
            self._quota_secondary_reset_text,
            self._quota_tone,
            self._quota_secondary_tone,
        ) = state
        if remaining is None or remaining <= 0:
            # 空额度停止动画并清掉动量，避免下次恢复额度时复活旧余波。
            self._liquid_surface.reset()
            self._liquid_surface.idle_speed = 0.0
            self._reset_container_motion()
            self._reset_internal_flow()
        else:
            self._liquid_surface.idle_speed = (
                CODEX_IDLE_SPEED
                if self.realistic_motion_enabled
                else self._idle_flow_speed(remaining / 100)
        )
        remaining_text = quota_text or ("未知" if remaining is None else f"{remaining:.0f}%")
        bind_text(self, compact_title, method='setAccessibleName')
        secondary_label = WEEKLY_QUOTA_ALERTS.get(secondary_tone, compact_secondary_title)

        def accessible_description() -> str:
            primary_status = tr(remaining_text)
            if not compact_secondary_title:
                return primary_status
            secondary_status = (
                tr("未知")
                if secondary_remaining is None
                else f"{secondary_remaining:g}%"
            )
            return f"{primary_status} · {tr(secondary_label)} {secondary_status}"

        bind_text(self, accessible_description, method='setAccessibleDescription')
        # 球面空间只保留百分比；完整窗口名称和重置时间放进悬浮提示，避免短周期信息被截断。
        def tooltip() -> str:
            quota_status = (
                tr(quota_text)
                if quota_text
                else tr("未知") if remaining is None
                else tr("剩余 {remaining}%", remaining=f"{remaining:g}")
            )
            primary_line = " · ".join(
                filter(None, (tr(compact_title), quota_status, reset_clock or tr(reset_text)))
            )
            if not compact_secondary_title:
                return primary_line
            secondary_status = (
                tr("未知")
                if secondary_remaining is None
                else tr("剩余 {remaining}%", remaining=f"{secondary_remaining:g}")
            )
            secondary_line = " · ".join(
                filter(
                    None,
                    (
                        tr(secondary_label),
                        secondary_status,
                        tr(secondary_reset_text),
                    ),
                )
            )
            return f"{primary_line}\n{secondary_line}"

        bind_text(self, tooltip, method='setToolTip')
        if self.isVisible():
            if remaining is not None and remaining > 0:
                self._ensure_animation()
            else:
                self._wave_timer.stop()
        self.update()

    def clear_quota_state(self) -> None:
        if not self._quota_mode:
            return
        self._quota_mode = False
        self._quota_remaining = None
        self._quota_value_text = ""
        self._quota_reset_text = ""
        self._quota_reset_clock = ""
        self._quota_secondary_remaining = None
        self._quota_secondary_title = ""
        self._quota_secondary_reset_text = ""
        self._quota_tone = "normal"
        self._quota_secondary_tone = "normal"
        self._wave_timer.stop()
        self._liquid_surface.reset()
        self._pointer_last_local = None
        self._pointer_smoothed_velocity = QPointF()
        self._drag_last_global = None
        self._drag_last_velocity = QPointF()
        self._reset_container_motion()
        self._reset_internal_flow()
        bind_text(self, "", method='setAccessibleName')
        bind_text(self, "", method='setAccessibleDescription')
        bind_text(self, "", method='setToolTip')
        self.update()

    def _ensure_animation(self) -> None:
        if self._quota_remaining is None or self._quota_remaining <= 0:
            return
        if (
            self._active
            or not self._liquid_surface.settled
            or self._internal_flow_strength > 0.01
            or (self.realistic_motion_enabled and not self._codex_motion.settled)
        ):
            self._wave_timer.setInterval(ACTIVE_FRAME_INTERVAL_MS)
        if not self._wave_timer.isActive():
            self._wave_clock.restart()
            self._wave_timer.start()

    def _step_animation_state(self, elapsed_seconds: float) -> None:
        self._liquid_surface.step(elapsed_seconds)
        if self.realistic_motion_enabled:
            self._codex_motion.step(elapsed_seconds)
        self._advance_internal_flow(elapsed_seconds)
        self._wave_phase = (self._liquid_surface.idle_phase * 0.4) % math.tau

    def _advance_wave(self) -> None:
        profile_timer = QElapsedTimer()
        if logger.isEnabledFor(logging.DEBUG):
            profile_timer.start()
        elapsed_ms = self._wave_clock.restart()
        elapsed_seconds = 0.016 if elapsed_ms <= 0 else min(elapsed_ms, 50) / 1000
        self._step_animation_state(elapsed_seconds)
        self.update()
        active_motion = (
            self._active
            or not self._liquid_surface.settled
            or self._internal_flow_strength > 0.01
            or (self.realistic_motion_enabled and not self._codex_motion.settled)
        )
        interval = ACTIVE_FRAME_INTERVAL_MS if active_motion else IDLE_FRAME_INTERVAL_MS
        if self._wave_timer.interval() != interval:
            self._wave_timer.setInterval(interval)
        if not self._active and self._liquid_surface.settled:
            self._liquid_surface.clear_motion()
        if profile_timer.isValid():
            self._record_debug_profile("physics_update", profile_timer.nsecsElapsed())

    def _reset_internal_flow(self) -> None:
        self._internal_flow_center = QPointF(DESIGN_SIZE / 2, DESIGN_SIZE / 2)
        self._internal_flow_direction = QPointF(1, 0)
        self._internal_flow_velocity = QPointF()
        self._internal_flow_strength = 0.0
        self._internal_flow_age = 0.0

    def _advance_internal_flow(self, elapsed_seconds: float) -> None:
        dt = max(0.001, min(0.05, elapsed_seconds))
        if self._internal_flow_strength <= 0.001:
            self._internal_flow_strength = 0.0
            self._internal_flow_velocity = QPointF()
            return
        self._internal_flow_age += dt
        self._internal_flow_center += self._internal_flow_velocity * (dt * 0.28)
        velocity_decay = math.exp(-INTERNAL_FLOW_VELOCITY_DECAY * dt)
        self._internal_flow_velocity *= velocity_decay
        self._internal_flow_strength *= math.exp(-INTERNAL_FLOW_DECAY * dt)

    @staticmethod
    def _smoothstep(start: float, end: float, value: float) -> float:
        progress = max(0.0, min(1.0, (value - start) / (end - start)))
        return progress * progress * (3 - 2 * progress)

    @classmethod
    def _high_level_factor(cls, ratio: float) -> float:
        return cls._smoothstep(HIGH_LEVEL_FLOW_START, 1.0, ratio)

    @staticmethod
    def _idle_flow_scale(ratio: float) -> float:
        if ratio <= 0:
            return 0.0
        remaining_scale = 1.0 + (1.0 - ratio) * 1.5
        # 极低水位仍需限制波幅，避免静止波越过球底后看起来像凭空增加了额度。
        depth_scale = min(1.0, ratio / 0.06)
        return remaining_scale * depth_scale

    @staticmethod
    def _idle_flow_speed(ratio: float) -> float:
        if ratio <= 0:
            return 0.0
        return 1.0 + (1.0 - ratio) * 2.25

    @classmethod
    def _visual_surface_y(cls, inner: QRectF, ratio: float) -> float:
        actual_surface = inner.bottom() - inner.height() * ratio
        observation_weight = cls._smoothstep(HIGH_LEVEL_SURFACE_START, 1.0, ratio)
        # 高水位只增加一个很窄且单调缩小的观察带，使 travelling wave 可读；数字仍显示真实额度。
        return actual_surface + FULL_LEVEL_OBSERVATION_BAND_PX * observation_weight

    def _disturb_internal_flow(
        self,
        position: QPointF,
        velocity: QPointF,
        normalized_speed: float,
        ratio: float,
    ) -> None:
        magnitude = math.hypot(velocity.x(), velocity.y())
        if magnitude <= 0:
            return
        direction = QPointF(velocity.x() / magnitude, velocity.y() / magnitude)
        high_level = self._high_level_factor(ratio)
        momentum = min(34.0, 7.0 + normalized_speed * 5.2) * (0.82 + high_level * 0.18)
        # 保留部分旧动量，让突然反向时旧尾流与新流向短暂干涉，而不是瞬间翻转贴着鼠标走。
        carried_velocity = self._internal_flow_velocity * 0.42
        injected_velocity = direction * momentum
        combined_velocity = carried_velocity + injected_velocity
        combined_magnitude = math.hypot(combined_velocity.x(), combined_velocity.y())
        if combined_magnitude > 0.01:
            self._internal_flow_direction = combined_velocity / combined_magnitude
        self._internal_flow_velocity = combined_velocity
        self._internal_flow_center = QPointF(position)
        pointer_strength = min(1.0, 0.18 + normalized_speed * 0.14)
        self._internal_flow_strength = min(
            1.0,
            max(self._internal_flow_strength * 0.62, pointer_strength)
            * (0.86 + high_level * 0.14),
        )
        self._internal_flow_age = 0.0

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._available = acrylic_supported() and transparency_allowed()
        self._blur = False
        if self._available and config_manager.get("UI_GLASS_EFFECT", True):
            if self._backdrop is None:
                self._backdrop = CompactBackdrop(self.window())
                self.destroyed.connect(self._backdrop.deleteLater)
            self._blur = self._backdrop.show_behind(self.window(), self._backdrop_rect())
            self._available = self._blur
        self._refresh_surface()
        if self._quota_mode and self._quota_remaining is not None and self._quota_remaining > 0:
            self._ensure_animation()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if self._backdrop is not None:
            self._backdrop.place(self.window(), self._backdrop_rect())

    def hideEvent(self, event) -> None:
        self._wave_timer.stop()
        if self._backdrop is not None:
            self._backdrop.hide()
        self._press.stop()
        self._press.setStartValue(0.0)
        self._press.setEndValue(0.0)
        self._active = False
        if self.realistic_motion_enabled:
            self._reset_container_motion()
            self._liquid_surface.clear_motion()
        super().hideEvent(event)

    def _primary_quota_radius(self) -> float:
        radius = DESIGN_SIZE / 2 - (8 if self._peak_highlight else 3)
        # 细进度环与主水球之间保留留白，缩放后也不会贴在液面边缘。
        return radius - 5 if self._quota_secondary_remaining is not None else radius

    def set_peak_highlight(self, enabled: bool) -> None:
        enabled = bool(enabled)
        if self._peak_highlight == enabled:
            return
        self._peak_highlight = enabled
        if self._backdrop is not None:
            self._backdrop.place(self.window(), self._backdrop_rect())
        self.update()

    def set_secondary_quota_counterclockwise(self, enabled: bool) -> None:
        enabled = bool(enabled)
        if self._quota_secondary_counterclockwise == enabled:
            return
        self._quota_secondary_counterclockwise = enabled
        self.update()

    def _secondary_quota_span(self) -> int:
        remaining = self._quota_secondary_remaining or 0
        magnitude = round(360 * 16 * remaining / 100)
        # Qt 的屏幕坐标方向与数学坐标相反；正跨度在球面上顺时针绘制。
        return -magnitude if self._quota_secondary_counterclockwise else magnitude

    def enterEvent(self, event) -> None:
        self._hovered = True
        self._pointer_last_local = QPointF(event.position())
        self._pointer_smoothed_velocity = QPointF()
        self._pointer_clock.restart()
        self.update()
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:
        self._hovered = False
        self._pointer_last_local = None
        self._pointer_smoothed_velocity = QPointF()
        self.setCursor(Qt.CursorShape.OpenHandCursor)
        self.update()
        super().leaveEvent(event)

    def _liquid_inner_rect(self) -> QRectF:
        ball_radius = self._primary_quota_radius()
        inner, _ = self._quota_geometry(ball_radius)
        return QRectF(inner)

    def _disturb_surface_from_pointer(self, position: QPointF) -> bool:
        if self._pointer_last_local is None:
            self._pointer_last_local = QPointF(position)
            self._pointer_clock.restart()
            return False
        elapsed_ms = self._pointer_clock.elapsed()
        if 0 <= elapsed_ms < POINTER_SAMPLE_INTERVAL_MS:
            return False
        self._pointer_clock.restart()
        elapsed_seconds = 0.016 if elapsed_ms <= 0 else elapsed_ms / 1000
        delta = position - self._pointer_last_local
        self._pointer_last_local = QPointF(position)
        side = max(1.0, min(self.width(), self.height()))
        design_position = QPointF(
            position.x() * DESIGN_SIZE / side,
            position.y() * DESIGN_SIZE / side,
        )
        ball_radius = self._primary_quota_radius()
        inner, clip = self._quota_geometry(ball_radius)
        if not clip.contains(design_position) or self._quota_remaining is None:
            return False
        ratio = self._quota_remaining / 100
        if ratio <= 0:
            return False
        progress = max(
            0.0,
            min(1.0, (design_position.x() - inner.left()) / inner.width()),
        )
        node_position = progress * (self._liquid_surface.node_count - 1)
        low_index = int(node_position)
        high_index = min(self._liquid_surface.node_count - 1, low_index + 1)
        blend = node_position - low_index
        surface_offset = (
            self._liquid_surface.heights[low_index] * (1 - blend)
            + self._liquid_surface.heights[high_index] * blend
        ) * inner.height()
        if self.realistic_motion_enabled:
            water_path, _ = self._codex_surface_paths(inner, ratio)
            if not water_path.contains(design_position):
                return False
        else:
            surface_y = self._visual_surface_y(inner, ratio) + surface_offset
            if ratio < 0.995 and design_position.y() < surface_y - 5:
                return False
        raw_velocity = QPointF(
            delta.x() / side / elapsed_seconds,
            delta.y() / side / elapsed_seconds,
        )
        self._pointer_smoothed_velocity = QPointF(
            self._pointer_smoothed_velocity.x() * (1 - POINTER_VELOCITY_FILTER)
            + raw_velocity.x() * POINTER_VELOCITY_FILTER,
            self._pointer_smoothed_velocity.y() * (1 - POINTER_VELOCITY_FILTER)
            + raw_velocity.y() * POINTER_VELOCITY_FILTER,
        )
        normalized_speed = math.hypot(
            self._pointer_smoothed_velocity.x(),
            self._pointer_smoothed_velocity.y(),
        )
        if normalized_speed < 0.05:
            return False
        self._liquid_surface.disturb(
            node_position,
            normalized_speed,
            self._pointer_smoothed_velocity.x(),
        )
        self._disturb_internal_flow(
            design_position,
            self._pointer_smoothed_velocity,
            normalized_speed,
            ratio,
        )
        self._ensure_animation()
        return True

    def _sample_drag_motion(self, position: QPointF) -> None:
        if self._drag_last_global is None:
            self._drag_last_global = QPointF(position)
            self._drag_clock.restart()
            return
        elapsed_ms = self._drag_clock.restart()
        elapsed_seconds = 0.016 if elapsed_ms <= 0 else max(0.008, elapsed_ms / 1000)
        delta = position - self._drag_last_global
        self._drag_last_global = QPointF(position)
        side = max(1.0, min(self.width(), self.height()))
        raw_velocity = QPointF(
            max(-12.0, min(12.0, delta.x() / side / elapsed_seconds)),
            max(-12.0, min(12.0, delta.y() / side / elapsed_seconds)),
        )
        # 平滑采样速度以过滤 Windows 鼠标事件间隔抖动，同时保留启动和反向的加速度峰值。
        velocity = QPointF(
            self._drag_last_velocity.x() + (raw_velocity.x() - self._drag_last_velocity.x()) * 0.52,
            self._drag_last_velocity.y() + (raw_velocity.y() - self._drag_last_velocity.y()) * 0.52,
        )
        acceleration = QPointF(
            max(
                -80.0,
                min(80.0, (velocity.x() - self._drag_last_velocity.x()) / elapsed_seconds),
            ),
            max(
                -80.0,
                min(80.0, (velocity.y() - self._drag_last_velocity.y()) / elapsed_seconds),
            ),
        )
        self._drag_last_velocity = velocity
        # 使用容器加速度而不是鼠标位置：匀速阶段外力自然归零，启动/停止/反向最明显。
        self._liquid_surface.add_drag_acceleration(
            acceleration.x(),
            acceleration.y(),
        )
        self._ensure_animation()

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            self._active = True
            self._animate_press(True)
            self._drag_last_global = QPointF(event.globalPosition())
            self._drag_last_velocity = QPointF()
            self._drag_clock.restart()
            self._ensure_animation()
            self.setCursor(Qt.CursorShape.ClosedHandCursor)
            self.update()
            self.pressed.emit(event.globalPosition().toPoint())
            event.accept()

    def mouseMoveEvent(self, event) -> None:
        profile_timer = QElapsedTimer()
        if logger.isEnabledFor(logging.DEBUG):
            profile_timer.start()
        try:
            if event.buttons() & Qt.MouseButton.LeftButton:
                if not self.realistic_motion_enabled:
                    self._sample_drag_motion(event.globalPosition())
                self.dragged.emit(event.globalPosition().toPoint())
                event.accept()
                return
            self._disturb_surface_from_pointer(event.position())
            self.setCursor(Qt.CursorShape.OpenHandCursor)
            super().mouseMoveEvent(event)
        finally:
            if profile_timer.isValid():
                self._record_debug_profile("mouseMoveEvent", profile_timer.nsecsElapsed())

    def mouseReleaseEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            if not self.realistic_motion_enabled:
                # 旧供应商继续使用原有鼠标停止冲量，保持既有交互手感。
                stop_acceleration_x = -self._drag_last_velocity.x() / 0.045
                stop_acceleration_y = -self._drag_last_velocity.y() / 0.045
                self._liquid_surface.add_drag_acceleration(
                    stop_acceleration_x,
                    stop_acceleration_y,
                )
                self._ensure_animation()
            self._active = False
            self._animate_press(False)
            self._drag_last_global = None
            self._drag_last_velocity = QPointF()
            self.setCursor(Qt.CursorShape.OpenHandCursor)
            self.update()
            self.released.emit(event.globalPosition().toPoint())
            event.accept()

    def mask_region(self) -> QRegion:
        return QRegion(0, 0, self.width(), self.height(), QRegion.RegionType.Ellipse)

    def wheelEvent(self, event) -> None:
        delta = event.angleDelta().y()
        if delta == 0:
            event.ignore()
            return
        self._wheel_delta_remainder += delta
        steps = math.trunc(self._wheel_delta_remainder / 120)
        if steps:
            self._wheel_delta_remainder -= steps * 120
            self.resize_requested.emit(steps)
        event.accept()

    @staticmethod
    def _smooth_surface_path(rect: QRectF, surface_y: float, offsets: list[float]) -> QPainterPath:
        points = [
            QPointF(
                rect.left() + rect.width() * index / (len(offsets) - 1),
                surface_y + offset,
            )
            for index, offset in enumerate(offsets)
        ]
        path = QPainterPath(points[0])
        # Catmull-Rom 转三次贝塞尔，保证节点能传播尖锐冲量但绘制出来仍是连续液面。
        for index in range(len(points) - 1):
            previous = points[index - 1] if index > 0 else points[index]
            current = points[index]
            following = points[index + 1]
            after = points[index + 2] if index + 2 < len(points) else following
            control_one = current + (following - previous) / 6
            control_two = following - (after - current) / 6
            path.cubicTo(control_one, control_two, following)
        return path

    def _idle_surface_offsets(
        self,
        rect: QRectF,
        phase_shift: float = 0.0,
    ) -> list[float]:
        time = self._liquid_surface.idle_phase
        weight = self._liquid_surface.idle_weight
        offsets = [
            weight
            * (
                # 主波约 5.8 秒穿过一个球宽，且可见范围内只有一个宽缓波峰/波谷。
                math.sin(x * 0.047 - time * 0.84 + phase_shift)
                * IDLE_WAVE_PRIMARY_AMPLITUDE
                + math.sin(x * 0.030 + time * 0.34 + 1.6 + phase_shift * 0.63)
                * IDLE_WAVE_SECONDARY_AMPLITUDE
                + math.sin(x * 0.071 - time * 0.22 + 3.1 - phase_shift * 0.4)
                * IDLE_WAVE_TERTIARY_AMPLITUDE
            )
            for x in (
                rect.left() + rect.width() * index / (self._liquid_surface.node_count - 1)
                for index in range(self._liquid_surface.node_count)
            )
        ]
        # 三组双向行波在有限节点上并非天然零均值；去掉均值才能保证 idle 不篡改额度水位。
        mean_offset = sum(offsets) / len(offsets)
        return [offset - mean_offset for offset in offsets]

    def _surface_paths(
        self,
        rect: QRectF,
        surface_y: float,
        ratio: float,
        back_layer: bool = False,
    ) -> tuple[QPainterPath, QPainterPath]:
        if self.realistic_motion_enabled:
            return self._codex_surface_paths(rect, ratio, back_layer)
        surface_scale = min(1.0, ratio / 0.16)
        physics_scale = surface_scale * (1 - self._high_level_factor(ratio) * 0.52)
        idle_scale = self._idle_flow_scale(ratio)
        layer_scale = 0.62 if back_layer else 1.0
        layer_shift = -1.2 if back_layer else 0.6
        idle_offsets = self._idle_surface_offsets(rect, 0.72 if back_layer else 0.0)
        offsets = [
            height * rect.height() * layer_scale * physics_scale
                + idle_offsets[index] * (0.76 if back_layer else 1.0) * idle_scale
            for index, height in enumerate(self._liquid_surface.heights)
        ]
        surface = self._smooth_surface_path(rect, surface_y + layer_shift, offsets)
        fill = QPainterPath(surface)
        fill.lineTo(rect.right(), rect.bottom() + 1)
        fill.lineTo(rect.left(), rect.bottom() + 1)
        fill.closeSubpath()
        return fill, surface

    @staticmethod
    @lru_cache(maxsize=128)
    def _circle_segment_offset(radius: float, ratio: float) -> float:
        """Return the signed surface offset whose lower segment has ``ratio`` area."""
        # 半径和额度未变时初始面积解恒定，不必每帧重复 48 次二分。
        ratio = max(0.0, min(1.0, ratio))
        if ratio <= 0:
            return radius
        if ratio >= 1:
            return -radius
        target = math.pi * radius * radius * ratio
        low, high = -radius, radius
        for _ in range(48):
            offset = (low + high) / 2
            normalized = max(-1.0, min(1.0, offset / radius))
            area = radius * radius * (
                math.acos(normalized)
                - normalized * math.sqrt(max(0.0, 1 - normalized * normalized))
            )
            if area > target:
                low = offset
            else:
                high = offset
        return (low + high) / 2

    def _codex_wave_offset(
        self,
        tangent: float,
        radius: float,
        ratio: float,
        _back_layer: bool,
    ) -> float:
        normalized = max(-1.0, min(1.0, tangent / max(1.0, radius)))
        high_level_scale = 1 - 0.68 * self._smoothstep(0.82, 1.0, ratio)
        depth_scale = min(1.0, ratio / 0.06, (1 - ratio) / 0.06)
        idle = (
            math.sin(normalized * math.pi - self._liquid_surface.idle_phase * 0.36)
            * CODEX_IDLE_AMPLITUDE_PX
            * high_level_scale
            * max(0.0, depth_scale)
        )
        node_position = (normalized + 1) * 0.5 * (self._liquid_surface.node_count - 1)
        low_index = min(self._liquid_surface.node_count - 1, max(0, int(node_position)))
        high_index = min(self._liquid_surface.node_count - 1, low_index + 1)
        blend = node_position - low_index
        dynamic_height = (
            self._liquid_surface.heights[low_index] * (1 - blend)
            + self._liquid_surface.heights[high_index] * blend
        )
        dynamic = dynamic_height / MAX_WAVE_HEIGHT * CODEX_DYNAMIC_AMPLITUDE_PX
        # 前后层必须共用同一面积边界；否则两条路径取并集会悄悄放大水体。
        return idle + dynamic

    def _codex_liquid_area_and_width(
        self,
        radius: float,
        offset: float,
        ratio: float,
        back_layer: bool,
    ) -> tuple[float, float]:
        step = radius * 2 / CODEX_AREA_SAMPLES
        area = 0.0
        active_width = 0.0
        for index in range(CODEX_AREA_SAMPLES + 1):
            tangent = -radius + index * step
            chord = math.sqrt(max(0.0, radius * radius - tangent * tangent))
            boundary = offset + self._codex_wave_offset(
                tangent, radius, ratio, back_layer
            )
            height = max(0.0, min(2 * chord, chord - boundary))
            weight = 0.5 if index in (0, CODEX_AREA_SAMPLES) else 1.0
            area += height * weight
            if -chord < boundary < chord:
                active_width += weight
        return area * step, active_width * step

    def _codex_area_corrected_offset(
        self,
        radius: float,
        ratio: float,
        back_layer: bool,
    ) -> float:
        target = math.pi * radius * radius * ratio
        offset = self._circle_segment_offset(radius, ratio)
        max_wave = CODEX_IDLE_AMPLITUDE_PX + CODEX_DYNAMIC_AMPLITUDE_PX
        minimum = -radius - max_wave
        maximum = radius + max_wave
        for _ in range(5):
            area, active_width = self._codex_liquid_area_and_width(
                radius, offset, ratio, back_layer
            )
            if active_width <= 0.001:
                break
            correction = (area - target) / active_width
            offset = max(minimum, min(maximum, offset + correction))
            if abs(correction) < 0.0005:
                break
        return offset

    def _codex_surface_paths(
        self,
        rect: QRectF,
        ratio: float,
        back_layer: bool = False,
    ) -> tuple[QPainterPath, QPainterPath]:
        ratio = max(0.0, min(1.0, ratio))
        clip = QPainterPath()
        clip.addEllipse(rect)
        if ratio <= 0:
            return QPainterPath(), QPainterPath()
        if ratio >= 1:
            return clip, QPainterPath()

        radius = min(rect.width(), rect.height()) / 2
        center = rect.center()
        angle = self._codex_motion.angle
        tangent_axis = QPointF(math.cos(angle), math.sin(angle))
        normal_axis = QPointF(-math.sin(angle), math.cos(angle))
        offset = self._codex_area_corrected_offset(radius, ratio, back_layer)
        span = radius * 1.45
        points: list[QPointF] = []
        for index in range(CODEX_SURFACE_SAMPLES + 1):
            tangent = -span + span * 2 * index / CODEX_SURFACE_SAMPLES
            wave = self._codex_wave_offset(tangent, radius, ratio, back_layer)
            points.append(
                center + tangent_axis * tangent + normal_axis * (offset + wave)
            )
        surface = QPainterPath(points[0])
        for point in points[1:]:
            surface.lineTo(point)
        fill = QPainterPath(surface)
        fill.lineTo(points[-1] + normal_axis * radius * 3)
        fill.lineTo(points[0] + normal_axis * radius * 3)
        fill.closeSubpath()
        return fill.intersected(clip), surface

    def _subsurface_highlight_path(
        self,
        rect: QRectF,
        surface_y: float,
        ratio: float,
    ) -> QPainterPath:
        if self.realistic_motion_enabled:
            _, surface = self._codex_surface_paths(rect, ratio)
            return surface.translated(0, 1.6) if not surface.isEmpty() else surface
        surface_scale = min(1.0, ratio / 0.16)
        physics_scale = surface_scale * (1 - self._high_level_factor(ratio) * 0.52)
        idle_scale = self._idle_flow_scale(ratio)
        idle_offsets = self._idle_surface_offsets(rect, 1.1)
        offsets = [
            height * rect.height() * 0.68 * physics_scale
            + idle_offsets[index] * 0.72 * idle_scale
            for index, height in enumerate(self._liquid_surface.heights)
        ]
        return self._smooth_surface_path(rect, surface_y + 3.2, offsets)

    def _internal_split_paths(self, inner: QRectF) -> tuple[QPainterPath, QPainterPath]:
        direction = self._internal_flow_direction
        normal = QPointF(-direction.y(), direction.x())
        center = self._internal_flow_center
        strength = self._internal_flow_strength
        length = inner.width() * (0.13 + strength * 0.12)
        # 两股流先分开、随后带阻尼地交叉回拢；负值阶段形成一次克制的二次碰撞。
        separation = (
            inner.width()
            * (0.025 + strength * 0.055)
            * math.cos(self._internal_flow_age * 7.2)
            * math.exp(-self._internal_flow_age * 0.48)
        )
        tail = center - direction * length
        head = center + direction * (length * 0.78)
        paths: list[QPainterPath] = []
        for side in (-1.0, 1.0):
            path = QPainterPath(tail)
            path.cubicTo(
                center - direction * (length * 0.28) + normal * (separation * side),
                center + direction * (length * 0.28) + normal * (separation * side),
                head,
            )
            paths.append(path)
        return paths[0], paths[1]

    def _paint_internal_flow(
        self,
        painter: QPainter,
        theme,
        inner: QRectF,
        clip: QPainterPath,
        ratio: float,
    ) -> None:
        high_level = self._high_level_factor(ratio)
        pointer_strength = self._internal_flow_strength
        if pointer_strength <= 0.01:
            return
        painter.save()
        painter.setClipPath(clip)
        painter.setBrush(Qt.BrushStyle.NoBrush)
        split_paths = self._internal_split_paths(inner)
        for index, split_path in enumerate(split_paths):
            split_color = QColor("#FFFFFF" if index == 0 else theme.accent_hover)
            split_color.setAlpha(round((18 + high_level * 54) * pointer_strength))
            painter.setPen(
                QPen(
                    split_color,
                    2.6 + high_level * 2.0 + pointer_strength * 1.4,
                    Qt.PenStyle.SolidLine,
                    Qt.PenCapStyle.RoundCap,
                )
            )
            painter.drawPath(split_path)

        wake_color = QColor(theme.accent)
        wake_color.setAlpha(round((12 + high_level * 30) * pointer_strength))
        direction = self._internal_flow_direction
        wake_start = self._internal_flow_center - direction * (
            inner.width() * (0.17 + pointer_strength * 0.12)
        )
        wake_end = self._internal_flow_center - direction * (inner.width() * 0.035)
        painter.setPen(
            QPen(
                wake_color,
                4.5 + high_level * 2.5,
                Qt.PenStyle.SolidLine,
                Qt.PenCapStyle.RoundCap,
            )
        )
        painter.drawLine(wake_start, wake_end)
        painter.restore()

    @staticmethod
    def _paint_centered_text(
        painter: QPainter,
        rect: QRectF,
        text: str,
        color: QColor,
        shadow: QColor,
    ) -> None:
        painter.setPen(shadow)
        painter.drawText(
            rect.translated(0, 1),
            Qt.AlignmentFlag.AlignCenter,
            tr(text),
        )
        painter.setPen(color)
        painter.drawText(rect, Qt.AlignmentFlag.AlignCenter, tr(text))

    def _quota_geometry(self, ball_radius: float) -> tuple[QRectF, QPainterPath]:
        key = round(ball_radius, 2)
        cached = self._quota_geometry_cache.get(key)
        if cached is not None:
            return cached
        inner_margin = DESIGN_SIZE / 2 - ball_radius + 3
        inner = QRectF(
            inner_margin,
            inner_margin,
            DESIGN_SIZE - inner_margin * 2,
            DESIGN_SIZE - inner_margin * 2,
        )
        clip = QPainterPath()
        clip.addEllipse(inner)
        self._quota_geometry_cache[key] = (inner, clip)
        return inner, clip

    def _water_gradient(self, theme, surface_y: float, bottom: float) -> QLinearGradient:
        key = (theme.name, theme.accent, round(surface_y, 2), round(bottom, 2))
        cached = self._water_gradient_cache.get(key)
        if cached is not None:
            return cached
        water_top = self._water_top_color(theme)
        water_top.setAlpha(205 if theme.name == "light" else 218)
        upper = QColor(theme.accent_hover)
        upper.setAlpha(224)
        middle = QColor(theme.accent)
        middle.setAlpha(236)
        deep = QColor(theme.accent).darker(138)
        deep.setAlpha(248)
        water = QLinearGradient(0, surface_y, 0, bottom)
        water.setColorAt(0.0, water_top)
        water.setColorAt(0.2, upper)
        water.setColorAt(0.64, middle)
        water.setColorAt(1.0, deep)
        self._water_gradient_cache[key] = water
        return water

    def _paint_water_shine(
        self,
        painter: QPainter,
        inner: QRectF,
        water_path: QPainterPath,
        high_level: float,
    ) -> None:
        shine_progress = (self._liquid_surface.idle_phase % 12.0) / 12.0
        shine_margin = inner.width() * 0.45
        shine_x = inner.left() - shine_margin + shine_progress * (inner.width() + shine_margin * 2)
        painter.save()
        painter.setClipPath(water_path)
        painter.setOpacity(
            (0.34 - high_level * 0.16)
            if self.realistic_motion_enabled
            else (0.42 + high_level * 0.18)
        )
        painter.translate(
            shine_x + self._internal_flow_velocity.x() * 0.045,
            inner.center().y() + self._internal_flow_velocity.y() * 0.025,
        )
        painter.shear(-0.18, 0)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(self._water_shine_gradient)
        painter.drawRect(QRectF(-36, -inner.height(), 72, inner.height() * 2))
        painter.restore()

    def _paint_deep_flow(
        self,
        painter: QPainter,
        inner: QRectF,
        water_path: QPainterPath,
        high_level: float,
    ) -> None:
        deep_progress = (self._liquid_surface.idle_phase % 16.0) / 16.0
        deep_margin = inner.width() * 0.5
        deep_x = inner.right() + deep_margin - deep_progress * (
            inner.width() + deep_margin * 2
        )
        painter.save()
        painter.setClipPath(water_path)
        painter.setOpacity(
            (0.30 - high_level * 0.12)
            if self.realistic_motion_enabled
            else (0.38 + high_level * 0.18)
        )
        painter.translate(
            deep_x - self._internal_flow_velocity.x() * 0.035,
            inner.center().y() - self._internal_flow_velocity.y() * 0.02,
        )
        painter.shear(0.12, 0)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(self._deep_flow_gradient)
        painter.drawRect(QRectF(-44, 0, 88, inner.height()))
        painter.restore()

    def _paint_glass_highlight(self, painter: QPainter) -> None:
        highlight = QColor(255, 255, 255, 38 if self._hovered else 28)
        painter.save()
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(
            QPen(
                highlight,
                1.8,
                Qt.PenStyle.SolidLine,
                Qt.PenCapStyle.RoundCap,
            )
        )
        painter.drawPath(self._glass_highlight_path)
        painter.restore()

    def _paint_secondary_quota_ring(
        self, painter: QPainter, theme, ball_radius: float
    ) -> None:
        if self._quota_secondary_remaining is None:
            return
        # 周额度使用轻量细环，淡底轨和单条渐变圆弧共同表达剩余比例。
        channel_width = 2.4
        channel_radius = ball_radius - 5.0
        ring_rect = QRectF(
            DESIGN_SIZE / 2 - channel_radius,
            DESIGN_SIZE / 2 - channel_radius,
            channel_radius * 2,
            channel_radius * 2,
        )
        tone = self._quota_secondary_tone
        color = (theme.warning if tone == "low" else theme.danger if tone == "empty"
                 else theme.muted if tone == "stale" else theme.accent)
        track = QColor(color)
        # 0% 无弧长可画，用整圈危险色轨道提示耗尽；余量低时仍保留真实进度。
        if tone != "empty":
            track.setAlpha(80 if tone == "low" else 48 if theme.name == "light" else 64)
        painter.save()
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(
            QPen(
                track,
                channel_width,
                Qt.PenStyle.SolidLine,
                Qt.PenCapStyle.RoundCap,
            )
        )
        painter.drawEllipse(ring_rect)

        progress = QLinearGradient(ring_rect.topLeft(), ring_rect.bottomRight())
        progress.setColorAt(0.0, QColor(theme.accent_hover if tone == "normal" else color))
        progress.setColorAt(1.0, QColor(color))
        painter.setPen(
            QPen(
                progress,
                channel_width,
                Qt.PenStyle.SolidLine,
                Qt.PenCapStyle.RoundCap,
            )
        )
        span = self._secondary_quota_span()
        if abs(span) == 360 * 16:
            painter.drawEllipse(ring_rect)
        elif span:
            painter.drawArc(ring_rect, 90 * 16, span)
        painter.restore()

    def _paint_quota(self, painter: QPainter, theme, ball_radius: float) -> None:
        inner, clip = self._quota_geometry(ball_radius)
        water_path = QPainterPath()
        if self._quota_remaining is not None and self._quota_remaining > 0:
            ratio = self._quota_remaining / 100
            surface_y = self._visual_surface_y(inner, ratio)
            high_level = self._high_level_factor(ratio)

            painter.save()
            painter.setClipPath(clip)
            water_top = QColor(theme.heat[3] if theme.name == "light" else theme.accent_hover)
            water = self._water_gradient(theme, surface_y, inner.bottom())

            if self.realistic_motion_enabled:
                water_path, water_surface = self._codex_surface_paths(inner, ratio)
                back_path = water_path
            else:
                back_path, _back_surface = self._surface_paths(
                    inner, surface_y, ratio, back_layer=True
                )
                water_path, water_surface = self._surface_paths(inner, surface_y, ratio)

            back_color = QColor(water_top)
            back_color.setAlpha(184)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(back_color)
            painter.drawPath(back_path)
            painter.setBrush(water)
            painter.drawPath(water_path)
            self._paint_deep_flow(painter, inner, water_path, high_level)
            self._paint_water_shine(painter, inner, water_path, high_level)
            self._paint_internal_flow(painter, theme, inner, water_path, ratio)

            subsurface = (
                water_surface.translated(0, 1.6)
                if self.realistic_motion_enabled and not water_surface.isEmpty()
                else self._subsurface_highlight_path(inner, surface_y, ratio)
            )
            default = LIGHT_THEME if theme.name == "light" else DARK_THEME
            if theme.accent.upper() == default.accent.upper():
                subsurface_color = QColor(220, 245, 255, 34)
            else:
                subsurface_color = QColor(theme.accent).lighter(175)
                subsurface_color.setAlpha(34)
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(
                QPen(
                    subsurface_color,
                    1.0,
                    Qt.PenStyle.SolidLine,
                    Qt.PenCapStyle.RoundCap,
                )
            )
            painter.drawPath(subsurface)

            surface_highlight = QColor("#FFFFFF")
            surface_highlight.setAlpha(
                round(
                    (54 - high_level * 30)
                    if self.realistic_motion_enabled
                    else (92 + min(1.0, self._liquid_surface.activity * 5) * 38)
                )
            )
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(
                QPen(
                    surface_highlight,
                    1.25,
                    Qt.PenStyle.SolidLine,
                    Qt.PenCapStyle.RoundCap,
                )
            )
            painter.drawPath(water_surface)
            painter.restore()

        inner_rim = QColor(theme.accent_hover if theme.name == "light" else "#FFFFFF")
        inner_rim.setAlpha(105 if theme.name == "light" else 78)
        if self._quota_secondary_remaining is not None:
            inner_rim.setAlpha(inner_rim.alpha() // 2)
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.setPen(QPen(inner_rim, 0.8 if self._quota_secondary_remaining is not None else 1.2))
        painter.drawEllipse(inner.adjusted(0.7, 0.7, -0.7, -0.7))

        percentage = self._quota_value_text or (
            "--" if self._quota_remaining is None else f"{self._quota_remaining:.0f}%"
        )
        value_size = 25 if len(percentage) <= 3 else 22 if len(percentage) <= 4 else 20
        value_font = self._quota_font_cache.get(value_size)
        if value_font is None:
            value_font = QFont("Microsoft YaHei UI", value_size, QFont.Weight.Bold)
            self._quota_font_cache[value_size] = value_font
        painter.setFont(value_font)
        display_value_font = value_font
        if self._quota_value_text:
            # 翻译后的 Unlimited 等文本比数字宽，按实际字宽适配现有绘制区域。
            text_width = painter.fontMetrics().horizontalAdvance(tr(percentage))
            if text_width > 96:
                display_value_font = QFont(value_font)
                display_value_font.setPointSizeF(value_font.pointSizeF() * 96 / text_width)
        # 没有短周期重置时刻时恢复单行垂直居中，不能保留双行布局留下的上方位置。
        value_rect = QRectF(8, 29 if self._quota_reset_clock else 36, 104, 48)
        reset_rect = QRectF(18, 72, 84, 19)
        reset_font = QFont("Microsoft YaHei UI", 10, QFont.Weight.DemiBold)
        empty_shadow = QColor("#000000" if theme.name == "dark" else "#FFFFFF")
        empty_shadow.setAlpha(130)
        water_shadow = QColor("#000000")
        water_shadow.setAlpha(145)

        def paint_labels(color: QColor, shadow: QColor) -> None:
            painter.setFont(display_value_font)
            self._paint_centered_text(painter, value_rect, percentage, color, shadow)
            if self._quota_reset_clock:
                painter.setFont(reset_font)
                self._paint_centered_text(
                    painter, reset_rect, self._quota_reset_clock, color, shadow
                )

        if water_path.isEmpty():
            paint_labels(QColor(theme.value), empty_shadow)
            return

        # 同一数字按空气和液体区域各绘制一次，液面穿过文字时仍保持逐像素对比度。
        empty_path = clip.subtracted(water_path)
        painter.save()
        painter.setClipPath(empty_path)
        paint_labels(QColor(theme.value), empty_shadow)
        painter.restore()

        painter.save()
        painter.setClipPath(water_path.intersected(clip))
        paint_labels(QColor("#FFFFFF"), water_shadow)
        painter.restore()

    def paintEvent(self, _event) -> None:
        profile_timer = QElapsedTimer()
        if logger.isEnabledFor(logging.DEBUG):
            profile_timer.start()
        theme = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)
        side = min(self.width(), self.height())
        painter.scale(side / DESIGN_SIZE, side / DESIGN_SIZE)
        side = DESIGN_SIZE
        center = QPointF(side / 2, side / 2)
        pressure = self._press.currentValue()
        painter.translate(center)
        painter.scale(1 - 0.045 * pressure, 1 - 0.045 * pressure)
        painter.translate(-center)
        has_secondary_quota = self._quota_mode and self._quota_secondary_remaining is not None

        # The light warning token is tuned for text contrast and looks brown as
        # emitted light; use saturated amber for the peak glow instead.
        peak_color = QColor("#FFB000" if theme.name == "light" else theme.warning)
        ball_radius = side / 2 - (8 if self._peak_highlight else 3)
        if self._peak_highlight:
            # Keep the outermost pixels transparent so antialiasing is completed
            # inside the widget instead of being clipped into a jagged edge.
            halo_radius = side / 2 - 2
            halo = QRadialGradient(center, halo_radius)
            transparent_warning = QColor(peak_color)
            transparent_warning.setAlpha(0)
            soft_warning = QColor(peak_color)
            soft_warning.setAlpha(64 if self._hovered else 48)
            bright_warning = QColor(peak_color)
            bright_warning.setAlpha(220 if self._hovered else 190)
            outer_warning = QColor(peak_color)
            outer_warning.setAlpha(82 if self._hovered else 62)
            halo.setColorAt(0.82, transparent_warning)
            halo.setColorAt(0.88, soft_warning)
            halo.setColorAt(0.93, bright_warning)
            halo.setColorAt(0.97, outer_warning)
            halo.setColorAt(1.0, transparent_warning)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(halo)
            painter.drawEllipse(center, halo_radius, halo_radius)
        else:
            glow = QColor(theme.accent)
            glow.setAlpha(24 if self._active else 70 if self._hovered else 36)
            if has_secondary_quota:
                glow.setAlpha(glow.alpha() // 2)
            painter.setPen(QPen(glow, 4))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawEllipse(center, side / 2 - 3, side / 2 - 3)

        shell = QPainterPath()
        shell.addEllipse(center, ball_radius, ball_radius)
        paint_panel_surface(
            painter, shell, blur=self._blur, basic_transparency=self.property("basicPanelTransparency")
        )
        outer = QRadialGradient(center, ball_radius)
        rim = QColor(theme.glass_tint)
        rim.setAlpha(0)
        outer.setColorAt(0.44, rim)
        rim.setAlpha(222)
        outer.setColorAt(0.72, rim)
        rim.setAlpha(245)
        outer.setColorAt(1.0, rim)
        painter.setBrush(outer)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.drawEllipse(center, ball_radius, ball_radius)

        if self._peak_highlight:
            border_color = QColor(peak_color)
            border_color.setAlpha(210 if self._active else 235)
            painter.setPen(QPen(border_color, 3))
        else:
            border = (
                theme.accent_hover
                if self._quota_mode and self._hovered
                else theme.border_hover
                if self._hovered
                else theme.accent
            )
            border_color = QColor(border)
            if has_secondary_quota:
                border_color.setAlpha(104 if self._hovered else 72)
            painter.setPen(QPen(border_color, 1.0 if has_secondary_quota else 2))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.drawEllipse(center, ball_radius, ball_radius)

        if self._quota_mode:
            self._paint_secondary_quota_ring(painter, theme, ball_radius)
            self._paint_quota(painter, theme, self._primary_quota_radius())
            self._paint_glass_highlight(painter)
        else:
            highlight = QLinearGradient(0, 8, 0, side * 0.55)
            highlight_start = QColor(theme.accent)
            highlight_start.setAlpha(42)
            highlight_end = QColor(theme.accent)
            highlight_end.setAlpha(0)
            highlight.setColorAt(0.0, highlight_start)
            highlight.setColorAt(1.0, highlight_end)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(highlight)
            painter.drawEllipse(QRectF(16, 12, side - 32, side * 0.42))

            painter.setPen(QColor(theme.text))
            painter.setFont(QFont("Microsoft YaHei UI", 9))
            painter.drawText(
                QRectF(10, 18, side - 20, 18),
                Qt.AlignmentFlag.AlignCenter,
                tr(self._primary_label),
            )

            painter.setPen(QColor(theme.value))
            value_size = 16 if len(self._today) <= 8 else 12
            painter.setFont(QFont("Microsoft YaHei UI", value_size, QFont.Weight.Bold))
            painter.drawText(
                QRectF(8, 34, side - 16, 25),
                Qt.AlignmentFlag.AlignCenter,
                tr(self._today),
            )

            painter.setPen(QPen(QColor(theme.border), 1))
            painter.drawLine(QPointF(side * 0.25, 64), QPointF(side * 0.75, 64))
            painter.setPen(QColor(theme.text))
            painter.setFont(QFont("Microsoft YaHei UI", 8))
            painter.drawText(
                QRectF(10, 65, side - 20, 15),
                Qt.AlignmentFlag.AlignCenter,
                tr(self._secondary_label),
            )
            painter.setPen(QColor(theme.accent_text))
            balance_size = 11 if len(self._balance) <= 8 else 9
            painter.setFont(
                QFont("Microsoft YaHei UI", balance_size, QFont.Weight.DemiBold)
            )
            painter.drawText(
                QRectF(14, 80, side - 28, 19),
                Qt.AlignmentFlag.AlignCenter,
                tr(self._balance),
            )
        painter.end()
        if profile_timer.isValid():
            self._record_debug_profile("paintEvent", profile_timer.nsecsElapsed())


class FloatingUsagePill(FloatingUsageBall):
    """胶囊收起形态：沿用悬浮球的数据、提示和拖动信号，只把读数横排成一行。"""

    def __init__(self, parent: QWidget | None = None):
        super().__init__(PILL_HEIGHT, parent)
        self.reset_hint = ""
        self.status_role = "muted"
        self.setFixedSize(self.reading_width(), PILL_HEIGHT)

    def _ensure_animation(self) -> None:
        # 胶囊没有液面，不需要动画帧。
        return

    def _backdrop_rect(self):
        return self.rect().adjusted(5, 4, -5, -4)

    def wheelEvent(self, event) -> None:
        # 胶囊随读数取宽，滚轮不改变用户保存的球体大小。
        event.ignore()

    def mask_region(self) -> QRegion:
        path = QPainterPath()
        path.addRoundedRect(QRectF(self.rect()), self.height() / 2, self.height() / 2)
        return QRegion(path.toFillPolygon().toPolygon())

    def _text_parts(self) -> tuple[str, str, str]:
        if not self._quota_mode:
            return (
                tr("今日" if self._primary_label == "今日使用" else self._primary_label),
                tr(self._today),
                f"{tr(self._secondary_label)} {tr(self._balance)}",
            )
        percentage = tr(self._quota_value_text) if self._quota_value_text else (
            "--" if self._quota_remaining is None else f"{self._quota_remaining:.0f}%"
        )
        detail = self.reset_hint or self._quota_reset_clock or (
            tr(self._quota_reset_text) if self._quota_remaining is None else ""
        )
        label = "5小时" if self._quota_title == "5 小时额度" else self._quota_title
        return tr(label), percentage, tr(detail)

    def _reading_fonts(self) -> tuple[QFont, QFont]:
        small = QFont(self.font())
        small.setPixelSize(12)
        strong = QFont(self.font())
        strong.setPixelSize(14)
        strong.setWeight(QFont.Weight.Bold)
        return small, strong

    def reading_width(self) -> int:
        label, value, detail = self._text_parts()
        small, strong = self._reading_fonts()
        metrics = QFontMetrics(small)
        left = 38 if self._quota_mode and not self._quota_value_text else 32
        text_width = metrics.horizontalAdvance(label) + QFontMetrics(strong).horizontalAdvance(value)
        if detail:
            text_width += 8 + metrics.horizontalAdvance(detail)
        return min(PILL_WIDTH, left + text_width + 8 + 16)

    def paintEvent(self, _event) -> None:
        theme = current_theme()
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        # 按下时收紧外沿，不缩放横排数字，避免小字号抖动。
        path = QPainterPath()
        inset = 2 + self._press.currentValue()
        body = QRectF(self.rect()).adjusted(inset, inset, -inset, -inset)
        path.addRoundedRect(body, body.height() / 2, body.height() / 2)
        paint_compact_glass(
            painter, path, theme, blur=self._blur, basic_transparency=self.property("basicPanelTransparency")
        )
        peak_color = QColor("#FFB000" if theme.name == "light" else theme.warning)
        if self._peak_highlight:
            painter.strokePath(path, QPen(peak_color, 1.5))
        elif self._hovered:
            painter.strokePath(path, QPen(QColor(theme.accent_hover), 1))

        center_y = self.height() / 2
        if self._quota_mode and not self._quota_value_text:
            ring = QRectF(12, center_y - 9, 18, 18)
            track = QColor(theme.glass_fill_active)
            if self._quota_tone == "empty":
                # 耗尽时没有可画的弧长，用危险色轨道与未知额度区分。
                track = QColor(theme.danger)
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.setPen(QPen(track, 2.6))
            painter.drawEllipse(ring)
            if self._quota_remaining is not None and self._quota_remaining > 0:
                color = (theme.muted if self._quota_tone == "stale" else
                         theme.warning if self._quota_tone == "low" else theme.success)
                pen = QPen(QColor(color), 2.6)
                pen.setCapStyle(Qt.PenCapStyle.RoundCap)
                painter.setPen(pen)
                painter.drawArc(ring, 90 * 16, -round(self._quota_remaining * 3.6 * 16))
            if self._quota_secondary_tone in WEEKLY_QUOTA_ALERTS:
                # 环内留白承载周额度提示，不改变 5 小时弧长、数字和胶囊宽度。
                color = theme.danger if self._quota_secondary_tone == "empty" else theme.warning
                pen = QPen(QColor(color), 2)
                pen.setCapStyle(Qt.PenCapStyle.RoundCap)
                painter.setPen(pen)
                center = ring.center()
                painter.drawLine(center - QPointF(0, 4), center + QPointF(0, 1))
                painter.drawPoint(center + QPointF(0, 4))
            x = ring.right() + 8
        else:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(getattr(theme, self.status_role)))
            painter.drawEllipse(QRectF(16, center_y - 4, 8, 8))
            x = 32.0

        label, value, detail = self._text_parts()
        small, strong = self._reading_fonts()
        small_metrics, strong_metrics = QFontMetrics(small), QFontMetrics(strong)
        gap = 8
        right = self.width() - 14
        value_width = min(strong_metrics.horizontalAdvance(value), max(0, right - x))
        detail_width = small_metrics.horizontalAdvance(detail) if detail else 0
        detail_gap = 8 if detail else 0
        # 读数优先：短标题放不下就不显示，长标题（如模型名）至少留 64px 才截断；再截断右侧说明。
        label_space = right - x - value_width - gap - detail_gap - detail_width
        full_label_width = small_metrics.horizontalAdvance(label) if label else 0
        label_width = min(full_label_width, label_space)
        if label_width < full_label_width and label_width < 64:
            label_width = 0
            detail_width = max(0, min(detail_width, right - x - value_width - detail_gap))
        if label_width:
            self._draw_pill_text(
                painter, small, theme.subtext, QRectF(x, 0, label_width, self.height()), label
            )
            x += label_width + gap
        self._draw_pill_text(
            painter, strong, theme.value, QRectF(x, 0, value_width, self.height()), value
        )
        if detail_width:
            # 说明靠右对齐，固定宽度的胶囊里读数和说明分居两端。
            self._draw_pill_text(
                painter, small, theme.subtext,
                QRectF(right - detail_width, 0, detail_width, self.height()), detail,
            )
        painter.end()

    @staticmethod
    def _draw_pill_text(
        painter: QPainter, font: QFont, color: str, rect: QRectF, text: str
    ) -> None:
        painter.setFont(font)
        painter.setPen(QColor(color))
        painter.drawText(
            rect,
            Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter,
            QFontMetrics(font).elidedText(text, Qt.TextElideMode.ElideRight, round(rect.width())),
        )
