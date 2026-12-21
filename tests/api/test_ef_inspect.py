# SPDX-License-Identifier: Apache-2.0
"""POST /api/uploads/inspect proposes the emissions-factor columns through the one resolver, and the preview accepts
the user's override for them."""
from __future__ import annotations

import json

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig

_CSV = "name,lat,lon,Yield_2024,yield_2025,yield_2019,Commodity\nA,1,10,1,2,3,cocoa\nB,2,20,4,5,6,soy\n"


@pytest.fixture
def client(tmp_path, monkeypatch):
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()
    cfg = AppConfig(datasets=DatasetConfig(root="/tmp/none", uris={}), output=OutputConfig(duckdb_path=db),
                    ingest=IngestConfig(upload_enabled=True))
    deps.get_config.cache_clear()
    orig_deps, orig_lists = deps.get_config, lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps] = lambda: cfg
    app.dependency_overrides[orig_lists] = lambda: cfg
    return TestClient(app)


def test_inspect_proposes_the_yield_and_commodity_columns_with_the_years(client):
    response = client.post("/api/uploads/inspect", files={"file": ("p.csv", _CSV.encode(), "text/csv")})
    assert response.status_code == 200, response.text
    body = response.json()
    targets = {t["target"]: t for t in body["targets"]}
    assert targets["crop_yield"]["column"] == "yield_2025" and targets["crop_yield"]["required"] is False
    assert targets["commodity"]["column"] == "Commodity"
    assert body["crop_yield_years"] == [2024, 2025]                                       # 2019 is outside the window
    assert any(n["code"] == "EF_YIELD_YEAR_UNSUPPORTED" and "yield_2019" in n["message"] for n in body["notes"])


def test_inspect_of_a_file_with_one_plain_yield_column_lists_no_years(client):
    csv_text = "name,lat,lon,yield\nA,1,10,5\n"
    body = client.post("/api/uploads/inspect", files={"file": ("p.csv", csv_text.encode(), "text/csv")}).json()
    assert {t["target"]: t["column"] for t in body["targets"]}["crop_yield"] == "yield"
    assert body["crop_yield_years"] == []


def test_the_override_for_the_new_targets_is_validated_against_the_header(client):
    ok = client.post("/api/lists/preview", files={"file": ("p.csv", _CSV.encode(), "text/csv")},
                     data={"field_map_json": json.dumps({"crop_yield": "yield_2025", "commodity": "Commodity"})})
    assert ok.status_code == 200, ok.text
    bad = client.post("/api/lists/preview", files={"file": ("p.csv", _CSV.encode(), "text/csv")},
                      data={"field_map_json": json.dumps({"crop_yield": "nope"})})
    assert bad.status_code == 422
