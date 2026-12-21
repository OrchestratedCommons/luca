# SPDX-License-Identifier: Apache-2.0

""""Update all to latest" and the download Stop.

"Update all to latest" covers LOCAL COPIES only, and never re-downloads a dataset whose copy already has the
same production date (manifest updatetime) or hash as the latest entry: it SKIPS it and says so.
While a download runs the card offers Pause / Resume / Stop; Stop discards the partial copy, so the next
download starts over (resume is only possible after Pause).

Every download path runs a REAL s3fs client against tests/fakes3.py; nothing here reaches AWS.
  1 the plan reads the recorded snapshot only (no request); a stale/moved app-downloaded copy -> action download into
    the copy's own download root; S3 sources and adopted folders are not in the plan (local copies only)
  2 a moved entry with the SAME hash/updatetime as a copy on disk -> skipped (same_version_on_disk), never downloaded
  3 a retained copy of the latest already on disk (an older one selected) -> skipped, never downloaded
  4 update-all needs the cost acknowledgement; it switches only the confirmed datasets to Latest (S3) and queues each
    download into the same root; the older copy stays untouched; the new copy is registered on completion
  5 no snapshot / a failed check -> nothing is downloaded on an unknown (not_checked)
  6 Stop of a paused job discards the partial copy directory and the job is no longer resumable
  7 Stop of a running job lands at the next file boundary, then discards the partial copy
  8 Pause -> Resume still keeps the landed bytes (elective, file-granular)
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.core import source_download, sourceconfig, upstream
from tests.core.test_dataset_version_history import (  # noqa: F401 - pytest fixtures
    BUCKET,
    V1,
    V2,
    _download,
    _item,
    _manifest,
    _read_manifest,
    _store,
    _versions,
    env,
    s3,
)

pytestmark = pytest.mark.register


def _plan(client) -> dict:
    r = client.get("/api/settings/sources/update-plan")
    assert r.status_code == 200, r.text
    return {d["cfg_key"]: d for d in r.json()["datasets"]}


def _requests(env) -> int:
    return len(env["server"].requests)


def _copy_v1(env) -> dict:
    """Download V1 (the manifest's current entry) -> an app-downloaded local copy that the card reads."""
    _read_manifest(env["client"])
    _download(env, env["root"] / "gnw")
    rows = [v for v in _versions(env["client"]) if v["origin"] == "downloaded"]
    assert len(rows) == 1
    return rows[0]


# ── update-all: the plan ──────────────────────────────────────────────────────────────────────────────────────
def test_plan_reads_the_snapshot_only_and_lists_a_stale_copy_for_download_into_its_own_root(env):
    client, bucket = env["client"], env["bucket"]
    v1 = _copy_v1(env)
    assert _plan(client)["pixel_area"]["reason"] == "up_to_date"  # current: nothing to do
    _store(bucket, V2, 2.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v2", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)
    n0 = _requests(env)
    plan = _plan(client)
    assert _requests(env) == n0  # the plan issues no request to any bucket
    item = plan["pixel_area"]
    assert item["action"] == "download" and item["reason"] is None
    assert item["state"] in ("stale", "moved")
    assert item["destination"] == str((env["root"] / "gnw").resolve())  # the root the copy was downloaded into
    assert item["entry_updatetime"] == "2026-09-08T00:00:00Z" and item["version_id"] == v1["version_id"]
    # local copies only: an S3 source is not in the plan
    sourceconfig.persist_source(env["cfg"], "int_dist", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/intdist.v1.zarr", "requester_pays": True}))
    assert "int_dist" not in _plan(client)


def test_an_adopted_folder_is_not_a_local_copy_the_app_updates(env, tmp_path):
    client = env["client"]
    folder = tmp_path / "adopted" / "pixel.zarr"
    _store(folder.parent, folder.name, 3.0)
    _read_manifest(client)
    row = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(folder), "link": True}).json()
    assert client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": row["version_id"]}).status_code == 200
    assert "pixel_area" not in _plan(client)


def test_a_moved_entry_with_the_same_hash_and_date_is_skipped_never_downloaded_again(env):
    client, bucket = env["client"], env["bucket"]
    _copy_v1(env)
    # the publisher re-publishes the SAME data at a new path (zarr paths change over time): same hash, same production date
    _store(bucket, V2, 1.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v1", pixel_time="2026-07-08T00:00:00Z")
    _read_manifest(client)
    item = _plan(client)["pixel_area"]
    assert item["state"] == "moved"  # the card honestly says a newer entry exists ...
    assert item["action"] == "skip" and item["reason"] == "same_version_on_disk"  # ... but it is the copy we have
    n0 = _requests(env)
    r = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": True, "cfg_keys": ["pixel_area"]})
    assert r.status_code == 200, r.text
    assert r.json()["started"] == [] and r.json()["refused"] == {"pixel_area": "same_version_on_disk"}
    assert _requests(env) == n0 and source_download.active_job(env["cfg"], "pixel_area") is None
    assert sourceconfig.effective_source(env["cfg"], "pixel_area").source_kind == "local"  # nothing switched


def test_a_retained_copy_of_the_latest_already_on_disk_is_skipped(env):
    client, bucket, dest = env["client"], env["bucket"], env["root"] / "gnw"
    first = _copy_v1(env)
    _store(bucket, V2, 2.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v2", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)
    assert client.post("/api/settings/sources/pixel_area/select", json={"target": "latest_s3", "acknowledge_cost": True}).status_code == 200
    _download(env, dest)  # the V2 copy now exists on disk
    # the user goes back to the older copy (a forensic re-run)
    assert client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": first["version_id"]}).status_code == 200
    item = _plan(client)["pixel_area"]
    assert item["state"] in ("stale", "moved") and item["action"] == "skip" and item["reason"] == "same_version_on_disk"
    second = next(v for v in _versions(client) if v["origin"] == "downloaded" and v["hash"] == "h-v2")
    assert item["duplicate_version_id"] == second["version_id"]


# ── update-all: the action ────────────────────────────────────────────────────────────────────────────────────
def test_update_all_needs_the_acknowledgement_switches_only_confirmed_copies_and_keeps_the_old_one(env):
    client, bucket = env["client"], env["bucket"]
    v1 = _copy_v1(env)
    old_dir = Path(v1["local_path"])
    old_files = sorted(p.relative_to(old_dir).as_posix() for p in old_dir.rglob("*") if p.is_file())
    _store(bucket, V2, 2.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v2", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)
    refused = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": False, "cfg_keys": ["pixel_area"]})
    assert refused.status_code == 422 and refused.json()["detail"] == "cost_not_acknowledged"
    # a dataset the user did not confirm is never started, even when the plan lists it
    none = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": True, "cfg_keys": []})
    assert none.status_code == 200 and none.json()["started"] == []
    assert sourceconfig.effective_source(env["cfg"], "pixel_area").source_kind == "local"
    r = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": True, "cfg_keys": ["pixel_area"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert [j["cfg_key"] for j in body["started"]] == ["pixel_area"] and body["refused"] == {}
    job = body["started"][0]
    assert job["state"] == "queued" and job["destination"] == str((env["root"] / "gnw").resolve())
    # until the copy lands analyses read WRI online (Latest) — as the wizard's download confirm says
    src = sourceconfig.effective_source(env["cfg"], "pixel_area")
    assert src.source_kind == "s3" and src.location == f"s3://{BUCKET}/{V2}"
    source_download.run_download_pass(env["cfg"])
    assert source_download.get_job(env["cfg"], job["job_id"])["state"] == "done"
    rows = [v for v in _versions(client) if v["origin"] == "downloaded"]
    assert {v["hash"] for v in rows} == {"h-v1", "h-v2"}
    assert sorted(p.relative_to(old_dir).as_posix() for p in old_dir.rglob("*") if p.is_file()) == old_files
    item = _item(client)
    assert item["source_kind"] == "local" and item["selected_version"]["hash"] == "h-v2"
    assert _plan(client)["pixel_area"]["reason"] == "up_to_date"


def test_a_download_that_cannot_be_queued_is_switched_back_to_the_copy_it_read(env, monkeypatch):
    """The rollback path: select Latest succeeded, create_job refused -> back on the local copy."""
    client, bucket = env["client"], env["bucket"]
    v1 = _copy_v1(env)
    _store(bucket, V2, 2.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v2", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)

    def refuse(*_a, **_k):
        raise source_download.DownloadRefused("no_download_roots")

    monkeypatch.setattr(source_download, "create_job", refuse)
    r = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": True, "cfg_keys": ["pixel_area"]})
    assert r.status_code == 200, r.text
    assert r.json()["started"] == [] and r.json()["refused"] == {"pixel_area": "no_download_roots"}
    src = sourceconfig.effective_source(env["cfg"], "pixel_area")
    assert src.source_kind == "local" and src.location == v1["local_path"]  # never left reading S3 (billed) silently


def test_nothing_is_downloaded_on_an_unknown(env):
    client = env["client"]
    _copy_v1(env)
    # the latest check could not look: the copy is check_failed, never downloaded
    snap = upstream.load_snapshot(env["cfg"])
    snap["last_attempt"] = {"at": "2026-09-24T00:00:00Z", "ok": False, "cause": "network"}
    Path(upstream.snapshot_path(env["cfg"])).write_text(json.dumps(snap), encoding="utf-8")
    item = _plan(client)["pixel_area"]
    assert item["action"] == "skip" and item["reason"] == "not_checked"
    r = client.post("/api/settings/sources/update-all", json={"acknowledge_cost": True, "cfg_keys": ["pixel_area"]})
    assert r.json()["started"] == [] and r.json()["refused"] == {"pixel_area": "not_checked"}


# ── Stop discards the partial copy ────────────────────────────────────────────────────────────────────────────
def _start_and_pause_after_first_file(env, monkeypatch) -> str:
    cfg, client = env["cfg"], env["client"]
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{V1}", "requester_pays": True}))
    job_id = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(env["root"] / "gnw"), "acknowledge_cost": True}).json()["job_id"]
    real_copy = source_download._copy_one

    def pause_after_first(fs, remote, local):
        real_copy(fs, remote, local)
        if not getattr(pause_after_first, "done", False):
            pause_after_first.done = True
            assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/pause").json()["state"] == "pausing"

    monkeypatch.setattr(source_download, "_copy_one", pause_after_first)
    source_download.run_download_pass(cfg)
    monkeypatch.setattr(source_download, "_copy_one", real_copy)
    assert source_download.get_job(cfg, job_id)["state"] == "paused"
    return job_id


def test_stop_of_a_paused_job_discards_the_partial_copy_and_it_cannot_be_resumed(env, monkeypatch):
    cfg, client = env["cfg"], env["client"]
    job_id = _start_and_pause_after_first_file(env, monkeypatch)
    partial = source_download.copy_dir_for(source_download.get_job(cfg, job_id))
    assert partial.is_dir() and any(p.is_file() for p in partial.rglob("*"))
    stopped = client.post(f"/api/settings/sources/pixel_area/download/{job_id}/cancel")
    assert stopped.status_code == 200 and stopped.json()["state"] == "cancelled"
    assert not partial.exists()  # the partial copy is discarded
    res = client.post(f"/api/settings/sources/pixel_area/download/{job_id}/resume")
    assert res.status_code == 422 and res.json()["detail"] == "not_resumable"  # the next download starts over
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "s3"  # nothing switched
    # a fresh download starts from zero into a NEW directory
    again = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(env["root"] / "gnw"), "acknowledge_cost": True})
    assert again.status_code == 200 and again.json()["bytes_done"] == 0


def test_stop_of_a_running_job_lands_at_the_next_file_then_discards(env, monkeypatch):
    cfg, client = env["cfg"], env["client"]
    job_id = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(env["root"] / "gnw"), "acknowledge_cost": True}).json()["job_id"]
    real_copy = source_download._copy_one

    def stop_after_first(fs, remote, local):
        real_copy(fs, remote, local)
        if not getattr(stop_after_first, "done", False):
            stop_after_first.done = True
            assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/cancel").json()["state"] == "cancelling"

    monkeypatch.setattr(source_download, "_copy_one", stop_after_first)
    source_download.run_download_pass(cfg)
    job = source_download.get_job(cfg, job_id)
    assert job["state"] == "cancelled" and job["files_done"] == 1
    assert not source_download.copy_dir_for(job).exists()
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "s3"


def test_s3_pause_then_resume_keeps_the_landed_bytes(env, monkeypatch):
    cfg, client = env["cfg"], env["client"]
    job_id = _start_and_pause_after_first_file(env, monkeypatch)
    partial = source_download.copy_dir_for(source_download.get_job(cfg, job_id))
    landed = sorted(p.relative_to(partial).as_posix() for p in partial.rglob("*") if p.is_file())
    assert landed
    assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/resume").json()["state"] == "queued"
    fetched: list[str] = []
    real_copy = source_download._copy_one
    monkeypatch.setattr(source_download, "_copy_one", lambda fs, r, l: (fetched.append(r), real_copy(fs, r, l))[1])
    source_download.run_download_pass(cfg)
    assert source_download.get_job(cfg, job_id)["state"] == "done"
    assert not any(r.endswith(tuple(landed)) for r in fetched)  # the landed files were not fetched again
