# SPDX-License-Identifier: Apache-2.0
"""EVERY attribution line is one quoted cell, in both dialects.

The operator ruling is "each one quoted cell". The first pass quoted a comment line only when it contained the
dialect's separator, so in the semicolon form NO citation line was quoted and in the comma form the terms line (it
holds no comma) was bare. Any reader that guesses the other separator — Google Sheets, LibreOffice with either
separator, Excel "From Text", or a program that assumed `,` — then split those lines into many cells above the table.

* every preamble line (the machine header included) starts with `"#` after an optional byte-order mark, in BOTH
  dialects;
* a line that holds neither separator is quoted too (it is the one the old rule left bare);
* a reader with either separator — or a tab — still gets exactly ONE field per comment line;
* the same holds for a real export served by the API in the semicolon form.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
from datetime import date

import pytest

from app.results import attribution, csv_format

pytestmark = pytest.mark.register

DAY = date(2026, 10, 1)
DIALECTS = [csv_format.COMMA, csv_format.SEMICOLON]


def _preamble_lines(block: str) -> list[str]:
    return block.rstrip("\r\n").split("\r\n")


@pytest.mark.parametrize("dialect", DIALECTS, ids=lambda d: d.name)
def test_every_preamble_line_starts_with_a_quote_and_a_hash(dialect):
    lines = _preamble_lines(attribution.csv_block("post2020", DAY, dialect=dialect))
    assert len(lines) > 2
    for line in lines:
        assert line.startswith('"# '), line[:60]
        assert line.endswith('"'), line[-30:]


@pytest.mark.parametrize("dialect", DIALECTS, ids=lambda d: d.name)
def test_a_line_with_neither_separator_is_still_quoted(dialect):
    """The discriminator for the old rule: the terms line holds no `,` and no `;`, so it was the bare one."""
    terms = next(
        line for line in _preamble_lines(attribution.csv_block("post2020", DAY, dialect=dialect))
        if "Special Terms" in line
    )
    assert "," not in terms and ";" not in terms, terms
    assert terms.startswith('"# '), terms[:40]


@pytest.mark.parametrize("dialect", DIALECTS, ids=lambda d: d.name)
@pytest.mark.parametrize("reader_delimiter", [",", ";", "\t"])
def test_a_reader_with_any_separator_keeps_each_comment_line_in_one_field(dialect, reader_delimiter):
    """An auto-detecting reader may guess either separator. Because every line is one fully quoted field, the guess
    cannot split it, and the cell's text is the comment line with its quotes removed."""
    block = attribution.csv_block("post2020", DAY, dialect=dialect)
    rows = list(csv.reader(io.StringIO(block), delimiter=reader_delimiter))
    lines = _preamble_lines(block)
    assert len(rows) == len(lines)
    for row, line in zip(rows, lines):
        assert len(row) == 1, (reader_delimiter, row[:3])
        assert row[0] == line[1:-1].replace('""', '"')
        assert row[0].startswith("# ")


def test_the_machine_header_is_quoted_too():
    block = attribution.csv_block("post2020", DAY)
    first = _preamble_lines(block)[0]
    assert first.startswith('"# luc-analytics-csv ')
    assert csv_format.parse_stamp(first)["delimiter"] == ","


def test_a_quote_inside_a_comment_line_is_doubled_not_left_to_break_the_cell():
    """RFC-4180 escaping in the always-quoted writer (no shipped citation holds a quote today, so pin the writer)."""
    assert csv_format.comment_cell('a "quoted" word') == '"a ""quoted"" word"'


def test_a_real_semicolon_export_keeps_every_comment_line_in_one_field(client):
    """End to end: the file the API serves in the semicolon form, read with `;` and with `,`."""
    res = client.get(
        "/api/lists/demo-001/export", params={"analysis": "post2020", "csv_format": "semicolon"}
    )
    assert res.status_code == 200, res.text
    text = res.content.decode("utf-8-sig")
    raw_lines = text.split("\r\n")
    header_at = next(i for i, line in enumerate(raw_lines) if line.startswith("location_id;"))
    assert header_at > 0
    for line in raw_lines[:header_at]:
        assert line.startswith('"# '), line[:60]
    for delimiter in (";", ","):
        rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
        for row in rows[:header_at]:
            assert len(row) == 1, (delimiter, row[:3])
            assert row[0].startswith("# ")
