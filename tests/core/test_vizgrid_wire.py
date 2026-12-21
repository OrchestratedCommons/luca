# SPDX-License-Identifier: Apache-2.0

"""The u16 wire carries every state, unknown words draw gray, and naming/scope rules hold."""
from __future__ import annotations

import inspect
import subprocess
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
NOT_STATE_2_WORD = "nega" + "tive"
NATIVE_WORDS = {0, 1, 2, 5}

_CHUNK_CACHE: dict = {}


@pytest.fixture(autouse=True)
def _clear_chunk_cache():
    _CHUNK_CACHE.clear()
    yield
    _CHUNK_CACHE.clear()


def _cfg(tmp_path: Path) -> AppConfig:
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
        viz=VizConfig(),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((nrows, ncols), dtype="float32"))},
        coords={"y": y, "x": x},
    )


def _alert_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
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


def _fill_cell(bd: np.ndarray, factor: int, R: int, C: int, ncalc: int, value: float = 0.0) -> None:
    r0, c0 = R * factor, C * factor
    block = bd[r0 : r0 + factor, c0 : c0 + factor]
    block[:] = 255.0
    block.flat[:ncalc] = value


def _word(cfg, layer: str, edition: str, factor: int, gr: int, gc: int, sel, extents) -> int:
    # The selection is part of the key; a missed clear cannot return a stale word.
    key = (layer, edition, factor, gr // vizgrid.CHUNK, gc // vizgrid.CHUNK, extents.windows, sel)
    if key not in _CHUNK_CACHE:
        _CHUNK_CACHE[key] = vizgrid.cell_state(
            cfg, layer, edition, factor, gr // vizgrid.CHUNK, gc // vizgrid.CHUNK, sel, extents
        ).wire
    wire = _CHUNK_CACHE[key]
    return int(wire[gr % vizgrid.CHUNK, gc % vizgrid.CHUNK])


def _decode(word: int, factor: int) -> vizgrid.DecodedWire:
    return vizgrid.decode_wire(np.array([[word]], dtype=np.uint16), factor)


def _default_sel() -> vizgrid.Selection:
    return vizgrid.default_selection(2025, _day(2026, 10, 8))


# ── encoding ─────────────────────────────────────────────────────────────────────────────────────────────


def test_wire_encoding_of_emittable_sets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The per-tier emittable sets: every listed combination encodes; the rest are refused.
    state = np.array([0, 1, 2, 3, 4, 5, 6], dtype=np.int64)
    high = np.array([0, 0, 0, 1, 0, 1, 0], dtype=bool)
    cov = np.array([0, 37, 100, 1, 100, 100, 50], dtype=np.int64)
    word = vizgrid.encode_wire(state, high, cov, 64)
    assert int(word[2]) >> 4 & 0x7F == 100
    assert int(word[3]) >> 3 & 0x1 == 1
    assert int(word[5]) >> 3 & 0x1 == 1
    # Bits 11-15 are always 0.
    assert np.all((word.astype(np.int64) >> 11) == 0)
    # cov == f^2 -> bits 100 on states 2, 3, 4, 5 and 6.
    full = vizgrid.encode_wire(
        np.array([2, 3, 4, 5, 6]), np.array([0, 0, 0, 0, 0]), np.array([100] * 5), 64
    )
    assert np.all(((full.astype(np.int64) >> 4) & 0x7F) == 100)
    # A cov of 1..40 reads as bits 1.
    tiny = vizgrid.encode_wire(np.array([1, 3]), np.array([0, 0]), np.array([1, 1]), 64)
    assert np.all(((tiny.astype(np.int64) >> 4) & 0x7F) == 1)

    # Refusals: native state 2 with coverage 100, coarse state 2 with coverage 0, native state 3.
    for st, hi, cv, factor in (
        (2, False, 100, 1),
        (2, False, 0, 64),
        (3, False, 1, 1),
        (0, False, 1, 64),
        (7, False, 0, 64),
    ):
        with pytest.raises(ValueError):
            vizgrid.encode_wire(np.array([st]), np.array([hi]), np.array([cv]), factor)

    # ── the store-derived states ─────────────────────────────────────────────────────────────────────────
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    _fill_cell(tcl, 64, 0, 0, 1516)  # 37 %
    _fill_cell(tcl, 64, 1, 0, 1)  # cov 1, partial
    _fill_cell(tcl, 64, 2, 0, 1, 21.0)  # cov 1, positive
    _fill_cell(tcl, 64, 3, 0, 0)  # in-extent cov 0
    _fill_cell(tcl, 64, 4, 0, 4096)  # cov == f^2, nothing selected -> neutral
    _fill_cell(tcl, 64, 5, 0, 4096)  # cov == f^2, then a positive
    tcl[5 * 64, 0] = 21.0
    sbtn = sources[SBTN_KEY]["band_data"].values
    sbtn[0, 0] = 1.0
    jrc = sources[JRC_KEY]["band_data"].values
    jrc[0, 0] = 1.0
    alerts = sources[ALERTS_KEY]
    adates = alerts["alert_date"].values
    aconf = alerts["confidence"].values
    adates[0, 0] = _day(2026, 6, 1)
    aconf[0, 0] = 3.0
    adates[0, 1] = _day(2026, 6, 1)
    aconf[0, 1] = 4.0
    adates[64, 0] = _day(2026, 6, 1)
    aconf[64, 0] = 3.0

    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 1024, 0, 1024))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    b = ex.windows[0]
    sel = _default_sel()

    editions = {layer: vizgrid.current_edition(cfg, layer) for layer in ("tcl", "alerts", "sbtn", "jrc")}
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        result = vizgrid.ensure_tiers(cfg, layer, editions[layer], b)
        assert result[1].outcome in ("stored", "already_stored"), (layer, result[1].outcome)

    # 37 % partial.
    decoded = _decode(_word(cfg, "tcl", editions["tcl"], 64, 0, 0, sel, ex), 64)
    assert decoded.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    assert decoded.coverage[0, 0] == 37
    # cov 1 -> bits 1 on a partial cell and on a positive cell.
    partial = _decode(_word(cfg, "tcl", editions["tcl"], 64, 1, 0, sel, ex), 64)
    assert partial.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    assert partial.coverage[0, 0] == 1
    positive = _decode(_word(cfg, "tcl", editions["tcl"], 64, 2, 0, sel, ex), 64)
    assert positive.state[0, 0] in (3, 4, 5)
    assert positive.coverage[0, 0] == 1
    # in-extent cov 0 -> state 1, bits 0.
    in_extent = _decode(_word(cfg, "tcl", editions["tcl"], 64, 3, 0, sel, ex), 64)
    assert in_extent.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    assert in_extent.coverage[0, 0] == 0
    # cov == f^2 -> bits 100 on neutral and positive.
    neutral = _decode(_word(cfg, "tcl", editions["tcl"], 64, 4, 0, sel, ex), 64)
    assert neutral.state[0, 0] == int(vizgrid.CellState.NEUTRAL)
    assert neutral.coverage[0, 0] == 100
    pos_full = _decode(_word(cfg, "tcl", editions["tcl"], 64, 5, 0, sel, ex), 64)
    assert pos_full.state[0, 0] in (3, 4, 5)
    assert pos_full.coverage[0, 0] == 100

    # TCL, SBTN and JRC never set bit 3.
    for layer in ("tcl", "sbtn", "jrc"):
        w = _word(cfg, layer, editions[layer], 64, 0, 0, sel, ex)
        assert (w >> 3) & 1 == 0, layer

    # Alerts: bit 3 set under {high, highest}; under {high} still positive, bit 3 clear.
    alerts_bit = _decode(_word(cfg, "alerts", editions["alerts"], 64, 0, 0, sel, ex), 64)
    assert alerts_bit.state[0, 0] in (3, 4, 5)
    assert alerts_bit.highest[0, 0]
    high_only_sel = vizgrid.Selection(
        sel.tcl_codes, sel.alert_day_lo, sel.alert_day_hi,
        frozenset({"high"}), sel.alert_latest_day,
    )
    _CHUNK_CACHE.clear()
    high_only = _decode(
        _word(cfg, "alerts", editions["alerts"], 64, 0, 0, high_only_sel, ex), 64
    )
    assert high_only.state[0, 0] in (3, 4, 5)
    assert not high_only.highest[0, 0]

    # At native: the highest pixel is 5 with bit 3; the high pixel is 5 without it.
    native_high = _decode(
        _word(cfg, "alerts", editions["alerts"], 1, 0, 1, sel, ex), 1
    )
    assert native_high.state[0, 0] == int(vizgrid.CellState.POSITIVE_3)
    assert native_high.highest[0, 0]
    native_low = _decode(
        _word(cfg, "alerts", editions["alerts"], 1, 64, 0, sel, ex), 1
    )
    assert native_low.state[0, 0] == int(vizgrid.CellState.POSITIVE_3)
    assert not native_low.highest[0, 0]
    # Native words are only 0/1/2/5.
    assert int(native_high.state[0, 0]) in NATIVE_WORDS
    # A native fill outside an extent is 0; inside an extent it is 1 (cell (3,0) is all fill).
    fill_inside = _decode(_word(cfg, "tcl", editions["tcl"], 1, 200, 10, sel, ex), 1)
    assert fill_inside.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    fill_outside = _decode(
        _word(cfg, "tcl", editions["tcl"], 1, 200, 10, sel, vizgrid.Extents((), ())), 1
    )
    assert fill_outside.state[0, 0] == int(vizgrid.CellState.ABSENT)

    # density_exact: false for the TCL set {2005, 2021} on a positive f64 cell; true for the default.
    tcl_inexact = vizgrid.Selection(frozenset({5, 21}), sel.alert_day_lo, sel.alert_day_hi)
    _CHUNK_CACHE.clear()
    cs = vizgrid.cell_state(cfg, "tcl", editions["tcl"], 64, 0, 0, tcl_inexact, ex)
    assert cs.density_exact is False
    _CHUNK_CACHE.clear()
    cs = vizgrid.cell_state(cfg, "tcl", editions["tcl"], 64, 0, 0, sel, ex)
    assert cs.density_exact is True
    _CHUNK_CACHE.clear()
    cs = vizgrid.cell_state(cfg, "tcl", editions["tcl"], 1, 0, 0, sel, ex)
    assert cs.density_exact is True
    # A chunk with no coarse tile: density_exact is true (nothing can be qualified).
    _CHUNK_CACHE.clear()
    cs = vizgrid.cell_state(cfg, "tcl", editions["tcl"], 64, 100, 100, sel, ex)
    assert cs.density_exact is True

    # A store mismatch is state 6.
    native_chunk = vizgrid.store_dir(cfg, "tcl", editions["tcl"], 1) / "c" / "0" / "1"
    assert native_chunk.is_file()
    native_chunk.unlink()
    _CHUNK_CACHE.clear()
    mismatch = _decode(_word(cfg, "tcl", editions["tcl"], 64, 0, 8, sel, ex), 64)
    assert mismatch.state[0, 0] == int(vizgrid.CellState.RECHECKING)
    assert mismatch.drawn[0, 0] == int(vizgrid.Drawn.GRAY)
    con.close()


# ── unknown words ────────────────────────────────────────────────────────────────────────────────────────


def test_unknown_words_draw_gray() -> None:
    words = np.arange(65536, dtype=np.uint16)
    for factor in (1, 64):
        decoded = vizgrid.decode_wire(words, factor)
        known = decoded.known
        emitted = words[known].astype(np.uint16)
        round_tripped = vizgrid.encode_wire(
            decoded.state[known], decoded.highest[known], decoded.coverage[known], factor
        )
        assert np.array_equal(round_tripped, emitted), factor
        unknown = ~known
        assert np.all(decoded.drawn[unknown] == int(vizgrid.Drawn.GRAY)), factor
        assert not np.any(decoded.drawn[unknown] == int(vizgrid.Drawn.NOTHING)), factor
        assert not np.any(decoded.drawn[unknown] == int(vizgrid.Drawn.NEUTRAL)), factor

    # Named unknowns: state 7, each reserved bit, native 3/4/6, coverage > 100, neutral at 99.
    named = [
        (7, False, 0),
        (0, False, 0),
        (3, False, 0),
        (4, False, 0),
        (6, False, 0),
        (1, False, 0),
        (2, False, 99),
    ]
    for state, high, cov in named:
        word = int(state) | (int(high) << 3) | (int(cov) << 4)
        for reserved_bit in range(11, 16):
            raw = np.array([[word | (1 << reserved_bit)]], dtype=np.uint16)
            decoded = vizgrid.decode_wire(raw, 64)
            assert not decoded.known[0, 0], (state, cov, reserved_bit)
            assert decoded.drawn[0, 0] == int(vizgrid.Drawn.GRAY)
    # Native states 3/4/6 are unknown.
    for state in (3, 4, 6):
        decoded = vizgrid.decode_wire(np.array([[state]], dtype=np.uint16), 1)
        assert not decoded.known[0, 0]
        assert decoded.drawn[0, 0] == int(vizgrid.Drawn.GRAY)
    # Coverage > 100 is unknown.
    over = np.array([[2 | (101 << 4)]], dtype=np.uint16)
    assert not vizgrid.decode_wire(over, 64).known[0, 0]
    # Neutral at 99 is unknown.
    neutral_99 = np.array([[2 | (99 << 4)]], dtype=np.uint16)
    assert not vizgrid.decode_wire(neutral_99, 64).known[0, 0]


# ── scope and naming ─────────────────────────────────────────────────────────────────────────────────────


def test_map_store_name_scope(tmp_path: Path) -> None:
    # Scope: only these modules (or their split siblings) reference the map store by name; the set is exact.
    from tests.source_scan import files_matching, owner

    expected = [
        "app/api/main.py",
        "app/api/routers/maps.py",
        "app/api/routers/render.py",
        "app/api/routers/settings.py",
        "app/api/schemas.py",
        "app/config.py",
        "app/core/viz_worker.py",
        "app/core/vizgrid.py",
        "app/runtime_settings.py",
        "app/tier_contract.py",
    ]
    assert sorted({owner(rel, set(expected)) for rel in files_matching("vizgrid")}) == expected

    # Naming: no CellState/Drawn member, and no docstring of the named functions, names state 2.
    for obj in (
        vizgrid.CellState,
        vizgrid.Drawn,
        vizgrid.encode_wire,
        vizgrid.decode_wire,
        vizgrid.cell_state,
        vizgrid.read_back,
    ):
        doc = (inspect.getdoc(obj) or "").lower()
        assert NOT_STATE_2_WORD not in doc, obj
    for member in list(vizgrid.CellState) + list(vizgrid.Drawn):
        assert NOT_STATE_2_WORD not in member.name.lower()
