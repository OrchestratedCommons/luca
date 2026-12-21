# SPDX-License-Identifier: Apache-2.0

"""Shared fixtures and helpers for the vizgrid route test modules (test_vizgrid_routes*.py)."""

from __future__ import annotations

import base64
import json
import time
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr
import zstandard

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid
from app.results import schema


PITCH = tc.LATTICE_PITCH_DEG


EPOCH = date(2014, 12, 31)


TCL_KEY = "tcl_zarr"


ALERTS_KEY = "int_dist_zarr"


SBTN_KEY = "sbtn_area_zarr"


JRC_KEY = "jrc_area_zarr"


LIST_ID = "synthetic-list-fixture"


DEFAULT_TIERS = (1, 8, 16, 64)


_ZSTD = zstandard.ZstdDecompressor()


@pytest.fixture(autouse=True)
def _clear_module_state():
    vizgrid._extents_memo.clear()
    # Tolerant on purpose: the job table may not exist, and a missing table must not stop the fixture.
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    vizgrid._extents_memo.clear()
    # Tolerant on purpose: the job table may not exist, and a missing table must not stop the fixture.
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()


@pytest.fixture(autouse=True)
def _single_process(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)


def _cfg(
    tmp_path: Path,
    *,
    tier_factors=DEFAULT_TIERS,
    grid_store_max_gb: float = 2.0,
) -> AppConfig:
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
        viz=VizConfig(
            tier_factors=list(tier_factors),
            grid_store_max_gb=grid_store_max_gb,
        ),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((nrows, ncols), dtype="float32"))},
        coords={"y": y, "x": x},
    )


def _alert_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _sources(nrows: int = 1024, ncols: int = 1024) -> dict:
    return {
        TCL_KEY: _band_source(nrows, ncols),
        ALERTS_KEY: _alert_source(nrows, ncols),
        SBTN_KEY: _band_source(nrows, ncols),
        JRC_KEY: _band_source(nrows, ncols),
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


def _bbox(geom_text: str) -> str:
    from shapely.geometry import shape

    minx, miny, maxx, maxy = shape(json.loads(geom_text)).bounds
    return f"{minx},{miny},{maxx},{maxy}"


def _db(tmp_path: Path, lists: list[dict]) -> str:
    """One display DB with the schema and every named List; `lists` entries carry their own rows."""
    path = tmp_path / "results.duckdb"
    Path(tmp_path).mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(path))
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        for spec in lists:
            rows = spec.get("locations") or [(1, _geom_native(0, 64, 0, 64))]
            con.execute(
                "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    spec["list_id"],
                    "n",
                    len(rows),
                    ["post2020", "alerts"],
                    "COMPLETE",
                    spec.get("dataset_version"),
                ],
            )
            for loc_id, geom in rows:
                con.execute(
                    "INSERT INTO post2020_results "
                    "(list_id, location_id, load_order, name, status, geometry_geojson) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    [spec["list_id"], loc_id, 0, "n", "ok", geom],
                )
            if spec.get("alerts_window") is not None:
                for loc_id, _geom in rows:
                    con.execute(
                        "INSERT INTO alerts_results "
                        "(list_id, location_id, status, window_start, window_end) VALUES (?, ?, ?, ?, ?)",
                        [spec["list_id"], loc_id, "ok", spec["alerts_window"][0], spec["alerts_window"][1]],
                    )
    finally:
        con.close()
    return str(path)


def _extents(db_path: str, list_id: str = LIST_ID):
    con = duckdb.connect(db_path)
    try:
        return vizgrid.extents(con, list_id)
    finally:
        con.close()


def _client(cfg: AppConfig, monkeypatch: pytest.MonkeyPatch, *, web_concurrency: str | None = None):
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import render as render_mod

    if web_concurrency is None:
        monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    else:
        monkeypatch.setenv("WEB_CONCURRENCY", web_concurrency)
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[render_mod.get_config] = lambda: cfg
    return TestClient(app)


def _cells(client, list_id: str, bbox: str, **params) -> tuple[int, dict]:
    query = {"factor": 16, "zoom": 12, "bbox": bbox}
    query.update({k: v for k, v in params.items() if v is not None})
    parts: list[str] = []
    for key, value in query.items():
        if isinstance(value, (list, tuple)):
            parts.extend(f"{key}={item}" for item in value)
        else:
            parts.append(f"{key}={value}")
    response = client.get(f"/api/lists/{list_id}/viz/cells?" + "&".join(parts))
    try:
        return response.status_code, response.json()
    except ValueError:
        return response.status_code, {}


def _ensure(client, list_id: str, loc_id: int, factor: int = 16) -> tuple[int, dict]:
    response = client.post(f"/api/lists/{list_id}/locations/{loc_id}/viz/ensure?factor={factor}")
    try:
        return response.status_code, response.json()
    except ValueError:
        return response.status_code, {}


def _await_job(job_id: str, timeout: float = 120.0) -> vizgrid.Job:
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = vizgrid._jobs.get(job_id)
        if job is None or job.state != vizgrid.JOB_COMPUTING:
            assert job is not None, "the job left the table"
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} never left computing")


def _layer(payload: dict, layer_id: str) -> dict:
    for entry in payload.get("layers", []):
        if entry["id"] == layer_id:
            return entry
    raise AssertionError(f"layer {layer_id!r} not in {[entry['id'] for entry in payload.get('layers', [])]}")


def _decode_chunk(chunk: dict) -> vizgrid.DecodedWire:
    raw = _ZSTD.decompress(base64.b64decode(chunk["raster"]))
    words = np.frombuffer(raw, dtype="<u2").reshape(chunk["h"], chunk["w"])
    return vizgrid.decode_wire(words, chunk["factor"])


def _word(payload: dict, layer_id: str, gr: int, gc: int, factor: int) -> int:
    """The decoded state at one GLOBAL (gr, gc) cell, from the chunk that carries it."""
    for chunk in _layer(payload, layer_id)["chunks"]:
        decoded = _decode_chunk(chunk)
        r = gr - chunk["row0"]
        c = gc - chunk["col0"]
        if 0 <= r < chunk["h"] and 0 <= c < chunk["w"]:
            return int(decoded.state[r, c])
    return -1


def _cover(payload: dict, layer_id: str, gr: int, gc: int) -> int:
    for chunk in _layer(payload, layer_id)["chunks"]:
        decoded = _decode_chunk(chunk)
        r = gr - chunk["row0"]
        c = gc - chunk["col0"]
        if 0 <= r < chunk["h"] and 0 <= c < chunk["w"]:
            return int(decoded.coverage[r, c])
    return -1


def _fill_cell(band: np.ndarray, factor: int, R: int, C: int, ncalc: int, value: float = 0.0) -> None:
    r0, c0 = R * factor, C * factor
    block = band[r0 : r0 + factor, c0 : c0 + factor]
    block[:] = 255.0
    block.flat[:ncalc] = value


def _seed_tiers(cfg, layer: str, win: tc.NativeWindow, editions: dict) -> None:
    result = vizgrid.ensure_tiers(cfg, layer, editions[layer], win)
    assert result[1].outcome in ("stored", "already_stored"), (layer, result[1].outcome)


def _all_editions(cfg) -> dict:
    return {layer: vizgrid.current_edition(cfg, layer) for layer in ("tcl", "alerts", "sbtn", "jrc")}
