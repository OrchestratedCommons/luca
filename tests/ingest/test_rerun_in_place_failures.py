# SPDX-License-Identifier: Apache-2.0
"""In-place update failure and halt keep the previous results; concurrency and refusals by name."""
from __future__ import annotations

import threading
import time

import duckdb
import pytest

import app.core.datasets as datasets_mod
import app.ingest.contract as contract_mod

from tests.ingest.test_rerun_in_place import (
    _arm,
    _display_fingerprint,
    _force_legacy_vintage,
    _job_code,
    _list_row,
    _lists,
    _make_list,
    _rerun,
    _wait_state,
    env,
)

pytestmark = pytest.mark.register


# ── failure or halt keeps the previous results ───────────────────────────────────────────────────────────────────────
def _assert_list_unchanged(env, lid: str, before_fp: str, before_row: dict) -> None:
    row = _list_row(env["client"], lid)
    for k, v in before_row.items():
        if k == "update_in_progress":
            continue
        assert row[k] == v, k
    assert row["newer_data_available"] is True
    assert row["update_in_progress"] is None
    assert _display_fingerprint(env, lid) == before_fp


def test_failure_error_keeps_the_previous_results(env, monkeypatch):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=3)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)
    _arm(control, serial=2, block_at=None)
    control["fail"] = RuntimeError("engine down")

    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert r.json()["list_id"] == lid
    assert _wait_state(cfg, r.json()["job_id"], ("error", "done")) == "error"
    assert _job_code(cfg, r.json()["job_id"]) == "INTERNAL"
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_datasets_unavailable_keeps_the_previous_results(env, monkeypatch):
    from fastapi import HTTPException

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=3)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    def _boom(cfg):
        raise HTTPException(status_code=503, detail="Analysis datasets unavailable; cannot run synchronously.")

    monkeypatch.setattr(datasets_mod, "open_datasets", _boom)
    _arm(control, serial=2, block_at=None)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert _wait_state(cfg, r.json()["job_id"], ("error", "done")) == "error"
    assert _job_code(cfg, r.json()["job_id"]) == "DATASETS_UNAVAILABLE"
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_discarded_midrun_keeps_the_previous_results(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)
    assert client.delete(f"/api/uploads/{job_id}").status_code == 200
    control["release"].set()
    assert _wait_state(cfg, job_id, ("discarded", "error")) == "discarded"
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_interrupted_as_at_server_restart_keeps_the_previous_results(env):
    from app import ingest

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)
    assert ingest.sweep_interrupted(cfg) >= 1                # the server-restart sweep
    control["release"].set()
    assert _wait_state(cfg, job_id, ("interrupted", "error")) == "interrupted"
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_list_deleted_midrun_is_not_recreated(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _force_legacy_vintage(env, lid)

    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)
    assert client.delete(f"/api/lists/{lid}").status_code == 200
    control["release"].set()
    assert _wait_state(cfg, job_id, ("error", "done")) == "error"
    assert _job_code(cfg, job_id) == "RERUN_LIST_DELETED"
    assert lid not in _lists(client)                         # the list is NOT recreated


def test_failure_list_deleted_after_the_precheck_writes_no_orphans(env, monkeypatch):
    """Race: the list is deleted AFTER swap_run_into_list's pre-transaction check. The swap must catch it
    inside the transaction (the UPDATE row count), roll back, and leave no orphan result/s3/history rows."""
    from app.results import bridge as bridge_mod

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _force_legacy_vintage(env, lid)
    before_fp = _display_fingerprint(env, lid)

    real_copy = bridge_mod._copy_run_rows

    def _delete_then_copy(con, run_id, list_id, window, years):
        # the concurrent delete lands after the pre-BEGIN check (and after the in-transaction re-check), so only the
        # UPDATE's row-count guard can catch it before the swap commits
        con.execute("DELETE FROM lists WHERE list_id = ?", [list_id])
        return real_copy(con, run_id, list_id, window, years)

    monkeypatch.setattr(bridge_mod, "_copy_run_rows", _delete_then_copy)

    _arm(control, serial=2, block_at=None)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert _wait_state(cfg, job_id, ("error", "done")) == "error"
    assert _job_code(cfg, job_id) == "RERUN_LIST_DELETED"

    # the whole swap rolled back (the simulated in-transaction delete included): no orphan rows were committed
    assert _list_row(client, lid)["list_id"] == lid
    assert _display_fingerprint(env, lid) == before_fp
    con = duckdb.connect(env["db"], read_only=True)
    try:
        assert con.execute("SELECT COUNT(*) FROM post2020_results WHERE list_id = ?", [lid]).fetchone()[0] == 4
        assert con.execute("SELECT COUNT(*) FROM s3_metering WHERE list_id = ? AND phase = 'analysis'",
                           [lid]).fetchone()[0] == 1
        assert con.execute("SELECT COUNT(*) FROM list_run_history WHERE list_id = ?", [lid]).fetchone()[0] == 0
    finally:
        con.close()


# ── concurrency and refusals by name ─────────────────────────────────────────────────────────────────────────────────
def test_refused_already_running_for_an_in_place_update(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)

    for body in ({"mode": "in_place"}, {"mode": "copy"}, {}):
        again = _rerun(client, lid, **body)
        assert again.status_code == 409, (body, again.text)
        assert again.json()["detail"]["code"] == "RERUN_ALREADY_RUNNING"
        assert again.json()["detail"]["job_id"] == job_id
    # nothing was written by the refusals: the same job is the only active one for this list
    assert _list_row(client, lid)["update_in_progress"]["job_id"] == job_id

    control["release"].set()
    assert _wait_state(cfg, job_id, ("done", "error")) == "done"


def test_refused_already_running_for_a_copy_placeholder(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="copy")
    assert r.status_code == 202, r.text
    new_id, job_id = r.json()["list_id"], r.json()["job_id"]
    assert control["entered"].wait(timeout=5)
    again = _rerun(client, new_id, mode="in_place")
    assert again.status_code == 409, again.text
    assert again.json()["detail"]["code"] == "RERUN_ALREADY_RUNNING"
    control["release"].set()
    assert _wait_state(cfg, job_id, ("done", "error")) == "done"


def test_refused_cost_not_acknowledged_for_an_in_place_update(env, monkeypatch):
    from app.ingest import rerun as rerun_mod

    client = env["client"]
    lid = _make_list(client, n=2)
    monkeypatch.setattr(rerun_mod, "current_sources", lambda cfg, with_versions=True: {
        "int_dist": {"kind": "s3", "location": "s3://bucket/x.zarr", "version": None, "updatetime": None,
                     "identity": "i"}})
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "RERUN_COST_NOT_ACKNOWLEDGED"
    assert r.json()["detail"]["billed"] == ["int_dist"]


def test_refused_no_locations_for_an_in_place_update(env):
    client = env["client"]
    lid = _make_list(client, n=2)
    con = duckdb.connect(env["db"])
    try:
        con.execute("DELETE FROM post2020_results WHERE list_id = ?", [lid])
    finally:
        con.close()
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "RERUN_NO_LOCATIONS"


def test_refused_unknown_list_is_404(env):
    r = _rerun(env["client"], "synthetic-missing-fixture", mode="in_place")
    assert r.status_code == 404, r.text


def test_concurrent_in_place_requests_create_exactly_one_job(env, monkeypatch):
    """Race: the guard is check-then-act (`active_job_for_list` .. `create_job`) and FastAPI runs these
    sync endpoints in a threadpool, so two requests for the SAME list can both pass the check and both create a job
    (billing the S3 reads twice). The per-list lock makes check+create atomic: exactly ONE job exists and the loser
    is refused BY NAME, naming the winner's job. The winner is parked inside `create_job` so the loser reaches the
    check while no job exists yet; no real analysis is spawned (the run thread is stubbed)."""
    from app.ingest import jobstore

    client, cfg = env["client"], env["cfg"]
    lid = _make_list(client, n=2)

    real_create = jobstore.create_job
    entered = threading.Event()
    release = threading.Event()

    def slow_create(cfg_, **kwargs):
        entered.set()
        release.wait(timeout=5)          # hold the winner so the loser can reach the check
        return real_create(cfg_, **kwargs)

    monkeypatch.setattr(jobstore, "create_job", slow_create)
    monkeypatch.setattr(contract_mod, "run_rerun_job", lambda *a, **k: None)   # never spawn real analysis work

    responses: dict[str, object] = {}

    def _post(tag: str) -> None:
        responses[tag] = _rerun(client, lid, mode="in_place")

    first = threading.Thread(target=_post, args=("first",))
    first.start()
    assert entered.wait(timeout=5)                    # the winner is inside create_job, no job committed yet
    second = threading.Thread(target=_post, args=("second",))
    second.start()
    time.sleep(0.3)                                   # let the second request reach (and be refused at) the check
    release.set()
    first.join(timeout=10)
    second.join(timeout=10)
    assert not first.is_alive() and not second.is_alive()

    accepted = [r for r in responses.values() if r.status_code == 202]
    refused = [r for r in responses.values() if r.status_code == 409]
    assert len(accepted) == 1, {t: r.status_code for t, r in responses.items()}
    assert len(refused) == 1, {t: r.status_code for t, r in responses.items()}
    assert refused[0].json()["detail"]["code"] == "RERUN_ALREADY_RUNNING"
    assert refused[0].json()["detail"]["job_id"] == accepted[0].json()["job_id"]

    con = duckdb.connect(jobstore.jobstore_path(cfg), read_only=True)
    try:
        jobs = con.execute("SELECT job_id FROM upload_jobs WHERE list_id = ?", [lid]).fetchall()
    finally:
        con.close()
    assert len(jobs) == 1, jobs
    assert jobs[0][0] == accepted[0].json()["job_id"]


def test_failure_source_crs_unreadable_is_named_and_keeps_the_previous_results(env, monkeypatch, caplog):
    import logging
    from app.core.gridcells import SourceCrsRefused

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=3)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    def _bad(cfg):
        raise SourceCrsRefused(
            dataset="tcl_zarr",
            uri="/nowhere/tcl_year.zarr",
            declared_crs="not a CRS",
            reason="unreadable",
        )

    monkeypatch.setattr(datasets_mod, "open_datasets", _bad)
    caplog.set_level(logging.ERROR, logger="app.ingest.contract_rerun")
    _arm(control, serial=2, block_at=None)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert _wait_state(cfg, job_id, ("error", "done")) == "error"
    assert _job_code(cfg, job_id) == "SOURCE_CRS_UNREADABLE"
    job = client.get(f"/api/uploads/{job_id}").json()
    assert job["message"].startswith("2004 - ")
    assert "tcl_zarr" in job["message"]
    assert job["detail"]["dataset"] == "tcl_zarr"
    logged = " ".join(rec.getMessage() for rec in caplog.records)
    assert "tcl_zarr" in logged and "/nowhere/tcl_year.zarr" in logged and "not a CRS" in logged
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_source_area_crs_is_named_and_keeps_the_previous_results(env, monkeypatch):
    from app.core.gridcells import SourceCrsRefused

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=3)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    def _bad(cfg):
        raise SourceCrsRefused(
            dataset="sbtn_area_zarr",
            uri="/nowhere/sbtn_area.zarr",
            declared_crs="EPSG:3857",
            reason="area",
        )

    monkeypatch.setattr(datasets_mod, "open_datasets", _bad)
    _arm(control, serial=2, block_at=None)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert _wait_state(cfg, job_id, ("error", "done")) == "error"
    assert _job_code(cfg, job_id) == "SOURCE_AREA_CRS"
    job = client.get(f"/api/uploads/{job_id}").json()
    assert job["message"].startswith("2005 - ")
    assert "sbtn_area_zarr" in job["message"]
    assert job["detail"]["dataset"] == "sbtn_area_zarr"
    _assert_list_unchanged(env, lid, before_fp, before_row)


def test_failure_datasets_missing_is_named_and_keeps_the_previous_results(env, monkeypatch):
    from app.core.datasets import DatasetsMissing

    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=3)
    _force_legacy_vintage(env, lid)
    before_row, before_fp = _list_row(client, lid), _display_fingerprint(env, lid)

    def _missing(cfg):
        raise DatasetsMissing("pixel_area", "/nowhere/area.zarr")

    monkeypatch.setattr(datasets_mod, "open_datasets", _missing)
    _arm(control, serial=2, block_at=None)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert _wait_state(cfg, r.json()["job_id"], ("error", "done")) == "error"
    assert _job_code(cfg, r.json()["job_id"]) == "DATASETS_MISSING"
    _assert_list_unchanged(env, lid, before_fp, before_row)
