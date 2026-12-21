# SPDX-License-Identifier: Apache-2.0
"""Shared fixtures for the shared zarr store tests.

A fake S3 bucket (tests/fakes3.py) serves a small fixture zarr; every helper here builds the AppConfig a test
needs without touching a real credential or the network.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import xarray as xr

from app.config import AppConfig, DatasetConfig, DatasetSourceS3, ZarrStoreConfig
from tests.fakes3 import start_in_thread

KEY = "pixel_area"
BUCKET = "bucket"


def s3_options(endpoint: str, *, key: str = "fake-key-id", secret: str = "fake-secret") -> dict:
    return {
        "key": key,
        "secret": secret,
        "client_kwargs": {"endpoint_url": endpoint, "region_name": "us-east-1"},
        "config_kwargs": {"s3": {"addressing_style": "path"}},
    }


def write_zarr(path: Path, values, *, attrs: dict | None = None) -> None:
    arr = np.asarray(values, dtype=np.float32)
    ny, nx = arr.shape
    ds = xr.Dataset(
        {"band_data": (("y", "x"), arr)},
        coords={"y": np.arange(ny, dtype=float), "x": np.arange(nx, dtype=float)},
    )
    if attrs:
        ds.attrs.update(attrs)
    ds.to_zarr(str(path), mode="w", consolidated=False)


def make_source(tmp_path: Path, keys=(KEY,), *, values=None, attrs=None):
    """Write one fixture zarr per key under a fresh bucket root; return (server, src_root)."""
    src = Path(tmp_path) / "src"
    src.mkdir(parents=True, exist_ok=True)
    default = np.arange(16, dtype=np.float32).reshape(4, 4)
    for k in keys:
        write_zarr(src / f"{k}.zarr", values if values is not None else default, attrs=attrs)
    srv = start_in_thread(src, BUCKET)
    return srv, src


def make_cfg(
    tmp_path: Path,
    srv,
    *,
    keys=(KEY,),
    max_gb: float = 50.0,
    min_free_gb: float = 0.0,
    root: Path | None = None,
    cache_dir: Path | None = None,
    download_roots=None,
    browse_roots=None,
    storage_options: dict | None = None,
    local_sources: dict | None = None,
) -> AppConfig:
    """An S3-sourced AppConfig for `keys` pointing at the fake bucket, with the shared store under `root`."""
    uris = {k: "{root}/%s.zarr" % k for k in keys}
    sources = {}
    for k in keys:
        if local_sources and k in local_sources:
            sources[k] = {"source_kind": "local", "location": str(local_sources[k])}
        else:
            sources[k] = DatasetSourceS3(
                source_kind="s3", location=f"s3://{BUCKET}/{k}.zarr", requester_pays=True
            )
    return AppConfig(
        datasets=DatasetConfig(
            root=f"s3://{BUCKET}",
            uris=uris,
            sources=sources,
            storage_options=storage_options if storage_options is not None else s3_options(srv.endpoint_url),
            cache_dir=str(cache_dir or (Path(tmp_path) / "cache")),
            zarr_store=ZarrStoreConfig(
                root=str(root or (Path(tmp_path) / "zstore")), max_gb=max_gb, min_free_gb=min_free_gb
            ),
            download_roots=[str(p) for p in (download_roots or [])],
            browse_roots=[str(p) for p in (browse_roots or [])],
        )
    )


def make_store(root: Path, cfg_key: str, identity: str, *, size_bytes: int = 1000,
               version_date: str | None = None, first_cached: str | None = None) -> Path:
    """A fixture shared store of a known size and date: <root>/<cfg_key>/<identity>/ + its meta sidecar."""
    store_dir = Path(root) / cfg_key / identity
    store_dir.mkdir(parents=True, exist_ok=True)
    (store_dir / "chunk.bin").write_bytes(b"x" * int(size_bytes))
    meta = {"version": 1, "dataset": cfg_key, "identity": identity, "metadata": {}}
    if version_date:
        meta["version_date"] = version_date
        meta["date_source"] = "registry"
    if first_cached:
        meta["first_cached"] = first_cached
    if version_date is None and first_cached is None:
        meta["date_source"] = "unknown"
    (store_dir.parent / f"{identity}.meta.json").write_text(json.dumps(meta), encoding="utf-8")
    return store_dir


def walk_reporting_a_listing_error(*blocked: Path):
    """A stand-in for `os.walk` (patch `os.walk` with it) that delegates to the real walk and reports a listing
    failure for each of `blocked` through the `onerror` contract.

    A walk's completeness is a claim about what it could see, so the failure has to be simulated: a permission
    bit would depend on the host's user (root lists anything). The delegate is transparent for every other path,
    so a test may patch `os.walk` for the duration of one call.
    """
    targets = {Path(p).resolve() for p in blocked}
    real_walk = os.walk

    def fake_walk(top, topdown=True, onerror=None, followlinks=False):
        for dirpath, dirs, files in real_walk(top, topdown=topdown, onerror=onerror, followlinks=followlinks):
            if Path(dirpath).resolve() in targets:
                if onerror is not None:
                    onerror(PermissionError(13, "simulated unlistable directory", str(dirpath)))
                continue
            yield dirpath, dirs, files

    return fake_walk


def read_band(cfg: AppConfig, cfg_key: str = KEY) -> np.ndarray:
    from app.core import zarr_store

    return np.asarray(zarr_store.open_dataset(cfg, cfg_key).band_data.values)


def process_worker(payload: dict) -> list:
    """Top-level worker for the two-process fill test (spawn context): rebuild the cfg, open and read.

    A spawn-context child runs no pytest fixture, so nothing in tests/conftest.py reaches it: its config's
    CWD-relative runtime paths would resolve the checkout's own `data/` -- a developer's source store naming a
    different bucket -- and the open would read THAT source instead of the fixture's. `pin_child_runtime_data`
    applies the same rule a child can apply: the defaults are named from the scratch dir the parent hands over,
    and the child works from it. `pin_child_credential_sources` applies the credential-source isolation rule too,
    so the child reads no host credential store.
    """
    import sys

    sys.path.insert(0, payload["repo_root"])
    from app.config import (
        AppConfig, DatasetConfig, DatasetSourceS3, RuntimeConfig, SecurityConfig, ZarrStoreConfig,
    )
    from app.core import zarr_store
    from tests.runtime_data_paths import pin_child_credential_sources, pin_child_runtime_data

    defaults = pin_child_runtime_data(payload["runtime_data_dir"])
    pin_child_credential_sources(payload["runtime_data_dir"])
    cfg = AppConfig(
        datasets=DatasetConfig(
            **{**defaults["DatasetConfig"], "root": payload["root_uri"], "cache_dir": payload["cache_dir"]},
            uris={payload["cfg_key"]: "{root}/%s.zarr" % payload["cfg_key"]},
            sources={payload["cfg_key"]: DatasetSourceS3(
                source_kind="s3", location=payload["uri"], requester_pays=True)},
            storage_options=s3_options(payload["endpoint"]),
            zarr_store=ZarrStoreConfig(root=payload["store_root"], max_gb=50.0, min_free_gb=0.0),
        ),
        security=SecurityConfig(**defaults["SecurityConfig"]),
        runtime=RuntimeConfig(**defaults["RuntimeConfig"]),
    )
    values = np.asarray(zarr_store.open_dataset(cfg, payload["cfg_key"]).band_data.values)
    return values.tolist()
