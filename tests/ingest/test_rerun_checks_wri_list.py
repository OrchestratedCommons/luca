# SPDX-License-Identifier: Apache-2.0

"""A billed "Run again with current data" reads WRI's list once, moves the sources that follow it, and records the
check and every move on the run. The S3 bucket is tests/fakes3.py; nothing here reaches AWS.

The old edition is the one the previous list read named. A rerun publishes a newer edition, so the owner's case (no
profile, stored path = the earlier list's edition) moves; a follow-latest profile moves too and stays applied. An
explicit older edition, a path the earlier list did not name, an as-of profile, a folder and a downloaded copy are left
alone. A failed read refuses by name unless the request names the earlier read time, and then records ok=false.
"""

from __future__ import annotations

from app.results import dbconnect  # in-process opens share the app's configuration

import json
import time
import urllib.parse
from datetime import date
from functools import lru_cache
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import profiles, secretstore, sourceconfig, upstream
from tests import fakes3
from tests.fakekeys import aws_access_key_id

pytestmark = pytest.mark.register

BUCKET = "fake-gnw"
KEY_ID, SECRET = aws_access_key_id("rerun-list-check"), "rerun-list-check-secret"
OLD_REL = "zarrs/intdist.date_conf.v20261101.zarr"
NEW_REL = "zarrs/intdist.date_conf.v20261201.zarr"
OTHER_REL = "zarrs/intdist.date_conf.v20260301.zarr"
TCL_REL = "zarrs/tcl.zarr"
N = 32
_DAY = (date(2026, 1, 15) - date(2014, 12, 31)).days
_VARS = {
    "pixel_area": {"band_data": ("float32", 100.0)},
    "sbtn_area": {"band_data": ("float32", 1.0)},
    "jrc_area": {"band_data": ("float32", 1.0)},
    "tcl_year": {"band_data": ("float32", 21.0)},
    "tcl_drivers": {"band_data": ("float32", 1.0)},
    "int_dist": {"alert_date": ("int32", _DAY), "confidence": ("int8", 3)},
}


def _write(path: Path, dvars: dict) -> None:
    x = np.arange(N, dtype="float64") + 0.5
    y = (np.arange(N, dtype="float64") + 0.5)[::-1]
    ds = xr.Dataset({k: (("y", "x"), np.full((N, N), fill, dtype=dt)) for k, (dt, fill) in dvars.items()},
                    coords={"y": y, "x": x})
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.chunk({"y": 8, "x": 8}).to_zarr(str(path), mode="w", consolidated=False)


def _geojson(n: int) -> bytes:
    feats = []
    for i in range(n):
        x0 = 4 + 5 * i
        ring = [[x0, 4], [x0 + 3, 4], [x0 + 3, 7], [x0, 7], [x0, 4]]
        feats.append({"type": "Feature", "properties": {"Location_Name": f"Plot {i + 1}"},
                      "geometry": {"type": "Polygon", "coordinates": [ring]}})
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


def _manifest(bucket: Path, int_rel: str, *, tcl: bool = False) -> None:
    zarrs = [{"name": "int_dist_zarr", "location": f"s3://{BUCKET}/{int_rel}", "updatetime": "2026-11-01T00:00:00Z"}]
    if tcl:
        zarrs.append({"name": "tcl_zarr", "location": f"s3://{BUCKET}/{TCL_REL}", "updatetime": "2026-11-01T00:00:00Z"})
    (bucket / "post2020-manifest.json").write_text(json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


def _set_source(cfg, cfg_key: str, location: str) -> None:
    sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": location, "requester_pays": True}))


def _switch_int_dist(cfg, rel: str) -> None:
    _set_source(cfg, "int_dist", f"s3://{BUCKET}/{rel}")


def _switch_tcl(cfg) -> None:
    _set_source(cfg, "tcl_year", f"s3://{BUCKET}/{TCL_REL}")


def _read_list(env) -> dict:
    env["server"].requests.clear()
    snap = upstream.read_manifest(env["cfg"])
    env["server"].requests.clear()
    return snap


def _wait(client, job_id: str, terminal=("done", "error"), timeout_s=60.0) -> dict:
    t0 = time.time()
    body = None
    while time.time() - t0 < timeout_s:
        body = client.get(f"/api/uploads/{job_id}").json()
        if body["state"] in terminal:
            return body
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish: {body}")


def _lists(client) -> dict:
    r = client.get("/api/lists")
    assert r.status_code == 200, r.text
    return {x["list_id"]: x for x in r.json()}


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    import app.ingest.contract as contract_mod

    bucket = tmp_path / "bucket"
    _write(bucket / OLD_REL, _VARS["int_dist"])
    _write(bucket / NEW_REL, _VARS["int_dist"])
    _write(bucket / OTHER_REL, _VARS["int_dist"])
    _write(bucket / TCL_REL, _VARS["tcl_year"])
    _manifest(bucket, OLD_REL, tcl=True)
    server = fakes3.start_in_thread(bucket, BUCKET)
    root = tmp_path / "datasets"
    for key, dvars in _VARS.items():
        _write(root / f"{key}.zarr", dvars)

    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", "/dev/null")
    monkeypatch.setenv("AWS_CONFIG_FILE", "/dev/null")
    payload = {
        "datasets": {
            "root": str(root),
            "uris": {k: "{root}/" + k + ".zarr" for k in _VARS},
            "storage_options": {"client_kwargs": {"endpoint_url": server.endpoint_url},
                                "config_kwargs": {"s3": {"addressing_style": "path"}}},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
            "upstream": {"manifest_uri": f"s3://{BUCKET}/post2020-manifest.json"},
        },
        "security": {"secret_key_file": str(tmp_path / "secret.key"), "secret_store_dir": str(tmp_path / "secrets.d"),
                     "sts_endpoint_url": server.endpoint_url, "credential_manager_pairs": {}, "probe_timeout_s": 20},
        "output": {"duckdb_path": str(tmp_path / "results.duckdb")},
        "ingest": {"upload_enabled": True,
                   "async_upload": {"enabled": True, "progress_flush_ms": 0, "max_concurrent_jobs": 2,
                                    "max_inflight_jobs": 32, "job_sweep_interval_s": 0}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
        "runtime": {"overlay_path": str(tmp_path / "runtime-overlay.yaml")},
    }
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    secretstore.store_credential("dataset_source_s3", SECRET, KEY_ID, cfg)
    contract_mod.reset_async_state()
    client = TestClient(create_app())
    client.app.dependency_overrides[lists_router.get_config] = loader
    yield {"cfg": cfg, "client": client, "server": server, "tmp": tmp_path, "root": root,
           "loader": loader, "bucket": bucket}
    server.shutdown()


def _original(env, n: int = 2) -> str:
    client = env["client"]
    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(n), "application/geo+json")},
                    data={"list_name": "Plots", "commodity": "soy"})
    assert r.status_code == 202, r.text
    st = _wait(client, r.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{r.json()['job_id']}/commit").status_code == 201
    return r.json()["list_id"]


def _run(client, list_id: str, **body) -> dict:
    r = client.post(f"/api/lists/{list_id}/rerun", json={"acknowledge_cost": True, **body})
    assert r.status_code == 202, r.text
    started = r.json()
    assert _wait(client, started["job_id"])["state"] == "done"
    return started


def _follow_latest_profile(cfg, cfg_key: str = "int_dist") -> None:
    payload = {"kind": profiles.PAYLOAD_KIND, "version": profiles.PAYLOAD_VERSION, "as_of": None,
               "datasets": {cfg_key: {"source_kind": "s3", "version": "latest", "location": None, "region": None}}}
    # a follow-latest entry has no location of its own; the parser accepts a null with version "latest"
    profiles.save(cfg, "follow", payload)
    profiles.apply(cfg, "follow", acknowledge_cost=True)


def _as_of_profile(cfg, cfg_key: str = "int_dist", as_of: str = "2026-12-01") -> None:
    payload = {"kind": profiles.PAYLOAD_KIND, "version": profiles.PAYLOAD_VERSION, "as_of": as_of,
               "datasets": {cfg_key: {"source_kind": "s3", "version": "latest", "location": None, "region": None}}}
    profiles.save(cfg, "asof", payload)
    profiles.apply(cfg, "asof", acknowledge_cost=True)


# ── T1: switch off reads Settings and moves nothing ──────────────────────────────────────────────────────────
def test_a_billed_rerun_without_the_switch_reads_settings_and_moves_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    before = {p: (p.read_bytes() if p.exists() else None) for p in (
        Path(cfg.datasets.source_store_path), upstream.following_path(cfg), upstream.snapshot_path(cfg))}
    env["server"].requests.clear()

    started = _run(client, lid)
    assert "list_check" not in started
    manifest_requests = [r for r in env["server"].requests
                         if "post2020-manifest.json" in urllib.parse.unquote(r["path"])]
    assert manifest_requests == []
    new = _lists(client)[started["list_id"]]
    assert "list_check" not in new["data_used"]
    used = {d["dataset"]: d for d in new["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert {p: (p.read_bytes() if p.exists() else None) for p in before} == before


# ── T2: an applied follow-latest profile no longer moves on a run ───────────────────────────────────────────
def test_an_applied_follow_latest_profile_stays_applied_and_the_rerun_moves_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _follow_latest_profile(cfg)
    assert profiles.active_state(cfg) == "applied"
    _manifest(bucket, NEW_REL, tcl=True)
    before = Path(cfg.datasets.source_store_path).read_bytes()

    started = _run(client, lid)
    assert profiles.active_state(cfg) == "applied"
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


# ── T3: left alone ───────────────────────────────────────────────────────────────────────────────────────────
def _assert_left_alone(env, lid: str, started: dict, expected: str, *, wri_storage: bool = True) -> None:
    assert sourceconfig.effective_source(env["cfg"], "int_dist").location.rstrip("/") == expected
    new = _lists(env["client"])[started["list_id"]]
    assert "list_check" not in started
    assert "list_check" not in new["data_used"]


def test_a_path_the_last_list_did_not_name_is_left_alone(env):
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OTHER_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    _assert_left_alone(env, lid, _run(env["client"], lid), f"s3://{BUCKET}/{OTHER_REL}")


def test_an_explicitly_chosen_older_edition_is_left_alone(env):
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    # An edition the list ever named is not this one: it is the user's explicit older choice, so no read makes it
    # follow (a path that WAS following keeps following across such reads: see the C3a tests).
    _switch_int_dist(cfg, OTHER_REL)
    _read_list(env)                       # the previous list names OLD_REL
    _manifest(bucket, NEW_REL, tcl=True)
    _read_list(env)                       # the last list read now names NEW_REL: OTHER_REL is explicit, not implied
    _assert_left_alone(env, lid, _run(env["client"], lid), f"s3://{BUCKET}/{OTHER_REL}")


def test_an_as_of_profile_is_left_alone(env):
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _as_of_profile(cfg)
    assert profiles.active_state(cfg) == "applied"
    _manifest(bucket, NEW_REL, tcl=True)
    _assert_left_alone(env, lid, _run(env["client"], lid), f"s3://{BUCKET}/{OLD_REL}")


def test_a_user_designated_folder_is_left_alone(env):
    # Covers only "never moved".
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    folder = env["root"] / "int_dist.zarr"
    sourceconfig.persist_source(cfg, "int_dist", sourceconfig.parse_source_config(
        {"source_kind": "local", "location": str(folder)}))
    _switch_tcl(cfg)
    _manifest(bucket, NEW_REL, tcl=True)
    _assert_left_alone(env, lid, _run(env["client"], lid), str(folder), wri_storage=False)


def test_a_downloaded_copy_is_left_alone(env):
    # Covers only "never moved".
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    copy = env["tmp"] / "downloaded-int-dist.zarr"
    _write(copy, _VARS["int_dist"])
    sourceconfig.persist_source(cfg, "int_dist", sourceconfig.parse_source_config(
        {"source_kind": "local", "location": str(copy)}))
    _switch_tcl(cfg)
    _manifest(bucket, NEW_REL, tcl=True)
    _assert_left_alone(env, lid, _run(env["client"], lid), str(copy), wri_storage=False)


# ── T4/T5: a failed read ─────────────────────────────────────────────────────────────────────────────────────
def _job_count(cfg) -> int:
    from app.ingest import jobstore

    with jobstore.ro(cfg) as con:
        return int(con.execute("SELECT COUNT(*) FROM upload_jobs").fetchone()[0])


def test_a_failed_read_refuses_by_name_and_only_the_earlier_list_runs(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    previous = _read_list(env)
    (bucket / "post2020-manifest.json").unlink()
    before_lists, before_jobs = set(_lists(client)), _job_count(cfg)

    for use_list_from in (None, "2020-01-01T00:00:00Z"):
        body = {"acknowledge_cost": True, "switch_to_latest": True}
        if use_list_from is not None:
            body["use_list_from"] = use_list_from
        r = client.post(f"/api/lists/{lid}/rerun", json=body)
        assert r.status_code == 409, r.text
        detail = r.json()["detail"]
        assert detail["code"] == "RERUN_LIST_CHECK_FAILED"
        assert detail["used_list_from"] == previous["read_at"]
        assert detail["cause"]
    assert set(_lists(client)) == before_lists and _job_count(cfg) == before_jobs

    r = client.post(f"/api/lists/{lid}/rerun",
                    json={"acknowledge_cost": True, "switch_to_latest": True,
                          "use_list_from": previous["read_at"]})
    assert r.status_code == 202, r.text
    started = r.json()
    assert _wait(client, started["job_id"])["state"] == "done"
    check = _lists(client)[started["list_id"]]["data_used"]["list_check"]
    assert check["ok"] is False and check["checked_at"] is None
    assert check["cause"] == detail["cause"] and check["used_list_from"] == previous["read_at"]
    assert check["moved"] == []


def test_a_failed_read_with_no_earlier_list_refuses_and_creates_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    (bucket / "post2020-manifest.json").unlink()
    before_lists, before_jobs = set(_lists(client)), _job_count(cfg)
    for body in ({"acknowledge_cost": True, "switch_to_latest": True},
                 {"acknowledge_cost": True, "switch_to_latest": True,
                  "use_list_from": "2026-01-01T00:00:00Z"}):
        r = client.post(f"/api/lists/{lid}/rerun", json=body)
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "RERUN_LIST_CHECK_FAILED"
        assert r.json()["detail"]["used_list_from"] is None
    assert set(_lists(client)) == before_lists and _job_count(cfg) == before_jobs


# ── T6/T7: preview cost and its bound ───────────────────────────────────────────────────────────────────────
def test_the_preview_reads_nothing_and_names_the_last_read_and_upper_bound(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    previous = _read_list(env)
    env["server"].requests.clear()

    r = client.get(f"/api/lists/{lid}/rerun/preview", params={"switch_to_latest": "true"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert env["server"].requests == []
    assert body["list_checked_at"] == previous["read_at"]
    cost = body["list_check_cost"]
    assert cost["requests"] == 1
    assert cost["max_bytes"] == cfg.datasets.upstream.manifest_max_bytes + 1
    assert cost["max_cost_usd"] > 0 and cost["price_label"] == cfg.datasets.cost_model.label


def test_the_stated_cost_bounds_a_real_read(env):
    from app.results import s3cost

    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    body = client.get(f"/api/lists/{lid}/rerun/preview", params={"switch_to_latest": "true"}).json()
    env["server"].requests.clear()
    upstream.read_manifest(cfg)
    reqs = [r for r in env["server"].requests
            if "post2020-manifest.json" in urllib.parse.unquote(r["path"])]
    n_req, n_bytes = len(reqs), sum(r["bytes"] for r in reqs)
    actual = s3cost.cost_usd(cfg.datasets.cost_model, {"GET": n_req}, n_bytes)
    assert n_req <= body["list_check_cost"]["requests"]
    assert n_bytes <= body["list_check_cost"]["max_bytes"]
    assert actual <= body["list_check_cost"]["max_cost_usd"]


# ── T8: all local with the switch reads the list and checks copies; switch off keeps BC-6 ──────────────────
def test_all_local_with_the_switch_reads_the_list_and_checks_copies(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    body = client.get(f"/api/lists/{lid}/rerun/preview",
                      params={"switch_to_latest": "true"}).json()
    assert body["will_read_list"] is True and body["local_may_bill"] is True
    assert body["list_check_cost"]["requests"] >= 1
    env["server"].requests.clear()

    started = _run(client, lid, switch_to_latest=True)
    assert len([r for r in env["server"].requests
                if "post2020-manifest.json" in urllib.parse.unquote(r["path"])]) == 1
    check = _lists(client)[started["list_id"]]["data_used"]["list_check"]
    assert check["ok"] is True and check["origin"] == "switch"


def test_nothing_billed_with_the_switch_off_reads_nothing_and_records_no_check(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    env["server"].requests.clear()

    started = _run(client, lid)
    assert env["server"].requests == []
    assert "list_check" not in started
    new = _lists(client)[started["list_id"]]
    assert "list_check" not in new["data_used"]
