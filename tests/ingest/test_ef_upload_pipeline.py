# SPDX-License-Identifier: Apache-2.0
"""An upload that opts in to the emissions-factor analysis: the opt-in is persisted with the job, the run writes the ef
rows, yields and commodity, and the commit registers the list with the analysis (a list that did not opt in is
untouched). The engine and the dataset opener are fakes; no dataset, no S3."""
from __future__ import annotations

import duckdb
import pytest

import app.ingest.contract as contract
from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core.models import AlertsResult, EfLossYearBin, EfResult, Post2020Result
from app.ingest import jobstore
from app.ingest.contract_runstore import _commit_run_db_to_list

WINDOW = {"start_date": "2026-02-01", "start_mode": "auto", "end_date": "2026-05-31", "end_mode": "auto"}
_SQUARE = "POLYGON(({x} 1, {x2} 1, {x2} 2, {x} 2, {x} 1))"
CSV = "name,geometry,yield,commodity\n" + "\n".join(
    f"p{i},\"{_SQUARE.format(x=i, x2=i + 1)}\",{y},{c}"
    for i, (y, c) in enumerate([("1399.9846", "palm oil"), ("abc", "Coffee"), ("", "")], start=1)) + "\n"


@pytest.fixture
def env(tmp_path, monkeypatch):
    cfg = AppConfig(datasets=DatasetConfig(root=str(tmp_path), uris={}),
                    output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")))
    path = tmp_path / "plots.csv"
    path.write_text(CSV, encoding="utf-8")
    import app.core.datasets as datasets_mod
    import app.core.engine as engine_mod
    seen = {"ef_opened": 0, "ef_features": None}

    def fake_post(feats, datasets, cfg, window, **kw):
        return [Post2020Result(location_id=f.location_id, name=f.name, status="ok", total_area_ha=1.0)
                for f in feats], [AlertsResult(location_id=f.location_id, name=f.name, status="ok",
                                               total_area_ha=1.0) for f in feats], []

    def fake_ef(feats, datasets, ef_datasets, cfg, **kw):
        seen["ef_features"] = feats
        return ([EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0,
                          **engine_mod._ef_commodity(f)) for f in feats],
                [EfLossYearBin(location_id=1, gas="co2", loss_year=2025, mgco2e=1.0)])

    def fake_open_ef(cfg):
        seen["ef_opened"] += 1
        return {}

    monkeypatch.setattr(engine_mod, "process_features", fake_post)
    monkeypatch.setattr(engine_mod, "process_features_ef", fake_ef)
    monkeypatch.setattr(datasets_mod, "open_ef_datasets", fake_open_ef)
    monkeypatch.setattr(datasets_mod, "dataset_versions", lambda cfg, ef=False: {})
    return cfg, str(path), seen


def _analyse(env, **kw):
    cfg, path, _ = env
    return contract._analyse_to_run_db(path, cfg, list_id="L1", list_name="L", datasets={}, window=WINDOW, **kw)


def test_the_opt_in_is_persisted_with_the_job_and_defaults_off(tmp_path):
    cfg = AppConfig(datasets=DatasetConfig(root=str(tmp_path), uris={}),
                    output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")))
    for job_id, flag in (("j-on", True), ("j-off", False)):
        jobstore.create_job(cfg, job_id=job_id, list_id=job_id, list_name="x", commodity=None, tmp_path=None,
                            analyses_ef=flag)
    assert jobstore.get_job(cfg, "j-on").analyses_ef is True
    assert jobstore.get_job(cfg, "j-off").analyses_ef is False


def test_an_opted_in_run_writes_the_ef_rows_yields_and_commodity(env, tmp_path):
    run_id, run_db, feats, *_ = _analyse(env, analyses_ef=True, commodity="Soy")
    assert env[2]["ef_opened"] == 1
    con = duckdb.connect(run_db)
    assert con.execute("SELECT location_id, commodity, commodity_code FROM run_ef_results ORDER BY 1").fetchall() == [
        (1, "Palm Oil", "OILP"), (2, "Coffee", None), (3, "Soy", "SOYB")]      # blank fills from the list value
    assert con.execute("SELECT location_id, year, yield_kg_ha FROM run_ef_yield").fetchall() == [(1, 2025, 1399.9846)]
    codes = [[w["code"] for w in f.attrs.get("_validation_warnings", [])] for f in feats]
    assert "EF_YIELD_INVALID" not in codes[0] + codes[2]                   # the blank is not reported
    assert codes[1] == ["EF_YIELD_INVALID"]                                # "abc" is, through the row warnings
    con.close()


def test_the_commit_registers_the_list_with_the_analysis_and_keeps_the_yields(env):
    cfg = env[0]
    run_id, run_db, *_ = _analyse(env, analyses_ef=True)
    _commit_run_db_to_list(cfg, run_id=run_id, run_db=run_db, list_id="L1", list_name="L", window=WINDOW,
                           analyses_ef=True)
    d = duckdb.connect(cfg.output.duckdb_path)
    assert d.execute("SELECT analyses FROM lists WHERE list_id = 'L1'").fetchone()[0] == ["post2020", "alerts", "ef"]
    assert d.execute("SELECT location_id, status FROM ef_results ORDER BY 1").fetchall() == [
        (1, "ok"), (2, "yield_needed"), (3, "yield_needed")]
    assert d.execute("SELECT yield_kg_ha FROM ef_yield").fetchall() == [(1399.9846,)]


def test_a_run_that_did_not_opt_in_reads_no_ef_layer_and_writes_no_ef_row(env):
    cfg = env[0]
    run_id, run_db, *_ = _analyse(env)
    assert env[2]["ef_opened"] == 0
    _commit_run_db_to_list(cfg, run_id=run_id, run_db=run_db, list_id="L1", list_name="L", window=WINDOW)
    d = duckdb.connect(cfg.output.duckdb_path)
    assert d.execute("SELECT analyses FROM lists WHERE list_id = 'L1'").fetchone()[0] == ["post2020", "alerts"]
    assert d.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 0


def test_an_opted_in_upload_without_a_yield_column_is_refused_by_name(tmp_path, env):
    from app.ingest.contract_types import CSVMissingColumnsError
    cfg, path, _ = env
    (tmp_path / "plots.csv").write_text(CSV.replace(",yield,", ",other,"), encoding="utf-8")
    with pytest.raises(CSVMissingColumnsError):
        _analyse(env, analyses_ef=True)


def test_a_rerun_placeholder_of_an_ef_list_carries_pending_ef_rows(tmp_path):
    from app.results import bridge, dbconnect, schema, integrity
    display = str(tmp_path / "ph.duckdb")
    con = dbconnect.connect(display, retry_s=2.0)
    schema.init_db(con, [2024, 2025])
    rows = [(1, 0, "A", None, None, None), (2, 1, "B", None, None, None)]
    bridge.seed_pending_list(con, "N1", "List (2)", None, rows, ef_commodity={1: {"display": "Cocoa", "code": "COCO"}})
    assert con.execute("SELECT analyses FROM lists WHERE list_id = 'N1'").fetchone()[0] == ["post2020", "alerts", "ef"]
    assert con.execute("SELECT location_id, status, commodity, commodity_code FROM ef_results ORDER BY 1").fetchall() == [
        (1, "pending", "Cocoa", "COCO"), (2, "pending", None, None)]
    assert set(integrity.finished_state_map(con, "N1", analysis="ef").values()) == {integrity.NOT_COMPUTED}
    con.close()
