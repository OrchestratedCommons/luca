# SPDX-License-Identifier: Apache-2.0
from app.core.datasets import _DATASET_KEYS
from app.core.footprint import (
    N_DATASETS,
    _cell_counts,
    classify_footprint,
    estimate_tile_bytes,
    estimate_window_bytes,
)


def test_tiny_plot_is_within():
    # ~100 ha square (~1 km x 1 km) near equator.
    b = (0.0, 0.0, 0.009, 0.009)
    est = estimate_window_bytes(b)
    budget = int(1.5 * 1024**3)
    assert est < budget
    assert classify_footprint(est, budget, 0.8) == "within"


def test_cumaribo_scale_bbox_is_beyond():
    b = (-70.2, 2.6, -67.8, 5.5)  # ~2.4° x 2.9° near 4N
    est = estimate_window_bytes(b)
    budget = int(1.5 * 1024**3)
    assert est > budget
    assert classify_footprint(est, budget, 0.8) == "beyond"


def test_near_boundary_exact_fraction():
    budget = 1_000
    assert classify_footprint(800, budget, 0.8) == "near"
    assert classify_footprint(799, budget, 0.8) == "within"


def test_budget_boundary_exact():
    budget = 1_000
    assert classify_footprint(1_000, budget, 0.8) == "near"
    assert classify_footprint(1_001, budget, 0.8) == "beyond"


def test_latitude_awareness_fixed_degree_grid():
    # Fixed-degree EPSG:4326 grid => x-cell count should be latitude-invariant.
    eq_x, eq_y = _cell_counts((0.0, 0.0, 1.0, 1.0))
    hi_x, hi_y = _cell_counts((0.0, 60.0, 1.0, 61.0))
    assert hi_x == eq_x
    assert hi_y == eq_y


def test_degenerate_bounds_zero():
    b = (1.0, 1.0, 0.5, 0.25)
    est = estimate_window_bytes(b)
    assert est == 0
    assert classify_footprint(est, 10, 0.8) == "within"


def test_tile_bytes_bounded():
    huge = (-80.0, -10.0, -70.0, 0.0)
    est = estimate_tile_bytes(huge, tile_size_deg=0.5)
    one_tile = estimate_window_bytes((-80.0, -10.0, -79.5, -9.5))
    assert est == one_tile
    assert est < int(0.75 * 1024**3)


def test_n_datasets_single_source():
    assert N_DATASETS == len(_DATASET_KEYS) == 6
