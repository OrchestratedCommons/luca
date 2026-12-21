# SPDX-License-Identifier: Apache-2.0
"""Yield reimport: a CSV of yields for an EXISTING list, previewed then committed all-or-nothing.

One parser serves both routes; a row is matched by name (unique names), else by a location_id column, never by row
order; every refusal of the single-yield PATCH holds per row; a new supported year is added and a stored year replaced."""
from __future__ import annotations

import io

import pytest

from tests.ef_support import seed_ef_list

LIST = "yi-1"
LOCS = [{"location_id": i, "name": f"L{i}", "status": "ok", "area": 1.0, "commodity": "Cocoa", "code": "COCO"}
        for i in (1, 2, 3)]


@pytest.fixture
def client(demo_db, monkeypatch):
    """The yield routes obey the uploads switch, so this module's client has uploads switched on."""
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
    from app.api.routers import lists as lists_mod
    cfg = AppConfig(datasets=DatasetConfig(uris={}), output=OutputConfig(duckdb_path=demo_db),
                    ingest=IngestConfig(upload_enabled=True))
    orig = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig] = lambda: cfg
    return TestClient(app)


@pytest.fixture
def yc(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, locations=LOCS, yields=[(1, 2025, 1000.0)])
    return client


def _post(client, route, text, **form):
    return client.post(f"/api/lists/{LIST}/{route}", files={"file": ("y.csv", io.BytesIO(text.encode()), "text/csv")},
                       data=form)


def _preview(client, text, **form):
    r = _post(client, "yields/preview", text, **form)
    assert r.status_code == 200, r.text
    return r.json()


def _yields(client):
    rows = client.get(f"/api/lists/{LIST}/results/ef").json()["rows"]
    return {r["location_id"]: (r["status"], r["yield_kg_ha"]) for r in rows}


def test_preview_reports_counts_new_years_and_replaced_without_writing(yc):
    p = _preview(yc, "name,yield,yield_2024\nL1,1500,900\nL2,2000,\nL3,,800\n")
    assert (p["matched"], p["replaced"], p["new_years"], p["can_commit"]) == (3, 1, [2024], True)
    assert p["refusals"] == [] and len(p["rows"]) == 4
    assert _yields(yc)[1] == ("ok", 1000.0) and _yields(yc)[2][0] == "yield_needed"


def test_commit_adds_a_new_year_and_replaces_an_existing_one(yc):
    r = _post(yc, "yields", "name,yield,yield_2024\nL1,1500,900\nL2,2000,\n")
    assert r.status_code == 200, r.text
    assert r.json() == {"list_id": LIST, "written": 3, "replaced": 1, "new_years": [2024]}
    assert _yields(yc)[1] == ("ok", 1500.0) and _yields(yc)[2] == ("ok", 2000.0)
    assert yc.get(f"/api/lists/{LIST}/results/ef?year=2024").json()["rows"][0]["yield_kg_ha"] == 900.0


def test_rows_match_by_location_id_when_names_are_not_usable(yc):
    p = _preview(yc, "location_id,yield\n1,1500\n3,700\n")
    assert p["matched"] == 2 and p["can_commit"]


def test_never_by_row_order(yc):
    p = _preview(yc, "yield\n1500\n700\n")
    assert not p["can_commit"] and p["refusals"][0]["code"] == "YIELD_IMPORT_UNMATCHED_ROWS"
    assert [u["row"] for u in p["unmatched"]] == [1, 2]
    r = _post(yc, "yields", "yield\n1500\n700\n")
    assert r.status_code == 409 and r.json()["detail"]["code"] == "YIELD_IMPORT_UNMATCHED_ROWS"
    assert _yields(yc)[1] == ("ok", 1000.0)


def test_one_unmatched_row_refuses_the_whole_commit(yc):
    r = _post(yc, "yields", "name,yield\nL2,2000\nNOPE,5\n")
    assert r.status_code == 409 and r.json()["detail"]["unmatched"] == [{"row": 2, "value": "NOPE"}]
    assert _yields(yc)[2][0] == "yield_needed"


def test_an_invalid_yield_is_listed_and_refuses(yc):
    p = _preview(yc, "name,yield\nL2,-3\nL3,1.23456\n")
    assert [i["row"] for i in p["invalid"]] == [1, 2] and not p["can_commit"]
    assert _post(yc, "yields", "name,yield\nL2,-3\n").status_code == 409


def test_a_year_outside_the_window_is_listed_never_written(yc):
    text = "name,yield_2010,yield\nL2,5,2000\n"
    p = _preview(yc, text)
    assert p["out_of_window"] == [{"year": 2010, "column": "yield_2010"}] and not p["can_commit"]
    r = _post(yc, "yields", text)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "YIELD_IMPORT_YEAR_OUT_OF_WINDOW"
    assert _yields(yc)[2][0] == "yield_needed"


def test_an_unfinished_location_is_listed_and_refuses(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, locations=LOCS, pending=[3])
    p = _preview(client, "name,yield\nL3,100\n")
    assert p["unfinished"] == [{"row": 1, "location_id": 3}] and not p["can_commit"]
    assert _post(client, "yields", "name,yield\nL3,100\n").status_code == 409


def test_a_list_without_ef_is_refused(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, locations=LOCS, analyses=("post2020", "alerts"))
    p = _preview(client, "name,yield\nL1,100\n")
    assert p["refusals"][0]["code"] == "YIELD_IMPORT_NO_EF" and not p["can_commit"]
    assert _post(client, "yields", "name,yield\nL1,100\n").status_code == 409


def test_a_file_with_no_yield_column_is_refused_and_an_unknown_list_is_404(yc):
    assert _preview(yc, "name,foo\nL1,2\n")["refusals"][0]["code"] == "YIELD_IMPORT_NO_YIELD_COLUMN"
    r = yc.post("/api/lists/nope/yields", files={"file": ("y.csv", io.BytesIO(b"name,yield\nL1,1\n"), "text/csv")})
    assert r.status_code == 404


def test_a_failed_write_leaves_every_yield_as_it_was(yc, monkeypatch):
    from app.results import bridge

    def boom(*a, **k):
        raise RuntimeError("status refresh failed")
    monkeypatch.setattr(bridge, "refresh_ef_yield_status", boom)
    with pytest.raises(RuntimeError):
        _post(yc, "yields", "name,yield\nL1,1500\nL2,2000\n")
    assert _yields(yc)[1] == ("ok", 1000.0) and _yields(yc)[2][0] == "yield_needed"


def test_a_yield_2020_is_stored_and_gives_the_2020_factor_from_the_2001_2020_window(client, demo_db, tmp_path):
    # Losses in 2000 fall outside the 2001-2020 window of the 2020 factor and must not count.
    bins = [(1, "co2", 2000, 100000.0), (1, "co2", 2001, 4000.0), (1, "co2", 2010, 2000.0), (1, "co2", 2020, 1000.0)]
    seed_ef_list(demo_db, tmp_path, LIST, locations=LOCS, bins=bins, yields=[(1, 2025, 1000.0)])
    text = "name,yield_2020\nL1,1000\n"
    p = _preview(client, text)
    assert (p["matched"], p["new_years"], p["can_commit"]) == (1, [2020], True)
    r = _post(client, "yields", text)
    assert r.status_code == 200, r.text
    assert r.json()["new_years"] == [2020]
    body = client.get(f"/api/lists/{LIST}/results/ef?year=2020").json()
    row = {r["location_id"]: r for r in body["rows"]}[1]
    assert row["yield_kg_ha"] == 1000.0
    # 2020: 0.0975*1000, 2010 (k=10): 0.0475*2000, 2001 (k=19): 0.0025*4000; production 1.0 Mg.
    assert row["ef"]["co2"] == 202.5 and row["ef"]["total"] == 202.5


def test_a_yield_2019_column_is_still_refused(yc):
    text = "name,yield_2019\nL2,5\n"
    p = _preview(yc, text)
    assert p["out_of_window"] == [{"year": 2019, "column": "yield_2019"}] and not p["can_commit"]
    assert _post(yc, "yields", text).status_code == 409


def test_a_file_whose_only_yield_columns_are_out_of_window_reports_them(yc):
    text = "name,yield_2010\nL2,5\n"
    p = _preview(yc, text)
    assert p["out_of_window"] == [{"year": 2010, "column": "yield_2010"}] and not p["can_commit"]
    assert {r["code"] for r in p["refusals"]} >= {"YIELD_IMPORT_YEAR_OUT_OF_WINDOW", "YIELD_IMPORT_NO_YIELD_COLUMN"}
    assert _post(yc, "yields", text).status_code == 409
