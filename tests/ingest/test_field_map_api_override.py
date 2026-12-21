# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import json

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig

pytestmark = pytest.mark.register


_CSV = (
    "Plot,COORD_A,COORD_B\n"
    "Plot-A,1.25,10.75\n"
    "Plot-B,-2.5,-20.5\n"
)


def _client(tmp_path, monkeypatch):
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
            sources={
                key: {"source_kind": "local", "location": f"/tmp/none/{key}.zarr"}
                for key in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            csv_lat_column="COORD_A",
            csv_lon_column="COORD_B",
            field_map_name_auto_apply=False,
        ),
    )

    deps.get_config.cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)

    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app), cfg


def test_arbitrary_override_applies(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)

    preview = client.post(
        "/api/lists/preview",
        files={"file": ("coords.csv", _CSV.encode("utf-8"), "text/csv")},
        data={
            "field_map_json": json.dumps(
                {
                    "location_name": "Plot",
                    "latitude": "COORD_A",
                    "longitude": "COORD_B",
                }
            )
        },
    )
    assert preview.status_code == 200, preview.text
    assert [r["name"] for r in preview.json()["records"]] == ["Plot-A", "Plot-B"]

    from app.ingest.reader import read_csv_features

    csv_path = tmp_path / "coords.csv"
    csv_path.write_text(_CSV, encoding="utf-8")
    feats, _counts = read_csv_features(
        str(csv_path),
        cfg.ingest,
        overrides={"latitude": "COORD_A", "longitude": "COORD_B", "location_name": "Plot"},
    )
    assert feats[0].geometry["coordinates"] == (10.75, 1.25)
    assert feats[1].geometry["coordinates"] == (-20.5, -2.5)


def test_no_override_no_coincidence(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)

    preview = client.post(
        "/api/lists/preview",
        files={"file": ("coords.csv", _CSV.encode("utf-8"), "text/csv")},
    )
    assert preview.status_code == 200, preview.text
    assert [r["name"] for r in preview.json()["records"]] != ["Plot-A", "Plot-B"]
    assert [r["name"] for r in preview.json()["records"]] == ["1", "2"]


def test_unitless_submit_still_422s(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads",
        files={"file": ("coords.csv", _CSV.encode("utf-8"), "text/csv")},
        data={"list_name": "b6", "size_source": "column", "size_column": "COORD_A"},
    )
    assert r.status_code == 422
    assert r.json()["code"] == "SIZE_UNIT_REQUIRED"
