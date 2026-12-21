# SPDX-License-Identifier: Apache-2.0
"""API guards for AOI sizing: the size-readback endpoint and the POST /api/uploads sizing fields."""
from __future__ import annotations

import io
import json
import math
import threading
import time

import duckdb
import pytest
from fastapi.testclient import TestClient

pytestmark = pytest.mark.register


@pytest.fixture(autouse=True)
def _drain_upload_workers():
    """Let a POST's background worker finish before the test process exits."""
    yield
    deadline = time.monotonic() + 30
    for thread in threading.enumerate():
        if thread.name.startswith("upload-job-"):
            thread.join(max(0.0, deadline - time.monotonic()))


def _client(tmp_path, *, upload_enabled=True):
    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr", "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr", "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr", "tcl_year": "tcl_year.zarr",
            },
            sources={
                key: {"source_kind": "local", "location": f"/tmp/none/{key}.zarr"}
                for key in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
            },
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(upload_enabled=upload_enabled),
    )
    app = create_app()
    app.dependency_overrides[deps.get_config] = lambda: cfg
    return TestClient(app), cfg


# ── the readback endpoint: the single owner of the size formula, served ───────
def test_size_readback_serves_the_derived_values(tmp_path):
    client, _ = _client(tmp_path)
    r = client.get("/api/geometry/size-readback",
                   params={"size_value": 3.92, "size_unit": "ha",
                           "buffer_value": 0.5, "buffer_unit": "km"})
    assert r.status_code == 200
    body = r.json()
    assert body["radius_m"] == pytest.approx(math.sqrt(3.92 * 10_000 / math.pi))
    assert body["area_ha"] == pytest.approx(3.92)
    assert body["ring_inner_m"] == pytest.approx(body["radius_m"])
    assert body["ring_outer_m"] == pytest.approx(body["radius_m"] + 500.0)
    # Offered vocabulary: radius units are ha and km; the buffer unit is m.
    assert body["size_units"] == ["ha", "km"]
    assert body["buffer_units"] == ["m"]


def test_size_readback_refuses_a_value_with_no_unit(tmp_path):
    """The readback endpoint never guesses a unit either."""
    client, _ = _client(tmp_path)
    r = client.get("/api/geometry/size-readback", params={"size_value": 3.92})
    assert r.status_code == 422
    assert r.json()["code"] == "SIZE_UNIT_REQUIRED"


def test_size_readback_two_millimetre_trap(tmp_path):
    """0.002 km served back as ~2 m, never 0.002 m."""
    client, _ = _client(tmp_path)
    body = client.get("/api/geometry/size-readback",
                      params={"size_value": 0.002, "size_unit": "km"}).json()
    assert 1.9 < body["radius_m"] < 2.1
    assert body["radius_m"] > 0.01


def test_size_readback_rejects_a_non_positive_value(tmp_path):
    client, _ = _client(tmp_path)
    r = client.get("/api/geometry/size-readback",
                   params={"size_value": 0, "size_unit": "ha"})
    assert r.status_code == 422 and r.json()["code"] == "SIZE_VALUE_INVALID"


# ── POST /api/uploads ─────────────────────────────────────────────────────────
_CSV = (
    "Location_Name,latitude,longitude,Area\n"
    "a,5.160624,-75.777979,3.74\n"
    "b,5.158682,-75.780540,2.61\n"
)


def _post(client, **form):
    return client.post(
        "/api/uploads",
        files={"file": ("pts.csv", io.BytesIO(_CSV.encode()), "text/csv")},
        data={"list_name": "s3", **form},
    )


def test_upload_size_without_unit_is_422(tmp_path):
    """AC-6 (API arm): a size value with no unit is refused at POST time, not silently
    defaulted and not deferred to the background worker where the user cannot see it."""
    client, _ = _client(tmp_path)
    r = _post(client, size_source="column", size_column="Area")
    assert r.status_code == 422
    assert r.json()["code"] == "SIZE_UNIT_REQUIRED"


def test_upload_buffer_without_unit_is_422(tmp_path):
    client, _ = _client(tmp_path)
    r = _post(client, size_source="column", size_column="Area", size_unit="ha",
              buffer_enabled="true", buffer_value=0.5)
    assert r.status_code == 422 and r.json()["code"] == "SIZE_UNIT_REQUIRED"


def test_upload_unknown_unit_is_422(tmp_path):
    client, _ = _client(tmp_path)
    r = _post(client, size_source="manual", size_value=3.92, size_unit="acres")
    assert r.status_code == 422 and r.json()["code"] == "SIZE_UNIT_REQUIRED"


# ── Buffer in metres; radius scope unchanged ───────────────────────────────────


def test_upload_size_unit_metres_is_422(tmp_path):
    client, _ = _client(tmp_path)
    r = _post(client, size_source="manual", size_value=3.92, size_unit="m")
    assert r.status_code == 422 and r.json()["code"] == "SIZE_UNIT_REQUIRED"


def test_upload_buffer_unit_metres_is_202_and_persisted_as_metres(tmp_path):
    from app.ingest import jobstore

    client, cfg = _client(tmp_path)
    r = _post(client, size_source="manual", size_value=0.5, size_unit="km",
              buffer_enabled="true", buffer_value=250, buffer_unit="m")
    assert r.status_code == 202, r.text

    job = jobstore.get_job(cfg, r.json()["job_id"])
    stored = json.loads(job.sizing_json)
    assert stored["buffer_value"] == 250
    assert stored["buffer_unit"] == "m"


def test_readback_still_refuses_metres_for_radius_but_accepts_metres_for_buffer(tmp_path):
    client, _ = _client(tmp_path)

    # Radius scope is unchanged.
    r = client.get("/api/geometry/size-readback",
                   params={"size_value": 500, "size_unit": "m"})
    assert r.status_code == 422 and r.json()["code"] == "SIZE_UNIT_REQUIRED"
    assert "radius_m" not in r.json()

    # Buffer accepts metres.
    r = client.get("/api/geometry/size-readback",
                   params={"size_value": 0.5, "size_unit": "km",
                           "buffer_value": 250, "buffer_unit": "m"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ring_inner_m"] == pytest.approx(500.0)
    assert body["ring_outer_m"] == pytest.approx(750.0)


def test_upload_column_source_without_a_column_name_is_422(tmp_path):
    client, _ = _client(tmp_path)
    r = _post(client, size_source="column", size_unit="ha")
    assert r.status_code == 422 and r.json()["code"] == "SIZE_COLUMN_NOT_FOUND"


def test_upload_persists_the_sizing_spec_on_the_job_row(tmp_path):
    """Sizing lives on the persisted job row, not in request scope."""
    from app.ingest import jobstore

    client, cfg = _client(tmp_path)
    r = _post(client, size_source="column", size_column="Area", size_unit="ha",
              buffer_enabled="true", buffer_value=250, buffer_unit="m")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]

    job = jobstore.get_job(cfg, job_id)
    stored = json.loads(job.sizing_json)
    assert stored["size_source"] == "column"
    assert stored["size_column"] == "Area"
    assert stored["size_unit"] == "ha"
    assert stored["buffer_enabled"] is True
    assert stored["buffer_value"] == 250
    assert stored["buffer_unit"] == "m"


def test_legacy_km_sizing_json_round_trips_on_worker_path(tmp_path, monkeypatch):
    """Persisted km rows (accepted though no longer offered) still convert to correct metres on the worker path."""
    import app.core.datasets as datasets_mod
    from app.core import engine as engine_mod
    from app.core.models import AlertsResult, Post2020Result
    from app.ingest import jobstore
    from app.ingest.contract import run_upload_job

    _, cfg = _client(tmp_path)
    cfg.ingest.aoi_units = {"area": ["ha"], "radius": ["km"], "buffer": ["m"]}

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda _cfg: {})
    monkeypatch.setattr(
        datasets_mod,
        "read_dataset_meta",
        lambda _datasets, cfg=None: {"derived_floor": None, "derived_stamp": None},
    )

    captured: dict[str, float | None] = {"buffer_m": None}

    def _fake_process(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        captured["buffer_m"] = feats[0].attrs.get("_aoi_derived", {}).get("buffer_m")
        post = [
            Post2020Result(
                location_id=f.location_id,
                name=f.name,
                status="ok",
                geometry_geojson=f.geometry,
            )
            for f in feats
        ]
        alerts = [AlertsResult(location_id=f.location_id, name=f.name, status="ok") for f in feats]
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake_process)

    src = tmp_path / "legacy.csv"
    src.write_text("Location_Name,latitude,longitude\na,5.160624,-75.777979\n", encoding="utf-8")

    jobstore.init_jobstore(cfg)
    jobstore.create_job(
        cfg,
        job_id="legacy-km",
        list_id="legacy-list",
        list_name="legacy",
        commodity=None,
        tmp_path=str(src),
        sizing_json=json.dumps({
            "size_source": "manual",
            "size_value": 0.5,
            "size_unit": "km",
            "buffer_enabled": True,
            "buffer_value": 0.5,
            "buffer_unit": "km",
        }),
    )

    run_upload_job(
        str(src),
        cfg,
        job_id="legacy-km",
        list_id="legacy-list",
        list_name="legacy",
    )

    job = jobstore.get_job(cfg, "legacy-km")
    assert job.state == "awaiting_commit", f"worker failed: {job.error_code} {job.error_message}"
    assert captured["buffer_m"] == pytest.approx(500.0)


def test_upload_without_sizing_fields_stores_nothing(tmp_path):
    """Absent sizing fields mean size_source="none": nothing is stored, as for lists created without sizing."""
    from app.ingest import jobstore

    client, cfg = _client(tmp_path)
    r = _post(client)
    assert r.status_code == 202, r.text
    job = jobstore.get_job(cfg, r.json()["job_id"])
    assert job.sizing_json is None
