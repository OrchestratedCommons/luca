# SPDX-License-Identifier: Apache-2.0
"""The dataset-version columns carry a stamp that keys into the sidecar.

`post2020_dataset_version` and `alerts_dataset_version` used to hold the run's whole `dataset_versions` JSON — about
2.3 KB in every row of every export, unreadable in a spreadsheet, and a second copy of a statement the export already
ships in its `.data-used.csv` sidecar. The cell now holds a short stamp:

    recorded=<ISO-8601 timestamp or empty> | data-used: <dataset>=<version_id> | <dataset>=<version_id> | ...

* the stamp JOINS to exactly one data-used row per dataset (matched on that file's `dataset` and `version_id`);
* the full detail (date, date kind, local or S3, profile, currency, hash, location) is in the sidecar ONLY;
* E6 — the cell is under 512 characters and contains no `{` (it is not JSON);
* a run that recorded no vintage statement has its stored value passed through unchanged, never replaced by an empty
  stamp that would hide it.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
import json

import pytest

from app.results import attribution, dbconnect, export, vintage
from app.results.seed import seed_synthetic
from app.results.version_stamp import dataset_version_stamp, parse_stamp

pytestmark = pytest.mark.register

YEARS = [2021, 2022, 2023, 2024, 2025]

# Six datasets, the shape of a real run: two with a manifest date, one with a copy date, three unrecorded.
VINTAGE = {
    "__vintage__": {"recorded_at": "2026-10-20T05:36:26Z"},
    "tcl_year": {
        "version_id": "tcl_zarr@2026-07-08",
        "source_identity": "synthetic-identity-tcl",
        "upstream_updatetime": "2026-07-08T00:00:00Z",
        "source_kind": "local",
        "uri": "./data/local/tcl_year.zarr",
        "local_fingerprint": "b2d79b18",
    },
    "tcl_drivers": {
        "version_id": "tcl_drivers_zarr@2026-07-08",
        "source_identity": "synthetic-identity-drivers",
        "upstream_updatetime": "2026-07-08T00:00:00Z",
        "source_kind": "local",
        "uri": "./data/local/tcl_drivers.zarr",
        "local_fingerprint": "24a9989c",
    },
    "jrc_area": {
        "version_id": "jrc_area_zarr@2026-07-08",
        "source_identity": "synthetic-identity-jrc",
        "version_copied_at": "2026-07-05T01:06:25Z",
        "source_kind": "local",
        "uri": "./data/local/jrc_area.zarr",
        "local_fingerprint": "3bb8008e",
    },
    "sbtn_area": {"source_identity": None, "source_kind": "local", "uri": "./data/local/sbtn_area.zarr"},
    "int_dist": {"source_identity": None, "source_kind": "local", "uri": "./data/local/int_dist.zarr"},
    "pixel_area": {"source_identity": None, "source_kind": "local", "uri": "./data/local/pixel_area.zarr"},
}
VINTAGE_JSON = json.dumps(VINTAGE)


@pytest.fixture()
def recorded_db(tmp_path):
    """A list whose run recorded a real vintage statement."""
    db = str(tmp_path / "recorded.duckdb")
    seed_synthetic(db, list_id="demo-001", n=3, processed_date="2026-01-15")
    conn = dbconnect.connect(db, read_only=False, retry_s=2.0)
    try:
        conn.execute("UPDATE lists SET dataset_version = ? WHERE list_id = 'demo-001'", [VINTAGE_JSON])
    finally:
        conn.close()
    return db


def _cell(payload: bytes, column: str) -> str:
    text = attribution.strip_csv_block(payload.decode("utf-8")).removeprefix("\ufeff")
    rows = list(csv.reader(io.StringIO(text)))
    return rows[1][rows[0].index(column)]


# ── the stamp and its join ──────────────────────────────────────────────────────────────────────────────────


def test_the_stamp_is_short_and_is_not_json(recorded_db):
    """E6: under 512 characters, no `{`. Today the cell holds ~2.3 KB of JSON."""
    conn = dbconnect.connect(recorded_db, read_only=True, retry_s=2.0)
    try:
        cell = _cell(export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS), "post2020_dataset_version")
        alerts_cell = _cell(export.unified_csv_bytes(conn, "demo-001", "alerts", YEARS), "alerts_dataset_version")
        detail_cell = _cell(
            export.unified_csv_bytes(conn, "demo-001", "detail", YEARS, loc_id=1), "post2020_dataset_version"
        )
    finally:
        conn.close()

    for value in (cell, alerts_cell, detail_cell):
        assert len(value) < 512, f"{len(value)} characters: {value[:120]}"
        assert "{" not in value and "}" not in value, value[:120]
        assert value.startswith("recorded=2026-10-20T05:36:26Z | data-used: "), value[:80]


def test_the_stamp_joins_to_exactly_one_data_used_row_per_dataset(recorded_db):
    """The join the stamp exists for: (dataset, version_id) selects one row of the sidecar — the sidecar a user
    downloads beside this export."""
    conn = dbconnect.connect(recorded_db, read_only=True, retry_s=2.0)
    try:
        cell = _cell(export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS), "post2020_dataset_version")
        du = vintage.data_used(VINTAGE_JSON)
    finally:
        conn.close()

    recorded_at, pairs = parse_stamp(cell)
    assert recorded_at == "2026-10-20T05:36:26Z"
    assert pairs, "the stamp carries no join pairs"

    sidecar = list(csv.reader(io.StringIO(vintage.sidecar_csv(du).decode("utf-8-sig"))))
    header, rows = sidecar[0], sidecar[1:]
    ds_idx, vid_idx = header.index("dataset"), header.index("version_id")

    for dataset, version_id in pairs.items():
        matches = [row for row in rows if row[ds_idx] == dataset and row[vid_idx] == version_id]
        assert len(matches) == 1, f"{dataset}={version_id} matched {len(matches)} sidecar rows"

    # every recorded dataset is in the stamp (nothing was silently dropped), and nothing else is
    assert set(pairs) == {line["dataset"] for line in du["datasets"]}


def test_the_full_detail_lives_only_in_the_sidecar(recorded_db):
    """The hash, the date and the currency are in the sidecar and NOT repeated in the stamp."""
    conn = dbconnect.connect(recorded_db, read_only=True, retry_s=2.0)
    try:
        cell = _cell(export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS), "post2020_dataset_version")
        sidecar = vintage.sidecar_csv(vintage.data_used(VINTAGE_JSON)).decode("utf-8-sig")
    finally:
        conn.close()

    assert "b2d79b18" in sidecar, "the sidecar carries the content hash"
    assert "b2d79b18" not in cell
    assert "2026-07-08T00:00:00Z" not in cell, "the date is a sidecar fact, not a per-row one"
    assert "manifest_updatetime" in sidecar and "manifest_updatetime" not in cell


def test_a_run_without_a_recorded_vintage_passes_its_value_through():
    """The rule has a floor: a legacy value (or nothing) is NOT replaced by an empty stamp that would hide it."""
    assert dataset_version_stamp(None) == ""
    assert dataset_version_stamp("demo-synthetic-v1") == "demo-synthetic-v1"
    assert dataset_version_stamp("v1.2.3") == "v1.2.3"


def test_a_recorded_vintage_with_no_versions_still_names_the_sidecar():
    """A vintage marker whose datasets carry no version id still yields a stamp the sidecar can be matched on."""
    stamp = dataset_version_stamp(json.dumps({"__vintage__": {"recorded_at": "2026-10-20T05:36:26Z"},
                                              "tcl_year": {"source_identity": "abc"}}))
    assert stamp == "recorded=2026-10-20T05:36:26Z | data-used: tcl_year="
    recorded_at, pairs = parse_stamp(stamp)
    assert recorded_at == "2026-10-20T05:36:26Z" and pairs == {"tcl_year": ""}


def test_parse_stamp_refuses_a_value_that_is_not_a_stamp():
    """NEGATIVE CONTROL: a legacy passthrough value must not be read as a stamp (it would join to nothing)."""
    with pytest.raises(ValueError):
        parse_stamp("demo-synthetic-v1")


def test_the_demo_lists_cells_are_unchanged():
    """NEGATIVE CONTROL for the passthrough rule: the synthetic demo list keeps its marker, byte for byte."""
    assert dataset_version_stamp("demo-synthetic-v1") == "demo-synthetic-v1"
