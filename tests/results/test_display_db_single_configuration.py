# SPDX-License-Identifier: Apache-2.0

"""One DuckDB connection configuration per file per process, map-view metering, map requests off the loop.

Background:
- the API process opened the display DB read-only (request handlers) AND read-write (viz-drain, s3meter.write_display,
  the commit paths) in one process; DuckDB refuses the other configuration at once. A bounded wait on the request side
  covers one direction; the other direction stayed silent ("viz-drain pass failed", "could not record the S3 reads
  of an on-demand hydrate" - the latter EVERY time, since its read-only holder is the map request awaiting it);
- a connect racing another thread's close of the same file fails "Unique file handle conflict" (the jobs DB: 500s on
  /api/settings/sources/*, and intermittent failures in the upload tests);
- the `/grid` request ran its DuckDB reads and zarr opens + clips on the event loop (5.2-5.6 s blocks). The tests that
  drove `/grid` were removed with the route; the connection-configuration tests below are route-independent and stay.

Every test here runs with `output.connect_retry_s = 0`: nothing may rely on waiting a refusal out."""

from __future__ import annotations

import asyncio
import threading
import time
from functools import lru_cache

import duckdb
import httpx
import pytest
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.config import load_config

pytestmark = pytest.mark.register

_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "tcl_year", "tcl_drivers", "int_dist")
LOOP_LAG_BOUND_S = 0.25
BLOCK_S = 0.6


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.config import loss_years
    from app.results import schema

    payload = {
        "output": {"duckdb_path": str(tmp_path / "results.duckdb"), "connect_retry_s": 0.0},
        "datasets": {"root": str(tmp_path / "datasets"), "uris": {k: "{root}/" + k + ".zarr" for k in _KEYS},
                     "source_store_path": str(tmp_path / "source_config.json"), "cache_dir": str(tmp_path / "cache")},
        "security": {"secret_key_file": str(tmp_path / "secret.key"), "secret_store_dir": str(tmp_path / "secrets.d"),
                     "credential_manager_pairs": {}, "credential_manager_names": {}},
        "ingest": {"async_upload": {"job_sweep_interval_s": 0}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
        "runtime": {"overlay_path": str(tmp_path / "runtime-overlay.yaml")},
    }
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    con = duckdb.connect(cfg.output.duckdb_path)
    schema.init_db(con, loss_years(cfg.analysis))
    con.execute(schema.DDL_S3_METERING)
    con.close()
    app = create_app()
    return {"cfg": cfg, "app": app, "client": TestClient(app, raise_server_exceptions=False)}


def _metering_rows(cfg) -> list[tuple]:
    con = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        return con.execute("SELECT list_id, phase, dataset, op, requests, bytes FROM s3_metering ORDER BY phase").fetchall()
    finally:
        con.close()


# ── a request's read and the drain's / meter's write never refuse each other (both directions) ─────────────────────

def test_the_drain_write_connects_while_a_request_holds_its_read_connection(env):
    """viz-drain RW must not be refused while any request holds its read-only connection ('viz-drain pass failed')."""
    from app.api import deps
    from app.core import viz_worker

    held = deps.get_db()
    ro = next(held)  # the request's connection, held for the whole of a /grid hydrate
    try:
        rw = viz_worker._connect_rw(env["cfg"])
        try:
            rw.execute("CREATE TABLE IF NOT EXISTS e1_probe (a INTEGER)")
            rw.execute("INSERT INTO e1_probe VALUES (1)")
        finally:
            rw.close()
        assert ro.execute("SELECT count(*) FROM e1_probe").fetchone() == (1,)
    finally:
        held.close()


def test_a_request_reads_while_the_drain_holds_its_write_connection(env):
    """The other direction, with no wait budget: GET /api/lists inside a drain pass answers 200 (not 503 busy /
    a 500)."""
    from app.core import viz_worker

    rw = viz_worker._connect_rw(env["cfg"])
    try:
        r = env["client"].get("/api/lists")
    finally:
        rw.close()
    assert r.status_code == 200, r.text


def test_the_meter_write_lands_while_a_request_holds_its_read_connection(env):
    """s3meter.write_display (the precompute / hydrate measurement) while a request holds its connection."""
    from app.api import deps
    from app.core import s3meter

    meter = s3meter.Meter("L1", "precompute")
    meter.add("int_dist", "GET", 1000)
    held = deps.get_db()
    next(held)
    try:
        s3meter.write_display(env["cfg"].output.duckdb_path, meter, connect_retry_s=0.0)
    finally:
        held.close()
    assert _metering_rows(env["cfg"]) == [("L1", "precompute", "int_dist", "GET", 1, 1000)]


def test_stress_concurrent_read_intent_and_write_connects_never_fail(env):
    """Six threads, 2 s: readers (read-only intent) and writers open, use and close the same file with no wait
    budget, with no 'different configuration' or 'Unique file handle conflict' refusals."""
    from app.results import dbconnect

    path = env["cfg"].output.duckdb_path
    con = duckdb.connect(path)
    con.execute("CREATE TABLE e1_stress (a INTEGER)")
    con.close()
    errors: list[str] = []
    counts = {"read": 0, "write": 0}
    stop = time.monotonic() + 2.0

    def worker(read_only: bool) -> None:
        while time.monotonic() < stop:
            try:
                c = dbconnect.connect(path, read_only=read_only, retry_s=0.0)
                try:
                    if read_only:
                        c.execute("SELECT count(*) FROM e1_stress").fetchone()
                    else:
                        c.execute("INSERT INTO e1_stress VALUES (1)")
                finally:
                    c.close()
                counts["read" if read_only else "write"] += 1
            except Exception as exc:  # noqa: BLE001 - every failure is the finding
                errors.append(f"{type(exc).__name__}: {str(exc)[:90]}")

    threads = [threading.Thread(target=worker, args=(i % 2 == 0,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, f"{len(errors)} refused connects, first: {errors[:3]}"
    assert counts["read"] > 20 and counts["write"] > 20, counts


def test_control_read_only_intent_is_still_enforced_and_creates_nothing(env, tmp_path):
    """Control: the file is opened read-write for everyone, but a read-only-intent connection refuses every
    statement that writes (and a missing file is not created); reads of every kind still run."""
    from app.results import dbconnect

    ro = dbconnect.connect(env["cfg"].output.duckdb_path, read_only=True, retry_s=0.0)
    try:
        for sql in ("CREATE TABLE x (a INTEGER)", "INSERT INTO lists (list_id) VALUES ('x')",
                    "UPDATE lists SET name = 'x'", "DELETE FROM lists", "DROP TABLE lists",
                    "ALTER TABLE lists ADD COLUMN z INTEGER", "ATTACH ':memory:' AS m",
                    "SELECT 1; DELETE FROM lists",
                    "PREPARE p AS INSERT INTO lists (list_id, name) VALUES ('x', 'x')",
                    "PRAGMA enable_checkpoint_on_shutdown",
                    "CALL checkpoint()", "SET threads = 1"):
            with pytest.raises(dbconnect.ReadOnlyIntentError):
                ro.execute(sql)
        with pytest.raises(dbconnect.ReadOnlyIntentError):
            ro.executemany("INSERT INTO lists (list_id) VALUES (?)", [["x"]])
        with pytest.raises(dbconnect.ReadOnlyIntentError):  # a chained write is checked too
            ro.execute("SELECT 1").execute("CREATE TABLE chained (a INTEGER)")
        assert ro.execute("SELECT 7").fetchone() == (7,)  # chaining a read still works
        import pandas as pd
        with pytest.raises(dbconnect.ReadOnlyIntentError):
            ro.append("lists", pd.DataFrame({"list_id": ["x"], "name": ["x"]}))
        assert ro.execute("SELECT count(*) FROM lists").fetchone() == (0,)
        assert ro.execute("PRAGMA table_info('lists')").fetchall()
        assert ro.execute("DESCRIBE lists").fetchall()
        assert ro.sql("SELECT 42").fetchone() == (42,)
        ro.execute("BEGIN TRANSACTION")  # a read transaction is a read
        assert ro.execute("SELECT count(*) FROM lists").fetchone() == (0,)
        ro.execute("COMMIT")
    finally:
        ro.close()
    absent = tmp_path / "absent.duckdb"
    with pytest.raises(duckdb.IOException):
        dbconnect.connect(str(absent), read_only=True, retry_s=0.0)
    assert not absent.exists()


# ── map-view (on-demand hydrate) S3 reads are recorded for the list ─────────────────────────────────────────────────

def test_the_list_reads_are_split_into_analysis_and_map_viewing(env):
    """The list API carries the analysis and the map viewing separately (precompute + hydrate = map), each costed
    with the configured prices; the totals stay the sum."""
    from app.results import s3cost

    cfg = env["cfg"]
    con = duckdb.connect(cfg.output.duckdb_path)
    try:
        con.execute("INSERT INTO lists (list_id, name, location_count, analyses, status) "
                    "VALUES ('L1', 'Brazil', 2, ['post2020','alerts'], 'COMPLETE')")
        con.executemany("INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes) "
                        "VALUES ('L1', 'R1', ?, 'int_dist', ?, ?, ?)",
                        [["analysis", "GET", 100, 10_000_000], ["analysis", "LIST", 2, 0],
                         ["precompute", "GET", 7, 700_000], ["hydrate", "GET", 3, 300_000]])
    finally:
        con.close()
    r = env["client"].get("/api/lists")
    assert r.status_code == 200, r.text
    reads = {x["list_id"]: x for x in r.json()}["L1"]["s3_reads"]
    cm = cfg.datasets.cost_model
    assert reads["analysis"]["requests"] == 102 and reads["analysis"]["bytes"] == 10_000_000
    assert reads["map"]["requests"] == 10 and reads["map"]["bytes"] == 1_000_000
    assert reads["requests"] == 112 and reads["bytes"] == 11_000_000
    assert reads["analysis"]["cost_usd"] == pytest.approx(s3cost.cost_usd(cm, {"GET": 100, "LIST": 2}, 10_000_000))
    assert reads["map"]["cost_usd"] == pytest.approx(s3cost.cost_usd(cm, {"GET": 10}, 1_000_000))
    assert reads["cost_usd"] == pytest.approx(reads["analysis"]["cost_usd"] + reads["map"]["cost_usd"])


def test_control_the_rerun_estimate_stays_analysis_only(env):
    """Control: the per-location estimate a rerun shows is built from the analysis rows only, never the map viewing."""
    from app.results import s3cost

    con = duckdb.connect(env["cfg"].output.duckdb_path)
    try:
        con.execute("INSERT INTO lists (list_id, name, location_count, analyses, status) "
                    "VALUES ('L1', 'Brazil', 2, ['post2020','alerts'], 'COMPLETE')")
        con.executemany("INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes) "
                        "VALUES ('L1', 'R1', ?, 'int_dist', 'GET', ?, ?)",
                        [["analysis", 10, 2000], ["hydrate", 1000, 9_000_000]])
        m = s3cost.latest_measurement(con, "int_dist")
    finally:
        con.close()
    assert m["bytes_per_location"] == 1000 and m["requests_per_location"] == {"GET": 5}


# ── no request blocks the event loop ────────────────────────────────────────────────────────────────────────────────

async def _max_loop_lag_during(app, url: str) -> tuple[float, int]:
    lag = {"max": 0.0}
    done = asyncio.Event()

    async def probe() -> None:
        while not done.is_set():
            t0 = time.perf_counter()
            await asyncio.sleep(0.01)
            lag["max"] = max(lag["max"], time.perf_counter() - t0 - 0.01)

    # The client (its SSL context) and the app's first-request setup (middleware stack) are built on the loop
    # by this harness, not by the handler under test: do both before the probe starts, so the window measures
    # the request alone. A handler that blocks the loop still shows a lag of at least its blocking time.
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
        await client.get("/__warm-up")
        task = asyncio.create_task(probe())
        await asyncio.sleep(0.05)
        r = await client.get(url)
        done.set()
        await task
    return lag["max"], r.status_code

def test_the_basemap_capabilities_request_never_blocks_the_event_loop(env, monkeypatch):
    """The drawer map asks for the basemap capabilities: each credential resolution (a credential-manager subprocess
    of ~1 s on the served host) runs off the loop."""
    from app.api.routers import basemap

    def slow_key(cfg):
        time.sleep(BLOCK_S)
        return None

    monkeypatch.setattr(basemap, "_google_api_key", slow_key)
    lag, status = asyncio.run(_max_loop_lag_during(env["app"], "/api/basemap/capabilities"))
    assert status == 200, status
    assert lag < LOOP_LAG_BOUND_S, f"event loop blocked {lag:.3f} s during /basemap/capabilities"


def test_the_upstream_client_is_built_on_the_loop_and_its_slow_prerequisites_off_it(monkeypatch):
    """The AsyncClient (its pool's async primitives) is constructed on the event loop's thread; only
    the first-client cost (SSL context + the transport stack's first imports, ~450 ms) runs in
    the threadpool."""
    from app.api.routers import basemap

    seen: dict[str, str] = {}
    real_prereq = basemap._upstream_client_prerequisites

    def prereq():
        seen["prerequisites"] = threading.current_thread().name
        return real_prereq()

    class Recorder:
        def __init__(self, **kwargs):
            seen["client"] = threading.current_thread().name
            seen["verify"] = type(kwargs.get("verify")).__name__

    monkeypatch.setattr(basemap, "_UPSTREAM_CLIENT", None)
    monkeypatch.setattr(basemap, "_upstream_client_prerequisites", prereq)
    monkeypatch.setattr(basemap.httpx, "AsyncClient", Recorder)

    async def run():
        seen["loop"] = threading.current_thread().name
        return await basemap._get_upstream_client()

    assert isinstance(asyncio.run(run()), Recorder)
    assert seen["client"] == seen["loop"] and seen["prerequisites"] != seen["loop"], seen
    assert seen["verify"] == "SSLContext", seen


def test_control_the_instrument_catches_a_loop_block(env, monkeypatch):
    """Negative control for the instrument itself: a handler that blocks the loop is measured as blocking."""
    from fastapi import FastAPI

    app = FastAPI()

    @app.get("/api/e3-blocking")
    async def blocking():
        time.sleep(BLOCK_S)
        return {"ok": True}

    lag, status = asyncio.run(_max_loop_lag_during(app, "/api/e3-blocking"))
    assert status == 200 and lag >= BLOCK_S * 0.8, lag


# ── the jobs DB under concurrent job writes ─────────────────────────────────────────────────────────────────────────

def test_source_settings_reads_never_5xx_under_concurrent_job_writes(env):
    """GET /api/settings/sources/update-plan and /{key}/download read the jobs DB while upload/download jobs write it
    (their own lock serializes writers only). Must not fail with 'Unique file handle conflict' -> 500."""
    from app.core import source_download
    from app.ingest import jobstore

    cfg = env["cfg"]
    jobstore.init_jobstore(cfg)
    source_download.init_download_store(cfg)
    for i in range(4):
        jobstore.create_job(cfg, job_id=f"J{i}", list_id=f"L{i}", list_name="x", commodity=None, tmp_path=None)
    stop = time.monotonic() + 3.0
    errors: list[str] = []

    def writer(i: int) -> None:
        n = 0
        while time.monotonic() < stop:
            try:
                jobstore.set_progress(cfg, f"J{i}", n, 100)
                jobstore.get_job(cfg, f"J{i}")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"writer {type(exc).__name__}: {str(exc)[:80]}")
            n += 1

    statuses: dict[int, int] = {}

    def reader() -> None:
        client = TestClient(env["app"], raise_server_exceptions=False)
        while time.monotonic() < stop:
            for url in ("/api/settings/sources/update-plan", "/api/settings/sources/int_dist/download"):
                code = client.get(url).status_code
                statuses[code] = statuses.get(code, 0) + 1

    def direct_reader(i: int) -> None:  # what those endpoints and the upload status poll run, in a tight loop
        while time.monotonic() < stop:
            try:
                jobstore.get_job(cfg, f"J{i % 4}")
                source_download.latest_job(cfg, "int_dist")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"reader {type(exc).__name__}: {str(exc)[:80]}")

    threads = [threading.Thread(target=writer, args=(i,)) for i in range(2)] + \
              [threading.Thread(target=reader) for _ in range(2)] + \
              [threading.Thread(target=direct_reader, args=(i,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not [c for c in statuses if c >= 500], f"5xx answers: {statuses}; writer errors {errors[:2]}"
    assert not errors, errors[:3]
    assert sum(statuses.values()) >= 8, statuses
