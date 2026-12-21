# SPDX-License-Identifier: Apache-2.0
"""The upload row enters awaiting_commit in ONE write that already carries the counts, so a poll never
sees awaiting_commit with records and counts that do not sum."""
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

    def fake_ef(feats, datasets, ef_datasets, cfg, **kw):
        return [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0) for f in feats], []

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    monkeypatch.setattr(engine_mod, "process_features", fake_post)
    monkeypatch.setattr(engine_mod, "process_features_ef", fake_ef)
    monkeypatch.setattr(datasets_mod, "open_ef_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "dataset_versions", lambda cfg, ef=False: {})
    jobstore.init_jobstore(cfg)
    return cfg, str(src)



def test_awaiting_commit_is_entered_with_counts_in_the_same_write(env, monkeypatch):
    cfg, src = env
    jobstore.create_job(cfg, job_id="u1", list_id="N2", list_name="N", commodity=None, tmp_path=src, analyses_ef=True)
    snaps = []
    real = jobstore.claim_awaiting_commit

    def wrapped(cfg_, job_id, **kw):
        won = real(cfg_, job_id, **kw)
        if won:
            snaps.append((jobstore.get_job(cfg_, job_id), jobstore.get_records(cfg_, job_id)))
        return won

    monkeypatch.setattr(jobstore, "claim_awaiting_commit", wrapped)
    contract.run_upload_job(src, cfg, job_id="u1", list_id="N2", list_name="N")
    assert len(snaps) == 1
    job, recs = snaps[0]
    assert job.state == "awaiting_commit"
    assert len(recs) == 3
    assert job.locations_ok + job.locations_error == job.records_total == 3
