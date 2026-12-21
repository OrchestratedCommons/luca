# SPDX-License-Identifier: Apache-2.0
"""The list CSVs' explanation cell: the standard number and the sentence in the export language.

The operator ruling of 2026-10-27: an error written to a CSV file leads with a standard numerical code
"in front of any translated text language delivered". The import review's CSV already translated its
explanation; the two list exports (post-2020 and alerts, on the no-range and the windowed path) still wrote
the server's English text. This module pins:

  * the cell is `<number> - <sentence in the export language>`, from the ONE translation path
    (`app/results/export.py:_localized_explanation`), with the `Row N:` lead dropped because a list's rows
    are locations, not lines of an uploaded file;
  * English stays the default and is byte-identical to the registry's sentence, so no English baseline moves;
  * a code the registry does not know keeps its raw server text and gets no number, and a code the export
    language cannot explain falls back to English, still led by its number;
  * the help page's example row is the list CSV's real output, in each of the five languages.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
import json
import re
from pathlib import Path

import duckdb
import pytest

from app import i18n
from app.results import export, queries
from app.results.integrity import COMPLETE, FAILED

YEARS = [2021]
GUIDE = Path(__file__).resolve().parents[2] / "docs" / "user-guide"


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


def _one_error_row(code, explanation="SERVER ENGLISH"):
    return _row(9, status="error", code=code, explanation=explanation)


def _patch_list(monkeypatch, rows):
    monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: {int(r["location_id"]): FAILED for r in rows})
    monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 0, len(rows)))


def _post2020(monkeypatch, *, lang="en", rows=ROWS):
    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_a, **_k: {
            "aggregate": None,
            "rows": [dict(r) for r in rows],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "vX",
        },
    )
    _patch_list(monkeypatch, rows)
    return export.build_post2020_csv(duckdb.connect(":memory:"), "any", YEARS, lang=lang)


def _alerts(monkeypatch, *, lang="en", rows=ROWS):
    monkeypatch.setattr(
        export.queries,
        "get_alerts_results",
        lambda *_a, **_k: {
            "rows": [dict(r) for r in rows],
            "alerts_analysis_date": "2026-01-15",
            "alerts_dataset_version": "vX",
        },
    )
    _patch_list(monkeypatch, rows)
    return export.build_alerts_csv(duckdb.connect(":memory:"), "any", YEARS, lang=lang)


def _alerts_windowed(monkeypatch, *, lang="en", rows=ROWS):
    monkeypatch.setattr(
        export.queries, "reaggregate_from_bins", lambda *_a, **_k: {"rows": [dict(r) for r in rows]}
    )
    _patch_list(monkeypatch, rows)
    conn = duckdb.connect(":memory:")
    conn.execute("CREATE TABLE lists (list_id VARCHAR, processed_date VARCHAR, dataset_version VARCHAR)")
    conn.execute("INSERT INTO lists VALUES ('any', '2026-01-15', 'vX')")
    return export.build_alerts_csv(conn, "any", YEARS, start_day=1, end_day=2, lang=lang)


BUILDERS = [_post2020, _alerts, _alerts_windowed]
BUILDER_IDS = ["post2020", "alerts", "alerts_windowed"]
LANGS = list(i18n.SUPPORTED)


def _parse(csv_text):
    parsed = list(csv.reader(io.StringIO(csv_text)))
    header = parsed[0]
    return header, [dict(zip(header, r)) for r in parsed[1:]]


def _unified(monkeypatch, lang, rows=ROWS):
    """The whole export entry point, the one the route and the CLI call with the request's language."""
    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_a, **_k: {
            "aggregate": None,
            "rows": [dict(r) for r in rows],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "vX",
        },
    )
    _patch_list(monkeypatch, rows)
    monkeypatch.setattr(export, "require_list_export_permitted", lambda *_a, **_k: None)
    monkeypatch.setattr(export, "_list_meta", lambda *_a, **_k: None)
    monkeypatch.setattr(export, "_list_dataset_version", lambda *_a, **_k: None)
    payload = export.unified_csv_bytes(duckdb.connect(":memory:"), "any", "post2020", YEARS, lang=lang)
    return _parse(export.attribution.strip_csv_block(payload.decode("utf-8-sig")))


def _sentence(lang, code):
    """The app's own sentence for a code, without the row lead: the catalog text after its `{row}: ` lead.

    Expressed here independently of the export module on purpose: the test must fail if the export stops
    producing the sentence the app and the help page carry.
    """
    template = i18n.t(lang, f"importCsv.error.{code}")
    sentence = template.split(":", 1)[1].strip()
    return sentence[:1].upper() + sentence[1:]


# ── the translated cell ─────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("build", BUILDERS, ids=BUILDER_IDS)
def test_a_french_list_csv_leads_with_the_number_and_the_translated_sentence(build, monkeypatch):
    _, rows = _parse(build(monkeypatch, lang="fr"))
    row = next(r for r in rows if int(r["location_id"]) == 3)
    assert row["error_code"] == "GEOMETRY_INVALID"          # the machine column never translates
    assert row["error_number"] == "1001"
    assert row["explanation"] == "1001 - La géométrie de l’emplacement n’a pas pu être lue."


@pytest.mark.parametrize("build", BUILDERS, ids=BUILDER_IDS)
def test_a_spanish_list_csv_leads_with_the_number_and_the_translated_sentence(build, monkeypatch):
    _, rows = _parse(build(monkeypatch, lang="es"))
    row = next(r for r in rows if int(r["location_id"]) == 3)
    assert row["error_number"] == "1001"
    assert row["explanation"] == "1001 - No se pudo leer la geometría de la ubicación."


@pytest.mark.parametrize("lang", LANGS)
def test_every_code_in_every_export_language_is_its_number_and_its_translated_sentence(lang, monkeypatch):
    rows = [_one_error_row(code) for code in queries.ERROR_CODES]
    _, parsed = _parse(_post2020(monkeypatch, lang=lang, rows=rows))
    by_code = {r["error_code"]: r for r in parsed}
    for code, entry in queries.ERROR_CODES.items():
        assert by_code[code]["error_number"] == str(entry.number), (lang, code)
        assert by_code[code]["explanation"] == f"{entry.number} - {_sentence(lang, code)}", (lang, code)


def test_the_english_list_csv_keeps_the_registrys_sentence_unchanged(monkeypatch):
    """English is the default and the fallback: its cell is the registry sentence, so no English baseline moves."""
    rows = [_one_error_row(code) for code in queries.ERROR_CODES]
    _, parsed = _parse(_post2020(monkeypatch, rows=rows))
    for row in parsed:
        code = row["error_code"]
        assert row["explanation"] == f"{queries.error_number(code)} - {queries.ERROR_CODE_EXPLANATION_MAP[code]}"


def test_a_list_csv_cell_carries_no_row_lead(monkeypatch):
    """A list's rows are locations, not lines of an uploaded file: the lead would name a row that is not there."""
    _, rows = _parse(_post2020(monkeypatch, lang="fr"))
    cell = next(r for r in rows if int(r["location_id"]) == 3)["explanation"]
    assert "Ligne" not in cell and "{" not in cell


# ── the language the caller asks for reaches the cell ──────────────────────────────────────────

@pytest.mark.parametrize("lang", LANGS)
def test_the_language_the_caller_asks_for_reaches_the_explanation_cell(lang, monkeypatch):
    """`unified_csv_bytes(lang=...)` is the entry point the route and the CLI call: the cell follows it."""
    _, rows = _unified(monkeypatch, lang)
    cell = next(r for r in rows if int(r["location_id"]) == 3)["explanation"]
    assert cell == f"1001 - {_sentence(lang, 'GEOMETRY_INVALID')}"


# ── the fallbacks ───────────────────────────────────────────────────────────────────────────────────────

def test_a_code_the_registry_does_not_know_keeps_its_english_text_and_gets_no_number(monkeypatch):
    _, rows = _parse(
        _post2020(monkeypatch, lang="fr", rows=[_one_error_row("BRAND_NEW_CODE", "the server said this")])
    )
    assert rows[0]["error_code"] == "BRAND_NEW_CODE"
    assert rows[0]["error_number"] == ""
    assert rows[0]["explanation"] == "the server said this"


def test_a_code_the_export_language_cannot_explain_falls_back_to_english_with_its_number(monkeypatch):
    real_catalog = i18n.catalog

    def catalog_without_the_code(lang):
        tree = json.loads(json.dumps(real_catalog(lang)))
        if lang == "fr":
            tree["importCsv"]["error"].pop("GEOMETRY_INVALID", None)
        return tree

    monkeypatch.setattr(export.i18n, "catalog", catalog_without_the_code)
    _, rows = _parse(_post2020(monkeypatch, lang="fr"))
    cell = next(r for r in rows if int(r["location_id"]) == 3)["explanation"]
    assert cell == "1001 - The location geometry could not be read."


# ── the help page's example row is this cell ────────────────────────────────────────────────────────────

EXAMPLE = re.compile(r"`(1001 - [^`]+)`")


def _guide_page(lang, name):
    return GUIDE / name if lang == "en" else GUIDE / lang / name


@pytest.mark.parametrize("lang", LANGS)
def test_the_help_pages_example_row_is_the_list_csvs_real_output(lang, monkeypatch):
    """The reviewer's nit: the guide's example matched no real output. It is now the cell this export writes."""
    page = _guide_page(lang, "07-troubleshooting.md").read_text(encoding="utf-8")
    match = EXAMPLE.search(page)
    assert match, f"{lang}: the Error codes section shows no `1001 - ...` example"
    _, rows = _parse(_post2020(monkeypatch, lang=lang))
    cell = next(r for r in rows if int(r["location_id"]) == 3)["explanation"]
    assert match.group(1) == cell
