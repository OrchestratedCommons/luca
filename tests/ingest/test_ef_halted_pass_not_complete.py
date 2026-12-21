# SPDX-License-Identifier: Apache-2.0
"""A run whose emissions-factor pass halts (an ef row missing for a located feature) is partial, never COMPLETE, on the
rerun job path exactly as on the upload job path. Engines and opener are fakes; no dataset, no S3."""
from __future__ import annotations

import duckdb
import pytest

import app.core.datasets as datasets_mod
import app.core.engine as engine_mod
import app.ingest.contract as contract
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import AlertsResult, EfResult, Post2020Result
from app.ingest import contract_rerun, jobstore
from app.results import bridge, dbconnect, schema

_SQUARE = "POLYGON(({x} 1, {x2} 1, {x2} 2, {x} 2, {x} 1))"
CSV = "name,geometry,yield\n" + "\n".join(
    f"p{i},\"{_SQUARE.format(x=i, x2=i + 1)}\",1000" for i in (1, 2, 3)) + "\n"


@pytest.fixture
def env(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(root=str(tmp_path), uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")),
        ingest=IngestConfig(upload_enabled=True, async_upload=AsyncUploadConfig(
            enabled=True, progress_flush_ms=0, max_concurrent_jobs=1, max_inflight_jobs=32, job_sweep_interval_s=0)))
    con = duckdb.connect(cfg.output.duckdb_path)
    schema.init_db(con, [2024, 2025])
    con.close()
    src = tmp_path / "plots.csv"
    src.write_text(CSV, encoding="utf-8")

    def fake_post(feats, datasets, cfg, window, **kw):
        return [Post2020Result(location_id=f.location_id, name=f.name, status="ok", total_area_ha=1.0)
                for f in feats], [AlertsResult(location_id=f.location_id, name=f.name, status="ok",
                                               total_area_ha=1.0) for f in feats], []

    def fake_ef(feats, datasets, ef_datasets, cfg, **kw):      # the pass halts after the first location
        return [EfResult(location_id=feats[0].location_id, name=feats[0].name, status="ok", total_area_ha=2.0)], []

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    monkeypatch.setattr(engine_mod, "process_features", fake_post)
    monkeypatch.setattr(engine_mod, "process_features_ef", fake_ef)
    monkeypatch.setattr(datasets_mod, "open_ef_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "dataset_versions", lambda cfg, ef=False: {})
    jobstore.init_jobstore(cfg)
    return cfg, str(src)


def test_an_ef_rerun_whose_ef_pass_halts_is_not_complete(env):
    cfg, src = env
    feats = contract.validate_and_read(src, cfg)
    jobstore.create_job(cfg, job_id="r1", list_id="N1", list_name="N", commodity=None, tmp_path=None, analyses_ef=True)
    con = dbconnect.connect(cfg.output.duckdb_path, retry_s=2.0)
    bridge.seed_pending_list(con, "N1", "N", None, [(f.location_id, i, f.name, None, None, None)
                                                    for i, f in enumerate(feats)], ef_commodity={})
    con.close()
    contract_rerun.run_rerun_job(cfg, job_id="r1", list_id="N1", list_name="N", commodity=None, feats=feats,
                                 annotations={}, origin_list_id="O1", analyses_ef=True)
    job = jobstore.get_job(cfg, "r1")
    d = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    row = d.execute("SELECT status, computed, total FROM lists WHERE list_id = 'N1'").fetchone()
    d.close()
    assert (job.records_processed, row) == (1, ("INCOMPLETE", 1, 3))
    assert job.list_status != "COMPLETE"


def test_an_ef_upload_whose_ef_pass_halts_commits_partial_not_complete(env, monkeypatch):
    cfg, src = env
    jobstore.create_job(cfg, job_id="u1", list_id="N2", list_name="N", commodity=None, tmp_path=src, analyses_ef=True)
    real_ef = engine_mod.process_features_ef

    def halting_ef(*a, **kw):
        jobstore.set_state(cfg, "u1", "partial_committing")     # the operator's partial commit lands during the pass
        return real_ef(*a, **kw)

    monkeypatch.setattr(engine_mod, "process_features_ef", halting_ef)
    monkeypatch.setattr(jobstore, "claim_awaiting_commit", lambda cfg, job_id, **_: False)
    contract.run_upload_job(src, cfg, job_id="u1", list_id="N2", list_name="N")
    job = jobstore.get_job(cfg, "u1")
    assert (job.state, job.list_status, job.records_processed) == ("done", "INCOMPLETE", 1)


def test_an_ef_upload_whose_ef_pass_halts_awaits_commit_with_the_processed_count(env):
    cfg, src = env
    jobstore.create_job(cfg, job_id="u2", list_id="N3", list_name="N", commodity=None, tmp_path=src, analyses_ef=True)
    contract.run_upload_job(src, cfg, job_id="u2", list_id="N3", list_name="N")
    job = jobstore.get_job(cfg, "u2")
    assert (job.state, job.records_processed, job.records_total) == ("awaiting_commit", 1, 3)
