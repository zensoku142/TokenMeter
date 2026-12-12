"""Window geometry within the active Qt screen work area."""

from __future__ import annotations

from dataclasses import dataclass

PANEL_MIN_WIDTH = 440
PANEL_DEFAULT_WIDTH = 460
PANEL_MAX_WIDTH = 560


@dataclass(frozen=True)
class WorkArea:
    left: int
    top: int
    right: int
    bottom: int

    @property
    def width(self) -> int:
        return self.right - self.left

    @property
    def height(self) -> int:
        return self.bottom - self.top


def _clamp(value: int, minimum: int, maximum: int) -> int:
    return max(minimum, min(value, maximum)) if maximum >= minimum else minimum


def expanded_geometry(
    compact: tuple[int, int, int, int],
    panel_size: tuple[int, int],
    work: WorkArea,
    margin: int = 8,
    gap: int = 16,
) -> tuple[int, int, int, int, str, str]:
    # 旧布局会同时保留悬浮球和面板，先预留球宽与间距，再共用锚点和边界计算。
    return _expanded(compact, panel_size, work, margin, compact[2] + gap)


def expanded_panel_geometry(
    compact: tuple[int, int, int, int],
    panel_size: tuple[int, int],
    work: WorkArea,
    margin: int = 8,
) -> tuple[int, int, int, int, str, str]:
    """Expand from the ball anchor while replacing, rather than retaining, the ball."""
    return _expanded(compact, panel_size, work, margin, 0)


def _expanded(compact, panel_size, work: WorkArea, margin: int, reserved: int):
    x, y, compact_width, compact_height = compact
    width = reserved + min(panel_size[0], max(1, work.width - reserved - margin * 2))
    height = min(panel_size[1], max(1, work.height - margin * 2))

    if x + compact_width / 2 <= work.left + work.width / 2:
        window_x, horizontal = x, "right"
    else:
        window_x, horizontal = x + compact_width - width, "left"
    if work.bottom - y >= height + margin:
        window_y, vertical = y, "down"
    else:
        window_y, vertical = y + compact_height - height, "up"

    window_x, window_y = clamp_window(window_x, window_y, width, height, work, margin)
    return window_x, window_y, width, height, horizontal, vertical


def compact_geometry(
    panel: tuple[int, int, int, int],
    compact_size: tuple[int, int],
    horizontal: str,
    vertical: str,
    work: WorkArea,
    margin: int = 8,
) -> tuple[int, int]:
    x, y, width, height = panel
    compact_width, compact_height = compact_size
    compact_x = x if horizontal == "right" else x + width - compact_width
    compact_y = y if vertical == "down" else y + height - compact_height
    # 收起时保留原锚点，不再把悬浮球强制吸附到左右边缘。
    return clamp_window(
        compact_x, compact_y, compact_width, compact_height, work, margin
    )


def snap_compact(
    x: int, y: int, size: int, work: WorkArea, margin: int = 8
) -> tuple[int, int]:
    """吸附到当前显示器最近的水平边缘，并避开任务栏工作区。"""
    left = work.left + margin
    right = work.right - size - margin
    target_x = left if abs(x - left) <= abs(x - right) else right
    return target_x, _clamp(y, work.top + margin, work.bottom - size - margin)


def clamp_window(
    x: int, y: int, width: int, height: int, work: WorkArea, margin: int = 8
) -> tuple[int, int]:
    return (
        _clamp(x, work.left + margin, work.right - width - margin),
        _clamp(y, work.top + margin, work.bottom - height - margin),
    )
