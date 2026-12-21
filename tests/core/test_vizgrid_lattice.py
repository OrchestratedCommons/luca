# SPDX-License-Identifier: Apache-2.0

"""The global lattice and the footprint B.

Pure geometry: no store, no config, no I/O.
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from shapely.geometry import Polygon, box

from app import tier_contract as tc
from app.config import GRID_GCD_MODULUS
from app.core import vizgrid

PITCH = tc.LATTICE_PITCH_DEG


def _lon_edge(k: int) -> float:
    return -180.0 + k * PITCH


def _lat_edge(k: int) -> float:
    return 90.0 - k * PITCH


def test_lattice_is_global() -> None:
    # The lattice shape is DERIVED from the one pitch and fixed to the expected numbers.
    assert tc.LATTICE_ROWS == 1_800_000
    assert tc.LATTICE_COLS == 3_600_000
    assert math.gcd(tc.LATTICE_COLS, tc.LATTICE_ROWS) == GRID_GCD_MODULUS
    assert PITCH == pytest.approx(0.0001, abs=1e-12)

    # Three synthetic Locations in three synthetic Lists sharing one f64 cell: the cell's
    # bounds depend on (f, R, C) only.
    R, C = 1562, 1234
    west, south, east, north = tc.cell_bounds(64, R, C)
    geoms = [
        Polygon([(-172.1020, 79.9975), (-172.1015, 79.9975), (-172.1017, 79.9985)]),
        Polygon([(-172.1013, 79.9980), (-172.1008, 79.9980), (-172.1010, 79.9990)]),
        Polygon([(-172.1005, 79.9985), (-172.1000, 79.9985), (-172.1002, 79.9995)]),
    ]
    seen = []
    for geom in geoms:
        win = vizgrid.footprint(geom)
        r0, c0, r1, c1 = tc.cell_range(win, 64)
        assert (r0, c0, r1, c1) == (R, C, R + 1, C + 1)
        seen.append(tc.cell_bounds(64, r0, c0))
    assert seen[0] == seen[1] == seen[2] == (west, south, east, north)

    # An f64 cell's edges are bitwise equal to the outer edges of its 8 x 8 f8 cells.
    assert tc.cell_bounds(8, R * 8, C * 8)[0] == west          # west  (leftmost f8 column)
    assert tc.cell_bounds(8, R * 8, C * 8 + 7)[2] == east      # east  (rightmost f8 column)
    assert tc.cell_bounds(8, R * 8, C * 8)[3] == north         # north (topmost f8 row)
    assert tc.cell_bounds(8, R * 8 + 7, C * 8)[1] == south     # south (bottom f8 row)

    # Snap out to whole native px; a bound within 1e-6 px of an edge snaps to that edge.
    win = tc.native_window_for_bounds(
        _lon_edge(10) + 1e-9, _lat_edge(20) - 1e-9, _lon_edge(11) - 1e-9, _lat_edge(19) + 1e-9
    )
    assert (win.row0, win.col0, win.row1, win.col1) == (18, 10, 21, 11)
    snapped = tc.native_window_for_bounds(
        _lon_edge(10) + 1e-12, _lat_edge(20) - 1e-12, _lon_edge(11) - 1e-12, _lat_edge(19) + 1e-12
    )
    assert (snapped.row0, snapped.col0, snapped.row1, snapped.col1) == (19, 10, 20, 11)

    # A point bbox gives one px.
    point = tc.native_window_for_bounds(
        _lon_edge(10) + 1e-9, _lat_edge(20) - 1e-9, _lon_edge(10) + 1e-9, _lat_edge(20) - 1e-9
    )
    assert (point.row0, point.col0, point.row1, point.col1) == (20, 10, 21, 11)

    # Bounds beyond +-180 / +-90 clamp to the lattice.
    clamped = tc.native_window_for_bounds(-200.0, -100.0, 200.0, 100.0)
    assert (clamped.row0, clamped.col0, clamped.row1, clamped.col1) == (
        0,
        0,
        tc.LATTICE_ROWS,
        tc.LATTICE_COLS,
    )

    # snap_window rounds out to whole factor cells.
    s = tc.snap_window(tc.NativeWindow(1, 2, 100, 200), 64)
    assert (s.row0, s.col0, s.row1, s.col1) == (0, 0, 128, 256)
    assert tc.snap_window(tc.NativeWindow(0, 0, 64, 64), 64) == tc.NativeWindow(0, 0, 64, 64)


def test_lattice_without_vizgrid_import() -> None:
    """The lattice math answers in a FRESH interpreter that never imports `app.core.vizgrid`.

    PEP 562 `__getattr__` answers only attribute access on the module object, so a bare global read
    inside `native_window_for_bounds` / `cell_bounds` would raise NameError in a process that had not
    from-imported all three names. The subprocess is the fresh interpreter; the assertions repeat this
    process's values, so a silent divergence fails too.
    """
    script = textwrap.dedent(
        """
        import sys
        assert "app.core.vizgrid" not in sys.modules, "this check must not import vizgrid"
        from app import tier_contract as tc
        assert "app.core.vizgrid" not in sys.modules, "importing tier_contract must not import vizgrid"
        win = tc.native_window_for_bounds(0.0, 0.0, 1.0, 1.0)
        print(win.row0, win.col0, win.row1, win.col1)
        print(tc.LATTICE_ROWS, tc.LATTICE_COLS)
        print(tc.cell_bounds(64, 0, 0))
        print(tc.snap_window(win, 64))
        """
    )
    root = Path(__file__).resolve().parents[2]
    proc = subprocess.run(
        [sys.executable, "-c", script], cwd=str(root), capture_output=True, text=True, timeout=180
    )
    assert proc.returncode == 0, f"fresh-interpreter lattice read failed:\n{proc.stderr}"
    expected = tc.native_window_for_bounds(0.0, 0.0, 1.0, 1.0)
    lines = proc.stdout.strip().splitlines()
    assert lines[0] == f"{expected.row0} {expected.col0} {expected.row1} {expected.col1}"
    assert lines[1] == f"{tc.LATTICE_ROWS} {tc.LATTICE_COLS}"
    assert lines[2] == str(tc.cell_bounds(64, 0, 0))
    assert lines[3] == str(tc.snap_window(expected, 64))


def test_footprint_snaps_bbox_window() -> None:
    geom = Polygon([(-170.03, 70.01), (-169.97, 70.01), (-170.0, 70.06)])
    b = vizgrid.footprint(geom)
    bbox_win = tc.native_window_for_bounds(*geom.bounds)
    assert b == tc.snap_window(bbox_win, tc.FOOTPRINT_SNAP_FACTOR)

    # B is the union of whole f64 cells and contains every f8/f16/f64 cell meeting the bbox.
    assert b.row0 % 64 == 0 and b.col0 % 64 == 0 and b.row1 % 64 == 0 and b.col1 % 64 == 0
    for f in (8, 16, 64):
        r0, c0, r1, c1 = tc.cell_range(bbox_win, f)
        assert b.row0 <= r0 * f and b.col0 <= c0 * f
        assert b.row1 >= r1 * f and b.col1 >= c1 * f

    # B meets exactly the 512-chunks the bbox meets (64 divides 512).
    assert vizgrid.chunks_meeting(b) == vizgrid.chunks_meeting(bbox_win)
    assert vizgrid.chunks_meeting(b) == sorted(vizgrid.chunks_meeting(b))

    # GeoJSON text and a shapely geometry give the same window.
    assert vizgrid.footprint(json.dumps(geom.__geo_interface__)) == b
    # A geometry fully inside one f64 cell snaps out to that whole cell.
    tiny = box(-170.0, 70.0, -169.9999, 70.0001)
    tb = vizgrid.footprint(tiny)
    r0, c0, r1, c1 = tc.cell_range(tc.native_window_for_bounds(*tiny.bounds), 64)
    assert (tb.row0, tb.col0, tb.row1, tb.col1) == (r0 * 64, c0 * 64, r1 * 64, c1 * 64)
