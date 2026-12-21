# SPDX-License-Identifier: Apache-2.0

"""The download-for-local-use machinery, end to end against a REAL s3fs client
talking to the fake S3 server in tests/fakes3.py (no moto in the environment).

Covers: approved roots (refusal by name, symlink escape, directories-only listing, preflight); the durable
job row + lease; a happy-path download that lands every file, writes the manifest and SWITCHES the source to
the local copy only on completion; the interrupted path (process restart -> `interrupted`, no auto-resume,
elective resume keeps the bytes already landed = file-granular offset); pause/cancel; dataset size (manifest
first, billed listing only on request); the update check NAMING the changed dataset.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import source_download, sourceconfig
from tests import fakes3

pytestmark = pytest.mark.register


def _make_store(root: Path, name: str = "pixel.zarr", *, files: int = 4, size: int = 3000) -> Path:
    store = root / name
    (store / "c" / "0").mkdir(parents=True, exist_ok=True)
    (store / "zarr.json").write_bytes(b'{"zarr_format":3,"node_type":"group"}')
    for i in range(files):
        (store / "c" / "0" / str(i)).write_bytes(bytes([65 + i]) * size)
    return store


@pytest.fixture
def s3(tmp_path):
    bucket_root = tmp_path / "bucket"
    bucket_root.mkdir()
    _make_store(bucket_root)
    server = fakes3.start_in_thread(bucket_root, "fake-gnw")
    yield server, bucket_root
    server.shutdown()


def _config_payload(tmp_path: Path, server, *, roots: list[str]) -> dict:
    return {
        "datasets": {
            "root": "/tmp/none",
            "uris": {k: "{root}/" + k + ".zarr" for k in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")},
            "storage_options": {"client_kwargs": {"endpoint_url": server.endpoint_url, "region_name": "us-east-1"},
                                "config_kwargs": {"s3": {"addressing_style": "path"}}},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
            "download_roots": roots,
        },
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000, "zoom_adaptive": {"max_cells_ceiling": 200000}},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }


@pytest.fixture
def env(tmp_path, monkeypatch, s3):
    """A loaded AppConfig whose pixel_area source is the fake bucket's store (s3, requester-pays), with ONE
    approved download root, plus a TestClient wired like the memory tests (lru_cache'd load_config)."""
    server, _bucket_root = s3
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    root_dir = tmp_path / "state" / "datasets"
    root_dir.mkdir(parents=True)
    (tmp_path / "outside").mkdir()
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(_config_payload(tmp_path, server, roots=[str(root_dir)])), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    # a stored S3 credential so the executor resolves 'stored' (the fake accepts anything)
    from app.core import secretstore

    secretstore.store_credential("dataset_source_s3", "fake-secret", "fake-key-id", cfg)
    sourceconfig.persist_source(
        cfg, "pixel_area", sourceconfig.parse_source_config({"source_kind": "s3", "location": "s3://fake-gnw/pixel.zarr", "requester_pays": True})
    )
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return {"cfg": cfg, "client": client, "root": root_dir, "outside": tmp_path / "outside", "server": server, "tmp": tmp_path}


# ── approved roots ─────────────────────────────────────────────────────────────────────────────

def test_paths_outside_every_root_are_refused_by_name_including_symlink_escape(env):
    cfg, root, outside = env["cfg"], env["root"], env["outside"]
    assert source_download.resolve_under_root(cfg, str(root / "gnw")) == (root / "gnw").resolve()
    with pytest.raises(source_download.DownloadRefused) as exc:
        source_download.resolve_under_root(cfg, str(outside))
    assert exc.value.code == "not_under_download_root"
    link = root / "escape"
    link.symlink_to(outside, target_is_directory=True)
    with pytest.raises(source_download.DownloadRefused) as exc2:
        source_download.resolve_under_root(cfg, str(link))
    assert exc2.value.code == "not_under_download_root"
    # the listing never names anything about a refused path
    r = env["client"].get("/api/settings/fs/list", params={"dir": str(outside)})
    assert r.status_code == 422
    assert r.json()["detail"] == "not_under_download_root"
    assert "outside" not in json.dumps(r.json())


def test_listing_shows_roots_then_directories_only(env):
    cfg, root = env["cfg"], env["root"]
    (root / "a").mkdir()
    (root / "b").mkdir()
    (root / "file.txt").write_text("x")
    top = source_download.list_directories(cfg, None)
    assert [e["path"] for e in top["entries"]] == [str(root.resolve())]
    inside = source_download.list_directories(cfg, str(root))
    assert [e["name"] for e in inside["entries"]] == ["a", "b"]  # no file.txt, no sizes
    assert inside["parent"] is None  # a root has no parent to climb to
    child = source_download.list_directories(cfg, str(root / "a"))
    assert child["parent"] == str(root.resolve())
    pre = source_download.preflight(cfg, str(root / "new"))
    assert pre["exists"] is False and pre["writable"] is True and pre["free_bytes"] > 0


def test_no_roots_configured_refuses_everything_and_browse_is_empty(tmp_path, monkeypatch, s3):
    server, _ = s3
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(_config_payload(tmp_path, server, roots=[])), encoding="utf-8")
    cfg = load_config(str(cfg_path))
    assert source_download.list_directories(cfg, None)["entries"] == []
    with pytest.raises(source_download.DownloadRefused) as exc:
        source_download.resolve_under_root(cfg, str(tmp_path))
    assert exc.value.code == "no_download_roots"


# ── the job, the happy path, the switch on completion ──────────────────────────────────────────

def test_download_lands_every_file_writes_the_manifest_and_switches_the_source_only_on_completion(env):
    cfg, client, root, server = env["cfg"], env["client"], env["root"], env["server"]
    before = sourceconfig.effective_source(cfg, "pixel_area")
    assert before.source_kind == "s3"
    # the cost warning must be acknowledged
    refused = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": False})
    assert refused.status_code == 422 and refused.json()["detail"] == "cost_not_acknowledged"
    r = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    assert r.status_code == 200
    job = r.json()
    assert job["state"] == "queued" and job["destination"] == str((root / "gnw").resolve())
    # a second concurrent download of the same dataset is refused by name
    dup = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw2"), "acknowledge_cost": True})
    assert dup.status_code == 422 and dup.json()["detail"] == "download_active"
    # UNTIL every file has landed the source is still S3
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "s3"

    ran = source_download.run_download_pass(cfg)
    assert ran == job["job_id"]
    done = client.get("/api/settings/sources/pixel_area/download").json()
    assert done["state"] == "done"
    assert done["files_done"] == done["files_total"] == 5
    assert done["bytes_done"] == done["bytes_total"] == 4 * 3000 + 37
    assert server.requester_pays_seen > 0  # the listing/copies declared requester-pays
    # each download lands in its OWN versioned directory under the destination
    # (<stem>.<UTC stamp>.zarr), never in an earlier version's
    copies = sorted((root / "gnw").iterdir())
    assert len(copies) == 1 and copies[0].name.startswith("pixel.") and copies[0].name.endswith(".zarr")
    copy_dir = copies[0]
    assert (copy_dir / "c" / "0" / "3").stat().st_size == 3000
    manifest = json.loads((copy_dir / source_download.MANIFEST_NAME).read_text())
    assert manifest["files_total"] == 5 and manifest["source_uri"] == "s3://fake-gnw/pixel.zarr"
    # the per-dataset switch: pixel_area now reads the local copy; nothing else changed
    after = sourceconfig.effective_source(cfg, "pixel_area")
    assert after.source_kind == "local" and after.location == str(copy_dir.resolve()) if copy_dir.is_symlink() else after.location == str(copy_dir)
    item = next(s for s in client.get("/api/settings/sources").json()["sources"] if s["cfg_key"] == "pixel_area")
    assert item["source_kind"] == "local"
    assert item["local_copy"]["files_total"] == 5
    assert item["local_copy"]["source_uri"] == "s3://fake-gnw/pixel.zarr"
    # no credential anywhere in the row or the manifest
    dump = json.dumps(done) + json.dumps(manifest)
    assert "fake-secret" not in dump and "fake-key-id" not in dump


def test_interrupted_download_is_notified_not_auto_resumed_and_elective_resume_keeps_landed_bytes(env, monkeypatch):
    cfg, client, root = env["cfg"], env["client"], env["root"]
    r = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    job_id = r.json()["job_id"]
    # the process dies after two files: simulate by making the copy of the third file raise
    copies = {"n": 0}
    real_copy = source_download._copy_one

    def flaky(fs, remote, local):
        copies["n"] += 1
        if copies["n"] == 3:
            raise ConnectionError("link dropped")
        return real_copy(fs, remote, local)

    monkeypatch.setattr(source_download, "_copy_one", flaky)
    source_download.run_download_pass(cfg)
    failed = source_download.get_job(cfg, job_id)
    assert failed["state"] == "failed" and failed["error_code"] == "copy_failed"
    assert failed["files_done"] == 2 and failed["bytes_done"] > 0
    assert "link dropped" not in json.dumps(failed)  # exception text never persisted
    # the source is STILL S3: analyses keep using the remote until the copy is complete
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "s3"
    # a process restart marks a row left running as interrupted; nothing resumes by itself
    source_download._update(cfg, job_id, state="running")
    assert source_download.recover_on_startup(cfg) == 1
    assert source_download.get_job(cfg, job_id)["state"] == "interrupted"
    assert source_download.run_download_pass(cfg) is None  # nothing queued: NO auto-resume
    # the user elects to resume: the two landed files are skipped (file-granular offset), the rest copied
    monkeypatch.setattr(source_download, "_copy_one", real_copy)
    res = client.post(f"/api/settings/sources/pixel_area/download/{job_id}/resume")
    assert res.status_code == 200 and res.json()["state"] == "queued"
    copies["n"] = 0
    counted = {"n": 0}

    def counting(fs, remote, local):
        counted["n"] += 1
        return real_copy(fs, remote, local)

    monkeypatch.setattr(source_download, "_copy_one", counting)
    source_download.run_download_pass(cfg)
    done = source_download.get_job(cfg, job_id)
    assert done["state"] == "done" and done["files_done"] == 5
    assert counted["n"] == 3  # only the three files that had not landed were fetched
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "local"


def test_pause_and_cancel_are_observed_between_files(env, monkeypatch):
    cfg, client, root = env["cfg"], env["client"], env["root"]
    job_id = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True}).json()["job_id"]
    real_copy = source_download._copy_one

    def pause_after_first(fs, remote, local):
        real_copy(fs, remote, local)
        if not getattr(pause_after_first, "done", False):
            pause_after_first.done = True
            assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/pause").json()["state"] == "pausing"

    monkeypatch.setattr(source_download, "_copy_one", pause_after_first)
    source_download.run_download_pass(cfg)
    paused = source_download.get_job(cfg, job_id)
    assert paused["state"] == "paused" and paused["files_done"] == 1
    # a paused job resumes electively (the landed bytes are kept) ...
    assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/resume").status_code == 200
    monkeypatch.setattr(source_download, "_copy_one", real_copy)
    source_download.run_download_pass(cfg)
    assert source_download.get_job(cfg, job_id)["state"] == "done"
    assert client.post(f"/api/settings/sources/pixel_area/download/{job_id}/resume").status_code == 422  # a done one cannot
    # ... while a cancelled (Stopped) one cannot: Stop discards the partial copy and the
    # next download starts over (tests/core/test_source_download_update_all_and_stop.py covers the discard)
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config({"source_kind": "s3", "location": "s3://fake-gnw/pixel.zarr", "requester_pays": True}))
    job2 = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True}).json()["job_id"]
    cancelled = client.post(f"/api/settings/sources/pixel_area/download/{job2}/cancel").json()
    assert cancelled["state"] == "cancelled"
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "s3"
    res = client.post(f"/api/settings/sources/pixel_area/download/{job2}/resume")
    assert res.status_code == 422 and res.json()["detail"] == "not_resumable"


def test_destination_outside_roots_and_non_s3_source_are_refused_by_name(env):
    cfg, client, outside = env["cfg"], env["client"], env["outside"]
    r = client.post("/api/settings/sources/pixel_area/download", json={"destination": str(outside), "acknowledge_cost": True})
    assert r.status_code == 422 and r.json()["detail"] == "not_under_download_root"
    sourceconfig.persist_source(cfg, "sbtn_area", sourceconfig.parse_source_config({"source_kind": "local", "location": "/tmp/none.zarr"}))
    r2 = client.post("/api/settings/sources/sbtn_area/download", json={"destination": str(env["root"]), "acknowledge_cost": True})
    assert r2.status_code == 422 and r2.json()["detail"] == "source_not_s3"


# ── size: manifest first, billed listing only on request ───────────────────────────────────────

def test_size_is_unknown_until_asked_then_billed_listing_then_manifest_after_a_copy(env):
    cfg, client, root, server = env["cfg"], env["client"], env["root"], env["server"]
    n0 = len(server.requests)
    unknown = client.get("/api/settings/sources/pixel_area/size").json()
    assert unknown["method"] == "unknown" and unknown["bytes"] is None
    assert len(server.requests) == n0  # no billed call without the explicit press
    listed = client.get("/api/settings/sources/pixel_area/size", params={"listing": "1"}).json()
    assert listed["method"] == "listing" and listed["billed"] is True and listed["bytes"] == 4 * 3000 + 37
    assert len(server.requests) > n0
    client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    source_download.run_download_pass(cfg)
    n1 = len(server.requests)
    from_manifest = client.get("/api/settings/sources/pixel_area/size").json()
    assert from_manifest["method"] == "manifest" and from_manifest["bytes"] == 4 * 3000 + 37 and from_manifest["billed"] is False
    assert len(server.requests) == n1  # the manifest answer cost nothing


# ── update awareness names the changed dataset ─────────────────────────────────────────────────

def test_update_check_that_cannot_read_the_manifest_is_check_failed_and_never_downloads(env, s3):
    """The update check compares the copy's manifest ENTRY (location + hash +
    updatetime), not a listing of the old path — the ordered comparison itself is covered in
    tests/core/test_dataset_source_core.py. Here: this bucket has no manifest, so the check could not look — it
    says CHECK FAILED by name, never "up to date", and nothing downloads by itself."""
    cfg, client, root = env["cfg"], env["client"], env["root"]
    assert client.get("/api/settings/sources/updates", params={"check": "1"}).json()["datasets"] == []  # no copy yet
    client.post("/api/settings/sources/pixel_area/download", json={"destination": str(root / "gnw"), "acknowledge_cost": True})
    source_download.run_download_pass(cfg)
    res = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    entry = next(d for d in res["datasets"] if d["cfg_key"] == "pixel_area")
    assert entry["state"] == "check_failed" and entry["changed"] is None and entry["error_code"] == "check_failed"
    assert entry["failure_cause"] == "manifest_unreadable"
    assert sourceconfig.effective_source(cfg, "pixel_area").source_kind == "local"
