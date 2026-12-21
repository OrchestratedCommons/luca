# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import copy
import json
import pathlib

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest import FieldMapInvalidError, validate_and_read
from app.ingest.contract import intrinsic_field_map_proposal
from app.ingest.reader import _feature_name
from app.ingest.readers import FORMAT_READERS
from app.results import schema as result_schema

pytestmark = pytest.mark.register

ROOT = pathlib.Path(__file__).resolve().parents[2]
GEOJSON_FIX = ROOT / "tests" / "fixtures" / "04_SYN_4326_XY_Area_Centroids.geojson"
GEOJSON_3857_FIX = ROOT / "tests" / "fixtures" / "source_crs" / "A5_SYN_3857_Points.geojson"
KML_FIX = ROOT / "tests" / "fixtures" / "source_crs" / "SYN_4326_Polygons.kml"
SHP_ZIP_FIX = ROOT / "tests" / "fixtures" / "source_crs" / "05_SYN_4326.zip"
FRONTEND_GOLDEN = ROOT / "web" / "src" / "test" / "fixtures" / "inspectIntrinsic.generated.json"


def _cfg(**ingest_overrides) -> AppConfig:
    ingest_kwargs = {"upload_enabled": True, "field_map_ui_enabled": True, **ingest_overrides}
    return AppConfig(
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
        ingest=IngestConfig(**ingest_kwargs),
    )


def _client(tmp_path, monkeypatch, **ingest_overrides) -> tuple[TestClient, AppConfig]:
    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    ingest_kwargs = {"upload_enabled": True, "field_map_ui_enabled": True, **ingest_overrides}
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
        ingest=IngestConfig(**ingest_kwargs),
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


def _post_inspect(client: TestClient, path: pathlib.Path, name: str, mime: str) -> dict:
    r = client.post(
        "/api/uploads/inspect",
        files={"file": (name, path.read_bytes(), mime)},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _mapping_projection(proposal: dict) -> dict[str, str | None]:
    return {target["target"]: target["column"] for target in proposal["targets"]}


def _expected_name_from_column(feature, column: str) -> str:
    value = str(feature.attrs.get(column) or "").strip()
    return value or _feature_name(feature.attrs, feature.location_id)


def _tmp_kml(path: pathlib.Path, placemarks: str) -> pathlib.Path:
    path.write_text(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
        "<kml xmlns=\"http://www.opengis.net/kml/2.2\"><Document>"
        f"{placemarks}"
        "</Document></kml>",
        encoding="utf-8",
    )
    return path


def test_registered_intrinsic_formats_are_supported(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    fixtures = [
        (GEOJSON_FIX, "fixtures.geojson", "application/geo+json", "geojson"),
        (GEOJSON_3857_FIX, "fixtures-3857.geojson", "application/geo+json", "geojson"),
        (KML_FIX, "fixtures.kml", "application/vnd.google-earth.kml+xml", "kml"),
        (SHP_ZIP_FIX, "fixtures.zip", "application/zip", "shapefile"),
    ]

    for path, name, mime, expected_format in fixtures:
        body = _post_inspect(client, path, name, mime)
        assert body["supported"] is True
        assert body["format"] == expected_format
        assert body["geometry_source"] == "file"
        assert isinstance(body["header"], list)
        assert len(body["header"]) > 0


def test_geojson_inspect_enumerates_properties(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    body = _post_inspect(client, GEOJSON_FIX, "fixtures.geojson", "application/geo+json")

    assert body["supported"] is True
    assert body["format"] == "geojson"
    assert body["geometry_source"] == "file"
    assert body["header"] == ["fid", "Plot", "Lat", "Lon", "Area"]
    assert [target["target"] for target in body["targets"]] == ["location_name", "crop_yield", "commodity"]


def test_kml_inspect_enumerates_extended_data(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    rich_kml = _tmp_kml(
        tmp_path / "rich.kml",
        """
        <Placemark>
          <name>My Place</name>
          <description>My Description</description>
          <Point><coordinates>67.4,48.1</coordinates></Point>
          <ExtendedData>
            <Data name="Owner"><value>Example Co</value></Data>
            <SimpleData name="Region">SYN</SimpleData>
          </ExtendedData>
        </Placemark>
        """,
    )
    body = _post_inspect(client, rich_kml, "rich.kml", "application/vnd.google-earth.kml+xml")
    assert body["supported"] is True
    assert body["geometry_source"] == "file"
    assert {"Location_Name", "Description", "Owner", "Region"}.issubset(set(body["header"]))

    # Negative control: name-only does not synthesize Description.
    name_only = _tmp_kml(
        tmp_path / "name_only.kml",
        "<Placemark><name>Only Name</name><Point><coordinates>67.4,48.1</coordinates></Point></Placemark>",
    )
    body2 = _post_inspect(client, name_only, "name_only.kml", "application/vnd.google-earth.kml+xml")
    assert body2["header"] == ["Location_Name"]
    assert "Description" not in body2["header"]


def test_header_union_spans_all_features(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    placemarks: list[str] = []
    for i in range(1, 61):
        extra = ""
        if i == 55:
            extra = "<ExtendedData><SimpleData name=\"LateKey\">late-55</SimpleData></ExtendedData>"
        placemarks.append(
            f"<Placemark><name>P{i}</name><Point><coordinates>67.4,{48.1 + i * 0.001}</coordinates></Point>{extra}</Placemark>"
        )

    path = _tmp_kml(tmp_path / "late_key.kml", "".join(placemarks))
    body = _post_inspect(client, path, "late_key.kml", "application/vnd.google-earth.kml+xml")

    assert "LateKey" in body["header"]
    late_idx = body["header"].index("LateKey")
    assert len(body["sample_rows"]) == 50
    assert all(row[late_idx] == "" for row in body["sample_rows"])


def test_no_attributes_is_supported_and_empty(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    payload = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [0, 0]}},
            {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [1, 1]}},
        ],
    }
    path = tmp_path / "empty_props.geojson"
    path.write_text(json.dumps(payload), encoding="utf-8")

    body = _post_inspect(client, path, "empty_props.geojson", "application/geo+json")
    assert body["supported"] is True
    assert body["geometry_source"] == "file"
    assert body["header"] == []
    assert [target["target"] for target in body["targets"]] == ["location_name", "crop_yield", "commodity"]
    assert body["targets"][0]["column"] is None


def test_applied_mapping_equals_presented_mapping(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)

    fixtures = [
        (GEOJSON_FIX, "fixture.geojson", "application/geo+json"),
        (KML_FIX, "fixture.kml", "application/vnd.google-earth.kml+xml"),
    ]

    for path, name, mime in fixtures:
        inspect_body = _post_inspect(client, path, name, mime)
        reader = FORMAT_READERS[inspect_body["format"]]
        feats = reader(str(path))
        internal = intrinsic_field_map_proposal(feats, cfg)

        inspect_projection = _mapping_projection(inspect_body)
        internal_projection = _mapping_projection(internal)
        assert inspect_projection == internal_projection

        confirmed_map = {k: v for k, v in inspect_projection.items() if v}

        applied = validate_and_read(str(path), cfg, field_map=confirmed_map or None)
        for feature in applied:
            expected = (
                _expected_name_from_column(feature, confirmed_map["location_name"])
                if "location_name" in confirmed_map
                else _feature_name(feature.attrs, feature.location_id)
            )
            assert feature.name == expected

        fallback = validate_and_read(str(path), cfg)
        fallback_reader = reader(str(path))
        assert [f.name for f in fallback] == [f.name for f in fallback_reader]

        if path == GEOJSON_FIX:
            assert confirmed_map == {"location_name": "Plot"}
            assert fallback[0].name != applied[0].name


def test_intrinsic_inspect_notes_do_not_claim_csv_mapping_or_missing_names(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    for path, name, mime in [
        (GEOJSON_FIX, "fixture.geojson", "application/geo+json"),
        (KML_FIX, "fixture.kml", "application/vnd.google-earth.kml+xml"),
    ]:
        body = _post_inspect(client, path, name, mime)
        notes = body.get("notes", [])
        codes = {note.get("code") for note in notes}
        assert "FIELD_MAP_APPLIED" not in codes
        assert "FIELD_MAP_UNMAPPED" not in codes
        assert all("CSV" not in str(note.get("message") or "") for note in notes)
        assert all("latitude←" not in str(note.get("suggestion") or "") for note in notes)
        assert all("longitude←" not in str(note.get("suggestion") or "") for note in notes)


def test_inspect_failure_applies_no_mapping(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch, field_map_ui_enabled=False)

    # Kill-switch path: inspect is intentionally unavailable and machine-identifies itself.
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("fixture.geojson", GEOJSON_FIX.read_bytes(), "application/geo+json")},
    )
    assert r.status_code == 503
    assert r.json()["detail"]["code"] == "FIELD_MAP_UI_DISABLED"

    # The resolver still proposes a location_name mapping for this file...
    feats = FORMAT_READERS["geojson"](str(GEOJSON_FIX))
    proposed = intrinsic_field_map_proposal(feats, cfg)
    assert _mapping_projection(proposed) == {"location_name": "Plot", "crop_yield": None, "commodity": None}

    # ...but with no confirmed field_map, ingest applies nothing.
    out = validate_and_read(str(GEOJSON_FIX), cfg)
    assert [f.name for f in out] == [
        f.name for f in FORMAT_READERS["geojson"](str(GEOJSON_FIX))
    ]
    assert out[0].name != str(out[0].attrs.get("Plot") or "").strip()


def test_naming_delta_is_bounded():
    cfg = _cfg()

    geo_default = validate_and_read(str(GEOJSON_FIX), cfg)
    geo_mapped = validate_and_read(str(GEOJSON_FIX), cfg, field_map={"location_name": "Plot"})
    assert [f.name for f in geo_default] == [
        f.name for f in FORMAT_READERS["geojson"](str(GEOJSON_FIX))
    ]
    assert [f.name for f in geo_mapped] == [
        _expected_name_from_column(f, "Plot") for f in geo_mapped
    ]
    assert [f.name for f in geo_mapped] != [f.name for f in geo_default]

    kml_default = validate_and_read(str(KML_FIX), cfg)
    kml_mapped = validate_and_read(str(KML_FIX), cfg, field_map={"location_name": "Country"})
    assert [f.name for f in kml_default] == [
        f.name for f in FORMAT_READERS["kml"](str(KML_FIX))
    ]
    assert all(f.name == "Synthland" for f in kml_mapped)


def test_intrinsic_override_failures():
    cfg = _cfg()

    with pytest.raises(FieldMapInvalidError):
        validate_and_read(str(GEOJSON_FIX), cfg, field_map={"latitude": "Lat"})

    with pytest.raises(FieldMapInvalidError) as exc:
        validate_and_read(str(GEOJSON_FIX), cfg, field_map={"location_name": "NoSuchColumn"})

    assert exc.value.detail["target"] == "location_name"
    assert exc.value.detail["column"] == "NoSuchColumn"
    assert exc.value.detail["columns"] == ["Area", "Lat", "Lon", "Plot", "fid"]


def test_frontend_golden_matches_live_inspect(tmp_path, monkeypatch):
    client, _cfg_obj = _client(tmp_path, monkeypatch)

    observed = {
        "geojson": _post_inspect(client, GEOJSON_FIX, "fixture.geojson", "application/geo+json"),
        "kml": _post_inspect(client, KML_FIX, "fixture.kml", "application/vnd.google-earth.kml+xml"),
    }

    golden = json.loads(FRONTEND_GOLDEN.read_text(encoding="utf-8"))
    assert observed == golden

    # Negative control: prove this is a real comparison, not vacuous self-equality.
    drifted = copy.deepcopy(golden)
    drifted["geojson"]["header"][0] = "__drift__"
    assert observed != drifted
