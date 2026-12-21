# SPDX-License-Identifier: Apache-2.0
"""The shared local zarr chunk store: sharing, integrity, config, eviction, inventory and delete."""
from __future__ import annotations

import json
import logging
import multiprocessing as mp
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from zarr.storage import FsspecStore

from app.config import AppConfig, DatasetConfig
from app.core import zarr_store
from tests.zarr_store_support import BUCKET, KEY, make_cfg, make_source, make_store, process_worker, read_band, s3_options, write_zarr

pytestmark = pytest.mark.register

GIB = 1024 ** 3


@pytest.fixture(autouse=True)
def _clean_store_state():
    zarr_store.reset_outcomes()
    zarr_store.release_leases()
    yield
    zarr_store.release_leases()


def _store_dirs(cfg) -> list[Path]:
    root = Path(cfg.datasets.zarr_store.root)
    if not root.exists():
        return []
    return [p for p in root.rglob("*") if p.is_dir() and p.name not in (".leases",) and not p.name.startswith(".")]


def _shared_dir(cfg, cfg_key: str = KEY) -> Path:
    """The ONE shared store directory for `cfg_key` (there is exactly one identity in these tests)."""
    parent = Path(cfg.datasets.zarr_store.root) / cfg_key
    dirs = [p for p in parent.iterdir() if p.is_dir() and not p.name.startswith(".")]
    assert len(dirs) == 1, dirs
    return dirs[0]


def _chunk_get_count(srv) -> int:
    return len([r for r in srv.requests if r["method"] == "GET" and "/c/" in r["path"]])


# ── sharing ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_shared_across_lists(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)

    a = read_band(cfg)                       # list A fills the shared store
    srv.requests.clear()
    zarr_store.reset_outcomes()
    b = read_band(cfg)                       # list B overlaps list A: served from the shared store

    np.testing.assert_array_equal(a, b)
    assert zarr_store.HIT in zarr_store.recent_outcomes()
    assert _chunk_get_count(srv) == 0, "the overlap must not re-bill a single chunk GET"


def test_identity_separates_versions(tmp_path, monkeypatch):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    ident = {"v": "version-a"}
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: ident["v"])

    read_band(cfg)
    ident["v"] = "version-b"
    srv.requests.clear()
    read_band(cfg)

    dirs = sorted(p.name for p in (Path(cfg.datasets.zarr_store.root) / KEY).iterdir() if p.is_dir())
    assert dirs == ["version-a", "version-b"], "a different source identity gets its own store"
    assert _chunk_get_count(srv) > 0, "the new identity is a miss and refetches"


def test_local_source_uncached(tmp_path):
    local = tmp_path / "local.zarr"
    write_zarr(local, np.ones((3, 3), dtype=np.float32))
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), local_sources={KEY: local},
                   storage_options={})
    out = read_band(cfg)
    np.testing.assert_array_equal(out, np.ones((3, 3), dtype=np.float32))
    assert _store_dirs(cfg) == [], "a local source leaves the store root empty"
    assert zarr_store.recent_outcomes() == []


def test_both_open_sites_use_opener(tmp_path, monkeypatch):
    from app.core import datasets, hydrate

    cfg = make_cfg(tmp_path, srv=None, keys=tuple(datasets._DATASET_KEYS), storage_options={})
    seen: list[str] = []

    def _spy(cfg_arg, cfg_key, *, source=None, local_first=False):
        seen.append(cfg_key)
        return xr.Dataset(
            {
                "band_data": (("y", "x"), np.zeros((1, 1), dtype=np.float32)),
                "alert_date": (("y", "x"), np.ones((1, 1), dtype=np.int32)),
            },
            coords={"y": [0.0], "x": [0.0]},
        )

    monkeypatch.setattr(zarr_store, "open_dataset", _spy)
    datasets.open_datasets(cfg)
    assert set(seen) == set(datasets._DATASET_KEYS)

    seen.clear()
    hydrate._open_layer_store(cfg, "pixel_area_zarr")
    assert seen == ["pixel_area"]


# ── integrity outcomes ───────────────────────────────────────────────────────────────────────────────────────

def test_outcome_filled(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    read_band(cfg)
    assert zarr_store.FILLED in zarr_store.recent_outcomes()


def test_outcome_hit(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    read_band(cfg)
    zarr_store.reset_outcomes()
    read_band(cfg)
    assert zarr_store.HIT in zarr_store.recent_outcomes()


def test_outcome_absent_recorded(tmp_path):
    srv, src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    # A chunk absent at the source: remove it from the served bucket tree.
    chunk = src / f"{KEY}.zarr" / "band_data" / "c" / "0" / "0"
    assert chunk.exists()
    chunk.unlink()

    read_band(cfg)
    assert zarr_store.ABSENT_RECORDED in zarr_store.recent_outcomes()

    srv.requests.clear()
    read_band(cfg)
    assert _chunk_get_count(srv) == 0, "an absent chunk is recorded, so the re-read is not billed"


def test_outcome_not_stored_low_disk(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv, min_free_gb=1_000_000_000.0)
    out = read_band(cfg)
    assert zarr_store.NOT_STORED_LOW_DISK in zarr_store.recent_outcomes()
    np.testing.assert_array_equal(out, np.arange(16, dtype=np.float32).reshape(4, 4))
    chunk_files = [p for p in Path(cfg.datasets.zarr_store.root).rglob("*") if p.is_file() and p.suffix != ".json"]
    assert chunk_files == [], "below the reserve a chunk is served but never stored"


def test_outcome_metadata_mismatch_bypass(tmp_path):
    srv, src = make_source(tmp_path, values=np.zeros((4, 4), dtype=np.float32), attrs={"rev": "1"})
    cfg = make_cfg(tmp_path, srv)
    first = read_band(cfg)
    np.testing.assert_array_equal(first, np.zeros((4, 4), dtype=np.float32))

    # The source store is rewritten in place: same path, changed metadata and bytes.
    write_zarr(src / f"{KEY}.zarr", np.ones((4, 4), dtype=np.float32), attrs={"rev": "2"})
    zarr_store.reset_outcomes()
    second = read_band(cfg)

    assert zarr_store.METADATA_MISMATCH_BYPASS in zarr_store.recent_outcomes()
    np.testing.assert_array_equal(second, np.ones((4, 4), dtype=np.float32))


def test_metadata_mismatch_clears_absent_markers(tmp_path):
    """A metadata mismatch must clear the absent markers WITH the chunks. A chunk that was recorded absent
    and is present at the rewritten source must read the SOURCE bytes on the third read, never the fill value."""
    srv, src = make_source(tmp_path, values=np.zeros((4, 4), dtype=np.float32), attrs={"rev": "1"})
    cfg = make_cfg(tmp_path, srv)
    chunk = src / f"{KEY}.zarr" / "band_data" / "c" / "0" / "0"
    assert chunk.exists()
    chunk.unlink()  # absent at the source: the first read records it absent

    first = read_band(cfg)
    assert zarr_store.ABSENT_RECORDED in zarr_store.recent_outcomes()
    assert np.isnan(first).all(), "an absent source chunk reads as the fill value"

    # The source is rewritten in place: same path, new metadata (a mismatch) and the chunk now present.
    write_zarr(src / f"{KEY}.zarr", np.ones((4, 4), dtype=np.float32), attrs={"rev": "2"})
    zarr_store.reset_outcomes()
    second = read_band(cfg)
    assert zarr_store.METADATA_MISMATCH_BYPASS in zarr_store.recent_outcomes()
    np.testing.assert_array_equal(second, np.ones((4, 4), dtype=np.float32))

    # Third read: no mismatch now, so the store is used again. The absent marker from the first read must NOT
    # survive the invalidation, or the chunk now present at the rewritten source reads as the fill value.
    third = read_band(cfg)
    np.testing.assert_array_equal(
        third, np.ones((4, 4), dtype=np.float32),
        "the chunk is present at the rewritten source: it must read the source bytes, never the fill value",
    )


def test_metadata_mismatch_failed_invalidation_is_stale(tmp_path, monkeypatch, caplog):
    """A clear that FAILS is a persistent state, not a log line. When rmtree raises during a metadata
    mismatch the sidecar carries `stale` and NOT the new digests; the next open bypasses the stale chunks and
    reads the SOURCE bytes. Once the clear succeeds the flag is dropped and the store fills again."""
    srv, src = make_source(tmp_path, values=np.zeros((4, 4), dtype=np.float32), attrs={"rev": "1"})
    cfg = make_cfg(tmp_path, srv)
    first = read_band(cfg)
    np.testing.assert_array_equal(first, np.zeros((4, 4), dtype=np.float32))

    store_dir = _shared_dir(cfg)
    meta_path = store_dir.parent / f"{store_dir.name}.meta.json"
    absent_dir = store_dir.parent / f"{store_dir.name}.absent"

    real_rmtree = shutil.rmtree
    fail = {"on": True}

    def _rmtree(path, *args, **kwargs):
        if fail["on"] and Path(path) in (store_dir, absent_dir):
            raise OSError("simulated file lock")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(zarr_store.shutil, "rmtree", _rmtree)

    # The source is rewritten in place: same path, new metadata (a mismatch) and new bytes.
    write_zarr(src / f"{KEY}.zarr", np.ones((4, 4), dtype=np.float32), attrs={"rev": "2"})

    zarr_store.reset_outcomes()
    with caplog.at_level(logging.WARNING, logger="app.core.zarr_store"):
        second = read_band(cfg)
    assert zarr_store.METADATA_MISMATCH_BYPASS in zarr_store.recent_outcomes()
    assert any("metadata mismatch" in r.message for r in caplog.records), "the bypass is logged loudly"
    np.testing.assert_array_equal(second, np.ones((4, 4), dtype=np.float32))

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assert meta.get("stale") is True, "a failed clear is recorded as a persistent state in the sidecar"
    assert not meta.get("metadata"), "the sidecar must not take the new digests after a failed clear"

    # The NEXT open: the stale store is bypassed and the clear is retried; the rewritten source's bytes are read.
    zarr_store.reset_outcomes()
    third = read_band(cfg)
    np.testing.assert_array_equal(
        third, np.ones((4, 4), dtype=np.float32), "the stale chunks must never be served"
    )
    assert zarr_store.HIT not in zarr_store.recent_outcomes()
    assert json.loads(meta_path.read_text(encoding="utf-8")).get("stale") is True

    # Let the clear succeed: the following open clears the store, drops `stale` and fills again.
    fail["on"] = False
    zarr_store.reset_outcomes()
    fourth = read_band(cfg)
    np.testing.assert_array_equal(fourth, np.ones((4, 4), dtype=np.float32))
    assert zarr_store.FILLED in zarr_store.recent_outcomes(), "a successful clear lets the store fill again"
    assert not json.loads(meta_path.read_text(encoding="utf-8")).get("stale")


def test_byte_identity(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    cold = read_band(cfg)
    warm = read_band(cfg)
    direct = np.asarray(
        xr.open_zarr(
            store=FsspecStore.from_url(f"s3://{BUCKET}/{KEY}.zarr", storage_options=s3_options(srv.endpoint_url)),
            consolidated=False,
        ).band_data.values
    )
    np.testing.assert_array_equal(cold, warm)
    np.testing.assert_array_equal(cold, direct)
    assert cold.dtype == warm.dtype == direct.dtype


def test_interrupted_write(tmp_path, monkeypatch):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    expected = read_band(cfg)

    real_set = zarr_store.LocalStore.set

    async def _torn(self, key, value):
        partial = Path(self.root) / (key + ".partial")
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"torn")
        raise OSError("interrupted mid-write")

    # Clear the store so the next read is a miss, then interrupt the store write.
    for store_dir in [p for p in Path(cfg.datasets.zarr_store.root).rglob("*") if p.is_dir() and p.name == "0"]:
        shutil.rmtree(store_dir.parent.parent, ignore_errors=True)

    monkeypatch.setattr(zarr_store.LocalStore, "set", _torn)
    out = read_band(cfg)
    np.testing.assert_array_equal(out, expected, "a torn write still serves the source bytes unchanged")

    monkeypatch.setattr(zarr_store.LocalStore, "set", real_set)
    zarr_store.reset_outcomes()
    out2 = read_band(cfg)
    np.testing.assert_array_equal(out2, expected)
    assert zarr_store.FILLED in zarr_store.recent_outcomes()


def test_concurrent_fill_threads(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    expected = np.arange(16, dtype=np.float32).reshape(4, 4)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in [pool.submit(read_band, cfg) for _ in range(2)]]

    np.testing.assert_array_equal(results[0], expected)
    np.testing.assert_array_equal(results[1], expected)


def test_concurrent_fill_processes(tmp_path):
    srv, _src = make_source(tmp_path)
    payload = {
        "repo_root": str(Path.cwd()),
        "endpoint": srv.endpoint_url,
        "root_uri": f"s3://{BUCKET}",
        "uri": f"s3://{BUCKET}/{KEY}.zarr",
        "cfg_key": KEY,
        "store_root": str(tmp_path / "zstore"),
        "cache_dir": str(tmp_path / "cache"),
        # The child's own scratch working dir: a spawn child inherits no fixture (see process_worker).
        "runtime_data_dir": str(tmp_path / "child-runtime"),
    }
    ctx = mp.get_context("spawn")
    with ctx.Pool(2) as pool:
        results = pool.map(process_worker, [payload, payload])

    expected = np.arange(16, dtype=np.float32).reshape(4, 4)
    np.testing.assert_array_equal(np.asarray(results[0]), expected)
    np.testing.assert_array_equal(np.asarray(results[1]), expected)


# ── configuration ──────────────────────────────────────────────────────────────────────────────────────────

def test_config_defaults(tmp_path):
    cfg = AppConfig(datasets=DatasetConfig(uris={}, cache_dir=str(tmp_path / "cache")))
    assert cfg.datasets.zarr_store.max_gb == 50.0
    assert cfg.datasets.zarr_store.min_free_gb == 10.0
    assert zarr_store.store_root(cfg) == Path(tmp_path / "cache") / ".zarr-store"


def test_max_gb_live(tmp_path):
    srv, _src = make_source(tmp_path)
    cfg = make_cfg(tmp_path, srv)
    overlay = tmp_path / "runtime-overlay.yaml"
    cfg._load_resolved_paths = {"overlay_path": str(overlay)}

    overlay.write_text("datasets:\n  zarr_store: {max_gb: 1}\n", encoding="utf-8")
    assert zarr_store.max_gb(cfg) == 1.0

    overlay.write_text("datasets:\n  zarr_store: {max_gb: 7}\n", encoding="utf-8")
    assert zarr_store.max_gb(cfg) == 7.0, "a changed overlay max takes effect at the next pass without restart"


# ── eviction ─────────────────────────────────────────────────────────────────────────────────────────────────

def _cap_gb(size_bytes: int) -> float:
    return size_bytes / GIB


def test_eviction_order(tmp_path, monkeypatch):
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "current")
    root = tmp_path / "zstore"
    make_store(root, "int_dist", "undated")                                     # neither date -> OLDEST
    make_store(root, "int_dist", "by-first-cached", first_cached="2026-01-01T00:00:00+00:00")
    make_store(root, "int_dist", "by-version", version_date="2026-05-01")
    make_store(root, "sbtn_area", "sbtn-old", version_date="2026-02-01")
    make_store(root, "jrc_area", "jrc-old", version_date="2026-06-01")
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root,
                   max_gb=_cap_gb(3500))

    zarr_store.enforce(cfg)

    # tier 1 (alerts) oldest first: the undated store, then the first_cached one; stop at the cap.
    assert not (root / "int_dist" / "undated").exists()
    assert not (root / "int_dist" / "by-first-cached").exists()
    assert (root / "int_dist" / "by-version").exists()
    assert (root / "sbtn_area" / "sbtn-old").exists()
    assert (root / "jrc_area" / "jrc-old").exists()

    # A lower cap now continues into tier 2, oldest first.
    cfg.datasets.zarr_store.max_gb = _cap_gb(1500)
    zarr_store.enforce(cfg)
    assert not (root / "int_dist" / "by-version").exists()
    assert not (root / "sbtn_area" / "sbtn-old").exists()
    assert (root / "jrc_area" / "jrc-old").exists()


def test_eviction_spares_protected(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "app.core.cache_identity.source_identity",
        lambda cfg, key: {"sbtn_area": "cur-sbtn", "pixel_area": "cur-pixel"}.get(key, "other"),
    )
    root = tmp_path / "zstore"
    make_store(root, "int_dist", "alert-normal", version_date="2026-01-01")
    in_use_dir = make_store(root, "int_dist", "alert-in-use", version_date="2026-01-02")
    make_store(root, "sbtn_area", "cur-sbtn", version_date="2026-01-01")
    make_store(root, "pixel_area", "cur-pixel", version_date="2026-01-01")
    cfg = make_cfg(tmp_path, srv=None, keys=("pixel_area", "sbtn_area"), storage_options={},
                   root=root, max_gb=_cap_gb(1))
    zarr_store._acquire_lease(cfg, in_use_dir)

    zarr_store.enforce(cfg)

    assert not (root / "int_dist" / "alert-normal").exists()
    assert in_use_dir.exists(), "a store in use is never evicted"
    assert (root / "sbtn_area" / "cur-sbtn").exists(), "a current non-alert store is never evicted"
    assert (root / "pixel_area" / "cur-pixel").exists(), "pixel_area is never auto-evicted"


def test_eviction_runs_on_job_end_and_startup(tmp_path, monkeypatch):
    srv, _src = make_source(tmp_path)
    root = tmp_path / "zstore"
    make_store(root, "int_dist", "alert-old", version_date="2026-01-01")
    cfg = make_cfg(tmp_path, srv, root=root, max_gb=_cap_gb(1))
    cfg.output.duckdb_path = str(tmp_path / "results.duckdb")  # the lifespan below opens the display DB: not in cwd
    cfg.output.csv_dir = str(tmp_path / "exports")

    # Job end: the metering block is the boundary; its exit runs one pass for the registered cfg.
    from app.core import s3meter

    with s3meter.metering("list-1", "analysis"):
        zarr_store.open_dataset(cfg, KEY)
    assert not (root / "int_dist" / "alert-old").exists(), "the metering-block exit runs an eviction pass"

    # Startup: the app lifespan runs one pass next to hydrate.reconcile_cache.
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.main import create_app

    calls: list = []
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(zarr_store, "enforce", lambda c: calls.append(c))
    with TestClient(create_app()):
        pass
    assert calls, "startup runs an eviction pass"


# ── inventory and delete ─────────────────────────────────────────────────────────────────────────────────────


# ── no credential on disk ──────────────────────────────────────────────────────────────────────────────────


# ── a walk measures a copy completely, or says it did not ────────────────────────────────────────────────────


# ── a copy is never dated by its row's creation day ──────────────────────────────────────────────────────────
