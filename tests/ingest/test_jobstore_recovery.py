# SPDX-License-Identifier: Apache-2.0

"""Crash recovery of the job store: the startup sweeps and the in-process stale-job reclaim.

- `sweep_interrupted` flips every job a dead process left mid-flight, and leaves the user-held and
  terminal states alone.
- `sweep_orphan_run_dbs` deletes unreferenced run DBs past their TTL and keeps referenced or young ones.
- `sweep_stale_active` reclaims a job stuck in a worker state whose worker thread is gone.
"""

import os
import threading
import time
from datetime import timedelta

import pytest

from app.ingest import jobstore
from tests.ingest.test_upload_jobstore import _cfg


def _job(cfg, job_id, *, list_id="l1", state="queued"):
    jobstore.init_jobstore(cfg)
    jobstore.create_job(cfg, job_id=job_id, list_id=list_id, list_name=list_id, commodity=None, tmp_path=None)
    if state != "queued":
        jobstore.set_state(cfg, job_id, state)


def _age(cfg, job_id, seconds):
    with jobstore.rw(cfg) as con:
        con.execute(
            "UPDATE upload_jobs SET updated_at = ? WHERE job_id = ?",
            [jobstore._now() - timedelta(seconds=seconds), job_id],
        )


def _state(cfg, job_id):
    return jobstore.get_job(cfg, job_id).state


def test_sweep_interrupted_flips_in_flight_upload_jobs_only(tmp_path):
    cfg = _cfg(tmp_path)
    states = {
        "q": "queued", "p": "parsing", "a": "analysing", "c": "committing",
        "ac": "awaiting_commit", "d": "done", "e": "error", "x": "discarded",
    }
    for job_id, state in states.items():
        _job(cfg, job_id, state=state)

    assert jobstore.sweep_interrupted(cfg) == 4

    for job_id in ("q", "p", "a", "c"):
        assert _state(cfg, job_id) == "interrupted"
    for job_id in ("ac", "d", "e", "x"):
        assert _state(cfg, job_id) == states[job_id]


def test_sweep_orphan_run_dbs_deletes_only_old_unreferenced_files(tmp_path):
    cfg = _cfg(tmp_path)
    _job(cfg, "ref", state="awaiting_commit")
    base = cfg.output.duckdb_path
    referenced = f"{base}.ref.run.duckdb"
    orphan_old = f"{base}.gone.run.duckdb"
    orphan_young = f"{base}.young.run.duckdb"
    for path in (referenced, orphan_old, orphan_young):
        open(path, "wb").close()
    jobstore.set_state(cfg, "ref", "awaiting_commit", run_db_path=referenced)
    old = time.time() - 7200
    os.utime(referenced, (old, old))
    os.utime(orphan_old, (old, old))

    assert jobstore.sweep_orphan_run_dbs(cfg, 3600) == 1

    assert not os.path.exists(orphan_old)
    assert os.path.exists(referenced)
    assert os.path.exists(orphan_young)
    assert jobstore.sweep_orphan_run_dbs(cfg, 0) == 0  # a zero TTL disables the sweep


def test_stale_active_job_without_a_worker_is_reclaimed(tmp_path):
    cfg = _cfg(tmp_path)
    _job(cfg, "stale", state="analysing")
    _job(cfg, "recent", state="analysing")
    _job(cfg, "held", state="awaiting_commit")
    _job(cfg, "committing", state="committing")
    for job_id in ("stale", "held", "committing"):
        _age(cfg, job_id, 7200)

    assert jobstore.sweep_stale_active(cfg, 3600) == 1

    assert _state(cfg, "stale") == "interrupted"
    assert _state(cfg, "recent") == "analysing"
    assert _state(cfg, "held") == "awaiting_commit"
    assert _state(cfg, "committing") == "committing"
    assert jobstore.active_job_for_list(cfg, "l1") is not None  # the recent job still counts


def test_stale_active_job_with_a_live_worker_thread_is_kept(tmp_path):
    cfg = _cfg(tmp_path)
    _job(cfg, "busy", state="analysing")
    _age(cfg, "busy", 7200)
    release = threading.Event()
    worker = threading.Thread(target=release.wait, name="upload-job-busy", daemon=True)
    worker.start()
    try:
        assert "busy" in jobstore.live_worker_job_ids()
        assert jobstore.sweep_stale_active(cfg, 3600) == 0
        assert _state(cfg, "busy") == "analysing"
    finally:
        release.set()
        worker.join(timeout=5)
    assert jobstore.sweep_stale_active(cfg, 3600) == 1
    assert _state(cfg, "busy") == "interrupted"


def test_stale_active_sweep_scoped_to_one_list(tmp_path):
    cfg = _cfg(tmp_path)
    _job(cfg, "mine", list_id="l1", state="parsing")
    _job(cfg, "other", list_id="l2", state="parsing")
    _age(cfg, "mine", 7200)
    _age(cfg, "other", 7200)

    assert jobstore.sweep_stale_active(cfg, 3600, list_id="l1") == 1
    assert _state(cfg, "mine") == "interrupted"
    assert _state(cfg, "other") == "parsing"
    assert jobstore.sweep_stale_active(cfg, 0) == 0  # a zero ceiling disables the sweep


def test_a_stale_job_no_longer_blocks_a_rerun_of_its_list(tmp_path):
    """The rerun check reclaims a stuck job of the list before refusing by name."""
    import duckdb

    from app.ingest import rerun
    from app.results.schema import init_db

    cfg = _cfg(tmp_path)
    con = duckdb.connect(cfg.output.duckdb_path)
    init_db(con)
    con.close()
    _job(cfg, "stuck", list_id="gone-list", state="analysing")
    _age(cfg, "stuck", 7200)

    # Not refused as already running: the stuck job is reclaimed, and the (absent) list answers None.
    assert rerun.start(cfg, "gone-list", acknowledge_cost=True) is None
    assert _state(cfg, "stuck") == "interrupted"


def test_a_recent_job_still_blocks_a_rerun_by_name(tmp_path):
    from app.ingest import rerun

    cfg = _cfg(tmp_path)
    _job(cfg, "running", list_id="busy-list", state="analysing")
    with pytest.raises(rerun.RerunRefused) as exc:
        rerun.start(cfg, "busy-list", acknowledge_cost=True)
    assert exc.value.code == rerun.ALREADY_RUNNING
