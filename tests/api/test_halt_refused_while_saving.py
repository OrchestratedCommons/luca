# SPDX-License-Identifier: Apache-2.0
"""Halt & commit is refused (409, before the claim) while the labelled saving step shows, and the
race where the run finishes between the check and the claim keeps the partial_committing branch unchanged."""
from __future__ import annotations

import pytest

from app.ingest import jobstore
from tests.api.test_uploads_async import _client

pytestmark = pytest.mark.register


def _job(cfg, job_id, **fields):
    jobstore.init_jobstore(cfg)
    jobstore.create_job(cfg, job_id=job_id, list_id="L-" + job_id, list_name="N", commodity=None, tmp_path=None,
                        analyses_ef=fields.pop("analyses_ef", False))
    jobstore.set_state(cfg, job_id, "analysing", **fields)


def test_halt_is_refused_with_409_while_the_saving_step_shows(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _job(cfg, "s1", records_total=3, records_processed=3)
    claimed = []
    real = jobstore.claim_partial_commit
    monkeypatch.setattr(jobstore, "claim_partial_commit", lambda *a, **k: claimed.append(1) or real(*a, **k))
    r = client.post("/api/uploads/s1/halt")
    assert r.status_code == 409
    assert claimed == []                                        # refused BEFORE the claim
    assert jobstore.get_job(cfg, "s1").state == "analysing"     # nothing was claimed
    assert client.get("/api/uploads/s1").json()["progress_step"] == "saving"


def test_halt_is_refused_while_saving_with_ef_too(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _job(cfg, "s2", records_total=3, records_processed=3, analyses_ef=True, ef_processed=3, ef_total=3)
    assert client.post("/api/uploads/s2/halt").status_code == 409
    assert jobstore.get_job(cfg, "s2").state == "analysing"


def test_halt_while_analysing_still_claims(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _job(cfg, "s3", records_total=3, records_processed=1)
    r = client.post("/api/uploads/s3/halt")
    assert (r.status_code, r.json()) == (202, {"state": "partial_committing"})


def test_halt_in_the_ef_pass_still_claims(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _job(cfg, "s4", records_total=3, records_processed=3, analyses_ef=True, ef_processed=1, ef_total=3)
    assert client.post("/api/uploads/s4/halt").status_code == 202
