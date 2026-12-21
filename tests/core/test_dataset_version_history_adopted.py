# SPDX-License-Identifier: Apache-2.0

"""Adopted and user-designated folders, cadence recommendations, adopted-copy currency, additive state and the version date rule."""

from __future__ import annotations

from app.results import dbconnect  # in-process opens share the app's configuration

import json
import os
from pathlib import Path

import pytest
import yaml

from app.config import load_config
from app.core import source_download, sourceconfig

from tests.core.test_dataset_version_history import (  # noqa: F401
    BUCKET,
    V1,
    V2,
    _analysis_reads,
    _item,
    _manifest,
    _read_manifest,
    _store,
    _tree_state,
    _two_downloads,
    _versions,
    env,
    reference_fingerprint,
    s3,
)

pytestmark = pytest.mark.register


def load_config_from(tmp: Path, payload: dict):
    p = tmp / "override.yaml"
    p.write_text(yaml.safe_dump(payload), encoding="utf-8")
    return load_config(str(p))


# ── adopted-copy currency (control) ──────────────────────────────────────────────────────────────────────────
def _adopt_ready(client, folder: Path, *, link: bool) -> dict:
    from app.core import versions as registry

    r = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(folder), "link": link})
    assert r.status_code == 200, r.text
    registry.wait_for_scans(timeout_s=30)
    vid = r.json()["version_id"]
    assert client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": vid}).status_code == 200
    return next(v for v in _versions(client) if v["version_id"] == vid)


# ── adopted and user-designated folders ──────────────────────────────────────────────────────────────────────
def test_a_folder_outside_the_roots_is_adoptable_readable_labelled_and_never_written(env):
    client, cfg = env["client"], env["cfg"]
    outside = env["tmp"] / "elsewhere" / "sourcefiles"
    _store(outside / "v5", "area_m_10m_f32.zarr", 3.0)
    (outside / "VERSION.txt").write_text("synced_at=2026-07-05T01:06:25Z\nsource=s3://legacy-sync-bucket/example-user\n")
    folder = outside / "v5" / "area_m_10m_f32.zarr"
    before = _tree_state(outside)

    r = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(folder), "link": True})
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["origin"] == "adopted" and row["managed"] is False and row["under_root"] is False
    from app.core import versions as registry

    registry.wait_for_scans(timeout_s=30)
    row = next(v for v in _versions(client) if v["version_id"] == row["version_id"])
    assert row["state"] == "ready" and row["files"] > 0 and row["size"] > 0
    assert row["local_fingerprint"] == reference_fingerprint(folder)
    assert row["provenance_note"] and "legacy-sync-bucket" in row["provenance_note"]  # VERSION.txt read, never written

    sel = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": row["version_id"]})
    assert sel.status_code == 200, sel.text
    value, recorded = _analysis_reads(cfg)
    assert value == 3.0 and recorded["version_origin"] == "adopted"
    item = _item(client)
    assert item["selected_version"]["origin"] == "adopted" and item["selected_version"]["managed"] is False

    # a user-designated read location: power user, not managed, read only
    other = env["tmp"] / "scratch-test" / "pixel.zarr"
    _store(other.parent, other.name, 4.0)
    before_other = _tree_state(other.parent)
    ud = client.post("/api/settings/sources/pixel_area/select", json={"target": "folder", "path": str(other)})
    assert ud.status_code == 200, ud.text
    sv = ud.json()["source"]["selected_version"]
    assert sv["origin"] == "user_designated" and sv["managed"] is False
    assert _analysis_reads(cfg)[0] == 4.0
    _item(client)
    assert _tree_state(other.parent) == before_other

    # nothing was written inside the adopted tree at any step (listing + sizes + mtimes, directories included)
    assert _tree_state(outside) == before
    # refusals by name, before anything is recorded
    assert client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(env["tmp"] / "missing"), "link": False}).json()["detail"] == "folder_missing"
    (env["tmp"] / "notzarr").mkdir()
    assert client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(env["tmp"] / "notzarr"), "link": False}).json()["detail"] == "not_a_zarr_store"
    assert client.post("/api/settings/sources/pixel_area/select", json={"target": "folder", "path": "relative/x.zarr"}).json()["detail"] == "path_not_absolute"


def test_select_refuses_a_scan_failed_version_and_allows_a_scanning_one(env, monkeypatch):
    """Selecting a registry row in state scan_failed is refused by name and
    the selection is unchanged; a row still scanning is selectable (adopt validated a readable zarr) and the card's
    currency says scan_pending."""
    from app.core import versions as registry

    client, cfg = env["client"], env["cfg"]
    before = sourceconfig.effective_source(cfg, "pixel_area").location
    failing = env["tmp"] / "elsewhere" / "failing.zarr"
    _store(failing.parent, failing.name, 6.0)

    def unreadable(_folder):
        raise OSError("drive went away")

    monkeypatch.setattr(registry, "scan_folder", unreadable)
    r = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(failing), "link": False})
    assert r.status_code == 200, r.text
    registry.wait_for_scans(timeout_s=30)
    vid = r.json()["version_id"]
    assert next(v for v in _versions(client) if v["version_id"] == vid)["state"] == "scan_failed"
    sel = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": vid})
    assert sel.status_code == 422 and sel.json()["detail"] == "version_scan_failed"
    assert sourceconfig.effective_source(cfg, "pixel_area").location == before

    # a scan still running: selectable, and after Check upstream $ the currency names the pending scan
    monkeypatch.setattr(registry, "start_scan", lambda *_a, **_k: None)
    _read_manifest(client)
    scanning = env["tmp"] / "elsewhere2" / "area.zarr"
    _store(scanning.parent, scanning.name, 7.0)
    r2 = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(scanning), "link": True})
    assert r2.status_code == 200 and r2.json()["state"] == "scanning", r2.text
    sel2 = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": r2.json()["version_id"]})
    assert sel2.status_code == 200, sel2.text
    assert sourceconfig.effective_source(cfg, "pixel_area").location == str(scanning.resolve())
    _read_manifest(client)
    item = _item(client)
    assert item["selected_version"]["state"] == "scanning"
    assert item["upstream"]["state"] == "check_failed" and item["upstream"]["failure_cause"] == "scan_pending"


def test_downloads_never_target_an_adopted_or_user_designated_folder(env):
    """A download destination outside the roots is refused even after adoption; adoption governs reads only."""
    client = env["client"]
    outside = env["tmp"] / "elsewhere"
    _store(outside, "pixel.zarr", 5.0)
    client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(outside / "pixel.zarr"), "link": False})
    r = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(outside), "acknowledge_cost": True})
    assert r.status_code == 422 and r.json()["detail"] == "not_under_download_root"


# ── cadence ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_cadence_drives_a_recommendation_per_dataset_never_a_forced_switch(env):
    client = env["client"]
    items = {s["cfg_key"]: s for s in client.get("/api/settings/sources").json()["sources"]}
    assert items["int_dist"]["cadence"] == "monthly" and items["int_dist"]["recommended_sourcing"] == "read_s3"
    for key in ("pixel_area", "sbtn_area", "jrc_area"):
        assert items[key]["cadence"] == "static" and items[key]["recommended_sourcing"] == "download_local"
    for key in ("tcl_year", "tcl_drivers"):
        assert items[key]["cadence"] == "annual" and items[key]["recommended_sourcing"] == "download_local"
    # a recommendation, not a switch: pixel_area still reads S3 although the recommendation is local
    assert items["pixel_area"]["source_kind"] == "s3"
    # config drives it (quarterly -> S3 per analysis)
    payload = env["payload"]
    payload["datasets"]["upstream"]["cadence"] = {"jrc_area": "quarterly"}
    cfg = load_config_from(env["tmp"], payload)
    from app.core import versions as registry

    assert registry.cadence_for(cfg, "jrc_area") == "quarterly" and registry.recommended_sourcing(cfg, "jrc_area") == "read_s3"
    assert registry.cadence_for(cfg, "int_dist") == "monthly"  # defaults kept for the datasets the override omits
    payload["datasets"]["upstream"]["cadence"] = {"jrc_area": "weekly"}
    with pytest.raises(Exception):
        load_config_from(env["tmp"], payload)


def test_control_an_adopted_copy_whose_fingerprint_differs_is_stale_or_moved_never_current(env):
    client, bucket = env["client"], env["bucket"]
    folder = env["tmp"] / "elsewhere" / "area.zarr"
    _store(folder.parent, folder.name, 7.0)
    # the manifest entry's hash is NOT this folder's fingerprint; it was read BEFORE the link
    _manifest(bucket, pixel_rel=V1, pixel_hash="h-something-else", pixel_time="2026-07-08T00:00:00Z")
    _read_manifest(client)
    row = _adopt_ready(client, folder, link=True)
    assert row["upstream_location"] == f"s3://{BUCKET}/{V1}"  # the link records the entry as it was when linked
    # linked, no comparison since the link -> NOT CHECKED (never UNKNOWN ORIGIN, never CURRENT)
    assert _item(client)["upstream"]["state"] == "not_checked"
    _read_manifest(client)  # Check upstream $
    state = _item(client)["upstream"]["state"]
    assert state == "stale"
    # and upstream moving the path while the content differs is MOVED (location decided first)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-something-else", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)
    assert _item(client)["upstream"]["state"] == "moved"

    # positive control — the same check CAN say current: an entry whose hash IS the folder's fingerprint (a different
    # shape, so a different fingerprint: hash_zarr folds in paths + sizes + metadata, not chunk bytes)
    folder2 = env["tmp"] / "elsewhere2" / "area.zarr"
    _store(folder2.parent, folder2.name, 8.0, n=3)
    fp = reference_fingerprint(folder2)
    _manifest(bucket, pixel_rel=V2, pixel_hash=fp, pixel_time="2026-09-08T00:00:00Z")
    _adopt_ready(client, folder2, link=True)
    _read_manifest(client)
    assert _item(client)["upstream"]["state"] == "current"
    assert row["local_fingerprint"] != fp

    # unlinked adoption -> UNKNOWN ORIGIN, whatever the manifest says
    folder3 = env["tmp"] / "elsewhere3" / "area.zarr"
    _store(folder3.parent, folder3.name, 9.0)
    _adopt_ready(client, folder3, link=False)
    assert _item(client)["upstream"]["state"] == "unknown_origin"


def test_a_failed_check_on_an_adopted_copy_is_check_failed_never_current(env):
    client, bucket = env["client"], env["bucket"]
    folder = env["tmp"] / "elsewhere" / "area.zarr"
    _store(folder.parent, folder.name, 7.0)
    _manifest(bucket, pixel_rel=V1, pixel_hash=reference_fingerprint(folder), pixel_time="2026-07-08T00:00:00Z")
    _adopt_ready(client, folder, link=True)
    (bucket / "post2020-manifest.json").write_text("<html>nope</html>")
    client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True})
    up = _item(client)["upstream"]
    assert up["state"] == "check_failed" and up["failure_cause"] == "manifest_unreadable"


# ── additive-only state ────────────────────────────────────────────────────────────────────────────────────────
def test_state_changes_are_additive_old_readers_still_work(env):
    """The legacy reader (read_local_manifest from the job row) still finds a new-layout copy; source_config.json keeps
    its shape (the selection is written through the existing persist_source); the registry is a NEW table."""
    first, second, _ = _two_downloads(env)
    import duckdb

    from app.ingest import jobstore

    con = dbconnect.connect(jobstore.jobstore_path(env["cfg"]), read_only=True, retry_s=2.0)
    try:
        tables = {r[0] for r in con.execute("SELECT table_name FROM information_schema.tables").fetchall()}
        cols = [r[0] for r in con.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'source_download_jobs' ORDER BY ordinal_position").fetchall()]
    finally:
        con.close()
    assert "dataset_version_registry" in tables and "source_download_jobs" in tables
    assert cols[:18] == list(source_download._COLUMNS)  # the original columns, in order; new ones only appended
    manifest = source_download.read_local_manifest(env["cfg"], "pixel_area")
    assert manifest["destination"] == second["local_path"]
    store_doc = json.loads(Path(env["cfg"].datasets.source_store_path).read_text())
    assert set(store_doc) == {"sources"} and set(store_doc["sources"]["pixel_area"]) == {"source_kind", "location"}


# ── a version scan refuses a partial fingerprint ─────────────────────

def test_scan_fails_on_listing_error(env, monkeypatch):
    """An adopted folder whose subdirectory cannot be listed ends `scan_failed` / `folder_unreadable`,
    never `ready` with a partial size and fingerprint; the readable-folder path still ends `ready`. The listing
    failure is simulated through `os.walk`'s own `onerror` contract (never host permissions)."""
    from app.core import versions as registry
    from tests.zarr_store_support import walk_reporting_a_listing_error

    client, tmp = env["client"], env["tmp"]
    adopted = tmp / "adopted"
    _store(adopted, "listing.zarr", 3.0)
    blocked = adopted / "listing.zarr" / "unlistable"
    blocked.mkdir(parents=True)
    (blocked / "chunk.bin").write_bytes(b"x" * 5)

    with monkeypatch.context() as m:
        m.setattr(os, "walk", walk_reporting_a_listing_error(blocked))
        r = client.post("/api/settings/sources/pixel_area/adopt",
                        json={"path": str(adopted / "listing.zarr"), "link": False})
        assert r.status_code == 200, r.text
        registry.wait_for_scans(timeout_s=30)
    row = next(v for v in _versions(client) if v["version_id"] == r.json()["version_id"])
    assert row["state"] == "scan_failed", row
    assert row["error_code"] == "folder_unreadable", row
    assert row["state"] != "ready"

    # positive control: the readable-folder path still ends `ready` (no listing error simulated)
    _store(adopted, "readable.zarr", 5.0)
    ok = client.post("/api/settings/sources/pixel_area/adopt",
                     json={"path": str(adopted / "readable.zarr"), "link": False})
    assert ok.status_code == 200, ok.text
    registry.wait_for_scans(timeout_s=30)
    good = next(v for v in _versions(client) if v["version_id"] == ok.json()["version_id"])
    assert good["state"] == "ready", good
    assert good["error_code"] is None
    assert good["local_fingerprint"]


# ── ONE date rule ──────────────────────────────────────────────────────────────
def test_version_date_rule():
    """The date of a version has ONE rule — `updatetime` gives kind `manifest_updatetime`, else `copied_at`
    gives kind `copied`, else none — and never `created_at`."""
    from app.core import versions

    row = {"updatetime": "2026-07-08T00:00:00Z", "copied_at": "2026-10-01T12:00:00Z",
           "created_at": "2026-10-14T00:00:00Z"}
    assert versions.version_date(row) == ("2026-07-08T00:00:00Z", "manifest_updatetime")

    copied = versions.version_date({"copied_at": "2026-10-01T12:00:00Z", "created_at": "2026-10-14T00:00:00Z"})
    assert copied == ("2026-10-01T12:00:00Z", "copied")

    # a row that only has `created_at` has no version date at all
    created_only = versions.version_date({"created_at": "2026-10-14T00:00:00Z"})
    assert created_only == (None, None)
    assert (created_only.date, created_only.date_kind) == (None, None)
    assert versions.version_date({}).date is None
    # the answer is the stored value, not cut to a day
    assert versions.version_date({"updatetime": "2026-07-08T17:44:42Z"}).date == "2026-07-08T17:44:42Z"


# ── ONE date rule ──────────────────────────────────────────────────────────────


def test_public_carries_version_date():
    from app.core import versions
    from app.api.schemas import DatasetVersionItem

    base = {"version_id": "v1", "cfg_key": "tcl_year", "origin": "downloaded", "state": "ready"}
    cfg = load_config()
    for row, want in (
        ({**base, "updatetime": "2024-03-01T00:00:00Z", "copied_at": "2024-08-02T00:00:00Z"},
         ("2024-03-01T00:00:00Z", "manifest_updatetime")),
        ({**base, "copied_at": "2024-08-02T00:00:00Z", "created_at": "2026-01-01T00:00:00Z"},
         ("2024-08-02T00:00:00Z", "copied")),
        ({**base, "created_at": "2026-01-01T00:00:00Z"}, (None, None)),
    ):
        out = versions.public(cfg, row)
        assert (out["version_date"], out["date_kind"]) == want
        item = DatasetVersionItem(**out)
        assert (item.version_date, item.date_kind) == want
