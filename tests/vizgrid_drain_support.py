# SPDX-License-Identifier: Apache-2.0

"""Shared fixtures and helpers for the vizgrid drain test modules (test_vizgrid_drain*.py)."""

from __future__ import annotations

import hashlib
import json
import time
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig, VizWorkerConfig
from app.core import hydrate, viz_status, viz_worker, vizgrid, vizgrid_publish
from app.results import integrity, schema


PITCH = tc.LATTICE_PITCH_DEG


EPOCH = date(2014, 12, 31)


FACTORS = (1, 8, 16, 64)


LIST_A = "synthetic-drain-a"


LIST_B = "synthetic-drain-b"


TCL_KEY = "tcl_zarr"


ALERTS_KEY = "int_dist_zarr"


SBTN_KEY = "sbtn_area_zarr"


JRC_KEY = "jrc_area_zarr"


@pytest.fixture(autouse=True)
def _clear_module_state():
    """vizgrid's process state (memos, epochs, J, the executor) and the worker's registry must not leak."""
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    vizgrid._epochs.clear()
    _clear_inflight()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    vizgrid._epochs.clear()
    _clear_inflight()


def _clear_inflight() -> None:
    viz_worker._INFLIGHT_KEYS.clear()
    viz_worker._INFLIGHT_REFS.clear()
    viz_worker._INFLIGHT_PAIRS.clear()
    viz_worker._INFLIGHT_CLAIMED_AT.clear()


@pytest.fixture(autouse=True)
def _single_process(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)


# ── fixtures and helpers ──────────────────────────────────────────────────────────────────────────────────


def _cfg(
    tmp_path: Path,
    *,
    tier_factors=FACTORS,
    grid_store_max_gb: float = 2.0,
    timeout: int = 600,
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
        viz_worker=VizWorkerConfig(per_location_timeout_s=timeout),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 1024, ncols: int = 1024, *, value: float = 0.0) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.full((nrows, ncols), value, dtype="float32"))},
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


def _sources() -> dict:
    return {
        TCL_KEY: _band_source(),
        ALERTS_KEY: _alert_source(),
        SBTN_KEY: _band_source(),
        JRC_KEY: _band_source(),
    }


class _SourceSpy:
    """The ONE source open (`hydrate._open_layer_store`), counted per dataset key."""

    def __init__(self, sources: dict, fail_for=()) -> None:
        self.sources = sources
        self.fail_for = set(fail_for)
        self.calls: list[str] = []

    def __call__(self, cfg, ds_key, *, local_first=False, snapshot_out=None):
        self.calls.append(str(ds_key))
        if ds_key in self.fail_for:
            raise OSError(f"source {ds_key} is unreadable")
        value = self.sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    def opens(self, layer: str | None = None) -> int:
        if layer is None:
            return len(self.calls)
        key = vizgrid.LAYER_DS_KEYS[layer]
        return sum(1 for call in self.calls if call == key)

    def reset(self) -> None:
        self.calls.clear()


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict, *, fail_for=()) -> _SourceSpy:
    spy = _SourceSpy(sources, fail_for)
    monkeypatch.setattr(hydrate, "_open_layer_store", spy)
    return spy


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


def _seed_db(tmp_path: Path, specs: list[dict], *, name: str = "results.duckdb") -> str:
    """A display DB with one `lists` row per spec, its post2020_results rows and its alerts rows."""
    path = str(tmp_path / name)
    Path(tmp_path).mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        for spec in specs:
            rows = spec.get("locations") or [(1, _geom_native(0, 64, 0, 64))]
            con.execute(
                "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    spec["list_id"],
                    "n",
                    len(rows),
                    spec.get("analyses", ["post2020", "alerts"]),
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
                if spec.get("alerts_window"):
                    con.execute(
                        "INSERT INTO alerts_results "
                        "(list_id, location_id, status, window_start, window_end) "
                        "VALUES (?, ?, ?, ?, ?)",
                        [spec["list_id"], loc_id, "ok", spec["alerts_window"][0], spec["alerts_window"][1]],
                    )
    finally:
        con.close()
    return path


def _tag(db: str, list_id: str, loc_id: int = 1) -> None:
    """Requested through the transition itself (never a hand-written UPDATE)."""
    con = duckdb.connect(db)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
    finally:
        con.close()


def _row(db: str, list_id: str, loc_id: int = 1) -> dict | None:
    con = duckdb.connect(db, read_only=True)
    try:
        cur = con.execute(
            "SELECT status, failure_reason, error_message, viz_contract, version_date "
            "FROM viz_status WHERE list_id = ? AND location_id = ?",
            [list_id, loc_id],
        )
        cols = [d[0] for d in cur.description]
        fetched = cur.fetchone()
        return dict(zip(cols, fetched)) if fetched else None
    finally:
        con.close()


def _alerts_state(db: str, list_id: str, loc_id: int = 1) -> str:
    con = duckdb.connect(db, read_only=True)
    try:
        return integrity.resolve_object_state(con, list_id, loc_id, analysis="alerts")
    finally:
        con.close()


def _digest(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not root.is_dir():
        return out
    for path in sorted(root.rglob("*")):
        if path.is_file():
            out[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def _native_chunk(cfg, layer: str, edition: str, R: int = 0, C: int = 0) -> Path:
    return vizgrid.store_dir(cfg, layer, edition, 1) / "c" / str(int(R)) / str(int(C))


def _sidecar(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._sidecar_path(vizgrid.store_dir(cfg, layer, edition, int(factor)), R, C)


def _pin_record(cfg, *, overrides: dict | None = None) -> str:
    """A `lists.dataset_version` record pinning every layer to the CURRENT edition."""
    payload = {
        "tcl_year": {"source_identity": vizgrid.current_edition(cfg, "tcl")},
        "int_dist": {"source_identity": vizgrid.current_edition(cfg, "alerts")},
        "sbtn_area": {"source_identity": vizgrid.current_edition(cfg, "sbtn")},
        "jrc_area": {"source_identity": vizgrid.current_edition(cfg, "jrc")},
        "__vintage__": {
            "schema": 1,
            "recorded_at": "2026-01-01T00:00:00Z",
            "profile": {"name": "__latest__"},
        },
    }
    for key, value in (overrides or {}).items():
        if value is None:
            payload.pop(key, None)
        else:
            payload[key] = value
    return json.dumps(payload)


def _mismatch_store(cfg, layer: str, edition: str) -> None:
    """A real store whose recorded extent is NOT the source's: `ensure_native` answers `store_mismatch`.

    The recorded `row_offset` is shifted by 7, so the recorded extent still OVERLAPS the footprint: a store
    that does not meet the window at all answers `already_stored` (nothing to copy), which is a different
    question.
    """
    store = vizgrid.store_dir(cfg, layer, edition, 1)
    if not vizgrid._is_store(store):
        vizgrid._create_store(cfg, layer, edition, vizgrid.SourceExtent(7, 0, 1024, 1024), None)
        return
    # An EXISTING store is poisoned in place: a second `_create_store` refuses with `_StoreMismatch`
    # (which is the refusal it is built to give), so the attrs are rewritten instead.
    path = store / "zarr.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["attributes"]["row_offset"] = int(document["attributes"]["row_offset"]) + 7
    path.write_text(json.dumps(document), encoding="utf-8")


class _PassSpy:
    """`vizgrid.run_layer_pass` seen from outside: per-layer entries with their `rederive` set.

    `opens_before` / `opens_after` are that LAYER's source-open count at the pass's entry and exit, so a
    test can scope the source-open count to one pass.
    """

    def __init__(self) -> None:
        self.entries: list[dict] = []

    def install(self, monkeypatch: pytest.MonkeyPatch, opens: _SourceSpy | None = None):
        real = vizgrid.run_layer_pass

        def layer_pass(cfg, layer, edition, win, factors, **kwargs):
            entry = {
                "layer": layer,
                "rederive": tuple(sorted(kwargs.get("rederive") or ())),
                "opens_before": opens.opens(layer) if opens is not None else None,
                "opens_after": None,
                "restarts": None,
            }
            self.entries.append(entry)
            try:
                result = real(cfg, layer, edition, win, factors, **kwargs)
            finally:
                if opens is not None:
                    entry["opens_after"] = opens.opens(layer)
            entry["restarts"] = int(result.restarts)
            return result

        monkeypatch.setattr(vizgrid, "run_layer_pass", layer_pass)
        return self

    def for_layer(self, layer: str) -> list[dict]:
        return [entry for entry in self.entries if entry["layer"] == layer]


class _LostWriter:
    """A chunk publish that REPORTS success and persists nothing."""

    def __init__(self, *, layers=None, times: int | None = 1) -> None:
        self.layers = set(layers) if layers else None
        self.times = times
        self.calls: list[tuple[str, int, int]] = []
        self.swallowed = 0

    def install(self, monkeypatch: pytest.MonkeyPatch):
        real = vizgrid._publish_chunk_file

        def publish(store, R, C, chunk, layer):
            self.calls.append((layer, int(R), int(C)))
            if (self.layers is None or layer in self.layers) and (
                self.times is None or self.swallowed < self.times
            ):
                self.swallowed += 1
                return
            return real(store, R, C, chunk, layer)

        monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)
        return self


class _OrderSpy:
    """The drain's call order: heartbeats, layer passes, read-backs and the Ready claim."""

    def __init__(self) -> None:
        self.events: list[str] = []

    def install(self, monkeypatch: pytest.MonkeyPatch):
        real_read_back = vizgrid.read_back
        real_pass = vizgrid.run_layer_pass
        real_touch = viz_status.touch_processing
        real_complete = viz_status.mark_complete
        events = self.events

        def read_back(cfg, layer, edition, geom, **kwargs):
            result = real_read_back(cfg, layer, edition, geom, **kwargs)
            events.append(f"read_back:{layer}:{result.outcome}")
            return result

        def layer_pass(cfg, layer, edition, win, factors, **kwargs):
            events.append(f"pass:{layer}")
            return real_pass(cfg, layer, edition, win, factors, **kwargs)

        def touch(con, list_id, location_id):
            events.append("heartbeat")
            return real_touch(con, list_id, location_id)

        def mark_complete(con, list_id, location_id, **kwargs):
            events.append("mark_complete")
            return real_complete(con, list_id, location_id, **kwargs)

        monkeypatch.setattr(vizgrid, "read_back", read_back)
        monkeypatch.setattr(vizgrid, "run_layer_pass", layer_pass)
        monkeypatch.setattr(viz_status, "touch_processing", touch)
        monkeypatch.setattr(viz_status, "mark_complete", mark_complete)
        return self

    def heartbeat_before_each_pass(self) -> bool:
        for index, event in enumerate(self.events):
            if event.startswith("pass:"):
                if index == 0 or self.events[index - 1] != "heartbeat":
                    return False
        return True

    def reads(self) -> list[str]:
        return [event for event in self.events if event.startswith("read_back:")]


class _MarkSpy:
    """Whether `mark_complete` was called at all."""

    def __init__(self) -> None:
        self.calls = 0

    def install(self, monkeypatch: pytest.MonkeyPatch):
        real = viz_status.mark_complete
        spy = self

        def mark_complete(con, list_id, location_id, **kwargs):
            spy.calls += 1
            return real(con, list_id, location_id, **kwargs)

        monkeypatch.setattr(viz_status, "mark_complete", mark_complete)
        return self


def _seed_stores(cfg, geom: str | None = None) -> None:
    """Build every covered layer's native + tiers through the PLAIN pass (a pre-existing store)."""
    win = vizgrid.footprint(geom or _geom_native(0, 64, 0, 64))
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        vizgrid.ensure_tiers(cfg, layer, edition, win)


def _no_pyramid(cfg) -> bool:
    # The pyramid (and `app.core.tier`) no longer exists; its root would have been `<cache_dir>/tiers`.
    return not (hydrate.cache_root(cfg) / "tiers").exists()


def _drain(cfg, list_id: str, loc_id: int = 1):
    return viz_worker.drain_one(cfg, list_id, loc_id)


def _await_job(job, timeout: float = 120.0):
    """Wait for an executor job to leave COMPUTING (the b2a idiom), then return it."""
    deadline = time.time() + timeout
    while job.state == vizgrid.JOB_COMPUTING and time.time() < deadline:
        time.sleep(0.01)
    assert job.state != vizgrid.JOB_COMPUTING, job.layer_outcomes
    return job
