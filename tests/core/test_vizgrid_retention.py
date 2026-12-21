# SPDX-License-Identifier: Apache-2.0

"""No expiry, no eviction.

Nothing but a Clear removes vizgrid data: after a 30-day clock advance, every vizgrid entry point and
every existing removal pass leaves the vizgrid tree byte-identical.
"""
from __future__ import annotations

import hashlib
import subprocess
import time
from pathlib import Path

import re

import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid, zarr_store

PITCH = tc.LATTICE_PITCH_DEG
FORBIDDEN = r"\bttl\b|\blru\b|evict|tier_cache_ttl_s|tier_cache_budget_gb"
ALLOWED_VIZGRID_FILES = {
    "app/core/vizgrid.py",
    "app/config.py",
    "app/tier_contract.py",
    "app/api/main.py",
    # The two map-grid routes live in the render router, so that ONE file joins the allowed set.
    # The forbidden-word grep below is unchanged.
    "app/api/routers/render.py",
    # The /viz-status routes' ONE switch locus `_viz_contract_for` lives in the maps router, so that
    # ONE file joins the allowed set. The forbidden-word grep is unchanged.
    "app/api/routers/maps.py",
    # The drain's vizgrid branch lives in the worker, so that ONE file joins the allowed set. The
    # forbidden-word grep is unchanged.
    "app/core/viz_worker.py",
    # The Settings "Map visualizations" routes live in the settings router and read the map store's
    # usage, inventory, pins and the four clears by name, so that ONE file joins the allowed set. The
    # wire models (`app/api/schemas.py`) and the ONE overlay key (`app/runtime_settings.py`) NAME the
    # module in prose only (no import) and are declared here for the same reason `app/config.py` is.
    # The forbidden-word grep is unchanged.
    "app/api/routers/settings.py",
    "app/api/schemas.py",
    "app/runtime_settings.py",
}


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


def _source(row_offset: int, nrows: int, ncols: int, value: float) -> xr.Dataset:
    y = 90.0 - (row_offset + np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    data = np.full((nrows, ncols), value, dtype="float32")
    return xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})


def _digest(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if path.is_file():
            out[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def test_no_expiry_no_eviction(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    cache = tmp_path / "cache"

    def _open(_cfg_, ds_key, *, local_first=False, snapshot_out=None):
        if snapshot_out is not None:
            snapshot_out.append(None)
        return _source(100_000, 500, 32, 4.0)

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)
    edition = vizgrid.current_edition(cfg, "tcl")
    win = tc.NativeWindow(100_000, 0, 100_004, 4)
    assert vizgrid.ensure_native(cfg, "tcl", edition, win).outcome == "stored"
    root = cache / "vizgrid"
    before = _digest(root)
    assert before, "the store must hold at least one chunk file"

    # ── a 30-day clock advance (vizgrid has no clock of its own) ──
    real_time = time.time
    monkeypatch.setattr(time, "time", lambda: real_time() + 30 * 86400)

    # ── every vizgrid entry point ──
    vizgrid.sweep(cfg)
    vizgrid.inventory(cfg)
    other = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_400, 0, 100_404, 4))
    assert other.outcome == "stored"
    assert _digest(root).keys() >= before.keys()

    # ── every existing removal pass, each with its own victim ──
    hydrate.reconcile_cache(cfg)

    shared = cache / ".zarr-store" / "tcl_year" / ("f" * 16)
    shared.mkdir(parents=True)
    (shared / "chunk").write_bytes(b"shared store bytes")
    monkeypatch.setattr(zarr_store, "max_gb", lambda _cfg_: 0.0)
    zarr_store.enforce(cfg)
    assert not shared.exists(), "the eviction pass must run (its own victim must go)"

    # ── every vizgrid file is byte-identical ──
    after = _digest(root)
    for rel, digest in before.items():
        assert after.get(rel) == digest, f"vizgrid file changed: {rel}"

    # ── the two source censuses: no expiry/eviction vocabulary in the map store, and no new module reaching it ──
    from tests.source_scan import files_matching, owner

    store = {rel for rel in files_matching(r"(?s).", "app/core") if rel.rsplit("/", 1)[-1].startswith("vizgrid")}
    assert "app/core/vizgrid.py" in store
    assert files_matching(FORBIDDEN, "app/core", re.I) & store == set()
    files = {owner(rel, ALLOWED_VIZGRID_FILES) for rel in files_matching("vizgrid")}
    assert files, "vizgrid.py must be found"
    assert files <= ALLOWED_VIZGRID_FILES, f"unexpected vizgrid references: {sorted(files - ALLOWED_VIZGRID_FILES)}"
