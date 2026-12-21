# SPDX-License-Identifier: Apache-2.0

"""The native store on the global lattice: encoding, publish, read-back and refusals.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
import zarr
from shapely.geometry import Polygon

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid, vizgrid_publish, zarr_store

PITCH = tc.LATTICE_PITCH_DEG
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"


# ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────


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


def _coords(row_offset: int, nrows: int, col_offset: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (row_offset + np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (col_offset + np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(
    row_offset: int, nrows: int, ncols: int, col_offset: int = 0, *, value: float = 0.0
) -> xr.Dataset:
    y, x = _coords(row_offset, nrows, col_offset, ncols)
    data = np.full((nrows, ncols), value, dtype="float32")
    return xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})


def _alert_source(
    row_offset: int, nrows: int, ncols: int, col_offset: int = 0
) -> xr.Dataset:
    y, x = _coords(row_offset, nrows, col_offset, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict, state: dict | None = None):
    calls: list[str] = []
    snap = state if state is not None else {"snapshot": None}

    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        calls.append(ds_key)
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if isinstance(value, Exception):
            raise value
        if snapshot_out is not None:
            snapshot_out.append(snap["snapshot"])
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)
    return calls, snap


def _read1(cfg: AppConfig, layer: str, edition: str, r: int, c: int) -> int:
    out = vizgrid.read_native(cfg, layer, edition, tc.NativeWindow(r, c, r + 1, c + 1))
    return int(out[0, 0])


def _chunk_path(cfg: AppConfig, layer: str, edition: str, r: int, c: int) -> Path:
    store = vizgrid.store_dir(cfg, layer, edition, 1)
    return store / "c" / str(r // vizgrid.CHUNK) / str(c // vizgrid.CHUNK)


# ── native window copy ───────────────────────────────────────────────────────────────────────────────────────


def test_unclipped_copy_on_lattice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    tcl = _band_source(100_000, 40, 32)
    tcl["band_data"].values[4, 8] = 5.0      # global (100004, 8)  — in the bbox
    tcl["band_data"].values[7, 9] = 7.0      # global (100007, 9)  — in the bbox, outside the polygon
    tcl["band_data"].values[10, 20] = 9.0    # global (100010, 20) — in B's ring, outside the bbox
    alerts = _alert_source(0, 100_005, 32)
    alerts["alert_date"].values[100_004, 8] = 100
    alerts["confidence"].values[100_004, 8] = 3.0
    _inject(monkeypatch, {TCL_KEY: tcl, ALERTS_KEY: alerts})

    poly = Polygon([(-179.9992, 79.9992), (-179.9984, 79.9992), (-179.9988, 79.9996)])
    b = vizgrid.footprint(poly)
    assert (b.row0, b.col0, b.row1, b.col1) == (99_968, 0, 100_032, 64)

    tcl_edition = vizgrid.current_edition(cfg, "tcl")
    alerts_edition = vizgrid.current_edition(cfg, "alerts")
    assert vizgrid.ensure_native(cfg, "tcl", tcl_edition, b).outcome == "stored"
    assert vizgrid.ensure_native(cfg, "alerts", alerts_edition, b).outcome == "stored"

    # Both layers land on the same global pixel, so their f64 cell indices coincide.
    assert _read1(cfg, "tcl", tcl_edition, 100_004, 8) == 5
    assert _read1(cfg, "alerts", alerts_edition, 100_004, 8) == (2 << 14) | 100
    one_px = tc.NativeWindow(100_004, 8, 100_005, 9)
    assert tc.cell_range(one_px, 64) == (1562, 0, 1563, 1)

    # A positive inside the bbox but outside the polygon, and one in B's ring outside the bbox, are stored.
    assert _read1(cfg, "tcl", tcl_edition, 100_007, 9) == 7
    assert _read1(cfg, "tcl", tcl_edition, 100_010, 20) == 9
    # Pixels of the window outside the source's extent stay fill.
    assert _read1(cfg, "tcl", tcl_edition, 100_010, 40) == 255
    assert _read1(cfg, "tcl", tcl_edition, 99_970, 0) == 255


# ── value encoding ───────────────────────────────────────────────────────────────────────────────────────────


def test_encoding_and_fill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)

    # The TCL row of the table.
    tcl = _band_source(100_000, 4, 4)
    tcl["band_data"].values[:] = np.array(
        [[5.0, 254.0, 255.0, -1.0], [np.nan, 3.5, 0.0, 1.0], [0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]],
        dtype="float32",
    )
    values, unencodable = vizgrid.encode_native("tcl", tcl)
    assert values.dtype == np.uint8
    assert (int(values[0, 0]), int(values[0, 1])) == (5, 254)
    assert int(values[0, 2]) == 255 and int(values[0, 3]) == 255   # > 254 and negative are not calculable
    assert int(values[1, 0]) == 0                                   # non-finite is the source's absence value
    assert int(values[1, 1]) == 255                                 # a value the encoding cannot hold
    assert int(values[1, 2]) == 0 and int(values[1, 3]) == 1
    assert unencodable == 3

    # The Alerts row of the table.
    alerts = _alert_source(0, 4, 4)
    alerts["alert_date"].values[:] = np.array(
        [[0, 100, 16_382, 16_383], [10, 10, 10, 10], [10, 10, 10, 10], [10, 10, 10, 10]], dtype="int32"
    )
    alerts["confidence"].values[:] = np.array(
        [[0.0, 2.0, 3.0, 4.0], [1.0, 5.0, np.nan, -1.0], [3.0, 3.0, 3.0, 3.0], [3.0, 3.0, 3.0, 3.0]],
        dtype="float32",
    )
    avalues, aunencodable = vizgrid.encode_native("alerts", alerts)
    assert avalues.dtype == np.uint16
    assert [int(v) for v in avalues[0]] == [0, (1 << 14) | 100, (2 << 14) | 16_382, (3 << 14) | 16_383]
    assert int(avalues[1, 0]) == 0xFFFF    # confidence 1 is not a class
    assert int(avalues[1, 1]) == 0xFFFF    # confidence 5 is not a class
    assert int(avalues[1, 2]) == 0x0000    # non-finite -> calculated, no alert
    assert int(avalues[1, 3]) == 0xFFFF    # negative confidence
    assert aunencodable == 4   # day 16,383, confidence 1, confidence 5 and confidence -1

    # The SBTN / JRC row of the table.
    sbtn = _band_source(100_000, 3, 4)
    sbtn["band_data"].values[:] = np.array(
        [[1.0, 0.0, -3.0, np.nan], [0.5, 100.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]], dtype="float32"
    )
    svalues, sunencodable = vizgrid.encode_native("sbtn", sbtn)
    assert svalues.dtype == np.uint8
    assert [int(v) for v in svalues[0]] == [1, 0, 0, 0]
    assert [int(v) for v in svalues[1]] == [1, 1, 0, 0]
    assert sunencodable == 0

    # The store opens with plain zarr.open_array and carries the stated shape, chunks, dtype, fill,
    # codec and attrs.
    geom = Polygon([(-179.9992, 79.9992), (-179.9984, 79.9992), (-179.9988, 79.9996)])
    b = vizgrid.footprint(geom)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, b).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 1)
    arr = zarr.open_array(str(store), mode="r")
    assert arr.shape == (tc.LATTICE_ROWS, tc.LATTICE_COLS)
    assert tuple(arr.chunks) == (512, 512)
    assert arr.dtype == np.dtype("uint8")
    assert int(arr.fill_value) == 255
    meta = json.loads((store / "zarr.json").read_text(encoding="utf-8"))
    codecs = {c["name"]: c.get("configuration") or {} for c in meta["codecs"]}
    assert codecs["zstd"]["level"] == 3
    assert codecs["zstd"]["checksum"] is True
    attrs = meta["attributes"]
    for key in (
        "vizgrid_contract",
        "layer",
        "edition",
        "factor",
        "cfg_key",
        "row_offset",
        "col_offset",
        "src_rows",
        "src_cols",
        "snapshot_id",
        "encoding",
        "created_at",
    ):
        assert key in attrs, key
    assert attrs["vizgrid_contract"] == vizgrid.VIZGRID_CONTRACT
    assert attrs["layer"] == "tcl" and attrs["factor"] == 1 and attrs["cfg_key"] == "tcl_year"
    assert attrs["row_offset"] == 100_000 and attrs["src_rows"] == 40 and attrs["src_cols"] == 32

    # read_native with no store returns all fill and creates no directory.
    cache = Path(cfg.datasets.cache_dir)
    import shutil

    shutil.rmtree(cache / "vizgrid")
    fresh_edition = "0" * 16
    out = vizgrid.read_native(cfg, "jrc", fresh_edition, tc.NativeWindow(0, 0, 4, 4))
    assert out.shape == (4, 4) and out.dtype == np.uint8
    assert np.all(out == 255)
    assert not (cache / "vizgrid").exists()

    # A deleted chunk reads as fill; a chunk overwritten with garbage reads as fill and is listed
    # in `damaged`; nothing not calculated ever reads as a calculated 0.
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, b).outcome == "stored"
    chunk_file = _chunk_path(cfg, "tcl", edition, b.row0, b.col0)
    chunk_file.unlink()
    deleted = vizgrid.read_native(cfg, "tcl", edition, b)
    assert np.all(deleted == 255)

    chunk_file.write_bytes(b"this is not a zstd chunk")
    damaged: list = []
    garbage = vizgrid.read_native(cfg, "tcl", edition, b, damaged=damaged)
    assert np.all(garbage == 255)
    assert damaged == [(b.row0 // vizgrid.CHUNK, b.col0 // vizgrid.CHUNK)]

    # a store whose `zarr.json` parses (so its attrs are readable) but whose array metadata does not
    # reads as fill and never raises - what cannot be read is reported as not calculated.
    meta = json.loads((vizgrid.store_dir(cfg, "tcl", edition, 1) / "zarr.json").read_text(encoding="utf-8"))
    meta.pop("shape", None)
    (vizgrid.store_dir(cfg, "tcl", edition, 1) / "zarr.json").write_text(
        json.dumps(meta), encoding="utf-8"
    )
    corrupt = vizgrid.read_native(cfg, "tcl", edition, b)
    assert corrupt.shape == (b.row1 - b.row0, b.col1 - b.col0)
    assert np.all(corrupt == 255)
    # The full pass reports the same condition as a token instead of raising through `_window_stored`.
    result = vizgrid.ensure_native(cfg, "tcl", edition, b)
    assert result.outcome == "not_stored_chunk_unreadable"


# ── variable selection and chunk publish ─────────────────────────────────────────────────────────────────────


def test_layer_variable_chosen_by_name(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A source whose `spatial_ref` is listed BEFORE `band_data` still encodes correctly.

    The local TCL / SBTN / JRC zarrs carry BOTH data vars and their order varies between processes; taking
    the first data var decodes the scalar `spatial_ref` and `_prepare_plane` refuses it
    (`Expected exactly x/y dims after squeeze, got dims=()`). The layer's variable is therefore selected
    BY NAME (`datasets._EXPECTED_VAR`: `band_data`).
    """
    y, x = _coords(100_000, 4, 0, 4)
    rows = np.array(
        [[1.0, 2.0, 0.0, np.nan], [3.0, 4.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]],
        dtype="float32",
    )
    spatial_first = xr.Dataset(
        {
            "spatial_ref": xr.Variable((), 0, attrs={"spatial_ref": "EPSG:4326"}),
            "band_data": (("y", "x"), rows),
        },
        coords={"y": y, "x": x},
    )
    assert list(spatial_first.data_vars) == ["spatial_ref", "band_data"]

    values, unencodable = vizgrid.encode_native("tcl", spatial_first)
    assert [int(v) for v in values[0]] == [1, 2, 0, 0]
    assert [int(v) for v in values[1]] == [3, 4, 0, 0]
    assert unencodable == 0

    # The same order through the full copy path (source open -> window read -> encode -> store).
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: spatial_first})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_002, 2))
    assert result.outcome == "stored"
    assert _read1(cfg, "tcl", edition, 100_000, 0) == 1
    assert _read1(cfg, "tcl", edition, 100_001, 1) == 4


def test_publish_locks_barrier_epoch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 700, 700, value=3.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    chunk_r, chunk_c = 100_000 // vizgrid.CHUNK, 0

    # One chunk publish: read-modify-write keeps other pixels, and a lock file exists.
    first = tc.NativeWindow(100_000, 0, 100_004, 4)
    assert vizgrid.ensure_native(cfg, "tcl", edition, first).outcome == "stored"
    assert vizgrid.lock_path(cfg, "tcl", edition, 1, chunk_r, chunk_c).is_file()
    assert _read1(cfg, "tcl", edition, 100_000, 0) == 3
    second = tc.NativeWindow(100_010, 10, 100_014, 14)
    assert vizgrid.ensure_native(cfg, "tcl", edition, second).outcome == "stored"
    assert _read1(cfg, "tcl", edition, 100_000, 0) == 3
    assert _read1(cfg, "tcl", edition, 100_010, 10) == 3

    # Exactly one os.replace onto the chunk path per chunk publish.
    real_replace = os.replace
    replaced: list[str] = []

    def _counting_replace(src, dst, *args, **kwargs):
        replaced.append(str(dst))
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", _counting_replace)
    third = tc.NativeWindow(100_020, 20, 100_024, 24)
    assert vizgrid.ensure_native(cfg, "tcl", edition, third).outcome == "stored"
    monkeypatch.setattr(os, "replace", real_replace)
    chunk_target = str(_chunk_path(cfg, "tcl", edition, 100_020, 20))
    assert replaced.count(chunk_target) == 1

    # Chunks are taken in ascending (R, C).
    cfg = _cfg(tmp_path / "order")
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 700, 700, value=3.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    order: list[tuple[int, int]] = []
    real_publish = vizgrid._publish_chunk_file

    def _recording_publish(*args, **kwargs):
        order.append((args[1], args[2]))
        return real_publish(*args, **kwargs)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", _recording_publish)
    wide = tc.NativeWindow(100_000, 0, 100_600, 600)
    assert vizgrid.ensure_native(cfg, "tcl", edition, wide).outcome == "stored"
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", real_publish)
    assert order == vizgrid.chunks_meeting(wide)
    assert order == sorted(order)

    # Two threads publishing overlapping windows into one chunk lose no pixel.
    cfg = _cfg(tmp_path / "conc")
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 700, 700, value=3.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    barrier = threading.Barrier(2)
    errors: list[BaseException] = []

    def _worker(win: tc.NativeWindow) -> None:
        try:
            barrier.wait(5)
            for _ in range(3):
                assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome in (
                    "stored",
                    "already_stored",
                )
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    a = tc.NativeWindow(100_100, 100, 100_110, 110)
    b_win = tc.NativeWindow(100_105, 105, 100_115, 115)
    threads = [threading.Thread(target=_worker, args=(w,)) for w in (a, b_win)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(15)
    assert errors == []
    assert _read1(cfg, "tcl", edition, 100_100, 100) == 3
    assert _read1(cfg, "tcl", edition, 100_114, 114) == 3

    # A concurrent reader never fails to decode a chunk.
    reader_stop = threading.Event()
    reader_errors: list[BaseException] = []

    def _reader() -> None:
        try:
            while not reader_stop.is_set():
                out = vizgrid.read_native(cfg, "tcl", edition, a)
                assert out.shape == (10, 10)
        except BaseException as exc:  # noqa: BLE001
            reader_errors.append(exc)

    reader = threading.Thread(target=_reader)
    reader.start()
    for i in range(5):
        vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_200 + i, 200, 100_210 + i, 210))
    reader_stop.set()
    reader.join(15)
    assert reader_errors == []

    # An epoch bump after a pass starts makes it publish nothing more.
    cfg = _cfg(tmp_path / "epoch")
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 700, 700, value=3.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    real_publish = vizgrid._publish_chunk_file
    published: list[tuple[int, int]] = []

    def _bump_after_first(*args, **kwargs):
        real_publish(*args, **kwargs)
        published.append((args[1], args[2]))
        if len(published) == 1:
            vizgrid._bump_epoch("tcl", edition)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", _bump_after_first)
    result = vizgrid.ensure_native(cfg, "tcl", edition, wide)
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", real_publish)
    assert result.outcome == "not_stored_epoch_changed"
    assert result.chunks_published == 1
    assert len(published) == 1

    # While `exclusive_clear` is held a publish waits.
    started = threading.Event()
    release = threading.Event()

    def _clearer() -> None:
        with vizgrid.exclusive_clear("tcl", edition):
            started.set()
            release.wait(10)

    clearer = threading.Thread(target=_clearer)
    clearer.start()
    assert started.wait(10)
    granted = threading.Event()

    def _publisher() -> None:
        with vizgrid.publish_slot(cfg, "tcl", edition, 1, chunk_r, chunk_c):
            granted.set()

    publisher = threading.Thread(target=_publisher)
    publisher.start()
    assert not granted.wait(0.2)
    release.set()
    clearer.join(10)
    assert granted.wait(10)

    # A waiting `exclusive_clear` is granted before a later publish (writer preference).
    holding = threading.Event()
    release_hold = threading.Event()

    def _holder() -> None:
        with vizgrid.publish_slot(cfg, "tcl", edition, 1, chunk_r, chunk_c):
            holding.set()
            release_hold.wait(10)

    holder = threading.Thread(target=_holder)
    holder.start()
    assert holding.wait(10)
    clear_granted = threading.Event()

    def _clearer_two() -> None:
        with vizgrid.exclusive_clear("tcl", edition):
            clear_granted.set()

    clearer_two = threading.Thread(target=_clearer_two)
    clearer_two.start()
    time.sleep(0.1)
    later = threading.Event()

    def _publisher_two() -> None:
        with vizgrid.publish_slot(cfg, "tcl", edition, 1, chunk_r, chunk_c):
            later.set()

    publisher_two = threading.Thread(target=_publisher_two)
    publisher_two.start()
    time.sleep(0.1)
    assert not later.is_set(), "a later publish must not pass a waiting clear"
    release_hold.set()
    assert clear_granted.wait(10)
    assert later.wait(10)
    for t in (holder, clearer_two, publisher_two):
        t.join(10)


# ── lattice checks and refusals ──────────────────────────────────────────────────────────────────────────────

def test_outcome_already_stored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    calls, _state = _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    win = tc.NativeWindow(100_000, 0, 100_004, 4)
    assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome == "stored"
    opens_after_first = len(calls)
    again = vizgrid.ensure_native(cfg, "tcl", edition, win)
    assert again.outcome == "already_stored"
    assert len(calls) == opens_after_first, "already_stored must not open the source"
    assert again.chunks_published == 0


def test_outcome_stored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "stored"
    assert result.chunks_published == 1
    assert result.px_written == 16
    assert result.unencodable_px == 0
    assert _read1(cfg, "tcl", edition, 100_000, 0) == 4


def test_outcome_edition_not_current(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    calls, _state = _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    result = vizgrid.ensure_native(cfg, "tcl", "0" * 16, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "edition_not_current"
    assert calls == [], "another edition must never open the source"
    assert not (Path(cfg.datasets.cache_dir) / "vizgrid").exists()


def test_outcome_source_unreadable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: OSError("source is gone")})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "source_unreadable"
    assert result.chunks_published == 0


def test_outcome_source_off_lattice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    y = np.arange(4.0, 0.0, -1.0)          # ascending y is not the lattice order
    ascending = xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((4, 4), dtype="float32"))},
        coords={"y": y, "x": np.arange(4.0)},
    )
    _inject(monkeypatch, {TCL_KEY: ascending})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "source_off_lattice"
    assert result.chunks_published == 0

    # Coordinates off the lattice (not a half-pixel offset) are refused too.
    off = _band_source(100_000, 4, 4)
    off = off.assign_coords(y=off["y"].values + 1e-5)
    _inject(monkeypatch, {TCL_KEY: off})
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "source_off_lattice"


def test_outcome_declared_non_4326_crs_is_converted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    reference = _band_source(100_000, 32, 32, value=4.0).rio.write_crs("EPSG:4326", inplace=False)
    projected = reference.rio.reproject("EPSG:3857", resolution=100.0)
    source = xr.Dataset(
        {"band_data": (("y", "x"), projected["band_data"].values)},
        coords={"y": projected.y, "x": projected.x},
    ).rio.write_crs("EPSG:3857", inplace=False)
    _inject(monkeypatch, {TCL_KEY: source})
    edition = vizgrid.current_edition(cfg, "tcl")
    win = tc.NativeWindow(100_000, 0, 100_032, 32)
    result = vizgrid.ensure_native(cfg, "tcl", edition, win)
    assert result.outcome == "stored"
    assert _read1(cfg, "tcl", edition, 100_016, 16) == 4


def test_outcome_store_mismatch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4)).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 1)
    meta = json.loads((store / "zarr.json").read_text(encoding="utf-8"))
    meta["attributes"]["cfg_key"] = "jrc_area"
    (store / "zarr.json").write_text(json.dumps(meta), encoding="utf-8")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_020, 20, 100_024, 24))
    assert result.outcome == "store_mismatch"


def test_outcome_not_stored_epoch_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(
        cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4), epoch=-1
    )
    assert result.outcome == "not_stored_epoch_changed"
    assert result.chunks_published == 0
    assert not (vizgrid.store_dir(cfg, "tcl", edition, 1) / "c").exists()


def test_outcome_not_stored_disk_reserve(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    monkeypatch.setattr(zarr_store, "_low_disk", lambda *a, **k: True)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "not_stored_disk_reserve"
    assert result.chunks_published == 0
    assert not (vizgrid.store_dir(cfg, "tcl", edition, 1) / "c").exists()


def test_ensure_native_creates_store_only_after_reserve_and_only_with_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A refused reserve, or a window with nothing to write, leaves NO store directory on disk."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    store = vizgrid.store_dir(cfg, "tcl", edition, 1)

    monkeypatch.setattr(zarr_store, "_low_disk", lambda *a, **k: True)
    refused = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert refused.outcome == "not_stored_disk_reserve"
    assert not store.exists(), "a refused reserve must not leave a store directory"

    # A window entirely outside the source extent writes nothing, so it creates nothing either.
    monkeypatch.setattr(zarr_store, "_low_disk", lambda *a, **k: False)
    empty = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 4, 4))
    assert empty.outcome == "stored"
    assert empty.chunks_published == 0 and empty.px_written == 0
    assert not store.exists(), "a window with nothing to write must not create the store"


def test_outcome_not_stored_snapshot_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    state = {"snapshot": "snap-A"}
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)}, state)
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4)).outcome == "stored"
    state["snapshot"] = "snap-B"
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_020, 20, 100_024, 24))
    assert result.outcome == "not_stored_snapshot_changed"
    assert result.chunks_published == 0


def test_outcome_not_stored_chunk_unreadable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 700, 700, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4)).outcome == "stored"
    chunk_file = _chunk_path(cfg, "tcl", edition, 100_000, 0)
    chunk_file.write_bytes(b"damaged chunk")
    before = chunk_file.read_bytes()
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_010, 10, 100_014, 14))
    assert result.outcome == "not_stored_chunk_unreadable"
    assert chunk_file.read_bytes() == before


def test_outcome_not_stored_write_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(100_000, 40, 32, value=4.0)})
    edition = vizgrid.current_edition(cfg, "tcl")
    target = str(_chunk_path(cfg, "tcl", edition, 100_000, 0))
    real_replace = os.replace

    def _failing_replace(src, dst, *args, **kwargs):
        if str(dst) == target:
            raise OSError("drvfs said no")
        return real_replace(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "replace", _failing_replace)
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    monkeypatch.setattr(os, "replace", real_replace)
    assert result.outcome == "not_stored_write_failed"
    assert result.chunks_published == 0
    assert not Path(target).exists(), "a failed publish must leave the chunk unchanged"


def test_invalid_layer_or_edition_raises(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    win = tc.NativeWindow(0, 0, 4, 4)
    with pytest.raises(ValueError):
        vizgrid.ensure_native(cfg, "nope", "0" * 16, win)
    with pytest.raises(ValueError):
        vizgrid.ensure_native(cfg, "tcl", "../x", win)
    with pytest.raises(ValueError):
        vizgrid.ensure_native(cfg, "tcl", "ABCDEF0123456789", win)
    with pytest.raises(ValueError):
        vizgrid.read_native(cfg, "nope", "0" * 16, win)
    assert not (Path(cfg.datasets.cache_dir) / "vizgrid").exists()
