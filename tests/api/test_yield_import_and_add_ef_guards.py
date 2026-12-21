# SPDX-License-Identifier: Apache-2.0
"""Add-EF needs a finished list, a blank-only yield row blocks the import, a list that had ef added reports
the ef sources in its provenance, and the yield routes obey the uploads switch."""
from __future__ import annotations

import io
import json

import pytest

import app.core.datasets as datasets_mod
from app.ingest import jobstore, rerun
from app.results import dbconnect, queries
from tests.api.test_upload_api import _client
from tests.ef_support import seed_ef_list

LOCS = [{"location_id": i, "name": f"L{i}", "status": "ok", "area": 1.0, "commodity": "Cocoa", "code": "COCO"}
        for i in (1, 2, 3)]
BASE = {"tcl_year": {"version": "v-base"}}
EFV = {"pixel_area": {"version": "v-ef"}, "tcl_year": {"version": "v-other"}}


def _setc(db, sql, *args):
    c = dbconnect.connect(db, retry_s=2.0)
    try:
        c.execute(sql, list(args))
    finally:
        c.close()


def test_add_ef_refuses_an_unfinished_list_in_preview_and_start(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    db = cfg.output.duckdb_path
    seed_ef_list(db, tmp_path, "p-1", locations=LOCS, analyses=("post2020", "alerts"), list_status="PROCESSING")
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        with pytest.raises(rerun.RerunRefused) as p:
            rerun.preview(cfg, con, "p-1", add_ef=True)
    finally:
        con.close()
    with pytest.raises(rerun.RerunRefused) as s:
        rerun.start(cfg, "p-1", acknowledge_cost=True, mode="in_place", add_analyses=("ef",))
    assert p.value.code == s.value.code == rerun.LIST_NOT_COMPLETE
    assert jobstore.active_job_for_list(cfg, "p-1") is None


def _yc(tmp_path, monkeypatch, **kw):
    client, cfg = _client(tmp_path, monkeypatch)
    seed_ef_list(cfg.output.duckdb_path, tmp_path, "y-1", locations=LOCS, yields=[(1, 2025, 1000.0)], **kw)
    return client, cfg


def _post(client, route, text):
    return client.post(f"/api/lists/y-1/{route}", files={"file": ("y.csv", io.BytesIO(text.encode()), "text/csv")})


def test_a_blank_only_row_is_listed_and_blocks_the_commit(tmp_path, monkeypatch):
    client, _cfg = _yc(tmp_path, monkeypatch)
    text = "name,yield\nL1,\n"
    p = _post(client, "yields/preview", text).json()
    assert p["matched"] == 1 and not p["can_commit"]
    assert [(i["row"], i["reason"]) for i in p["invalid"]] == [(1, "blank")]
    assert [r["code"] for r in p["refusals"]] == ["YIELD_IMPORT_NO_USABLE_YIELD"]
    r = _post(client, "yields", text)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "YIELD_IMPORT_NO_USABLE_YIELD"
    mixed = "name,yield\nL1,1500\nL2,\n"          # one valid row beside a blank-only one: all-or-nothing
    assert _post(client, "yields", mixed).status_code == 409
    rows = client.get("/api/lists/y-1/results/ef").json()["rows"]
    assert {r["location_id"]: r["yield_kg_ha"] for r in rows}[1] == 1000.0


def test_a_row_with_some_blank_and_some_valid_cells_is_unchanged(tmp_path, monkeypatch):
    client, _cfg = _yc(tmp_path, monkeypatch)
    p = _post(client, "yields/preview", "name,yield,yield_2024\nL1,1500,\n").json()
    assert p["invalid"] == [] and p["can_commit"]


def test_the_yield_routes_obey_the_uploads_switch(tmp_path, monkeypatch):
    client, cfg = _yc(tmp_path, monkeypatch)
    cfg.ingest.upload_enabled = False
    for route in ("yields/preview", "yields"):
        r = _post(client, route, "name,yield\nL1,1500\n")
        assert r.status_code == 503 and r.json()["detail"]["code"] == "UPLOADS_DISABLED", route
    cfg.ingest.upload_enabled = True
    rows = client.get("/api/lists/y-1/results/ef").json()["rows"]
    assert {r["location_id"]: r["yield_kg_ha"] for r in rows}[1] == 1000.0


def _sidecar(client, list_id, analysis=None):
    r = client.get(f"/api/lists/{list_id}/export/data-used", params={"analysis": analysis} if analysis else {})
    assert r.status_code == 200, r.text
    return r.content.decode()


def test_a_list_with_ef_added_reports_both_sets_of_sources(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    db = cfg.output.duckdb_path
    seed_ef_list(db, tmp_path, "added-1", locations=LOCS)
    _setc(db, "UPDATE lists SET dataset_version = ?, ef_dataset_version = ? WHERE list_id = 'added-1'",
          json.dumps(BASE), json.dumps(EFV))
    (tmp_path / "two").mkdir()
    seed_ef_list(db, tmp_path / "two", "upload-1", locations=LOCS)
    both = json.dumps({**BASE, "pixel_area": EFV["pixel_area"]})
    _setc(db, "UPDATE lists SET dataset_version = ?, ef_dataset_version = ? WHERE list_id = 'upload-1'", both, both)
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        got = queries.get_list_dataset_versions(con)
        raw = dict(con.execute("SELECT list_id, dataset_version FROM lists").fetchall())
    finally:
        con.close()
    assert json.loads(got["added-1"]) == {"tcl_year": {"version": "v-base"}, "pixel_area": {"version": "v-ef"}}
    assert raw["added-1"] == json.dumps(BASE)                      # the stored column is untouched
    assert got["upload-1"] == both                                 # an upload-analysed list reports what it did
    side = _sidecar(client, "added-1")
    lines = lambda t: sorted(x.split(",")[0] for x in t.splitlines()[1:])   # noqa: E731 - the dataset column
    assert lines(side) == ["pixel_area", "tcl_year"] == lines(_sidecar(client, "upload-1"))


def _merged(tmp_path, monkeypatch, base, ef):
    from app.results import attribution
    _client_, cfg = _client(tmp_path, monkeypatch)
    db = cfg.output.duckdb_path
    seed_ef_list(db, tmp_path, "m-1", locations=LOCS)
    _setc(db, "UPDATE lists SET dataset_version = ?, ef_dataset_version = ? WHERE list_id = 'm-1'", base, ef)
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        got = queries.get_list_dataset_versions(con)["m-1"]
    finally:
        con.close()
    return got, attribution.is_synthetic(got)


def test_a_null_base_keeps_the_ef_sources_without_its_vintage_marker(tmp_path, monkeypatch):
    ef = json.dumps({**EFV, "__vintage__": {"schema": 1}, "unrelated": {"version": "x"}})
    got, _ = _merged(tmp_path, monkeypatch, None, ef)
    assert json.loads(got) == {"pixel_area": {"version": "v-ef"}}


def test_a_pre_marker_base_gains_the_ef_sources_and_no_vintage(tmp_path, monkeypatch):
    got, _ = _merged(tmp_path, monkeypatch, json.dumps(BASE),
                     json.dumps({**EFV, "__vintage__": {"schema": 1}}))
    assert json.loads(got) == {"tcl_year": {"version": "v-base"}, "pixel_area": {"version": "v-ef"}}


def test_the_base_entry_wins_on_pixel_area_in_the_list_record_and_the_ef_entry_in_the_ef_sidecar(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    db = cfg.output.duckdb_path
    seed_ef_list(db, tmp_path, "m-1", locations=LOCS)
    base = {"tcl_year": {"version": "v-base"}, "pixel_area": {"version": "v-old", "version_id": "v-old"}}
    ef = {**EFV, "pixel_area": {"version": "v-ef", "version_id": "v-ef"}}
    _setc(db, "UPDATE lists SET dataset_version = ?, ef_dataset_version = ? WHERE list_id = 'm-1'",
          json.dumps(base), json.dumps(ef))
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        got = queries.get_list_dataset_versions(con)["m-1"]
        ef_view = queries.get_list_dataset_versions(con, ef_wins=True)["m-1"]
    finally:
        con.close()
    assert json.loads(got) == base                                   # base wins; tcl_year of EF never added
    assert json.loads(ef_view) == {"tcl_year": {"version": "v-base"}, "pixel_area": ef["pixel_area"]}
    ef_side, post_side = _sidecar(client, "m-1", "ef"), _sidecar(client, "m-1", "post2020")
    assert "v-ef" in ef_side and "v-old" not in ef_side
    assert "v-old" in post_side and "v-ef" not in post_side


def test_a_demo_synthetic_base_with_ef_added_stays_synthetic(tmp_path, monkeypatch):
    got, synthetic = _merged(tmp_path, monkeypatch, "demo-synthetic-v1", json.dumps(EFV))
    assert got == "demo-synthetic-v1" and synthetic is True


def _ef_rows(cfg):
    c = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        return c.execute("SELECT count(*) FROM ef_yield").fetchone()[0]
    finally:
        c.close()


@pytest.mark.parametrize("payload", [b"name,yield\nL1,\xff\xfe\n", b"name,yield\nL1," + b"9" * 200_000 + b"\n"])
@pytest.mark.parametrize("route", ["yields/preview", "yields"])
def test_an_unreadable_yield_file_is_a_typed_422_and_writes_nothing(tmp_path, monkeypatch, route, payload):
    client, cfg = _yc(tmp_path, monkeypatch)
    before = _ef_rows(cfg)
    r = client.post(f"/api/lists/y-1/{route}", files={"file": ("y.csv", io.BytesIO(payload), "text/csv")})
    assert r.status_code == 422, r.text
    assert "YIELD_IMPORT_UNREADABLE" in r.text
    assert _ef_rows(cfg) == before
