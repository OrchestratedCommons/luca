# SPDX-License-Identifier: Apache-2.0
import json
import threading
import time

import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import AlertsResult, Post2020Result

pytestmark = pytest.mark.register


def _geojson(n: int) -> bytes:
    feats = []
    for i in range(n):
        feats.append(
            {
                "type": "Feature",
                "properties": {"Location_Name": f"L{i+1}"},
                "geometry": {"type": "Point", "coordinates": [i + 1, i + 1]},
            }
        )
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode("utf-8")


def _client(tmp_path, monkeypatch):
    import duckdb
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
            async_upload=AsyncUploadConfig(
                enabled=True,
                progress_flush_ms=0,
                max_concurrent_jobs=1,
                max_inflight_jobs=32,
                job_sweep_interval_s=0,
            ),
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

    import app.ingest.contract as contract_mod

    contract_mod.reset_async_state()
    return TestClient(app), cfg


def _poll(client: TestClient, job_id: str, terminal=("awaiting_commit", "done", "error"), timeout_s=8.0):
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout_s:
        r = client.get(f"/api/uploads/{job_id}")
        assert r.status_code == 200
        body = r.json()
        last = body
        if body["state"] in terminal:
            return body
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for job {job_id}; last={last}")


def _patch_datasets(monkeypatch):
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(
        datasets_mod,
        "read_dataset_meta",
        lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None},
    )


def test_submit_upload_async_disabled_by_config_has_distinct_503_message(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    cfg.ingest.async_upload.enabled = False
    client.app.state.async_uploads_ok = True

    r = client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
    )

    assert r.status_code == 503
    assert r.json().get("detail") == "Async uploads disabled (ingest.async_upload.enabled=false)"


def test_submit_upload_async_init_failure_has_distinct_503_message(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    cfg.ingest.async_upload.enabled = True
    client.app.state.async_uploads_ok = False

    r = client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
    )

    assert r.status_code == 503
    assert r.json().get("detail") == "Async uploads degraded: initialization failed (unexpected state)"


def test_submit_202_then_commit_creates_list(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            post.append(
                Post2020Result(
                    location_id=feat.location_id,
                    name=feat.name,
                    status="ok",
                    geometry_geojson=feat.geometry,
                )
            )
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    submit = client.post(
        "/api/uploads",
        files={"file": ("two.geojson", _geojson(2), "application/geo+json")},
        data={"list_name": "Two"},
    )
    assert submit.status_code == 202
    body = submit.json()
    jid = body["job_id"]
    lid = body["list_id"]

    # A pre-allocated list_id is not readable before the terminal commit.
    pre = client.get(f"/api/lists/{lid}/results/post2020")
    assert pre.status_code == 404

    st = _poll(client, jid, terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit"
    assert st["records_total"] == 2
    assert st["records_processed"] == 2
    assert st["report_ready"] is True
    assert len(st["records"]) == 2

    commit = client.post(f"/api/uploads/{jid}/commit")
    assert commit.status_code == 201
    done = commit.json()
    assert done["list_id"] == lid
    assert done["run_id"]

    post = client.get(f"/api/lists/{lid}/results/post2020")
    assert post.status_code == 200


def test_async_report_surfaces_warnings_via_model_dump_splat(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            post.append(
                Post2020Result(
                    location_id=feat.location_id,
                    name=feat.name,
                    status="ok",
                    geometry_geojson=feat.geometry,
                )
            )
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"Location_Name": "OutOfRange"},
                "geometry": {"type": "Point", "coordinates": [120.0, 95.0]},
            }
        ],
    }
    submit = client.post(
        "/api/uploads",
        files={"file": ("warn.geojson", json.dumps(payload).encode("utf-8"), "application/geo+json")},
        data={"list_name": "Warnings"},
    )
    assert submit.status_code == 202
    jid = submit.json()["job_id"]

    st = _poll(client, jid, terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit"
    assert st["records"] and len(st["records"]) == 1
    assert any(w["code"] == "COORD_OUT_OF_RANGE" for w in (st["records"][0].get("warnings") or []))


def test_cancel_running_job_discards_and_no_list(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod

    entered = threading.Event()
    release = threading.Event()

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            entered.set()
            release.wait(timeout=5)
            post.append(
                Post2020Result(location_id=feat.location_id, name=feat.name, status="ok", geometry_geojson=feat.geometry)
            )
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    submit = client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
    )
    assert submit.status_code == 202
    jid = submit.json()["job_id"]
    lid = submit.json()["list_id"]

    assert entered.wait(timeout=5)
    cancel = client.delete(f"/api/uploads/{jid}")
    assert cancel.status_code == 200
    assert cancel.json()["state"] in ("discarding", "discarded")

    release.set()
    st = _poll(client, jid, terminal=("error",), timeout_s=8.0)
    assert st["state"] == "error"
    assert st["code"] == "DISCARDED"

    assert client.get(f"/api/lists/{lid}/results/post2020").status_code == 404


def test_halt_partial_commit_writes_incomplete_list_and_listmeta_fields(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    import app.core.engine as engine_mod

    two_done = threading.Event()
    release = threading.Event()

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            post.append(
                Post2020Result(location_id=feat.location_id, name=feat.name, status="ok", geometry_geojson=feat.geometry)
            )
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
            if i == 2:
                two_done.set()
                release.wait(timeout=5)
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)

    submit = client.post(
        "/api/uploads",
        files={"file": ("four.geojson", _geojson(4), "application/geo+json")},
    )
    assert submit.status_code == 202
    jid = submit.json()["job_id"]
    lid = submit.json()["list_id"]

    assert two_done.wait(timeout=5)
    halt = client.post(f"/api/uploads/{jid}/halt")
    assert halt.status_code == 202
    release.set()

    st = _poll(client, jid, terminal=("done", "error"), timeout_s=10.0)
    assert st["state"] == "done"
    assert st["list_status"] == "INCOMPLETE"
    assert st["computed"] == 2
    assert st["total"] == 4

    # Read side: list meta includes status/computed/total.
    idx = client.get("/api/lists")
    assert idx.status_code == 200
    row = next(r for r in idx.json() if r["list_id"] == lid)
    assert row["status"] == "INCOMPLETE"
    assert row["computed"] == 2
    assert row["total"] == 4

    data = client.get(f"/api/lists/{lid}/results/post2020").json()
    assert len(data["rows"]) == 2


def test_missing_dataset_store_is_named_not_internal(tmp_path, monkeypatch, caplog):
    """No dataset location configured (the stores do not exist): the job says DATASETS_MISSING and names the
    store, and the server log says why, instead of a bare INTERNAL with nothing logged."""
    import logging

    client, _cfg = _client(tmp_path, monkeypatch)
    # The REAL opener (cfg root /tmp/none holds no stores); only the meta reader would never be reached.
    caplog.set_level(logging.ERROR, logger="app.ingest.contract")
    submit = client.post(
        "/api/uploads",
        files={"file": ("two.geojson", _geojson(2), "application/geo+json")},
        data={"list_name": "Two"},
    )
    assert submit.status_code == 202
    st = _poll(client, submit.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "error"
    assert st["code"] == "DATASETS_MISSING"
    assert st["detail"]["dataset"]
    assert "Settings" in st["message"]
    assert "/tmp/none" not in json.dumps(st)   # the server path stays in the server log
    assert any("not found" in r.getMessage() for r in caplog.records)


def test_source_crs_unreadable_is_named_not_internal(tmp_path, monkeypatch, caplog):
    """An unreadable raster CRS declaration ends the job as SOURCE_CRS_UNREADABLE (2004), naming the dataset."""
    import logging
    from app.core.gridcells import SourceCrsRefused

    client, _cfg = _client(tmp_path, monkeypatch)

    def _bad(cfg):
        raise SourceCrsRefused(
            dataset="tcl_zarr",
            uri="/tmp/none/tcl_year.zarr",
            declared_crs="not a CRS",
            reason="unreadable",
        )

    monkeypatch.setattr(datasets_mod, "open_datasets", _bad)
    caplog.set_level(logging.ERROR, logger="app.ingest.contract")
    submit = client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
        data={"list_name": "Bad CRS"},
    )
    assert submit.status_code == 202
    st = _poll(client, submit.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "error"
    assert st["code"] == "SOURCE_CRS_UNREADABLE"
    assert st["message"].startswith("2004 - ")
    assert "tcl_zarr" in st["message"]
    assert st["detail"]["dataset"] == "tcl_zarr"
    assert st["detail"]["declared_crs"] == "not a CRS"
    logged = " ".join(r.getMessage() for r in caplog.records)
    assert "tcl_zarr" in logged and "/tmp/none/tcl_year.zarr" in logged and "not a CRS" in logged


def test_source_area_crs_is_named_not_internal(tmp_path, monkeypatch):
    """A non-4326 area plane ends the job as SOURCE_AREA_CRS (2005), naming the dataset."""
    from app.core.gridcells import SourceCrsRefused

    client, _cfg = _client(tmp_path, monkeypatch)

    def _bad(cfg):
        raise SourceCrsRefused(
            dataset="pixel_area_zarr",
            uri="/tmp/none/pixel_area.zarr",
            declared_crs="EPSG:3857",
            reason="area",
        )

    monkeypatch.setattr(datasets_mod, "open_datasets", _bad)
    submit = client.post(
        "/api/uploads",
        files={"file": ("one.geojson", _geojson(1), "application/geo+json")},
        data={"list_name": "Area CRS"},
    )
    assert submit.status_code == 202
    st = _poll(client, submit.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "error"
    assert st["code"] == "SOURCE_AREA_CRS"
    assert st["message"].startswith("2005 - ")
    assert "pixel_area_zarr" in st["message"]
    assert st["detail"]["dataset"] == "pixel_area_zarr"


def test_unexpected_upload_failure_is_logged_with_its_traceback(tmp_path, monkeypatch, caplog):
    import logging

    client, _cfg = _client(tmp_path, monkeypatch)

    def _boom(cfg):
        raise RuntimeError("engine exploded")

    monkeypatch.setattr(datasets_mod, "open_datasets", _boom)
    caplog.set_level(logging.ERROR, logger="app.ingest.contract")
    submit = client.post(
        "/api/uploads",
        files={"file": ("two.geojson", _geojson(2), "application/geo+json")},
        data={"list_name": "Two"},
    )
    st = _poll(client, submit.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["code"] == "INTERNAL"
    logged = [r for r in caplog.records if r.exc_info]
    assert logged and "engine exploded" in str(logged[0].exc_info[1])
