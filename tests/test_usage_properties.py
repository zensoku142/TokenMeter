"""Usage regressions from e17928e, 5698f87 and 7310689."""

from datetime import date
from decimal import Decimal
from itertools import permutations

import pytest

from api.providers.base import Provider, ProviderSummary
from data import store

DAY = date(2026, 7, 3)


def payloads(usage):
    return [{"days": [{"date": DAY.isoformat(), "data": [{"model": "demo", "usage": usage}]}]}]


@pytest.mark.parametrize("fields", [{}, {"amount": None}, {"amount": ""}, {"amount": 0},
                                    {"amount": "0"}, {"amount": "17"}])
@pytest.mark.parametrize("kind", ["cost_cny", "RESPONSE_TOKEN"])
def test_only_present_details_override_their_own_summary(monkeypatch, kind, fields):
    rows = payloads([{"type": kind, **fields}])
    value = fields.get("amount")
    detail = None if value in (None, "") else int(value)
    cost = detail if kind == "cost_cny" else None
    tokens = detail if kind == "RESPONSE_TOKEN" else None

    class UsageProvider(Provider):
        def is_configured(self):
            return True

        def fetch_summary(self):
            return ProviderSummary(month_cost=Decimal(9), month_tokens=31, today_cost=Decimal(5)), None

        def fetch_payloads(self, months):
            return rows, []

    monkeypatch.setattr(store.TokenData, "_provider_snapshots", {})
    data = store.TokenData._fetch_with_provider(UsageProvider({}), DAY)
    assert data.status == "ok"
    assert data.monthly_usage_tokens == (31 if tokens is None else tokens)
    assert data.monthly_cost_cny == (9 if cost is None else cost)
    assert data.today_cost_cny == (5 if cost is None else cost)
    assert data.weekly_cost_cny == store.cost_breakdown_for_day(rows, DAY) == cost
    # 旧调用方未要求区分未知和零时，仍然得到数值。
    assert store._sum_from_payloads(rows, DAY)[2:] == (cost or 0, cost or 0)


@pytest.mark.parametrize("bad", [{"type": [], "amount": 7}, {"type": {}, "amount": 7},
                                 {"type": "cost_cny", "amount": "NaN"},
                                 {"type": "RESPONSE_TOKEN", "amount": "Infinity"}])
def test_invalid_siblings_and_order_do_not_change_valid_totals(bad):
    for kind in sorted(store.TOKEN_TYPES):
        token = {"type": kind, "amount": 13}
        cost = {"type": "cost_cny", "amount": "0.25"}
        for order in permutations((bad, token, cost)):
            usage = list(order)
            rows = payloads(usage)
            assert store.sum_usage_amount({"usage": usage}) == 13
            assert store.sum_usage_amount({"usage": usage}, {"cost_cny"}) == Decimal("0.25")
            assert store._sum_from_payloads(rows, DAY) == (13, 13, Decimal("0.25"), Decimal("0.25"))
            assert store._monthly_totals_from_payloads(rows, DAY)[:2] == (13, Decimal("0.25"))
            assert store.token_breakdown_for_day(rows, DAY)[kind] == 13
            assert store.cost_breakdown_for_day(rows, DAY) == Decimal("0.25")
