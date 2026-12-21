# SPDX-License-Identifier: Apache-2.0

"""Latest (manifest) follows WRI's list only when Settings asks, and local-copy checks never read the list."""

from __future__ import annotations

import json
import urllib.parse
from pathlib import Path

import pytest

from app.core import profiles, sourceconfig, source_download, upstream, versions
from app.ingest import rerun
from tests.core.test_source_download import env as download_env  # noqa: F401 - fixtures
from tests.core.test_source_download import s3  # noqa: F401 - fixture used by download_env
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - fixture and helpers
    BUCKET,
    NEW_REL,
    OLD_REL,
    OTHER_REL,
    TCL_REL,
    _VARS,
    _write,
    env as rerun_env,
)

pytestmark = pytest.mark.register

LATER_REL = "zarrs/intdist.date_conf.v20261206.zarr"
LATER_STAMP = "2026-12-01T00:00:00Z"
OLD_STAMP = "2026-11-01T00:00:00Z"
MAIN = {
    "pixel_area": ("pixel_area_zarr", "zarrs/pixel.area.v1.zarr"),
    "sbtn_area": ("sbtn_area_zarr", "zarrs/sbtn.area.v1.zarr"),
    "jrc_area": ("jrc_area_zarr", "zarrs/jrc.area.v1.zarr"),
    "tcl_drivers": ("tcl_drivers_zarr", "zarrs/tcl_drivers.v1.zarr"),
    "tcl_year": ("tcl_zarr", TCL_REL),
}


def _full_manifest(bucket: Path, int_rel: str = OLD_REL, *, int_stamp: str = OLD_STAMP,
                   overrides: dict[str, dict] | None = None, extra: list[dict] | None = None) -> None:
    overrides = overrides or {}
    zarrs = []
    for key, (name, rel) in MAIN.items():
        loc = f"s3://{BUCKET}/{rel}"
        stamp = OLD_STAMP
        if key == "int_dist":
            name, loc, stamp = "int_dist_zarr", f"s3://{BUCKET}/{int_rel}", int_stamp
        entry = {"name": name, "location": loc, "updatetime": stamp, "hash": f"h-{name}-{stamp}"}
        entry.update(overrides.get(name, {}))
        zarrs.append(entry)
    zarrs.append({
        "name": "int_dist_zarr", "location": f"s3://{BUCKET}/{int_rel}",
        "updatetime": int_stamp, "hash": f"h-int-{int_stamp}", **overrides.get("int_dist_zarr", {}),
    })
    zarrs.extend(extra or [])
    (bucket / "post2020-manifest.json").write_text(json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


def _payload(datasets: dict, as_of: str | None = None) -> dict:
    return {"kind": profiles.PAYLOAD_KIND, "version": profiles.PAYLOAD_VERSION, "as_of": as_of, "datasets": datasets}


def _save_apply(client, name: str, payload: dict, *, ack: bool = True) -> None:
    r = client.post("/api/settings/profiles", json={"name": name, "payload": payload})
    assert r.status_code == 200, r.text
    r = client.post("/api/settings/profiles/apply", json={"name": name, "acknowledge_cost": ack})
    assert r.status_code == 200, r.text


def _apply_latest(client) -> None:
    r = client.post("/api/settings/profiles/apply", json={"name": profiles.LATEST, "acknowledge_cost": True})
    assert r.status_code == 200, r.text


def _set_s3(cfg, cfg_key: str, location: str) -> None:
    sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": location, "requester_pays": True}))


def _list_gets(server) -> list[dict]:
    return [r for r in server.requests
            if r.get("method") == "GET" and "post2020-manifest.json" in urllib.parse.unquote(r["path"])]


def _bytes(path: Path) -> bytes | None:
    return path.read_bytes() if path.exists() else None


def _files_state(cfg) -> tuple:
    return (
        _bytes(Path(cfg.datasets.source_store_path)),
        _bytes(upstream.following_path(cfg)),
        _bytes(profiles.store_path(cfg)),
        _bytes(upstream.snapshot_path(cfg)),
    )


def test_t1_use_latest_reads_then_apply_uses_the_fresh_list(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    rerun_env["server"].requests.clear()
    upstream.read_manifest(cfg)
    snap = upstream.load_snapshot(cfg)
    snap["read_at"] = "2026-01-01T00:00:00Z"
    upstream._write_snapshot(cfg, snap)
    _save_apply(client, "older", _payload({
        "int_dist": {"source_kind": "s3", "version": None, "location": f"s3://{BUCKET}/{OLD_REL}"},
    }), ack=True)
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert body["list_ok"] is True and body["list_read_at"] and body.get("moved") is None
    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["refused"] == {}
    assert plan["datasets"]["int_dist"]["target"] == "s3"
    assert plan["datasets"]["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{LATER_REL}"
    _apply_latest(client)

    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{LATER_REL}"
    assert upstream.load_snapshot(cfg)["read_at"] != "2026-01-01T00:00:00Z"
    assert profiles.run_profile(cfg)["name"] == profiles.LATEST
    assert profiles.active_state(cfg) == "applied"
    assert len(_list_gets(rerun_env["server"])) == 2


def test_t2_cancel_after_the_use_path_read_changes_only_the_snapshot(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    _apply_latest(client)
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    before = _files_state(cfg)
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert body["list_ok"] is True and body.get("moved") is None
    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["datasets"]["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{LATER_REL}"
    after = _files_state(cfg)

    assert after[:3] == before[:3]  # store, following marks and profiles file are byte-equal
    assert after[3] != before[3]    # only the saved list snapshot changed


def test_t3_flag_under_applied_latest_advances_and_keeps_the_setup_applied(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    _apply_latest(client)
    active = profiles.active_record(cfg)
    assert active["name"] == profiles.LATEST and profiles.active_state(cfg) == "applied"
    fixed = {k: active[k] for k in ("name", "applied_at", "as_of")}
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["list_ok"] is True
    assert body["moved"] == [{
        "dataset": "int_dist", "old_location": f"s3://{BUCKET}/{OLD_REL}",
        "new_location": f"s3://{BUCKET}/{LATER_REL}",
    }]
    now = profiles.active_record(cfg)
    assert {k: now[k] for k in ("name", "applied_at", "as_of")} == fixed
    assert profiles.active_state(cfg) == "applied"
    resolved = now["resolved"]["int_dist"]
    assert resolved["location"].rstrip("/") == f"s3://{BUCKET}/{LATER_REL}"
    entry = upstream.find_entry(upstream.load_snapshot(cfg), upstream.entry_name(cfg, "int_dist"))
    row = next(r for r in versions.list_versions(cfg, "int_dist")
               if r["origin"] == "upstream" and (r.get("upstream_location") or "").rstrip("/") == entry["location"])
    assert resolved["version_id"] == row["version_id"] and resolved["updatetime"] == entry["updatetime"]
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{LATER_REL}"


def test_t4_a_local_copy_under_latest_never_changes_kind(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    folder = rerun_env["root"] / "pixel_local.zarr"
    _write(folder, _VARS["pixel_area"])
    fp = versions.scan_folder(folder)["local_fingerprint"]
    _full_manifest(bucket, overrides={"pixel_area_zarr": {"hash": fp}})
    upstream.read_manifest(cfg)
    r = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(folder), "link": True})
    assert r.status_code == 200, r.text
    versions.wait_for_scans()
    _apply_latest(client)
    before = sourceconfig.effective_source(cfg, "pixel_area")
    assert before.source_kind == "local" and Path(before.location) == folder.resolve()
    store_before = Path(cfg.datasets.source_store_path).read_bytes()
    _full_manifest(bucket, overrides={"pixel_area_zarr": {
        "location": f"s3://{BUCKET}/zarrs/pixel.area.v2.zarr", "hash": "h-pixel-v2",
    }})

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["moved"] == []
    after = sourceconfig.effective_source(cfg, "pixel_area")
    assert after.source_kind == "local" and Path(after.location) == folder.resolve()
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before


def test_t5_a_hand_modified_latest_setup_keeps_its_change(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    _apply_latest(client)
    _set_s3(cfg, "int_dist", f"s3://{BUCKET}/{OTHER_REL}")
    assert profiles.active_state(cfg) == "modified"
    store_before = Path(cfg.datasets.source_store_path).read_bytes()
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["moved"] == []
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OTHER_REL}"


@pytest.mark.parametrize("kind", ["exact", "dated", "follow", "none"])
def test_t6_other_setups_never_advance(rerun_env, kind):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    if kind == "exact":
        _save_apply(client, "exact", _payload({
            "int_dist": {"source_kind": "s3", "version": None, "location": f"s3://{BUCKET}/{OLD_REL}"},
        }))
    elif kind == "dated":
        _save_apply(client, "dated", _payload({
            "int_dist": {"source_kind": "s3", "version": "latest", "location": None},
        }, as_of="2026-12-01"))
    elif kind == "follow":
        _save_apply(client, "follow", _payload({
            "int_dist": {"source_kind": "s3", "version": "latest", "location": None},
        }))
    else:
        _set_s3(cfg, "int_dist", f"s3://{BUCKET}/{OLD_REL}")
    source_before = sourceconfig.effective_source(cfg, "int_dist")
    if kind != "none":
        assert source_before.location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    store_before = _bytes(Path(cfg.datasets.source_store_path))
    profiles_before = _bytes(profiles.store_path(cfg))
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["moved"] == []
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert _bytes(Path(cfg.datasets.source_store_path)) == store_before
    assert _bytes(profiles.store_path(cfg)) == profiles_before


def test_t7_other_readers_never_advance_an_applied_latest(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    _apply_latest(client)
    store_before = Path(cfg.datasets.source_store_path).read_bytes()
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)

    # the credential test's manifest read
    r = client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True})
    assert r.status_code == 200 and r.json()["ok"] is True
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    # the check without the opt-in flag
    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert body.get("moved") is None
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    # the missing-store retry's list read (upstream.read_manifest is its only call site)
    upstream.read_manifest(cfg)
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"


def test_t8_a_failed_read_with_the_flag_moves_nothing(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    _apply_latest(client)
    _full_manifest(bucket, LATER_REL, int_stamp=LATER_STAMP)
    (bucket / "post2020-manifest.json").unlink()
    before = _files_state(cfg)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["list_ok"] is False and body["moved"] == []
    after = _files_state(cfg)
    assert after[:3] == before[:3]  # store, following marks and profiles file are byte-equal


def test_t9_check_without_s3_makes_no_list_request_and_uses_the_saved_list(download_env):
    cfg, client, root, server = (
        download_env["cfg"], download_env["client"], download_env["root"], download_env["server"])
    snapshot = {
        "manifest_uri": cfg.datasets.upstream.manifest_uri, "read_at": "2026-10-01T00:00:00Z", "version": 1,
        "zarrs": [{"name": "pixel_area_zarr", "location": "s3://fake-gnw/pixel.zarr",
                   "updatetime": "2026-10-01T00:00:00Z", "hash": "h1"}],
        "last_attempt": {"at": "2026-10-01T00:00:00Z", "ok": True, "cause": None, "aws_error_code": None, "seq": "1"},
    }
    upstream._write_snapshot(cfg, snapshot)
    r = client.post("/api/settings/sources/pixel_area/download",
                    json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    assert r.status_code == 200, r.text
    source_download.run_download_pass(cfg)
    assert client.get("/api/settings/sources/pixel_area/download").json()["state"] == "done"
    snapshot["zarrs"][0]["hash"] = "h2"
    snapshot["zarrs"][0]["updatetime"] = "2026-11-01T00:00:00Z"
    snapshot["read_at"] = "2026-11-01T00:00:00Z"
    upstream._write_snapshot(cfg, snapshot)
    server.requests.clear()

    res = client.get("/api/settings/sources/updates", params={"check": "1"}).json()
    assert _list_gets(server) == []
    entry = next(d for d in res["datasets"] if d["cfg_key"] == "pixel_area")
    assert entry["state"] == "stale" and entry["changed"] is True


def test_t10_a_skipped_ef_dataset_never_advances(rerun_env):
    cfg, client, bucket = rerun_env["cfg"], rerun_env["client"], rerun_env["bucket"]
    cfg.datasets.upstream.entries["emis_co2"] = "emis_co2_zarr"
    _full_manifest(bucket)
    upstream.read_manifest(cfg)
    old_ef = f"s3://{BUCKET}/zarrs/ef/emis_co2.old.zarr"
    _set_s3(cfg, "emis_co2", old_ef)
    _apply_latest(client)
    assert "emis_co2" not in profiles.active_record(cfg)["resolved"]
    store_before = Path(cfg.datasets.source_store_path).read_bytes()
    _full_manifest(bucket, OLD_REL, int_stamp=OLD_STAMP, extra=[{
        "name": "emis_co2_zarr", "location": f"s3://{BUCKET}/zarrs/ef/emis_co2.new.zarr",
        "updatetime": LATER_STAMP, "hash": "h-ef-new",
    }])

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1", "advance": "1"}).json()
    assert body["moved"] == []
    assert Path(cfg.datasets.source_store_path).read_bytes() == store_before
    assert sourceconfig.effective_source(cfg, "emis_co2").location == old_ef


def test_t11_profile_list_carries_the_stored_cost_bound(rerun_env):
    cfg, client = rerun_env["cfg"], rerun_env["client"]
    body = client.get("/api/settings/profiles").json()
    assert body["list_check_cost"] == rerun.list_check_cost(cfg)
