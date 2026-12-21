# SPDX-License-Identifier: Apache-2.0
"""eftcl selection: its own year codes, exact density, the tcl result unchanged."""
from __future__ import annotations

import numpy as np

from app.core import vizgrid  # noqa: F401  (import order: vizgrid first)
from app.core import vizgrid_coarse as vc
from app.core import vizgrid_selection as vs


def _tile(layer: str, codes_per_cell: dict[tuple[int, int], int]):
    layout = vc.lane_layout(layer, tcl_last_code=25)
    lanes = np.zeros((2, 2, len(layout.names)), dtype=np.int64)
    for (r, c), code in codes_per_cell.items():
        lanes[r, c, 0] = 10
        lanes[r, c, 1] = 1 << (code - 1)
        name = f"n_{2000 + code}" if f"n_{2000 + code}" in layout.names else "n_pre2020"
        lanes[r, c, layout.names.index(name)] = 4
    return vc.CoarseTile(1, 0, 0, lanes, layout)


def _sel(**kw):
    return vs.Selection(frozenset(), 0, 0, **kw)


def test_eftcl_selected_codes_exact_counts():
    tile = _tile("eftcl", {(0, 0): 10, (0, 1): 3})
    sel = _sel(ef_tcl_codes=frozenset(range(6, 26)))
    ev = vs.evaluate_lanes("eftcl", tile, sel)
    assert ev.positive.tolist() == [[True, False], [False, False]]
    assert int(ev.band[0, 0]) == 2  # 4 of 10 px: 10n >= cov and 5n <= 2cov
    assert ev.density_exact is True


def test_eftcl_native_positive():
    v = np.array([[10, 3, 255]], dtype=np.uint8)
    pos, hi = vs.evaluate_native("eftcl", v, _sel(ef_tcl_codes=frozenset(range(6, 26))))
    assert pos.tolist() == [[True, False, False]] and hi is None


def test_empty_ef_codes_select_nothing():
    v = np.array([[10]], dtype=np.uint8)
    assert not vs.evaluate_native("eftcl", v, _sel())[0].any()


def test_tcl_result_unchanged_by_ef_codes():
    tile = _tile("tcl", {(0, 0): 22})
    base = vs.Selection(frozenset({22}), 0, 0)
    withef = vs.Selection(frozenset({22}), 0, 0, ef_tcl_codes=frozenset({1, 2}))
    a, b = vs.evaluate_lanes("tcl", tile, base), vs.evaluate_lanes("tcl", tile, withef)
    assert a.positive.tolist() == b.positive.tolist() == [[True, False], [False, False]]
    assert a.band.tolist() == b.band.tolist()
