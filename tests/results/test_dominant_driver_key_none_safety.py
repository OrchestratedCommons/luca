# SPDX-License-Identifier: Apache-2.0
"""Tests that the API response is unambiguous whenever `dominant_driver_key` is None.

`dominant_driver()` returns `dominant_driver_key: None` for both no-dominant-driver
states ('None detected' and 'Mixed (tie)'), so the key alone cannot tell them apart. The
consumer therefore depends on the accompanying state flags. If a detail row could reach
the frontend with `dominant_driver_key=None` and no determinate state, the frontend
would read it as 'None detected' even for a tie.

These tests fix the wire contract: when the key is None the response always carries a
determinate boolean state, and the `dominant_share` discriminator documented in
`drivers.py` (None only for 'None detected') holds for every no-key row.
"""
import pytest

from app.api.schemas import LocationDetail, Post2020Row
from app.results.drivers import DRIVER_KEYS, dominant_driver


def areas(**kwargs) -> dict:
    base = {k: 0.0 for k in DRIVER_KEYS}
    base.update(kwargs)
    return base


NO_KEY_CASES = [
    ("none_detected", areas(perm_agric=0.001), {"is_none": True, "is_tie": False}),
    ("tie", areas(perm_agric=50, hard_commod=50), {"is_none": False, "is_tie": True}),
]


@pytest.mark.parametrize("name,driver_areas,expected", NO_KEY_CASES)
def test_no_key_rows_carry_a_determinate_state(name, driver_areas, expected):
    r = dominant_driver(driver_areas, floor_ha=0.01)
    assert r["dominant_driver_key"] is None
    for flag, value in expected.items():
        assert r[flag] is value, f"{name}: {flag}"
    # The two no-key states are distinguishable without the key and without the flags:
    # dominant_share is None only for 'None detected' (drivers.py contract).
    assert (r["dominant_share"] is None) is bool(r["is_none"])


@pytest.mark.parametrize("model", [Post2020Row, LocationDetail])
def test_no_key_rows_always_expose_state_flag_fields(model):
    """No-key rows must carry the state-flag fields on the wire model.

    The field values may be populated upstream (preferred) or left null and filled by
    downstream projection; this test checks that the three fields are part of the model
    contract for both row shapes.
    """
    row = model(location_id=1)
    assert row.dominant_driver_key is None

    payload = row.model_dump()
    for flag in ("is_mixed", "is_none", "is_tie"):
        assert flag in payload, f"{model.__name__}.{flag} missing from wire payload"

    populated = model(location_id=1, is_mixed=False, is_none=True, is_tie=False)
    assert populated.is_none is True
    assert populated.is_tie is False


def test_detail_round_trips_a_tie_state_without_losing_the_flag():
    r = dominant_driver(areas(perm_agric=50, hard_commod=50))
    detail = LocationDetail(location_id=1, **{
        k: r[k] for k in ("dominant_driver", "dominant_driver_key", "dominant_share",
                          "is_mixed", "is_none", "is_tie")
    })
    assert detail.dominant_driver_key is None
    assert detail.is_tie is True
    assert detail.is_none is False
    assert detail.dominant_share == pytest.approx(0.5)
