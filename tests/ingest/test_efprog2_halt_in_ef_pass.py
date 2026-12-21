# SPDX-License-Identifier: Apache-2.0
"""A halt & commit inside the emissions-factor pass keeps every finished analysis. Fake engines, no
dataset, no S3. 3 plots; the ef pass finishes 1 and the halt lands."""
from __future__ import annotations

import duckdb
import pytest

import app.core.datasets as datasets_mod
import app.core.engine as engine_mod
import app.ingest.contract as contract
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import AlertsResult, EfResult, Post2020Result
from app.ingest import jobstore
from app.results import integrity, schema
from app.results.export_gate import export_permission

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
        jobstore.set_state(cfg, "h1", "partial_committing")
        return [EfResult(location_id=feats[0].location_id, name=feats[0].name, status="ok", total_area_ha=2.0)], []

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    monkeypatch.setattr(engine_mod, "process_features", fake_post)
    monkeypatch.setattr(engine_mod, "process_features_ef", fake_ef)
    monkeypatch.setattr(datasets_mod, "open_ef_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "dataset_versions", lambda cfg, ef=False: {})
    monkeypatch.setattr(jobstore, "claim_awaiting_commit", lambda cfg, job_id, **_: False)
    jobstore.init_jobstore(cfg)
    return cfg, str(src)


def _halted(env):
    cfg, src = env
    jobstore.create_job(cfg, job_id="h1", list_id="H1", list_name="N", commodity=None, tmp_path=src, analyses_ef=True)
    contract.run_upload_job(src, cfg, job_id="h1", list_id="H1", list_name="N")
    return cfg


def test_a_halt_in_the_ef_pass_keeps_the_finished_analyses_and_leaves_ef_not_computed(env):
    cfg = _halted(env)
    job = jobstore.get_job(cfg, "h1")
    d = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        counts = {t: d.execute(f"SELECT count(*) FROM {t} WHERE list_id = 'H1'").fetchone()[0]
                  for t in ("post2020_results", "alerts_results", "ef_results")}
        row = d.execute("SELECT status, computed, total FROM lists WHERE list_id = 'H1'").fetchone()
        post = integrity.finished_state_map(d, "H1", analysis="post2020")
        alerts = integrity.finished_state_map(d, "H1", analysis="alerts")
        ef = integrity.finished_state_map(d, "H1", analysis="ef")
        perm = {a: export_permission(d, "H1", analysis=a) for a in ("post2020", "alerts", "ef")}
    finally:
        d.close()
    assert (job.state, job.list_status) == ("done", "INCOMPLETE")
    assert counts == {"post2020_results": 3, "alerts_results": 3, "ef_results": 3}   # 1 finished + 2 pending identity rows
    assert row == ("INCOMPLETE", 1, 3)                                  # the both-analyses count, unchanged
    assert set(post.values()) == set(alerts.values()) == {integrity.COMPLETE}
    assert sorted(ef.values()) == [integrity.COMPLETE, integrity.NOT_COMPUTED, integrity.NOT_COMPUTED]
    assert integrity.NOT_COMPUTED not in integrity.COMPLETE_COMPATIBLE
    assert all(not p.permitted for p in perm.values())                    # whole-list exports stay refused


def test_the_race_where_the_run_finishes_before_the_claim_keeps_the_partial_committing_branch(env, monkeypatch):
    cfg, src = env
    real_post = engine_mod.process_features

    def post_then_halt(*a, **kw):                # the run completes, and the halt claim lands just after it
        out = real_post(*a, **kw)
        jobstore.set_state(cfg, "h1", "partial_committing")
        return out

    monkeypatch.setattr(engine_mod, "process_features", post_then_halt)
    jobstore.create_job(cfg, job_id="h1", list_id="H2", list_name="N", commodity=None, tmp_path=src, analyses_ef=False)
    contract.run_upload_job(src, cfg, job_id="h1", list_id="H2", list_name="N")
    j = jobstore.get_job(cfg, "h1")
    assert (j.state, j.list_status, j.records_processed, j.records_total) == ("done", "COMPLETE", 3, 3)


def test_the_ef_tab_lists_every_plot_and_the_unfinished_ones_carry_no_number(env):
    from app.results import queries

    cfg = _halted(env)
    d = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        body = queries.get_ef_results(d, "H1", cfg)
    finally:
        d.close()
    assert (body["total"], body["pending"], body["locations_ok"]) == (3, 2, 1)
    by = {r["location_id"]: r for r in body["rows"]}
    assert sorted(r["status"] for r in by.values()) == ["ok", "pending", "pending"]
    for r in by.values():
        if r["status"] == "pending":
            assert [r[k] for k in ("total_area_ha", "yield_kg_ha", "production_mg", "ef")] == [None] * 4
            assert r["wire_state"] == "Idle"                        # the existing NOT_COMPUTED wire value


def test_running_the_list_again_in_place_with_ef_completes_the_unfinished_plots(env, monkeypatch):
    from app.ingest import contract_rerun
    from app.results import queries

    src_feats = contract.validate_and_read(env[1], env[0])     # read before the upload job removes its temp file
    cfg = _halted(env)

    def full_ef(feats, datasets, ef_datasets, cfg, **kw):
        return [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0) for f in feats], []

    monkeypatch.setattr(engine_mod, "process_features_ef", full_ef)
    jobstore.create_job(cfg, job_id="r1", list_id="H1", list_name="N", commodity=None, tmp_path=None, analyses_ef=True)
    contract_rerun.run_rerun_job(cfg, job_id="r1", list_id="H1", list_name="N", commodity=None, feats=src_feats,
                                 annotations={}, origin_list_id="H1", mode="in_place", analyses_ef=True)
    d = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        row = d.execute("SELECT status, computed, total FROM lists WHERE list_id = 'H1'").fetchone()
        ef = integrity.finished_state_map(d, "H1", analysis="ef")
        body = queries.get_ef_results(d, "H1", cfg)
    finally:
        d.close()
    assert row == ("COMPLETE", 3, 3)
    assert set(ef.values()) == {integrity.COMPLETE} and body["pending"] == 0
