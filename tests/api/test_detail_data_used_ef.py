# SPDX-License-Identifier: Apache-2.0
"""LocationDetail.data_used_ef: the EF analysis' "Data used" statement, limited to the datasets the EF pass alone
reads (never the year-2020-baseline sbtn/jrc), null for a list without ef; `data_used` is unchanged."""
from __future__ import annotations

import json

from app.core import datasets
from app.results import dbconnect
from tests.ef_support import seed_ef_list

LOC = [{"location_id": 1, "name": "A", "area": 10.0, "commodity": "Cocoa", "code": "COCO"}]


def _entry(version):
    return {"source_identity": f"id-{version}", "version_id": version, "upstream_hash": f"h-{version}",
            "source_kind": "s3", "uri": f"s3://b/{version}"}


def _marked(**entries):
    return json.dumps({"__vintage__": {"recorded_at": "2026-11-10T00:00:00Z", "profile": None}, **entries})


def _set_provenance(db, list_id, base, ef):
    c = dbconnect.connect(db, retry_s=2.0)
    try:
        c.execute("UPDATE lists SET dataset_version = ?, ef_dataset_version = ? WHERE list_id = ?", [base, ef, list_id])
    finally:
        c.close()


def _detail(client, list_id):
    r = client.get(f"/api/lists/{list_id}/locations/1/detail")
    assert r.status_code == 200, r.text
    return r.json()


def test_an_ef_list_carries_data_used_ef_naming_only_ef_only_datasets(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "efd", locations=LOC)
    base = _marked(pixel_area=_entry("base-px"), tcl_year=_entry("tcl-1"), sbtn_area=_entry("sbtn-1"), jrc_area=_entry("jrc-1"))
    ef = _marked(pixel_area=_entry("ef-px"), filtered_tcl_year=_entry("ftcl-1"), emis_co2=_entry("co2-1"))
    _set_provenance(demo_db, "efd", base, ef)
    body = _detail(client, "efd")
    used = body["data_used_ef"]
    assert used["recorded"] is True
    names = [d["dataset"] for d in used["datasets"]]
    assert names and set(names) <= set(datasets.ef_only_keys())
    assert "sbtn_area" not in names and "jrc_area" not in names and "tcl_year" not in names
    assert {"filtered_tcl_year", "emis_co2"} <= set(names)
    # the EF view of the merge: the EF entry wins for the shared pixel area (the CSV sidecar's ef_wins expression)
    assert {d["dataset"]: d["version_id"] for d in used["datasets"]}["pixel_area"] == "ef-px"
    # `data_used` is the Post statement, unchanged by this field
    assert body["data_used"] is not None


def test_a_non_ef_list_carries_null(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "noef", locations=LOC, analyses=("post2020", "alerts"))
    _set_provenance(demo_db, "noef", _marked(tcl_year=_entry("tcl-1")), None)
    body = _detail(client, "noef")
    assert body["data_used_ef"] is None
    assert body["data_used"] is not None


def test_the_patch_response_carries_null(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "efp", locations=LOC)
    r = client.patch("/api/lists/efp/locations/1", json={"annotation": "x"})
    assert r.status_code == 200, r.text
    assert r.json()["data_used_ef"] is None
