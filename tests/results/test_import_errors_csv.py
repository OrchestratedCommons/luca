# SPDX-License-Identifier: Apache-2.0
"""The import review's error CSV (error codes and localized explanations).

The file is built by app/results/export.py through the one CSV writer (csv_format): UTF-8 BOM,
RFC-4180 quoting, the formula-injection guard, the machine header, a localized header row, a stable
`error_code` column and the localized explanation rendered from that code. F-1: only a finished import
is exported, and the finished denominator travels in the first comment line.

Original to LUC Analytics.
"""
from __future__ import annotations

import asyncio
import csv
import io

import pytest

from app import i18n
from app.core.models import JobRecordRow
from app.results import export
from app.results.csv_format import COMMA, SEMICOLON, read_export


def row(load_order=0, name="Plot A", phase="analysis", status="error",
        error_code="ANALYSIS_ERROR", explanation="analysis failed"):
    return JobRecordRow(
        load_order=load_order,
        name=name,
        phase=phase,
        status=status,
        error_code=error_code,
        explanation=explanation,
    )


def parse(payload: bytes, dialect=COMMA):
    fields, rows = read_export(io.BytesIO(payload))
    return fields, rows


def header(payload: bytes, dialect=COMMA):
    return parse(payload, dialect)[1][0]


# ── bytes, header, denominator ──────────────────────────────────────────────────────────────────────────

def test_starts_with_utf8_bom_and_a_machine_header():
    payload = export.import_errors_csv_bytes([row()], total=1)
    assert payload.startswith(b"\xef\xbb\xbf")
    fields = parse(payload)[0]
    assert fields["delimiter"] == ","
    assert fields["preamble"] == "2"
    assert fields["lang"] == "en"


def test_first_comment_line_carries_the_finished_denominator():
    payload = export.import_errors_csv_bytes(
        [row(0), row(1, error_code="GEOMETRY_INVALID"), row(2, status="ok", error_code=None, explanation=None)],
        total=278,
    )
    text = payload.decode("utf-8-sig")
    lines = text.split("\r\n")
    assert "2 errors of 278" in lines[1]


def test_header_is_localized_in_french_and_the_error_code_column_is_stable():
    en = header(export.import_errors_csv_bytes([row()], total=1, lang="en"))
    fr = header(export.import_errors_csv_bytes([row()], total=1, lang="fr"))
    # The standard error number sits between the machine code and the explanation (ruling 2026-10-27).
    assert en == ["Order", "Name", "Phase", "Status", "Error code", "Error number", "Explanation"]
    assert fr == ["Ordre", "Nom", "Étape", "Statut", "Code d’erreur", "Numéro d’erreur", "Explication"]

    en_row = parse(export.import_errors_csv_bytes([row()], total=1, lang="en"))[1][1]
    fr_row = parse(export.import_errors_csv_bytes([row()], total=1, lang="fr"))[1][1]
    assert en_row[4] == fr_row[4] == "ANALYSIS_ERROR"      # the machine column never translates
    assert en_row[5] == fr_row[5] == "2001"                # nor does the standard number


def test_only_error_rows_are_written_and_order_is_one_based():
    records = [
        row(0, name="first", status="ok", error_code=None, explanation=None),
        row(1, name="second"),
        row(2, name="third", error_code="GEOMETRY_INVALID"),
    ]
    rows = parse(export.import_errors_csv_bytes(records, total=3))[1][1:]
    assert [r[1] for r in rows] == ["second", "third"]
    assert [r[0] for r in rows] == ["2", "3"]              # load_order + 1


# ── RFC 4180 quoting ────────────────────────────────────────────────────────────────────────────────────

def test_quotes_a_name_with_a_comma_a_quote_and_a_newline():
    name = 'A, B "quoted"\nnext line'
    payload = export.import_errors_csv_bytes([row(name=name)], total=1)
    raw = payload.decode("utf-8-sig")
    assert '"A, B ""quoted""\nnext line"' in raw
    assert parse(payload)[1][1][1] == name


def test_quotes_an_explanation_with_a_comma_and_a_newline():
    explanation = 'server said "no", then\nstopped'
    payload = export.import_errors_csv_bytes(
        [row(error_code="UNKNOWN_CODE", explanation=explanation)], total=1
    )
    assert parse(payload)[1][1][6] == explanation


def test_semicolon_dialect_moves_the_separator_and_is_declared():
    payload = export.import_errors_csv_bytes([row(name="A; B")], total=1, dialect=SEMICOLON)
    fields = parse(payload, SEMICOLON)[0]
    assert fields["delimiter"] == ";"
    assert parse(payload, SEMICOLON)[1][1][1] == "A; B"


# ── formula-injection guard (= + - @ tab CR) ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name", ["=cmd", "+cmd", "-cmd", "@cmd", "\tcmd", "\rcmd"])
def test_every_formula_lead_is_neutralised(name):
    payload = export.import_errors_csv_bytes([row(name=name)], total=1)
    cell = parse(payload)[1][1][1]
    assert cell == "'" + name


# ── explanations from the code ──────────────────────────────────────────────────────────────────────────

RECORD_CODES = [
    "GEOMETRY_INVALID",
    "POINT_SIZE_REQUIRED",
    "SIZE_VALUE_INVALID",
    "GEOMETRY_NOT_AREA",
    "GEOMETRY_SELF_INTERSECTION",
    "GEOMETRY_PINCHED",
    "GEOMETRY_SPIKE",
    "ANALYSIS_ERROR",
    "DATASETS_UNAVAILABLE",
    "INTERNAL",
    "LEGACY_UNCODED",
]


@pytest.mark.parametrize("code", RECORD_CODES)
@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_every_record_code_has_a_localized_explanation_in_every_locale(code, lang):
    payload = export.import_errors_csv_bytes(
        [row(load_order=1, error_code=code, explanation="SERVER ENGLISH")], total=1, lang=lang
    )
    explanation = parse(payload)[1][1][6]
    assert explanation and explanation != "SERVER ENGLISH"
    assert explanation.startswith(f"{export.queries.error_number(code)} - ")
    assert "2" in explanation                              # the 1-based row is interpolated


def test_an_unknown_code_falls_back_to_the_server_english_text():
    payload = export.import_errors_csv_bytes(
        [row(error_code="BRAND_NEW_CODE", explanation="the server said this")], total=1, lang="fr"
    )
    assert parse(payload)[1][1][6] == "the server said this"


def test_an_unknown_code_with_no_server_text_is_never_blank():
    payload = export.import_errors_csv_bytes(
        [row(error_code="BRAND_NEW_CODE", explanation=None)], total=1, lang="fr"
    )
    assert parse(payload)[1][1][6] == "BRAND_NEW_CODE"


# ── the route (F-1 gate + the same export module) ────────────────────────────────────────────────────────

class _Job:
    def __init__(self, state="awaiting_commit", total=2, processed=None, list_status="COMPLETE"):
        self.state = state
        self.records_total = total
        self.records_processed = total if processed is None else processed
        self.list_status = list_status


def _download(monkeypatch, job, records):
    from fastapi import HTTPException
    from app.api.routers import uploads as uploads_mod

    monkeypatch.setattr(uploads_mod.ingest, "get_job", lambda cfg, job_id: job)
    monkeypatch.setattr(uploads_mod.ingest, "get_records", lambda cfg, job_id: records)
    try:
        uploads_mod.download_upload_errors("job1", cfg=object(), lang="en", dialect=COMMA)
    except HTTPException as exc:
        return exc
    return None


def test_route_refuses_an_unfinished_analysis(monkeypatch):
    exc = _download(monkeypatch, _Job(state="analysing"), [row()])
    assert exc is not None and exc.status_code == 409
    assert exc.detail["code"] == "IMPORT_NOT_FINISHED"


def test_route_refuses_a_halted_partial_import_that_reached_done(monkeypatch):
    # A halt-and-commit ends in `done`, but only `processed` rows were written and the list is INCOMPLETE:
    # exporting here would print a partial aggregate ("k errors of 278") as if the analysis were finished.
    exc = _download(monkeypatch, _Job(state="done", total=278, processed=100, list_status="INCOMPLETE"), [row()])
    assert exc is not None and exc.status_code == 409
    assert exc.detail["code"] == "IMPORT_INCOMPLETE"


def test_route_refuses_a_done_import_whose_list_is_incomplete(monkeypatch):
    exc = _download(
        monkeypatch,
        _Job(state="done", total=278, processed=278, list_status="INCOMPLETE"),
        [row()],
    )
    assert exc is not None and exc.status_code == 409
    assert exc.detail["code"] == "IMPORT_INCOMPLETE"


def test_route_refuses_a_job_with_no_record_report_of_its_own(monkeypatch):
    # The re-run path also sets `done` + COMPLETE but writes no upload record report: an empty report must
    # not become "0 errors of 278".
    exc = _download(monkeypatch, _Job(state="done", total=278, processed=278), [])
    assert exc is not None and exc.status_code == 409
    assert exc.detail["code"] == "IMPORT_RECORDS_MISMATCH"


def test_route_returns_the_export_bytes_for_a_finished_analysis(monkeypatch):
    from app.api.routers import uploads as uploads_mod

    monkeypatch.setattr(uploads_mod.ingest, "get_job", lambda cfg, job_id: _Job(total=2))
    monkeypatch.setattr(uploads_mod.ingest, "get_records", lambda cfg, job_id: [row(0), row(1, name="Plot B")])
    response = uploads_mod.download_upload_errors("job1", cfg=object(), lang="fr", dialect=COMMA)

    async def collect():
        return b"".join([chunk async for chunk in response.body_iterator])

    body = asyncio.run(collect())
    assert body.startswith(b"\xef\xbb\xbf")
    assert parse(body)[1][0][0] == "Ordre"
    assert "attachment" in response.headers["content-disposition"]
