# SPDX-License-Identifier: Apache-2.0
"""T9: commit-with-errors keeps BOTH a parse error and an analysis error as Error rows.

The review screen's D3 says Commit stays allowed with errors, and that the error rows become locations
with status Error in the list. This test turns that INHERITED claim into evidence at the point the job's
records are built (`app/ingest/contract_runstore.py:_build_record_report`), which is the same list of
rows the review table and the committed run are built from.

Original to LUC Analytics.
"""
from __future__ import annotations

from app.core.models import Post2020Result
from app.ingest.contract_runstore import _build_record_report
from app.ingest.reader import Feature


def _feat(location_id: int, name: str, geometry):
    return Feature(location_id=location_id, name=name, geometry=geometry)


def test_parse_and_analysis_errors_both_survive_as_error_rows():
    feats = [
        _feat(1, "good", {"type": "Point", "coordinates": [0, 0]}),
        _feat(2, "unparseable", None),
        _feat(3, "analysis-failed", {"type": "Point", "coordinates": [1, 1]}),
    ]
    feats[1].attrs["_ingest_error_code"] = "SIZE_VALUE_INVALID"
    feats[1].attrs["_ingest_error"] = "radius 999999 m exceeds cap"

    post_rows = [
        Post2020Result(location_id=1, name="good", status="ok"),
        # The engine emits a row for every feature, including a feature whose geometry did not parse
        # (shape(None) raises and becomes an error row); the geometry-is-None branch below still wins.
        Post2020Result(location_id=2, name="unparseable", status="error", error="NoneType: bad geometry"),
        Post2020Result(location_id=3, name="analysis-failed", status="error", error="ValueError: boom"),
    ]

    records = _build_record_report(feats, post_rows)
    by_order = {r.load_order: r for r in records}

    assert by_order[1].status == "error"
    assert by_order[1].phase == "parse"
    assert by_order[1].error_code == "SIZE_VALUE_INVALID"
    assert by_order[2].status == "error"
    assert by_order[2].phase == "analysis"
    assert by_order[2].error_code == "ANALYSIS_ERROR"
    assert by_order[0].status == "ok"
    # Every input feature is represented: commit is not allowed to drop the errors.
    assert len(records) == 3
