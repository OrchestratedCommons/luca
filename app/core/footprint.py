# SPDX-License-Identifier: Apache-2.0

"""app.core.footprint: pure pre-flight working-set estimation (area-cutoff guard).

Estimates the bytes a full-bbox window read would materialize for an AOI, WITHOUT touching
any array data (no I/O, so it is safe to call on any request path). The estimate is
window cell-count x bytes-per-cell x active-dataset count, compared to the configured budget
(analysis.memory_budget_gb).

Grid-model note: production zarrs are fixed-degree EPSG:4326 grids, so cells-per-degree is
latitude-invariant for slicing. We therefore do NOT apply cos(latitude) scaling here.
"""
from __future__ import annotations

import math

from app.core.datasets import _DATASET_KEYS

# The true equatorial ground length of one 0.0001 x 0.0001 deg cell
# (0.0001 * 111_320 = 11.132 m). Three production stores read 0.0001 deg exactly on
# both axes. The nominal name stays "10m" (the GFW convention) and belongs to the DISPLAY
# label, not to this constant: approximate metres for the name, exact degrees for the maths.
# DO NOT ROUND THIS TO 10.0. RESOLUTION_M / METERS_PER_DEGREE is exactly 0.0001, the real
# grid pitch. Setting it to 10.0 makes the declared pitch 8.9831e-5, which is 11.32% off the
# real grid (113x the 1e-3 tolerance) and refuses every real tag while all synthetic
# fixtures pass.
RESOLUTION_M = 11.132
METERS_PER_DEGREE = 111_320.0
BYTES_PER_CELL = 4
N_DATASETS = len(_DATASET_KEYS)


def _cell_counts(
    bounds: tuple[float, float, float, float], *, resolution_m: float = RESOLUTION_M
) -> tuple[int, int]:
    """Return (x_cells, y_cells) for a full-bbox window at the declared resolution.

    bounds = (minx, miny, maxx, maxy) in EPSG:4326 degrees (shapely geom.bounds order).
    Degenerate/inverted extents clamp to 0.
    """
    minx, miny, maxx, maxy = bounds
    dx = max(maxx - minx, 0.0)
    dy = max(maxy - miny, 0.0)
    cells_per_deg = METERS_PER_DEGREE / resolution_m
    x_cells = math.ceil(dx * cells_per_deg)
    y_cells = math.ceil(dy * cells_per_deg)
    return x_cells, y_cells


def estimate_window_bytes(
    bounds: tuple[float, float, float, float],
    *,
    n_datasets: int = N_DATASETS,
    bytes_per_cell: int = BYTES_PER_CELL,
) -> int:
    """Full-bbox window working set: x_cells * y_cells * bytes_per_cell * n_datasets."""
    x_cells, y_cells = _cell_counts(bounds)
    return x_cells * y_cells * bytes_per_cell * n_datasets


def estimate_tile_bytes(
    bounds: tuple[float, float, float, float],
    tile_size_deg: float = 0.5,
    *,
    n_datasets: int = N_DATASETS,
    bytes_per_cell: int = BYTES_PER_CELL,
) -> int:
    """Bounded per-tile working set for the tiled analysis path (reference figure)."""
    minx, miny, maxx, maxy = bounds
    tx = min(max(maxx - minx, 0.0), tile_size_deg)
    ty = min(max(maxy - miny, 0.0), tile_size_deg)
    x_cells, y_cells = _cell_counts((minx, miny, minx + tx, miny + ty))
    return x_cells * y_cells * bytes_per_cell * n_datasets


def classify_footprint(est_bytes: int, budget_bytes: int, near_fraction: float) -> str:
    """Classify into 'within' | 'near' | 'beyond'.

    beyond: est_bytes > budget_bytes
    near:   est_bytes >= near_fraction * budget_bytes
    within: otherwise
    """
    if est_bytes > budget_bytes:
        return "beyond"
    if est_bytes >= near_fraction * budget_bytes:
        return "near"
    return "within"
