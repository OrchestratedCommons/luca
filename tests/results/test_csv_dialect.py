# SPDX-License-Identifier: Apache-2.0
"""The semicolon + decimal-comma dialect.

A spreadsheet running in a decimal-comma locale (pt-BR, es-CO, fr, id) splits `1.0606` at its decimal mark, or reads
it as text. `?csv_format=semicolon` writes the same table with `;` as the separator and `,` as the decimal mark, and
the sidecar follows the export it accompanies.

* E2 — `csv_format=semicolon` gives a header split by `;` with the expected column count, `total_area_ha` written
  `3043,26`, and a round trip through `csv.reader(delimiter=";")` + `float(x.replace(",", "."))` that reproduces the
  comma mode's values.
* E4 — the sidecar in semicolon mode splits into 9 fields per row and starts with the byte-order mark.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io

import pytest

from app.results import attribution, csv_format, dbconnect, export, vintage
from app.results.seed import seed_synthetic

pytestmark = pytest.mark.register

YEARS = [2021, 2022, 2023, 2024, 2025]
# The numeric columns of the post-2020 list export (the alerts and detail exports carry more; the round trip below is
# run over these, which every export of the list shares).
AREA_COLUMNS = (
    "total_area_ha",
    "sbtn_area_ha",
    "jrc_area_ha",
    "sbtn_loss_ha_post2020",
    "jrc_loss_ha_post2020",
)


@pytest.fixture()
def seeded_db(tmp_path):
    db = str(tmp_path / "dialect.duckdb")
    seed_synthetic(db, list_id="demo-001", n=20, processed_date="2026-01-15")
    return db


def _payload(conn, analysis="post2020", *, dialect=csv_format.COMMA, loc_id=None) -> bytes:
    return export.unified_csv_bytes(conn, "demo-001", analysis, YEARS, loc_id=loc_id, dialect=dialect)


def _table(payload: bytes, delimiter: str) -> list[list[str]]:
    """The table rows of an export (the comment block stripped, then parsed with the dialect's separator)."""
    text = attribution.strip_csv_block(payload.decode("utf-8")).removeprefix("\ufeff")
    return list(csv.reader(io.StringIO(text), delimiter=delimiter))


# ── E2: the semicolon table ─────────────────────────────────────────────────────────────────────────────────


def test_E2_semicolon_header_has_the_same_columns_split_by_semicolon(seeded_db):
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        comma = _table(_payload(conn), ",")
        semi = _table(_payload(conn, dialect=csv_format.SEMICOLON), ";")
    finally:
        conn.close()

    assert semi[0] == comma[0], "the column names are machine-readable and identical in both dialects"
    assert len(semi[0]) == len(comma[0])
    assert ";" not in semi[0][0] and semi[0][0] == "location_id"


def test_E2_semicolon_writes_a_decimal_comma(seeded_db):
    """`3043,26` in semicolon mode; `3043.26` in comma mode. Same value, each locale's own decimal mark."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        comma_rows = _table(_payload(conn), ",")
        semi_rows = _table(_payload(conn, dialect=csv_format.SEMICOLON), ";")
    finally:
        conn.close()

    header = comma_rows[0]
    idx = header.index("total_area_ha")
    comma_cell = comma_rows[1][idx]
    semi_cell = semi_rows[1][idx]
    assert "." in comma_cell and "," not in comma_cell, comma_cell
    assert "," in semi_cell and "." not in semi_cell, semi_cell
    assert semi_cell == comma_cell.replace(".", ",")
    # the dialect only moves the decimal mark: the digits either side of it are unchanged
    assert semi_cell.split(",")[1] == comma_cell.split(".")[1]
    assert semi_cell.split(",")[0] == comma_cell.split(".")[0]


def test_E2_round_trip_reproduces_the_comma_values(seeded_db):
    """The point of the dialect: a reader in a decimal-comma locale recovers the SAME numbers."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        comma_rows = _table(_payload(conn), ",")
        semi_rows = _table(_payload(conn, dialect=csv_format.SEMICOLON), ";")
    finally:
        conn.close()

    header = comma_rows[0]
    assert len(comma_rows) == len(semi_rows)
    compared = 0
    for comma_row, semi_row in zip(comma_rows[1:], semi_rows[1:]):
        assert len(comma_row) == len(semi_row) == len(header)
        for name in AREA_COLUMNS:
            idx = header.index(name)
            left, right = comma_row[idx], semi_row[idx]
            if left == "" or right == "":
                assert left == right, (name, left, right)
                continue
            assert float(right.replace(",", ".")) == float(left)
            compared += 1
    assert compared > 0, "no numeric cell was compared: the round trip proved nothing"


def test_E2_round_trip_reproduces_the_detail_exports_alert_values(seeded_db):
    """The detail export carries the alert areas too; the same round trip holds for them."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        comma_rows = _table(_payload(conn, "detail", loc_id=1), ",")
        semi_rows = _table(_payload(conn, "detail", loc_id=1, dialect=csv_format.SEMICOLON), ";")
    finally:
        conn.close()

    header = comma_rows[0]
    compared = 0
    for name in ("alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha"):
        idx = header.index(name)
        left, right = comma_rows[1][idx], semi_rows[1][idx]
        if left == "" or right == "":
            assert left == right, (name, left, right)
            continue
        assert float(right.replace(",", ".")) == float(left)
        compared += 1
    assert compared > 0, "the detail export carried no alert area to compare"


def test_E2_semicolon_mode_still_quotes_a_cell_that_carries_the_separator(tmp_path):
    """Quoting triggers on the DIALECT's separator: a `;` inside a text cell is quoted, a `,` is not."""
    db = str(tmp_path / "sep.duckdb")
    seed_synthetic(db, list_id="demo-001", n=20, processed_date="2026-01-15")
    conn = dbconnect.connect(db, read_only=False, retry_s=2.0)
    try:
        conn.execute("UPDATE post2020_results SET name = 'Acme; Inc.' WHERE location_id = 1")
        payload = _payload(conn, dialect=csv_format.SEMICOLON)
        comma_payload = _payload(conn)
    finally:
        conn.close()

    text = attribution.strip_csv_block(payload.decode("utf-8"))
    assert '"Acme; Inc."' in text
    # the same name in comma mode is NOT quoted (it carries no comma), exactly as before this change
    assert "Acme; Inc." in attribution.strip_csv_block(comma_payload.decode("utf-8"))


def test_E2_absent_token_means_comma():
    assert csv_format.parse_dialect(None) is csv_format.COMMA
    assert csv_format.parse_dialect("") is csv_format.COMMA
    assert csv_format.parse_dialect("comma") is csv_format.COMMA
    assert csv_format.parse_dialect("semicolon") is csv_format.SEMICOLON


def test_E2_an_unknown_token_is_refused_not_silently_downgraded():
    """A silent fallback would write a file that contradicts the format the caller asked for."""
    with pytest.raises(ValueError):
        csv_format.parse_dialect("tab")


def test_E2_the_machine_header_declares_the_dialect_it_used(seeded_db):
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        semi = _payload(conn, dialect=csv_format.SEMICOLON)
        comma = _payload(conn)
    finally:
        conn.close()

    semi_fields = csv_format.parse_stamp(semi.decode("utf-8-sig").splitlines()[0])
    comma_fields = csv_format.parse_stamp(comma.decode("utf-8-sig").splitlines()[0])
    assert (semi_fields["delimiter"], semi_fields["decimal"]) == (";", ",")
    assert (comma_fields["delimiter"], comma_fields["decimal"]) == (",", ".")


# ── E4: the sidecar follows the export's dialect ───────────────────────────────────────────────────────────


def test_E4_semicolon_sidecar_splits_into_nine_fields_and_starts_with_a_bom(seeded_db):
    """Today the sidecar has no byte-order mark at all and only ever writes a comma."""
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        du = vintage.data_used(conn.execute("SELECT dataset_version FROM lists WHERE list_id = 'demo-001'").fetchone()[0])
    finally:
        conn.close()

    payload = vintage.sidecar_csv(du, "en", csv_format.SEMICOLON)

    assert payload.startswith(b"\xef\xbb\xbf"), "the sidecar carries the byte-order mark like its export"
    rows = list(csv.reader(io.StringIO(payload.decode("utf-8-sig")), delimiter=";"))
    assert rows[0] == vintage.SIDECAR_HEADER
    assert all(len(row) == 9 for row in rows), [len(row) for row in rows]


def test_E4_comma_sidecar_keeps_the_same_columns(seeded_db):
    conn = dbconnect.connect(seeded_db, read_only=True, retry_s=2.0)
    try:
        du = vintage.data_used(conn.execute("SELECT dataset_version FROM lists WHERE list_id = 'demo-001'").fetchone()[0])
    finally:
        conn.close()

    rows = list(csv.reader(io.StringIO(vintage.sidecar_csv(du, "en").decode("utf-8-sig")), delimiter=","))
    assert rows[0] == vintage.SIDECAR_HEADER
    assert all(len(row) == 9 for row in rows)
