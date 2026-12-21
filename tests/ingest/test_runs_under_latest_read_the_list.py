# SPDX-License-Identifier: Apache-2.0
"""Runs under applied Latest, and with the run-only switch, read WRI's list, check local copies against it and
record the branch that read it; every other setup with the switch off keeps BC-6. The fake S3 bucket and fixture
are the shared WRI list-check environment; nothing here reaches AWS.
"""

from __future__ import annotations

import csv
import io
import json
import time
import urllib.parse
from pathlib import Path

import duckdb
import pytest

from app.api import deps  # noqa: F401 - imported so the app's fixtures share the same configuration
from app.config_datasets import ExtraManifestConfig
from app.core import datasets, profiles, sourceconfig, upstream, versions
from app.ingest import jobstore, rerun
from app.results import vintage
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - `env` is a fixture pytest must see
    BUCKET,
    NEW_REL,
    OLD_REL,
    TCL_REL,
    env,
)

pytestmark = pytest.mark.register

OLD_STAMP = "2026-11-01T00:00:00Z"
NEW_STAMP = "2026-12-01T00:00:00Z"
EF_ENTRIES = {
    "filtered_tcl_year": "filtered_tcl_zarr",
    "emis_co2": "forest_gross_emissions_co2",
    "emis_ch4": "forest_gross_emissions_ch4",
    "emis_n2o": "forest_gross_emissions_n2o",
}
NAMES = {
    "pixel_area": "pixel_area_zarr",
    "sbtn_area": "sbtn_area_zarr",
    "jrc_area": "jrc_area_zarr",
    "int_dist": "int_dist_zarr",
    "tcl_drivers": "tcl_drivers_zarr",
    "tcl_year": "tcl_zarr",
}


def _geojson(n: int = 2) -> bytes:
    feats = []
    for i in range(n):
        x0 = 4 + 5 * i
        ring = [[x0, 4], [x0 + 3, 4], [x0 + 3, 7], [x0, 7], [x0, 4]]
        feats.append({"type": "Feature", "properties": {"Location_Name": f"Plot {i + 1}"},
                      "geometry": {"type": "Polygon", "coordinates": [ring]}})
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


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


def _original(env, n: int = 2) -> str:
    client = env["client"]
    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(n), "application/geo+json")},
                    data={"list_name": "Plots", "commodity": "soy", "acknowledge_cost": "true"})
    assert r.status_code == 202, r.text
    st = _wait(client, r.json()["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{r.json()['job_id']}/commit").status_code == 201
    return r.json()["list_id"]


def _run(client, list_id: str, *, expect: int = 202, **body) -> dict | None:
    r = client.post(f"/api/lists/{list_id}/rerun", json=body)
    assert r.status_code == expect, r.text
    if expect != 202:
        return r.json()
    started = r.json()
    assert _wait(client, started["job_id"])["state"] == "done"
    return started


def _set_source(cfg, cfg_key: str, kind: str, location: str) -> None:
    sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
        {"source_kind": kind, "location": location,
         **({"requester_pays": True} if kind == "s3" else {})}))


def _manifest_requests(server) -> list[dict]:
    return [r for r in server.requests
            if r.get("method") == "GET" and "post2020-manifest.json" in urllib.parse.unquote(r["path"])]


def _read_list(env) -> dict:
    env["server"].requests.clear()
    snap = upstream.read_manifest(env["cfg"])
    env["server"].requests.clear()
    return snap


def _settings_bytes(cfg) -> dict:
    paths = {
        "store": Path(cfg.datasets.source_store_path),
        "following": upstream.following_path(cfg),
        "profiles": profiles.store_path(cfg),
        "snapshot": upstream.snapshot_path(cfg),
    }
    return {name: (path.read_bytes() if path.exists() else None) for name, path in paths.items()}


def _move_only_bytes(cfg) -> dict:
    state = _settings_bytes(cfg)
    return {k: state[k] for k in ("store", "following", "profiles")}


def _job_count(cfg) -> int:
    with jobstore.ro(cfg) as con:
        return int(con.execute("SELECT COUNT(*) FROM upload_jobs").fetchone()[0])


def _fingerprint(env, key: str) -> str | None:
    return versions.scan_folder(Path(env["root"]) / f"{key}.zarr")["local_fingerprint"]


def _adopt_local(env, keys: list[str]) -> None:
    for key in keys:
        versions.adopt(env["cfg"], key, str(Path(env["root"]) / f"{key}.zarr"), link=False)
    versions.wait_for_scans()


def _manifest(env, *, int_rel: str = OLD_REL, int_stamp: str = OLD_STAMP,
              local_keys: list[str] | None = None, local_hashes: bool = False,
              overrides: dict[str, dict] | None = None) -> None:
    local_keys = local_keys or []
    overrides = overrides or {}
    zarrs = []
    for key, name in NAMES.items():
        if key == "int_dist":
            entry = {"name": name, "location": f"s3://{BUCKET}/{int_rel}",
                     "updatetime": int_stamp, "hash": f"h-int-{int_rel}"}
            if local_hashes and key in local_keys:
                entry["hash"] = _fingerprint(env, key)
        else:
            entry = {"name": name, "location": f"s3://{BUCKET}/zarrs/{name}.zarr",
                     "updatetime": OLD_STAMP, "hash": f"h-{name}"}
            if local_hashes and key in local_keys:
                entry["hash"] = _fingerprint(env, key)
        override_key = name if name in overrides else key
        if override_key in overrides:
            entry.update(overrides[override_key])
        zarrs.append(entry)
    (env["bucket"] / "post2020-manifest.json").write_text(
        json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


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


def _prepare_owner_latest(env, *, int_rel: str = OLD_REL, int_stamp: str = OLD_STAMP) -> str:
    """Original list on the old alerts edition, local copies of the static/annual datasets, Latest applied."""
    cfg = env["cfg"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{int_rel}")
    lid = _original(env)
    local_keys = ["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"]
    _adopt_local(env, local_keys)
    _manifest(env, int_rel=int_rel, int_stamp=int_stamp, local_keys=local_keys, local_hashes=True)
    _read_list(env)
    _apply_latest(env)
    return lid


def _prepare_all_local_latest(env) -> str:
    cfg = env["cfg"]
    keys = [k for k in datasets.dataset_keys(ef=False)]
    cfg.datasets.upstream.cadence = {k: "static" for k in keys}
    lid = _original(env)
    _adopt_local(env, keys)
    _manifest(env, local_keys=keys, local_hashes=True)
    _read_list(env)
    _apply_latest(env)
    return lid


def _prepare_ef_config(env) -> None:
    cfg, bucket = env["cfg"], env["bucket"]
    cfg.datasets.upstream.extra_manifests = [
        ExtraManifestConfig(uri=f"s3://{BUCKET}/ghg-manifest.json", entries=dict(EF_ENTRIES))]
    zarrs = []
    for key, name in EF_ENTRIES.items():
        loc = f"s3://{BUCKET}/zarrs/ef/{key}.old.zarr"
        _set_source(cfg, key, "s3", loc)
        zarrs.append({"name": name, "location": loc, "updatetime": OLD_STAMP, "hash": f"h-{key}"})
    (bucket / "ghg-manifest.json").write_text(json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


def _list_record(client, list_id: str) -> dict:
    return _lists(client)[list_id]["data_used"]


def _raw_record(cfg, list_id: str) -> dict:
    con = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        raw = con.execute("SELECT dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()[0]
    finally:
        con.close()
    return json.loads(raw)


# ── T1: the owner's case under applied Latest ───────────────────────────────────────────────────────────────
def test_t1_latest_applied_reads_the_list_and_advances_settings(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _prepare_owner_latest(env)
    saved = upstream.load_snapshot(cfg)
    assert saved["read_at"]
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert len(_manifest_requests(env["server"])) == 1
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    check = _list_record(client, started["list_id"])["list_check"]
    assert check["ok"] is True and check["origin"] == "latest"
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert profiles.active_state(cfg) == "applied"


@pytest.mark.parametrize("switch", [False, True])
def test_t1_switch_flag_under_latest_gives_the_same_editions_and_one_read(env, switch):
    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True, switch_to_latest=switch)
    assert len(_manifest_requests(env["server"])) == 1
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert _list_record(client, started["list_id"])["list_check"]["origin"] == "latest"


# ── T2: BC-6 negative control ───────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("setup", ["none", "saved", "dated", "modified"])
def test_t2_non_latest_setup_with_switch_off_makes_no_read_and_writes_nothing(env, setup):
    cfg, client = env["cfg"], env["client"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    lid = _original(env)
    _read_list(env)
    if setup == "saved":
        _apply_saved_current(cfg, datasets.dataset_keys(ef=False))
    elif setup == "dated":
        payload = {"kind": profiles.PAYLOAD_KIND, "version": profiles.PAYLOAD_VERSION, "as_of": "2026-11-15",
                   "datasets": {"int_dist": {"source_kind": "s3", "version": "latest", "location": None,
                                             "region": None}}}
        profiles.save(cfg, "dated-setup", payload)
        profiles.apply(cfg, "dated-setup", acknowledge_cost=True)
    elif setup == "modified":
        _apply_saved_current(cfg, datasets.dataset_keys(ef=False))
        _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/zarrs/intdist.date_conf.v20260301.zarr")
    assert rerun.run_setup(cfg)["kind"] == ("saved" if setup == "dated" else setup)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP)
    before = _settings_bytes(cfg)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert _manifest_requests(env["server"]) == []
    assert "list_check" not in started
    assert _settings_bytes(cfg) == before


# ── T3: every refusal happens before the read ───────────────────────────────────────────────────────────────
def test_t3_refusals_before_the_read_make_zero_requests_and_move_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    before = _move_only_bytes(cfg)
    env["server"].requests.clear()

    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": False})
    assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.COST_NOT_ACKNOWLEDGED
    assert _manifest_requests(env["server"]) == [] and _move_only_bytes(cfg) == before

    r = client.post(f"/api/lists/{lid}/rerun",
                    json={"acknowledge_cost": True, "mode": "copy", "add_analyses": ["ef"]})
    assert r.status_code in (409, 422)
    assert _manifest_requests(env["server"]) == [] and _move_only_bytes(cfg) == before

    con = duckdb.connect(cfg.output.duckdb_path)
    try:
        con.execute("UPDATE lists SET status = 'INCOMPLETE' WHERE list_id = ?", [lid])
    finally:
        con.close()
    r = client.post(f"/api/lists/{lid}/rerun",
                    json={"acknowledge_cost": True, "mode": "in_place", "add_analyses": ["ef"]})
    assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.LIST_NOT_COMPLETE
    assert _manifest_requests(env["server"]) == [] and _move_only_bytes(cfg) == before

    con = duckdb.connect(cfg.output.duckdb_path)
    try:
        con.execute("DELETE FROM post2020_results WHERE list_id = ?", [lid])
    finally:
        con.close()
    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "RERUN_NO_LOCATIONS"
    assert _manifest_requests(env["server"]) == [] and _move_only_bytes(cfg) == before


# ── T4: read failure ────────────────────────────────────────────────────────────────────────────────────────
def test_t4_read_failure_refuses_and_leaves_settings_byte_equal(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _prepare_owner_latest(env)
    (bucket / "post2020-manifest.json").unlink()
    before = _move_only_bytes(cfg)
    env["server"].requests.clear()

    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.LIST_CHECK_FAILED
    assert len(_manifest_requests(env["server"])) == 1
    assert _move_only_bytes(cfg) == before


# ── T5: earlier-list fallback ───────────────────────────────────────────────────────────────────────────────
def test_t5_earlier_list_fallback_under_latest_runs_saved_editions_with_origin_latest(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _prepare_owner_latest(env)
    previous = upstream.load_snapshot(cfg)
    (bucket / "post2020-manifest.json").unlink()
    before = _move_only_bytes(cfg)
    env["server"].requests.clear()

    for wrong in (None, "2020-01-01T00:00:00Z"):
        body = {"acknowledge_cost": True}
        if wrong:
            body["use_list_from"] = wrong
        r = client.post(f"/api/lists/{lid}/rerun", json=body)
        assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.LIST_CHECK_FAILED
    started = _run(client, lid, acknowledge_cost=True, use_list_from=previous["read_at"])
    check = _list_record(client, started["list_id"])["list_check"]
    assert check["ok"] is False and check["origin"] == "latest"
    assert check["used_list_from"] == previous["read_at"]
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert _move_only_bytes(cfg) == before


def test_t5_earlier_list_fallback_with_switch_on_saved_setup_records_origin_switch(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    lid = _original(env)
    _apply_saved_current(cfg, datasets.dataset_keys(ef=False))
    previous = _read_list(env)
    (bucket / "post2020-manifest.json").unlink()
    before = _settings_bytes(cfg)

    started = _run(client, lid, acknowledge_cost=True, switch_to_latest=True,
                   use_list_from=previous["read_at"])
    assert _settings_bytes(cfg) == before
    check = _list_record(client, started["list_id"])["list_check"]
    assert check["ok"] is False and check["origin"] == "switch"


# ── T6: in-flight isolation ─────────────────────────────────────────────────────────────────────────────────
def test_t6_settings_change_after_acceptance_does_not_alter_the_job_editions(env, monkeypatch):
    import threading

    import app.core.engine as engine_mod

    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    entered, release = threading.Event(), threading.Event()
    real_process = engine_mod.process_features

    def wrapped(feats, datasets_, cfg_, window, progress_cb=None, should_halt=None):
        entered.set()
        assert release.wait(timeout=20)
        return real_process(feats, datasets_, cfg_, window, progress_cb=progress_cb, should_halt=should_halt)

    monkeypatch.setattr(engine_mod, "process_features", wrapped)
    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True})
    assert r.status_code == 202, r.text
    assert entered.wait(timeout=20)
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{OLD_REL}")
    release.set()
    started = r.json()
    assert _wait(client, started["job_id"])["state"] == "done"
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"


# ── T7: preview fields and no requests ──────────────────────────────────────────────────────────────────────
def test_t7_preview_rows_fields_from_key_cost_and_will_read(env):
    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    _read_list(env)                     # saved list now names the new alerts edition
    env["server"].requests.clear()

    body = client.get(f"/api/lists/{lid}/rerun/preview").json()
    assert env["server"].requests == []
    assert body["will_read_list"] is True and body["local_may_bill"] is True
    assert body["list_check_cost"] == rerun.list_check_cost(cfg)
    rows = {r["dataset"]: r for r in body["dataset_rows"]}
    row = rows["int_dist"]
    assert row["last_edition"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert row["last_date"] == "2026-11-01"
    assert row["this_edition"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert row["this_date"] == "2026-12-01"
    assert row["newer"] is True and row["from"] == "s3"
    assert rows["pixel_area"]["from"] == "local"
    for r in body["dataset_rows"]:
        assert "from" in r and "from_" not in r

    off = client.get(f"/api/lists/{lid}/rerun/preview", params={"switch_to_latest": "true"}).json()
    assert env["server"].requests == []
    assert off["will_read_list"] is True and off["list_check_cost"] == rerun.list_check_cost(cfg)
    for r in off["dataset_rows"]:
        assert "from" in r and "from_" not in r

    # Every dataset local: switch on still reads the list and may bill a copy.
    _set_local_all_for_preview(env)
    _apply_saved_current(cfg, datasets.dataset_keys(ef=False))
    all_local = client.get(f"/api/lists/{lid}/rerun/preview",
                           params={"switch_to_latest": "true"}).json()
    assert all_local["will_read_list"] is True and all_local["local_may_bill"] is True
    assert env["server"].requests == []


def _set_local_all_for_preview(env) -> None:
    cfg = env["cfg"]
    for key in datasets.dataset_keys(ef=False):
        folder = Path(env["root"]) / f"{key}.zarr"
        _set_source(cfg, key, "local", str(folder))


# ── T9: hand-changed Latest is modified, never reads by itself ──────────────────────────────────────────────
def test_t9_modified_latest_does_not_read_automatically_but_the_switch_works(env):
    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _set_source(cfg, "int_dist", "s3", f"s3://{BUCKET}/{NEW_REL}")
    assert profiles.active_state(cfg) == "modified"
    _manifest(env, int_rel=OLD_REL, int_stamp=OLD_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    before = _move_only_bytes(cfg)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert _manifest_requests(env["server"]) == [] and "list_check" not in started
    assert _move_only_bytes(cfg) == before
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"

    started = _run(client, lid, acknowledge_cost=True, switch_to_latest=True)
    assert len(_manifest_requests(env["server"])) == 1
    check = _list_record(client, started["list_id"])["list_check"]
    assert check["ok"] is True and check["origin"] == "switch"
    assert _move_only_bytes(cfg) == before


# ── T10/T11: copy rule, old copy moves run-only, current copy stays local ───────────────────────────────────
def test_t10_old_local_copy_reads_the_newer_s3_location_for_this_run_only(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    keys = datasets.dataset_keys(ef=False)
    cfg.datasets.upstream.cadence = {k: "static" for k in keys}
    lid = _original(env)                # created on the local copy, before Latest is applied
    _adopt_local(env, keys)
    _manifest(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=keys, local_hashes=True)
    _read_list(env)
    _apply_latest(env)
    assert sourceconfig.effective_source(cfg, "int_dist").source_kind == "local"
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP, local_keys=keys, local_hashes=True,
              overrides={"int_dist_zarr": {"location": f"s3://{BUCKET}/{NEW_REL}", "hash": "h-int-new"}})
    before = _move_only_bytes(cfg)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert len(_manifest_requests(env["server"])) == 1
    record = _raw_record(cfg, started["list_id"])
    assert record["int_dist"]["location_origin"] == "run"
    assert record["int_dist"]["uri"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert record["int_dist"]["source_kind"] == "s3"
    expected_last_from = record["int_dist"]["source_kind"]
    preview = client.get(f"/api/lists/{started['list_id']}/rerun/preview").json()
    int_row = next(r for r in preview["dataset_rows"] if r["dataset"] == "int_dist")
    assert int_row["last_from"] == expected_last_from
    assert _move_only_bytes(cfg) == before
    assert sourceconfig.effective_source(cfg, "int_dist").source_kind == "local"

    # Same copy rule with the switch on under a saved setup.
    lid2 = _original(env)
    _set_source(cfg, "int_dist", "local", str(Path(env["root"]) / "int_dist.zarr"))
    _apply_saved_current(cfg, keys)
    before2 = _move_only_bytes(cfg)
    started2 = _run(client, lid2, acknowledge_cost=True, switch_to_latest=True)
    used = {d["dataset"]: d for d in _list_record(client, started2["list_id"])["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert _move_only_bytes(cfg) == before2


def test_t11_current_local_copy_stays_local(env):
    cfg, client = env["cfg"], env["client"]
    keys = datasets.dataset_keys(ef=False)
    cfg.datasets.upstream.cadence = {k: "static" for k in keys}
    lid = _original(env)
    _adopt_local(env, keys)
    _manifest(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=keys, local_hashes=True)
    _read_list(env)
    _apply_latest(env)
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert len(_manifest_requests(env["server"])) == 1
    used = {d["dataset"]: d for d in _list_record(client, started["list_id"])["datasets"]}
    assert used["int_dist"]["where"] == "local"
    assert used["int_dist"]["source_kind"] == "local"
    record = _raw_record(cfg, started["list_id"])
    assert record["int_dist"]["uri"] == str((Path(env["root"]) / "int_dist.zarr").resolve())
    assert record["int_dist"]["source_kind"] == "local"
    expected_last_from = record["int_dist"]["source_kind"]
    preview = client.get(f"/api/lists/{started['list_id']}/rerun/preview").json()
    int_row = next(r for r in preview["dataset_rows"] if r["dataset"] == "int_dist")
    assert int_row["last_from"] == expected_last_from


# ── T12/T13: all local under Latest, and consent ────────────────────────────────────────────────────────────
def test_t12_all_local_under_latest_reads_once_and_refuses_on_failure(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _prepare_all_local_latest(env)
    assert all(sourceconfig.effective_source(cfg, k).source_kind == "local"
               for k in datasets.dataset_keys(ef=False))
    env["server"].requests.clear()

    started = _run(client, lid, acknowledge_cost=True)
    assert len(_manifest_requests(env["server"])) == 1
    check = _list_record(client, started["list_id"])["list_check"]
    assert check["ok"] is True and check["origin"] == "latest"

    (bucket / "post2020-manifest.json").unlink()
    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.LIST_CHECK_FAILED


def test_t13_all_local_with_switch_on_requires_acknowledgement_and_reads_nothing(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    assert all(sourceconfig.effective_source(cfg, k).source_kind == "local"
               for k in datasets.dataset_keys(ef=False))
    env["server"].requests.clear()
    r = client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": False, "switch_to_latest": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == rerun.COST_NOT_ACKNOWLEDGED
    assert _manifest_requests(env["server"]) == []


# ── T14: the label is never Latest without a successful read ────────────────────────────────────────────────
def test_t14_profile_label_and_sidecar_never_call_an_unread_run_latest():
    latest = {"name": vintage.LATEST_PROFILE, "state": "applied"}
    not_read = "Latest (manifest) setup, from a saved WRI list (not read when the run started)"
    assert vintage.profile_label(latest) == not_read
    assert vintage.profile_label(latest, list_check={"ok": False}) == not_read
    assert vintage.profile_label(latest, list_check={"ok": True}) == "Latest (manifest)"
    assert vintage.profile_label({"name": vintage.LATEST_PROFILE, "state": "modified"}) == \
        "Latest (manifest) (modified)"
    du = {"profile": latest,
          "datasets": [{"dataset": "pixel_area", "version_id": "v1", "date": "2026-07-08",
                        "date_kind": "manifest_updatetime", "where": "s3", "currency_state": "current",
                        "hash": "h", "location": "s3://b/v1"}]}
    rows = list(csv.reader(io.StringIO(vintage.sidecar_csv(du).decode("utf-8-sig"))))
    assert rows[1][rows[0].index("profile")] == not_read


# ── T15: the saved list is a read record; failure after it moves no Settings ────────────────────────────────
def test_t15_failure_after_the_read_before_acceptance_moves_no_settings_or_job(env, monkeypatch):
    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    before = _move_only_bytes(cfg)
    jobs_before = _job_count(cfg)

    def boom(*args, **kwargs):
        raise RuntimeError("injected failure")

    monkeypatch.setattr(rerun, "_marked_sources", boom)
    with pytest.raises(RuntimeError):
        client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True})
    assert _move_only_bytes(cfg) == before
    assert _job_count(cfg) == jobs_before
    assert jobstore.active_job_for_list(cfg, lid) is None
    assert upstream.load_snapshot(cfg)["read_at"]


# ── T16: one acknowledgement rule ───────────────────────────────────────────────────────────────────────────
def _configure_scenario_sources(env, *, setup: str, source_mode: str, keys: list[str]) -> None:
    cfg = env["cfg"]
    if setup == "latest":
        if source_mode == "s3-only":
            cfg.datasets.upstream.cadence = {k: "monthly" for k in datasets.dataset_keys(ef=False)}
            _manifest(env, int_rel=OLD_REL, int_stamp=OLD_STAMP, local_keys=[], local_hashes=False)
            _read_list(env)
        elif source_mode == "all-local":
            main = datasets.dataset_keys(ef=False)
            cfg.datasets.upstream.cadence = {k: "static" for k in main}
            _adopt_local(env, main)
            _manifest(env, local_keys=main, local_hashes=True)
            _read_list(env)
        else:
            main = datasets.dataset_keys(ef=False)
            local_keys = [k for k in main if k != "int_dist"]
            _adopt_local(env, local_keys)
            _manifest(env, int_rel=OLD_REL, int_stamp=OLD_STAMP,
                      local_keys=local_keys, local_hashes=True)
            _read_list(env)
        _apply_latest(env)
        return
    for i, key in enumerate(keys):
        folder = Path(env["root"]) / f"{key}.zarr"
        if source_mode == "all-local":
            folder.mkdir(parents=True, exist_ok=True)
            _set_source(cfg, key, "local", str(folder))
        elif source_mode == "s3-only":
            _set_source(cfg, key, "s3", f"s3://{BUCKET}/virtual/{key}.zarr")
        else:
            if i % 2 == 0:
                folder.mkdir(parents=True, exist_ok=True)
                _set_source(cfg, key, "local", str(folder))
            else:
                _set_source(cfg, key, "s3", f"s3://{BUCKET}/virtual/{key}.zarr")
    _apply_saved_current(cfg, keys)


def _empty_list_without_locations(env) -> str:
    cfg = env["cfg"]
    lid = _original(env)
    con = duckdb.connect(cfg.output.duckdb_path)
    try:
        con.execute("DELETE FROM post2020_results WHERE list_id = ?", [lid])
    finally:
        con.close()
    return lid


T16_CASES = [
    ("latest", "s3-only", False, "copy", False),
    ("latest", "s3-only", True, "in_place", False),
    ("latest", "mixed", False, "copy", False),
    ("latest", "all-local", False, "in_place", False),
    ("latest", "all-local", True, "copy", False),
    ("saved", "s3-only", True, "copy", False),
    ("saved", "mixed", True, "in_place", False),
    ("saved", "all-local", False, "copy", False),
    ("saved", "s3-only", False, "in_place", False),
    ("latest", "s3-only", False, "in_place", True),
    ("latest", "mixed", True, "in_place", True),
    ("saved", "s3-only", True, "in_place", True),
]


@pytest.mark.parametrize("setup,source_mode,switch,mode,add_ef", T16_CASES)
def test_t16_preview_prediction_matches_start_acknowledgement(env, setup, source_mode,
                                                              switch, mode, add_ef):
    cfg, client = env["cfg"], env["client"]
    lid = _empty_list_without_locations(env)
    if add_ef:
        _prepare_ef_config(env)
        keys = list(EF_ENTRIES) + ["pixel_area"]
    else:
        keys = datasets.dataset_keys(ef=False)
    for key in keys:
        if source_mode == "all-local" and key in EF_ENTRIES:
            (Path(env["root"]) / f"{key}.zarr").mkdir(parents=True, exist_ok=True)
    _configure_scenario_sources(env, setup=setup, source_mode=source_mode, keys=keys)
    if add_ef:
        con = duckdb.connect(cfg.output.duckdb_path)
        try:
            con.execute("UPDATE lists SET status = 'COMPLETE' WHERE list_id = ?", [lid])
        finally:
            con.close()
    env["server"].requests.clear()
    preview = client.get(f"/api/lists/{lid}/rerun/preview",
                         params={"switch_to_latest": str(switch).lower(),
                                 **({"add_analyses": "ef"} if add_ef else {})}).json()
    assert env["server"].requests == []
    predicted = bool(preview["billed"]) or preview["will_read_list"]
    sources = rerun.run_sources(cfg, analyses_ef=False, add_ef=add_ef)
    expected_local = preview["will_read_list"] and any(now and now["kind"] == "local"
                                                       for now in sources.values())
    assert preview["local_may_bill"] is expected_local
    try:
        rerun.start(cfg, lid, acknowledge_cost=False, mode=mode,
                    add_analyses=("ef",) if add_ef else (), switch_to_latest=switch)
        refused_code = None
    except rerun.RerunRefused as exc:
        refused_code = exc.code
    if predicted:
        assert refused_code == rerun.COST_NOT_ACKNOWLEDGED
    else:
        assert refused_code != rerun.COST_NOT_ACKNOWLEDGED


# ── T17: no orphan jobs or seeded copies when a raising step fails ──────────────────────────────────────────
@pytest.mark.parametrize("mode", ["copy", "in_place"])
@pytest.mark.parametrize("failing", ["advance_latest", "run_scoped_config"])
def test_t17_raising_step_leaves_no_job_and_no_seeded_copy_list(env, monkeypatch, mode, failing):
    cfg, client = env["cfg"], env["client"]
    lid = _prepare_owner_latest(env)
    _manifest(env, int_rel=NEW_REL, int_stamp=NEW_STAMP,
              local_keys=["pixel_area", "sbtn_area", "jrc_area", "tcl_drivers", "tcl_year"],
              local_hashes=True)
    lists_before = set(_lists(client))
    jobs_before = _job_count(cfg)

    def boom(*args, **kwargs):
        raise RuntimeError("injected failure")

    if failing == "advance_latest":
        monkeypatch.setattr(upstream, "advance_latest", boom)
    else:
        monkeypatch.setattr(sourceconfig, "run_scoped_config", boom)
    with pytest.raises(RuntimeError):
        client.post(f"/api/lists/{lid}/rerun", json={"acknowledge_cost": True, "mode": mode})
    assert jobstore.active_job_for_list(cfg, lid) is None
    assert _job_count(cfg) == jobs_before
    assert set(_lists(client)) == lists_before
