# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor arithmetic: weights, rounding once at the end, production, and the no-divide cases."""
import math

import pytest

from app.results.ef_factors import ef_factors, weight


def test_weight_window_boundaries():
    assert weight(2025, 2025) == pytest.approx(0.0975)
    assert weight(2025, 2006) == pytest.approx(0.0025)     # Y-19, the oldest loss that counts
    assert weight(2025, 2005) == 0.0                       # Y-20 is outside the window
    assert weight(2025, 2026) == 0.0                       # a loss after the factor year never counts


def test_boundary_losses_contribute_their_weight():
    rows = [("co2", 2025, 1000.0), ("co2", 2006, 1000.0), ("co2", 2005, 1000.0)]
    # area 1 ha x yield 1000 kg/ha = 1 Mg. 0.0975*1000 + 0.0025*1000 + 0 = 100.0
    assert ef_factors(rows, 1.0, 1000.0, 2025)["co2"] == 100.0
    assert ef_factors([("co2", 2025, 1000.0)], 1.0, 1000.0, 2025)["co2"] == 97.5
    assert ef_factors([("co2", 2006, 1000.0)], 1.0, 1000.0, 2025)["co2"] == 2.5
    assert ef_factors([("co2", 2005, 1000.0)], 1.0, 1000.0, 2025)["co2"] == 0.0


def test_hand_checkable_fixture():
    # area 2 ha, yield 500 kg/ha -> production 1.0 Mg. 2025: 0.0975 x 100 = 9.75; 2024: 0.0925 x 40 = 3.7 ->
    # co2 = 13.45. ch4: 0.0975 x 2 = 0.195 -> 0.195. n2o: 0.0925 x 1 = 0.0925. total = 13.45 + 0.195 + 0.0925
    rows = [("co2", 2025, 100.0), ("co2", 2024, 40.0), ("ch4", 2025, 2.0), ("n2o", 2024, 1.0)]
    out = ef_factors(rows, 2.0, 500.0, 2025)
    assert out["status"] == "ok" and out["error"] is None
    assert (out["co2"], out["ch4"], out["n2o"]) == (13.45, 0.195, 0.0925)
    assert out["total"] == 13.7375


def test_total_is_the_sum_of_the_rounded_gases():
    # each gas rounds to 4 dp first: 0.00004 -> 0.0, 0.00006 -> 0.0001 ; total = sum of rounded values
    rows = [("co2", 2025, 0.00004 / 0.0975), ("ch4", 2025, 0.00006 / 0.0975), ("n2o", 2025, 0.00006 / 0.0975)]
    out = ef_factors(rows, 1.0, 1000.0, 2025)
    assert (out["co2"], out["ch4"], out["n2o"]) == (0.0, 0.0001, 0.0001)
    assert out["total"] == 0.0002


def test_all_zero_location_is_zero():
    out = ef_factors([], 5.0, 1200.0, 2025)
    assert out["status"] == "ok"
    assert (out["co2"], out["ch4"], out["n2o"], out["total"]) == (0.0, 0.0, 0.0, 0.0)


def test_production_from_unrounded_area_and_yield():
    # 1.2947 ha x 1399.98 kg/ha / 1000 = 1.81258... Mg (displayed 1.8126)
    area, yld = 1.2947, 1399.98
    production = area * yld / 1000.0
    assert round(production, 4) == 1.8126
    e = 0.0975 * 100.0  # irrelevant magnitude; check the divisor is the unrounded production
    out = ef_factors([("co2", 2025, 100.0)], area, yld, 2025)
    assert out["co2"] == round(e / production, 4)


def test_rounding_inputs_first_would_change_the_fourth_decimal():
    # E and area carry digits beyond 4 dp; the factor must come from the unrounded values.
    area, yld, e = 0.00012345, 1000.0, 1.23456789
    out = ef_factors([("co2", 2025, e)], area, yld, 2025)
    unrounded = round(0.0975 * e / (area * yld / 1000.0), 4)
    rounded_first = round(0.0975 * round(e, 4) / (round(area, 4) * yld / 1000.0), 4)
    assert out["co2"] == unrounded
    assert unrounded != rounded_first          # the fixture is one where the early rounding is visible


@pytest.mark.parametrize("area,yld", [(0.0, 1000.0), (5.0, 0.0), (5.0, -3.0), (0.0, 0.0), (None, 10.0)])
def test_non_positive_production_is_an_error_row_not_an_exception(area, yld):
    out = ef_factors([("co2", 2025, 10.0)], area, yld, 2025)
    assert out["status"] == "error"
    assert out["error"].startswith("ValueError: ")      # an existing analysis error code, see classify_error_code
    assert out["co2"] is None and out["total"] is None
    assert not any(isinstance(v, float) and math.isnan(v) for v in out.values())


def test_missing_yield_is_yield_needed_with_no_error():
    out = ef_factors([("co2", 2025, 10.0)], 5.0, None, 2025)
    assert out["status"] == "yield_needed" and out["error"] is None and out["total"] is None


def test_loss_rows_may_be_objects():
    from app.core.models import EfLossYearBin

    out = ef_factors([EfLossYearBin(location_id=1, gas="co2", loss_year=2025, mgco2e=100.0)], 1.0, 1000.0, 2025)
    assert out["co2"] == 9.75


def test_stored_year_sums_are_used_without_reweighting():
    # The stored sum already carries the per-pixel weight: using the bins here would give 9.75, not 123.4567.
    out = ef_factors([("co2", 2025, 1000.0)], 1.0, 1000.0, 2025, {"co2": 123.4567})
    assert out["co2"] == 123.4567


def test_a_location_with_bins_and_no_sums_keeps_the_bins_order():
    rows = [("co2", 2025, 1000.0)]
    assert ef_factors(rows, 1.0, 1000.0, 2025, None)["co2"] == 97.5
    assert ef_factors(rows, 1.0, 1000.0, 2025, {})["co2"] == 97.5
