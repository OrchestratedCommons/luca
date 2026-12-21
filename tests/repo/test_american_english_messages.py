# SPDX-License-Identifier: Apache-2.0
#
# The two API messages shown to a user are American English.
#
# The messages are asserted through the code that produces them, never a restated literal in a second place:
#   - app/results/queries.py exposes the INTERNAL explanation in ERROR_CODE_EXPLANATION_MAP;
#   - app/api/routers/uploads.py raises the 409 with the literal detail, so the endpoint is called
#     with its two ingest lookups stubbed and the raised HTTPException's detail is read.
from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers import uploads
from app.results import queries

EXPECTED_INTERNAL = "Analysis failed for an unrecognized reason."
EXPECTED_DISCARD_REFUSED = "Upload cannot be canceled in its current state"


def test_internal_explanation_is_american_english():
    assert queries.ERROR_CODE_EXPLANATION_MAP["INTERNAL"] == EXPECTED_INTERNAL


def test_discard_refused_message_is_american_english(monkeypatch):
    monkeypatch.setattr(uploads.ingest, "get_job", lambda cfg, job_id: SimpleNamespace(state="committing"))
    monkeypatch.setattr(uploads.ingest, "claim_discard", lambda cfg, job_id: False)

    with pytest.raises(HTTPException) as raised:
        uploads.discard_upload("job-1", cfg=None)

    assert raised.value.status_code == 409
    assert raised.value.detail == EXPECTED_DISCARD_REFUSED
