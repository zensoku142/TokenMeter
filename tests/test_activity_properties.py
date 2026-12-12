from datetime import date, timedelta
from fractions import Fraction
from itertools import product
from math import ceil

from ui.activity import TokenActivityDay, activity_levels, calendar_position, normalize_activity


def test_activity_levels_respect_proportions_and_ignore_order():
    # 4313637 修复了最小值拉伸导致的色阶失真，1f0bf72 又限制了极端峰值的影响。
    dates = [date(2024, 2, 27) + timedelta(days=i) for i in range(4)]
    for counts in product((0, 1, 2, 3, 4, 5, 10**30), repeat=4):
        days = [TokenActivityDay(d, n) for d, n in zip(dates, counts)]
        levels = activity_levels(days)
        assert levels == activity_levels(reversed(days))
        positive = sorted(n for n in counts if n)
        if not positive:
            assert levels == {}
            continue
        # 2 至 4 个正样本时，下取整的第 75 百分位恰好是倒数第二项。
        q75 = positive[-2] if len(positive) > 1 else positive[0]
        limit = min(max(counts), 2 * q75)
        assert levels == {
            d.date: min(5, ceil(Fraction(5 * d.token_count, limit)))
            for d in days if d.token_count
        }, counts


def test_activity_grid_and_aggregation_across_calendar_boundaries():
    for anchor in (date(2024, 1, 1), date(2024, 2, 29), date(2025, 2, 28)):
        for offset in range(-3, 4):
            end = anchor + timedelta(days=offset)
            start = end - timedelta(days=364)
            rows = [
                {"date": start.isoformat(), "tokens": 0},
                {"date": end.isoformat(), "tokens": 7, "cost_cny": "0.1", "request_count": 2},
                {"date": end.isoformat(), "tokens": -2, "cost_cny": "0.2", "request_count": 1},
                {"date": (start - timedelta(days=1)).isoformat(), "tokens": 99},
                {"date": (end + timedelta(days=1)).isoformat(), "tokens": 99},
                {"date": "invalid", "tokens": 99},
            ]
            period, days = normalize_activity(rows, end)
            assert normalize_activity(reversed(rows), end) == (period, days)
            assert (period.start, period.end) == (start, end)
            assert period.grid_start.weekday() == 0 and period.grid_end.weekday() == 6
            assert period.week_count == 53
            assert len(days) == period.week_count * 7
            assert days[0].date == period.grid_start and days[-1].date == period.grid_end
            assert [d for d in days if d.has_source_data] == [
                TokenActivityDay(start, 0, has_source_data=True),
                TokenActivityDay(end, 7, 0.3, 3, True),
            ]
            for index, day in enumerate(days):
                assert day.date == period.grid_start + timedelta(days=index)
                assert calendar_position(day.date, period.grid_start) == divmod(index, 7)
                if not day.has_source_data:
                    assert day == TokenActivityDay(day.date, 0)
