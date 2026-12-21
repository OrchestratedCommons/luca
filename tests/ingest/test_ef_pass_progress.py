# SPDX-License-Identifier: Apache-2.0
"""The upload's emissions-factor pass reports its own per-location completion (ef_processed/ef_total)
and never touches records_processed/records_total; the rerun callers pass no EF callback; legacy job tables migrate."""
from __future__ import annotations

import inspect

import duckdb
import pytest

import app.core.engine as engine_mod
import app.ingest.contract as contract
import app.ingest.contract_rerun as contract_rerun
from app.core.models import EfResult
from app.ingest import jobstore
from tests.ingest.test_ef_halted_pass_not_complete import env  # noqa: F401  (fixture)
from tests.ingest.test_upload_jobstore import _cfg


def test_ef_upload_writes_start_and_ef_progress_without_touching_records_counts(env, monkeypatch):  # noqa: F811
    cfg, src = env
    jobstore.create_job(cfg, job_id="p1", list_id="P1", list_name="P", commodity=None, tmp_path=src, analyses_ef=True)
    seen = []

    def ef(feats, datasets, ef_datasets, cfg_, progress_cb=None, **kw):
        j = jobstore.get_job(cfg, "p1")
        seen.append(("pre", j.ef_processed, j.ef_total, j.records_processed, j.records_total))
        for i, f in enumerate(feats, start=1):
            progress_cb(i, len(feats))
            j = jobstore.get_job(cfg, "p1")
            seen.append((i, j.ef_processed, j.ef_total, j.records_processed, j.records_total))
        return [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0) for f in feats], []

    monkeypatch.setattr(engine_mod, "process_features_ef", ef)
    contract.run_upload_job(src, cfg, job_id="p1", list_id="P1", list_name="P")
    # the unthrottled 0/N start write landed before the first location; the pass-1 pair is untouched by the EF pass
    assert seen[0][:3] == ("pre", 0, 3)
    assert [s[1:3] for s in seen[1:]] == [(1, 3), (2, 3), (3, 3)]
    assert all(s[3:] == seen[0][3:] for s in seen)


def test_no_ef_upload_never_writes_ef_pair(env):  # noqa: F811
    cfg, src = env
    jobstore.create_job(cfg, job_id="p2", list_id="P2", list_name="P", commodity=None, tmp_path=src)
    contract.run_upload_job(src, cfg, job_id="p2", list_id="P2", list_name="P")
    j = jobstore.get_job(cfg, "p2")
    assert (j.ef_processed, j.ef_total) == (None, None)


def test_rerun_callers_pass_no_ef_callback():
    src = inspect.getsource(contract_rerun)
    assert "ef_progress_cb" not in src
    assert inspect.signature(contract._analyse_to_run_db).parameters["ef_progress_cb"].default is None


def test_legacy_jobs_table_without_ef_columns_migrates_and_round_trips(tmp_path):
    cfg = _cfg(tmp_path)
    jobstore.init_jobstore(cfg)
    con = duckdb.connect(jobstore.jobstore_path(cfg))
    con.execute("ALTER TABLE upload_jobs DROP COLUMN ef_processed")
    con.execute("ALTER TABLE upload_jobs DROP COLUMN ef_total")
    con.close()
    jobstore.init_jobstore(cfg)
    jobstore.create_job(cfg, job_id="m1", list_id="L", list_name="L", commodity=None, tmp_path=None, analyses_ef=True)
    j = jobstore.get_job(cfg, "m1")
    assert (j.ef_processed, j.ef_total) == (None, None)
    jobstore.set_progress(cfg, "m1", ef_processed=2, ef_total=5)
    j = jobstore.get_job(cfg, "m1")
    assert (j.ef_processed, j.ef_total, j.records_processed, j.records_total) == (2, 5, 0, 0)
