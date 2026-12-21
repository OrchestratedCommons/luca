# SPDX-License-Identifier: Apache-2.0
"""A new list under applied Latest (manifest) reads WRI's list once, uses its editions for the run, applies the
local-copy rule and advances Settings only after the job insert; every other setup keeps BC-6 and makes no read.
The fake S3 bucket and fixture are the shared WRI list-check environment; nothing here reaches AWS.
"""

from __future__ import annotations

import json
import os
import tempfile
import time
import urllib.parse
from pathlib import Path

import duckdb
import pytest

from app.core import datasets, profiles, sourceconfig, upstream, versions
from app.ingest import jobstore, rerun
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - `env` is a fixture pytest must see
    BUCKET,
    NEW_REL,
    OLD_REL,
    env,
)

pytestmark = pytest.mark.register

OLD_STAMP = "2026-11-01T00:00:00Z"
NEW_STAMP = "2026-12-01T00:00:00Z"
NAMES = {
    "pixel_area": "pixel_area_zarr",
    "sbtn_area": "sbtn_area_zarr",
    "jrc_area": "jrc_area_zarr",
    "int_dist": "int_dist_zarr",
    "tcl_drivers": "tcl_drivers_zarr",
    "tcl_year": "tcl_zarr",
}
LOCAL_MAIN = ["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"]


def _geojson(n: int = 2) -> bytes:
    feats = []
    for i in range(n):
        x0 = 4 + 5 * i
        ring = [[x0, 4], [x0 + 3, 4], [x0 + 3, 7], [x0, 7], [x0, 4]]
        feats.append({"type": "Feature", "properties": {"Location_Name": f"Plot {i + 1}"},
                      "geometry": {"type": "Polygon", "coordinates": [ring]}})
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


def _upload_files():
    return {"file": ("p.geojson", _geojson(2), "application/geo+json")}


def _wait(client, job_id: str, terminal=("done", "error", "awaiting_commit"), timeout_s=60.0) -> dict:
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


def _set_source(cfg, cfg_key: str, kind: str, location: str) -> None:
    sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
        {"source_kind": kind, "location": location,
         **({"requester_pays": True} if kind == "s3" else {})}))


def _manifest_all(env, *, int_rel: str = OLD_REL, int_stamp: str = OLD_STAMP,
                  local_keys: list[str] | None = None, local_hashes: bool = False,
                  overrides: dict[str, dict] | None = None) -> None:
    local_keys = local_keys or []
    overrides = overrides or {}
    zarrs = []
    for key, name in NAMES.items():
        if key == "int_dist":
            entry = {"name": name, "location": f"s3://{BUCKET}/{int_rel}",
                     "updatetime": int_stamp, "hash": f"h-int-{int_rel}"}
        else:
            entry = {"name": name, "location": f"s3://{BUCKET}/zarrs/{name}.zarr",
                     "updatetime": OLD_STAMP, "hash": f"h-{name}"}
        if local_hashes and key in local_keys:
            entry["hash"] = _fingerprint(env, key)
        if name in overrides:
            entry.update(overrides[name])
        zarrs.append(entry)
    (env["bucket"] / "post2020-manifest.json").write_text(
        json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


def _fingerprint(env, key: str) -> str | None:
    return versions.scan_folder(Path(env["root"]) / f"{key}.zarr")["local_fingerprint"]


def _adopt_local(env, keys: list[str]) -> None:
    for key in keys:
        versions.adopt(env["cfg"], key, str(Path(env["root"]) / f"{key}.zarr"), link=False)
    versions.wait_for_scans()


def _read_list(env) -> dict:
    env["server"].requests.clear()
    snap = upstream.read_manifest(env["cfg"])
    env["server"].requests.clear()
    return snap


def _apply_latest(env) -> None:
    r = env["client"].post("/api/settings/profiles/apply",
                           json={"name": profiles.LATEST, "acknowledge_cost": True})
    assert r.status_code == 200, r.text
    assert profiles.run_profile(env["cfg"])["name"] == profiles.LATEST


def _apply_saved_current(cfg, keys: list[str]) -> None:
    payload = {"kind": profiles.PAYLOAD_KIND, "version": profiles.PAYLOAD_VERSION, "as_of": None,
               "datasets": {}}
    for key in keys:
        src = sourceconfig.effective_source(cfg, key)
        if src.source_kind == "local":
            row = versions.selected_version(cfg, key, src)
            if row is not None:
                payload["datasets"][key] = {"source_kind": "local", "version": row["version_id"],
                                            "location": None, "region": None}
                continue
        payload["datasets"][key] = {"source_kind": src.source_kind, "version": None,
                                    "location": src.location, "region": None}
    profiles.save(cfg, "saved-setup", payload)
    profiles.apply(cfg, "saved-setup", acknowledge_cost=True)


def _prepare_latest(env) -> None:
    cfg = env["cfg"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    _adopt_local(env, LOCAL_MAIN)
    _manifest_all(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    _read_list(env)
    _apply_latest(env)


def _manifest_requests(server) -> list[dict]:
    return [r for r in server.requests
            if r.get("method") == "GET" and "post2020-manifest.json" in urllib.parse.unquote(r["path"])]


def _settings_bytes(cfg) -> dict[str, bytes | None]:
    paths = {
        "store": Path(cfg.datasets.source_store_path),
        "following": upstream.following_path(cfg),
        "profiles": profiles.store_path(cfg),
        "snapshot": upstream.snapshot_path(cfg),
    }
    return {name: (path.read_bytes() if path.exists() else None) for name, path in paths.items()}


def _move_bytes(cfg) -> dict[str, bytes | None]:
    state = _settings_bytes(cfg)
    return {k: state[k] for k in ("store", "following", "profiles")}


def _upload_temps() -> set[str]:
    return set(Path(tempfile.gettempdir()).glob("luc_upload_*"))


def _job_count(cfg) -> int:
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return 0
    with jobstore.ro(cfg) as con:
        return int(con.execute("SELECT COUNT(*) FROM upload_jobs").fetchone()[0])


def _raw_record(cfg, list_id: str) -> dict:
    con = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        raw = con.execute("SELECT dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()[0]
    finally:
        con.close()
    return json.loads(raw)


def _submit_and_commit(client, data: dict | None = None) -> dict:
    body = {"list_name": "Plots", "commodity": "soy", **(data or {})}
    r = client.post("/api/uploads", files=_upload_files(), data=body)
    assert r.status_code == 202, r.text
    started = r.json()
    st = _wait(client, started["job_id"])
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{started['job_id']}/commit").status_code == 201
    return started


# ── T8: a new list under Latest reads once, records origin latest, and advances ───────────────────────────────
def test_t8_new_list_under_latest_reads_once_with_origin_latest(env):
    cfg, client = env["cfg"], env["client"]
    _prepare_latest(env)
    _manifest_all(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    env["server"].requests.clear()

    started = _submit_and_commit(client, {"acknowledge_cost": "true"})
    assert len(_manifest_requests(env["server"])) == 1
    check = started["list_check"]
    assert check["ok"] is True and check["origin"] == "latest"
    used = {d["dataset"]: d for d in _lists(client)[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert profiles.active_state(cfg) == "applied"


def test_t8_refused_without_acknowledgement_makes_zero_reads_no_job_and_no_temp(env):
    client = env["client"]
    _prepare_latest(env)
    _manifest_all(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    env["server"].requests.clear()
    jobs_before, temps_before = _job_count(env["cfg"]), _upload_temps()

    for data in ({}, {"acknowledge_cost": "false"}):
        r = client.post("/api/uploads", files=_upload_files(),
                        data={"list_name": "Plots", "commodity": "soy", **data})
        assert r.status_code == 409, r.text
        detail = r.json()["detail"]
        assert detail["code"] == rerun.COST_NOT_ACKNOWLEDGED
        assert detail["message"] == (
            "This run reads from WRI online, billed to your AWS account: acknowledge the cost to start it.")
    assert _manifest_requests(env["server"]) == []
    assert _job_count(env["cfg"]) == jobs_before
    assert _upload_temps() == temps_before


def test_t8_use_list_from_after_failed_read_ok_false_origin_latest_and_no_advance(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _prepare_latest(env)
    previous = upstream.load_snapshot(cfg)
    (bucket / "post2020-manifest.json").unlink()
    jobs_before, temps_before = _job_count(cfg), _upload_temps()
    before = _move_bytes(cfg)

    r = client.post("/api/uploads", files=_upload_files(),
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true"})
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == rerun.LIST_CHECK_FAILED
    assert _job_count(cfg) == jobs_before and _upload_temps() == temps_before

    started = _submit_and_commit(client, {"acknowledge_cost": "true",
                                          "use_list_from": previous["read_at"]})
    check = started["list_check"]
    assert check["ok"] is False and check["origin"] == "latest"
    assert check["used_list_from"] == previous["read_at"]
    assert _move_bytes(cfg) == before


def test_t8_saved_setup_makes_zero_reads_and_moves_no_settings(env):
    cfg, client = env["cfg"], env["client"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    _read_list(env)
    _apply_saved_current(cfg, list(datasets.dataset_keys(ef=False)))
    _manifest_all(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    before = _settings_bytes(cfg)
    env["server"].requests.clear()

    started = _submit_and_commit(client)
    assert _manifest_requests(env["server"]) == []
    assert started.get("list_check") is None
    assert "list_check" not in _lists(client)[started["list_id"]]["data_used"]
    assert _settings_bytes(cfg) == before


# ── T8b: copy rule on the new-list path ─────────────────────────────────────────────────────────────────────
def test_t8b_old_local_copy_reads_the_newer_s3_location_and_store_stays_byte_equal(env):
    cfg, client = env["cfg"], env["client"]
    keys = list(datasets.dataset_keys(ef=False))
    cfg.datasets.upstream.cadence = {k: "static" for k in keys}
    _adopt_local(env, keys)
    _manifest_all(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=keys, local_hashes=True)
    _read_list(env)
    _apply_latest(env)
    assert sourceconfig.effective_source(cfg, "int_dist").source_kind == "local"
    _manifest_all(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=keys, local_hashes=True,
                  overrides={"int_dist_zarr": {"location": f"s3://{BUCKET}/{NEW_REL}", "hash": "h-int-new",
                                               "updatetime": NEW_STAMP}})
    store_before = Path(cfg.datasets.source_store_path).read_bytes()
    env["server"].requests.clear()

    started = _submit_and_commit(client, {"acknowledge_cost": "true"})
    assert len(_manifest_requests(env["server"])) == 1
    record = _raw_record(cfg, started["list_id"])
    assert record["int_dist"]["location_origin"] == "run"
    assert record["int_dist"]["uri"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    assert sourceconfig.effective_source(cfg, "int_dist").source_kind == "local"


# ── T8c: readiness will_read_list predicts the acknowledgement refusal across setups/modes/analyses ──────────
def _configure_sources(env, *, setup: str, source_mode: str, analyses_ef: bool) -> None:
    cfg = env["cfg"]
    main = list(datasets.dataset_keys(ef=False))
    if setup == "latest":
        if source_mode == "s3-only":
            cfg.datasets.upstream.cadence = {k: "monthly" for k in main}
            _manifest_all(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=[], local_hashes=False)
            _read_list(env)
        elif source_mode == "all-local":
            cfg.datasets.upstream.cadence = {k: "static" for k in main}
            _adopt_local(env, main)
            _manifest_all(env, local_keys=main, local_hashes=True)
            _read_list(env)
        else:
            local_keys = [k for k in main if k != "int_dist"]
            _adopt_local(env, local_keys)
            _manifest_all(env, int_rel=OLD_REL, int_stamp=OLD_STAMP,
                          local_keys=local_keys, local_hashes=True)
            _read_list(env)
        _apply_latest(env)
        if analyses_ef:
            # Latest skips unresolved emissions-factor datasets; configure them without disturbing applied Latest.
            for i, key in enumerate(datasets.dataset_keys(ef=True)):
                if key in main:
                    continue
                folder = Path(env["root"]) / f"{key}.zarr"
                if source_mode in ("all-local",) or (source_mode == "mixed" and i % 2 == 0):
                    folder.mkdir(parents=True, exist_ok=True)
                    _set_source(cfg, key, "local", str(folder))
                else:
                    _set_source(cfg, key, "s3", f"s3://{BUCKET}/virtual/{key}.zarr")
        assert profiles.active_state(cfg) == "applied"
        return

    keys = main
    for i, key in enumerate(keys):
        folder = Path(env["root"]) / f"{key}.zarr"
        if source_mode == "all-local" or (source_mode == "mixed" and i % 2 == 0):
            folder.mkdir(parents=True, exist_ok=True)
            _set_source(cfg, key, "local", str(folder))
        else:
            _set_source(cfg, key, "s3", f"s3://{BUCKET}/virtual/{key}.zarr")
    _apply_saved_current(cfg, keys)


@pytest.mark.parametrize("setup", ["latest", "saved"])
@pytest.mark.parametrize("source_mode", ["all-local", "s3-only", "mixed"])
@pytest.mark.parametrize("analyses_ef", [False, True])
def test_t8c_readiness_will_read_list_equals_acknowledgement_refusal(env, monkeypatch, setup,
                                                                       source_mode, analyses_ef):
    import app.ingest as ingest_mod

    cfg, client = env["cfg"], env["client"]
    _configure_sources(env, setup=setup, source_mode=source_mode, analyses_ef=analyses_ef)

    def _cleanup_worker(tmp_path, *args, **kwargs):
        try:
            os.remove(tmp_path)
        except OSError:
            pass

    monkeypatch.setattr(ingest_mod, "run_upload_job", _cleanup_worker)
    env["server"].requests.clear()
    ready = client.get("/api/uploads/readiness").json()
    assert ready["will_read_list"] is rerun.will_read_list(cfg, switch_to_latest=False)
    assert ("list_check_cost" in ready) is ready["will_read_list"]
    if ready["will_read_list"]:
        assert ready["list_check_cost"] == rerun.list_check_cost(cfg)
    data = {"list_name": "Plots", "commodity": "soy"}
    if analyses_ef:
        data["analyses_ef"] = "true"
    r = client.post("/api/uploads", files=_upload_files(), data=data)
    refused = r.status_code == 409 and r.json()["detail"]["code"] == rerun.COST_NOT_ACKNOWLEDGED
    assert ready["will_read_list"] is refused
    if ready["will_read_list"]:
        assert _manifest_requests(env["server"]) == []
    else:
        assert r.status_code == 202, r.text
        assert _manifest_requests(env["server"]) == []


# ── T8c2: ruling C4: billed new lists under a saved setup keep today's behaviour ───────────────────────────
def test_t8c2_billed_new_list_under_saved_setup_without_acknowledgement_is_accepted(env):
    cfg, client = env["cfg"], env["client"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    _read_list(env)
    _apply_saved_current(cfg, list(datasets.dataset_keys(ef=False)))
    env["server"].requests.clear()
    jobs_before = _job_count(cfg)

    started = _submit_and_commit(client)
    assert _manifest_requests(env["server"]) == []
    assert _job_count(cfg) == jobs_before + 1
    assert started.get("list_check") is None


# ── T8d: advance_latest / run_scoped_config failures leave no job, no worker and no temp file ──────────────
@pytest.mark.parametrize("failing", ["advance_latest", "run_scoped_config"])
def test_t8d_raising_step_after_acceptance_or_before_insert_leaves_no_orphan(env, monkeypatch, failing):
    import app.ingest as ingest_mod

    cfg, client = env["cfg"], env["client"]
    _prepare_latest(env)
    _manifest_all(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    jobs_before, temps_before = _job_count(cfg), _upload_temps()
    started_worker, advance_calls = [], []
    monkeypatch.setattr(ingest_mod, "run_upload_job",
                        lambda tmp_path, *a, **k: started_worker.append(tmp_path))

    def boom(*args, **kwargs):
        raise RuntimeError("injected failure")

    if failing == "advance_latest":
        monkeypatch.setattr(upstream, "advance_latest", boom)
    else:
        monkeypatch.setattr(sourceconfig, "run_scoped_config", boom)
        monkeypatch.setattr(upstream, "advance_latest",
                            lambda *a, **k: advance_calls.append(True) or [])

    with pytest.raises(RuntimeError):
        client.post("/api/uploads", files=_upload_files(),
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true"})
    assert _job_count(cfg) == jobs_before
    assert _upload_temps() == temps_before
    assert started_worker == []
    if failing == "run_scoped_config":
        assert advance_calls == []


# ── T8e: failure after the read and before the insert moves no Settings and creates no job ─────────────────
def test_t8e_failure_after_read_before_insert_moves_no_settings_and_leaves_no_job(env, monkeypatch):
    cfg, client = env["cfg"], env["client"]
    _prepare_latest(env)
    _manifest_all(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=LOCAL_MAIN, local_hashes=True)
    before = _move_bytes(cfg)
    jobs_before, temps_before = _job_count(cfg), _upload_temps()
    env["server"].requests.clear()

    def boom(*args, **kwargs):
        raise RuntimeError("injected failure")

    monkeypatch.setattr(rerun, "_marked_sources", boom)
    with pytest.raises(RuntimeError):
        client.post("/api/uploads", files=_upload_files(),
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true"})
    assert len(_manifest_requests(env["server"])) == 1
    assert _move_bytes(cfg) == before
    assert _job_count(cfg) == jobs_before
    assert _upload_temps() == temps_before


# ── T8f: readiness under a saved setup has no list_check_cost ──────────────────────────────────────────────
def test_t8f_readiness_under_saved_setup_has_no_list_check_cost(env):
    cfg, client = env["cfg"], env["client"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    _read_list(env)
    _apply_saved_current(cfg, list(datasets.dataset_keys(ef=False)))
    ready = client.get("/api/uploads/readiness").json()
    assert ready["will_read_list"] is False
    assert "list_check_cost" not in ready


# ── T8g: failed-read answer has the rerun route's shape, and use_list_from still works ─────────────────────
def test_t8g_failed_read_answers_the_rerun_shape_and_use_list_from_runs(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _prepare_latest(env)
    previous = upstream.load_snapshot(cfg)
    (bucket / "post2020-manifest.json").unlink()
    jobs_before, temps_before = _job_count(cfg), _upload_temps()

    r = client.post("/api/uploads", files=_upload_files(),
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true"})
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail["code"] == rerun.LIST_CHECK_FAILED
    assert detail["used_list_from"] == previous["read_at"]
    assert detail["cause"]
    assert detail["message"]
    assert _job_count(cfg) == jobs_before
    assert _upload_temps() == temps_before

    r = client.post("/api/uploads", files=_upload_files(),
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true",
                          "use_list_from": previous["read_at"]})
    assert r.status_code == 202, r.text
    started = r.json()
    check = started["list_check"]
    assert check["ok"] is False and check["origin"] == "latest"
    assert check["used_list_from"] == previous["read_at"]
    st = _wait(client, started["job_id"])
    assert st["state"] == "awaiting_commit", st
