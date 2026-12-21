# SPDX-License-Identifier: Apache-2.0
"""The standard numeric error codes: one registry, and the user guide that must agree with it.

The operator ruling of 2026-10-27 (14:11 PT): an error written to a CSV export leads with a standard
numerical code, and the help documentation records the list of those codes. This module pins the three
things that can silently drift apart:

  * the registry itself (`app/results/queries.py:ERROR_CODES`): every pair code -> number, frozen here, so a
    number is never reused or renumbered;
  * the "Error codes" table of each of the five user-guide pages: exactly the registry's numbers, with a
    meaning that is the app's own translated explanation for that code;
  * the translated explanation of every code in all five server locales and all five web locales, so no
    reader is shown a number the app cannot explain.

Original to LUC Analytics.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app import i18n
from app.results import queries

ROOT = Path(__file__).resolve().parents[2]
GUIDE = ROOT / "docs" / "user-guide"

# THE PIN. A change to any pair fails here by name: a number is never reused and never renumbered, because a
# reader quotes it in a support request and a saved spreadsheet keeps the number it was written with. A NEW
# code adds a NEW row (and its row in the five user-guide tables).
PINNED_NUMBERS = {
    "GEOMETRY_INVALID": 1001,
    "POINT_SIZE_REQUIRED": 1002,
    "SIZE_VALUE_INVALID": 1003,
    "GEOMETRY_NOT_AREA": 1004,
    "GEOMETRY_SELF_INTERSECTION": 1005,
    "GEOMETRY_PINCHED": 1006,
    "GEOMETRY_SPIKE": 1007,
    "GEOMETRY_PARTS_SHARE_EDGE": 1008,
    "GEOMETRY_PARTS_OVERLAP": 1009,
    "GEOMETRY_HOLE_CROSSING": 1010,
    "GEOMETRY_HOLE_OUTSIDE": 1011,
    "GEOMETRY_HOLES_SPLIT": 1012,
    "GEOMETRY_TOO_SMALL": 1013,
    "ANALYSIS_ERROR": 2001,
    "DATASETS_UNAVAILABLE": 2002,
    "EF_LOSS_LAYER_MISSING": 2003,
    "SOURCE_CRS_UNREADABLE": 2004,
    "SOURCE_AREA_CRS": 2005,
    "INTERNAL": 9001,
    "LEGACY_UNCODED": 9002,
}

# The meaning the results projection serves, pinned with its number.
PINNED_EXPLANATIONS = {
    "GEOMETRY_INVALID": "The location geometry could not be read.",
    "POINT_SIZE_REQUIRED": "Point with no size",
    "SIZE_VALUE_INVALID": "A size value is missing, zero, or too large to use.",
    "GEOMETRY_NOT_AREA": "Line object",
    "GEOMETRY_SELF_INTERSECTION": "Self-intersection",
    "GEOMETRY_PINCHED": "Pinched shape",
    "GEOMETRY_SPIKE": "Zero-width spike",
    "GEOMETRY_PARTS_SHARE_EDGE": "Shared edges",
    "GEOMETRY_PARTS_OVERLAP": "Overlapping parts",
    "GEOMETRY_HOLE_CROSSING": "Crossing hole",
    "GEOMETRY_HOLE_OUTSIDE": "Misplaced hole",
    "GEOMETRY_HOLES_SPLIT": "Split by holes",
    "GEOMETRY_TOO_SMALL": "Plot too small",
    "ANALYSIS_ERROR": "Analysis failed for this location.",
    "DATASETS_UNAVAILABLE": "No dataset coverage for this location.",
    "EF_LOSS_LAYER_MISSING": "No tree cover loss data",
    "SOURCE_CRS_UNREADABLE": "Dataset coordinate system could not be converted",
    "SOURCE_AREA_CRS": "Area dataset not in WGS 84",
    "INTERNAL": "Analysis failed for an unrecognized reason.",
    "LEGACY_UNCODED": "This location failed and the reason was not recorded in a form we can classify.",
}

# The group of each range, from the ruling: the list's input, the analysis, the system.
RANGE_OF = {
    "GEOMETRY_INVALID": 1,
    "POINT_SIZE_REQUIRED": 1,
    "SIZE_VALUE_INVALID": 1,
    "GEOMETRY_NOT_AREA": 1,
    "GEOMETRY_SELF_INTERSECTION": 1,
    "GEOMETRY_PINCHED": 1,
    "GEOMETRY_SPIKE": 1,
    "GEOMETRY_PARTS_SHARE_EDGE": 1,
    "GEOMETRY_PARTS_OVERLAP": 1,
    "GEOMETRY_HOLE_CROSSING": 1,
    "GEOMETRY_HOLE_OUTSIDE": 1,
    "GEOMETRY_HOLES_SPLIT": 1,
    "GEOMETRY_TOO_SMALL": 1,
    "ANALYSIS_ERROR": 2,
    "DATASETS_UNAVAILABLE": 2,
    "EF_LOSS_LAYER_MISSING": 2,
    "SOURCE_CRS_UNREADABLE": 2,
    "SOURCE_AREA_CRS": 2,
    "INTERNAL": 9,
    "LEGACY_UNCODED": 9,
}

NUMBER_ROW = re.compile(r"^\|\s*(\d{4})\s*\|(.*)\|\s*$")


def _guide_page(lang: str, name: str) -> Path:
    return GUIDE / name if lang == "en" else GUIDE / lang / name


def _numbered_rows(page: Path) -> list[tuple[int, list[str]]]:
    """Every table row of the page whose first cell is a 4-digit number, as (number, all cells)."""
    out = []
    for line in page.read_text(encoding="utf-8").splitlines():
        m = NUMBER_ROW.match(line.strip())
        if m:
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            out.append((int(m.group(1)), cells))
    return out


# ── the registry ─────────────────────────────────────────────────────────────────────────────────────────

def test_the_registry_is_exactly_the_pinned_pairs():
    assert queries.ERROR_CODE_NUMBER_MAP == PINNED_NUMBERS
    assert queries.ERROR_CODE_EXPLANATION_MAP == PINNED_EXPLANATIONS


def test_the_two_maps_are_views_of_one_registry():
    assert set(queries.ERROR_CODES) == set(PINNED_NUMBERS)
    for code, entry in queries.ERROR_CODES.items():
        assert (entry.number, entry.explanation) == (PINNED_NUMBERS[code], PINNED_EXPLANATIONS[code])


def test_every_number_is_four_digits_and_unique():
    numbers = list(queries.ERROR_CODE_NUMBER_MAP.values())
    assert len(numbers) == len(set(numbers)), "two codes share a number"
    for number in numbers:
        assert 1000 <= number <= 9999


def test_each_code_sits_in_the_range_of_its_cause():
    for code, group in RANGE_OF.items():
        number = queries.ERROR_CODE_NUMBER_MAP[code]
        assert number // 1000 == group, f"{code} -> {number} is outside the {group}xxx range"


def test_the_registry_covers_every_code_the_import_path_can_emit():
    """The twenty codes: thirteen input, three analysis, two dataset, two system."""
    assert set(queries.ERROR_CODES) == set(RANGE_OF)


@pytest.mark.parametrize("code,number", sorted(PINNED_NUMBERS.items()))
def test_error_number_lookup_is_forgiving_about_case_and_space(code, number):
    assert queries.error_number(code) == number
    assert queries.error_number(f"  {code.lower()} ") == number


@pytest.mark.parametrize("value", [None, "", "BRAND_NEW_CODE", 1001, object()])
def test_an_unknown_code_has_no_number(value):
    assert queries.error_number(value) is None


def test_with_error_number_leads_the_text_and_never_shows_a_bare_number():
    assert queries.with_error_number("GEOMETRY_INVALID", "The geometry failed.") == (
        "1001 - The geometry failed."
    )
    assert queries.with_error_number("BRAND_NEW_CODE", "server said this") == "server said this"
    assert queries.with_error_number("GEOMETRY_INVALID", None) == ""
    assert queries.with_error_number(None, "server said this") == "server said this"


# ── the user guide ───────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_the_guide_table_lists_exactly_the_registrys_numbers(lang):
    """Adding a code without its row in this language's table fails here, by name."""
    rows = _numbered_rows(_guide_page(lang, "07-troubleshooting.md"))
    assert [number for number, _ in rows] == sorted(PINNED_NUMBERS.values())


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_every_guide_row_has_a_note_a_meaning_and_an_action(lang):
    for number, cells in _numbered_rows(_guide_page(lang, "07-troubleshooting.md")):
        assert len(cells) == 4, f"{lang}: row {number} is not a four-column table row"
        assert cells[0] == str(number)
        assert cells[1], f"{lang}: row {number} has no note"
        assert cells[2], f"{lang}: row {number} has no meaning"
        assert cells[3], f"{lang}: row {number} has no action"


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_the_guide_error_table_delimiter_matches_its_four_columns(lang):
    """A header of four cells over a three-cell delimiter is not a table to a Markdown renderer."""
    lines = _guide_page(lang, "07-troubleshooting.md").read_text(encoding="utf-8").splitlines()
    first_row = next(i for i, line in enumerate(lines) if NUMBER_ROW.match(line.strip()))
    delimiters = [
        line for line in lines[max(0, first_row - 4):first_row]
        if line.strip().startswith("|") and "---" in line
    ]
    assert delimiters, f"{lang}: the numbered table has no delimiter row"
    delimiter_cells = delimiters[-1].strip().strip("|").split("|")
    assert len(delimiter_cells) == 4, (
        f"{lang}: the numbered table's delimiter row does not have four cells"
    )


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
@pytest.mark.parametrize("name", ["07-troubleshooting.md", "02-lists.md"])
def test_every_table_row_has_as_many_cells_as_its_header(lang, name):
    """A table row with a missing cell is not the table the header promises, in every language."""
    in_table = False
    header_cells = 0
    for line_no, line in enumerate(_guide_page(lang, name).read_text(encoding="utf-8").splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith("|") and stripped.endswith("|"):
            cells = stripped.strip("|").split("|")
            if not in_table:
                in_table = True
                header_cells = len(cells)
            else:
                assert len(cells) == header_cells, (
                    f"{lang}: {name}:{line_no} has {len(cells)} cells under a "
                    f"{header_cells}-cell header"
                )
        else:
            in_table = False
            header_cells = 0


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_each_guide_note_is_the_apps_own_explanation_for_that_number(lang):
    """The help page, the screen and the CSV say the same thing: the note cell is the app's sentence."""
    locale = json.loads((ROOT / "app" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
    by_number = {number: cells for number, cells in _numbered_rows(_guide_page(lang, "07-troubleshooting.md"))}
    for code, number in PINNED_NUMBERS.items():
        app_text = locale["importCsv"]["error"][code]
        app_text = re.sub(r"^[^:]{1,20}:\s+", "", app_text)      # drop the "Row {row}: " lead
        assert by_number[number][1].casefold() == app_text.casefold(), f"{lang}: {number} {code}"


def _anchor(heading: str) -> str:
    """The anchor a Markdown renderer gives a heading: lower case, punctuation dropped, spaces to hyphens."""
    text = re.sub(r"[^\w\- ]", "", heading.lower(), flags=re.UNICODE)
    return text.strip().replace(" ", "-")


def _error_codes_anchor(lang: str) -> str:
    """The anchor of the section that owns this language's numbered table, read from the page itself."""
    heading = None
    for line in _guide_page(lang, "07-troubleshooting.md").read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            heading = line[3:].strip()
        if NUMBER_ROW.match(line.strip()):
            assert heading, f"{lang}: the numbered table has no heading"
            return _anchor(heading)
    raise AssertionError(f"{lang}: the page has no numbered error table")


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_the_exports_page_links_to_the_error_codes_anchor(lang):
    """A link to the page is not a link to the section: the reviewer's nit asked for the anchor itself."""
    page = _guide_page(lang, "05-exports.md").read_text(encoding="utf-8")
    assert f"07-troubleshooting.md#{_error_codes_anchor(lang)}" in page
    assert "error_number" in page


# ── the explanations themselves, in every locale of both catalogs ───────────────────────────────────────

@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_every_code_has_a_server_explanation_in_every_locale(lang):
    locale = json.loads((ROOT / "app" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
    error = locale["importCsv"]["error"]
    for code in PINNED_NUMBERS:
        assert error.get(code), f"{lang}: no server explanation for {code}"


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_every_code_has_a_web_explanation_in_every_locale(lang):
    locale = json.loads(
        (ROOT / "web" / "src" / "locales" / lang / "upload.json").read_text(encoding="utf-8")
    )
    records = locale.get("records", {})
    for code in PINNED_NUMBERS:
        assert records.get(code), f"{lang}: no web explanation for {code}"


@pytest.mark.parametrize("lang", list(i18n.SUPPORTED))
def test_the_web_catalog_lists_no_record_code_the_registry_does_not_know(lang):
    """A code the browser can render but the registry cannot number would show an explanation with no number."""
    locale = json.loads(
        (ROOT / "web" / "src" / "locales" / lang / "upload.json").read_text(encoding="utf-8")
    )
    assert set(locale.get("records", {})) == set(PINNED_NUMBERS)
