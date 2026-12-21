# SPDX-License-Identifier: Apache-2.0
"""The EF list data-used sidecar and the EF CSV's `ef_dataset_version` stamp name only the datasets the EF
pass alone reads (`datasets.ef_only_keys`), never the year-2020-baseline sbtn/jrc; non-EF outputs are unchanged."""
from __future__ import annotations

import hashlib
import json

from app.core import datasets
from app.results import dbconnect, export
from app.results.version_stamp import parse_stamp
from tests.ef_support import seed_ef_list

LOC = [{"location_id": 1, "name": "A", "area": 10.0, "commodity": "Cocoa", "code": "COCO"}]


def _entry(version):
    return {"source_identity": f"id-{version}", "version_id": version, "upstream_hash": f"h-{version}",
            "source_kind": "s3", "uri": f"s3://b/{version}"}


FULL = json.dumps({"__vintage__": {"recorded_at": "2026-11-10T00:00:00Z", "profile": None},
                   "pixel_area": _entry("px"), "tcl_year": _entry("tcl-1"), "sbtn_area": _entry("sbtn-1"),
                   "jrc_area": _entry("jrc-1"), "filtered_tcl_year": _entry("ftcl-1"), "emis_co2": _entry("co2-1")})


def _seed(client, demo_db, tmp_path):
    # the upload-with-ef shape: the same full run record in both columns
    seed_ef_list(demo_db, tmp_path, "efu", locations=LOC)
    c = dbconnect.connect(demo_db, retry_s=2.0)
    try:
        c.execute("UPDATE lists SET dataset_version = ?, ef_dataset_version = ? "
                  "WHERE list_id = 'efu'", [FULL, FULL])
    finally:
        c.close()


def _sidecar(client, analysis, loc=None):
    p = {"analysis": analysis}
    if loc is not None:
        p["loc_id"] = loc
    r = client.get("/api/lists/efu/export/data-used", params=p)
    assert r.status_code == 200, r.text
    return r.content.decode()


def _ef_csv(demo_db):
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        return export.build_ef_csv(c, "efu")
    finally:
        c.close()


def _stamp_pairs(csv_text):
    import csv as _csv, io
    rows = list(_csv.reader(io.StringIO("\n".join(l for l in csv_text.splitlines() if not l.startswith("#")))))
    cell = rows[1][rows[0].index("ef_dataset_version")]
    return parse_stamp(cell)[1]


def test_ef_sidecar_names_no_dataset_outside_ef_only_keys(client, demo_db, tmp_path):
    _seed(client, demo_db, tmp_path)
    side = _sidecar(client, "ef")
    names = {ln.split(",")[0] for ln in side.splitlines()[1:]}
    assert names and names <= set(datasets.ef_only_keys())
    assert {"filtered_tcl_year", "emis_co2", "pixel_area"} <= names


def test_ef_csv_stamp_pairs_are_all_ef_only_and_key_into_the_sidecar(client, demo_db, tmp_path):
    _seed(client, demo_db, tmp_path)
    pairs = _stamp_pairs(_ef_csv(demo_db))
    assert pairs and set(pairs) <= set(datasets.ef_only_keys())
    side_rows = {ln.lstrip("\ufeff").split(",")[0] for ln in _sidecar(client, "ef").splitlines()[1:]}
    assert set(pairs) <= side_rows


def test_non_ef_sidecars_and_stamps_still_name_sbtn_and_jrc(client, demo_db, tmp_path):
    _seed(client, demo_db, tmp_path)
    for analysis in ("post2020", "alerts"):
        assert "sbtn_area" in _sidecar(client, analysis) and "jrc_area" in _sidecar(client, analysis)
    assert "sbtn_area" in _sidecar(client, "post2020", loc=1)
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        post = export.build_post2020_csv(c, "efu", [2021]) if hasattr(export, "build_post2020_csv") else None
    finally:
        c.close()
    if post is not None:
        assert "sbtn_area=sbtn-1" in post


def test_print_non_ef_hashes(client, demo_db, tmp_path, capsys):
    """Emits sha256 of the non-EF outputs (run on base and head; the DONE compares them)."""
    _seed(client, demo_db, tmp_path)
    out = {a: _sidecar(client, a) for a in ("post2020", "alerts")}
    out["detail"] = _sidecar(client, "post2020", loc=1)
    with capsys.disabled():
        for k, v in sorted(out.items()):
            print(f"SHA256 sidecar-{k} {hashlib.sha256(v.encode()).hexdigest()}")
