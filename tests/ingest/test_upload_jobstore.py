# SPDX-License-Identifier: Apache-2.0
import os
from pathlib import Path

import pytest

from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import JobRecordRow
from app.ingest import jobstore

pytestmark = pytest.mark.register


def _cfg(tmp_path):
    db = str(tmp_path / "display.duckdb")
    return AppConfig(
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
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(),
    )


def _create(cfg, job_id="j1", state=None):
    jobstore.init_jobstore(cfg)
    jobstore.create_job(
        cfg,
        job_id=job_id,
        list_id="l1",
        list_name="List One",
        commodity="cocoa",
        tmp_path=None,
    )
    if state and state != "queued":
        jobstore.set_state(cfg, job_id, state)


def test_jobstore_roundtrip_records(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg)
    rows = [
        JobRecordRow(load_order=0, name="A", phase="analysis", status="ok"),
        JobRecordRow(load_order=1, name="B", phase="parse", status="error", error_code="GEOMETRY_INVALID"),
    ]
    jobstore.write_records(cfg, "j1", rows)
    out = jobstore.get_records(cfg, "j1")
    assert len(out) == 2
    assert out[0].load_order == 0
    assert out[1].phase == "parse"


def test_claim_discard_extended_sources(tmp_path):
    cfg = _cfg(tmp_path)
    for state in ("awaiting_commit", "parsing", "awaiting_window", "analysing"):
        jid = f"j-{state}"
        _create(cfg, jid, state=state)
        assert jobstore.claim_discard(cfg, jid) is True
        assert jobstore.get_job(cfg, jid).state == "discarding"


def test_claim_partial_commit_running_only(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "jrun", state="analysing")
    assert jobstore.claim_partial_commit(cfg, "jrun") is True
    assert jobstore.get_job(cfg, "jrun").state == "partial_committing"

    _create(cfg, "jaw", state="awaiting_commit")
    assert jobstore.claim_partial_commit(cfg, "jaw") is False


def test_claim_forward_no_clobber(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "j2", state="discarding")
    won = jobstore.claim_forward(cfg, "j2", expect=("parsing",), to="awaiting_window", window_json="{}")
    assert won is False
    assert jobstore.get_job(cfg, "j2").state == "discarding"


def test_set_error_guard_does_not_clobber_control_states(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "jd", state="discarding")
    _create(cfg, "jp", state="partial_committing")

    jobstore.set_error(cfg, "jd", error_code="INTERNAL", message="x", detail={})
    jobstore.set_error(cfg, "jp", error_code="INTERNAL", message="x", detail={})

    assert jobstore.get_job(cfg, "jd").state == "discarding"
    assert jobstore.get_job(cfg, "jp").state == "partial_committing"


def test_finalize_discard_idempotent_and_cleans_files(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "j3", state="awaiting_commit")

    tmp_file = Path(tmp_path / "tmp.upload")
    run_file = Path(tmp_path / "run.duckdb")
    tmp_file.write_text("x", encoding="utf-8")
    run_file.write_text("x", encoding="utf-8")

    jobstore.set_state(cfg, "j3", "discarding", tmp_path=str(tmp_file), run_db_path=str(run_file))
    jobstore.finalize_discard(cfg, "j3")
    jobstore.finalize_discard(cfg, "j3")

    assert not tmp_file.exists()
    assert not run_file.exists()
    assert jobstore.get_job(cfg, "j3").state == "discarded"


def test_get_list_window_json_roundtrip(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "j4")
    payload = '{"start_date":"2026-01-01","start_mode":"auto","end_date":"2026-06-30","end_mode":"auto","confidence_min":3}'
    jobstore.set_state(cfg, "j4", "awaiting_window", window_json=payload)
    assert jobstore.get_job(cfg, "j4").window_json == payload


def test_sweep_expired_excludes_committing(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg, "exp", state="awaiting_commit")
    _create(cfg, "keep", state="committing")

    # force an old timestamp
    old = "2000-01-01 00:00:00"
    path = jobstore.jobstore_path(cfg)
    import duckdb

    con = duckdb.connect(path)
    con.execute("UPDATE upload_jobs SET updated_at = ? WHERE job_id IN ('exp','keep')", [old])
    con.close()

    swept = jobstore.sweep_expired(cfg, ttl_seconds=1)
    assert swept == 1
    assert jobstore.get_job(cfg, "exp").state == "expired"
    assert jobstore.get_job(cfg, "keep").state == "committing"


def test_job_record_warnings_roundtrip(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg)
    rows = [
        JobRecordRow(
            load_order=0,
            name="A",
            phase="analysis",
            status="ok",
            warnings=[{"code": "COORD_OUT_OF_RANGE", "severity": "warning", "message": "bad", "suggestion": None}],
        )
    ]
    jobstore.write_records(cfg, "j1", rows)
    out = jobstore.get_records(cfg, "j1")
    assert out[0].warnings and out[0].warnings[0]["code"] == "COORD_OUT_OF_RANGE"


def test_jobstore_migration_adds_column(tmp_path):
    cfg = _cfg(tmp_path)
    path = jobstore.jobstore_path(cfg)

    import duckdb

    con = duckdb.connect(path)
    con.execute(
        """
        CREATE TABLE upload_jobs (
            job_id VARCHAR PRIMARY KEY,
            list_id VARCHAR,
            list_name VARCHAR,
            commodity VARCHAR,
            state VARCHAR,
            records_total INTEGER,
            records_processed INTEGER,
            locations_ok INTEGER,
            locations_error INTEGER,
            run_id VARCHAR,
            run_db_path VARCHAR,
            tmp_path VARCHAR,
            window_json VARCHAR,
            error_code VARCHAR,
            error_message VARCHAR,
            error_detail VARCHAR,
            list_status VARCHAR,
            created_at TIMESTAMP,
            updated_at TIMESTAMP
        )
        """
    )
    con.execute(
        """
        CREATE TABLE upload_job_records (
            job_id VARCHAR NOT NULL,
            load_order INTEGER NOT NULL,
            name VARCHAR,
            phase VARCHAR NOT NULL,
            status VARCHAR NOT NULL,
            error_code VARCHAR,
            explanation VARCHAR,
            PRIMARY KEY (job_id, load_order)
        )
        """
    )
    con.execute(
        "INSERT INTO upload_jobs (job_id, list_id, state) VALUES ('j1', 'l1', 'queued')"
    )
    con.execute(
        "INSERT INTO upload_job_records (job_id, load_order, name, phase, status) VALUES ('j1', 0, 'A', 'analysis', 'ok')"
    )
    con.close()

    jobstore.init_jobstore(cfg)

    con = duckdb.connect(path)
    cols = {r[1] for r in con.execute("PRAGMA table_info('upload_job_records')").fetchall()}
    con.close()
    assert "warnings" in cols
    out = jobstore.get_records(cfg, "j1")
    assert len(out) == 1
    assert out[0].warnings is None


def test_job_record_warnings_none_when_absent(tmp_path):
    cfg = _cfg(tmp_path)
    _create(cfg)
    rows = [JobRecordRow(load_order=0, name="A", phase="analysis", status="ok", warnings=None)]
    jobstore.write_records(cfg, "j1", rows)
    out = jobstore.get_records(cfg, "j1")
    assert out[0].warnings is None
