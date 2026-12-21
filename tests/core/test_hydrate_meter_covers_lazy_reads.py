# SPDX-License-Identifier: Apache-2.0
"""The hydrate meter spans the open AND the lazy chunk reads after it (clip, to_zarr, source copy,
extent), at each of the five `_open_layer_store` callers. The independent oracle is the fake S3 server's own request
log (tests/fakes3.py), compared to the metered rows by count equality."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from shapely.geometry import Polygon, box

from app import tier_contract as tc
from app.core import datasets, hydrate, s3meter, vizgrid, vizgrid_cellstate, vizgrid_native, zarr_store
from app.results import dbconnect
from tests.fakes3 import start_in_thread
from tests.zarr_store_support import BUCKET, make_cfg

pytestmark = pytest.mark.register

CFG_KEY = "tcl_year"
DS_KEY = "tcl_zarr"
PITCH = tc.LATTICE_PITCH_DEG
POLY = Polygon([(-179.9992, 79.9992), (-179.9984, 79.9992), (-179.9988, 79.9996)])
GEOM = box(-179.9990, 79.9965, -179.9970, 79.9995)      # inside the source below


def _source(root: Path) -> None:
    """A lattice-aligned, 8x8-chunked tcl source: 40 rows x 32 cols from global row 100000."""
    y = 90.0 - (100_000 + np.arange(40) + 0.5) * PITCH
    x = -180.0 + (np.arange(32) + 0.5) * PITCH
    data = np.full((40, 32), 3.0, dtype="float32")
    ds = xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})
    ds.to_zarr(str(root / f"{CFG_KEY}.zarr"), mode="w", consolidated=False,
               encoding={"band_data": {"chunks": (8, 8)}})


@pytest.fixture
def env(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _source(src)
    srv = start_in_thread(src, BUCKET)
    cfg = make_cfg(tmp_path, srv, keys=(CFG_KEY,))
    cfg.output.duckdb_path = str(tmp_path / "results.duckdb")
    zarr_store.reset_outcomes()
    zarr_store.release_leases()
    yield cfg, srv
    zarr_store.release_leases()
    srv.shutdown()


def _hydrate_rows(cfg):
    if not Path(cfg.output.duckdb_path).exists():          # nothing was ever written
        return []
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        return con.execute("SELECT phase, dataset, op, requests, bytes, list_id FROM s3_metering "
                           "WHERE list_id IS NULL AND phase = 'hydrate'").fetchall()
    except Exception:  # noqa: BLE001 - no table yet: no row was written
        return []
    finally:
        con.close()


def _metered(cfg) -> int:
    return sum(r[3] for r in _hydrate_rows(cfg) if r[2] != s3meter.CACHE_OP)


def _served(srv) -> int:
    return len(srv.requests)


def _chunk_gets(srv) -> int:
    return len([r for r in srv.requests if r["method"] == "GET" and "/c/" in r["path"]])


def _prime_identity(cfg, srv):
    """Resolve the edition (it may touch the store), then start the oracle and the rows from zero."""
    edition = vizgrid.current_edition(cfg, "tcl")
    srv.requests.clear()
    return edition


def _site_rehydrate(cfg, _srv, _edition):
    hydrate.rehydrate_window(cfg, DS_KEY, GEOM)


def _site_hydrate_window(cfg, _srv, _edition):
    hydrate.hydrate_window(cfg, DS_KEY, GEOM, local_first=True)


def _site_read_layer_window(cfg, _srv, _edition):
    datasets.read_layer_window(cfg, DS_KEY, GEOM, allow_source=True)


def _site_ensure_native(cfg, _srv, edition):
    assert vizgrid.ensure_native(cfg, "tcl", edition, vizgrid.footprint(POLY)).outcome == "stored"


def _site_cellstate(cfg, _srv, _edition):
    assert vizgrid_cellstate._source_extent_meets(cfg, "tcl", vizgrid.footprint(POLY)) is True


SITES = {
    "rehydrate_window": _site_rehydrate,
    "hydrate_window": _site_hydrate_window,
    "read_layer_window": _site_read_layer_window,
    "ensure_native": _site_ensure_native,
    "source_extent_meets": _site_cellstate,
}


@pytest.mark.parametrize("site", list(SITES))
def test_outside_a_meter_the_hydrate_rows_equal_the_served_gets(env, site):
    cfg, srv = env
    edition = _prime_identity(cfg, srv)
    SITES[site](cfg, srv, edition)
    served = _served(srv)
    assert served > 0
    assert _metered(cfg) == served, (site, _hydrate_rows(cfg), srv.requests)
    if site != "source_extent_meets":                       # the extent read touches coordinates only
        assert _chunk_gets(srv) > 0, "the fixture must make the read after the open issue chunk GETs"


@pytest.mark.parametrize("site", list(SITES))
def test_inside_an_outer_meter_the_reads_land_in_the_outer_meter_only(env, site):
    cfg, srv = env
    edition = _prime_identity(cfg, srv)
    with s3meter.metering("L1", "precompute") as outer:
        SITES[site](cfg, srv, edition)
        counted = outer.totals()["requests"]
    served = _served(srv)
    assert served > 0 and counted == served
    assert _hydrate_rows(cfg) == []


def test_the_lease_taken_by_the_open_lives_through_the_last_read_and_is_gone_after(env, monkeypatch):
    cfg, srv = env
    edition = _prime_identity(cfg, srv)
    seen: list[bool] = []
    real = vizgrid.read_source_copy

    def spy(layer, ds, extent, win):
        meter = s3meter.active()
        seen.append(bool(meter is not None and meter.zarr_leases and all(p.exists() for p in meter.zarr_leases)))
        out = real(layer, ds, extent, win)
        seen.append(bool(meter.zarr_leases and all(p.exists() for p in meter.zarr_leases)))
        return out

    monkeypatch.setattr(vizgrid_native, "read_source_copy", spy)
    leases: list = []
    real_exit = zarr_store.on_metering_exit
    monkeypatch.setattr(zarr_store, "on_metering_exit",
                        lambda meter=None: (leases.extend(getattr(meter, "zarr_leases", [])), real_exit(meter))[1])
    _site_ensure_native(cfg, srv, edition)
    assert seen == [True, True]
    assert leases and not any(p.exists() for p in leases)


def test_hydrate_window_local_first_holds_its_lease_through_the_write(env, monkeypatch):
    cfg, srv = env
    _prime_identity(cfg, srv)
    states: list[bool] = []
    real = xr.Dataset.to_zarr

    def spy(self, *a, **k):
        meter = s3meter.active()
        states.append(bool(meter is not None and meter.zarr_leases and all(p.exists() for p in meter.zarr_leases)))
        return real(self, *a, **k)

    monkeypatch.setattr(xr.Dataset, "to_zarr", spy)
    leases: list = []
    real_exit = zarr_store.on_metering_exit
    monkeypatch.setattr(zarr_store, "on_metering_exit",
                        lambda meter=None: (leases.extend(getattr(meter, "zarr_leases", [])), real_exit(meter))[1])
    _site_hydrate_window(cfg, srv, None)
    assert states == [True]
    assert leases and not any(p.exists() for p in leases)


def test_an_unreadable_source_still_answers_true_and_writes_its_open_rows(env, monkeypatch):
    cfg, srv = env
    srv.requests.clear()
    real = hydrate._open_layer_store

    def boom_after_open(cfg_, ds_key, **k):
        real(cfg_, ds_key, **k)
        raise OSError("unreadable after the open")

    monkeypatch.setattr(hydrate, "_open_layer_store", boom_after_open)
    assert vizgrid_cellstate._source_extent_meets(cfg, "tcl", vizgrid.footprint(POLY)) is True
    assert _served(srv) > 0 and _metered(cfg) == _served(srv)
