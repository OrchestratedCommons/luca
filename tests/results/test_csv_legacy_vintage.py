# SPDX-License-Identifier: Apache-2.0
"""A run recorded BEFORE the vintage marker gets the same short stamp, and its detail moves
into the data-used file.

The rule is to move row-item version data into the data-used file without duplicating it. The first
pass applied it only to runs that carry the `__vintage__` marker: a pre-marker run kept its whole `dataset_versions`
JSON in every row (about 2.3 KB with six datasets), which breaks the limit (under 512 characters, no `{`) and leaves the
same statement in two places.

Such a record still names every dataset it read — version id, date, kind of date, local or S3, location and hash — so:

* the cell is the same short stamp, with an empty `recorded=` (there is no recording timestamp to claim);
* the per-dataset detail is written into the data-used file rows for those datasets, once;
* the stamp joins to exactly ONE data-used row per dataset (matched on `dataset` + `version_id`), including a dataset
  that recorded no version id;
* the API/UI "Data used" statement is unchanged for such a run (`recorded: false`), because that is a statement about
  the vintage, not about whether a dataset was read.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
import json

import pytest

from app.results import attribution, dbconnect, vintage
from app.results.seed import seed_synthetic
from app.results.version_stamp import dataset_version_stamp, parse_stamp

pytestmark = pytest.mark.register

LIST_ID = "demo-001"

# A record exactly as a run wrote it before the vintage marker existed: no `__vintage__`, no currency or profile
# keys. One dataset carries a manifest date, one a copy date, one neither, and one no version id at all.
LEGACY = {
    "tcl_year": {
        "version_id": "tcl_year_zarr@2026-07-08",
        "source_identity": "synthetic-identity-tcl",
        "upstream_updatetime": "2026-07-08T00:00:00Z",
        "source_kind": "local",
        "uri": "./data/local/tcl_year.zarr",
        "local_fingerprint": "b2d79b18",
    },
    "jrc_area": {
        "version_id": "jrc_area_zarr@2026-07-05",
        "source_identity": "synthetic-identity-jrc",
        "version_copied_at": "2026-07-05T01:06:25Z",
        "source_kind": "local",
        "uri": "./data/local/jrc_area.zarr",
        "upstream_hash": "9f1c0d2e",
    },
    "int_dist": {
        "source_identity": "synthetic-identity-int",
        "source_kind": "s3",
        "upstream_location": "s3://luc-synthetic/int_dist.zarr",
        "upstream_hash": "44aa10ff",
    },
    "pixel_area": {"source_kind": "local", "uri": "./data/local/pixel_area.zarr"},
}
LEGACY_JSON = json.dumps(LEGACY)

# The detail each dataset recorded, as the data-used file must carry it: (version_id, date, date_kind, local_or_s3,
# hash, location).
EXPECTED = {
    "tcl_year": ("tcl_year_zarr@2026-07-08", "2026-07-08T00:00:00Z", "manifest_updatetime", "local", "b2d79b18",
                 "./data/local/tcl_year.zarr"),
    "jrc_area": ("jrc_area_zarr@2026-07-05", "2026-07-05T01:06:25Z", "copied", "local", "9f1c0d2e",
                 "./data/local/jrc_area.zarr"),
    "int_dist": ("", "date not recorded", "", "s3", "44aa10ff", "s3://luc-synthetic/int_dist.zarr"),
    "pixel_area": ("", "date not recorded", "", "local", "", "./data/local/pixel_area.zarr"),
}


@pytest.fixture()
def legacy_list(demo_db):
    """The seeded demo list, holding a PRE-VINTAGE-MARKER record (what an older build wrote)."""
    conn = dbconnect.connect(demo_db, read_only=False, retry_s=2.0)
    try:
        conn.execute("UPDATE lists SET dataset_version = ? WHERE list_id = ?", [LEGACY_JSON, LIST_ID])
    finally:
        conn.close()
    return demo_db


def _cell(payload: bytes, column: str) -> str:
    text = attribution.strip_csv_block(payload.decode("utf-8")).removeprefix("\ufeff")
    rows = list(csv.reader(io.StringIO(text)))
    return rows[1][rows[0].index(column)]


def _sidecar_rows(client) -> tuple[list[str], list[list[str]]]:
    res = client.get(f"/api/lists/{LIST_ID}/export/data-used")
    assert res.status_code == 200, res.text
    assert res.content.startswith(b"\xef\xbb\xbf"), "the sidecar carries the byte-order mark like the export"
    rows = list(csv.reader(io.StringIO(res.content.decode("utf-8-sig"))))
    return rows[0], rows[1:]


# ── the cell: a short stamp, never the JSON ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("analysis,column", [("post2020", "post2020_dataset_version"),
                                             ("alerts", "alerts_dataset_version")])
def test_a_legacy_run_writes_a_short_stamp_not_the_version_json(client, legacy_list, analysis, column):
    res = client.get(f"/api/lists/{LIST_ID}/export", params={"analysis": analysis})
    assert res.status_code == 200, res.text
    cell = _cell(res.content, column)

    assert len(cell) < 512, f"{len(cell)} characters: {cell[:120]}"
    assert "{" not in cell and "}" not in cell, cell[:120]
    assert cell.startswith("recorded= | data-used: "), cell[:80]


def test_the_legacy_detail_is_not_repeated_in_the_cell(client, legacy_list):
    res = client.get(f"/api/lists/{LIST_ID}/export", params={"analysis": "post2020"})
    cell = _cell(res.content, "post2020_dataset_version")
    for dataset, (version_id, date, date_kind, _where, digest, location) in EXPECTED.items():
        assert f"{dataset}={version_id}" in cell, dataset
        if date != "date not recorded":
            assert date not in cell, f"{dataset}: the date belongs in the data-used file, not in every row"
        if digest:
            assert digest not in cell, f"{dataset}: the hash belongs in the data-used file"
        assert location not in cell, f"{dataset}: the location belongs in the data-used file"
        if date_kind:
            assert date_kind not in cell, f"{dataset}: the date kind belongs in the data-used file"


# ── the join: one data-used row per dataset, carrying the old detail ─────────────────────────────────────────


def test_the_legacy_stamp_joins_to_exactly_one_data_used_row_per_dataset(client, legacy_list):
    res = client.get(f"/api/lists/{LIST_ID}/export", params={"analysis": "post2020"})
    cell = _cell(res.content, "post2020_dataset_version")
    recorded_at, pairs = parse_stamp(cell)
    assert recorded_at is None, "a pre-marker run has no recording timestamp to claim"
    assert set(pairs) == set(LEGACY), pairs

    header, rows = _sidecar_rows(client)
    assert "vintage not recorded" not in "".join(",".join(row) for row in rows), \
        "the rows are written, not the single placeholder row"
    idx = {name: header.index(name) for name in header}

    for dataset, version_id in pairs.items():
        matches = [row for row in rows if row[idx["dataset"]] == dataset and row[idx["version_id"]] == version_id]
        assert len(matches) == 1, f"{dataset}={version_id} matched {len(matches)} data-used rows"
        row = matches[0]
        assert (row[idx["version_id"]], row[idx["date"]], row[idx["date_kind"]], row[idx["local_or_s3"]],
                row[idx["hash"]], row[idx["location"]]) == EXPECTED[dataset], dataset


def test_the_data_used_file_carries_the_legacy_detail_exactly_once():
    """The same statement, without a server: the sidecar the export carries, built from the legacy record."""
    du = vintage.data_used(LEGACY_JSON, legacy=True)
    assert du["recorded"] is False and du["recorded_at"] is None
    rows = list(csv.reader(io.StringIO(vintage.sidecar_csv(du).decode("utf-8-sig"))))
    assert len(rows) == len(LEGACY) + 1, rows
    assert [row[0] for row in rows[1:]] == list(LEGACY)
    assert rows[1][1] == "tcl_year_zarr@2026-07-08" and rows[1][7] == "b2d79b18"


def test_the_sidecar_still_writes_the_placeholder_row_when_the_run_recorded_no_dataset():
    """The floor: the demo list's marker names no dataset, so there is no row to write and nothing to lose."""
    du = vintage.data_used("demo-synthetic-v1", legacy=True)
    assert du["datasets"] == []
    assert "vintage not recorded" in vintage.sidecar_csv(du).decode("utf-8-sig")


# ── the API statement is unchanged for a legacy run ──────────────────────────────────────────────────────────


def test_the_api_still_reports_a_legacy_run_as_not_recorded(client, legacy_list):
    """The sidecar's extra rows are the CSV's business: the list's "Data used" statement keeps its own answer."""
    lists = {row["list_id"]: row for row in client.get("/api/lists").json()}
    assert lists[LIST_ID]["data_used"] == {"recorded": False, "recorded_at": None, "profile": None, "datasets": []}


def test_a_non_json_marker_is_passed_through_unchanged():
    """NEGATIVE CONTROL: the demo list's label points at no data-used row, so it is not replaced by a stamp."""
    assert dataset_version_stamp("demo-synthetic-v1") == "demo-synthetic-v1"
    assert dataset_version_stamp(None) == ""
    assert dataset_version_stamp("v1.2.3") == "v1.2.3"
