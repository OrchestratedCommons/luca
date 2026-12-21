# SPDX-License-Identifier: Apache-2.0

"""The cells route: raster decode, admission by cell budget and draw floor, and the last-data-included date."""

from __future__ import annotations

import base64
from pathlib import Path

import numpy as np
import pytest

from app.core import vizgrid

from tests.vizgrid_routes_support import (  # noqa: F401
    ALERTS_KEY,
    LIST_ID,
    TCL_KEY,
    _ZSTD,
    _all_editions,
    _bbox,
    _cells,
    _cfg,
    _clear_module_state,
    _client,
    _cover,
    _day,
    _db,
    _decode_chunk,
    _extents,
    _fill_cell,
    _geom_native,
    _inject,
    _layer,
    _seed_tiers,
    _single_process,
    _sources,
    _word,
)


# ── the route's raster carries exactly the oracle's words ─────────────────────────────────────────────────


def test_route_decode(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    _fill_cell(tcl, 64, 0, 0, 1516)  # 37 % of the f64 cell, no loss
    _fill_cell(tcl, 64, 1, 0, 1)  # < 1 % of the f64 cell
    _fill_cell(tcl, 64, 3, 0, 0)  # in-extent coverage 0
    tcl[8 * 64, 0] = 21.0  # a positive in the second native chunk's area (for the store-mismatch case)
    alerts = sources[ALERTS_KEY]
    alerts["alert_date"].values[0, 0] = _day(2026, 6, 1)
    alerts["confidence"].values[0, 0] = 4.0  # highest
    editions = _all_editions(cfg)
    geom = _geom_native(0, 1024, 0, 64)
    db = _db(tmp_path, [{"list_id": LIST_ID, "locations": [(1, geom)]}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts"):
        _seed_tiers(cfg, layer, win, editions)
    ex = _extents(db)
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        status, payload = _cells(client, LIST_ID, bbox, factor=64, zoom=12)
        assert status == 200 and payload["state"] == "served"
        # 37 % partial: state 1, bits 4-10 = 37.
        assert _word(payload, "tcl", 0, 0, 64) == int(vizgrid.CellState.PARTIAL)
        assert _cover(payload, "tcl", 0, 0) == 37
        # < 1 %: bits 1.
        assert _word(payload, "tcl", 1, 0, 64) == int(vizgrid.CellState.PARTIAL)
        assert _cover(payload, "tcl", 1, 0) == 1
        # in-extent coverage 0: state 1, bits 0.
        assert _word(payload, "tcl", 3, 0, 64) == int(vizgrid.CellState.PARTIAL)
        assert _cover(payload, "tcl", 3, 0) == 0
        # the highest-confidence alert carries bit 3.
        chunk = _layer(payload, "alerts")["chunks"][0]
        decoded = _decode_chunk(chunk)
        assert int(decoded.state[0, 0]) in (3, 4, 5) and bool(decoded.highest[0, 0])
        # the raster equals `cell_state(...).wire` over the window, word for word.
        chunk = _layer(payload, "tcl")["chunks"][0]
        states = vizgrid.cell_state(cfg, "tcl", editions["tcl"], 64, chunk["R"], chunk["C"], sel, ex)
        expected = states.wire[
            chunk["row0"] - chunk["R"] * vizgrid.CHUNK : chunk["row0"] - chunk["R"] * vizgrid.CHUNK + chunk["h"],
            chunk["col0"] - chunk["C"] * vizgrid.CHUNK : chunk["col0"] - chunk["C"] * vizgrid.CHUNK + chunk["w"],
        ]
        raw = _ZSTD.decompress(base64.b64decode(chunk["raster"]))
        assert np.array_equal(np.frombuffer(raw, dtype="<u2"), expected.reshape(-1))

        # a native chunk replaced after the store was built reads 6 over its own cells only.
        native_chunk = vizgrid.store_dir(cfg, "tcl", editions["tcl"], 1) / "c" / "1" / "0"
        assert native_chunk.is_file()
        native_chunk.write_bytes(b"replaced native bytes")
        status, mismatched = _cells(client, LIST_ID, bbox, factor=64, zoom=12)
        assert status == 200
        assert _word(mismatched, "tcl", 8, 0, 64) == int(vizgrid.CellState.RECHECKING)
        assert _word(mismatched, "tcl", 0, 0, 64) == int(vizgrid.CellState.PARTIAL)

        # at native the wire carries only 0/1/2/5.
        status, native = _cells(client, LIST_ID, bbox, factor=1, zoom=16)
        assert status == 200 and native["state"] == "served"
        for layer_id in ("tcl", "alerts"):
            for chunk in _layer(native, layer_id)["chunks"]:
                decoded = _decode_chunk(chunk)
                assert set(np.unique(decoded.state)).issubset({0, 1, 2, 5})


# ── admission ─────────────────────────────────────────────────────────────────────────────────────────────


def test_admission_steps_coarser_never_refuses_coarsest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Admission steps coarser, never refuses the coarsest tier, never blanks an extent cell.

    The draw floor's arithmetic is stated where it is asserted: `footprint.RESOLUTION_M` is 11.132 m, so at
    zoom 8 (611.5 m per CSS px) an f64 cell is 1.165 px — under the 2 px floor — and no coarser default tier
    exists. At zoom 12 an f16 cell is 4.66 px, so f16/f32/f64 are all candidates.
    """
    cfg = _cfg(tmp_path, tier_factors=(1, 8, 16, 32, 64))
    sources = _sources(nrows=256, ncols=256)
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[:, :] = 21.0  # a dense, fully calculated area
    editions = _all_editions(cfg)
    geom = _geom_native(0, 256, 0, 256)
    db = _db(tmp_path, [{"list_id": LIST_ID, "locations": [(1, geom)]}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, win, editions)
    ex = _extents(db)
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        # (a) a dense area with a small cap: substituted at the FINEST fitting coarser factor.
        cfg.analysis.grid_max_cells = 100
        cfg.analysis.zoom_adaptive.enabled = False
        status, payload = _cells(client, LIST_ID, bbox, factor=16, zoom=12)
        assert status == 200
        assert payload["state"] == "substituted"
        assert payload["requested_factor"] == 16 and payload["served_factor"] == 32
        assert payload["max_cells"] == 100
        cfg.analysis.grid_max_cells = 40_000
        cfg.analysis.zoom_adaptive.enabled = True

        # (b) the coarsest enabled factor is served even above the cap.
        cfg.analysis.grid_max_cells = 10
        cfg.analysis.zoom_adaptive.enabled = False
        status, payload = _cells(client, LIST_ID, bbox, factor=16, zoom=12)
        assert status == 200
        assert payload["state"] == "substituted" and payload["served_factor"] == 64
        cfg.analysis.grid_max_cells = 40_000
        cfg.analysis.zoom_adaptive.enabled = True

        # (c) a factor whose cells are under the 2 CSS px floor, with no coarser tier: below_draw_floor.
        status, payload = _cells(client, LIST_ID, bbox, factor=64, zoom=8)
        assert status == 200
        assert payload["state"] == "below_draw_floor"
        assert payload["served_factor"] is None and payload["layers"] == []

        # (d) every cell meeting a viewed Location's B decodes != 0 in a served response.
        status, payload = _cells(client, LIST_ID, bbox, factor=16, zoom=12)
        assert status == 200 and payload["state"] == "served"
        for layer_id in ("tcl", "alerts", "sbtn", "jrc"):
            for chunk in _layer(payload, layer_id)["chunks"]:
                decoded = _decode_chunk(chunk)
                mask = ex.mask(16, chunk["R"], chunk["C"])[
                    chunk["row0"] - chunk["R"] * vizgrid.CHUNK :
                    chunk["row0"] - chunk["R"] * vizgrid.CHUNK + chunk["h"],
                    chunk["col0"] - chunk["C"] * vizgrid.CHUNK :
                    chunk["col0"] - chunk["C"] * vizgrid.CHUNK + chunk["w"],
                ]
                assert bool(mask.any())
                assert np.all(decoded.state[mask] != 0)


# ── "Last data included" and density exactness ────────────────────────────────────────────────────────────


def test_last_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    alerts = sources[ALERTS_KEY]
    alerts["alert_date"].values[0, 0] = _day(2026, 3, 14)
    alerts["confidence"].values[0, 0] = 3.0
    alerts["alert_date"].values[0, 1] = _day(2026, 3, 20)
    alerts["confidence"].values[0, 1] = 3.0
    sources[TCL_KEY]["band_data"].values[0, 0] = 5.0  # a 2005 loss pixel
    editions = _all_editions(cfg)
    geom = _geom_native(0, 64, 0, 64)
    db = _db(tmp_path, [{"list_id": LIST_ID, "alerts_window": ("2026-01-01", "2026-10-08")}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts"):
        _seed_tiers(cfg, layer, win, editions)
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        # Range 2026-01-10 .. 2026-03-14: the cell is positive (band 3 -> state 5), D = the range end.
        status, payload = _cells(
            client, LIST_ID, bbox, factor=64, zoom=12,
            alert_start="2026-01-10", alert_end="2026-03-14",
        )
        assert status == 200
        alerts_layer = _layer(payload, "alerts")
        assert alerts_layer["density_exact"] is False
        assert alerts_layer["last_data_included"] == "2026-03-14"
        assert _word(payload, "alerts", 0, 0, 64) == int(vizgrid.CellState.POSITIVE_3)
        # at native only the 2026-03-14 pixel is positive.
        status, native = _cells(
            client, LIST_ID, bbox, factor=1, zoom=16,
            alert_start="2026-01-10", alert_end="2026-03-14",
        )
        assert status == 200
        assert _word(native, "alerts", 0, 0, 1) == int(vizgrid.CellState.POSITIVE_3)
        assert _word(native, "alerts", 0, 1, 1) == int(vizgrid.CellState.NEUTRAL)

        # Range 2026-01-10 .. 2026-03-13: neutral at native and at f64.
        status, payload = _cells(
            client, LIST_ID, bbox, factor=64, zoom=12,
            alert_start="2026-01-10", alert_end="2026-03-13",
        )
        assert status == 200
        assert _word(payload, "alerts", 0, 0, 64) == int(vizgrid.CellState.NEUTRAL)
        status, native = _cells(
            client, LIST_ID, bbox, factor=1, zoom=16,
            alert_start="2026-01-10", alert_end="2026-03-13",
        )
        assert status == 200
        assert _word(native, "alerts", 0, 0, 1) == int(vizgrid.CellState.NEUTRAL)
        assert _word(native, "alerts", 0, 1, 1) == int(vizgrid.CellState.NEUTRAL)

        # Whole-year range: exact density, D = the edition's latest date (the List's window end).
        status, payload = _cells(
            client, LIST_ID, bbox, factor=64, zoom=12,
            alert_start="2026-01-01", alert_end="2026-12-31",
        )
        assert status == 200
        alerts_layer = _layer(payload, "alerts")
        assert alerts_layer["density_exact"] is True
        assert alerts_layer["last_data_included"] == "2026-10-08"

        # A TCL set with some but not all pre-2020 years is not exact.
        status, payload = _cells(client, LIST_ID, bbox, tcl_years=[2005, 2021])
        assert status == 200
        assert _layer(payload, "tcl")["density_exact"] is False
        assert _word(payload, "tcl", 0, 0, 16) in (3, 4, 5)
