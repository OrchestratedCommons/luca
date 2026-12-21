# SPDX-License-Identifier: Apache-2.0
"""The attribution comment lines stay in ONE cell, and the table itself is unchanged.

The comment block used to be written as bare text (`# Hansen, M. C., ...`). A citation carries commas — the Hansen
line has more than ten — so in any spreadsheet whose list separator is `,` every citation split across a dozen cells
above the table. Each comment line is now ONE quoted field, which is what a spreadsheet and a CSV parser both read as
a single cell in column A.

* E1 — parsing a real export with `csv.reader` (delimiter `,`) gives exactly ONE field for every line above the
  column header, and that field starts with `# `.
* E3 — `strip_csv_block` returns only the header and body for the quoted form and for the legacy bare form, and
  `csv_bytes_have_body` still answers correctly.
* E5 — the DEFAULT (no `csv_format`) data rows are byte-identical to a recorded baseline of the export. Only the
  comment lines change. (A preservation lock: it is captured from the code's own output, so it cannot fail at base by
  construction; its negative control shows it still discriminates. Re-captured on 2026-10-27, when the operator ruling
  added the standard `error_number` column beside `error_code`: the post-2020 and alerts tables change by that one
  column and its cells, the location-detail table does not. The baseline was first recorded at commit `56d74c1`.)

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
import json
from pathlib import Path

import pytest

from app.results import attribution, dbconnect, export
from app.results.seed import seed_synthetic

pytestmark = pytest.mark.register

YEARS = [2021, 2022, 2023, 2024, 2025]


@pytest.fixture(autouse=True)
def _pin_seed_coverage(monkeypatch):
    """Pin the seed's coverage chain so window_end is one fixed date, not the run date."""
    from app.config import AppConfig, DatasetConfig

    cfg = AppConfig(datasets=DatasetConfig(
        uris={}, declared_constants={"max_alert_day": 4306}))   # 2026-10-15
    monkeypatch.setattr("app.results.seed.load_config", lambda *_a, **_k: cfg)

# A recorded run vintage: what a real run stores in `lists.dataset_version`. The demo seed's value is the
# `demo-synthetic` marker, which makes the block say "synthetic" instead of citing the datasets.
VINTAGE_JSON = json.dumps(
    {
        "__vintage__": {"recorded_at": "2026-10-20T05:36:26Z"},
        "tcl_year": {
            "version_id": "v5",
            "source_identity": "synthetic-identity-tcl",
            "upstream_updatetime": "2026-07-08T00:00:00Z",
            "source_kind": "local",
            "uri": "./data/local/tcl_year.zarr",
            "local_fingerprint": "b2d79b18",
        },
    }
)
BASELINE = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures" / "csv_body_baseline_20261027.json").read_text(encoding="utf-8")
)


@pytest.fixture()
def seeded_db(tmp_path):
    db = str(tmp_path / "csv-rows.duckdb")
    seed_synthetic(db, list_id="demo-001", n=20, processed_date="2026-01-15")
    return db


def _exports(conn) -> dict[str, bytes]:
    return {
        "post2020": export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS),
        "alerts": export.unified_csv_bytes(conn, "demo-001", "alerts", YEARS),
        "detail": export.unified_csv_bytes(conn, "demo-001", "detail", YEARS, loc_id=1),
    }


# ── E1: one field per comment line, parsed the way a spreadsheet parses ─────────────────────────────────────


@pytest.mark.parametrize("analysis,loc_id", [("post2020", None), ("alerts", None), ("detail", 1)])
def test_E1_every_comment_line_is_one_field_starting_with_hash(seeded_db, analysis, loc_id):
    """Today the Hansen citation line alone yields more than ten fields."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        payload = export.unified_csv_bytes(conn, "demo-001", analysis, YEARS, loc_id=loc_id)
    finally:
        conn.close()

    text = payload.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text), delimiter=","))
    header_at = next(i for i, row in enumerate(rows) if row and row[0] == "location_id")
    assert header_at > 0, "the export has no comment block"

    for row in rows[:header_at]:
        assert len(row) == 1, f"a comment line split into {len(row)} cells: {row[:3]}"
        assert row[0].startswith("# "), row[0]


def test_E1_a_citation_line_keeps_its_commas_inside_the_one_cell(tmp_path):
    """The citation TEXT is untouched (it is a required attribution): only the quoting is new.

    The demo seed's list is synthetic, so its block cites no WRI data; this list's `dataset_version` is a real vintage
    record, so the block carries the full dataset citations (the Hansen author list among them).
    """
    db = str(tmp_path / "cited.duckdb")
    seed_synthetic(db, list_id="demo-001", n=20, processed_date="2026-01-15")
    conn = dbconnect.connect(db, read_only=False, retry_s=2.0)
    try:
        conn.execute("UPDATE lists SET dataset_version = ? WHERE list_id = 'demo-001'", [VINTAGE_JSON])
        text = export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS).decode("utf-8-sig")
    finally:
        conn.close()

    cells = [row[0] for row in csv.reader(io.StringIO(text), delimiter=",") if row and row[0].startswith("# ")]
    hansen = next(cell for cell in cells if "Hansen" in cell)
    assert hansen.count(",") > 5, "the Hansen citation still carries its author-list commas"
    # the raw file line is the quoted form, so a spreadsheet reads it as one cell
    raw = next(line for line in text.splitlines() if "Hansen" in line)
    assert raw.startswith('"# '), raw[:40]


def test_E1_the_first_line_is_the_machine_header_and_parses_to_one_field(seeded_db):
    """The machine header is a comment line too, and it never splits either."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        text = export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS).decode("utf-8-sig")
    finally:
        conn.close()

    first = list(csv.reader(io.StringIO(text), delimiter=","))[0]
    assert len(first) == 1
    assert first[0].startswith("# luc-analytics-csv ")


# ── E3: strip_csv_block and csv_bytes_have_body over both forms ──────────────────────────────────────────────


def test_E3_strip_returns_the_table_for_the_quoted_form():
    block = attribution.csv_block("post2020", __import__("datetime").date(2026, 10, 1))
    table = "location_id,location_name\r\n1,Acme, Inc.\r\n2,B"
    assert attribution.strip_csv_block("\ufeff" + block + table) == "\ufeff" + table


def test_E3_strip_returns_the_table_for_the_legacy_bare_form():
    """Files written before this change are still readable by the same code path."""
    legacy = '# Global Nature Watch. 2026. World Resources Institute.\r\n# Hansen, M. C., Potapov, P., Moore, R.\r\n'
    table = "location_id,location_name\r\n1,Acme, Inc."
    assert attribution.strip_csv_block("\ufeff" + legacy + table) == "\ufeff" + table


def test_E3_negative_control_a_data_row_whose_first_cell_is_quoted_is_not_a_comment():
    """A quoted first cell in a DATA row must never be mistaken for a comment line (the quoted form is one whole
    field: a data row has more cells after it)."""
    text = 'location_id,annotation\r\n1,"# note, with a comma"\r\n'
    assert attribution.strip_csv_block(text) == text


def test_E3_csv_bytes_have_body_still_discriminates():
    header = ["h1", "h2"]
    block = attribution.csv_block("post2020", __import__("datetime").date(2026, 10, 1))
    p_hdr = (export._BOM + block + export.to_csv([header])).encode("utf-8")
    p_row = (export._BOM + block + export.to_csv([header, ["a", "b"]])).encode("utf-8")
    assert export.csv_bytes_have_body(p_hdr) is False
    assert export.csv_bytes_have_body(p_row) is True
    assert export.csv_bytes_have_body(None) is False


def test_E3_comment_lines_reader_returns_the_attribution_text(seeded_db):
    """The one reader the block-extracting tests use: it skips the machine header and drops the `# ` prefix."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        text = export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS, lang="es").decode("utf-8-sig")
    finally:
        conn.close()

    from app import i18n

    assert attribution.comment_lines(text) == [
        i18n.t("es", "attribution.syntheticNote"),
        i18n.t("es", "attribution.methodNote"),
        i18n.t("es", "attribution.machineTranslatedNote"),
    ]


# ── E5: the default data rows are byte-identical to the base commit's ──────────────────────────────────────


def test_E5_default_mode_data_rows_are_byte_identical_to_the_recorded_baseline(seeded_db):
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        current = _exports(conn)
    finally:
        conn.close()

    for name, payload in current.items():
        table = attribution.strip_csv_block(payload.decode("utf-8"))
        assert table == BASELINE[name], f"{name}: the data rows changed, not only the comment lines"


def test_E5_negative_control_a_single_changed_byte_breaks_the_lock(seeded_db):
    """The lock above discriminates: one changed byte in the table is a failure, not a pass."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        table = attribution.strip_csv_block(
            export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS).decode("utf-8")
        )
    finally:
        conn.close()

    assert table == BASELINE["post2020"]
    mutated = table[:-1] + ("0" if table[-1] != "0" else "1")
    assert mutated != BASELINE["post2020"]
