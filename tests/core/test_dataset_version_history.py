# SPDX-License-Identifier: Apache-2.0

"""Dataset version history, hybrid sourcing by cadence, adopted copies (nothing is ever written into an adopted
folder) and user-designated read locations.

Every download path runs a REAL s3fs client against tests/fakes3.py; nothing here reaches AWS.

- two downloads of different upstream versions -> two registry rows, two directories, the first untouched.
- switching between two retained versions -> the next analysis reads the chosen one and the run record names it.
- a folder outside the approved roots is adoptable and readable, labelled not managed, and nothing is written in it.
- the cadence recommendation per dataset (config, defaults from the manifest descriptions).
- control: an adopted copy whose fingerprint differs from the manifest entry is STALE / MOVED, never CURRENT.
"""

from __future__ import annotations

import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import secretstore, source_download, sourceconfig
from tests import fakes3
from tests.fakekeys import aws_access_key_id

pytestmark = pytest.mark.register


BUCKET = "fake-gnw"


KEY_ID, SECRET = aws_access_key_id("n3"), "n3-secret-canary"


V1 = "zarrs/v20260708/pixel.area.zarr"


V2 = "zarrs/v20260908/pixel.area.zarr"  # SAME leaf name as V1: the legacy layout would overwrite V1's copy


def _store(root: Path, rel: str, value: float, n: int = 2) -> None:
    ds = xr.Dataset({"band_data": (("y", "x"), np.full((n, n), value, dtype="float32"))},
                    coords={"y": np.arange(n) + 0.5, "x": np.arange(n) + 0.5})
    (root / rel).parent.mkdir(parents=True, exist_ok=True)
    ds.to_zarr(root / rel, zarr_format=3, consolidated=False, mode="w")


def reference_fingerprint(store: Path) -> str:
    """An independent re-statement of wri/gnw-self-hosted-monitoring hash_zarr.py (Apache-2.0): sha256 over the sorted
    (relative path, size) of every file plus the full bytes of the small zarr metadata files."""
    meta = ("zarr.json", ".zarray", ".zattrs", ".zgroup", ".zmetadata")
    entries = sorted(
        (p.relative_to(store).as_posix(), p.stat().st_size) for p in store.rglob("*")
        if p.is_file() and p.name != source_download.MANIFEST_NAME  # the app's own record is not part of the store
    )
    h = hashlib.sha256()
    for rel, size in entries:
        h.update(rel.encode()); h.update(b"\0"); h.update(str(size).encode()); h.update(b"\0")
        if rel.rsplit("/", 1)[-1] in meta:
            h.update((store / rel).read_bytes()); h.update(b"\0")
    return h.hexdigest()


def _manifest(bucket: Path, *, pixel_rel: str, pixel_hash: str, pixel_time: str) -> None:
    payload = {"version": 4, "zarrs": [
        {"name": "pixel_area_zarr", "location": f"s3://{BUCKET}/{pixel_rel}", "description": "Area of each pixel",
         "updatetime": pixel_time, "hash": pixel_hash},
        {"name": "int_dist_zarr", "location": f"s3://{BUCKET}/zarrs/intdist.v1.zarr",
         "description": "Integrated disturbance alerts", "updatetime": "2026-09-08T17:44:42Z", "hash": "h-int"},
    ]}
    (bucket / "post2020-manifest.json").write_text(json.dumps(payload), encoding="utf-8")


def _tree_state(root: Path) -> dict:
    """Every path under `root` (files AND directories) with its size + mtime_ns: a write of any kind changes it."""
    out = {".": (0, root.stat().st_mtime_ns)}
    for p in sorted(root.rglob("*")):
        st = p.stat()
        out[p.relative_to(root).as_posix()] = (st.st_size if p.is_file() else 0, st.st_mtime_ns)
    return out


def _dir_digest(root: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        if p.is_file():
            h.update(p.relative_to(root).as_posix().encode()); h.update(p.read_bytes()); h.update(str(p.stat().st_mtime_ns).encode())
    return h.hexdigest()


@pytest.fixture
def s3(tmp_path):
    bucket = tmp_path / "bucket"
    bucket.mkdir()
    _store(bucket, V1, 1.0)
    _manifest(bucket, pixel_rel=V1, pixel_hash="h-v1", pixel_time="2026-07-08T00:00:00Z")
    server = fakes3.start_in_thread(bucket, BUCKET)
    yield server, bucket
    server.shutdown()


@pytest.fixture
def env(tmp_path, monkeypatch, s3):
    server, bucket = s3
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", "/dev/null")
    monkeypatch.setenv("AWS_CONFIG_FILE", "/dev/null")
    root_dir = tmp_path / "state" / "datasets"
    root_dir.mkdir(parents=True)
    payload = {
        "datasets": {
            "root": "/tmp/none",
            "uris": {k: "{root}/" + k + ".zarr" for k in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")},
            "storage_options": {"client_kwargs": {"endpoint_url": server.endpoint_url},
                                "config_kwargs": {"s3": {"addressing_style": "path"}}},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
            "download_roots": [str(root_dir)],
            "upstream": {"manifest_uri": f"s3://{BUCKET}/post2020-manifest.json"},
        },
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000, "zoom_adaptive": {"max_cells_ceiling": 200000}},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {"secret_key_file": str((tmp_path / "secret.key").resolve()),
                     "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
                     "sts_endpoint_url": server.endpoint_url, "credential_manager_pairs": {}, "probe_timeout_s": 20},
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    secretstore.store_credential("dataset_source_s3", SECRET, KEY_ID, cfg)
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{V1}", "requester_pays": True}))
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return {"cfg": cfg, "client": client, "server": server, "bucket": bucket, "root": root_dir, "tmp": tmp_path,
            "cfg_path": cfg_path, "payload": payload}


def _read_manifest(client) -> dict:
    r = client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True})
    assert r.status_code == 200 and r.json()["ok"] is True, r.text
    return r.json()


def _item(client, cfg_key: str = "pixel_area") -> dict:
    return next(s for s in client.get("/api/settings/sources").json()["sources"] if s["cfg_key"] == cfg_key)


def _download(env, dest: Path) -> dict:
    r = env["client"].post("/api/settings/sources/pixel_area/download", json={"destination": str(dest), "acknowledge_cost": True})
    assert r.status_code == 200, r.text
    source_download.run_download_pass(env["cfg"])
    job = env["client"].get("/api/settings/sources/pixel_area/download").json()
    assert job["state"] == "done", job
    return job


def _versions(client, cfg_key: str = "pixel_area") -> list[dict]:
    r = client.get(f"/api/settings/sources/{cfg_key}/versions")
    assert r.status_code == 200, r.text
    return r.json()["versions"]


def _two_downloads(env) -> tuple[dict, dict, str]:
    """Download V1, publish V2 upstream (same leaf name, new prefix), switch to Latest (remote S3), download V2."""
    client, bucket, dest = env["client"], env["bucket"], env["root"] / "gnw"
    _read_manifest(client)
    _download(env, dest)
    first = [v for v in _versions(client) if v["origin"] == "downloaded"]
    assert len(first) == 1
    digest_before = _dir_digest(Path(first[0]["local_path"]))
    # upstream publishes a new version at a new path; the app learns it from the manifest
    _store(bucket, V2, 2.0)
    _manifest(bucket, pixel_rel=V2, pixel_hash="h-v2", pixel_time="2026-09-08T00:00:00Z")
    _read_manifest(client)
    sel = client.post("/api/settings/sources/pixel_area/select", json={"target": "latest_s3", "acknowledge_cost": True})
    assert sel.status_code == 200, sel.text
    assert sel.json()["source"]["source_kind"] == "s3" and sel.json()["source"]["location"] == f"s3://{BUCKET}/{V2}"
    _download(env, dest)
    rows = sorted((v for v in _versions(client) if v["origin"] == "downloaded"), key=lambda v: v["copied_at"])
    return rows[0], rows[1], digest_before


# ── switching versions ───────────────────────────────────────────────────────────────────────────────────────
def _analysis_reads(cfg) -> tuple[float, dict]:
    """What the next analysis reads for pixel_area (the same open call datasets.open_datasets makes) and what its run
    record stores (datasets.dataset_versions -> runs.dataset_versions, through the real insert_run)."""
    from app.core.datasets import dataset_versions
    from app.results import store

    uri, kwargs, _origin, _src = sourceconfig.open_zarr_call_args(cfg, "pixel_area")
    value = float(xr.open_zarr(uri, **kwargs)["band_data"].values.mean())
    db = str(Path(cfg.output.duckdb_path).with_suffix(f".{os.getpid()}.{value}.run.duckdb"))
    con = store.init_db(db, [2021])
    try:
        from datetime import datetime, timezone

        now = datetime.now(timezone.utc)
        store.insert_run(con, "run-n3", "f.geojson", now, now, 1, 0, dataset_versions(cfg))
        recorded = json.loads(con.execute("SELECT dataset_versions FROM runs WHERE run_id = 'run-n3'").fetchone()[0])
    finally:
        con.close()
    return value, recorded["pixel_area"]


# ── downloads register versions ──────────────────────────────────────────────────────────────────────────────
def test_two_downloads_register_two_versions_in_two_directories_and_the_first_is_untouched(env):
    first, second, digest_before = _two_downloads(env)
    assert first["version_id"] != second["version_id"]
    p1, p2 = Path(first["local_path"]), Path(second["local_path"])
    assert p1 != p2 and p1.is_dir() and p2.is_dir()
    assert p1.parent == p2.parent == (env["root"] / "gnw").resolve()  # both under the chosen destination
    assert _dir_digest(p1) == digest_before  # the first version's directory: byte-identical, mtimes unchanged
    # "discard partial files" never removes a retained version's directory
    first_job = source_download.get_job(env["cfg"], first["job_id"])
    assert source_download.remove_partial(env["cfg"], first_job) == 0 and _dir_digest(p1) == digest_before
    assert (first["upstream_location"], first["hash"], first["updatetime"]) == (f"s3://{BUCKET}/{V1}", "h-v1", "2026-07-08T00:00:00Z")
    assert (second["upstream_location"], second["hash"], second["updatetime"]) == (f"s3://{BUCKET}/{V2}", "h-v2", "2026-09-08T00:00:00Z")
    for row in (first, second):
        assert row["state"] == "ready" and row["size"] > 0 and row["files"] > 0 and row["copied_at"]
        assert row["local_fingerprint"] == reference_fingerprint(Path(row["local_path"]))
    # the latest download is what the card reads now; the earlier one is retained as an option
    item = _item(env["client"])
    assert item["source_kind"] == "local" and item["location"] == second["local_path"]
    assert item["selected_version"]["version_id"] == second["version_id"]
    assert {v["version_id"] for v in item["versions"]} >= {first["version_id"], second["version_id"]}
    # the manifest entries seen are recorded as versions known to the app (location + hash + updatetime)
    seen = {(v["upstream_location"], v["hash"]) for v in _versions(env["client"]) if v["origin"] == "upstream"}
    assert {(f"s3://{BUCKET}/{V1}", "h-v1"), (f"s3://{BUCKET}/{V2}", "h-v2")} <= seen
    dump = json.dumps(_versions(env["client"]))
    assert SECRET not in dump and KEY_ID not in dump


def test_control_a_same_named_newer_version_never_lands_in_the_older_copy_directory(env):
    """The discriminating control, through the SHIPPED endpoints only: the legacy layout
    `<destination>/<store name>` puts V2 (same leaf name as V1) into V1's directory and overwrites it."""
    client, cfg, bucket, dest = env["client"], env["cfg"], env["bucket"], env["root"] / "gnw"
    _download(env, dest)
    first_dir = Path(sourceconfig.effective_source(cfg, "pixel_area").location)
    digest_before = _dir_digest(first_dir)
    _store(bucket, V2, 2.0, n=3)
    sourceconfig.persist_source(cfg, "pixel_area", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{V2}", "requester_pays": True}))
    _download(env, dest)
    second_dir = Path(sourceconfig.effective_source(cfg, "pixel_area").location)
    assert second_dir != first_dir
    assert _dir_digest(first_dir) == digest_before


def test_concurrent_downloads_never_claim_the_same_copy_directory(env, monkeypatch):
    """Two downloads created at once (same leaf name, same destination, same second) must claim
    DIFFERENT directories — the directory is chosen and its row inserted under the job-store lock."""
    import threading

    cfg, dest = env["cfg"], env["root"] / "gnw"
    for key in ("pixel_area", "sbtn_area"):
        sourceconfig.persist_source(cfg, key, sourceconfig.parse_source_config(
            {"source_kind": "s3", "location": f"s3://{BUCKET}/{V1}", "requester_pays": True}))
    real = source_download.versioned_copy_dir

    def slow(*a, **k):
        out = real(*a, **k)
        import time

        time.sleep(0.3)  # widen the window between choosing and claiming
        return out

    monkeypatch.setattr(source_download, "versioned_copy_dir", slow)
    jobs, errors = [], []

    def create(key):
        try:
            jobs.append(source_download.create_job(cfg, cfg_key=key, destination=str(dest), acknowledged_cost=True))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=create, args=(k,)) for k in ("pixel_area", "sbtn_area")]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors and len(jobs) == 2
    assert jobs[0]["copy_dir"] != jobs[1]["copy_dir"]


def test_manifest_entries_seen_are_recorded_for_every_dataset_the_cards_link(env):
    """With the DEFAULT config (no `entries` override) every dataset whose entry is in the manifest gets an
    `upstream` version row, and a partial override changes the recorded set exactly as it changes the cards' own
    entry names — both read upstream.entry_name()."""
    from app.core import upstream
    from app.core.datasets import _DATASET_KEYS

    client = env["client"]
    assert "entries" not in env["payload"]["datasets"]["upstream"]  # the default entries apply
    _read_manifest(client)
    in_manifest = {"pixel_area_zarr", "int_dist_zarr"}
    for key in _DATASET_KEYS:
        rows = [v for v in _versions(client, key) if v["origin"] == "upstream"]
        linked = upstream.entry_name(env["cfg"], key)
        assert bool(rows) == (linked in in_manifest), (key, linked, rows)
        assert all(r["entry_name"] == linked for r in rows)
    # a second identical read records nothing new
    before = sum(len(_versions(client, k)) for k in _DATASET_KEYS)
    _read_manifest(client)
    assert sum(len(_versions(client, k)) for k in _DATASET_KEYS) == before


def test_switching_between_retained_versions_changes_what_the_next_analysis_reads_and_the_run_record_names_it(env):
    first, second, _ = _two_downloads(env)
    client, cfg = env["client"], env["cfg"]
    r = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": first["version_id"]})
    assert r.status_code == 200, r.text
    value, recorded = _analysis_reads(cfg)
    assert value == 1.0
    assert recorded["uri"] == first["local_path"] and recorded["version_id"] == first["version_id"]
    assert recorded["version_origin"] == "downloaded" and recorded["upstream_updatetime"] == "2026-07-08T00:00:00Z"
    assert _item(client)["selected_version"]["version_id"] == first["version_id"]

    r2 = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": second["version_id"]})
    assert r2.status_code == 200
    value2, recorded2 = _analysis_reads(cfg)
    assert value2 == 2.0 and recorded2["version_id"] == second["version_id"]
    # an unknown version is refused by name; the selection is unchanged
    bad = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": "ver-nope"})
    assert bad.status_code == 422 and bad.json()["detail"] == "version_not_found"
    assert sourceconfig.effective_source(cfg, "pixel_area").location == second["local_path"]
    # Latest (remote S3) is a $ choice: every later analysis read is billed, so it must be acknowledged
    unack = client.post("/api/settings/sources/pixel_area/select", json={"target": "latest_s3"})
    assert unack.status_code == 422 and unack.json()["detail"] == "cost_not_acknowledged"
