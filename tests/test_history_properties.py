"""SQLite 回归性质。每个测试由 conftest 分配独立的临时数据库。"""

from datetime import date, datetime, timedelta
from decimal import Decimal
from itertools import product

import pytest

from data import history


@pytest.mark.parametrize("kind", ["cost_cny", "RESPONSE_TOKEN"])
def test_missing_details_cannot_erase_saved_observations(kind):
    def save(fields):
        item = {"model": "m", "usage": [{"type": kind, **fields}]}
        rows = [{"days": [{"date": "2026-01-01", "data": [item]}]}]
        history.save_usage(rows, rows, costs_are_normalized=True)

    for fields in ({}, {"amount": None}, {"amount": ""}, {"amount": "NaN"}, {"amount": 0}):
        save({"amount": 7})
        save(fields)
        result = history.provider_per_model("deepseek", 2026, 1)
        if fields.get("amount") == 0:
            assert result == []
        else:
            expected = ("m", 0, 7) if kind == "cost_cny" else ("m", 7, 0)
            assert result == [expected]


def test_mixed_cost_formats_never_turn_tokens_into_cost_or_cross_accounts():
    # 7310689：旧版独立费用与新版混合载荷可以交替到达，只有明确的总费用能替换旧值。
    def payload(*usage):
        item = {"model": "m", "usage": list(usage)}
        return [{"days": [{"date": "2026-01-01", "data": [item]}]}]

    token = {"type": "RESPONSE_TOKEN", "amount": 17}
    legacy = payload({**token, "amount": "0.25"})
    for account in ("source:a", "source:b"):
        history.save_usage(payload(token), legacy, provider=account)
    for fields in ({}, {"amount": None}, {"amount": "NaN"}):
        combined = payload(token, {"type": "cost_cny", **fields})
        history.save_usage(combined, list(combined), provider="source:a")
        assert history.total_cost("source:a") == Decimal("0.25")
    combined = payload(token, {"type": "cost_cny", "amount": "0.5"})
    history.save_usage(combined, combined, provider="source:a")
    # 旧分项可能在总费用之后迟到，不能重复计费。
    history.save_usage([], legacy, provider="source:a")
    assert history.provider_per_model("source:a", 2026, 1) == [("m", 17, Decimal("0.5"))]
    assert history.provider_per_model("source:b", 2026, 1) == [("m", 17, Decimal("0.25"))]


def test_invalid_usage_types_are_not_persisted_as_extra_tokens():
    usage = [{"type": kind, "amount": 7} for kind in ([], {}, None, True, "RESPONSE_TOKEN")]
    rows = [{"days": [{"date": "2026-01-01", "data": [{"model": "m", "usage": usage}]}]}]
    history.save_usage(rows, rows, costs_are_normalized=True)
    assert history.provider_per_model("deepseek", 2026, 1) == [("m", 7, 0)]


def test_populated_dates_are_sorted_unique_and_account_scoped():
    # 028561d / 53fc33d：只有基线或费用的日期不能当成已采集 Token 的日期。
    start = date(2024, 2, 28)
    with history._connect() as db:
        for account in range(8):
            scope = f"mimo:{account}"
            for offset in (2, 0, 1):
                day = (start + timedelta(days=offset)).isoformat()
                db.execute("INSERT INTO minute_cost_usage VALUES (?, ?, 0, '1', 'now')", (scope, day))
                if account & (1 << offset):
                    db.executemany("INSERT INTO minute_usage VALUES (?, ?, ?, ?, 1, 'now')", (
                        (scope, day, minute, kind)
                        for minute, kind in product((0, 12, 1439), history.MINUTE_TOKEN_TYPES)
                    ))
    days = [(start + timedelta(days=i)).isoformat() for i in range(3)]
    for account in range(8):
        scope = f"mimo:{account}"
        expected = [day for i, day in enumerate(days) if account & (1 << i)]
        assert history.minute_usage_dates(scope, populated_only=True) == expected
        assert history.minute_usage_dates(scope) == days


@pytest.mark.parametrize("gap", [0, 1, 3, 7, 60])
def test_minute_deltas_conserve_tokens_and_cost_after_replay(gap):
    # 7adff28：同分钟多次采样、小于间隔的增量、除不尽的金额都必须守恒。
    start = datetime(2026, 3, 1, 12)
    end = start + timedelta(minutes=gap, seconds=10)
    day = start.date()
    totals = dict(zip(history.MINUTE_TOKEN_TYPES, (1, gap, 2 * gap + 1)))
    history.save_estimated_minute_usage("mimo", day, {}, start, cost_cny=Decimal("2"))
    for expected in ("recorded", "unchanged"):
        assert history.save_estimated_minute_usage(
            "mimo", day, totals, end, cost_cny=Decimal("2.01"),
        ) == expected
        rows = history.minute_usage_for_day("mimo", day)
        for kind, amount in totals.items():
            assert sum(r["token_amount"] for r in rows if r["token_type"] == kind) == amount
        costs = history.minute_cost_usage_for_day("mimo", day)
        assert sum(r["cost_cny"] for r in costs) == Decimal("0.01")
