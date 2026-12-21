#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0

"""Generate the width-bound XLSX fixtures used by tests/ingest/test_ingest_xlsx.py.

The data is invented. This module is also called by
tests/fixtures/generate_synthetic_fixtures.py, which regenerates every fixture. To run it
alone, from the repository root:

    python tests/fixtures/xlsx/generate_width_bound_fixtures.py
"""

from __future__ import annotations

import re
import zipfile
from datetime import datetime
from pathlib import Path

import openpyxl

FIXTURE_DIR = Path(__file__).resolve().parent
ZIP_TIME = (2026, 1, 1, 0, 0, 0)
XLSX_TIME = datetime(2026, 1, 1)


def _make_rows(width: int, *, prefix: str) -> list[str]:
    return [f"{prefix}{i}" for i in range(1, width + 1)]


def _pin_modified(core_xml: bytes) -> bytes:
    """openpyxl stamps the save time into docProps/core.xml; pin it so output is reproducible."""
    return re.sub(
        rb"(<dcterms:modified[^>]*>)[^<]*", rb"\g<1>2026-01-01T00:00:00Z", core_xml, count=1
    )


def _rewrite_zip(path: Path, mutator=None) -> None:
    """Rewrite a workbook with fixed member timestamps, optionally editing sheet1.xml."""
    with zipfile.ZipFile(path, "r") as zin:
        members = [(name, zin.read(name)) for name in zin.namelist()]

    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for name, payload in members:
            if mutator is not None and name == "xl/worksheets/sheet1.xml":
                payload = mutator(payload.decode("utf-8")).encode("utf-8")
            elif name == "docProps/core.xml":
                payload = _pin_modified(payload)
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zout.writestr(info, payload)


def _write_workbook(path: Path, rows: list[list[str]], mutator=None) -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    wb.properties.creator = "synthetic"
    wb.properties.lastModifiedBy = "synthetic"
    wb.properties.created = XLSX_TIME
    wb.properties.modified = XLSX_TIME
    wb.save(path)
    wb.close()
    _rewrite_zip(path, mutator)


def _set_dimension_ref(xml: str, ref: str) -> str:
    return re.sub(r'(<dimension\s+ref=")[^"]+("/>)', rf"\1{ref}\2", xml, count=1)


def _remove_dimension(xml: str) -> str:
    return re.sub(r"\s*<dimension[^>]*/>", "", xml, count=1)


def _remove_cell_r_attrs(xml: str) -> str:
    def _strip(match: re.Match[str]) -> str:
        tag = match.group(0)
        return re.sub(r'\s+r="[^"]+"', "", tag, count=1)

    return re.sub(r"<c\b[^>]*>", _strip, xml)


def generate(out_dir: Path | None = None) -> None:
    out = Path(out_dir) if out_dir is not None else FIXTURE_DIR
    out.mkdir(parents=True, exist_ok=True)

    wide_header = _make_rows(16000, prefix="H")
    wide_data = _make_rows(16000, prefix="V")

    # W_honest.xlsx: 16000 columns, honest declared dimensions.
    _write_workbook(out / "W_honest.xlsx", [wide_header, wide_data])

    # W_forged.xlsx: same shape, forged-small declaration.
    _write_workbook(out / "W_forged.xlsx", [wide_header, wide_data], lambda xml: _set_dimension_ref(xml, "A1:A2"))

    # W_absent.xlsx: same shape, dimension declaration removed.
    _write_workbook(out / "W_absent.xlsx", [wide_header, wide_data], _remove_dimension)

    # W_header_only.xlsx: wide header, narrow data rows.
    _write_workbook(
        out / "W_header_only.xlsx",
        [
            wide_header,
            ["row-1"],
            ["row-2"],
            ["row-3"],
        ],
    )

    # W_positional.xlsx: 4000 columns encoded positionally (no r attrs), forged declaration.
    _write_workbook(
        out / "W_positional.xlsx",
        [
            _make_rows(4000, prefix="P"),
            _make_rows(4000, prefix="Q"),
        ],
        lambda xml: _set_dimension_ref(_remove_cell_r_attrs(xml), "A1:A2"),
    )

    # W_late.xlsx: the over-cap row appears late in the stream (index 6).
    late_rows: list[list[str]] = [
        ["Plot", "Lat", "Lon"],
        ["A", "48.10", "67.40"],
        ["B", "48.11", "67.41"],
        ["C", "48.12", "67.42"],
        ["D", "48.13", "67.43"],
        ["E", "48.14", "67.44"],
        _make_rows(4000, prefix="W"),
        ["F", "48.15", "67.45"],
        ["G", "48.16", "67.46"],
    ]
    _write_workbook(out / "W_late.xlsx", late_rows)

    # N_narrow.xlsx: narrow control fixture.
    _write_workbook(
        out / "N_narrow.xlsx",
        [
            ["Plot", "Lat", "Lon"],
            ["N1", "48.00", "67.00"],
            ["N2", "48.01", "67.01"],
        ],
    )


if __name__ == "__main__":
    generate()
    print("Generated width-bound fixtures in", FIXTURE_DIR)
