# SPDX-License-Identifier: Apache-2.0
"""Tests for the alert-day window bounds and mask in the analysis engine.

Covers the default window bounds and inclusive start and end day boundaries.
"""
from datetime import date, datetime, timezone

import numpy as np
from app.config import AppConfig, DatasetConfig, AnalysisConfig, resolve_alerts_window
from app.core.engine import _alert_day_bounds, _alert_mask, _window_day_bounds

def test_alert_day_bounds_defaults():
    cfg = AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig())
    bounds = _alert_day_bounds(cfg)
    today = datetime.now(timezone.utc).date()
    assert bounds[0] == 4019
    assert bounds[1] == (today - date(2014, 12, 31)).days

def test_alert_day_bounds_with_an_injected_run_date():
    cfg = AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig())
    w = resolve_alerts_window(cfg.analysis, today="2026-06-30")
    assert _window_day_bounds(w) == (4019, 4199)

def test_alert_mask_boundary_pair():
    start_day = 4019
    end_day = 4199
    
    # Boundary tests using scalar values
    # exact start-day: included
    assert bool(_alert_mask(start_day, 3, start_day, end_day)) is True
    # start-day - 1: excluded
    assert bool(_alert_mask(start_day - 1, 3, start_day, end_day)) is False
    # exact end-day: included
    assert bool(_alert_mask(end_day, 3, start_day, end_day)) is True
    # end-day + 1: excluded
    assert bool(_alert_mask(end_day + 1, 3, start_day, end_day)) is False

    # Low confidence at boundaries is excluded
    assert bool(_alert_mask(start_day, 2, start_day, end_day)) is False
    assert bool(_alert_mask(end_day, 2, start_day, end_day)) is False

    # Negative control: verify we are using inclusive bounds (>= and <=), not > or <
    # If we used strict > instead of >=, start_day would be excluded
    # If we used strict < instead of <=, end_day would be excluded
    # Ensure numpy arrays work as expected
    dates = np.array([start_day - 1, start_day, end_day, end_day + 1])
    confs = np.array([3, 3, 3, 3])
    mask = _alert_mask(dates, confs, start_day, end_day)
    np.testing.assert_array_equal(mask, [False, True, True, False])
