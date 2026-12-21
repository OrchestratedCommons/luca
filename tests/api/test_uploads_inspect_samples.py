# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
from app.api import deps, schemas
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest import count_inflight, jobstore_path
from app.results import schema as result_schema

pytestmark = pytest.mark.register


def _client(tmp_path, monkeypatch):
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
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(upload_enabled=True),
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


def test_sample_rows_full_width(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    lines = ["Plot,Lat,Long,NeverResolved"]
    for i in range(1, 801):
        lines.append(f"plot-{i},{i}.1,{i}.2,note-{i}")
    payload = ("\n".join(lines) + "\n").encode("utf-8")

    r = client.post("/api/uploads/inspect", files={"file": ("big.csv", payload, "text/csv")})
    assert r.status_code == 200, r.text
    body = r.json()

    assert body["header"] == ["Plot", "Lat", "Long", "NeverResolved"]
    assert len(body["sample_rows"]) == cfg.ingest.field_map_sample_rows
    assert all(len(row) == len(body["header"]) for row in body["sample_rows"])
    assert body["sample_rows"][0] == ["plot-1", "1.1", "1.2", "note-1"]
    assert body["sample_rows"][1] == ["plot-2", "2.1", "2.2", "note-2"]


def test_value_cap_applies(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    cfg.ingest.field_map_sample_value_max_chars = 12
    long_text = "x" * 500
    csv = f"Plot,Lat,Long,comment\nA,1,2,{long_text}\n".encode("utf-8")

    r = client.post("/api/uploads/inspect", files={"file": ("long.csv", csv, "text/csv")})
    assert r.status_code == 200, r.text
    body = r.json()

    assert body["sample_rows"][0][3] == long_text[:12]
    assert all(len(v) <= 12 for row in body["sample_rows"] for v in row)


def test_inspect_stays_stateless(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)

    import app.ingest.reader as reader_mod

    def _boom(*_a, **_k):
        raise AssertionError("inspect must not parse Features")

    monkeypatch.setattr(reader_mod, "read_csv_features", _boom)
    before = client.get("/api/lists").json()

    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.csv", b"Plot,Lat,Long\nA,1,2\n", "text/csv")},
    )
    assert r.status_code == 200, r.text
    assert client.get("/api/lists").json() == before
    assert count_inflight(cfg) == 0
    assert not Path(jobstore_path(cfg)).exists()


def test_target_descriptors(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.csv", b"Plot,Lat,Long\nA,1,2\n", "text/csv")},
    )
    assert r.status_code == 200, r.text
    by_target = {t["target"]: t for t in r.json()["targets"]}

    assert by_target["latitude"]["required"] is True
    assert by_target["longitude"]["required"] is True
    assert by_target["geometry"]["required"] is False
    assert by_target["latitude"]["group"] == "geometry"
    assert by_target["longitude"]["group"] == "geometry"
    assert by_target["geometry"]["group"] == "geometry"


def test_location_name_is_optional_but_always_an_available_target(tmp_path, monkeypatch):
    """location_name is optional, and is always offered as a mapping target.

    Both halves are asserted: it must be OPTIONAL, *and* it must ALWAYS be offered as a
    source->destination mapping target. Asserting only `required is False` would let a
    regression that drops the target entirely pass.
    """
    client, _cfg = _client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.csv", b"Plot,Lat,Long\nA,1,2\n", "text/csv")},
    )
    assert r.status_code == 200
    by_target = {t["target"]: t for t in r.json()["targets"]}
    # part 1: optional
    assert by_target["location_name"]["required"] is False
    assert by_target["location_name"]["group"] is None
    # part 2: always present as a mapping target.
    # Availability is carried by OVERRIDABLE_TARGETS: removing location_name from
    # _TARGET_DESCRIPTOR_REGISTRY alone does NOT drop the target (the response is built
    # from OVERRIDABLE_TARGETS and defaults required to False), so that would not be a
    # useful negative control.
    assert "location_name" in by_target


def test_payload_carries_no_prose(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.csv", b"Plot,Lat,Long\nA,1,2\n", "text/csv")},
    )
    assert r.status_code == 200
    expected = {
        "target",
        "column",
        "method",
        "sample_values",
        "suggested_column",
        "required",
        "group",
    }
    for target in r.json()["targets"]:
        assert set(target.keys()) == expected


def test_payload_is_additive(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.csv", b"Plot,Lat,Long\nA,1,2\n", "text/csv")},
    )
    assert r.status_code == 200
    body = r.json()

    legacy_keys = {
        "format",
        "supported",
        "header",
        "targets",
        "geometry_source",
        "notes",
        "size_entry_enabled",
    }
    assert legacy_keys.issubset(body.keys())

    legacy_payload = {
        "format": body["format"],
        "supported": body["supported"],
        "header": body["header"],
        "targets": [
            {
                "target": t["target"],
                "column": t["column"],
                "method": t["method"],
                "sample_values": t["sample_values"],
                "suggested_column": t["suggested_column"],
            }
            for t in body["targets"]
        ],
        "geometry_source": body["geometry_source"],
        "notes": body["notes"],
        "size_entry_enabled": body["size_entry_enabled"],
    }
    parsed = schemas.FieldMapProposal.model_validate(legacy_payload)
    assert parsed.sample_rows == []
    assert parsed.size_suggestion is None
