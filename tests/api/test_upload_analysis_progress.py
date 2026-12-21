# SPDX-License-Identifier: Apache-2.0
"""The upload status payload's additive analysis_progress rows and progress_step."""
from __future__ import annotations

import pytest

from app.api.routers.uploads import _analysis_progress
from app.core.models import JobRecord

PASS1 = ["results.postTab", "tab.recentDisturbanceAlerts"]


def _job(**kw):
    base = dict(job_id="j", list_id="l", state="analysing", records_total=10, records_processed=4)
    base.update(kw)
    return JobRecord(**base)


def _rows(rows):
    return [(r.ids, r.label_keys, r.done, r.total, r.state) for r in rows]


def test_no_ef_job_has_single_row():
    rows, step = _analysis_progress(_job(), "analysing")
    assert _rows(rows) == [(["post2020", "alerts"], PASS1, 4, 10, "running")]
    assert step == "analysing"


def test_ef_job_with_ef_not_started_has_pending_ef_row():
    rows, step = _analysis_progress(_job(analyses_ef=True), "analysing")
    assert _rows(rows)[1] == (["ef"], ["tab.emissionsFactor"], 0, 10, "pending")
    assert step == "analysing"


def test_ef_job_running_ef_row():
    rows, step = _analysis_progress(
        _job(analyses_ef=True, records_processed=10, ef_processed=3, ef_total=10), "analysing")
    assert [r.state for r in rows] == ["done", "running"]
    assert rows[1].done == 3 and step == "analysing"


@pytest.mark.parametrize("ef", [False, True])
def test_saving_when_every_row_done(ef):
    job = _job(analyses_ef=ef, records_processed=10, ef_processed=10 if ef else None, ef_total=10 if ef else None)
    rows, step = _analysis_progress(job, "analysing")
    assert all(r.state == "done" for r in rows) and step == "saving"


def test_committing_and_terminal_steps():
    assert _analysis_progress(_job(state="committing", records_processed=10), "registering")[1] == "committing"
    assert _analysis_progress(_job(state="awaiting_commit", records_processed=10), "awaiting_commit")[1] is None


def test_queued_without_total_is_empty():
    rows, step = _analysis_progress(_job(state="parsing", records_total=0, records_processed=0, analyses_ef=True), "parsing")
    assert rows == [] and step is None
