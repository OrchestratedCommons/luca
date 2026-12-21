# SPDX-License-Identifier: Apache-2.0
"""Add emissions factors to an EXISTING list: the rerun in_place path with `add_analyses=["ef"]`.

The ef-only run opens only the pixel area and the ef layers, runs only the ef pass over the stored locations (commodity
from the list, stored yields), and one display transaction replaces ONLY the list's ef rows. Engines and openers are
fakes; no dataset, no S3."""
from __future__ import annotations

import json
import time

import duckdb
import pytest

import app.core.datasets as datasets_mod
import app.core.engine as engine_mod
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import EfLossYearBin, EfResult
from app.ingest import jobstore, rerun
from app.results import dbconnect
from tests.api.test_upload_api import _client
from tests.ef_support import seed_ef_list

SIX = list(datasets_mod._DATASET_KEYS)
EF = list(datasets_mod._EF_DATASET_KEYS)
LOCS = [{"location_id": i, "name": f"L{i}", "area": 1.0} for i in (1, 2, 3)]
PLAIN = ("post2020", "alerts")
_REAL_DATASET_VERSIONS = datasets_mod.dataset_versions   # captured before the fixture stubs it


def _cfg(db, tmp_path):
    uris = {k: f"s3://bkt/{k}.zarr" for k in SIX + EF}
    return AppConfig(
        output=OutputConfig(duckdb_path=db), datasets=DatasetConfig(root=str(tmp_path), uris=uris),
        ingest=IngestConfig(upload_enabled=True, async_upload=AsyncUploadConfig(
            enabled=True, progress_flush_ms=0, max_concurrent_jobs=1, max_inflight_jobs=32, job_sweep_interval_s=0)))


@pytest.fixture
def env(demo_db, tmp_path, monkeypatch):
    cfg = _cfg(demo_db, tmp_path)
    seen = {"post": 0, "opened": None, "ef_feats": None, "ef_rows": None, "during": None}

    def fake_post(*a, **k):
        seen["post"] += 1
        raise AssertionError("the post2020/alerts pass ran during an ef-only run")

    def fake_open(cfg, keys=None):
        seen["opened"] = keys
        return {}

    def fake_ef(feats, datasets, ef_datasets, cfg, **kw):
        seen["ef_feats"] = feats
        if seen["during"]:
            seen["during"]()
        rows = [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0,
                         **engine_mod._ef_commodity(f)) for f in feats]
        return (seen["ef_rows"](rows) if seen["ef_rows"] else rows,
                [EfLossYearBin(location_id=1, gas="co2", loss_year=2025, mgco2e=1.5)])

    monkeypatch.setattr(engine_mod, "process_features", fake_post)
    monkeypatch.setattr(engine_mod, "process_features_ef", fake_ef)
    monkeypatch.setattr(datasets_mod, "open_datasets", fake_open)
    monkeypatch.setattr(datasets_mod, "open_ef_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "dataset_versions", lambda cfg, ef=False, keys=None: {"pixel_area": {"uri": "x"}})
    # every S3 read is faked here; the billed rerun's WRI list check is part of that same offline fixture
    monkeypatch.setattr(rerun, "check_wri_list", lambda cfg, *, billed, use_list_from: None)
    seed_ef_list(demo_db, tmp_path, "plain-1", locations=LOCS, analyses=PLAIN)
    c = dbconnect.connect(demo_db, retry_s=2.0)
    c.execute("UPDATE lists SET commodity = 'Soy' WHERE list_id = 'plain-1'")
    c.execute("INSERT INTO ef_yield VALUES ('plain-1', 2, 2025, 800.0)")
    c.close()
    return cfg, seen, demo_db


def _wait(cfg, job_id, terminal=("done", "error", "discarded")):
    for _ in range(500):
        job = jobstore.get_job(cfg, job_id)
        if job is not None and job.state in terminal:
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def _snapshot(db, list_id="plain-1"):
    con = duckdb.connect(db, read_only=True)
    try:
        lists = con.execute("SELECT * FROM lists WHERE list_id = ?", [list_id]).fetchdf().iloc[0].to_dict()
        tables = {t: con.execute(f"SELECT * FROM {t} WHERE list_id = ? ORDER BY ALL", [list_id]).fetchall()
                  for t in ("post2020_results", "alerts_results", "alert_day_bins", "list_run_history",
                            "ef_results", "ef_loss_year_bins", "ef_yield")}
        return lists, tables
    finally:
        con.close()


def _start(cfg, **kw):
    return rerun.start(cfg, "plain-1", acknowledge_cost=True, mode="in_place", add_analyses=("ef",), **kw)


def test_preview_costs_only_the_keys_the_ef_pass_opens(env):
    cfg, _seen, db = env
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        view = rerun.preview(cfg, con, "plain-1", add_ef=True)
        full = rerun.preview(cfg, con, "plain-1")
    finally:
        con.close()
    assert [d["cfg_key"] for d in view["datasets"]] == ["pixel_area"] + EF == view["billed"]
    assert [d["cfg_key"] for d in full["datasets"]] == SIX          # the plain preview is unchanged
    assert view["location_count"] == 3


def test_a_list_that_already_has_ef_is_refused_by_name(demo_db, tmp_path, env):
    cfg, _seen, db = env
    (tmp_path / "second").mkdir()
    seed_ef_list(db, tmp_path / "second", "ef-1", locations=LOCS)
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        with pytest.raises(rerun.RerunRefused) as p:
            rerun.preview(cfg, con, "ef-1", add_ef=True)
    finally:
        con.close()
    with pytest.raises(rerun.RerunRefused) as s:
        rerun.start(cfg, "ef-1", acknowledge_cost=True, mode="in_place", add_analyses=("ef",))
    assert p.value.code == s.value.code == rerun.EF_ALREADY_PRESENT


def test_the_cost_must_be_acknowledged_for_the_ef_keys_only(env):
    cfg, _seen, _db = env
    with pytest.raises(rerun.RerunRefused) as e:
        rerun.start(cfg, "plain-1", acknowledge_cost=False, mode="in_place", add_analyses=("ef",))
    assert e.value.code == rerun.COST_NOT_ACKNOWLEDGED and e.value.detail["billed"] == ["pixel_area"] + EF


def test_the_route_refuses_add_analyses_without_in_place_and_serves_the_preview(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    seed_ef_list(cfg.output.duckdb_path, tmp_path, "plain-1", locations=LOCS, analyses=PLAIN)
    for body in ({"add_analyses": ["ef"]}, {"add_analyses": ["ef"], "mode": "copy"}):
        r = client.post("/api/lists/plain-1/rerun", json=body)
        assert r.status_code == 422 and r.json()["detail"]["code"] == rerun.ADD_NEEDS_IN_PLACE
    assert client.post("/api/lists/plain-1/rerun", json={"add_analyses": ["x"], "mode": "in_place"}).status_code == 422
    p = client.get("/api/lists/plain-1/rerun/preview?add_analyses=ef")
    assert p.status_code == 200 and [d["cfg_key"] for d in p.json()["datasets"]] == ["pixel_area"] + EF


def test_the_ef_only_run_adds_ef_and_changes_nothing_else(env):
    cfg, seen, db = env
    before_lists, before_tables = _snapshot(db)
    started = _start(cfg)
    job = _wait(cfg, started["job_id"])
    assert job.state == "done" and (job.records_processed, job.records_total) == (3, 3)
    assert (job.locations_ok, job.locations_error) == (3, 0)
    assert seen["post"] == 0 and seen["opened"] == ("pixel_area",)
    # the ef pass got the list's commodity and its stored yields
    by_loc = {f.location_id: f.attrs for f in seen["ef_feats"]}
    assert by_loc[1]["_ef_commodity"] == {"display": "Soy", "code": "SOYB"}
    assert by_loc[2]["_ef_yield"] == {2025: 800.0} and "_ef_yield" not in by_loc[1]
    after_lists, after_tables = _snapshot(db)
    changed = {k for k in before_lists if str(before_lists[k]) != str(after_lists[k])}
    assert changed == {"analyses", "ef_analysis_date", "ef_dataset_version"}
    assert list(after_lists["analyses"]) == ["post2020", "alerts", "ef"]
    assert json.loads(after_lists["ef_dataset_version"]) == {"pixel_area": {"uri": "x"}}
    for t in ("post2020_results", "alerts_results", "alert_day_bins", "list_run_history", "ef_yield"):
        assert after_tables[t] == before_tables[t], t
    assert before_tables["ef_results"] == [] and len(after_tables["ef_results"]) == 3
    con = duckdb.connect(db, read_only=True)
    assert dict(con.execute("SELECT location_id, status FROM ef_results WHERE list_id = 'plain-1'").fetchall()) == {
        1: "yield_needed", 2: "ok", 3: "yield_needed"}
    con.close()
    assert len(after_tables["ef_loss_year_bins"]) == 1


def test_a_halted_ef_pass_leaves_the_list_unchanged(env):
    cfg, seen, db = env
    seen["ef_rows"] = lambda rows: rows[:1]
    before = _snapshot(db)
    job = _wait(cfg, _start(cfg)["job_id"])
    assert job.state == "error" and job.error_code == "RERUN_EF_INCOMPLETE"
    after = _snapshot(db)
    assert str(after[0]) == str(before[0]) and after[1] == before[1]


def test_a_discarded_ef_pass_leaves_the_list_unchanged(env):
    cfg, seen, db = env
    holder = {}
    seen["during"] = lambda: jobstore.set_state(cfg, holder["job"], "discarding")
    before = _snapshot(db)
    started = _start_with(cfg, holder)
    job = _wait(cfg, started["job_id"])
    assert job.state == "discarded"
    after = _snapshot(db)
    assert str(after[0]) == str(before[0]) and after[1] == before[1]


def _start_with(cfg, holder):
    # the fake pass reads the job id from `holder`: set it as soon as the job exists
    import threading
    started = {}

    def go():
        started.update(_start(cfg))
    t = threading.Thread(target=go)
    real = jobstore.create_job

    def spy(*a, **k):
        holder["job"] = k["job_id"]
        return real(*a, **k)
    jobstore.create_job = spy
    try:
        t.start()
        t.join()
    finally:
        jobstore.create_job = real
    return started


def test_the_ef_only_run_records_provenance_for_only_what_it_reads_and_ignores_a_missing_core_dataset(env, monkeypatch):
    cfg, _seen, db = env
    del cfg.datasets.uris["tcl_year"]        # a core dataset the ef pass never reads is absent
    monkeypatch.setattr(datasets_mod, "dataset_versions", _REAL_DATASET_VERSIONS)
    job = _wait(cfg, _start(cfg)["job_id"])
    assert job.state == "done", job.error
    con = duckdb.connect(db, read_only=True)
    try:
        recorded = json.loads(con.execute("SELECT ef_dataset_version FROM lists WHERE list_id = 'plain-1'").fetchone()[0])
    finally:
        con.close()
    from app.core import vintage
    assert set(recorded) == set(datasets_mod.ef_only_keys()) | {vintage.VINTAGE_KEY}
    with pytest.raises(Exception):           # the full ef set still needs every key (callers unchanged)
        _REAL_DATASET_VERSIONS(cfg, ef=True)


def test_the_ef_only_run_s3_reads_are_recorded_and_earlier_rows_kept(env):
    cfg, seen, db = env
    con = dbconnect.connect(db, retry_s=2.0)
    con.execute("INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes) "
                "VALUES ('plain-1', 'OLDRUN', 'analysis', 'tcl_year', 'GET', 4, 40)")
    con.close()
    from app.core import s3meter
    seen["during"] = lambda: s3meter.active().add("pixel_area", "GET", 123)
    job = _wait(cfg, _start(cfg)["job_id"])
    assert job.state == "done", job.error
    con = duckdb.connect(db, read_only=True)
    try:
        rows = con.execute("SELECT run_id, dataset, op, requests, bytes FROM s3_metering "
                           "WHERE list_id = 'plain-1' AND phase = 'analysis' ORDER BY run_id").fetchall()
    finally:
        con.close()
    assert ("OLDRUN", "tcl_year", "GET", 4, 40) in rows
    assert [r[1:] for r in rows if r[0] != "OLDRUN"] == [("pixel_area", "GET", 1, 123)]
