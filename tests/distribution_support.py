# SPDX-License-Identifier: Apache-2.0

"""Shared helpers for the distribution test modules (test_distribution*.py)."""

from __future__ import annotations

import io
import json
import tarfile
from http.server import SimpleHTTPRequestHandler
from pathlib import Path

import numpy as np
import xarray as xr
import zstandard

from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core import distribution


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # pragma: no cover - noise suppression
        _ = (fmt, args)


class _FakeResponse:
    def __init__(self, payload: bytes, *, resolved_url: str):
        self._stream = io.BytesIO(payload)
        self._resolved_url = resolved_url

    def read(self, size: int = -1) -> bytes:
        return self._stream.read(size)

    def geturl(self) -> str:
        return self._resolved_url

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        _ = (exc_type, exc, tb)
        return False


def _write_tcl_store(path: Path, *, value: int = 7) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    y = np.array([2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0], dtype=float)
    ds = xr.Dataset(
        {
            "band_data": (("y", "x"), np.full((2, 2), value, dtype=np.uint8)),
        },
        coords={"y": y, "x": x},
    )
    ds.to_zarr(str(path), mode="w")


def _write_intdist_store(path: Path, *, value: int = 10) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    y = np.array([2.0, 1.0], dtype=float)
    x = np.array([1.0, 2.0], dtype=float)
    ds = xr.Dataset(
        {
            "alert_date": (("y", "x"), np.full((2, 2), value, dtype=np.int32)),
            "confidence": (("y", "x"), np.full((2, 2), 3, dtype=np.int8)),
        },
        coords={"y": y, "x": x},
    )
    ds.to_zarr(str(path), mode="w")


def _sha(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _write_tar_archive(path: Path, members: list[tuple[str, bytes]]) -> None:
    with tarfile.open(path, "w") as tf:
        for name, payload in members:
            info = tarfile.TarInfo(name=name)
            info.size = len(payload)
            tf.addfile(info, io.BytesIO(payload))


def _write_tar_zst_archive(path: Path, members: list[tuple[str, bytes]]) -> None:
    tar_tmp = path.with_suffix(".tmp.tar")
    _write_tar_archive(tar_tmp, members)
    cctx = zstandard.ZstdCompressor()
    with open(tar_tmp, "rb") as src, open(path, "wb") as dst:
        cctx.copy_stream(src, dst)
    tar_tmp.unlink(missing_ok=True)


def _artifact_from_store(tmp_path: Path, *, logical: str, target_subpath: str, compression: str = "tar.zst") -> dict:
    src = tmp_path / "src" / target_subpath
    if logical == "int_dist":
        _write_intdist_store(src)
    else:
        _write_tcl_store(src)
    stage = tmp_path / "stage"
    archive = distribution._pack_store(src, stage, target_subpath, compression)
    return {
        "logical_name": logical,
        "url": archive.resolve().as_uri(),
        "compression": compression,
        "sha256": _sha(archive),
        "size_bytes": archive.stat().st_size,
        "extracted_size_bytes": distribution._tree_size(src),
        "target_subpath": target_subpath,
        "declared_constants": {"max_tcl_code": 24, "max_alert_day": 4199},
    }


def _dist_doc(*entries: dict, subset: list[str] | None = None) -> dict:
    if subset is None:
        subset = [e["logical_name"] for e in entries]
    return {
        "schema_version": 1,
        "collection": "v1",
        "scope": "extent-window",
        "subset": subset,
        "datasets": list(entries),
        "declared_constants": {"max_tcl_code": 24, "max_alert_day": 4199},
    }


def _write_dist_json(path: Path, doc: dict) -> Path:
    path.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return path


def _cfg(tmp_path: Path) -> AppConfig:
    root = tmp_path / "root"
    cache = tmp_path / "cache"
    return AppConfig(
        datasets=DatasetConfig(
            root=str(root),
            cache_dir=str(cache),
            uris={
                "tcl_year": "{root}/v5/tcl_year.zarr",
                "int_dist": "{root}/v3/intdist_date_conf.zarr",
            },
        ),
        # the version registry lives in the jobs DuckDB: keep it in the test's own directory
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
    )
