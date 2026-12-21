# SPDX-License-Identifier: Apache-2.0
"""A fresh install reads a main dataset from WRI online until it has a source or a local folder."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import xarray as xr

from app.config import AppConfig, DatasetConfig, DatasetSourceS3, resolved_uri
from app.core import sourceconfig, upstream, versions
from app.core.datasets import _DATASET_KEYS, DatasetsMissing, open_datasets

pytestmark = pytest.mark.register

_KEYS = tuple(_DATASET_KEYS)


def _cfg(tmp_path: Path, *, root: str | None = None) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root=root or str(tmp_path / "data" / "current"),
            uris={key: "{root}/test.zarr" for key in _KEYS},
            source_store_path=str(tmp_path / "state" / "source_config.json"),
        )
    )


def _snapshot(cfg: AppConfig, *, read_at: str | None = "2026-01-01T00:00:00Z") -> None:
    upstream._write_snapshot(
        cfg,
        {
            "manifest_uri": cfg.datasets.upstream.manifest_uri,
            "read_at": read_at,
            "zarrs": [
                {"name": name, "location": f"s3://wri/{key}.zarr"}
                for key, name in cfg.datasets.upstream.entries.items()
            ],
        },
    )


def test_new_install_defaults_to_wri_online(tmp_path):
    cfg = _cfg(tmp_path)
    _snapshot(cfg)

    source = sourceconfig.effective_source(cfg, "pixel_area")

    assert source.source_kind == "s3"
    assert source.location == "s3://wri/pixel_area.zarr"
    assert source.requester_pays is True
    assert source.location_origin == "default"


def test_existing_overlay_untouched(tmp_path):
    cfg = _cfg(tmp_path)
    _snapshot(cfg)
    sourceconfig.persist_source(
        cfg,
        "pixel_area",
        DatasetSourceS3(source_kind="s3", location="s3://mine/pixel_area.zarr", requester_pays=False),
    )

    source = sourceconfig.effective_source(cfg, "pixel_area")

    assert source.location == "s3://mine/pixel_area.zarr"
    assert source.location_origin == "store"
    assert source.requester_pays is False


def test_existing_local_folder_honored(tmp_path):
    cfg = _cfg(tmp_path)
    local = Path(resolved_uri(cfg.datasets, "pixel_area"))
    local.mkdir(parents=True)
    _snapshot(cfg)

    assert sourceconfig.wri_default_applies(cfg, "pixel_area") is False
    source = sourceconfig.effective_source(cfg, "pixel_area")

    assert source.source_kind == "local"
    assert source.location == str(local)
    assert source.location_origin == "config"


def _fake_dataset() -> xr.Dataset:
    return xr.Dataset(
        {
            "band_data": (("y", "x"), np.zeros((1, 1), dtype=np.float32)),
            "alert_date": (("y", "x"), np.ones((1, 1), dtype=np.int32)),
        },
        coords={"y": [0.0], "x": [0.0]},
    )


def test_first_open_reads_manifest_once(tmp_path, monkeypatch):
    opened: list[str] = []

    def _open(cfg, cfg_key, *, source=None, local_first=False):
        chosen = source or sourceconfig.effective_source(cfg, cfg_key)
        if chosen.source_kind == "local":
            raise FileNotFoundError(chosen.location)
        opened.append(chosen.location)
        return _fake_dataset()

    monkeypatch.setattr("app.core.zarr_store.open_dataset", _open)

    cfg = _cfg(tmp_path / "success")
    reads: list[int] = []

    def _read(cfg, *, form_credential=None):
        reads.append(1)
        _snapshot(cfg)
        return upstream.load_snapshot(cfg)

    monkeypatch.setattr(upstream, "read_manifest", _read)
    out = open_datasets(cfg)

    assert len(reads) == 1
    assert set(out) == set(_DATASET_KEYS.values())
    assert len(opened) == len(_KEYS)
    assert all(location.startswith("s3://wri/") for location in opened)

    cfg = _cfg(tmp_path / "failure")
    failed_reads: list[int] = []

    def _fail(cfg, *, form_credential=None):
        failed_reads.append(1)
        raise RuntimeError("manifest unreadable")

    monkeypatch.setattr(upstream, "read_manifest", _fail)
    with pytest.raises(DatasetsMissing) as excinfo:
        open_datasets(cfg)

    assert excinfo.value.dataset == "pixel_area"
    assert len(failed_reads) == 1


def test_read_without_the_entry_stays_datasets_missing(tmp_path, monkeypatch):
    def _open(cfg, cfg_key, *, source=None, local_first=False):
        chosen = source or sourceconfig.effective_source(cfg, cfg_key)
        raise FileNotFoundError(chosen.location)

    monkeypatch.setattr("app.core.zarr_store.open_dataset", _open)

    cfg = _cfg(tmp_path)
    reads: list[int] = []

    def _read(cfg, *, form_credential=None):
        reads.append(1)
        upstream._write_snapshot(
            cfg,
            {
                "manifest_uri": cfg.datasets.upstream.manifest_uri,
                "read_at": "2026-01-01T00:00:00Z",
                "zarrs": [],
            },
        )
        return upstream.load_snapshot(cfg)

    monkeypatch.setattr(upstream, "read_manifest", _read)

    with pytest.raises(DatasetsMissing) as excinfo:
        open_datasets(cfg)

    assert excinfo.value.dataset == "pixel_area"
    assert len(reads) == 1


def test_no_snapshot_does_not_recurse(tmp_path):
    cfg = _cfg(tmp_path)

    assert sourceconfig.wri_default_applies(cfg, "pixel_area") is True
    source = sourceconfig.effective_source(cfg, "pixel_area")

    assert source.source_kind == "local"
    assert source.location == resolved_uri(cfg.datasets, "pixel_area")
    assert source.location_origin == "config"
    assert versions.latest_remote_location(cfg, "pixel_area") is None
