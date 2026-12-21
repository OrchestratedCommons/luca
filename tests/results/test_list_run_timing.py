# SPDX-License-Identifier: Apache-2.0

"""A list run's processing time (accept instant + last-terminal instant, persisted on the list row) and
the live `computed` counter during a rerun.

Everything runs the REAL pipeline (the real sync POST /lists path, the real async upload worker, the real rerun
worker, the real bridge) with a FAKE `process_features` and a FAKE datasets opener; only the clock is injected, so
the recorded timestamps are exactly the values the clock returned. No dataset, no S3, no AWS.

Timing: `run_started_at`/`run_finished_at` are recorded per run path and survive a fresh DB connection.
Counter: a rerun's INCOMPLETE placeholder advances its served `computed` while it runs; the export verdict is
      status-driven and UNCHANGED by the counter, and a whole-list mid-run export is row-withheld (no unfinished
      location's metric leaves). A refusal is not required: an INCOMPLETE placeholder exports 200 with unfinished
      rows' metrics withheld.
"""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
import app.ingest.contract as contract_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import AlertsResult, Post2020Result
from app.results import schema as result_schema

pytestmark = pytest.mark.register

T_ACCEPT = datetime(2026, 10, 7, 21, 21, 45, tzinfo=timezone.utc)
T_LAST = datetime(2026, 10, 7, 21, 41, 32, tzinfo=timezone.utc)
T_ACCEPT_ISO = "2026-10-07T21:21:45Z"
T_LAST_ISO = "2026-10-07T21:41:32Z"

# The legacy `lists` DDL (no run_started_at / run_finished_at): a legacy row must read both as null after init_db.
LEGACY_LISTS_DDL = """
CREATE TABLE IF NOT EXISTS lists (
    list_id         TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    location_count  INTEGER NOT NULL DEFAULT 0,
    commodity       TEXT,
    analyses        TEXT[],
    last_run        TIMESTAMP,
    created_at      TIMESTAMP DEFAULT now(),
    processed_date  TEXT,
    dataset_version TEXT,
    status          TEXT DEFAULT 'INCOMPLETE',
    computed        INTEGER,
    total           INTEGER
);
"""


def _geojson(n: int) -> bytes:
    feats = []
    for i in range(n):
        feats.append({
            "type": "Feature",
            "properties": {"Location_Name": f"L{i + 1}"},
            "geometry": {"type": "Point", "coordinates": [i + 1, i + 1]},
        })
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode("utf-8")


def _client(tmp_path, monkeypatch, *, db: str | None = None):
    db = db or str(tmp_path / "display.duckdb")
    import os
    if not os.path.exists(db):
        con = duckdb.connect(db)
        result_schema.init_db(con, [2021, 2022])
        con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
            sources={
                key: {"source_kind": "local", "location": f"/tmp/none/{key}.zarr"}
                for key in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(
                enabled=True,
                progress_flush_ms=0,
                max_concurrent_jobs=1,
                max_inflight_jobs=32,
                job_sweep_interval_s=0,
            ),
        ),
    )

    deps.get_config.cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)

    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg

    contract_mod.reset_async_state()
    return TestClient(app), cfg


def _patch_datasets(monkeypatch):
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})


def _rows_for(feats):
    post = [Post2020Result(location_id=f.location_id, name=f.name, status="ok", geometry_geojson=f.geometry) for f in feats]
    alerts = [AlertsResult(location_id=f.location_id, name=f.name, status="ok") for f in feats]
    return post, alerts, []


def _patch_process(monkeypatch):
    import app.core.engine as engine_mod

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        return _rows_for(feats)

    monkeypatch.setattr(engine_mod, "process_features", _fake)


def _install_clock(monkeypatch, values):
    """The one clock hook, returning the given values in order (the last value repeats, so an unexpected extra
    read can never silently change the two instants the test asserts)."""
    seq = list(values)

    def _clock():
        return seq.pop(0) if len(seq) > 1 else seq[0]

    # `raising=False` so that on a tree without the clock hook the test still runs to its ASSERTION and fails on
    # the missing recorded field, rather than erroring in setup.
    monkeypatch.setattr(contract_mod, "run_clock", _clock, raising=False)


def _poll(client: TestClient, job_id: str, terminal=("awaiting_commit", "done", "error"), timeout_s=8.0) -> dict:
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout_s:
        r = client.get(f"/api/uploads/{job_id}")
        assert r.status_code == 200
        body = r.json()
        last = body
        if body["state"] in terminal:
            return body
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for job {job_id}; last={last}")


def _list_row(client: TestClient, list_id: str) -> dict:
    idx = client.get("/api/lists")
    assert idx.status_code == 200, idx.text
    return next(r for r in idx.json() if r["list_id"] == list_id)


def _make_list(client: TestClient, n: int = 4, name: str = "Plots") -> str:
    r = client.post("/api/lists", files={"file": ("p.geojson", _geojson(n), "application/geo+json")},
                    data={"list_name": name})
    assert r.status_code == 201, r.text
    return r.json()["list_id"]


# ── run timing ───────────────────────────────────────────────────────────────────────────────────────────────
def test_timing_synchronous_post_lists_records_accept_and_last_terminal(tmp_path, monkeypatch):
    """The synchronous POST /lists path: both instants are recorded and readable from a fresh connection."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _patch_process(monkeypatch)
    _install_clock(monkeypatch, [T_ACCEPT, T_LAST])

    lid = _make_list(client)

    row = _list_row(client, lid)
    assert row["status"] == "COMPLETE"
    assert row["run_started_at"] == T_ACCEPT_ISO
    assert row["run_finished_at"] == T_LAST_ISO


def test_timing_async_upload_records_accept_and_last_terminal(tmp_path, monkeypatch):
    """The async upload job: the run record carries both instants, and the later commit reads them back."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _patch_process(monkeypatch)
    _install_clock(monkeypatch, [T_ACCEPT, T_LAST])

    submit = client.post("/api/uploads", files={"file": ("two.geojson", _geojson(2), "application/geo+json")},
                         data={"list_name": "Two"})
    assert submit.status_code == 202, submit.text
    jid, lid = submit.json()["job_id"], submit.json()["list_id"]
    assert _poll(client, jid, terminal=("awaiting_commit", "error"))["state"] == "awaiting_commit"
    assert client.post(f"/api/uploads/{jid}/commit").status_code == 201

    row = _list_row(client, lid)
    assert row["status"] == "COMPLETE"
    assert row["run_started_at"] == T_ACCEPT_ISO
    assert row["run_finished_at"] == T_LAST_ISO


def test_timing_partial_commit_incomplete_records_no_finish(tmp_path, monkeypatch):
    """A halted partial commit stays INCOMPLETE: run_finished_at is null (a run that did not finish has no time)."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod

    two_done, release = threading.Event(), threading.Event()

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            post.append(Post2020Result(location_id=feat.location_id, name=feat.name, status="ok",
                                       geometry_geojson=feat.geometry))
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
            if i == 2:
                two_done.set()
                release.wait(timeout=5)
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)
    _install_clock(monkeypatch, [T_ACCEPT, T_LAST])

    submit = client.post("/api/uploads", files={"file": ("four.geojson", _geojson(4), "application/geo+json")})
    assert submit.status_code == 202, submit.text
    jid, lid = submit.json()["job_id"], submit.json()["list_id"]

    assert two_done.wait(timeout=5)
    assert client.post(f"/api/uploads/{jid}/halt").status_code == 202
    release.set()

    st = _poll(client, jid, terminal=("done", "error"), timeout_s=10.0)
    assert st["state"] == "done", st
    assert st["list_status"] == "INCOMPLETE"

    row = _list_row(client, lid)
    assert row["status"] == "INCOMPLETE"
    assert row["run_started_at"] == T_ACCEPT_ISO
    assert row["run_finished_at"] is None


def test_timing_rerun_records_accept_and_last_terminal(tmp_path, monkeypatch):
    """A rerun records the request's accept instant and the last location's terminal instant on the NEW list."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _patch_process(monkeypatch)

    orig = _make_list(client)
    _install_clock(monkeypatch, [T_ACCEPT, T_LAST])

    r = client.post(f"/api/lists/{orig}/rerun", json={"date_label": "10/7/2026"})
    assert r.status_code == 202, r.text
    new_id, jid = r.json()["list_id"], r.json()["job_id"]
    assert _poll(client, jid, terminal=("done", "error"))["state"] == "done"

    row = _list_row(client, new_id)
    assert row["status"] == "COMPLETE"
    assert row["run_started_at"] == T_ACCEPT_ISO
    assert row["run_finished_at"] == T_LAST_ISO


def test_timing_failed_rerun_leaves_no_list_row(tmp_path, monkeypatch):
    """A rerun that never reaches its commit leaves nothing behind (no placeholder, no timing)."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _patch_process(monkeypatch)
    orig = _make_list(client)

    import app.core.engine as engine_mod

    def _boom(*_a, **_k):
        raise RuntimeError("engine down")

    monkeypatch.setattr(engine_mod, "process_features", _boom)
    r = client.post(f"/api/lists/{orig}/rerun", json={"date_label": "10/7/2026"})
    assert r.status_code == 202, r.text
    new_id, jid = r.json()["list_id"], r.json()["job_id"]
    assert _poll(client, jid, terminal=("done", "error"))["state"] == "error"

    idx = client.get("/api/lists").json()
    assert all(x["list_id"] != new_id for x in idx)


def test_timing_legacy_list_row_reads_both_null(tmp_path, monkeypatch):
    """A list row written by the older schema reads both instants as null after init_db widens the table."""
    db = str(tmp_path / "legacy.duckdb")
    con = duckdb.connect(db)
    con.execute(LEGACY_LISTS_DDL)
    con.execute(
        "INSERT INTO lists (list_id, name, location_count, status, computed, total) "
        "VALUES ('legacy', 'Legacy', 3, 'COMPLETE', 3, 3)"
    )
    con.close()

    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    client, _cfg = _client(tmp_path, monkeypatch, db=db)
    row = _list_row(client, "legacy")
    assert row["status"] == "COMPLETE"
    assert row["run_started_at"] is None
    assert row["run_finished_at"] is None


# ── live counter ─────────────────────────────────────────────────────────────────────────────────────────────
def test_counter_rerun_advances_mid_run_then_completes(tmp_path, monkeypatch):
    """While a rerun runs, GET /lists serves the placeholder INCOMPLETE k/N; the export verdict is status-driven and
    unchanged by the counter, and a whole-list mid-run export is row-withheld (no unfinished location's metric
    leaves); the commit lands COMPLETE N/N. (A refusal is not required: an INCOMPLETE placeholder exports 200
    with unfinished rows' metrics withheld.)"""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    orig = _make_list(client, n=4)

    import app.core.engine as engine_mod

    entered = threading.Event()
    two_done = threading.Event()
    release = threading.Event()
    release2 = threading.Event()

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        entered.set()
        release.wait(timeout=5)  # hold at 0/N so the verdict can be read with the counter at 0
        for i, feat in enumerate(feats, start=1):
            post.append(Post2020Result(location_id=feat.location_id, name=feat.name, status="ok",
                                       geometry_geojson=feat.geometry))
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
            if i == 2:
                two_done.set()
                release2.wait(timeout=5)
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    r = client.post(f"/api/lists/{orig}/rerun", json={"date_label": "10/7/2026"})
    assert r.status_code == 202, r.text
    new_id, jid = r.json()["list_id"], r.json()["job_id"]

    # The verdict with the counter at 0: the control for "the verdict is unchanged by the counter".
    assert entered.wait(timeout=5)
    at0 = _list_row(client, new_id)
    assert at0["status"] == "INCOMPLETE" and at0["computed"] == 0 and at0["total"] == 4
    perm0 = client.get(f"/api/lists/{new_id}/export/permission", params={"analysis": "post2020"})
    assert perm0.status_code == 200, perm0.text
    verdict0 = perm0.json()
    # a placeholder has no finished object yet, so nothing may be exported
    assert verdict0["permitted"] is False and verdict0["reason"] == "NOTHING_COMPUTED"

    release.set()
    assert two_done.wait(timeout=5)
    mid = _list_row(client, new_id)
    assert mid["status"] == "INCOMPLETE"
    assert mid["computed"] == 2
    assert mid["total"] == 4

    # The verdict reads finished objects, never the `computed` counter: the placeholder's rows stay 'pending'
    # until the commit, so the SAME refusal comes back with the counter at 2 as at 0.
    perm = client.get(f"/api/lists/{new_id}/export/permission", params={"analysis": "post2020"})
    assert perm.status_code == 200, perm.text
    mid_verdict = perm.json()
    for k in ("permitted", "reason", "list_status", "counts_trustworthy"):
        assert mid_verdict[k] == verdict0[k], (k, mid_verdict, verdict0)
    assert mid_verdict["computed"] == 2 and mid_verdict["total"] == 4

    # The whole-list mid-run export is refused the same way (no finished object, no file).
    exp = client.get(f"/api/lists/{new_id}/export", params={"analysis": "post2020"})
    assert exp.status_code == 409, exp.text
    assert exp.json()["detail"]["code"] == "EXPORT_NOTHING_COMPUTED"

    release2.set()
    st = _poll(client, jid, terminal=("done", "error"), timeout_s=10.0)
    assert st["state"] == "done", st

    done = _list_row(client, new_id)
    assert done["status"] == "COMPLETE"
    assert done["computed"] == 4
    assert done["total"] == 4


def test_counter_write_failure_never_fails_the_rerun(tmp_path, monkeypatch):
    """The best-effort counter write is swallowed: a write that raises on EVERY tick is
    logged and skipped, and the rerun still commits COMPLETE N/N (it never reaches fail_rerun with INTERNAL)."""
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod
    import app.results.bridge as bridge_mod

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        for i, _feat in enumerate(feats, start=1):
            if progress_cb is not None:
                progress_cb(i, len(feats))
        return _rows_for(feats)

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    attempts = {"n": 0}

    def _boom(*_a, **_k):
        attempts["n"] += 1
        raise RuntimeError("display DB is busy")

    monkeypatch.setattr(bridge_mod, "update_pending_progress", _boom)

    orig = _make_list(client, n=3)

    r = client.post(f"/api/lists/{orig}/rerun", json={"date_label": "10/7/2026"})
    assert r.status_code == 202, r.text
    new_id, jid = r.json()["list_id"], r.json()["job_id"]
    st = _poll(client, jid, terminal=("done", "error"), timeout_s=10.0)
    assert st["state"] == "done", st
    assert attempts["n"] > 0, "the counter write was attempted; its failure is what is under test"

    row = _list_row(client, new_id)
    assert row["status"] == "COMPLETE"
    assert row["computed"] == 3
    assert row["total"] == 3
