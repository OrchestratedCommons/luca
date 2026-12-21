# SPDX-License-Identifier: Apache-2.0
"""A credential that cannot be read fails an analysis job as a typed, retryable DATASETS_UNAVAILABLE, never INTERNAL.
The opener is a fake that raises CredentialSourceBlocked; no dataset, no S3, no credential store."""
from __future__ import annotations

import os

import duckdb
import pytest

import app.core.datasets as datasets_mod
import app.ingest.contract as contract
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.credsources import CredentialSourceBlocked
from app.ingest import contract_rerun, contract_runstore, jobstore
from app.results import bridge, dbconnect, schema

CSV = "name,geometry,yield\np1,\"POLYGON((1 1, 2 1, 2 2, 1 2, 1 1))\",1000\n"
MSG = "Datasets are temporarily unavailable: the storage credential could not be read."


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
    state = {"exc": CredentialSourceBlocked("s3", "windows_credential_manager", "could_not_look")}

    def _open(cfg):
        raise state["exc"]

    monkeypatch.setattr(datasets_mod, "open_datasets", _open)
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {})
    jobstore.init_jobstore(cfg)
    return cfg, str(src), state


def _has_list(cfg, list_id: str) -> bool:
    d = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        return d.execute("SELECT count(*) FROM lists WHERE list_id = ?", [list_id]).fetchone()[0] > 0
    finally:
        d.close()


def _seed(cfg, feats, list_id: str) -> None:
    con = dbconnect.connect(cfg.output.duckdb_path, retry_s=2.0)
    bridge.seed_pending_list(con, list_id, "N", None, [(f.location_id, i, f.name, None, None, None)
                                                       for i, f in enumerate(feats)], ef_commodity={})
    con.close()


def _run_rerun(cfg, src, list_id: str, in_place: bool):
    feats = contract.validate_and_read(src, cfg)
    jobstore.create_job(cfg, job_id="r1", list_id=list_id, list_name="N", commodity=None, tmp_path=None)
    _seed(cfg, feats, list_id)
    contract_rerun.run_rerun_job(cfg, job_id="r1", list_id=list_id, list_name="N", commodity=None, feats=feats,
                                 annotations={}, origin_list_id="O1", mode="in_place" if in_place else "copy")
    return jobstore.get_job(cfg, "r1")


@pytest.mark.parametrize("token", ["could_not_look", "pinned_source_not_set"])
def test_upload_job_credential_blocked_is_typed_and_cleans_up(env, token):
    cfg, src, state = env
    state["exc"] = CredentialSourceBlocked("s3", "windows_credential_manager", token)
    jobstore.create_job(cfg, job_id="u1", list_id="N1", list_name="N", commodity=None, tmp_path=src)
    contract.run_upload_job(src, cfg, job_id="u1", list_id="N1", list_name="N")
    job = jobstore.get_job(cfg, "u1")
    assert (job.state, job.error_code, job.error_message) == ("error", "DATASETS_UNAVAILABLE", MSG)
    assert job.error_detail == {"credential_token": token}
    assert not os.path.exists(src)                      # the same cleanup the HTTPException clause does


@pytest.mark.parametrize("token", ["could_not_look", "pinned_source_not_set"])
def test_copy_rerun_credential_blocked_removes_placeholder(env, token):
    cfg, src, state = env
    state["exc"] = CredentialSourceBlocked("s3", "windows_credential_manager", token)
    job = _run_rerun(cfg, src, "N2", in_place=False)
    assert (job.state, job.error_code, job.error_message) == ("error", "DATASETS_UNAVAILABLE", MSG)
    assert job.error_detail == {"credential_token": token}
    assert not _has_list(cfg, "N2")


def test_in_place_rerun_credential_blocked_keeps_the_list(env):
    cfg, src, _ = env
    job = _run_rerun(cfg, src, "N3", in_place=True)
    assert (job.state, job.error_code) == ("error", "DATASETS_UNAVAILABLE")
    assert job.error_detail == {"credential_token": "could_not_look"}
    assert _has_list(cfg, "N3")


def test_fail_rerun_without_detail_still_writes_empty_detail(env):
    cfg, src, _ = env
    jobstore.create_job(cfg, job_id="r2", list_id="N4", list_name="N", commodity=None, tmp_path=None)
    contract_runstore.fail_rerun(cfg, "r2", "N4", "DATASETS_MISSING", "x", remove_placeholder=False)
    assert jobstore.get_job(cfg, "r2").error_detail == {}
