# SPDX-License-Identifier: Apache-2.0
"""The upload status wire carries each record's standard error number.

The import review screen leads its explanation with the number the operator ruling of 2026-10-27 asks for.
The browser keeps no number table of its own, so the number must arrive on the record the status endpoint
serves: `RecordReportItem.error_number`, filled from the ONE registry (app/results/queries.py:ERROR_CODES).
A record whose code the registry does not know carries `null` and no invented number.

Original to LUC Analytics.
"""
from __future__ import annotations

import pytest

from app.api.routers import uploads as uploads_router
from app.core.models import JobRecord, JobRecordRow

pytestmark = pytest.mark.register


def _record(load_order, code, name="Plot"):
    return JobRecordRow(
        load_order=load_order,
        name=f"{name} {load_order}",
        phase="analysis",
        status="error" if code else "ok",
        error_code=code,
        explanation="server text" if code else None,
    )


def _job(records, state="awaiting_commit"):
    return JobRecord(
        job_id="job-numbers",
        list_id="list-1",
        state=state,
        records_total=len(records),
        records_processed=len(records),
        list_status="COMPLETE",
    )


def _status(client, monkeypatch, records):
    job = _job(records)
    monkeypatch.setattr(uploads_router.ingest, "get_job", lambda *_a, **_k: job)
    monkeypatch.setattr(uploads_router.ingest, "get_records", lambda *_a, **_k: records)
    res = client.get("/api/uploads/job-numbers")
    assert res.status_code == 200
    return res.json()


def test_every_record_carries_its_standard_number(client, monkeypatch):
    body = _status(
        client,
        monkeypatch,
        [_record(0, "GEOMETRY_INVALID"), _record(1, "ANALYSIS_ERROR"), _record(2, None)],
    )
    numbers = [(r["error_code"], r["error_number"]) for r in body["records"]]
    assert numbers == [("GEOMETRY_INVALID", 1001), ("ANALYSIS_ERROR", 2001), (None, None)]


def test_an_unknown_code_carries_no_number(client, monkeypatch):
    body = _status(client, monkeypatch, [_record(0, "BRAND_NEW_CODE")])
    assert body["records"][0]["error_code"] == "BRAND_NEW_CODE"
    assert body["records"][0]["error_number"] is None


def test_the_number_is_the_registrys_own_for_every_code(client, monkeypatch):
    from app.results import queries

    codes = list(queries.ERROR_CODE_NUMBER_MAP)
    body = _status(client, monkeypatch, [_record(i, code) for i, code in enumerate(codes)])
    got = {r["error_code"]: r["error_number"] for r in body["records"]}
    assert got == queries.ERROR_CODE_NUMBER_MAP
