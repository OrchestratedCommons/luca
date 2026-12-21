# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
import json
import threading
import time

import duckdb
import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from shapely.geometry import box, shape

from app.config import (
    AnalysisConfig,
    AppConfig,
    DatasetConfig,
    DemoConfig,
    IngestConfig,
    OutputConfig,
    VizWorkerConfig,
)
from app.core import datasets, hydrate, viz_status, viz_worker, vizgrid
from app.results import schema

pytestmark = pytest.mark.register

_DB_NAME = "u3.duckdb"
_GEOJSON = '{"type":"Polygon","coordinates":[[[1.5,1.5],[1.5,3.5],[4.5,3.5],[4.5,1.5],[1.5,1.5]]]}'


def _write_band_source(path: Path, *, fill: float = 1.0, shape: tuple[int, int] = (4, 5)) -> None:
    h, w = shape
    y = np.arange(float(h), 0.0, -1.0) + 0.5   # 4.5..1.5 — LATTICE PIXEL CENTRES at the 1-degree fixture pitch
    x = np.arange(1.0, float(w) + 1.0, 1.0) + 0.5
    data = np.full((h, w), fill, dtype=np.float32)
    xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x}).to_zarr(str(path), mode="w")


def _write_alert_source(path: Path, *, shape: tuple[int, int] = (4, 5)) -> None:
    h, w = shape
    y = np.arange(float(h), 0.0, -1.0) + 0.5   # see _write_band_source
    x = np.arange(1.0, float(w) + 1.0, 1.0) + 0.5
    xr.Dataset(
        {
            "alert_date": (("y", "x"), np.full((h, w), 10, dtype=np.int32)),
            "confidence": (("y", "x"), np.full((h, w), 3.0, dtype=np.float32)),
        },
        coords={"y": y, "x": x},
    ).to_zarr(str(path), mode="w")


def _u3_cfg(
    tmp_path: Path,
    *,
    db_path: Path,
    ladder: list[int] | None = None,
    break_all: bool = False,
    break_one: bool = False,
    partial_is_failure: bool = True,
    parity_state: str = "alerts_validated",
    **vw,
) -> AppConfig:
    src = tmp_path / "src"
    src.mkdir(parents=True, exist_ok=True)

    if not break_all:
        _write_band_source(src / "sbtn.zarr", fill=1.0)
        _write_band_source(src / "jrc.zarr", fill=1.0)
        _write_band_source(src / "tcl.zarr", fill=21.0)
        if not break_one:
            _write_alert_source(src / "alerts.zarr")

    if break_all:
        uris = {
            "sbtn_area": "{root}/missing-sbtn.zarr",
            "jrc_area": "{root}/missing-jrc.zarr",
            "tcl_year": "{root}/missing-tcl.zarr",
            "int_dist": "{root}/missing-alerts.zarr",
        }
    else:
        uris = {
            "sbtn_area": "{root}/sbtn.zarr",
            "jrc_area": "{root}/jrc.zarr",
            "tcl_year": "{root}/tcl.zarr",
            "int_dist": "{root}/alerts.zarr",
        }

    return AppConfig(
        datasets=DatasetConfig(
            root=str(src),
            uris=uris,
            cache_dir=str(tmp_path / "cache"),
            version_id="v1",
        ),
        analysis=AnalysisConfig(
            tier_factor_ladder=ladder or [1, 4],
            tier_cache_budget_gb=2.0,
            tier_cache_ttl_s=86400,
        ),
        output=OutputConfig(duckdb_path=str(db_path)),
        ingest=IngestConfig(),
        demo=DemoConfig(parity_state=parity_state),
        viz_worker=VizWorkerConfig(partial_is_failure=partial_is_failure, **vw),
    )


def _u3_db(tmp_path: Path) -> duckdb.DuckDBPyConnection:
    path = str(tmp_path / _DB_NAME)
    con = duckdb.connect(path)
    for ddl in schema._all_ddl([2021]):
        con.execute(ddl)
    return con


def _seed_location(con, *, list_id: str = "demo-001", loc_id: int = 1, geojson: str = _GEOJSON) -> None:
    con.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, ?, ?) "
        "ON CONFLICT (list_id) DO NOTHING",
        [list_id, "Demo List", 10, ["post2020"]],
    )
    con.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson) "
        "VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT (list_id, location_id) DO UPDATE SET geometry_geojson=excluded.geometry_geojson",
        [list_id, loc_id, loc_id, f"AOI-{loc_id}", "ok", geojson],
    )


def _geom():
    return box(1.5, 1.5, 4.5, 3.5)


def _force_processing(con, list_id: str, loc_id: int, *, age_s: int = 0):
    """Seed a Processing row aged `age_s` seconds on BOTH processing_at AND updated_at.

    The watchdog measures freeze from `updated_at` (not
    processing_at), so a truly-frozen row must have an old updated_at."""
    now = viz_status._now()
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status, updated_at) VALUES (?, ?, 'Idle', ?) "
        "ON CONFLICT (list_id, location_id) DO NOTHING",
        [list_id, loc_id, now],
    )
    stamp = now - timedelta(seconds=age_s)
    con.execute(
        "UPDATE viz_status SET status=?, processing_at=?, updated_at=? WHERE list_id=? AND location_id=?",
        [viz_status.PROCESSING, stamp, stamp, list_id, loc_id],
    )


@pytest.fixture(autouse=True)
def _clear_inflight_state():
    viz_worker._INFLIGHT_KEYS.clear()
    viz_worker._INFLIGHT_REFS.clear()
    viz_worker._INFLIGHT_PAIRS.clear()
    yield
    viz_worker._INFLIGHT_KEYS.clear()
    viz_worker._INFLIGHT_REFS.clear()
    viz_worker._INFLIGHT_PAIRS.clear()


@pytest.fixture(autouse=True)
def _fixture_resolution_matches_sources(monkeypatch):
    """Pin the lattice names to the fixture's 1-degree pitch.

    The synthetic source fixtures in this file use 1-degree cells. The drain admits a
    source only when its coordinates are LATTICE PIXEL CENTRES at the lattice pitch (`vizgrid.source_extent`).
    Siblings read `tier_contract`'s three lattice names at call time, so `footprint.RESOLUTION_M` alone does
    not move the pitch: this fixture sets `tier_contract`'s three names to the fixture's 1-degree pitch so
    the synthetic sources are on the lattice the drain admits. The source writers below carry CENTRE
    coordinates for the same reason. Declaring 1 degree = METERS_PER_DEGREE m keeps the declaration equal to
    the data's actual step.
    """
    from app import tier_contract as tc
    from app.core import footprint

    monkeypatch.setattr(footprint, "RESOLUTION_M", float(footprint.METERS_PER_DEGREE))
    pitch, rows, cols = 1.0, 180, 360
    monkeypatch.setattr(
        tc, "_LATTICE_CACHE",
        {"LATTICE_PITCH_DEG": pitch, "LATTICE_ROWS": rows, "LATTICE_COLS": cols},
    )
    for name, value in (("LATTICE_PITCH_DEG", pitch), ("LATTICE_ROWS", rows), ("LATTICE_COLS", cols)):
        monkeypatch.setattr(tc, name, value, raising=False)


def test_expected_ds_keys_requires_alerts_under_every_parity_state(tmp_path):
    # alerts are first-class: the parity_state does not remove them from the expected set.
    db_path = tmp_path / _DB_NAME
    cfg_default = _u3_cfg(tmp_path / "default", db_path=db_path, parity_state="post2020_w2_validated")
    cfg_alerts = _u3_cfg(tmp_path / "alerts", db_path=db_path, parity_state="alerts_validated")

    assert "int_dist_zarr" in viz_worker.expected_ds_keys(cfg_default)
    assert "int_dist_zarr" in viz_worker.expected_ds_keys(cfg_alerts)

def test_drain_transitions_through_processing(tmp_path):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        assert viz_status.tag(con, "demo-001", 1) is True

        cfg = _u3_cfg(tmp_path / "cfg2", db_path=db_path)
        res = viz_worker.drain_one(cfg, "demo-001", 1, con=None)
        assert res.terminal == viz_status.COMPLETE

        row = viz_status.get_status_row(con, "demo-001", 1)
        assert row["processing_at"] is not None
        assert row["completed_at"] is not None
    finally:
        con.close()

def test_concurrent_drain_computes_exactly_once(tmp_path):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        assert viz_status.tag(con, "demo-001", 1) is True
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path)
    wins: list[viz_worker.DrainResult] = []

    def _run():
        wins.append(viz_worker.drain_one(cfg, "demo-001", 1, con=None))

    t1 = threading.Thread(target=_run)
    t2 = threading.Thread(target=_run)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    complete = [w for w in wins if w.terminal == viz_status.COMPLETE]
    assert len(complete) == 1
    loser = [w for w in wins if w.terminal != viz_status.COMPLETE]
    assert len(loser) == 1
    assert loser[0].reason in {viz_worker.REASON_INFLIGHT, viz_worker.REASON_NOT_CLAIMED}

    check = duckdb.connect(str(db_path))
    try:
        assert viz_status.get_status_row(check, "demo-001", 1)["status"] == viz_status.COMPLETE
    finally:
        check.close()


def test_inflight_key_is_the_declared_compute_key_format():
    # The ONE canonical identity for both the lock map and the in-flight map:
    # `<list_id>:<location_id>:<window_key>`.
    assert viz_worker._compute_key("l1", 1, "w") == "l1:1:w"


def test_inflight_claim_release_evicts():
    key = "demo-001:1:abcd"
    pair = ("demo-001", 1)

    assert viz_worker._try_claim_inflight(key, pair) is True
    assert viz_worker._try_claim_inflight(key, pair) is False

    viz_worker._release_inflight(key, pair)
    assert viz_worker._try_claim_inflight(key, pair) is True
    viz_worker._release_inflight(key, pair)

    assert viz_worker._INFLIGHT_KEYS == set()
    assert viz_worker._INFLIGHT_REFS == {}
    assert viz_worker._INFLIGHT_PAIRS == set()


def test_cancel_during_processing_prevents_complete(tmp_path):
    con = _u3_db(tmp_path)
    try:
        _seed_location(con)
        assert viz_status.tag(con, "demo-001", 1)
        assert viz_status.claim_processing(con, "demo-001", 1)
        assert viz_status.cancel(con, "demo-001", 1) is True
        assert viz_status.mark_complete(con, "demo-001", 1) is False
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.IDLE
    finally:
        con.close()


def test_drain_returns_cancelled_when_row_left_processing(tmp_path, monkeypatch):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        assert viz_status.tag(con, "demo-001", 1)
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path)
    real_pass = vizgrid.run_layer_pass
    cancelled = {"done": False}

    def _cancel_then_pass(*args, **kwargs):
        if not cancelled["done"]:
            tcon = duckdb.connect(cfg.output.duckdb_path)
            try:
                viz_status.cancel(tcon, "demo-001", 1)
            finally:
                tcon.close()
            cancelled["done"] = True
        return real_pass(*args, **kwargs)

    monkeypatch.setattr(viz_worker.vizgrid, "run_layer_pass", _cancel_then_pass)

    res = viz_worker.drain_one(cfg, "demo-001", 1, con=None)
    assert res.terminal is None
    assert res.reason == viz_worker.REASON_CANCELLED

    check = duckdb.connect(str(db_path))
    try:
        assert viz_status.get_status_row(check, "demo-001", 1)["status"] == viz_status.IDLE
    finally:
        check.close()


def test_claim_then_fail_cancel_race_returns_cancelled(tmp_path, monkeypatch):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        con.execute(
            "UPDATE post2020_results SET geometry_geojson=NULL WHERE list_id=? AND location_id=?",
            ["demo-001", 1],
        )
        assert viz_status.tag(con, "demo-001", 1)
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg-race", db_path=db_path)
    real_mark_failed = viz_status.mark_failed
    cancelled = {"done": False}

    def _cancel_then_mark_failed(c, list_id, location_id, error_message=None, failure_reason=None):
        if not cancelled["done"]:
            tcon = duckdb.connect(cfg.output.duckdb_path)
            try:
                viz_status.cancel(tcon, list_id, location_id)
            finally:
                tcon.close()
            cancelled["done"] = True
        return real_mark_failed(
            c, list_id, location_id, error_message=error_message, failure_reason=failure_reason
        )

    monkeypatch.setattr(viz_worker.viz_status, "mark_failed", _cancel_then_mark_failed)

    res = viz_worker.drain_one(cfg, "demo-001", 1, con=None)
    assert res.terminal is None
    assert res.reason == viz_worker.REASON_CANCELLED

    check = duckdb.connect(str(db_path))
    try:
        assert viz_status.get_status_row(check, "demo-001", 1)["status"] == viz_status.IDLE
    finally:
        check.close()


def test_retry_reenqueues_failed_and_second_drain_completes(tmp_path):
    """A first drain with NO usable source does not reach Ready; a re-arm plus a second drain with healthy
    sources completes.

    A source with no edition ends Idle `version_unavailable:edition_not_current`, never Failed, so the re-arm is
    `tag` (Idle -> Requested) rather than `retry` (Failed -> Requested).
    """
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        assert viz_status.tag(con, "demo-001", 1)
    finally:
        con.close()

    fail_cfg = _u3_cfg(tmp_path / "fail", db_path=db_path, break_all=True)
    fail_res = viz_worker.drain_one(fail_cfg, "demo-001", 1, con=None)
    assert fail_res.terminal == viz_status.IDLE
    assert fail_res.reason.startswith("version_unavailable:")

    con2 = duckdb.connect(str(db_path))
    try:
        assert viz_status.get_status_row(con2, "demo-001", 1)["status"] == viz_status.IDLE
        assert viz_status.tag(con2, "demo-001", 1) is True
        row = viz_status.get_status_row(con2, "demo-001", 1)
        assert row["status"] == viz_status.REQUESTED
        assert row["error_message"] is None
    finally:
        con2.close()

    ok_cfg = _u3_cfg(tmp_path / "ok", db_path=db_path)
    ok_res = viz_worker.drain_one(ok_cfg, "demo-001", 1, con=None)
    assert ok_res.terminal == viz_status.COMPLETE


def test_fail_dead_processing_marks_worker_died(tmp_path):
    """A frozen Processing row (no in-flight) reaches Failed/worker_died with a
    non-empty error_message after one fail_dead_processing pass."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        _force_processing(con, "demo-001", 1, age_s=3600)
        cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)

        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]
        row = viz_status.get_status_row(con, "demo-001", 1)
        assert row["status"] == viz_status.FAILED
        assert row["failure_reason"] == viz_worker.REASON_WORKER_DIED
        assert row["error_message"]
        assert viz_worker.fail_dead_processing(cfg, con) == []
    finally:
        con.close()


def test_fail_leaves_fresh_processing_alone(tmp_path):
    """Control: a fresh Processing row is not failed."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        _force_processing(con, "demo-001", 1, age_s=0)
        cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)

        assert viz_worker.fail_dead_processing(cfg, con) == []
        row = viz_status.get_status_row(con, "demo-001", 1)
        assert row["status"] == viz_status.PROCESSING
    finally:
        con.close()


def test_fail_handles_null_updated_at(tmp_path):
    """A NULL updated_at is a candidate, never a pass.
    A Processing row whose updated_at is NULL but whose processing_at is old is failed."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        now = viz_status._now()
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, processing_at, updated_at) "
            "VALUES (?, ?, ?, ?, NULL) "
            "ON CONFLICT (list_id, location_id) DO UPDATE SET status=excluded.status, "
            "processing_at=excluded.processing_at, updated_at=NULL",
            ["demo-001", 1, viz_status.PROCESSING, now - timedelta(seconds=3600)],
        )

        cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)
        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]
        row = viz_status.get_status_row(con, "demo-001", 1)
        assert row["status"] == viz_status.FAILED
        assert row["failure_reason"] == viz_worker.REASON_WORKER_DIED
    finally:
        con.close()


def test_fail_skips_fresh_inflight_pairs(tmp_path):
    """A FRESH in-flight pair suppresses the watchdog."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        _force_processing(con, "demo-001", 1, age_s=3600)

        cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)
        window_key = hydrate.window_key_for_geom(_geom())
        key = viz_worker._compute_key("demo-001", 1, window_key)
        pair = ("demo-001", 1)
        assert viz_worker._try_claim_inflight(key, pair)

        assert viz_worker.fail_dead_processing(cfg, con) == []
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.PROCESSING

        viz_worker._release_inflight(key, pair)

        assert viz_worker.fail_dead_processing(cfg, con) == [("demo-001", 1)]
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.FAILED
    finally:
        con.close()


def test_fail_aged_inflight_pair_does_not_suppress(tmp_path):
    """A pair whose in-flight age EXCEEDS its threshold does NOT suppress the
    watchdog, and the row is failed while still present in _INFLIGHT_PAIRS — the
    regression guard on the stale-registry trap."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        _force_processing(con, "demo-001", 1, age_s=3600)

        cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)
        window_key = hydrate.window_key_for_geom(_geom())
        key = viz_worker._compute_key("demo-001", 1, window_key)
        pair = ("demo-001", 1)
        assert viz_worker._try_claim_inflight(key, pair)

        # Age the registry entry well past any threshold WHILE it is still present.
        viz_worker._INFLIGHT_CLAIMED_AT[pair] = time.monotonic() - 100000
        assert pair in viz_worker._INFLIGHT_PAIRS

        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]  # fails despite the still-present entry
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.FAILED
    finally:
        con.close()


def test_drain_pass_fails_then_does_not_drain_stranded_location(tmp_path):
    """Via run_drain_pass: a stranded Processing row TERMINATES as
    Failed/worker_died and is NOT re-drained (the drain does not pick it up — it is
    not Requested)."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con)
        _force_processing(con, "demo-001", 1, age_s=3600)
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, stale_processing_timeout_s=1800)
    viz_worker.run_drain_pass(cfg, con=None)

    check = duckdb.connect(str(db_path))
    try:
        row = viz_status.get_status_row(check, "demo-001", 1)
        assert row["status"] == viz_status.FAILED
        assert row["failure_reason"] == viz_worker.REASON_WORKER_DIED
        # the stranded row is NOT requeued / re-drained.
        assert viz_status.list_requested(check) == []
    finally:
        check.close()


def _square_geojson(deg: float) -> str:
    """A square polygon from (0,0) to (deg,deg) as EPSG:4326 GeoJSON."""
    return (
        '{"type":"Polygon","coordinates":[[[0,0],[0,%s],[%s,%s],[%s,0],[0,0]]]}'
        % (deg, deg, deg, deg)
    )


def test_heartbeat_prevents_and_stop_fires(tmp_path, monkeypatch):
    """NEGATIVE CONTROL (with a positive control): a Processing row that is
    HEARTBEATING is NOT failed across watchdog passes spanning more than the threshold;
    stopping the heartbeat, the same row IS failed on a subsequent pass."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, geojson=_square_geojson(0.005))
        cfg = _u3_cfg(
            tmp_path / "cfg",
            db_path=db_path,
            stale_floor_s=300,
            stale_processing_timeout_s=1800,
        )
        _force_processing(con, "demo-001", 1, age_s=0)

        clock = {"now": viz_status._now()}
        monkeypatch.setattr(viz_status, "_now", lambda: clock["now"])

        # simulate a live long job: heartbeat keeps updated_at current while wall time
        # advances past the threshold, pass after pass.
        for _ in range(6):
            clock["now"] += timedelta(seconds=120)  # 720s total, > floor 300
            assert viz_status.touch_processing(con, "demo-001", 1) is True
            assert viz_worker.fail_dead_processing(cfg, con) == []
            assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.PROCESSING

        # POSITIVE CONTROL: stop heartbeating; the same row IS failed on the next pass.
        clock["now"] += timedelta(seconds=1200)
        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]
        row = viz_status.get_status_row(con, "demo-001", 1)
        assert row["status"] == viz_status.FAILED
        assert row["failure_reason"] == viz_worker.REASON_WORKER_DIED
    finally:
        con.close()


def test_threshold_is_size_scaled(tmp_path):
    """Two rows with the SAME freeze age and DIFFERENT est_bytes, config chosen so
    the age falls between their two thresholds — the small one is failed, the large one is
    not. Asserting they DIFFER is the test."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, list_id="demo-001", loc_id=1, geojson=_square_geojson(0.01))
        _seed_location(con, list_id="demo-001", loc_id=2, geojson=_square_geojson(0.15))
        _force_processing(con, "demo-001", 1, age_s=600)
        _force_processing(con, "demo-001", 2, age_s=600)

        cfg = _u3_cfg(
            tmp_path / "cfg",
            db_path=db_path,
            stale_floor_s=100,
            stale_processing_timeout_s=10000,
            stale_bytes_per_s=3550,
            stale_multiplier=4,
        )
        # thresholds: small -> max(100, ceil(4*240000/3550)=271)=271 < 600;
        #             large -> min(10000, ceil(4*54_000_000/3550)=60846)=10000 > 600.
        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]  # small failed, large skipped
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.FAILED
        assert viz_status.get_status_row(con, "demo-001", 2)["status"] == viz_status.PROCESSING
    finally:
        con.close()


def test_floor_binds(tmp_path):
    """A tiny AOI whose scaled threshold is below stale_floor_s is not failed
    before the floor elapses."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, list_id="demo-001", loc_id=1, geojson=_square_geojson(0.005))
        _force_processing(con, "demo-001", 1, age_s=200)  # 200 < floor 300

        cfg = _u3_cfg(
            tmp_path / "cfg",
            db_path=db_path,
            stale_floor_s=300,
            stale_processing_timeout_s=1800,
            stale_bytes_per_s=3550,
            stale_multiplier=4,
        )
        assert viz_worker.fail_dead_processing(cfg, con) == []
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.PROCESSING
    finally:
        con.close()


def test_ceiling_binds(tmp_path):
    """A huge AOI whose scaled threshold exceeds stale_processing_timeout_s IS
    failed at the ceiling — the ceiling is not decorative."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, list_id="demo-001", loc_id=1, geojson=_square_geojson(0.5))
        _force_processing(con, "demo-001", 1, age_s=150)

        cfg = _u3_cfg(
            tmp_path / "cfg",
            db_path=db_path,
            stale_floor_s=100,
            stale_processing_timeout_s=100,
            stale_bytes_per_s=3550,
            stale_multiplier=4,
        )
        moved = viz_worker.fail_dead_processing(cfg, con)
        assert moved == [("demo-001", 1)]  # threshold = min(100, huge) = 100 < 150
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.FAILED
    finally:
        con.close()


def test_config_drives_threshold(tmp_path):
    """The same frozen row is failed under a permissive config and NOT under a
    config whose floor exceeds the freeze age — every behaviour-driving value resolves
    from cfg.viz_worker at use time, none is literal in the worker."""
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, geojson=_square_geojson(0.005))
        _force_processing(con, "demo-001", 1, age_s=600)

        permissive = _u3_cfg(
            tmp_path / "permissive", db_path=db_path,
            stale_floor_s=100, stale_processing_timeout_s=1800,
            stale_bytes_per_s=3550, stale_multiplier=4,
        )
        assert viz_worker.fail_dead_processing(permissive, con) == [("demo-001", 1)]

        # re-freeze the same row, then a config whose floor exceeds the age must NOT fire.
        _force_processing(con, "demo-001", 1, age_s=600)
        strict = _u3_cfg(
            tmp_path / "strict", db_path=db_path,
            stale_floor_s=100000, stale_processing_timeout_s=1800,
            stale_bytes_per_s=3550, stale_multiplier=4,
        )
        assert viz_worker.fail_dead_processing(strict, con) == []
        assert viz_status.get_status_row(con, "demo-001", 1)["status"] == viz_status.PROCESSING
    finally:
        con.close()

def test_drain_rejects_non_areal_geometry(tmp_path):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        point_geo = json.dumps({"type": "Point", "coordinates": [1.0, 1.0]})
        _seed_location(con, geojson=point_geo)
        assert viz_status.tag(con, "demo-001", 1)
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path)
    res = viz_worker.drain_one(cfg, "demo-001", 1, con=None)
    assert res.terminal == viz_status.FAILED
    assert res.reason == viz_worker.REASON_BAD_GEOMETRY
    assert res.error_message == "Location geometry is not an area."


def test_drain_missing_location_marks_failed(tmp_path):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        assert viz_status.tag(con, "ghost", 999)
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path)
    res = viz_worker.drain_one(cfg, "ghost", 999, con=None)

    assert res.terminal == viz_status.FAILED
    assert res.reason == viz_worker.REASON_NOT_FOUND
    assert res.error_message == "Location not found."


def test_run_drain_pass_honors_batch_limit_and_fifo(tmp_path):
    con = _u3_db(tmp_path)
    db_path = tmp_path / _DB_NAME
    try:
        _seed_location(con, loc_id=1)
        _seed_location(con, loc_id=2)
        _seed_location(con, loc_id=3)
        assert viz_status.tag(con, "demo-001", 1)
        assert viz_status.tag(con, "demo-001", 2)
        assert viz_status.tag(con, "demo-001", 3)

        now = viz_status._now()
        con.execute(
            "UPDATE viz_status SET requested_at=? WHERE list_id=? AND location_id=?",
            [now - timedelta(seconds=30), "demo-001", 1],
        )
        con.execute(
            "UPDATE viz_status SET requested_at=? WHERE list_id=? AND location_id=?",
            [now - timedelta(seconds=20), "demo-001", 2],
        )
        con.execute(
            "UPDATE viz_status SET requested_at=? WHERE list_id=? AND location_id=?",
            [now - timedelta(seconds=10), "demo-001", 3],
        )
    finally:
        con.close()

    cfg = _u3_cfg(tmp_path / "cfg", db_path=db_path, batch_limit=2)
    results = viz_worker.run_drain_pass(cfg, con=None)

    ids = [(r.list_id, r.location_id) for r in results]
    assert ids == [("demo-001", 1), ("demo-001", 2)]

    check = duckdb.connect(str(db_path))
    try:
        assert viz_status.get_status_row(check, "demo-001", 1)["status"] == viz_status.COMPLETE
        assert viz_status.get_status_row(check, "demo-001", 2)["status"] == viz_status.COMPLETE
        assert viz_status.get_status_row(check, "demo-001", 3)["status"] == viz_status.REQUESTED
    finally:
        check.close()


def test_viz_worker_uses_no_new_infra():
    text = Path(viz_worker.__file__).read_text(encoding="utf-8")
    for banned in (
        "ThreadPoolExecutor",
        "ProcessPoolExecutor",
        "multiprocessing",
        "asyncio.new_event_loop",
        "CREATE TABLE",
        "ALTER TABLE",
        "UPDATE viz_status",
    ):
        assert banned not in text
