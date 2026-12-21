# SPDX-License-Identifier: Apache-2.0
"""The exact share per summary cell: carried by the one oracle beside the wire, gated to positive states.

A summary square is sized from this share; the three-step density state stays on the wire unchanged and is what
the client falls back to wherever the share is 0 (not known).
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from app.config import AppConfig
from app.core import vizgrid
from app.core import vizgrid_cellstate as cs
from app.core import vizgrid_coarse as vc
from app.core import vizgrid_coarse_store
from app.core import vizgrid_selection as vs
from app.core.vizgrid_store import CHUNK

ED = "f" * 16
F = 8
EX = SimpleNamespace(mask=lambda f, R, C: np.ones((CHUNK, CHUNK), dtype=bool))
EF_SEL = vs.Selection(frozenset(), 0, 0, ef_tcl_codes=frozenset(range(6, 26)))


def _cfg():
    from app.config import DatasetConfig, OutputConfig, VizConfig
    return AppConfig(
        datasets=DatasetConfig(root="/x/src", uris={}, cache_dir="/x/cache"),
        output=OutputConfig(duckdb_path="/x/r.duckdb"),
        viz=VizConfig(tier_factors=[1, F]),
    )


def _patch(monkeypatch, *, tile=None, native=None, failed=False):
    monkeypatch.setattr(cs, "_read_native_window_j", lambda *a, **k: native)
    monkeypatch.setattr(vizgrid_coarse_store, "read_coarse", lambda *a, **k: tile)
    prov = SimpleNamespace(failed_cells=lambda: np.full((CHUNK, CHUNK), failed))
    monkeypatch.setattr(cs, "check_provenance", lambda *a, **k: prov)


def _eftcl_tile():
    layout = vc.lane_layout("eftcl", tcl_last_code=25)
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.int64)
    lanes[..., 0] = F * F                                   # 64 calculated pixels per cell
    ymask, n = layout.names.index("ymask"), (lambda y: layout.names.index(f"n_{y}"))
    lanes[0, 0, ymask] = (1 << 9) | (1 << 22)               # 2010 widespread, 2023 a speck
    lanes[0, 0, n(2010)] = 48
    lanes[0, 0, n(2023)] = 1
    lanes[0, 1, ymask] = 1 << 2                             # 2003 only: outside the selection
    lanes[0, 1, n(2003)] = 30
    lanes[0, 2, ymask] = 1 << 23                            # 2024 only, a quarter of the cell
    lanes[0, 2, n(2024)] = 16
    return vc.CoarseTile(F, 0, 0, lanes, layout)


def test_share_code_rounds_up_and_never_hides_a_present_share():
    counts = np.array([0, 1, 32, 64, 70, 5])
    cov = np.array([64, 64, 64, 64, 64, 0])
    assert list(vs.share_code(counts, cov)) == [0, 4, 128, 255, 255, 0]
    # one pixel of a 512 x 512 cell is still a share, not zero
    assert int(vs.share_code(np.array([1]), np.array([512 * 512]))[0]) == 1


def test_eftcl_coarse_share_and_per_year_shares(monkeypatch):
    _patch(monkeypatch, tile=_eftcl_tile())
    st = cs.cell_state(_cfg(), "eftcl", ED, F, 0, 0, EF_SEL, EX)
    assert st.share.dtype == np.uint8 and st.share.shape == (CHUNK, CHUNK)
    assert st.share_years == tuple(range(2006, 2026))
    assert st.year_shares.shape == (CHUNK, CHUNK, 20)
    i10, i23, i24 = (st.share_years.index(y) for y in (2010, 2023, 2024))
    # widespread old loss with a speck of recent loss: 49 of 64 pixels in all
    assert int(st.share[0, 0]) == -(-(255 * 49) // 64)
    assert int(st.year_shares[0, 0, i10]) == -(-(255 * 48) // 64)
    assert int(st.year_shares[0, 0, i23]) == 4              # 1 of 64, rounded up, never 0
    assert int(np.count_nonzero(st.year_shares[0, 0])) == 2
    # loss only in an unselected year: the cell is not positive, so it carries no share at all
    assert int(st.share[0, 1]) == 0 and not st.year_shares[0, 1].any()
    # moderate recent loss: a quarter of the cell
    assert int(st.share[0, 2]) == 64 and int(st.year_shares[0, 2, i24]) == 64
    # the u16 wire itself is unchanged by the share: state band 3 for 49/64, band 2 for 16/64
    dec = vizgrid.decode_wire(st.wire, F)
    assert (int(dec.state[0, 0]), int(dec.state[0, 2])) == (5, 4)


def test_share_is_gated_to_positive_states(monkeypatch):
    _patch(monkeypatch, tile=_eftcl_tile(), failed=True)     # provenance failed: every cell is served gray
    st = cs.cell_state(_cfg(), "eftcl", ED, F, 0, 0, EF_SEL, EX)
    assert not st.share.any() and not st.year_shares.any()


def test_sbtn_share_and_native_has_none(monkeypatch):
    layout = vc.lane_layout("sbtn")
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.int64)
    lanes[..., 0] = F * F
    lanes[3, 3, layout.names.index("n")] = 8
    _patch(monkeypatch, tile=vc.CoarseTile(F, 0, 0, lanes, layout))
    st = cs.cell_state(_cfg(), "sbtn", ED, F, 0, 0, vs.Selection(frozenset(), 0, 0), EX)
    assert int(st.share[3, 3]) == 32 and int(np.count_nonzero(st.share)) == 1
    assert st.year_shares is None and st.share_years == ()


def test_inexact_density_serves_no_share(monkeypatch):
    # TCL with only some pre-2020 years selected: the stored lanes cannot count them, so no share is claimed.
    layout = vc.lane_layout("tcl", tcl_last_code=25)
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.int64)
    lanes[..., 0] = F * F
    lanes[0, 0, layout.names.index("ymask")] = 1 << 9
    lanes[0, 0, layout.names.index("n_pre2020")] = 20
    _patch(monkeypatch, tile=vc.CoarseTile(F, 0, 0, lanes, layout))
    sel = vs.Selection(frozenset({10, 11}), 0, 0)
    st = cs.cell_state(_cfg(), "tcl", ED, F, 0, 0, sel, EX)
    assert st.density_exact is False
    assert st.share is None
    assert int(vizgrid.decode_wire(st.wire, F).state[0, 0]) == 5   # still drawn, full size (unchanged)
