# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import importlib
import pathlib
import time

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import deps
import app.core.datasets as datasets_mod
from app.api.main import create_app
from app.config import (
    AppConfig,
    AsyncUploadConfig,
    DatasetConfig,
    IngestConfig,
    OutputConfig,
)
from app.core.models import AlertsResult, Post2020Result
from app.ingest import count_inflight, jobstore, validate_and_read
from app.ingest.contract import _parse_dispatch_counted

pytestmark = pytest.mark.register

ROOT = pathlib.Path(__file__).resolve().parents[2]
GS_DUAL = ROOT / "tests" / "fixtures" / "geometry_source" / "GS_dual_source.csv"
GS_DISCRIMINATOR = ROOT / "tests" / "fixtures" / "geometry_source" / "GS_discriminator.csv"
GEOJSON_3857 = ROOT / "tests" / "fixtures" / "source_crs" / "A5_SYN_3857_Points.geojson"


def _lists_module():
    # Some suites intentionally drop app.api modules from sys.modules; always
    # resolve the live router module instance that worker code will consult.
    return importlib.import_module("app.api.routers.lists")


def _client(tmp_path, monkeypatch, **ingest_overrides):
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
            **ingest_overrides,
        ),
    )

    lists_mod = _lists_module()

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


def _patch_datasets(monkeypatch):
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(
        datasets_mod,
        "read_dataset_meta",
        lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None},
    )


def _capture_engine(monkeypatch) -> list:
    import app.core.engine as engine_mod

    seen: list = []

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        seen.extend(feats)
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
    return seen


def _poll(client: TestClient, job_id: str, terminal=("awaiting_commit", "done", "error"), timeout_s=15.0):
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout_s:
        r = client.get(f"/api/uploads/{job_id}")
        assert r.status_code == 200
        last = r.json()
        if last["state"] in terminal:
            if last["state"] == "awaiting_commit" and int(last.get("records_total") or 0) == 0:
                time.sleep(0.02)
                continue
            return last
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for job {job_id}; last={last}")


def _coords_from_feats(feats) -> list[tuple[float, float] | None]:
    out: list[tuple[float, float] | None] = []
    for feat in feats:
        if feat.geometry is None:
            out.append(None)
            continue
        x, y = feat.geometry["coordinates"]
        out.append((float(x), float(y)))
    return out


def _error_rows_preview(body: dict) -> tuple[int, ...]:
    return tuple(r["load_order"] for r in body["records"] if r["status"] == "error")


def _error_rows_upload(body: dict) -> tuple[int, ...]:
    # /api/uploads uses persisted job-record load_order (0-based); normalize to the
    # preview surface (1-based) so parity is asserted on the same carrier.
    return tuple((r["load_order"] + 1) for r in (body.get("records") or []) if r["status"] == "error")


def test_absent_geometry_source_preserves_legacy_behavior(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    seen = _capture_engine(monkeypatch)

    submit = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual"},
    )
    assert submit.status_code == 202, submit.text
    jid = submit.json()["job_id"]

    st = _poll(client, jid, terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st

    job = jobstore.get_job(cfg, jid)
    assert job.geometry_source is None
    assert job.sizing_json is None
    assert job.field_map_json is None
    assert job.source_crs is None
    assert job.list_name == "Dual"

    assert _coords_from_feats(seen) == [(2.0, 2.0), (4.0, 4.0)]


def test_empty_geometry_source_collapses_to_none(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    seen = _capture_engine(monkeypatch)

    offset = 0
    for value in ("", "   "):
        submit = client.post(
            "/api/uploads",
            files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
            data={"list_name": "Dual", "geometry_source": value},
        )
        assert submit.status_code == 202, submit.text
        jid = submit.json()["job_id"]

        st = _poll(client, jid, terminal=("awaiting_commit", "error"))
        assert st["state"] == "awaiting_commit", st

        job = jobstore.get_job(cfg, jid)
        assert job.geometry_source is None

        arm = seen[offset:]
        assert _coords_from_feats(arm) == [(2.0, 2.0), (4.0, 4.0)]
        offset = len(seen)


def test_invalid_geometry_source_is_rejected_at_post_time(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)

    before = count_inflight(cfg)
    resp = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual", "geometry_source": "file"},
    )
    after = count_inflight(cfg)

    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == "FIELD_MAP_INVALID"
    assert body["detail"]["geometry_source"] == "file"
    assert body["detail"]["choices"] == ["point", "wkt"]
    assert after == before


@pytest.mark.parametrize("bad", ["file", "POINT", "Point", "WKT", "true", "false", "geometry", "latlon", "point,wkt"])
def test_geometry_source_rejected_values(tmp_path, monkeypatch, bad):
    client, _cfg = _client(tmp_path, monkeypatch)

    resp = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual", "geometry_source": bad},
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "FIELD_MAP_INVALID"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(" point ", "point"), ("point ", "point"), (" point", "point"), ("\tpoint\n", "point"), (" wkt ", "wkt")],
)
def test_geometry_source_padded_values_are_trimmed_and_persisted(tmp_path, monkeypatch, raw, expected):
    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _capture_engine(monkeypatch)

    submit = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual", "geometry_source": raw},
    )
    assert submit.status_code == 202, submit.text
    jid = submit.json()["job_id"]

    st = _poll(client, jid, terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st

    job = jobstore.get_job(cfg, jid)
    assert job.geometry_source == expected


def test_non_tabular_geometry_source_refusal_is_async(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)

    submit = client.post(
        "/api/uploads",
        files={"file": ("mercator.geojson", GEOJSON_3857.read_bytes(), "application/geo+json")},
        data={"list_name": "Mercator", "geometry_source": "point"},
    )
    assert submit.status_code == 202, submit.text
    jid = submit.json()["job_id"]
    lid = submit.json()["list_id"]

    job = jobstore.get_job(cfg, jid)
    assert job.geometry_source == "point"

    st = _poll(client, jid, terminal=("awaiting_commit", "done", "error"))
    assert st["state"] == "error", st
    assert st["code"] == "FIELD_MAP_INVALID"
    assert st["detail"]["format"] == "geojson"

    assert client.get(f"/api/lists/{lid}/results/post2020").status_code == 404


@pytest.mark.parametrize("fuzzy", [True, False])
def test_point_overrides_wkt_with_fuzzy_on_or_off(tmp_path, monkeypatch, fuzzy):
    client, cfg = _client(tmp_path, monkeypatch, validation_fuzzy_field_map=fuzzy)
    _patch_datasets(monkeypatch)
    seen = _capture_engine(monkeypatch)

    submit = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual", "geometry_source": "point"},
    )
    assert submit.status_code == 202, submit.text
    jid = submit.json()["job_id"]

    st = _poll(client, jid, terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st

    job = jobstore.get_job(cfg, jid)
    assert job.geometry_source == "point"
    assert _coords_from_feats(seen) == [(1.0, 1.0), (3.0, 3.0)]


def test_resume_reads_geometry_source_from_persisted_row(tmp_path, monkeypatch):
    import app.ingest as ingest_mod
    import app.ingest.contract as contract_mod

    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    seen = _capture_engine(monkeypatch)

    # Hold the endpoint-launched worker so we can invoke the restart path explicitly.
    monkeypatch.setattr(ingest_mod, "run_upload_job", lambda *a, **k: None)

    first = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual", "geometry_source": "point"},
    )
    assert first.status_code == 202, first.text
    jid1 = first.json()["job_id"]
    lid1 = first.json()["list_id"]

    job1 = jobstore.get_job(cfg, jid1)
    assert job1.geometry_source == "point"

    contract_mod.run_upload_job(
        job1.tmp_path,
        cfg,
        job_id=jid1,
        list_id=lid1,
        list_name=job1.list_name,
    )

    second = client.post(
        "/api/uploads",
        files={"file": ("dual.csv", GS_DUAL.read_bytes(), "text/csv")},
        data={"list_name": "Dual-Null", "geometry_source": "point"},
    )
    assert second.status_code == 202, second.text
    jid2 = second.json()["job_id"]
    lid2 = second.json()["list_id"]

    con = duckdb.connect(jobstore.jobstore_path(cfg))
    con.execute("UPDATE upload_jobs SET geometry_source = NULL WHERE job_id = ?", [jid2])
    con.close()

    job2 = jobstore.get_job(cfg, jid2)
    contract_mod.run_upload_job(
        job2.tmp_path,
        cfg,
        job_id=jid2,
        list_id=lid2,
        list_name=job2.list_name,
    )

    assert _coords_from_feats(seen[:2]) == [(1.0, 1.0), (3.0, 3.0)]
    assert _coords_from_feats(seen[2:]) == [(2.0, 2.0), (4.0, 4.0)]


def test_wkt_suppresses_point_pair_and_absent_differs(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)

    wkt = client.post(
        "/api/lists/preview",
        files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
        data={"geometry_source": "wkt"},
    )
    assert wkt.status_code == 200, wkt.text
    body_wkt = wkt.json()
    assert (body_wkt["locations_ok"], body_wkt["locations_error"]) == (2, 1)
    assert _error_rows_preview(body_wkt) == (2,)

    absent = client.post(
        "/api/lists/preview",
        files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
    )
    assert absent.status_code == 200, absent.text
    body_absent = absent.json()
    assert (body_absent["locations_ok"], body_absent["locations_error"]) == (3, 0)

    feats = validate_and_read(str(GS_DISCRIMINATOR), cfg, geometry_source="wkt")
    assert _coords_from_feats(feats) == [(2.0, 2.0), None, (4.0, 4.0)]


def test_point_and_wkt_are_distinguished_when_counts_match(tmp_path, monkeypatch):
    client, _cfg = _client(tmp_path, monkeypatch)

    point = client.post(
        "/api/lists/preview",
        files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
        data={"geometry_source": "point"},
    )
    wkt = client.post(
        "/api/lists/preview",
        files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
        data={"geometry_source": "wkt"},
    )

    assert point.status_code == 200 and wkt.status_code == 200
    p = point.json()
    w = wkt.json()

    assert (p["locations_ok"], p["locations_error"]) == (2, 1)
    assert (w["locations_ok"], w["locations_error"]) == (2, 1)
    assert _error_rows_preview(p) == (3,)
    assert _error_rows_preview(w) == (2,)


def test_preview_and_commit_parity_for_geometry_source(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _patch_datasets(monkeypatch)
    _capture_engine(monkeypatch)

    expected: dict[str, tuple[int, int, tuple[int, ...]]] = {}
    for key, raw in (("absent", None), ("point", "point"), ("wkt", "wkt")):
        data = {} if raw is None else {"geometry_source": raw}
        preview = client.post(
            "/api/lists/preview",
            files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
            data=data,
        )
        assert preview.status_code == 200, preview.text
        pb = preview.json()
        expected[key] = (pb["locations_ok"], pb["locations_error"], _error_rows_preview(pb))

        submit = client.post(
            "/api/uploads",
            files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
            data={"list_name": f"{key}-list", **data},
        )
        assert submit.status_code == 202, submit.text

        jid = submit.json()["job_id"]
        st = _poll(client, jid, terminal=("awaiting_commit", "error"))
        assert st["state"] == "awaiting_commit", st

        rows = jobstore.get_records(cfg, jid)
        observed_ok = sum(1 for row in rows if row.status == "ok")
        observed_err = sum(1 for row in rows if row.status == "error")
        observed_rows = tuple((row.load_order + 1) for row in rows if row.status == "error")
        observed = (observed_ok, observed_err, observed_rows)
        assert observed == expected[key]

    assert expected["absent"] == (3, 0, ())
    assert expected["point"] == (2, 1, (3,))
    assert expected["wkt"] == (2, 1, (2,))

    invalid = client.post(
        "/api/lists/preview",
        files={"file": ("discriminator.csv", GS_DISCRIMINATOR.read_bytes(), "text/csv")},
        data={"geometry_source": "file"},
    )
    assert invalid.status_code == 422
    assert invalid.json()["code"] == "FIELD_MAP_INVALID"


def test_jobstore_alignment_includes_geometry_source_in_both_selects(tmp_path, monkeypatch):
    cfg = AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")),
        ingest=IngestConfig(),
    )
    jobstore.init_jobstore(cfg)

    jobstore.create_job(
        cfg,
        job_id="j1",
        list_id="l1",
        list_name="List 1",
        commodity=None,
        tmp_path="/tmp/j1.csv",
        source_crs="EPSG:3857",
        geometry_source="point",
    )
    j1 = jobstore.get_job(cfg, "j1")
    assert j1.source_crs == "EPSG:3857"
    assert j1.geometry_source == "point"
    assert j1.sizing_json is None
    assert j1.field_map_json is None

    jobstore.create_job(
        cfg,
        job_id="j2",
        list_id="l2",
        list_name="List 2",
        commodity=None,
        tmp_path="/tmp/j2.csv",
        source_crs="EPSG:3857",
    )
    j2 = jobstore.get_job(cfg, "j2")
    assert j2.source_crs == "EPSG:3857"
    assert j2.geometry_source is None

    jobstore.create_job(
        cfg,
        job_id="sweep",
        list_id="l3",
        list_name="Sweep",
        commodity=None,
        tmp_path="/tmp/sweep.csv",
        source_crs="EPSG:3857",
        geometry_source="point",
    )
    jobstore.set_state(cfg, "sweep", "awaiting_commit")

    con = duckdb.connect(jobstore.jobstore_path(cfg))
    con.execute("UPDATE upload_jobs SET updated_at = ? WHERE job_id = 'sweep'", ["2000-01-01 00:00:00"])
    con.close()

    captured: list = []
    monkeypatch.setattr(jobstore, "cleanup_job_artifacts", lambda cfg_, job: captured.append(job))

    swept = jobstore.sweep_expired(cfg, ttl_seconds=1)
    assert swept == 1
    assert captured
    assert captured[0].source_crs == "EPSG:3857"
    assert captured[0].geometry_source == "point"


def test_legacy_parse_dispatch_callers_still_work(tmp_path):
    cfg = AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")),
        ingest=IngestConfig(),
    )
    feats, counts = _parse_dispatch_counted("csv", str(GS_DUAL), cfg)
    assert counts.rows_in_file == 2
    assert counts.rows_parsed == 2
    assert len(feats) == 2
