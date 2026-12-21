# SPDX-License-Identifier: Apache-2.0
"""Tests for `dominant_driver_key` and that the composed English string is unchanged.

The frontend cannot localize a pre-composed English sentence, so `dominant_driver()`
also returns the winning enum key. The composed `dominant_driver` string stays
byte-identical because it remains the CSV/export path and the non-display fallback.
"""
import pytest

from app.results.drivers import DRIVER_KEYS, DRIVER_LABELS, dominant_driver
from app.results.queries import _attach_dominant


def areas(**kwargs) -> dict:
    base = {k: 0.0 for k in DRIVER_KEYS}
    base.update(kwargs)
    return base


def test_key_is_none_below_the_floor():
    r = dominant_driver(areas(perm_agric=0.001, hard_commod=0.002), floor_ha=0.01)
    assert r["dominant_driver"] == "None detected"
    assert r["dominant_driver_key"] is None
    assert r["is_none"] is True


def test_key_is_none_for_an_exact_tie():
    r = dominant_driver(areas(perm_agric=50, hard_commod=50))
    assert r["is_tie"] is True
    assert r["dominant_driver"] == "Mixed (tie)"
    # A tie has no single winner to name; the frontend renders the `mixedTie` template.
    assert r["dominant_driver_key"] is None


def test_key_names_the_winner_for_the_dominant_form():
    r = dominant_driver(areas(perm_agric=60, hard_commod=20, shift_cult=20))
    assert r["dominant_driver_key"] == "perm_agric"
    assert r["is_mixed"] is False
    assert r["dominant_driver"] == "Permanent agriculture · 60%"


def test_key_names_the_top_class_for_the_mixed_form():
    r = dominant_driver(areas(logging=40, perm_agric=30, wildfire=30))
    assert r["dominant_driver_key"] == "logging"
    assert r["is_mixed"] is True
    assert r["dominant_driver"] == "Mixed · top: Logging 40%"


@pytest.mark.parametrize("key", DRIVER_KEYS)
def test_every_driver_key_can_win_and_is_reported(key):
    r = dominant_driver(areas(**{key: 100.0}))
    assert r["dominant_driver_key"] == key
    assert r["dominant_share"] == pytest.approx(1.0)


def test_the_key_and_the_composed_label_always_agree():
    """The enum key must name the same class the English string names."""
    r = dominant_driver(areas(settle_infra=70, logging=30))
    assert r["dominant_driver_key"] == "settle_infra"
    assert DRIVER_LABELS[r["dominant_driver_key"]] in r["dominant_driver"]


def test_composed_string_is_unchanged_for_every_form():
    """The export and fallback path keeps the same composed strings for every form."""
    assert dominant_driver(areas())["dominant_driver"] == "None detected"
    assert dominant_driver(areas(perm_agric=1, hard_commod=1))["dominant_driver"] == "Mixed (tie)"
    assert (dominant_driver(areas(wildfire=80, logging=20))["dominant_driver"]
            == "Wildfire · 80%")
    assert (dominant_driver(areas(wildfire=40, logging=35, other_nat=25))["dominant_driver"]
            == "Mixed · top: Wildfire 40%")


def test_percentage_uses_pythons_round_half_to_even():
    """The frontend reproduces this exact rule (web/src/lib/driverDisplay.ts roundLikePython)."""
    # share = 0.125 -> 12.5 -> banker's rounding -> 12, NOT 13.
    r = dominant_driver(areas(perm_agric=12.5, hard_commod=87.5), mixed_threshold=0.0)
    assert r["dominant_share"] == pytest.approx(0.875)
    assert r["dominant_driver"] == "Hard commodities · 88%"


def test_attach_dominant_threads_the_key_onto_a_result_row():
    """The API row (and therefore /api/lists/<id>/post2020) carries the key."""
    row = {f"driver_{k}_ha": 0.0 for k in DRIVER_KEYS}
    row["driver_shift_cult_ha"] = 90.0
    row["driver_logging_ha"] = 10.0
    row["sbtn_area_ha"] = 1.0
    row["jrc_area_ha"] = 1.0

    enriched = _attach_dominant(row)
    assert enriched["dominant_driver_key"] == "shift_cult"
    assert enriched["dominant_driver"] == "Shifting cultivation · 90%"


def test_result_row_schema_exposes_the_field():
    from app.api.schemas import LocationDetail, Post2020Row

    assert "dominant_driver_key" in Post2020Row.model_fields
    assert "dominant_driver_key" in LocationDetail.model_fields
    # Default must be None so an un-enriched row is still valid.
    assert Post2020Row(location_id=1, name="x").dominant_driver_key is None
    assert LocationDetail(location_id=1).dominant_driver_key is None
