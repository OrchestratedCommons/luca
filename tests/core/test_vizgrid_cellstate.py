# SPDX-License-Identifier: Apache-2.0

"""The store-side states of the one cell oracle.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid
from app.results import schema

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"
LAYERS = ("tcl", "alerts", "sbtn", "jrc")

_CHUNK_CACHE: dict = {}


@pytest.fixture(autouse=True)
def _clear_chunk_cache():
    _CHUNK_CACHE.clear()
    yield
    _CHUNK_CACHE.clear()


def _cfg(tmp_path: Path, *, tier_factors=(1, 8, 16, 64)) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "src"),
            uris={
                "tcl_year": "tcl.zarr",
                "int_dist": "alerts.zarr",
                "sbtn_area": "sbtn.zarr",
                "jrc_area": "jrc.zarr",
            },
            cache_dir=str(tmp_path / "cache"),
        ),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(tier_factors=list(tier_factors)),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 512, ncols: int = 512) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((nrows, ncols), dtype="float32"))},
        coords={"y": y, "x": x},
    )


def _alert_source(nrows: int = 512, ncols: int = 512) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _sources() -> dict:
    return {
        TCL_KEY: _band_source(),
        ALERTS_KEY: _alert_source(),
        SBTN_KEY: _band_source(),
        JRC_KEY: _band_source(),
    }


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> None:
    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)


def _day(year: int, month: int, day: int) -> int:
    return (date(year, month, day) - EPOCH).days


def _geom_native(row0: int, row1: int, col0: int, col1: int) -> str:
    west = -180.0 + col0 * PITCH
    east = -180.0 + col1 * PITCH
    north = 90.0 - row0 * PITCH
    south = 90.0 - row1 * PITCH
    return (
        '{"type":"Polygon","coordinates":[['
        f"[{west},{south}],[{east},{south}],[{east},{north}],[{west},{north}],[{west},{south}]"
        "]]}"
    )


def _seed_db(tmp_path: Path, rows: list[tuple[str, int, str | None]]) -> str:
    path = str(tmp_path / "results.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        for list_id, loc_id, geom in rows:
            con.execute(
                "INSERT INTO post2020_results "
                "(list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [list_id, loc_id, 0, "n", "ok", geom],
            )
    finally:
        con.close()
    return path


def _cells_meeting(win: tc.NativeWindow, factor: int) -> list[tuple[int, int]]:
    r0, c0, r1, c1 = tc.cell_range(win, factor)
    return [(R, C) for R in range(r0, r1) for C in range(c0, c1)]


def _chunk_wire(cfg, layer: str, edition: str, factor: int, R: int, C: int, sel, extents, *, rehash=False):
    # the selection is part of the key; a missed clear cannot return a stale word.
    key = (layer, edition, factor, R, C, rehash, extents.windows, sel)
    if key not in _CHUNK_CACHE:
        _CHUNK_CACHE[key] = vizgrid.cell_state(
            cfg, layer, edition, factor, R, C, sel, extents, rehash=rehash
        ).wire
    return _CHUNK_CACHE[key]


def _word(cfg, layer: str, edition: str, factor: int, gr: int, gc: int, sel, extents, *, rehash=False) -> int:
    wire = _chunk_wire(
        cfg, layer, edition, factor, gr // vizgrid.CHUNK, gc // vizgrid.CHUNK, sel, extents,
        rehash=rehash,
    )
    return int(wire[gr % vizgrid.CHUNK, gc % vizgrid.CHUNK])


def _decode(word: int, factor: int) -> vizgrid.DecodedWire:
    return vizgrid.decode_wire(np.array([[word]], dtype=np.uint16), factor)


def _selection() -> vizgrid.Selection:
    return vizgrid.default_selection(2025, _day(2026, 10, 8))


def _set_half(bd: np.ndarray, factor: int, R: int, C: int) -> None:
    """Half of the cell's native px calculated 0, half unencodable (255 -> store fill)."""
    r0, c0 = R * factor, C * factor
    half = factor // 2
    bd[r0 : r0 + half, c0 : c0 + factor] = 0.0
    bd[r0 + half : r0 + factor, c0 : c0 + factor] = 255.0


# ── calculated-state tagging ──────────────────────────────────────────────────────────────────────────────


def test_before_and_after_tag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 256, 0, 256))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    b = ex.windows[0]
    empty = vizgrid.Extents((), ())
    sel = _selection()

    # Before L is calculated: every cell meeting B is state 1, coverage 0, drawn GRAY.
    for layer in LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        for factor in (8, 16, 64):
            for gr, gc in _cells_meeting(b, factor):
                decoded = _decode(_word(cfg, layer, edition, factor, gr, gc, sel, ex), factor)
                assert decoded.state[0, 0] == int(vizgrid.CellState.PARTIAL)
                assert decoded.coverage[0, 0] == 0
                assert decoded.drawn[0, 0] == int(vizgrid.Drawn.GRAY)
                empty_decoded = _decode(_word(cfg, layer, edition, factor, gr, gc, sel, empty), factor)
                assert empty_decoded.state[0, 0] == int(vizgrid.CellState.ABSENT)

    # Tag L: every layer, every enabled tier over B.
    for layer in LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        result = vizgrid.ensure_tiers(cfg, layer, edition, b)
        assert result[1].outcome in ("stored", "already_stored"), (layer, result[1].outcome)
    _CHUNK_CACHE.clear()

    for layer in LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        for factor in (8, 16, 64):
            for gr, gc in _cells_meeting(b, factor):
                decoded = _decode(_word(cfg, layer, edition, factor, gr, gc, sel, ex), factor)
                assert decoded.state[0, 0] in (2, 3, 4, 5), (layer, factor, gr, gc, int(decoded.state[0, 0]))
                assert decoded.drawn[0, 0] in (
                    int(vizgrid.Drawn.NEUTRAL),
                    int(vizgrid.Drawn.POSITIVE),
                )
    con.close()


# ── shared coarse chunks ──────────────────────────────────────────────────────────────────────────────────


def test_gray_flip_neutral(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    bd = sources[TCL_KEY]["band_data"].values
    x_cells = {8: (1, 1), 16: (2, 2), 64: (1, 1)}
    y_cells = {8: (20, 20), 16: (12, 4), 64: (3, 3)}
    for factor, (R, C) in list(x_cells.items()) + list(y_cells.items()):
        _set_half(bd, factor, R, C)

    db = _seed_db(
        tmp_path,
        [
            ("synthetic_L_fixture", 1, _geom_native(0, 256, 0, 256)),
            ("synthetic_M_fixture", 2, _geom_native(0, 128, 0, 128)),
        ],
    )
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    b = ex.windows[0]
    m_b = vizgrid.extents(con, "synthetic_M_fixture").windows[0]
    sel = _selection()
    edition = vizgrid.current_edition(cfg, "tcl")

    vizgrid.ensure_tiers(cfg, "tcl", edition, b)
    for factor, (R, C) in x_cells.items():
        decoded = _decode(_word(cfg, "tcl", edition, factor, R, C, sel, ex), factor)
        assert decoded.state[0, 0] == int(vizgrid.CellState.PARTIAL), (factor, int(decoded.state[0, 0]))
        assert decoded.coverage[0, 0] == 50, (factor, int(decoded.coverage[0, 0]))

    # The neighbour M (another List) is tagged with one positive pixel under X. L's own footprint is
    # NOT re-tagged: the flip must come from the shared coarse chunk's re-aggregation alone.
    for factor, (R, C) in x_cells.items():
        half = factor // 2
        bd[R * factor + half, C * factor] = 21.0
    _CHUNK_CACHE.clear()
    vizgrid.ensure_tiers(cfg, "tcl", edition, m_b)
    for factor, (R, C) in x_cells.items():
        decoded = _decode(_word(cfg, "tcl", edition, factor, R, C, sel, ex), factor)
        assert decoded.state[0, 0] in (3, 4, 5), (factor, int(decoded.state[0, 0]))

    # The rest of Y is calculated as zeros: Y is neutral at coverage 100, X stays positive.
    for factor, (R, C) in y_cells.items():
        bd[R * factor : (R + 1) * factor, C * factor : (C + 1) * factor] = 0.0
    _CHUNK_CACHE.clear()
    vizgrid.ensure_tiers(cfg, "tcl", edition, b)
    for factor, (R, C) in y_cells.items():
        decoded = _decode(_word(cfg, "tcl", edition, factor, R, C, sel, ex), factor)
        assert decoded.state[0, 0] == int(vizgrid.CellState.NEUTRAL), (factor, int(decoded.state[0, 0]))
        assert decoded.coverage[0, 0] == 100
    for factor, (R, C) in x_cells.items():
        decoded = _decode(_word(cfg, "tcl", edition, factor, R, C, sel, ex), factor)
        assert decoded.state[0, 0] in (3, 4, 5)
    con.close()


# ── partial-coverage cells ────────────────────────────────────────────────────────────────────────────────


def test_factor_320_rim_gray(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, tier_factors=(1, 8, 16, 64, 320))
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 128, 0, 128))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    b = ex.windows[0]
    assert b == tc.NativeWindow(0, 0, 128, 128)
    sel = _selection()
    edition = vizgrid.current_edition(cfg, "tcl")
    vizgrid.ensure_tiers(cfg, "tcl", edition, b)

    # f320 cell (0, 0) partly meets B: state 1 with the coverage of its cov (>= 1).
    decoded = _decode(_word(cfg, "tcl", edition, 320, 0, 0, sel, ex), 320)
    assert decoded.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    assert decoded.coverage[0, 0] >= 1
    # f320 cell (1, 0) is wholly outside B and every extent: state 0.
    decoded2 = _decode(_word(cfg, "tcl", edition, 320, 1, 0, sel, ex), 320)
    assert decoded2.state[0, 0] == int(vizgrid.CellState.ABSENT)
    con.close()


# ── layers with different extents ─────────────────────────────────────────────────────────────────────────


def test_outside_extents_per_layer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 128, 0, 128))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    sel = _selection()

    # TCL is tagged over a larger window than L's extent; Alerts is not tagged at all.
    tcl_edition = vizgrid.current_edition(cfg, "tcl")
    alerts_edition = vizgrid.current_edition(cfg, "alerts")
    vizgrid.ensure_tiers(cfg, "tcl", tcl_edition, tc.NativeWindow(0, 0, 256, 256))

    # A cell outside every extent, TCL fully calculated, Alerts uncalculated: TCL 2, Alerts 0.
    tcl_decoded = _decode(_word(cfg, "tcl", tcl_edition, 8, 20, 20, sel, ex), 8)
    alerts_decoded = _decode(_word(cfg, "alerts", alerts_edition, 8, 20, 20, sel, ex), 8)
    assert tcl_decoded.state[0, 0] == int(vizgrid.CellState.NEUTRAL)
    assert alerts_decoded.state[0, 0] == int(vizgrid.CellState.ABSENT)

    # A cell outside both: both 0.
    tcl_decoded2 = _decode(_word(cfg, "tcl", tcl_edition, 8, 60, 60, sel, ex), 8)
    alerts_decoded2 = _decode(_word(cfg, "alerts", alerts_edition, 8, 60, 60, sel, ex), 8)
    assert tcl_decoded2.state[0, 0] == int(vizgrid.CellState.ABSENT)
    assert alerts_decoded2.state[0, 0] == int(vizgrid.CellState.ABSENT)

    # With empty extents the fully-calculated TCL cell is still neutral (the extent only decides
    # the in-extent coverage-0 case), and the uncalculated Alerts cell is still absent.
    empty_tcl = _decode(
        _word(cfg, "tcl", tcl_edition, 8, 20, 20, sel, vizgrid.Extents((), ())), 8
    )
    empty_alerts = _decode(
        _word(cfg, "alerts", alerts_edition, 8, 20, 20, sel, vizgrid.Extents((), ())), 8
    )
    assert empty_tcl.state[0, 0] == int(vizgrid.CellState.NEUTRAL)
    assert empty_alerts.state[0, 0] == int(vizgrid.CellState.ABSENT)
    con.close()
