# SPDX-License-Identifier: Apache-2.0

"""Coarse tiers, the global lattice, and the publish vocabulary.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

import contextlib
import json
import os
import threading
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
import zarr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import (
    hydrate, vizgrid, vizgrid_coarse, vizgrid_coarse_store, vizgrid_identity, vizgrid_publish, zarr_store,
)

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"
OPT_IN = [1, 8, 16, 64, 320, 960, 4800, 14400]


class _FixedDatetime(datetime):
    """The alerts layout's last year comes from the clock, so the test pins it."""

    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 6, 1, tzinfo=tz)


# ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────


def _cfg(tmp_path: Path, *, tier_factors=None) -> AppConfig:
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
        viz=VizConfig(
            tier_factors=list(tier_factors) if tier_factors is not None else [1, 8, 16, 64],
        ),
    )


def _coords(row_offset: int, nrows: int, col_offset: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (row_offset + np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (col_offset + np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(row_offset: int, nrows: int, ncols: int, col_offset: int = 0) -> xr.Dataset:
    y, x = _coords(row_offset, nrows, col_offset, ncols)
    data = np.zeros((nrows, ncols), dtype="float32")
    return xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})


def _alert_source(row_offset: int, nrows: int, ncols: int, col_offset: int = 0) -> xr.Dataset:
    y, x = _coords(row_offset, nrows, col_offset, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict):
    calls: list[str] = []

    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        calls.append(ds_key)
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if isinstance(value, Exception):
            raise value
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)
    return calls


def _day(year: int, month: int, day: int) -> int:
    return (date(year, month, day) - EPOCH).days


def _set_half_cell(bd: np.ndarray, row_offset: int, col_offset: int, factor: int, R: int, C: int) -> None:
    """Exactly half of the cell's native px calculated (0), half not calculated (255)."""
    gr0, gc0 = R * factor, C * factor
    lr0, lc0 = gr0 - row_offset, gc0 - col_offset
    half = factor // 2
    bd[lr0 : lr0 + half, lc0 : lc0 + factor] = 0.0
    bd[lr0 + half : lr0 + factor, lc0 : lc0 + factor] = 255.0


# The four half-calculated cells (one per tested factor), all inside the 700 x 700 source.
_HALF_CELLS = {8: (14, 10), 16: (7, 20), 64: (2, 3), 320: (1, 1)}
_TESTED_FACTORS = (8, 16, 64, 320)
_ROW_OFFSET = 3  # not divisible by any tested factor: 3 % f != 0 for every f


def _sources() -> dict:
    tcl = _band_source(_ROW_OFFSET, 700, 700)
    tcl_values = tcl["band_data"].values
    tcl_values[:] = 0.0
    for factor, (R, C) in _HALF_CELLS.items():
        _set_half_cell(tcl_values, _ROW_OFFSET, 0, factor, R, C)
    # A TCL positive and an Alerts positive at the same global (r, c), and the other codes.
    tcl_values[100 - _ROW_OFFSET, 100] = 21.0
    tcl_values[100 - _ROW_OFFSET, 101] = 25.0
    tcl_values[50 - _ROW_OFFSET, 50] = 5.0
    tcl_values[50 - _ROW_OFFSET, 51] = 19.0
    tcl_values[200 - _ROW_OFFSET, 200] = 20.0
    tcl_values[200 - _ROW_OFFSET, 201] = 26.0   # code > T: not representable
    tcl_values[192 - _ROW_OFFSET, 192] = 21.0
    tcl_values[640 - _ROW_OFFSET, 640] = 21.0

    alerts = _alert_source(0, 700, 700)
    adates = alerts["alert_date"].values
    aconf = alerts["confidence"].values
    adates[:] = 0
    aconf[:] = 0.0
    adates[100, 100] = _day(2020, 6, 15)
    aconf[100, 100] = 3.0
    adates[100, 101] = _day(2021, 1, 10)
    aconf[100, 101] = 4.0
    adates[50, 50] = _day(2019, 3, 1)
    aconf[50, 50] = 2.0
    adates[200, 200] = _day(2027, 1, 1)   # after 31 Dec Y_last: not representable
    aconf[200, 200] = 3.0
    adates[192, 192] = _day(2020, 6, 15)
    aconf[192, 192] = 3.0
    adates[640, 640] = _day(2020, 6, 15)
    aconf[640, 640] = 3.0

    sbtn = _band_source(_ROW_OFFSET, 700, 700)
    sbtn["band_data"].values[100 - _ROW_OFFSET, 100] = 1.0
    sbtn["band_data"].values[50 - _ROW_OFFSET, 50] = 1.0
    jrc = _band_source(_ROW_OFFSET, 700, 700)
    jrc["band_data"].values[100 - _ROW_OFFSET, 100] = 1.0
    jrc["band_data"].values[200 - _ROW_OFFSET, 200] = 1.0
    return {TCL_KEY: tcl, ALERTS_KEY: alerts, SBTN_KEY: sbtn, JRC_KEY: jrc}


def _seed_all(cfg: AppConfig, win: tc.NativeWindow) -> None:
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        edition = vizgrid.current_edition(cfg, layer)
        assert vizgrid.ensure_native(cfg, layer, edition, win).outcome == "stored"


def _layout(cfg: AppConfig, layer: str, edition: str, factor: int):
    store = vizgrid.store_dir(cfg, layer, edition, factor)
    return vizgrid.layout_from_attrs(vizgrid._read_store_attrs(store))


def _brute(layer: str, layout, native: np.ndarray, r0: int, c0: int, factor: int, cells) -> dict:
    """An independent per-cell oracle over the encoded native array."""
    result = {}
    for (R, C) in cells:
        block = native[R * factor - r0 : (R + 1) * factor - r0, C * factor - c0 : (C + 1) * factor - c0]
        v = block.astype(np.int64)
        lanes = {name: 0 for name in layout.names}
        if layer == "tcl":
            last = layout.tcl_last_code
            calculated = v != 255
            representable = calculated & (v <= last)
            lanes["cov"] = int(representable.sum())
            for code in range(1, last + 1):
                if bool((representable & (v == code)).any()):
                    lanes["ymask"] |= 1 << (code - 1)
            lanes["n_pre2020"] = int((representable & (v >= 1) & (v <= 19)).sum())
            for code in range(20, last + 1):
                lanes[f"n_{2000 + code}"] = int((representable & (v == code)).sum())
        elif layer == "alerts":
            last_year = layout.horizon[1]
            max_day = _day(last_year, 12, 31)
            calculated = v != 0xFFFF
            klass = (v >> 14) & 3
            day = v & 0x3FFF
            representable = calculated & (day <= max_day)
            lanes["cov"] = int(representable.sum())
            for rr, cc in np.argwhere(representable & (klass >= 1) & (day >= 1)):
                stamp = EPOCH + timedelta(days=int(day[rr, cc]))
                k = 12 * (stamp.year - 2015) + stamp.month - 1
                name = f"m_{vizgrid.ALERT_CLASSES[int(klass[rr, cc]) - 1]}_{k // 32}"
                lanes[name] |= 1 << (k % 32)
            for rr, cc in np.argwhere(representable & (klass >= 2) & (day >= 1)):
                stamp = EPOCH + timedelta(days=int(day[rr, cc]))
                name = f"n_{stamp.year}"
                lanes[name] = lanes.get(name, 0) + 1
        else:
            calculated = v != 255
            lanes["cov"] = int(calculated.sum())
            lanes["n"] = int((calculated & (v == 1)).sum())
        result[(R, C)] = np.array([lanes[name] for name in layout.names], dtype=np.int64)
    return result


# ── coarse aggregation ───────────────────────────────────────────────────────────────────────────────────────


def test_lane_round_trip_at_factor_14400(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, tier_factors=OPT_IN)
    layout = vizgrid.lane_layout("tcl", tcl_last_code=25)
    assert len(layout.names) == 9
    assert layout.names[2] == "n_pre2020"

    # 791 partials of 512^2 plus one of 4096 sum to exactly 14400^2 = 207,360,000.
    big = np.zeros(len(layout.names), dtype=np.int64)
    big[0] = 512 * 512
    big[layout.names.index("n_2025")] = 512 * 512
    tail = np.zeros(len(layout.names), dtype=np.int64)
    tail[0] = 4096
    tail[layout.names.index("n_2025")] = 4096
    combined = vizgrid.combine_partials(layout, [big] * 791 + [tail])
    assert int(combined[0]) == 207_360_000
    assert int(combined[layout.names.index("n_2025")]) == 207_360_000

    # A lane total of 2**32 is refused.
    overflow = np.zeros(len(layout.names), dtype=np.int64)
    overflow[0] = 2**32
    with pytest.raises(ValueError):
        vizgrid.combine_partials(layout, [overflow])

    # Write it to an f14400 tile and read it back exactly.
    edition = vizgrid.current_edition(cfg, "tcl")
    vizgrid._create_coarse_store(cfg, "tcl", edition, 14400, layout)
    store = vizgrid.store_dir(cfg, "tcl", edition, 14400)
    array = zarr.open_array(str(store), mode="r")
    assert array.shape == (tc.LATTICE_ROWS // 14400, tc.LATTICE_COLS // 14400, 9)
    assert tuple(array.chunks) == (512, 512, 9)
    assert array.dtype == np.dtype("uint32")
    assert int(array.fill_value) == 0

    lanes = np.zeros((512, 512, 9), dtype=np.uint32)
    lanes[0, 0, 0] = 207_360_000
    lanes[0, 0, layout.names.index("n_2025")] = 207_360_000
    tile = vizgrid.CoarseTile(14400, 0, 0, lanes, layout)
    outcome = vizgrid.write_coarse_chunk(
        cfg, "tcl", edition, 14400, 0, 0, tile, {}, epoch=vizgrid.current_epoch("tcl", edition)
    )
    assert outcome == "stored"
    back = vizgrid.read_coarse(cfg, "tcl", edition, 14400, 0, 0)
    assert back is not None
    assert int(back.lanes[0, 0, 0]) == 207_360_000
    assert int(back.lanes[0, 0, layout.names.index("n_2025")]) == 207_360_000


# ── the global lattice ───────────────────────────────────────────────────────────────────────────────────────


def test_aggregation_global(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vizgrid_coarse, "datetime", _FixedDatetime)  # pin Y_last to 2026
    cfg = _cfg(tmp_path, tier_factors=OPT_IN)
    sources = _sources()
    calls = _inject(monkeypatch, sources)
    win = tc.NativeWindow(0, 0, 700, 700)
    _seed_all(cfg, win)

    calls.clear()
    first_pass: dict = {}
    for factor in _TESTED_FACTORS:
        for layer in ("tcl", "alerts", "sbtn", "jrc"):
            edition = vizgrid.current_edition(cfg, layer)
            result = vizgrid.ensure_coarse(cfg, layer, edition, win, factor)
            first_pass[(layer, factor)] = result
            assert result.outcome == "stored", (layer, factor, result)
    assert calls == [], "ensure_coarse must never open the source"

    # The seeded positives (global row, col), and per factor the point where a window-LOCAL block
    # scheme would land in a different cell than the global lattice: the TCL source starts at global
    # row 3, the Alerts source at row 0, so (r - 3) // f != r // f is the discriminating phase.
    seeded_points = [(50, 50), (100, 100), (192, 192), (200, 200), (640, 640)]
    aligned = {8: (50, 50), 16: (50, 50), 64: (192, 192), 320: (640, 640)}
    for factor, (r, c) in aligned.items():
        assert (r - _ROW_OFFSET) // factor != r // factor, (factor, r)

    for factor in _TESTED_FACTORS:
        R0, C0, R1, C1 = tc.cell_range(win, factor)
        cells = {(R, C) for R in range(R0, min(R1, R0 + 4)) for C in range(C0, min(C1, C0 + 4))}
        # the seeded positives are OUTSIDE the first 4 x 4 cells at f8/f16/f64, so brute force
        # must cover the cells that actually hold them, not only the low corner.
        cells |= {(r // factor, c // factor) for r, c in seeded_points}
        cells = sorted(cells)
        for layer in ("tcl", "alerts", "sbtn", "jrc"):
            edition = vizgrid.current_edition(cfg, layer)
            native = vizgrid.read_native(cfg, layer, edition, win)
            layout = _layout(cfg, layer, edition, factor)
            expected = _brute(layer, layout, native, win.row0, win.col0, factor, cells)
            chunk_r, chunk_c = cells[0][0] // vizgrid.CHUNK, cells[0][1] // vizgrid.CHUNK
            tile = vizgrid.read_coarse(cfg, layer, edition, factor, chunk_r, chunk_c)
            for cell in cells:
                got = tile.lanes[cell[0] % vizgrid.CHUNK, cell[1] % vizgrid.CHUNK].astype(np.int64)
                assert np.array_equal(got, expected[cell]), (layer, factor, cell, got, expected[cell])

    # A TCL positive and an Alerts positive at the same global (r, c) set the SAME global cell
    # (r // f, c // f) - and not the cell a window-local scheme would have chosen.
    tcl_sel = vizgrid.Selection(frozenset(range(1, 26)), 0, 0)
    alerts_sel = vizgrid.Selection(
        frozenset(), _day(2015, 1, 1), _day(2026, 12, 31),
        frozenset(vizgrid.ALERT_CLASSES),
    )
    for factor, (r, c) in aligned.items():
        cell = (r // factor, c // factor)
        local = (cell[0] % vizgrid.CHUNK, cell[1] % vizgrid.CHUNK)
        chunk = (cell[0] // vizgrid.CHUNK, cell[1] // vizgrid.CHUNK)
        tcl_tile = vizgrid.read_coarse(
            cfg, "tcl", vizgrid.current_edition(cfg, "tcl"), factor, *chunk
        )
        alerts_tile = vizgrid.read_coarse(
            cfg, "alerts", vizgrid.current_edition(cfg, "alerts"), factor, *chunk
        )
        tcl_eval = vizgrid.evaluate_lanes("tcl", tcl_tile, tcl_sel)
        alerts_eval = vizgrid.evaluate_lanes("alerts", alerts_tile, alerts_sel)
        assert bool(tcl_eval.positive[local]), (factor, cell, "tcl positive not on the global cell")
        assert bool(alerts_eval.positive[local]), (factor, cell, "alerts positive not on the global cell")

    # The half-calculated cells carry cov = f^2 / 2.
    for factor, (R, C) in _HALF_CELLS.items():
        edition = vizgrid.current_edition(cfg, "tcl")
        tile = vizgrid.read_coarse(cfg, "tcl", edition, factor, R // vizgrid.CHUNK, C // vizgrid.CHUNK)
        cov = int(tile.lanes[R % vizgrid.CHUNK, C % vizgrid.CHUNK, 0])
        assert cov == factor * factor // 2, (factor, cov)

    # A TCL code > T and an alert day after 31 Dec Y_last are excluded from cov and counted.
    for layer in ("tcl", "alerts"):
        assert first_pass[(layer, 8)].unrepresentable_px >= 1, layer

    # The store opens with plain zarr.open_array with the stated shape, chunks, dtype, fill, codec and attrs.
    edition = vizgrid.current_edition(cfg, "tcl")
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    array = zarr.open_array(str(store), mode="r")
    assert array.shape == (tc.LATTICE_ROWS // 8, tc.LATTICE_COLS // 8, 9)
    assert tuple(array.chunks) == (512, 512, 9)
    assert array.dtype == np.dtype("uint32")
    assert int(array.fill_value) == 0
    meta = json.loads((store / "zarr.json").read_text(encoding="utf-8"))
    codecs = {c["name"]: c.get("configuration") or {} for c in meta["codecs"]}
    assert codecs["zstd"]["level"] == 3 and codecs["zstd"]["checksum"] is True
    attrs = meta["attributes"]
    assert attrs["layer"] == "tcl" and attrs["factor"] == 8
    assert attrs["lanes"] == list(vizgrid.lane_layout("tcl", tcl_last_code=25).names)
    assert attrs["tcl_last_code"] == 25 and attrs["horizon"] is None


# ── publish vocabulary ───────────────────────────────────────────────────────────────────────────────────────

def test_outcome_stored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "stored"
    assert result.chunks_published == 1
    assert result.cells_reaggregated >= 1
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    assert vizgrid._coarse_chunk_path(store, 0, 0).is_file()
    assert vizgrid._sidecar_path(store, 0, 0).is_file()


def test_outcome_already_stored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    before = vizgrid._coarse_chunk_path(store, 0, 0).stat()
    again = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert again.outcome == "already_stored"
    assert again.chunks_published == 0
    after = vizgrid._coarse_chunk_path(store, 0, 0).stat()
    assert (before.st_ino, before.st_mtime_ns) == (after.st_ino, after.st_mtime_ns), "no file written"

    # the native store exists but no native chunk lies under the range -> already_stored, no write.
    far = tc.NativeWindow(200_000, 200_000, 200_064, 200_064)
    empty = vizgrid.ensure_coarse(cfg, "tcl", edition, far, 8)
    assert empty.outcome == "already_stored"
    assert empty.chunks_published == 0


def test_outcome_no_native(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    win = tc.NativeWindow(0, 0, 64, 64)
    result = vizgrid.ensure_coarse(cfg, "tcl", "0" * 16, win, 8)
    assert result.outcome == "no_native"
    assert not (Path(cfg.datasets.cache_dir) / "vizgrid").exists()


def test_outcome_store_mismatch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    meta = json.loads((store / "zarr.json").read_text(encoding="utf-8"))
    meta["attributes"]["factor"] = 16
    (store / "zarr.json").write_text(json.dumps(meta), encoding="utf-8")
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "store_mismatch"


def test_outcome_not_stored_epoch_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8, epoch=-1)
    assert result.outcome == "not_stored_epoch_changed"
    assert result.chunks_published == 0


def test_outcome_not_stored_disk_reserve(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    monkeypatch.setattr(zarr_store, "_low_disk", lambda *a, **k: True)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "not_stored_disk_reserve"
    assert result.chunks_published == 0
    assert not (vizgrid.store_dir(cfg, "tcl", edition, 8) / "c").exists()


def test_outcome_not_stored_chunk_unreadable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    chunk = vizgrid._coarse_chunk_path(store, 0, 0)
    chunk.write_bytes(b"this is not a coarse chunk")
    before = chunk.read_bytes()
    # Force a change: a native chunk vanishes, so its cells must be re-aggregated (and the tile read).
    native_chunk = vizgrid.store_dir(cfg, "tcl", edition, 1) / "c" / "0" / "0"
    native_chunk.unlink()
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "not_stored_chunk_unreadable"
    assert chunk.read_bytes() == before, "an undecodable chunk is left byte-identical"
    # with the sidecar lost as well, the two sidecar paths agree - the undecodable chunk is STILL
    # left byte-identical, not overwritten by the rebuild-from-zero branch.
    vizgrid._sidecar_path(store, 0, 0).unlink()
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "not_stored_chunk_unreadable"
    assert chunk.read_bytes() == before, "the rebuild-from-zero branch never overwrites it either"


def test_outcome_not_stored_write_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 64, 64)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    target = str(vizgrid._coarse_chunk_path(store, 0, 0))
    sidecar = str(vizgrid._sidecar_path(store, 0, 0))
    real_replace = os.replace

    def _fail_chunk(src, dst, *args, **kwargs):
        if str(dst) == target:
            raise OSError("drvfs said no")
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", _fail_chunk)
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    monkeypatch.setattr(os, "replace", real_replace)
    assert result.outcome == "not_stored_write_failed"
    assert not Path(target).exists()
    assert not Path(sidecar).exists(), "a chunk-replace failure leaves both files unchanged"

    # a SIDECAR-replace failure leaves the NEW chunk with the STALE (absent) sidecar.
    def _fail_sidecar(src, dst, *args, **kwargs):
        if str(dst) == sidecar:
            raise OSError("drvfs said no")
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", _fail_sidecar)
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    monkeypatch.setattr(os, "replace", real_replace)
    assert result.outcome == "not_stored_write_failed"
    assert Path(target).is_file(), "the chunk replace already happened"
    assert not Path(sidecar).exists(), "the sidecar replace did not"
    # With the sidecar absent, the check reports the missing sidecar (all cells fail), not a mismatch.
    provenance = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert provenance.status == "sidecar_missing"


def test_publish_order_and_locks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, tier_factors=OPT_IN)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 300, 300)
    _seed_all(cfg, win)
    edition = vizgrid.current_edition(cfg, "tcl")

    # Each publish is one os.replace of the chunk followed by one of its sidecar.
    real_replace = os.replace
    order: list[str] = []

    def _recording_replace(src, dst, *args, **kwargs):
        order.append(str(dst))
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", _recording_replace)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    monkeypatch.setattr(os, "replace", real_replace)
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    chunk_path = str(vizgrid._coarse_chunk_path(store, 0, 0))
    sidecar_path = str(vizgrid._sidecar_path(store, 0, 0))
    assert order.count(chunk_path) == 1, "exactly one chunk os.replace"
    assert order.count(sidecar_path) == 1, "exactly one sidecar os.replace"
    assert order.index(chunk_path) < order.index(sidecar_path), "chunk first, then sidecar"

    # Two threads creating one coarse store leave one store both can publish into.
    cfg2 = _cfg(tmp_path / "conc", tier_factors=OPT_IN)
    _inject(monkeypatch, _sources())
    win2 = tc.NativeWindow(0, 0, 700, 700)
    _seed_all(cfg2, win2)
    edition2 = vizgrid.current_edition(cfg2, "tcl")
    barrier = threading.Barrier(2)
    errors: list[BaseException] = []
    outcomes: list[str] = []

    def _worker(window: tc.NativeWindow) -> None:
        try:
            barrier.wait(5)
            outcomes.append(vizgrid.ensure_coarse(cfg2, "tcl", edition2, window, 8).outcome)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    left = tc.NativeWindow(0, 0, 200, 700)
    right = tc.NativeWindow(200, 0, 500, 700)
    threads = [threading.Thread(target=_worker, args=(w,)) for w in (left, right)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)
    assert not any(thread.is_alive() for thread in threads), "a publisher thread did not finish"
    assert errors == []
    assert len(outcomes) == 2 and set(outcomes) <= {"stored", "already_stored"}, outcomes
    stores = list((Path(cfg2.datasets.cache_dir) / "vizgrid" / "v1" / "tcl").iterdir())
    editions = [p for p in stores if p.name != ".locks"]
    assert len(editions) == 1, "exactly one edition directory"
    # one INTACT f8 store, not a torn double-creation: valid zarr.json with the expected attrs.
    f8_store = editions[0] / "f8"
    meta = json.loads((f8_store / "zarr.json").read_text(encoding="utf-8"))
    assert meta["attributes"]["factor"] == 8 and meta["attributes"]["layer"] == "tcl"
    assert meta["attributes"]["edition"] == edition2
    array = zarr.open_array(str(f8_store), mode="r")
    assert tuple(array.chunks) == (vizgrid.CHUNK, vizgrid.CHUNK, 9)
    assert vizgrid.check_provenance(cfg2, "tcl", edition2, 8, 0, 0).status == "ok"

    # Coarse slots are taken factor ascending, then (R, C), and no native slot is held.
    cfg3 = _cfg(tmp_path / "order", tier_factors=OPT_IN)
    _inject(monkeypatch, _sources())
    win3 = tc.NativeWindow(0, 0, 700, 700)
    _seed_all(cfg3, win3)
    edition3 = vizgrid.current_edition(cfg3, "tcl")
    calls: list[tuple[int, int, int]] = []
    real_write = vizgrid.write_coarse_chunk

    def _recording_write(cfg_, layer, edition_, factor, R, C, tile, sidecar, *, epoch):
        calls.append((factor, R, C))
        return real_write(cfg_, layer, edition_, factor, R, C, tile, sidecar, epoch=epoch)

    real_slot = vizgrid.publish_slot
    held: list[tuple[int, int, int]] = []
    violations: list[tuple[tuple[int, int, int], tuple[int, int, int]]] = []

    @contextlib.contextmanager
    def _recording_slot(cfg_, layer_, edition_, factor_, R_, C_):
        # the claim is about LOCKS, so track the slot stack itself.
        if factor_ > 1 and any(item[0] == 1 for item in held):
            violations.append(((factor_, R_, C_), next(i for i in held if i[0] == 1)))
        held.append((factor_, R_, C_))
        try:
            with real_slot(cfg_, layer_, edition_, factor_, R_, C_):
                yield
        finally:
            held.pop()

    monkeypatch.setattr(vizgrid_coarse_store, "write_coarse_chunk", _recording_write)
    monkeypatch.setattr(vizgrid_publish, "publish_slot", _recording_slot)
    # the native store is already seeded, so the native outcome is `already_stored` unless a fill
    # pixel in the fixture data forces a re-copy; both are the "native is ready" outcome.
    assert vizgrid.ensure_tiers(cfg3, "tcl", edition3, win3)[1].outcome in {"stored", "already_stored"}
    monkeypatch.setattr(vizgrid_publish, "publish_slot", real_slot)
    monkeypatch.setattr(vizgrid_coarse_store, "write_coarse_chunk", real_write)
    assert violations == [], "no native (f1) slot is held while a coarse slot is taken"
    assert held == [], "every publish slot was released"
    factors = [c[0] for c in calls]
    assert factors == sorted(factors), "factors ascending"
    for factor in sorted(set(factors)):
        subset = [(R, C) for (f, R, C) in calls if f == factor]
        assert subset == sorted(subset), f"chunks ascending within f{factor}"
    # ensure_tiers runs ensure_native to completion first, then the coarse factors.
    assert factors[0] == 8


class _CountingChunks(dict):
    """A native-chunk map that counts full scans (iteration) and membership probes."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scans = 0
        self.probes = 0

    def __iter__(self):
        self.scans += 1
        return super().__iter__()

    def __contains__(self, key):
        self.probes += 1
        return super().__contains__(key)


def test_per_cell_work_bounded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # the per-cell lookup computes the cell's own native keys and probes them; it never scans the
    # whole native map. At f14400 a cell spans ceil(14400 / 512) = 29 native chunk rows and columns.
    factor = 14400
    span = -(-factor // vizgrid.CHUNK)
    present = _CountingChunks()
    for r in range(500):
        for c in range(500):
            present[(r + 1000, c + 1000)] = Path("/nope")
    present[(0, 0)] = Path("/nope")
    found = vizgrid._native_chunks_under_cell(present, (0, 0), factor)
    assert found == [(0, 0)]
    assert present.scans == 0, "the per-cell lookup never scans the whole native map"
    assert present.probes <= span * span, (present.probes, span * span)

    # A pass walks the native store once, not once per cell.
    cfg = _cfg(tmp_path, tier_factors=OPT_IN)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome == "stored"
    walks: list[int] = []
    real_list = vizgrid._list_native_chunks

    def _counting_list(store):
        walks.append(1)
        return real_list(store)

    monkeypatch.setattr(vizgrid_identity, "_list_native_chunks", _counting_list)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    monkeypatch.setattr(vizgrid_identity, "_list_native_chunks", real_list)
    assert len(walks) == 1, "one native-store walk per pass"


def test_invalid_factor_layer_edition_raises(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    win = tc.NativeWindow(0, 0, 8, 8)
    with pytest.raises(ValueError):
        vizgrid.ensure_coarse(cfg, "tcl", "0" * 16, win, 1)
    with pytest.raises(ValueError):
        vizgrid.read_coarse(cfg, "tcl", "0" * 16, 1, 0, 0)
    with pytest.raises(ValueError):
        vizgrid.evaluate_chunk(
            cfg, "tcl", "0" * 16, 1, 0, 0, vizgrid.default_selection(2025, 100)
        )
    with pytest.raises(ValueError):
        vizgrid.ensure_coarse(cfg, "tcl", "0" * 16, win, 7)
    with pytest.raises(ValueError):
        vizgrid.ensure_coarse(cfg, "nope", "0" * 16, win, 8)
    with pytest.raises(ValueError):
        vizgrid.ensure_coarse(cfg, "tcl", "../x", win, 8)
    assert not (Path(cfg.datasets.cache_dir) / "vizgrid").exists()
