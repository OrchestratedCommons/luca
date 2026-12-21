# SPDX-License-Identifier: Apache-2.0
from app.results import ef_factors


def test_window_inclusive_20_years():
    assert ef_factors.window(2025) == (2006, 2025)
    assert ef_factors.window(2021) == (2002, 2021)


def test_weight_matches_window_edges():
    for year in (2025, 2021):
        first, _last = ef_factors.window(year)
        assert ef_factors.weight(year, first) > 0
        assert ef_factors.weight(year, first - 1) == 0
