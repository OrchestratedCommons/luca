# SPDX-License-Identifier: Apache-2.0
"""The standard error number in every CSV export that carries an error explanation.

The operator ruling of 2026-10-27 (14:11 PT): an error written to a CSV file leads with a standard
numerical code, and the help documentation records the list of those codes. This module covers the file
side of that ruling, on the four export sites of app/results/export.py:

  * the post-2020 list CSV, the alerts list CSV and the windowed alerts CSV (the `error_number` column
    beside the unchanged `error_code` column, and an explanation led by the number);
  * the import review's error CSV (the same two columns, with the explanation in the export language).

It also pins the two guards the CSV writer owns, on a cell that now starts with a number: RFC 4180 quoting
of an explanation that holds a separator, and the formula-injection guard when a server text starts with a
formula lead (an unknown code keeps its raw text, so the guard is still the thing that protects the cell).

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io

import duckdb
import pytest

from app import i18n
from app.core.models import JobRecordRow
from app.results import export, queries
from app.results.csv_format import COMMA, SEMICOLON, read_export
from app.results.integrity import COMPLETE, FAILED

YEARS = [2021]


# ── fixtures that keep the export paths hermetic (no seeded database) ────────────────────────────────────

def _row(loc_id, *, status="ok", code=None, explanation=None):
    return {
        "location_id": loc_id,
        "name": f"loc-{loc_id}",
        "load_order": loc_id,
        "status": status,
        "centroid_lat": 1.0,
        "centroid_lon": 2.0,
        "total_area_ha": 10.0,
        "sbtn_area_ha": 4.0,
        "jrc_area_ha": 6.0,
        "sbtn_loss_ha": 1.0,
        "jrc_loss_ha": 2.0,
        "alert_area_ha": 3.0,
        "sbtn_alert_area_ha": 1.5,
        "jrc_alert_area_ha": 1.5,
        "window_start": "2026-01-01",
        "window_end": "2026-01-31",
        "error_code": code,
        "explanation": explanation,
    }


ROWS = [
    _row(1),
    _row(2, status="error", code="ANALYSIS_ERROR", explanation="Analysis failed for this location."),
    _row(3, status="error", code="GEOMETRY_INVALID", explanation="The location geometry could not be read."),
]
STATES = {1: COMPLETE, 2: FAILED, 3: FAILED}


def _post2020(monkeypatch):
    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_a, **_k: {
            "aggregate": None,
            "rows": [dict(r) for r in ROWS],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "vX",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: dict(STATES))
    monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 1, 3))
    return export.build_post2020_csv(duckdb.connect(":memory:"), "any", YEARS)


def _alerts(monkeypatch):
    monkeypatch.setattr(
        export.queries,
        "get_alerts_results",
        lambda *_a, **_k: {
            "rows": [dict(r) for r in ROWS],
            "alerts_analysis_date": "2026-01-15",
            "alerts_dataset_version": "vX",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: dict(STATES))
    monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 1, 3))
    return export.build_alerts_csv(duckdb.connect(":memory:"), "any", YEARS)


def _alerts_windowed(monkeypatch):
    monkeypatch.setattr(
        export.queries,
        "reaggregate_from_bins",
        lambda *_a, **_k: {"rows": [dict(r) for r in ROWS]},
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: dict(STATES))
    monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 1, 3))
    conn = duckdb.connect(":memory:")
    conn.execute("CREATE TABLE lists (list_id VARCHAR, processed_date VARCHAR, dataset_version VARCHAR)")
    conn.execute("INSERT INTO lists VALUES ('any', '2026-01-15', 'vX')")
    return export.build_alerts_csv(conn, "any", YEARS, start_day=1, end_day=2)


def _parse(csv_text):
    parsed = list(csv.reader(io.StringIO(csv_text)))
    header = parsed[0]
    return header, [dict(zip(header, r)) for r in parsed[1:]]


LIST_EXPORTS = [_post2020, _alerts, _alerts_windowed]


# ── the list exports ────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("build", LIST_EXPORTS, ids=["post2020", "alerts", "alerts_windowed"])
def test_the_error_number_column_sits_next_to_the_error_code_column(build, monkeypatch):
    header, _ = _parse(build(monkeypatch))
    assert header.index("error_number") == header.index("error_code") + 1
    assert header.index("explanation") == header.index("error_number") + 1


@pytest.mark.parametrize("build", LIST_EXPORTS, ids=["post2020", "alerts", "alerts_windowed"])
def test_each_error_row_carries_its_standard_number_and_a_led_explanation(build, monkeypatch):
    _, rows = _parse(build(monkeypatch))
    by_id = {int(r["location_id"]): r for r in rows}

    assert by_id[2]["error_code"] == "ANALYSIS_ERROR"          # the machine column never changes
    assert by_id[2]["error_number"] == "2001"
    assert by_id[2]["explanation"] == "2001 - Analysis failed for this location."

    assert by_id[3]["error_code"] == "GEOMETRY_INVALID"
    assert by_id[3]["error_number"] == "1001"
    assert by_id[3]["explanation"] == "1001 - The location geometry could not be read."


@pytest.mark.parametrize("build", LIST_EXPORTS, ids=["post2020", "alerts", "alerts_windowed"])
def test_a_finished_row_has_neither_a_code_nor_a_number_nor_an_explanation(build, monkeypatch):
    _, rows = _parse(build(monkeypatch))
    row = next(r for r in rows if int(r["location_id"]) == 1)
    assert (row["error_code"], row["error_number"], row["explanation"]) == ("", "", "")


def test_a_code_the_registry_does_not_know_gets_no_number_and_keeps_its_text(monkeypatch):
    """A number is never invented for an unknown code: the raw server text stays, unchanged."""
    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_a, **_k: {
            "aggregate": None,
            "rows": [_row(9, status="error", code="BRAND_NEW_CODE", explanation="server said this")],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "vX",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: {9: FAILED})
    monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 0, 1))
    _, rows = _parse(export.build_post2020_csv(duckdb.connect(":memory:"), "any", YEARS))
    assert rows[0]["error_code"] == "BRAND_NEW_CODE"
    assert rows[0]["error_number"] == ""
    assert rows[0]["explanation"] == "server said this"


# ── the import review's error CSV ──────────────────────────────────────────────────────────────────────

def _record(load_order=0, name="Plot A", code="ANALYSIS_ERROR", explanation="analysis failed", status="error"):
    return JobRecordRow(
        load_order=load_order,
        name=name,
        phase="analysis",
        status=status,
        error_code=code,
        explanation=explanation,
    )


def _import_csv(records, *, total=1, lang="en", dialect=COMMA):
    payload = export.import_errors_csv_bytes(records, total=total, lang=lang, dialect=dialect)
    _, rows = read_export(io.BytesIO(payload))
    return rows[0], rows[1:]


def test_the_import_csv_header_puts_the_number_between_the_code_and_the_explanation():
    header, _ = _import_csv([_record()])
    assert header == ["Order", "Name", "Phase", "Status", "Error code", "Error number", "Explanation"]


def test_the_import_csv_header_is_localized_in_every_language():
    expected = {
        "en": "Error number",
        "es": "Número de error",
        "fr": "Numéro d’erreur",
        "id": "Nomor kesalahan",
        "pt": "Número do erro",
    }
    for lang, label in expected.items():
        header, _ = _import_csv([_record()], lang=lang)
        assert header[5] == label, lang


@pytest.mark.parametrize("code,number", [("GEOMETRY_INVALID", "1001"), ("POINT_SIZE_REQUIRED", "1002"),
                                         ("SIZE_VALUE_INVALID", "1003"), ("ANALYSIS_ERROR", "2001"),
                                         ("DATASETS_UNAVAILABLE", "2002"), ("INTERNAL", "9001"),
                                         ("LEGACY_UNCODED", "9002")])
def test_the_import_csv_numbers_every_record_code(code, number):
    _, rows = _import_csv([_record(code=code, explanation="SERVER ENGLISH")])
    assert rows[0][4] == code                      # the machine column never translates
    assert rows[0][5] == number
    assert rows[0][6].startswith(f"{number} - ")


def test_the_import_csv_explanation_leads_with_the_number_in_the_export_language():
    _, rows = _import_csv([_record(load_order=1, code="GEOMETRY_INVALID")], lang="fr")
    assert rows[0][5] == "1001"
    assert rows[0][6].startswith("1001 - Ligne 2 :")     # localized text, 1-based row, the number first


def test_the_import_csv_leaves_an_unknown_code_unprefixed():
    _, rows = _import_csv([_record(code="BRAND_NEW_CODE", explanation="the server said this")], lang="fr")
    assert rows[0][4] == "BRAND_NEW_CODE"
    assert rows[0][5] == ""
    assert rows[0][6] == "the server said this"


# ── the two guards the CSV writer owns, on a cell that now starts with a number ─────────────────────────

def test_an_explanation_with_a_separator_and_a_newline_is_still_quoted_around_the_number():
    explanation = 'server said "no", then\nstopped'
    payload = export.import_errors_csv_bytes(
        [_record(code="UNKNOWN_CODE", explanation=explanation)], total=1
    )
    raw = payload.decode("utf-8-sig")
    assert '"server said ""no"", then\nstopped"' in raw
    _, rows = read_export(io.BytesIO(payload))
    assert rows[1][6] == explanation                     # unknown code: no number, text intact


def test_a_numbered_explanation_with_a_comma_survives_the_reader():
    """SIZE_VALUE_INVALID's English sentence holds commas, so the numbered cell must be quoted and read back whole."""
    explanation = i18n.t("en", "importCsv.error.SIZE_VALUE_INVALID", row=2)
    assert "," in explanation
    payload = export.import_errors_csv_bytes(
        [_record(load_order=1, code="SIZE_VALUE_INVALID", explanation="SERVER ENGLISH")], total=1
    )
    raw = payload.decode("utf-8-sig")
    assert '"1003 - ' + explanation.replace('"', '""') + '"' in raw
    _, rows = read_export(io.BytesIO(payload))
    assert rows[1][6] == "1003 - " + explanation


def test_a_server_text_that_starts_with_a_formula_lead_is_still_guarded():
    """An unknown code keeps its raw text, so the formula guard is what protects the cell."""
    payload = export.import_errors_csv_bytes(
        [_record(code="BRAND_NEW_CODE", explanation="=cmd|' /c calc'!A1")], total=1
    )
    _, rows = read_export(io.BytesIO(payload))
    assert rows[1][6] == "'=cmd|' /c calc'!A1"


def test_the_semicolon_dialect_keeps_the_number_cell_and_moves_the_separator():
    header, rows = _import_csv([_record(code="ANALYSIS_ERROR", name="A; B")], dialect=SEMICOLON)
    assert header[4:6] == ["Error code", "Error number"]
    assert rows[0][1] == "A; B"
    assert rows[0][5] == "2001"
    assert rows[0][6].startswith("2001 - ")


# ── the registry the file reads its numbers from ───────────────────────────────────────────────────────

def test_the_export_reads_the_numbers_from_the_one_registry():
    for code, entry in queries.ERROR_CODES.items():
        _, rows = _import_csv([_record(code=code, explanation="SERVER ENGLISH")])
        assert rows[0][5] == str(entry.number)
