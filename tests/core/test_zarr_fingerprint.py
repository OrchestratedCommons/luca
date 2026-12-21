# SPDX-License-Identifier: Apache-2.0
"""The app's zarr fingerprint equals the value of WRI's published hash_zarr.py on the same store."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import numpy as np
import zarr

from app.core import versions
from app.core.zarr_fingerprint import fingerprint

ROOT = Path(__file__).resolve().parents[2]
WRI_DIR = ROOT / "third_party" / "gnw-self-hosted-monitoring"


def _wri_hash_zarr():
    spec = importlib.util.spec_from_file_location("wri_hash_zarr", WRI_DIR / "hash_zarr.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.hash_zarr


def _synthetic_store(path: Path) -> Path:
    arr = zarr.open_array(str(path), mode="w", shape=(64, 64), chunks=(16, 16), dtype="uint8")
    arr[:] = np.arange(64 * 64, dtype=np.uint32).reshape(64, 64) % 251
    return path


def test_fingerprint_matches_wri_hash_zarr(tmp_path):
    store = _synthetic_store(tmp_path / "synthetic.zarr")
    expected = _wri_hash_zarr()(str(store))
    entries = [(p.relative_to(store).as_posix(), p.stat().st_size) for p in store.rglob("*") if p.is_file()]
    assert fingerprint(entries, lambda rel: (store / rel).read_bytes()) == expected
    assert versions.scan_folder(store)["local_fingerprint"] == expected


def test_fingerprint_changes_when_a_chunk_is_missing(tmp_path):
    store = _synthetic_store(tmp_path / "synthetic.zarr")
    before = _wri_hash_zarr()(str(store))
    chunk = next(p for p in sorted(store.rglob("*")) if p.is_file() and p.name not in versions.META_NAMES)
    chunk.unlink()
    assert versions.scan_folder(store)["local_fingerprint"] != before


def test_pinned_manifest_lists_the_datasets_the_app_reads():
    manifest = json.loads((WRI_DIR / "manifests" / "post2020-manifest.json").read_text())
    names = {z["name"] for z in manifest["zarrs"]}
    assert {"pixel_area_zarr", "tcl_zarr", "sbtn_area_zarr", "jrc_area_zarr", "int_dist_zarr", "tcl_drivers_zarr"} <= names
    assert all(len(z["hash"]) == 64 for z in manifest["zarrs"])


def test_upstream_reads_a_pinned_local_manifest(tmp_path, monkeypatch):
    """datasets.upstream.manifest_uri may name a local copy of WRI's manifest: read without credentials."""
    from app.config import load_config
    from app.core import upstream

    cfg = load_config("config.example.yaml")
    cfg.datasets.upstream.manifest_uri = str(WRI_DIR / "manifests" / "post2020-manifest.json")
    cfg.datasets.upstream.extra_manifests = []  # the one pinned manifest only
    monkeypatch.setattr(upstream, "_write_snapshot", lambda _cfg, snap: None)
    monkeypatch.setattr(upstream, "load_snapshot", lambda _cfg: None)
    monkeypatch.setattr(versions, "record_manifest_entries", lambda _cfg, _snap: None)
    snap = upstream.read_manifest(cfg)
    assert snap["version"] == 5
    assert {z["name"] for z in snap["zarrs"]} >= {"tcl_zarr", "int_dist_zarr"}
