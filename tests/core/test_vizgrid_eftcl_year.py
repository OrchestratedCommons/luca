# SPDX-License-Identifier: Apache-2.0
"""eftcl per-cell loss year: carried by the one oracle, gated to positive states, wire unchanged."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest

from app.config import AppConfig
from app.core import vizgrid
from app.core import vizgrid_cellstate as cs
from app.core import vizgrid_coarse as vc
from app.core import vizgrid_coarse_store
from app.core import vizgrid_selection as vs
from app.core.vizgrid_store import CHUNK, NATIVE_FILL

ED = "f" * 16
SEL = vs.Selection(frozenset(), 0, 0, ef_tcl_codes=frozenset(range(6, 21)))
EX = SimpleNamespace(mask=lambda f, R, C: np.ones((CHUNK, CHUNK), dtype=bool))



def _plain_cfg():
    from app.config import DatasetConfig, OutputConfig, VizConfig
    return AppConfig(
        datasets=DatasetConfig(root="/x/src", uris={}, cache_dir="/x/cache"),
        output=OutputConfig(duckdb_path="/x/r.duckdb"),
        viz=VizConfig(tier_factors=[1, 8]),
    )


def _native():
    v = np.full((CHUNK, CHUNK), NATIVE_FILL["eftcl"], dtype=np.uint8)
    v[0, 0] = 10
    v[0, 1] = 3      # outside the selected range
    v[0, 2] = 20
    v[1, 0] = 0      # calculated, no loss
    return v


def _tile(factor=8):
    layout = vc.lane_layout("eftcl", tcl_last_code=25)
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.int64)
    lanes[..., 0] = factor * factor
    lanes[0, 0, 1] = (1 << 9) | (1 << 14)   # codes 10 and 15
    lanes[0, 1, 1] = 1 << 2                 # code 3: unselected
    lanes[0, 2, 1] = 1 << 19                # code 20
    return vc.CoarseTile(factor, 0, 0, lanes, layout)


def _patch(monkeypatch, *, native=None, tile=None, failed=False):
    monkeypatch.setattr(cs, "_read_native_window_j", lambda *a, **k: native)
    monkeypatch.setattr(vizgrid_coarse_store, "read_coarse", lambda *a, **k: tile)
    prov = SimpleNamespace(failed_cells=lambda: np.full((CHUNK, CHUNK), failed))
    monkeypatch.setattr(cs, "check_provenance", lambda *a, **k: prov)


def test_native_year_per_pixel(monkeypatch):
    _patch(monkeypatch, native=_native())
    st = cs.cell_state(_plain_cfg(), "eftcl", ED, 1, 0, 0, SEL, EX)
    y = st.year_codes
    assert y.dtype == np.uint8 and y.shape == (CHUNK, CHUNK)
    assert (y[0, 0], y[0, 1], y[0, 2], y[1, 0]) == (10, 0, 20, 0)
    assert int(np.count_nonzero(y)) == 2


def test_coarse_latest_selected_year(monkeypatch):
    _patch(monkeypatch, tile=_tile())
    st = cs.cell_state(_plain_cfg(), "eftcl", ED, 8, 0, 0, SEL, EX)
    y = st.year_codes
    assert (y[0, 0], y[0, 1], y[0, 2]) == (15, 0, 20)
    sel2 = vs.Selection(frozenset(), 0, 0, ef_tcl_codes=frozenset(range(6, 13)))
    assert cs.cell_state(_plain_cfg(), "eftcl", ED, 8, 0, 0, sel2, EX).year_codes[0, 0] == 10


def test_empty_selection_all_zero(monkeypatch):
    _patch(monkeypatch, native=_native())
    empty = vs.Selection(frozenset(), 0, 0)
    assert not cs.cell_state(_plain_cfg(), "eftcl", ED, 1, 0, 0, empty, EX).year_codes.any()
    _patch(monkeypatch, tile=_tile())
    assert not cs.cell_state(_plain_cfg(), "eftcl", ED, 8, 0, 0, empty, EX).year_codes.any()


def test_provenance_failed_chunk_all_zero(monkeypatch):
    _patch(monkeypatch, tile=_tile(), failed=True)
    st = cs.cell_state(_plain_cfg(), "eftcl", ED, 8, 0, 0, SEL, EX)
    assert st.provenance_failed and not st.year_codes.any()


def test_year_nonzero_only_where_wire_is_positive(monkeypatch):
    _patch(monkeypatch, tile=_tile())
    st = cs.cell_state(_plain_cfg(), "eftcl", ED, 8, 0, 0, SEL, EX)
    state = vizgrid.decode_wire(st.wire, 8).state
    assert np.array_equal(st.year_codes != 0, (state >= 3) & (state <= 5) & (st.year_codes != 0))
    assert not st.year_codes[(state < 3) | (state > 5)].any()


def test_other_layers_carry_no_year(monkeypatch):
    v = np.zeros((CHUNK, CHUNK), dtype=np.uint8)
    _patch(monkeypatch, native=v)
    assert cs.cell_state(_plain_cfg(), "sbtn", ED, 1, 0, 0, SEL, EX).year_codes is None


def test_wire_unchanged_by_year_carrier(monkeypatch):
    _patch(monkeypatch, native=_native())
    st = cs.cell_state(_plain_cfg(), "eftcl", ED, 1, 0, 0, SEL, EX)
    pos, _ = vs.evaluate_native("eftcl", _native(), SEL)
    calc = _native() != NATIVE_FILL["eftcl"]
    state = np.zeros((CHUNK, CHUNK), dtype=np.int64)
    state[pos] = int(vizgrid.CellState.POSITIVE_3)
    state[calc & ~pos] = int(vizgrid.CellState.NEUTRAL)
    state[~calc] = int(vizgrid.CellState.PARTIAL)
    base = vizgrid.encode_wire(state, np.zeros_like(pos), np.zeros_like(state), 1)
    assert np.array_equal(st.wire, base)
    assert not (st.wire.astype(np.int64) >> 11).any()


def test_eftcl_latest_code_native_and_tile_agree_on_bit_rule():
    assert vs.eftcl_latest_code(np.array([[10, 3, 255, 0]], dtype=np.uint8), SEL).tolist() == [[10, 0, 0, 0]]
