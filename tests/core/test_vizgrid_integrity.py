# SPDX-License-Identifier: Apache-2.0

"""Lost or changed native chunks, repair, the read-back, and crash order.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid, vizgrid_coarse_store, vizgrid_ensure, vizgrid_repair
from app.results import schema

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"
FACTORS = (8, 16, 64)
TCL_FILL = 255


@pytest.fixture(autouse=True)
def _clear_memos():
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    yield
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()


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


def _band_source(nrows: int = 256, ncols: int = 256, *, value: float = 0.0) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.full((nrows, ncols), value, dtype="float32"))},
        coords={"y": y, "x": x},
    )


def _alert_source(nrows: int = 256, ncols: int = 256) -> xr.Dataset:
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


def _selection() -> vizgrid.Selection:
    return vizgrid.default_selection(2025, _day(2026, 10, 8))


def _native_path(cfg, layer: str, edition: str, r: int = 0, c: int = 0) -> Path:
    return vizgrid.store_dir(cfg, layer, edition, 1) / "c" / str(r) / str(c)


def _coarse_path(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._coarse_chunk_path(vizgrid.store_dir(cfg, layer, edition, factor), R, C)


def _sidecar_path(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._sidecar_path(vizgrid.store_dir(cfg, layer, edition, factor), R, C)


def _store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, extra_rows=None):
    """Tag L and M over native [0, 64) at f1, f8, f16, f64; return (cfg, con, ex, b, edition)."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    rows = [
        ("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64)),
        ("synthetic_M_fixture", 1, _geom_native(0, 64, 0, 64)),
    ]
    if extra_rows:
        rows.extend(extra_rows)
    db = _seed_db(tmp_path, rows)
    con = duckdb.connect(db)
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    b = ex.windows[0]
    assert b == tc.NativeWindow(0, 0, 64, 64)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_tiers(cfg, "tcl", edition, b)
    assert result[1].outcome in ("stored", "already_stored"), result[1].outcome
    for factor in FACTORS:
        assert result[factor].outcome in ("stored", "already_stored"), (factor, result[factor].outcome)
    return cfg, con, ex, b, edition


def _word(cfg, layer: str, edition: str, factor: int, gr: int, gc: int, sel, extents, *, rehash=False) -> int:
    cs = vizgrid.cell_state(
        cfg, layer, edition, factor, gr // vizgrid.CHUNK, gc // vizgrid.CHUNK, sel, extents,
        rehash=rehash,
    )
    return int(cs.wire[gr % vizgrid.CHUNK, gc % vizgrid.CHUNK])


def _state(cfg, layer, edition, factor, gr, gc, sel, extents, *, rehash=False) -> int:
    return int(
        vizgrid.decode_wire(
            np.array([[_word(cfg, layer, edition, factor, gr, gc, sel, extents, rehash=rehash)]],
                       dtype=np.uint16),
            factor,
        ).state[0, 0]
    )


def _same_size_replacement(layer: str, target_size: int) -> np.ndarray:
    candidates = []
    for value in (1, 2, 5, 7, 21, 25):
        arr = np.full((512, 512), 255, dtype=np.uint8)
        arr[:64, :64] = value
        candidates.append(arr)
    for k in range(1, 65):
        arr = np.full((512, 512), 255, dtype=np.uint8)
        arr[:k, :64] = 1
        candidates.append(arr)
    arr = np.full((512, 512), 255, dtype=np.uint8)
    arr[:64, :64] = 0
    candidates.append(arr)
    for arr in candidates:
        if len(vizgrid._encode_chunk(layer, arr)) == target_size:
            return arr
    raise AssertionError(f"no same-size replacement for {layer} at {target_size} B")


def _cp_p_replace(cfg, layer: str, edition: str) -> None:
    """Replace native chunk (0,0) with a same-size valid chunk, keeping its mtime (a real `cp -p`)."""
    path = _native_path(cfg, layer, edition)
    original = path.stat()
    target_size = original.st_size
    replacement = _same_size_replacement(layer, target_size)
    other = path.with_name("other_chunk")
    other.write_bytes(vizgrid._encode_chunk(layer, replacement))
    os.utime(other, ns=(original.st_atime_ns, original.st_mtime_ns))
    subprocess.run(["cp", "-p", str(other), str(path)], check=True)
    other.unlink()
    after = path.stat()
    assert after.st_size == target_size
    # cp -p keeps the mtime exactly on ext4 and to second granularity on drvfs.
    assert after.st_mtime_ns == original.st_mtime_ns or (
        after.st_mtime_ns // 10**9 == original.st_mtime_ns // 10**9
    )


# ── lost or changed native: states ───────────────────────────────────────────────────────────────────────────


def test_delete_corrupt_sidecar(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sel = _selection()
    for case in ("delete", "corrupt", "sidecar"):
        cfg, con, ex, b, edition = _store(tmp_path / case, monkeypatch)
        if case == "delete":
            _native_path(cfg, "tcl", edition).unlink()
        elif case == "corrupt":
            _native_path(cfg, "tcl", edition).write_bytes(b"not a zarr chunk")
        else:
            for factor in FACTORS:
                _sidecar_path(cfg, "tcl", edition, factor).unlink()

        if case in ("delete", "corrupt"):
            # At f1 the pixels are not calculated: state 1 inside L's extent.
            assert _state(cfg, "tcl", edition, 1, 0, 0, sel, ex) == int(vizgrid.CellState.PARTIAL)
        else:
            assert _state(cfg, "tcl", edition, 1, 0, 0, sel, ex) == int(vizgrid.CellState.NEUTRAL)

        for factor in FACTORS:
            for rehash in (False, True):
                word = _word(cfg, "tcl", edition, factor, 0, 0, sel, ex, rehash=rehash)
                decoded = vizgrid.decode_wire(np.array([[word]], dtype=np.uint16), factor)
                assert decoded.state[0, 0] == int(vizgrid.CellState.RECHECKING), (case, factor, rehash)
                assert decoded.drawn[0, 0] == int(vizgrid.Drawn.GRAY)
                assert decoded.state[0, 0] != int(vizgrid.CellState.NEUTRAL)

        readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
        expected = "native_incomplete" if case in ("delete", "corrupt") else "provenance_failed"
        assert readback.outcome == expected, (case, readback.outcome)
        assert set(readback.failed) == {(f, 0, 0) for f in FACTORS}, (case, readback.failed)
        con.close()


# ── replaced native chunk ────────────────────────────────────────────────────────────────────────────────────


def test_cp_p_replacement(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _cp_p_replace(cfg, "tcl", edition)
    sel = _selection()

    # At f1, N's pixels show the replacement's own values (all 1).
    assert vizgrid.read_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 1, 1))[0, 0] == 1
    for factor in FACTORS:
        decoded = vizgrid.decode_wire(
            np.array([[_word(cfg, "tcl", edition, factor, 0, 0, sel, ex)]], dtype=np.uint16), factor
        )
        assert decoded.state[0, 0] == int(vizgrid.CellState.RECHECKING), factor
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "provenance_failed"
    con.close()


def _drvfs_work_dir() -> tuple[Path | None, str]:
    points: list[str] = []
    try:
        for line in Path("/proc/mounts").read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) < 4 or parts[2] != "9p":
                continue
            if not any(opt.startswith("aname=drvfs") for opt in parts[3].split(",")):
                continue
            if parts[1] not in points:
                points.append(parts[1])
    except OSError:
        return None, "no drvfs mount"
    if not points:
        return None, "no drvfs mount"
    failures: list[str] = []
    for point in points:
        try:
            return Path(tempfile.mkdtemp(prefix="vizgrid-b1c-", dir=point)), ""
        except OSError as exc:
            failures.append(f"{point}: {exc.strerror}")
    return None, "drvfs mounted but not writable here: " + "; ".join(failures)


def test_cp_p_replacement_drvfs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    work, reason = _drvfs_work_dir()
    if work is None:
        pytest.skip(reason)
    try:
        cfg, con, ex, b, edition = _store(work, monkeypatch)
        _cp_p_replace(cfg, "tcl", edition)
        sel = _selection()
        for factor in FACTORS:
            decoded = vizgrid.decode_wire(
                np.array([[_word(cfg, "tcl", edition, factor, 0, 0, sel, ex)]], dtype=np.uint16),
                factor,
            )
            assert decoded.state[0, 0] == int(vizgrid.CellState.RECHECKING), factor
        readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
        assert readback.outcome == "provenance_failed"
        con.close()
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── repair cases ─────────────────────────────────────────────────────────────────────────────────────────────


def test_repair_cases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sel = _selection()

    # Case (a): delete N.
    cfg, con, ex, b, edition = _store(tmp_path / "a", monkeypatch)
    _native_path(cfg, "tcl", edition).unlink()
    events: list[str] = []
    real_publish = vizgrid._publish_coarse_chunk_file

    def _spy_publish(*args, **kwargs):
        events.append("publish")
        return real_publish(*args, **kwargs)

    monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", _spy_publish)
    result = vizgrid.repair(
        cfg, con, "tcl", edition, 8, 0, 0,
        on_lost=lambda lost: events.append(("lost", tuple(lost))),
    )
    monkeypatch.undo()
    assert result.outcome == "repaired"
    assert result.lost_native == ((0, 0),)
    assert ("synthetic_L_fixture", 1) in result.lost_footprints
    assert ("synthetic_M_fixture", 1) in result.lost_footprints
    assert events[0][0] == "lost"
    assert "publish" in events
    assert events.index("publish") > 0
    assert _state(cfg, "tcl", edition, 8, 0, 0, sel, ex) == int(vizgrid.CellState.PARTIAL)
    con.close()

    # Case (b): corrupt N.
    cfg, con, ex, b, edition = _store(tmp_path / "b", monkeypatch)
    native = _native_path(cfg, "tcl", edition)
    native.write_bytes(b"garbage bytes that cannot decode")
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "repaired"
    assert result.lost_native == ((0, 0),)
    assert (0, 0) in result.damaged
    assert native.read_bytes() == b"garbage bytes that cannot decode"
    listed = vizgrid.damaged_files(cfg)
    assert any(item["kind"] == "native" and item["R"] == 0 and item["C"] == 0 for item in listed)
    assert _state(cfg, "tcl", edition, 8, 0, 0, sel, ex) == int(vizgrid.CellState.RECHECKING)
    before = native.read_bytes()
    second = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert second.outcome == "nothing_to_repair"
    assert native.read_bytes() == before
    con.close()

    # Case (c): a `cp -p` replacement is re-aggregated from the replacement.
    cfg, con, ex, b, edition = _store(tmp_path / "c", monkeypatch)
    _cp_p_replace(cfg, "tcl", edition)
    for factor in FACTORS:
        result = vizgrid.repair(cfg, con, "tcl", edition, factor, 0, 0)
        assert result.outcome == "repaired"
        assert result.lost_native == ()
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "ready"
    block = vizgrid.read_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 8, 8))
    assert int(block[0, 0]) == 1
    con.close()

    # Case (d): delete the three coarse sidecars.
    cfg, con, ex, b, edition = _store(tmp_path / "d", monkeypatch)
    pre = [_state(cfg, "tcl", edition, factor, 0, 0, sel, ex) for factor in FACTORS]
    for factor in FACTORS:
        _sidecar_path(cfg, "tcl", edition, factor).unlink()
    for factor in FACTORS:
        result = vizgrid.repair(cfg, con, "tcl", edition, factor, 0, 0)
        assert result.outcome == "repaired"
        assert result.lost_native == ()
    post = [_state(cfg, "tcl", edition, factor, 0, 0, sel, ex) for factor in FACTORS]
    assert post == pre
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"
    con.close()

def test_repair_outcome_nothing_to_repair(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "nothing_to_repair"
    assert result.lost_native == ()
    con.close()


def test_repair_sidecar_missing_no_native(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Case 1: no native under (R, C) and no readable sidecar, but the coarse file remains.

    With no usable sidecar the stored tile's own coverage is the record that
    native chunk (0, 0) was calculated and is now gone, so `lost_native` names it and the Locations over
    it are reported.
    """
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _native_path(cfg, "tcl", edition).unlink()
    _sidecar_path(cfg, "tcl", edition, 8).unlink()
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "sidecar_missing"
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "repaired", result.outcome
    assert result.lost_native == ((0, 0),)
    assert ("synthetic_L_fixture", 1) in result.lost_footprints
    assert ("synthetic_M_fixture", 1) in result.lost_footprints
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"
    con.close()


def test_repair_coarse_file_deleted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Case 2: the coarse chunk FILE is deleted with the sidecar ok and native unchanged."""
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _coarse_path(cfg, "tcl", edition, 8).unlink()
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "no_tile"
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "coverage_short"
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "repaired", result.outcome
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"
    con.close()


def test_repair_outcome_not_repaired_usage_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(
        tmp_path, monkeypatch,
        extra_rows=[("synthetic_bad_fixture", 9, "{not json")],
    )
    _native_path(cfg, "tcl", edition).unlink()
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_usage_unknown"
    assert result.lost_native == ((0, 0),)
    con.close()


def test_repair_outcome_not_repaired_epoch_changed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _native_path(cfg, "tcl", edition).unlink()
    real = vizgrid._damaged_native_under

    def _bump_after(cfg_, layer, edition_, R, C, factor):
        out = real(cfg_, layer, edition_, R, C, factor)
        vizgrid._bump_epoch(layer, edition_)
        return out

    monkeypatch.setattr(vizgrid_repair, "_damaged_native_under", _bump_after)
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_epoch_changed"
    con.close()


def test_repair_outcome_not_repaired_no_native(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64))])
    con = duckdb.connect(db)
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_no_native"
    con.close()


def test_repair_outcome_not_repaired_coarse_unreadable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _coarse_path(cfg, "tcl", edition, 8).write_bytes(b"undecodable coarse chunk")
    before = _coarse_path(cfg, "tcl", edition, 8).read_bytes()
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_coarse_unreadable"
    assert _coarse_path(cfg, "tcl", edition, 8).read_bytes() == before
    con.close()


def test_repair_outcome_not_repaired_disk_reserve(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _native_path(cfg, "tcl", edition).unlink()
    monkeypatch.setattr(vizgrid_ensure, "_reserve_breached", lambda *a, **k: True)
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_disk_reserve"
    con.close()


def test_repair_outcome_not_repaired_write_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _native_path(cfg, "tcl", edition).unlink()

    def _fail(*args, **kwargs):
        raise OSError("replace refused")

    monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", _fail)
    result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    assert result.outcome == "not_repaired_write_failed"
    con.close()


# ── read-back ────────────────────────────────────────────────────────────────────────────────────────────────


# ── crash order ──────────────────────────────────────────────────────────────────────────────────────────────
