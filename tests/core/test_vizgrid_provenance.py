# SPDX-License-Identifier: Apache-2.0

"""Native-chunk provenance: the identity memo, the sidecar and the read check.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

import json
import os
import time
from datetime import date
from pathlib import Path

import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid, vizgrid_coarse, vizgrid_identity

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"
OPT_IN = [1, 8, 16, 64, 320, 960, 4800, 14400]
ROW_OFFSET = 3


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
        viz=VizConfig(tier_factors=list(OPT_IN)),
    )


def _coords(row_offset: int, nrows: int, col_offset: int, ncols: int):
    y = 90.0 - (row_offset + np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (col_offset + np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(row_offset: int, nrows: int, ncols: int, col_offset: int = 0) -> xr.Dataset:
    y, x = _coords(row_offset, nrows, col_offset, ncols)
    data = np.zeros((nrows, ncols), dtype="float32")
    data[::7, ::5] = 21.0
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
    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)


def _sources() -> dict:
    return {
        TCL_KEY: _band_source(ROW_OFFSET, 700, 700),
        ALERTS_KEY: _alert_source(0, 700, 700),
        SBTN_KEY: _band_source(ROW_OFFSET, 700, 700),
        JRC_KEY: _band_source(ROW_OFFSET, 700, 700),
    }


def _seed_tcl(cfg: AppConfig, win: tc.NativeWindow) -> str:
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome == "stored"
    return edition


def _native_chunk_path(cfg: AppConfig, edition: str, r: int, c: int) -> Path:
    return vizgrid.store_dir(cfg, "tcl", edition, 1) / "c" / str(r) / str(c)


def _write_native_chunk(cfg: AppConfig, edition: str, r: int, c: int, values: np.ndarray) -> None:
    path = _native_chunk_path(cfg, edition, r, c)
    path.write_bytes(vizgrid._encode_chunk("tcl", values))


def _sidecar(cfg: AppConfig, edition: str, factor: int, R: int, C: int) -> dict:
    store = vizgrid.store_dir(cfg, "tcl", edition, factor)
    return json.loads(vizgrid._sidecar_path(store, R, C).read_text(encoding="utf-8"))


# ── the identity memo ───────────────────────────────────────────────────────────────────────────────────────


def test_native_identity_memo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    edition = _seed_tcl(cfg, tc.NativeWindow(0, 0, 300, 300))
    path = _native_chunk_path(cfg, edition, 0, 0)

    reads: list[str] = []
    real_read = Path.read_bytes

    def _counting(self):
        reads.append(str(self))
        return real_read(self)

    monkeypatch.setattr(Path, "read_bytes", _counting)
    before = len(reads)
    first = vizgrid.native_identity(cfg, "tcl", edition, 0, 0)
    assert first not in ("absent", "unreadable")
    assert len(reads) == before, "the memo answers without reading right after a publish"

    # A same-size content change with the mtime restored by os.utime is still seen (ctime moves).
    # A short sleep clears coarse filesystem timestamp granularity.
    time.sleep(0.02)
    stat = path.stat()
    data = real_read(path)
    path.write_bytes(b"\x00" + data[1:])
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    second = vizgrid.native_identity(cfg, "tcl", edition, 0, 0)
    assert second != first
    assert len(reads) > before

    # A size change is seen too.
    path.write_bytes(data + b"\x00")
    third = vizgrid.native_identity(cfg, "tcl", edition, 0, 0)
    assert third != second

    # rehash=True always reads the bytes, so a poisoned memo entry is caught.
    stat = path.stat()
    with vizgrid._memo_guard:
        vizgrid._identity_memo[str(path)] = (
            stat.st_ino,
            stat.st_size,
            stat.st_mtime_ns,
            stat.st_ctime_ns,
            "0" * 16,
        )
    assert vizgrid.native_identity(cfg, "tcl", edition, 0, 0) == "0" * 16
    assert vizgrid.native_identity(cfg, "tcl", edition, 0, 0, rehash=True) == third


# ── the sidecar, the re-aggregation rule and the read check ────────────────────────────────────────────────


def test_provenance_recorded_for_stored_tiers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = _seed_tcl(cfg, win)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)

    # the sidecar lists every PRESENT native chunk with its sha16 (no absent ones).
    sidecar = _sidecar(cfg, edition, 8, 0, 0)
    present = vizgrid._list_native_chunks(vizgrid.store_dir(cfg, "tcl", edition, 1))
    expected_keys = {vizgrid._sidecar_key(*key) for key in present}
    assert set(sidecar) == expected_keys
    for key, ident in sidecar.items():
        r, c = vizgrid._parse_sidecar_key(key)
        assert ident == vizgrid.native_identity(cfg, "tcl", edition, r, c)

    # after a neighbour's native chunk changes, only the cells over it re-aggregate.
    calls: list[tuple[int, int]] = []
    real_aggregate = vizgrid._aggregate_native_chunk_full

    def _recording_aggregate(layer, layout, values, r0, c0, factor):
        calls.append((r0, c0))
        return real_aggregate(layer, layout, values, r0, c0, factor)

    changed_values = np.zeros((512, 512), dtype=np.uint8)
    changed_values[5, 5] = 7
    _write_native_chunk(cfg, edition, 0, 1, changed_values)
    monkeypatch.setattr(vizgrid_coarse, "_aggregate_native_chunk_full", _recording_aggregate)
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    monkeypatch.setattr(vizgrid_coarse, "_aggregate_native_chunk_full", real_aggregate)
    assert result.outcome == "stored"
    assert calls == [(0, 512)], "only the changed native chunk is aggregated (R2-7)"

    # Those lanes equal brute force from the stored native.
    native = vizgrid.read_native(cfg, "tcl", edition, win)
    tile = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    for cell in [(0, 64), (10, 70), (63, 80)]:
        block = native[cell[0] * 8 : (cell[0] + 1) * 8, cell[1] * 8 : (cell[1] + 1) * 8]
        expected_cov = int((block != 255).sum())
        got = tile.lanes[cell[0], cell[1], 0]
        assert int(got) == expected_cov

    # a vanished native chunk drops its cells' cov.
    _native_chunk_path(cfg, edition, 0, 0).unlink()
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    tile = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert int(tile.lanes[0, 0, 0]) == 0, "the vanished native chunk's cells drop to cov 0"

    # with no previous sidecar every present native chunk is aggregated.
    vizgrid._sidecar_path(store, 0, 0).unlink()
    calls.clear()
    monkeypatch.setattr(vizgrid_coarse, "_aggregate_native_chunk_full", _recording_aggregate)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    monkeypatch.setattr(vizgrid_coarse, "_aggregate_native_chunk_full", real_aggregate)
    present = vizgrid._list_native_chunks(vizgrid.store_dir(cfg, "tcl", edition, 1))
    assert set(calls) == {(r * vizgrid.CHUNK, c * vizgrid.CHUNK) for (r, c) in present}

    # read check: ok after a clean pass.
    provenance = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert provenance.status == "ok"
    assert not provenance.failed_cells().any()

    # read check: no_tile when no coarse chunk file exists.
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 5, 5).status == "no_tile"

    # read check: sidecar_missing and sidecar_unreadable mark every cell.
    vizgrid._sidecar_path(store, 0, 0).unlink()
    missing = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert missing.status == "sidecar_missing"
    assert missing.failed_cells().all()
    vizgrid._sidecar_path(store, 0, 0).write_text("{not json", encoding="utf-8")
    unreadable = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert unreadable.status == "sidecar_unreadable"
    assert unreadable.failed_cells().all()
    # restore the sidecar
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"

    # read check: a deleted native chunk -> mismatch, with exactly its cells marked.
    # Re-seed the chunk that vanished above so the sidecar lists it again.
    assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome == "stored"
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    _native_chunk_path(cfg, edition, 0, 0).unlink()
    deleted = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert deleted.status == "mismatch"
    assert (0, 0) in deleted.failed_native
    mask = deleted.failed_cells()
    expected = np.zeros((512, 512), dtype=bool)
    expected[0:64, 0:64] = True
    assert np.array_equal(mask, expected)

    # read check: a native chunk overwritten with garbage -> mismatch.
    _native_chunk_path(cfg, edition, 0, 1).write_bytes(b"garbage")
    garbage = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert garbage.status == "mismatch" and (0, 1) in garbage.failed_native

    # read check: a same-size, same-inode content change with its mtime restored -> mismatch.
    # The change is made IN PLACE, so detection cannot come from inode or size; it must come from
    # the memo's ctime field (or a re-hash of the bytes).
    target = _native_chunk_path(cfg, edition, 1, 1)
    time.sleep(0.02)  # clear coarse filesystem timestamp granularity
    stat = target.stat()
    payload = bytearray(target.read_bytes())
    payload[len(payload) // 2] ^= 0x01
    target.write_bytes(bytes(payload))
    os.utime(target, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    after = target.stat()
    assert (after.st_ino, after.st_size) == (stat.st_ino, stat.st_size), "in place, same size"
    replaced = vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0)
    assert replaced.status == "mismatch" and (1, 1) in replaced.failed_native

    # read check: a new native chunk where the sidecar lists none -> mismatch.
    cfg2 = _cfg(tmp_path / "new")
    _inject(monkeypatch, _sources())
    edition2 = _seed_tcl(cfg2, tc.NativeWindow(0, 0, 400, 400))
    assert vizgrid.ensure_coarse(cfg2, "tcl", edition2, tc.NativeWindow(0, 0, 400, 400), 8).outcome == "stored"
    assert vizgrid.ensure_native(
        cfg2, "tcl", edition2, tc.NativeWindow(0, 400, 400, 700)
    ).outcome == "stored"
    newer = vizgrid.check_provenance(cfg2, "tcl", edition2, 8, 0, 0)
    assert newer.status == "mismatch" and (0, 1) in newer.failed_native

    # read check: a sidecar entry "damaged" -> mismatch.
    cfg3 = _cfg(tmp_path / "damaged")
    _inject(monkeypatch, _sources())
    edition3 = _seed_tcl(cfg3, tc.NativeWindow(0, 0, 400, 400))
    assert vizgrid.ensure_coarse(cfg3, "tcl", edition3, tc.NativeWindow(0, 0, 400, 400), 8).outcome == "stored"
    store3 = vizgrid.store_dir(cfg3, "tcl", edition3, 8)
    sidecar3 = _sidecar(cfg3, edition3, 8, 0, 0)
    sidecar3["0_0"] = "damaged"
    vizgrid._sidecar_path(store3, 0, 0).write_text(json.dumps(sidecar3), encoding="utf-8")
    damaged = vizgrid.check_provenance(cfg3, "tcl", edition3, 8, 0, 0)
    assert damaged.status == "mismatch" and (0, 0) in damaged.failed_native

    # read check at every tested coarse tier: a missing native chunk is never "ok".
    cfg4 = _cfg(tmp_path / "tiers")
    _inject(monkeypatch, _sources())
    edition4 = _seed_tcl(cfg4, tc.NativeWindow(0, 0, 700, 700))
    for factor in (8, 16, 64, 320):
        assert vizgrid.ensure_coarse(cfg4, "tcl", edition4, win, factor).outcome == "stored"
    for factor in (8, 16, 64, 320):
        _native_chunk_path(cfg4, edition4, 0, 0).unlink()
        provenance = vizgrid.check_provenance(cfg4, "tcl", edition4, factor, 0, 0)
        assert provenance.status == "mismatch", factor
        mask = provenance.failed_cells()
        last = (vizgrid.CHUNK - 1) // factor
        expected = np.zeros((512, 512), dtype=bool)
        expected[0 : last + 1, 0 : last + 1] = True
        assert np.array_equal(mask, expected), factor
        # restore the native chunk for the next tier's deletion
        assert vizgrid.ensure_native(cfg4, "tcl", edition4, win).outcome == "stored"

    # read check: a sparse f14400 store touches only existing native chunk files.
    cfg5 = _cfg(tmp_path / "sparse")
    _inject(monkeypatch, _sources())
    edition5 = _seed_tcl(cfg5, tc.NativeWindow(0, 0, 300, 300))
    assert vizgrid.ensure_coarse(cfg5, "tcl", edition5, tc.NativeWindow(0, 0, 300, 300), 14400).outcome == "stored"
    seen: list[tuple[int, int]] = []
    real_identity = vizgrid.native_identity

    def _recording_identity(cfg_, layer, edition_, r, c, *, rehash=False):
        seen.append((r, c))
        return real_identity(cfg_, layer, edition_, r, c, rehash=rehash)

    monkeypatch.setattr(vizgrid_identity, "native_identity", _recording_identity)
    sparse = vizgrid.check_provenance(cfg5, "tcl", edition5, 14400, 0, 0)
    monkeypatch.setattr(vizgrid_identity, "native_identity", real_identity)
    assert sparse.status == "ok"
    assert seen == [(0, 0)], "a sparse f14400 check touches only the present native chunk"


def test_sidecar_loss_rebuilds_from_zero(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # with no usable previous sidecar the WHOLE tile is rebuilt from zero. A vanished native
    # chunk whose cells keep their old lanes would otherwise be invisible to the new sidecar (which
    # lists only present chunks), so check_provenance would call stale data "ok".
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = _seed_tcl(cfg, win)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    tile = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert int(tile.lanes[0, 0, 0]) > 0, "the cell over native chunk (0, 0) is calculated"

    # A native chunk vanishes, and then the sidecar is lost (a sidecar-replace failure).
    _native_chunk_path(cfg, edition, 0, 0).unlink()
    vizgrid._sidecar_path(store, 0, 0).unlink()
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "stored"
    tile = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert int(tile.lanes[0, 0, 0]) == 0, "a vanished native chunk's cells are rebuilt to zero"
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"


def test_missing_chunk_file_rebuilt_without_native_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A coarse chunk FILE can be lost while its sidecar is still readable. The pass must
    # not treat the tile as up to date: with no native change it must rebuild the tile, not count it
    # unchanged (which would leave it no_tile forever).
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = _seed_tcl(cfg, win)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    chunk_file = vizgrid._coarse_chunk_path(store, 0, 0)
    assert chunk_file.is_file() and vizgrid._sidecar_path(store, 0, 0).is_file()
    reference = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert reference is not None and int(reference.lanes[0, 0, 0]) > 0

    chunk_file.unlink()
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "stored", "a lost chunk file is rebuilt, never counted unchanged"
    assert result.chunks_published == 1
    assert chunk_file.is_file()
    rebuilt = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert rebuilt is not None and np.array_equal(rebuilt.lanes, reference.lanes)
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"


def test_missing_chunk_file_full_rebuild_with_native_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # with a native change AND the chunk file lost, the pass must restore EVERY cell, not
    # only the cells over the changed native chunk (which would leave the rest at cov 0 while the new
    # sidecar let check_provenance call the tile "ok").
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = _seed_tcl(cfg, win)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    chunk_file = vizgrid._coarse_chunk_path(store, 0, 0)
    sidecar_path = vizgrid._sidecar_path(store, 0, 0)

    # Native chunk (0, 1) changes (a different, valid chunk), then the coarse chunk file is lost.
    changed = np.zeros((vizgrid.CHUNK, vizgrid.CHUNK), dtype=np.uint8)
    changed[5, 5] = 7
    _write_native_chunk(cfg, edition, 0, 1, changed)
    chunk_file.unlink()
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert result.outcome == "stored"
    partial = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert partial is not None
    # The cells over the UNCHANGED native chunk (0, 0) are restored, not left at cov 0.
    assert int(partial.lanes[0, 0, 0]) > 0, "the unchanged native chunk's cells are restored"
    assert int(partial.lanes[0, 64, 0]) > 0, "the changed native chunk's cells are re-aggregated"

    # The oracle: a full rebuild with BOTH the chunk and the sidecar lost must produce these lanes.
    chunk_file.unlink()
    sidecar_path.unlink()
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    reference = vizgrid.read_coarse(cfg, "tcl", edition, 8, 0, 0)
    assert reference is not None and np.array_equal(partial.lanes, reference.lanes)
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"


def test_damaged_chunk_does_not_republish_forever(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # a chunk that cannot be decoded is recorded as "damaged". Comparing the next pass's sha16
    # with that word would re-aggregate and re-publish the tile on every pass, so the pass must
    # recognise the same damaged bytes and reach already_stored.
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    win = tc.NativeWindow(0, 0, 700, 700)
    edition = _seed_tcl(cfg, win)
    assert vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8).outcome == "stored"
    _native_chunk_path(cfg, edition, 0, 0).write_bytes(b"this is not a native chunk")

    first = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert first.outcome == "stored"
    assert _sidecar(cfg, edition, 8, 0, 0)["0_0"] == "damaged"

    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    before = vizgrid._coarse_chunk_path(store, 0, 0).stat()
    second = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert second.outcome == "already_stored", "the same damaged bytes do not re-publish the tile"
    assert second.chunks_published == 0
    after = vizgrid._coarse_chunk_path(store, 0, 0).stat()
    assert (before.st_ino, before.st_mtime_ns) == (after.st_ino, after.st_mtime_ns), "no file written"

    # A re-publish caused by ANOTHER chunk must not drop the damage marker.
    changed_values = np.zeros((512, 512), dtype=np.uint8)
    changed_values[5, 5] = 7
    _write_native_chunk(cfg, edition, 0, 1, changed_values)
    third = vizgrid.ensure_coarse(cfg, "tcl", edition, win, 8)
    assert third.outcome == "stored"
    assert _sidecar(cfg, edition, 8, 0, 0)["0_0"] == "damaged"
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "mismatch"
