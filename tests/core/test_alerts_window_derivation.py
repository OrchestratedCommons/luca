# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations
import pathlib
import pytest
from app.config import AnalysisConfig, resolve_alerts_window
from app.core.datasets import _derive_floor_stamp


def test_anti_tautology_derivation():
    """Pure derivation of the auto window bounds from the raw dataset maxima."""
    # TCL-max = 26 -> year 2026 -> floor of Jan 1 of (2026 + 1) = 2027-01-01
    # alert-day 4306 -> 2014-12-31 + 4306 days = 2026-10-15 (the coverage date)
    res = _derive_floor_stamp(26, 4306)
    assert res == {"derived_floor": "2027-01-01", "derived_stamp": "2026-10-15"}


def test_alerts_start_floor_clamp():
    """The alerts start floor (alerts_start_floor >= 2026-01-01) is a hard lower bound."""
    cfg = AnalysisConfig()
    # TCL-max = 24 -> floor 2025-01-01. The effective floor clamps up to the configured floor: 2026-01-01.
    w = resolve_alerts_window(cfg, derived_floor="2025-01-01", derived_stamp="2026-06-30")
    assert w["start_date"] == "2026-01-01"
    assert w["end_date"] == "2026-06-30"
    assert w["end_mode"] == "open"


def test_out_of_bounds_value_error():
    """Out-of-bounds start/end combinations raise ValueError."""
    cfg = AnalysisConfig()

    # end before start
    with pytest.raises(ValueError, match="alerts window out of bounds"):
        resolve_alerts_window(cfg, derived_floor="2026-04-01", derived_stamp="2026-03-01")

    # start before floor
    with pytest.raises(ValueError, match="alerts window out of bounds"):
        resolve_alerts_window(cfg, derived_floor="2026-02-01", derived_stamp="2026-06-30")
        cfg_custom = AnalysisConfig(alerts_start_date="2025-12-31")
        resolve_alerts_window(cfg_custom)


def test_grep_tripwire():
    """No hardcoded date copies appear in seed.py."""
    seed_file = pathlib.Path("app/results/seed.py")
    content = seed_file.read_text()

    # Check for exact literal date copies that are value-bearing strings
    assert "2026-01-01" not in content, "seed.py still contains hardcoded start date literal!"
    assert "2026-06-30" not in content, "seed.py still contains hardcoded end date literal!"
