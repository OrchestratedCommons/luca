# SPDX-License-Identifier: Apache-2.0
"""Tests for the window cache in app.core.hydrate.

Covers hydrate-then-read round trips, cache-only reads, per-geometry cache keys,
manifest locking across processes, and atomic publish of cached stores.
"""
import multiprocessing as mp
import os
import shutil
import time
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from shapely.geometry import Polygon, box

from app.config import AppConfig, DatasetConfig
from app.core import datasets, hydrate

pytestmark = pytest.mark.register


def _write_band_source(path, fill=7.0):
    y = np.array([4.0, 3.0, 2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0], dtype=float)
    data = np.full((len(y), len(x)), fill, dtype=np.float32)
    xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x}).to_zarr(str(path), mode="w")


def _write_gradient_band_source(path):
    y = np.array([4.0, 3.0, 2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0], dtype=float)
    data = np.arange(len(y) * len(x), dtype=np.float32).reshape(len(y), len(x))
    xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x}).to_zarr(str(path), mode="w")


def _write_alert_source(path):
    y = np.array([4.0, 3.0, 2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0], dtype=float)
    xr.Dataset(
        {
            "alert_date": (("y", "x"), np.full((len(y), len(x)), 10, dtype=np.int32)),
            "confidence": (("y", "x"), np.full((len(y), len(x)), 3, dtype=np.int8)),
        },
        coords={"y": y, "x": x},
    ).to_zarr(str(path), mode="w")


def _cfg(tmp_path) -> AppConfig:
    src = tmp_path / "src"
    src.mkdir(parents=True, exist_ok=True)
    _write_band_source(src / "sbtn.zarr")
    _write_alert_source(src / "alerts.zarr")
    return AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris={
                "sbtn_area": "{root}/sbtn.zarr",
                "int_dist": "{root}/alerts.zarr",
            },
            cache_dir=str(tmp_path / "cache"),
        )
    )


def _geom():
    return box(1.5, 1.5, 4.5, 3.5)


def test_hydrate_writes_cache_and_read_returns_same_values(tmp_path):
    cfg = _cfg(tmp_path)
    geom = _geom()

    path = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    out = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom)

    assert path.exists()
    assert isinstance(out, xr.Dataset)
    np.testing.assert_array_equal(out["band_data"].values, np.full((2, 3), 7.0, dtype=np.float32))

    manifest = hydrate.load_manifest(cfg)
    entries = [e for e in manifest["entries"] if e["ds_key"] == "sbtn_area_zarr"]
    assert len(entries) == 1
    assert "source_uri" in entries[0]

    alerts = datasets.read_layer_window(cfg, "int_dist_zarr", geom, allow_source=True)
    assert set(alerts.data_vars) == {"alert_date", "confidence"}


def test_read_succeeds_from_cache_when_source_absent(tmp_path):
    cfg = _cfg(tmp_path)
    geom = _geom()

    hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    shutil.rmtree(tmp_path / "src")

    out = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom)
    assert isinstance(out, xr.Dataset)
    assert float(out["band_data"].max()) == 7.0


def test_read_makes_no_source_open_on_render_path(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    geom = _geom()
    cached = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)

    def boom(*args, **kwargs):
        raise AssertionError("render path must not open source")

    monkeypatch.setattr(hydrate, "_open_layer_store", boom)
    monkeypatch.setattr(datasets, "open_datasets", boom)

    out = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom)
    assert float(out["band_data"].max()) == 7.0

    shutil.rmtree(cached)
    miss = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom)
    assert isinstance(miss, xr.Dataset)
    assert "band_data" in miss
    assert miss["band_data"].size == 0


def _wait_at_manifest_barrier(barrier_file: str, expected: int = 2) -> None:
    path = Path(barrier_file)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write("1\n")
    deadline = time.time() + 5.0
    while time.time() < deadline:
        try:
            arrivals = path.read_text(encoding="utf-8").count("\n")
        except FileNotFoundError:
            arrivals = 0
        if arrivals >= expected:
            return
        time.sleep(0.01)


def _hydrate_worker(cfg_data: dict, bbox_vals: tuple[float, float, float, float],
                    mode: str | None = None, barrier_file: str | None = None):
    cfg = AppConfig.model_validate(cfg_data)
    if mode:
        from contextlib import contextmanager

        real_lock = hydrate._file_lock
        real_load = hydrate._load_manifest_unlocked
        manifest_lock_name = f".{hydrate.MANIFEST_NAME}.lock"
        in_manifest_lock = {"active": False}

        @contextmanager
        def patched_lock(lock_path: Path):
            if lock_path.name != manifest_lock_name:
                with real_lock(lock_path):
                    yield
                return
            if mode == "unlocked":
                in_manifest_lock["active"] = True
                try:
                    yield
                finally:
                    in_manifest_lock["active"] = False
            else:
                with real_lock(lock_path):
                    in_manifest_lock["active"] = True
                    try:
                        yield
                    finally:
                        in_manifest_lock["active"] = False

        def patched_load(cfg_arg: AppConfig) -> dict:
            manifest = real_load(cfg_arg)
            if in_manifest_lock["active"]:
                time.sleep(0.15)
                if mode == "unlocked":
                    _wait_at_manifest_barrier(barrier_file)
            return manifest

        hydrate._file_lock = patched_lock
        hydrate._load_manifest_unlocked = patched_load

    hydrate.hydrate_window(cfg, "sbtn_area_zarr", box(*bbox_vals))


def _run_workers(cfg: AppConfig, bboxes: list[tuple[float, float, float, float]],
                 mode: str | None = None, barrier_file: str | None = None):
    ctx = mp.get_context("spawn")
    procs = [
        ctx.Process(target=_hydrate_worker, args=(cfg.model_dump(), bbox_vals, mode, barrier_file))
        for bbox_vals in bboxes
    ]
    for proc in procs:
        proc.start()
    for proc in procs:
        proc.join(timeout=20)
    return procs


def test_concurrent_same_window_publish_is_atomic(tmp_path):
    cfg = _cfg(tmp_path)
    bbox_vals = tuple(_geom().bounds)

    procs = _run_workers(cfg, [bbox_vals, bbox_vals])
    assert all(p.exitcode == 0 for p in procs)

    out = datasets.read_layer_window(cfg, "sbtn_area_zarr", _geom())
    assert float(out["band_data"].max()) == 7.0


def test_distinct_geometries_same_bbox_have_distinct_cache_entries(tmp_path):
    from app.core import engine

    src = tmp_path / "src"
    src.mkdir(parents=True)
    _write_gradient_band_source(src / "sbtn.zarr")
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris={"sbtn_area": "{root}/sbtn.zarr"},
            cache_dir=str(tmp_path / "cache_geom_key"),
        )
    )

    geom_a = Polygon([(1.5, 1.5), (4.5, 1.5), (1.5, 3.5)])
    geom_b = Polygon([(4.5, 3.5), (4.5, 1.5), (1.5, 3.5)])
    assert tuple(geom_a.bounds) == tuple(geom_b.bounds)

    path_a = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom_a)
    path_b = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom_b)

    # Geometries with equal bounds must not collide on a bbox-only key.
    assert path_a != path_b
    assert path_a.exists() and path_b.exists()

    out_a = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom_a)
    out_b = datasets.read_layer_window(cfg, "sbtn_area_zarr", geom_b)

    src_ds = hydrate._open_layer_store(cfg, "sbtn_area_zarr").rio.write_crs("EPSG:4326", inplace=False)
    exp_a = engine._clip(src_ds, geom_a)
    exp_b = engine._clip(src_ds, geom_b)

    np.testing.assert_allclose(out_a["band_data"].values, exp_a["band_data"].values, equal_nan=True)
    np.testing.assert_allclose(out_b["band_data"].values, exp_b["band_data"].values, equal_nan=True)
    assert not np.array_equal(
        np.nan_to_num(out_a["band_data"].values, nan=-9999.0),
        np.nan_to_num(out_b["band_data"].values, nan=-9999.0),
    )


def test_manifest_lock_real_concurrent_negative_control(tmp_path):
    src = tmp_path / "src"
    src.mkdir(parents=True)
    _write_band_source(src / "sbtn.zarr")

    bboxes = [
        (1.0, 1.0, 2.5, 2.5),
        (2.5, 2.0, 4.5, 3.5),
    ]

    cfg_locked = AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris={"sbtn_area": "{root}/sbtn.zarr"},
            cache_dir=str(tmp_path / "cache_locked"),
        )
    )
    locked = _run_workers(cfg_locked, bboxes, mode="delay")
    assert all(p.exitcode == 0 for p in locked)
    assert len(hydrate.load_manifest(cfg_locked)["entries"]) == 2

    cfg_unlocked = AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris={"sbtn_area": "{root}/sbtn.zarr"},
            cache_dir=str(tmp_path / "cache_unlocked"),
        )
    )
    barrier = tmp_path / "barrier.txt"
    unlocked = _run_workers(cfg_unlocked, bboxes, mode="unlocked", barrier_file=str(barrier))
    assert all(p.exitcode == 0 for p in unlocked)

    # Negative control: without the real manifest lock, one write is lost.
    assert len(hydrate.load_manifest(cfg_unlocked)["entries"]) == 1


def _mk_staged_store(parent: Path, *, value: float = 1.0) -> Path:
    staged = parent / f"staged-{value}"
    staged.mkdir(parents=True)
    _write_band_source(staged / "arr.zarr", fill=value)
    return staged


def test_atomic_publish_store_idempotent(tmp_path):
    final = tmp_path / "final-store"
    lock = tmp_path / ".publish.lock"

    staged_a = _mk_staged_store(tmp_path, value=1.0)
    published = hydrate._atomic_publish_store(
        final,
        staged_a,
        lock_path=lock,
        content_fingerprint="a" * 64,
    )
    assert published is True
    assert (final / hydrate._PUBLISH_SENTINEL_NAME).read_text(encoding="utf-8").strip() == "a" * 64

    staged_b = _mk_staged_store(tmp_path, value=2.0)
    skipped = hydrate._atomic_publish_store(
        final,
        staged_b,
        lock_path=lock,
        content_fingerprint="a" * 64,
    )
    assert skipped is False
    assert staged_b.exists()  # caller owns cleanup on idempotent skip


def test_atomic_publish_store_foreign_content_fails_loud(tmp_path):
    final = tmp_path / "final-store"
    lock = tmp_path / ".publish.lock"
    final.mkdir(parents=True)
    (final / "foreign.txt").write_text("x", encoding="utf-8")

    staged = _mk_staged_store(tmp_path, value=3.0)
    with pytest.raises(RuntimeError, match="unmanaged content"):
        hydrate._atomic_publish_store(
            final,
            staged,
            lock_path=lock,
            content_fingerprint="b" * 64,
        )


def test_atomic_publish_store_fingerprint_conflict_fails_loud(tmp_path):
    final = tmp_path / "final-store"
    lock = tmp_path / ".publish.lock"

    staged_a = _mk_staged_store(tmp_path, value=4.0)
    hydrate._atomic_publish_store(
        final,
        staged_a,
        lock_path=lock,
        content_fingerprint="c" * 64,
    )

    staged_b = _mk_staged_store(tmp_path, value=5.0)
    with pytest.raises(RuntimeError, match="content conflict"):
        hydrate._atomic_publish_store(
            final,
            staged_b,
            lock_path=lock,
            content_fingerprint="d" * 64,
        )


def test_atomic_publish_store_fsync_failure_blocks_publish(tmp_path, monkeypatch):
    final = tmp_path / "final-store"
    lock = tmp_path / ".publish.lock"
    staged = _mk_staged_store(tmp_path, value=6.0)

    replace_calls = {"n": 0}
    real_replace = hydrate.os.replace

    def _replace_spy(src, dst):
        replace_calls["n"] += 1
        return real_replace(src, dst)

    real_fsync_dir = hydrate._fsync_dir

    def _fsync_dir_boom(path: Path):
        if path == final.parent:
            raise OSError("simulated parent-dir fsync failure")
        return real_fsync_dir(path)

    monkeypatch.setattr(hydrate.os, "replace", _replace_spy)
    monkeypatch.setattr(hydrate, "_fsync_dir", _fsync_dir_boom)

    with pytest.raises(RuntimeError, match="durability fsync/rename failed"):
        hydrate._atomic_publish_store(
            final,
            staged,
            lock_path=lock,
            content_fingerprint="e" * 64,
        )

    # Negative control: pre-rename fsync failure prevents publish.
    assert replace_calls["n"] == 0
    assert not final.exists()
    assert staged.exists()
