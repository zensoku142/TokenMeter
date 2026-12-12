from contextlib import closing
from datetime import UTC, datetime, timedelta, timezone
from itertools import product
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfoNotFoundError

from api.browser_cookie import has_valid_required_cookies
from api.providers import deepseek
from data.store import provider_observed_at, provider_usage_day


def test_deepseek_sessions_and_refresh_results_are_isolated():
    platform, official = [Mock(), Mock()], [Mock(), Mock()]
    config = {"DEEPSEEK_AUTH": "synthetic"}
    with (
        patch.object(deepseek.platform_api, "build_session", side_effect=platform),
        patch.object(deepseek.official_api, "build_session", side_effect=official),
        patch.object(deepseek.platform_api, "get_user_summary") as request,
        closing(deepseek.DeepSeekProvider(config)) as first,
        closing(deepseek.DeepSeekProvider(config)) as second,
    ):
        # f591ac3、c2fdd2c：同配置的设置探测即使连续刷新，也不能清除后台实例的缓存。
        request.return_value = {"monthly_token_usage": 999}
        baseline = second.fetch_summary()
        assert baseline[0].month_tokens == 999
        request.assert_called_once_with(config, session=platform[1])
        orders = product((first.fetch_balance, first.fetch_summary), repeat=3)
        for index, order in enumerate(orders, 1):
            for failed in (False, True):
                first.reset_refresh_cache()
                request.reset_mock()
                request.side_effect = (
                    deepseek.APIError("NETWORK_TIMEOUT", "", "") if failed else None
                )
                request.return_value = {
                    "normal_wallets": [{"currency": "CNY", "balance": index}],
                    "monthly_token_usage": index,
                }
                for fetch in order:
                    value, error = fetch()
                    if failed:
                        assert value is None and error.code == "NETWORK_TIMEOUT"
                    else:
                        assert error is None
                        if fetch == first.fetch_balance:
                            assert value.amount == index
                        else:
                            assert value.month_tokens == index
                assert second.fetch_summary() == baseline
                request.assert_called_once_with(config, session=platform[0])
    for session in platform + official:
        session.close.assert_called_once_with()


def test_shanghai_day_boundary_without_tzdata():
    # 2f1c903：输入时区不应改变固定 UTC+8 日界，尤其是跨年、闰日和月末。
    dates = [(2023, 12, 31), (2024, 2, 28), (2024, 2, 29)]
    with patch("data.store.ZoneInfo", side_effect=ZoneInfoNotFoundError):
        for day, offset, us in product(dates, (-8, 0, 8, 13), (-1, 0, 1)):
            instant = datetime(*day, 16, tzinfo=UTC) + timedelta(microseconds=us)
            observed = instant.astimezone(timezone(timedelta(hours=offset)))
            for provider in ("mimo", "nayuto"):
                converted = provider_observed_at(provider, observed)
                assert converted == instant and converted.utcoffset() == timedelta(hours=8)
                assert provider_usage_day(provider, observed) == (instant + timedelta(hours=8)).date()


def test_every_required_cookie_must_be_unexpired():
    # 98792d1：负值代表会话有效期，Unix 纪元零点仍是实际到期时间。
    names = ("first", "second")
    for now in (0, 1.5, 1_800_000_000):
        boundaries = {-1, 0, now - 0.5, now, now + 0.5}
        for expiry in product(boundaries, repeat=2):
            cookies = [
                {"name": name, "value": "fake", "domain": "test.invalid", "expires": str(at)}
                for name, at in zip(names, expiry)
            ]
            valid = has_valid_required_cookies(
                cookies, allowed_domains=("test.invalid",), cookie_names=names, now=now
            )
            assert valid == all(at < 0 or at > now for at in expiry), (now, expiry)
