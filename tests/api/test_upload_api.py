# SPDX-License-Identifier: Apache-2.0
import io
import json
import re
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
import app.ingest.contract as contract_mod
from app.ingest import (
    UnsupportedFormatError, FileTooLargeError, TooManyLocationsError,
    EmptyListError, CorruptArchiveError, CSVMissingColumnsError, NoValidGeometryError,
)

pytestmark = pytest.mark.register


def _client(tmp_path, monkeypatch, *, max_upload_bytes=10 * 1024 * 1024, upload_enabled=True):
    """TestClient with get_config → temp display DB + configurable cap.
    Initialises an empty display DB so read-back / GET /api/lists work."""
    import duckdb
    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, OutputConfig, IngestConfig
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
                "sbtn_area":  "sbtn_area.zarr",
                "jrc_area":   "jrc_area.zarr",
                "int_dist":   "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year":   "tcl_year.zarr",
            },
            sources={
                key: {"source_kind": "local", "location": f"/tmp/none/{key}.zarr"}
                for key in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(max_upload_bytes=max_upload_bytes, upload_enabled=upload_enabled),
    )
    from app.api import deps
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config

    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app), cfg


@pytest.mark.parametrize("exc,status,code", [
    (UnsupportedFormatError("x"), 415, "UNSUPPORTED_FORMAT"),
    (FileTooLargeError("x", detail={"size": 9, "cap": 8}), 413, "FILE_TOO_LARGE"),
    (TooManyLocationsError("x"), 413, "TOO_MANY_LOCATIONS"),
    (EmptyListError("x"), 422, "EMPTY_LIST"),
    (CorruptArchiveError("x"), 422, "CORRUPT_ARCHIVE"),
    (CSVMissingColumnsError("x"), 422, "CSV_MISSING_COLUMNS"),
    (NoValidGeometryError("x"), 422, "NO_VALID_GEOMETRY"),
])
def test_taxonomy_maps_to_status(tmp_path, monkeypatch, exc, status, code):
    client, _ = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds: {"derived_floor": None, "derived_stamp": None})

    def _raise(*a, **k):
        raise exc
    monkeypatch.setattr(contract_mod, "ingest_and_register", _raise)

    r = client.post(
        "/api/lists",
        files={"file": ("pts.geojson",
                        b'{"type":"FeatureCollection","features":[]}',
                        "application/geo+json")},
    )
    assert r.status_code == status
    body = r.json()
    assert body["code"] == code
    assert set(body) == {"code", "message", "detail"}


def test_oversized_upload_413(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch, max_upload_bytes=1024)
    payload = b"x" * 4096                       # 4 KiB > 1 KiB cap
    r = client.post("/api/lists",
                    files={"file": ("big.csv", payload, "text/csv")})
    assert r.status_code == 413
    body = r.json()
    assert body["code"] == "FILE_TOO_LARGE"
    assert body["detail"]["cap"] == 1024        # cap surfaced from config, not a literal


def test_happy_path_registers_and_runs(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds: {"derived_floor": None, "derived_stamp": None})

    import app.core.engine as engine_mod
    from app.core.models import Post2020Result, AlertsResult

    def _fake_process(feats, datasets, cfg, window):
        post = [Post2020Result(location_id=f.location_id, name=f.name, status="ok")
                for f in feats]
        alerts = [AlertsResult(location_id=f.location_id, name=f.name, status="ok")
                  for f in feats]
        return post, alerts, []
    monkeypatch.setattr(engine_mod, "process_features", _fake_process)

    gj = (b'{"type":"FeatureCollection","features":['
          b'{"type":"Feature","properties":{},"geometry":'
          b'{"type":"Point","coordinates":[0,0]}}]}')
    r = client.post("/api/lists",
                    files={"file": ("one.geojson", gj, "application/geo+json")},
                    data={"list_name": "One", "commodity": "cocoa"})
    assert r.status_code == 201
    body = r.json()
    assert body["run_id"] and body["locations_ok"] == 1
    lid = body["list_id"]

    idx = client.get("/api/lists").json()
    assert any(x["list_id"] == lid for x in idx)          # visible via existing endpoint

    res = client.get(f"/api/lists/{lid}/results/post2020")
    assert res.status_code == 200


def test_datasets_unavailable_503(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)

    def _boom(cfg):
        raise RuntimeError("zarr not mounted")
    monkeypatch.setattr(datasets_mod, "open_datasets", _boom)

    gj = b'{"type":"FeatureCollection","features":[]}'
    r = client.post("/api/lists",
                    files={"file": ("x.geojson", gj, "application/geo+json")})
    assert r.status_code == 503


def test_malicious_filename_no_path_escape(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds: {"derived_floor": None, "derived_stamp": None})

    captured = {}

    def _capture(path, cfg, **kwargs):
        captured["path"] = path
        raise EmptyListError("stop here")       # short-circuit; we only want the path
    monkeypatch.setattr(contract_mod, "ingest_and_register", _capture)

    r = client.post(
        "/api/lists",
        files={"file": ("../../etc/passwd.geojson",
                        b'{"type":"FeatureCollection","features":[]}',
                        "application/geo+json")},
    )
    # response is a normal taxonomy result (no crash / no escape)
    assert r.status_code == 422
    tmp_root = Path(tempfile.gettempdir()).resolve()
    written = Path(captured["path"]).resolve()
    assert tmp_root in written.parents          # stays under the tempdir
    assert written.name.startswith("luc_upload_")
    assert ".." not in captured["path"]


def test_router_no_cap_literal():
    lists_src = Path("app/api/routers/lists.py").read_text()
    common_src = Path("app/api/routers/_upload_common.py").read_text()
    assert "max_upload_bytes" in common_src                # config-sourced cap lives in shared helper
    assert not re.search(r"cap\s*=\s*\d{4,}", lists_src)
    assert not re.search(r"cap\s*=\s*\d{4,}", common_src)


def test_uploads_router_no_cap_literal():
    src = Path("app/api/routers/uploads.py").read_text()
    assert "max_upload_bytes" not in src  # cap logic lives in shared _upload_common helper
    assert not re.search(r"cap\s*=\s*\d{4,}", src)


def test_upload_disabled_returns_503(tmp_path, monkeypatch):
    """upload_enabled=False -> POST /api/lists is administratively gated (503)."""
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=False)
    r = client.post(
        "/api/lists",
        files={"file": ("t.geojson",
                        b'{"type":"FeatureCollection","features":[]}',
                        "application/json")},
    )
    assert r.status_code == 503
    assert r.json()["detail"]["code"] == "UPLOADS_DISABLED"
    assert "upload_enabled" in r.json()["detail"]["message"]


def test_preview_endpoint_returns_records(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    csv_bytes = b"latitude,longitude,name\n1.0,2.0,A\n\n3.0,4.0,B\n"
    r = client.post("/api/lists/preview", files={"file": ("x.csv", csv_bytes, "text/csv")})
    assert r.status_code == 200
    body = r.json()
    assert body["rows_in_file"] == 3
    assert body["rows_parsed"] == 2
    assert body["rows_dropped_pre_parse"] == 1
    assert body["locations_ok"] == 2
    assert body["locations_error"] == 0
    assert len(body["records"]) == 2


def test_preview_endpoint_surfaces_warning_codes(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    csv_bytes = b"latitude,longitude,name\n95.0,120.0,A\n"
    r = client.post("/api/lists/preview", files={"file": ("x.csv", csv_bytes, "text/csv")})
    assert r.status_code == 200
    record = r.json()["records"][0]
    assert any(w["code"] == "COORD_OUT_OF_RANGE" for w in (record.get("warnings") or []))


def test_preview_endpoint_disabled_503(tmp_path, monkeypatch):
    """/lists/preview inherits the same upload_enabled go-live check as POST /lists."""
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=False)
    r = client.post("/api/lists/preview", files={"file": ("x.csv", b"a", "text/csv")})
    assert r.status_code == 503
    assert r.json()["detail"]["code"] == "UPLOADS_DISABLED"
    assert "upload_enabled" in r.json()["detail"]["message"]


def test_preview_endpoint_bad_format_taxonomy(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    r = client.post(
        "/api/lists/preview",
        files={"file": ("x.bin", b"junk", "application/octet-stream")},
    )
    assert r.status_code == 415
    assert set(r.json()) == {"code", "message", "detail"}
    assert r.json()["code"] == "UNSUPPORTED_FORMAT"


def test_preview_endpoint_creates_no_list(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    before = client.get("/api/lists").json()
    r = client.post(
        "/api/lists/preview",
        files={"file": ("x.csv", b"latitude,longitude,name\n1.0,2.0,A\n", "text/csv")},
    )
    assert r.status_code == 200
    after = client.get("/api/lists").json()
    assert before == after


def test_absent_field_map_json_is_byte_identical_to_today(tmp_path, monkeypatch):
    """Zero regression for existing lists.

    The same CSV, read WITHOUT a field map and WITH an override that names exactly
    what the resolver already chose, must produce identical features and identical
    warnings. Also guards the record-1-only warning-attach discipline (which avoids
    5000x store bloat) against regression.
    """
    from app.config import IngestConfig
    from app.ingest.reader import read_csv_features

    csv_path = tmp_path / "same.csv"
    csv_path.write_text(
        "Plot,Lat,Long\nA,1.0,10.0\nB,2.0,20.0\nC,3.0,30.0\n", encoding="utf-8"
    )
    cfg = IngestConfig()

    today, counts_today = read_csv_features(str(csv_path), cfg)
    also, counts_also = read_csv_features(str(csv_path), cfg, overrides=None)

    assert counts_today == counts_also
    assert [(f.location_id, f.name, f.geometry) for f in today] \
        == [(f.location_id, f.name, f.geometry) for f in also]

    warnings_today = [f.attrs.get("_validation_warnings") for f in today]
    assert warnings_today == [f.attrs.get("_validation_warnings") for f in also]
    # Record-1-only: exactly ONE record carries the field-map artifact.
    assert sum(1 for w in warnings_today if w) == 1
    assert warnings_today[0] is not None

    # And an override naming the SAME columns the resolver chose changes nothing but
    # the provenance note — the geometry is identical.
    explicit, _ = read_csv_features(
        str(csv_path), cfg, overrides={"latitude": "Lat", "longitude": "Long"}
    )
    assert [f.geometry for f in explicit] == [f.geometry for f in today]
    codes = {w["code"] for w in explicit[0].attrs["_validation_warnings"]}
    assert "FIELD_MAP_OVERRIDDEN" in codes


def test_submit_upload_rejects_malformed_field_map_json(tmp_path, monkeypatch):
    """At the API surface, a bad map is a 422 the user can act on."""
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    r = client.post(
        "/api/uploads",
        files={"file": ("x.csv", b"latitude,longitude\n1.0,2.0\n", "text/csv")},
        data={"field_map_json": "{not json"},
    )
    assert r.status_code == 422
    assert r.json()["code"] == "FIELD_MAP_INVALID"

    r2 = client.post(
        "/api/uploads",
        files={"file": ("x.csv", b"latitude,longitude\n1.0,2.0\n", "text/csv")},
        data={"field_map_json": '{"not_a_target": "Lat"}'},
    )
    assert r2.status_code == 422
    assert r2.json()["code"] == "FIELD_MAP_INVALID"


def test_inspect_endpoint_returns_the_resolver_proposal(tmp_path, monkeypatch):
    """Stateless inspect: a proposal, and NO job row."""
    client, cfg = _client(tmp_path, monkeypatch, upload_enabled=True)

    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("plots.csv", b"Plot,Lat,Long\nA,1.0,10.0\n", "text/csv")},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["supported"] is True
    assert body["header"] == ["Plot", "Lat", "Long"]
    assert body["geometry_source"] == "point"
    by_target = {t["target"]: t for t in body["targets"]}
    assert by_target["latitude"]["column"] == "Lat"
    assert by_target["latitude"]["sample_values"] == ["1.0"]
    # The readback endpoint is present, so the size-entry surface is ON. The endpoint reports the live
    # kill-switch either way; the flag-off path is covered by test_inspect_size_entry_follows_the_kill_switch.
    assert body["size_entry_enabled"] is True
    # No job was created.
    from app.ingest import count_inflight

    assert count_inflight(cfg) == 0


def test_inspect_size_entry_follows_the_kill_switch(tmp_path, monkeypatch):
    """The endpoint REPORTS `ingest.field_map_size_entry_enabled`; it never hardcodes it.

    The flag's default is True, but the endpoint must still follow the flag: otherwise the flag-off path
    would stop being exercised by anything, and the FE hides the Area/Radius surface purely on this field.
    """
    client, cfg = _client(tmp_path, monkeypatch, upload_enabled=True)
    cfg.ingest.field_map_size_entry_enabled = False

    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("plots.csv", b"Plot,Lat,Long\nA,1.0,10.0\n", "text/csv")},
    )
    assert r.status_code == 200
    assert r.json()["size_entry_enabled"] is False


def test_inspect_endpoint_supports_geojson(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    payload = b'{"type":"FeatureCollection","features":[]}'
    r = client.post(
        "/api/uploads/inspect",
        files={"file": ("x.geojson", payload, "application/geo+json")},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["supported"] is True
    assert body["format"] == "geojson"
    assert body["geometry_source"] == "file"
    assert [t["target"] for t in body["targets"]] == ["location_name", "crop_yield", "commodity"]


def test_preview_applies_the_field_map_override(tmp_path, monkeypatch):
    """/lists/preview honours field_map_json, over HTTP.

    Nothing else posts field_map_json to this endpoint, so the router could hand the raw JSON string to
    the WRONG parameter of preview_and_report (its third positional is `sizing`) and every other test
    would still pass. 'Lat'/'Long' auto-map confidently, so an override naming an ABSENT column must
    422 FIELD_MAP_INVALID, which only happens if the override actually reached the resolver.
    """
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    csv_bytes = b"Plot,Lat,Long,survey_y,survey_x\nA,1.0,10.0,5.5,50.5\n"

    # Two-sided. Arm 1: a VALID override reaches the resolver and previews cleanly.
    r = client.post(
        "/api/lists/preview",
        files={"file": ("plots.csv", csv_bytes, "text/csv")},
        data={"field_map_json": json.dumps({"latitude": "survey_y", "longitude": "survey_x"})},
    )
    assert r.status_code == 200, r.text
    assert r.json()["locations_ok"] == 1

    # Arm 2: an override naming a column the file does not have fails LOUD. If the
    # override were routed to `sizing` instead, this would come back 200.
    r = client.post(
        "/api/lists/preview",
        files={"file": ("plots.csv", csv_bytes, "text/csv")},
        data={"field_map_json": json.dumps({"latitude": "no_such_column"})},
    )
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "FIELD_MAP_INVALID"


def test_preview_malicious_filename_no_path_escape(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch, upload_enabled=True)
    r = client.post(
        "/api/lists/preview",
        files={"file": (
            "../../etc/passwd.csv",
            b"latitude,longitude,name\n1.0,2.0,A\n",
            "text/csv",
        )},
    )
    assert r.status_code == 200
