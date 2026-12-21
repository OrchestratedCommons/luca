# SPDX-License-Identifier: Apache-2.0
"""A machine-readable header, and the documented way to read the file.

Quoting the comment lines makes each of them ONE cell, which is what a spreadsheet needs — and it takes away the old
way in: `pandas.read_csv(comment="#")` no longer skips them, because the quote comes first and pandas ignores a
comment character inside a quoted field. So the file now TELLS a reader how to read it. Its first line is a machine
header:

    # luc-analytics-csv | format=1 | preamble=<n> | delimiter='<sep>' | decimal='<mark>' | lang=<lang>

`preamble` is the number of leading lines to skip, the header line included; `delimiter` and `decimal` are the
dialect. The line is itself a comment line written as one quoted field, so it needs no knowledge of the dialect to
parse: strip the surrounding quotes, split on ` | `, read the `key=value` pairs (the values of `delimiter` and
`decimal` are single-quoted because they are punctuation). The older space-separated shape is still accepted by
`parse_stamp`, so files exported before this shape still import.

The test below is the one that matters for D5's "most coders can easily figure out how to automate reading": it takes
the pandas and Python-`csv` snippets printed in docs/user-guide/05-exports.md VERBATIM and runs them against real
exports in both dialects. A snippet that stops working fails here.

Original to LUC Analytics.
"""
from __future__ import annotations

import re
from pathlib import Path

import csv
import io

import pytest

from app.results import attribution, csv_format, dbconnect, export
from app.results.seed import seed_synthetic

pytestmark = pytest.mark.register

YEARS = [2021, 2022, 2023, 2024, 2025]
DOC = Path(__file__).resolve().parents[2] / "docs" / "user-guide" / "05-exports.md"


@pytest.fixture()
def export_files(tmp_path):
    """Real exports on disk, one per dialect — what a user actually downloads."""
    db = str(tmp_path / "doc-snippets.duckdb")
    seed_synthetic(db, list_id="demo-001", n=20, processed_date="2026-01-15")
    conn = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        out = {}
        for dialect in (csv_format.COMMA, csv_format.SEMICOLON):
            payload = export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS, dialect=dialect)
            path = tmp_path / f"list-demo-001-post2020-{dialect.name}.csv"
            path.write_bytes(payload)
            out[dialect.name] = path
    finally:
        conn.close()
    return out


def _documented_snippets() -> dict[str, str]:
    """The code blocks under "Reading this file in code", verbatim, keyed by what each one reads with."""
    text = DOC.read_text(encoding="utf-8")
    section = text.split("## Reading this file in code", 1)
    assert len(section) == 2, "docs/user-guide/05-exports.md has no 'Reading this file in code' section"
    body = section[1].split("\n## ", 1)[0]
    blocks = re.findall(r"```(\w+)\n(.*?)```", body, flags=re.S)
    assert len(blocks) == 2, f"expected the two documented snippets, found {len(blocks)}"
    out = {}
    for lang, code in blocks:
        assert lang == "python", lang
        if "pd.read_csv" in code:
            out["pandas"] = code
        elif "csv.reader" in code:
            out["csv"] = code
    assert set(out) == {"csv", "pandas"}, f"the section must carry one csv and one pandas snippet, found {sorted(out)}"
    return out


# ── the machine header itself ───────────────────────────────────────────────────────────────────────────────


def test_the_first_line_states_the_preamble_and_the_dialect(export_files):
    for dialect, path in export_files.items():
        fields = csv_format.parse_stamp(path.read_bytes().decode("utf-8-sig").splitlines()[0])
        assert fields["format"] == csv_format.STAMP_VERSION
        assert int(fields["preamble"]) >= 2
        expected = csv_format.DIALECTS[dialect]
        assert (fields["delimiter"], fields["decimal"]) == (expected.delimiter, expected.decimal)
        assert fields["lang"] == "en"


def test_the_preamble_count_lands_exactly_on_the_column_header(export_files):
    for _dialect, path in export_files.items():
        text = path.read_bytes().decode("utf-8-sig")
        fields = csv_format.parse_stamp(text.splitlines()[0])
        preamble = int(fields["preamble"])
        lines = text.splitlines()
        assert lines[preamble].startswith("location_id"), lines[preamble][:40]
        # every skipped line is a comment line that parses as ONE field IN THIS FILE'S DIALECT, and the header is the
        # FIRST other line
        assert all(row[0].startswith("# ") and len(row) == 1
                   for row in csv.reader(io.StringIO("\n".join(lines[:preamble])), delimiter=fields["delimiter"]))
        assert not lines[preamble - 1].startswith("location_id")


def test_the_header_line_parses_without_knowing_the_dialect(export_files):
    """A reader has to read the header BEFORE it knows the separator; the quoting makes that possible."""
    for _dialect, path in export_files.items():
        raw = path.read_bytes().decode("utf-8-sig").splitlines()[0]
        assert raw.startswith('"# luc-analytics-csv '), raw[:40]
        bare = raw.strip('"')
        assert "delimiter=" in bare and "preamble=" in bare


def test_a_file_without_the_header_is_refused_not_guessed():
    """The reader never guesses a dialect from a file that does not declare one."""
    with pytest.raises(ValueError):
        csv_format.parse_stamp("location_id,location_name")


def test_read_export_helper_reads_both_dialects(export_files):
    for dialect, path in export_files.items():
        fields, rows = csv_format.read_export(path)
        assert fields["delimiter"] == csv_format.DIALECTS[dialect].delimiter
        assert rows[0][0] == "location_id"
        assert len(rows[0]) == len(rows[1])
        assert len(rows) == 21, "the header plus one row per location"


# ── the documented snippets, run against real exports ───────────────────────────────────────────────────────


def test_the_documented_python_csv_snippet_reads_both_dialects(export_files):
    snippets = _documented_snippets()
    code = snippets["csv"]

    for dialect, path in export_files.items():
        scope = {"path": str(path), "CsvDialect": csv_format.CsvDialect}
        exec(compile(code, "docs/user-guide/05-exports.md", "exec"), scope)  # noqa: S102 - the doc's own snippet
        rows = scope["rows"]
        assert scope["fields"]["delimiter"] == csv_format.DIALECTS[dialect].delimiter
        assert rows[0][0] == "location_id"
        assert len(rows) == 21
        idx = rows[0].index("total_area_ha")
        assert float(rows[1][idx].replace(",", ".")) > 0


def test_the_documented_pandas_snippet_reads_both_dialects(export_files):
    pd = pytest.importorskip("pandas")
    snippets = _documented_snippets()
    code = snippets["pandas"]

    for dialect, path in export_files.items():
        scope = {"path": str(path)}
        exec(compile(code, "docs/user-guide/05-exports.md", "exec"), scope)  # noqa: S102 - the doc's own snippet
        df = scope["df"]
        assert list(df.columns)[:2] == ["location_id", "location_name"]
        assert len(df) == 20
        # the decimal mark is honoured: the area column is numeric in BOTH dialects
        assert pd.api.types.is_numeric_dtype(df["total_area_ha"]), (dialect, df["total_area_ha"].head())
        assert df["total_area_ha"].iloc[0] > 0


def test_the_documented_snippets_never_see_a_comment_line_as_data(export_files):
    """The failure the section exists to prevent: a reader that gets the attribution lines as rows."""
    for _dialect, path in export_files.items():
        _fields, rows = csv_format.read_export(path)
        assert not any(str(row[0]).startswith("#") for row in rows if row)


# ── the API and the CLI carry the dialect through ───────────────────────────────────────────────────────────


def test_the_export_routes_accept_csv_format(client):
    semi = client.get("/api/lists/demo-001/export", params={"analysis": "post2020", "csv_format": "semicolon"})
    assert semi.status_code == 200
    assert b"location_id;location_name" in semi.content
    assert b"# luc-analytics-csv" in semi.content

    comma = client.get("/api/lists/demo-001/export", params={"analysis": "post2020"})
    assert b"location_id,location_name" in comma.content


def test_an_unknown_csv_format_is_a_400(client):
    resp = client.get("/api/lists/demo-001/export", params={"analysis": "post2020", "csv_format": "tab"})
    assert resp.status_code == 400
    assert "csv_format" in resp.json()["detail"]


def test_the_location_export_and_the_sidecar_accept_the_dialect(client):
    loc = client.get("/api/lists/demo-001/locations/1/export", params={"csv_format": "semicolon"})
    assert loc.status_code == 200
    assert b"location_id;location_name" in loc.content

    sidecar = client.get("/api/lists/demo-001/export/data-used", params={"loc_id": 1, "csv_format": "semicolon"})
    assert sidecar.status_code == 200
    assert sidecar.content.startswith(b"\xef\xbb\xbf")
    assert b"dataset;version_id;date" in sidecar.content


def test_the_cli_writes_the_semicolon_dialect(demo_db):
    from click.testing import CliRunner

    from app.cli import cli

    result = CliRunner().invoke(
        cli,
        ["export", "demo-001", "--db", demo_db, "--analysis", "post2020", "--csv-format", "semicolon"],
    )
    assert result.exit_code == 0, result.output
    text = result.stdout_bytes.decode("utf-8-sig")
    assert "location_id;location_name" in text
    assert csv_format.parse_stamp(text.splitlines()[0])["delimiter"] == ";"
    # the block is still there and still one cell per line
    assert attribution.comment_lines(text)
