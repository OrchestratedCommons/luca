# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import inspect
import json
import os
import shutil
import stat
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from fastapi.testclient import TestClient
from shapely.geometry import box

from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig
from app.core import hydrate
from app.core.refresh import recompute_list

pytestmark = pytest.mark.register


def _write_band_source(path: Path, fill: float = 7.0) -> None:
    y = np.array([4.0, 3.0, 2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0], dtype=float)
    data = np.full((len(y), len(x)), fill, dtype=np.float32)
    xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x}).to_zarr(str(path), mode="w")


def _cfg(tmp_path: Path) -> AppConfig:
    src = tmp_path / "src"
    src.mkdir(parents=True, exist_ok=True)
    _write_band_source(src / "sbtn.zarr")
    return AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris={"sbtn_area": "{root}/sbtn.zarr"},
            cache_dir=str(tmp_path / "cache"),
            version_id="v1",
        )
    )


def _pointer(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_startup_uses_live_config(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)  # the default relative results.duckdb/exports land here, not in the repo root
    cfg1 = tmp_path / "cfg1.yaml"
    cfg2 = tmp_path / "cfg2.yaml"
    cfg1.write_text("datasets:\n  uris: {}\n  cache_dir: ./cache-one\n", encoding="utf-8")
    cfg2.write_text("datasets:\n  uris: {}\n  cache_dir: ./cache-two\n", encoding="utf-8")

    monkeypatch.setenv("CONFIG_PATH", str(cfg1))
    deps.get_config.cache_clear()
    _ = deps.get_config()  # prime the lru_cache with cfg1

    seen: list[str] = []

    def _capture(cfg):
        seen.append(cfg.datasets.cache_dir)

    monkeypatch.setenv("CONFIG_PATH", str(cfg2))
    monkeypatch.setattr(hydrate, "reconcile_cache", _capture)

    app = create_app()
    with TestClient(app):
        pass

    assert seen == ["./cache-two"]


def test_stale_current_pointer_rebuilds(tmp_path):
    cfg = _cfg(tmp_path)
    geom = box(1.5, 1.5, 4.5, 3.5)

    first = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    ptr_path = first.parent.parent / "CURRENT"

    # Corrupt state: CURRENT points to a missing store.
    shutil.rmtree(first)

    rebuilt = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    assert rebuilt.exists()
    assert rebuilt != first
    assert _pointer(ptr_path)["version"] == rebuilt.parent.name


def test_reconcile_repairs_missing_current_dir(tmp_path):
    cfg = _cfg(tmp_path)
    geom = box(1.5, 1.5, 4.5, 3.5)

    store = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    window_dir = store.parent.parent
    token = store.parent.name

    # Remove the live version dir and keep the stale CURRENT + manifest entry.
    shutil.rmtree(window_dir / token)

    hydrate.reconcile_cache(cfg)

    assert not (window_dir / "CURRENT").exists(), "missing CURRENT dir must be surfaced"
    entries = hydrate.load_manifest(cfg).get("entries", [])
    assert not any(e.get("version") == token for e in entries)

    rebuilt = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    assert rebuilt.exists()


def test_reconcile_records_unrecorded_flip(tmp_path):
    cfg = _cfg(tmp_path)
    geom = box(1.5, 1.5, 4.5, 3.5)
    store = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)

    window_dir = store.parent.parent
    token = _pointer(window_dir / "CURRENT")["version"]

    manifest = hydrate.load_manifest(cfg)
    manifest["entries"] = [
        e for e in manifest.get("entries", []) if not (e.get("ds_key") == "sbtn_area_zarr" and e.get("version") == token)
    ]
    hydrate.save_manifest(cfg, manifest)

    hydrate.reconcile_cache(cfg)

    entries = hydrate.load_manifest(cfg).get("entries", [])
    assert any(e.get("ds_key") == "sbtn_area_zarr" and e.get("version") == token for e in entries)


def test_rmtree_readonly_cleanup_no_leak(tmp_path):
    cfg = _cfg(tmp_path)
    geom = box(1.5, 1.5, 4.5, 3.5)
    existing = hydrate.hydrate_window(cfg, "sbtn_area_zarr", geom)
    window_dir = existing.parent.parent

    before = sorted(p.name for p in window_dir.glob("v-*"))

    def _build_readonly(store_path: Path) -> None:
        _write_band_source(store_path, fill=9.0)
        for p in sorted(store_path.rglob("*")):
            if p.is_file():
                os.chmod(p, stat.S_IRUSR)
            elif p.is_dir():
                os.chmod(p, stat.S_IRUSR | stat.S_IXUSR)
        os.chmod(store_path, stat.S_IRUSR | stat.S_IXUSR)

    out = hydrate._publish_version(
        cfg,
        "sbtn_area_zarr",
        geom,
        "v1",
        _build_readonly,
        replace=False,
    )
    assert out == existing

    after = sorted(p.name for p in window_dir.glob("v-*"))
    assert after == before, "read-only temp version dir must be cleaned up"


def test_recompute_list_seam_signature_stable():
    sig = inspect.signature(recompute_list)
    assert "datasets" in sig.parameters
    assert sig.parameters["datasets"].kind is inspect.Parameter.KEYWORD_ONLY
