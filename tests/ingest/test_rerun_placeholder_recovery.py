# SPDX-License-Identifier: Apache-2.0

"""A rerun placeholder that no job can commit any more is removed at startup.

A crash between seeding a rerun's placeholder list (INCOMPLETE, identity rows only) and its commit
leaves a list that never finishes. After the startup sweep marks its job interrupted, the placeholder
sweep removes it; a placeholder whose list still has a live job, and every committed list, is kept.
"""

import duckdb

from app.ingest import jobstore, rerun
from app.results.bridge import seed_pending_list
from app.results.schema import init_db
from tests.ingest.test_upload_jobstore import _cfg

_ROWS = [(1, 0, "Plot A", None, 10.0, None), (2, 1, "Plot B", None, 12.0, None)]


def _display(cfg, *placeholders, committed=()):
    con = duckdb.connect(cfg.output.duckdb_path)
    try:
        init_db(con)
        for list_id in placeholders:
            seed_pending_list(con, list_id, list_id, None, _ROWS)
        for list_id in committed:
            seed_pending_list(con, list_id, list_id, None, _ROWS)
            con.execute("UPDATE post2020_results SET status = 'ok' WHERE list_id = ?", [list_id])
            con.execute("UPDATE alerts_results SET status = 'ok' WHERE list_id = ?", [list_id])
    finally:
        con.close()


def _lists(cfg):
    con = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        return sorted(r[0] for r in con.execute("SELECT list_id FROM lists").fetchall())
    finally:
        con.close()


def _job(cfg, job_id, list_id, state):
    jobstore.init_jobstore(cfg)
    jobstore.create_job(cfg, job_id=job_id, list_id=list_id, list_name=list_id, commodity=None, tmp_path=None)
    if state != "queued":
        jobstore.set_state(cfg, job_id, state)


def test_interrupted_and_jobless_placeholders_are_removed(tmp_path):
    cfg = _cfg(tmp_path)
    _display(cfg, "crashed", "jobless", "live", committed=("done-list",))
    _job(cfg, "j-crashed", "crashed", "analysing")
    _job(cfg, "j-live", "live", "analysing")
    _job(cfg, "j-done", "done-list", "done")

    # the startup order: interrupted first (the dead process's jobs), then the placeholder sweep
    jobstore.sweep_interrupted(cfg)
    _job(cfg, "j-live-2", "live", "queued")  # a job this process owns keeps its placeholder

    removed = rerun.sweep_orphan_placeholders(cfg)

    assert sorted(removed) == ["crashed", "jobless"]
    assert _lists(cfg) == ["done-list", "live"]


def test_placeholder_sweep_is_a_no_op_without_a_display_db(tmp_path):
    cfg = _cfg(tmp_path)
    assert rerun.sweep_orphan_placeholders(cfg) == []
