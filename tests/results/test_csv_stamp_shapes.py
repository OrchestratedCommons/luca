# SPDX-License-Identifier: Apache-2.0
"""The machine header reads as a sentence, and every file already exported still imports.

The operator opened an export in Excel and found the old header hard to read, because the punctuation of the values
ran into the sentence:

    # luc-analytics-csv format=1 preamble=19 delimiter=, decimal=. lang=en

The header now separates the tag and each pair with ` | ` and quotes the two values that ARE punctuation, so the
keys and values read as words:

    # luc-analytics-csv | format=1 | preamble=19 | delimiter=',' | decimal='.' | lang=pt

`parse_stamp` reads BOTH shapes: the current one and the space-separated one every earlier release wrote, so an
export made before this change still imports. The line is still ONE quoted comment cell in every reader dialect.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io

import pytest

from app.results import csv_format

pytestmark = pytest.mark.register

NEW_COMMA = "# luc-analytics-csv | format=1 | preamble=19 | delimiter=',' | decimal='.' | lang=pt"
NEW_SEMICOLON = "# luc-analytics-csv | format=1 | preamble=2 | delimiter=';' | decimal=',' | lang=en"
OLD_COMMA = "# luc-analytics-csv format=1 preamble=12 delimiter=, decimal=. lang=en"
OLD_SEMICOLON = "# luc-analytics-csv format=1 preamble=12 delimiter=; decimal=, lang=en"
REQUIRED = {"format", "preamble", "delimiter", "decimal", "lang"}


def test_the_stamp_reads_as_a_sentence_with_quoted_punctuation():
    """The exact line the operator asked for, and the semicolon twin of it."""
    assert csv_format.stamp_line(csv_format.COMMA, preamble=19, lang="pt") == NEW_COMMA
    assert csv_format.stamp_line(csv_format.SEMICOLON, preamble=2, lang="en") == NEW_SEMICOLON


@pytest.mark.parametrize("dialect", csv_format.DIALECTS.values(), ids=lambda d: d.name)
def test_each_dialect_round_trips_through_the_stamp(dialect):
    """Write the header, wrap it as the comment cell the file carries, read it back: same fields."""
    line = csv_format.stamp_line(dialect, preamble=7, lang="es")
    cell = csv_format.comment_cell(line)
    assert cell.startswith('"# luc-analytics-csv | ') and cell.endswith('"')
    fields = csv_format.parse_stamp(cell)
    assert set(fields) == REQUIRED
    assert fields["format"] == csv_format.STAMP_VERSION
    assert fields["preamble"] == "7"
    assert fields["lang"] == "es"
    assert (fields["delimiter"], fields["decimal"]) == (dialect.delimiter, dialect.decimal)


@pytest.mark.parametrize("delimiter", ["|", ";", ","], ids=["pipe", "semicolon", "comma"])
def test_a_quoted_separator_value_never_splits_the_line(delimiter):
    """A `'|'` delimiter sits inside a ` | `-separated line: only the bare separator may split it."""
    dialect = csv_format.CsvDialect("probe", delimiter, ".")
    fields = csv_format.parse_stamp(csv_format.stamp_line(dialect, preamble=3, lang="en"))
    assert fields["delimiter"] == delimiter
    assert len(fields) == len(REQUIRED), fields


@pytest.mark.parametrize(
    "line, delimiter, decimal",
    [(OLD_COMMA, ",", "."), (OLD_SEMICOLON, ";", ",")],
    ids=["old-comma", "old-semicolon"],
)
def test_the_old_space_separated_shape_still_parses(line, delimiter, decimal):
    """Files exported before this change must still import, bare and as the quoted cell they were written as."""
    for text in (line, csv_format.comment_cell(line)):
        fields = csv_format.parse_stamp(text)
        assert (fields["delimiter"], fields["decimal"]) == (delimiter, decimal)
        assert fields["format"] == "1"
        assert fields["lang"] == "en"


def test_read_export_reads_a_file_in_the_old_shape(tmp_path):
    """The import path itself, on a file whose first line predates this change."""
    path = tmp_path / "old-shape.csv"
    old_header = OLD_SEMICOLON.replace("preamble=12", "preamble=2")
    path.write_bytes(
        "\ufeff".encode()
        + ("\r\n".join([csv_format.comment_cell(old_header), csv_format.comment_cell("# a citation, with a comma"),
                        "location_id;location_name", "1;Acme, Inc."])).encode()
    )
    fields, rows = csv_format.read_export(path)
    assert (fields["delimiter"], fields["decimal"]) == (";", ",")
    assert rows[0] == ["location_id", "location_name"]
    assert rows[1] == ["1", "Acme, Inc."]


@pytest.mark.parametrize("reader_delimiter", [",", ";", "\t"], ids=["comma-reader", "semi-reader", "tab-reader"])
@pytest.mark.parametrize("dialect", csv_format.DIALECTS.values(), ids=lambda d: d.name)
def test_the_stamp_is_still_one_comment_cell_in_every_reader_dialect(dialect, reader_delimiter):
    """A reader that guesses the separator (including tab) must still see the header as one field."""
    line = csv_format.stamp_line(dialect, preamble=5, lang="en")
    rows = list(csv.reader(io.StringIO(csv_format.comment_cell(line)), delimiter=reader_delimiter))
    assert rows == [[line]]


def test_a_file_without_the_header_is_still_refused():
    for text in ("location_id,location_name", "# luc-analytics-csvx | format=1 | preamble=1"):
        with pytest.raises(ValueError):
            csv_format.parse_stamp(text)
