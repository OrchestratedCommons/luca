# SPDX-License-Identifier: Apache-2.0

"""A new list checks WRI's list exactly as a rerun does, and Check for updates covers datasets read from WRI's storage.

The fake S3 bucket and the fixture are the rerun check's own (tests/ingest/test_rerun_checks_wri_list.py), so this
file proves the SAME check, refusal and move rule are reused rather than copied.
"""

from __future__ import annotations

import urllib.parse
from pathlib import Path

import pytest

from app.core import profiles, sourceconfig, upstream
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - `env` is a fixture pytest must see
    BUCKET,
    NEW_REL,
    OLD_REL,
    OTHER_REL,
    _geojson,
    _lists,
    _manifest,
    _original,
    _read_list,
    _run,
    _switch_int_dist,
    _wait,
    env,
)


def _upload_new(client, *, data: dict | None = None) -> dict:
    body = {"list_name": "Plots", "commodity": "soy", **(data or {})}
    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(2), "application/geo+json")}, data=body)
    assert r.status_code == 202, r.text
    started = r.json()
    st = _wait(client, started["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{started['job_id']}/commit").status_code == 201
    return started


# ── T1: a new list reads Settings exactly and makes no list read or move ─────────────────────────────────────
def test_a_new_list_reads_settings_and_makes_no_list_read_or_move(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    before = {p: (p.read_bytes() if p.exists() else None) for p in (
        Path(cfg.datasets.source_store_path), upstream.following_path(cfg), upstream.snapshot_path(cfg))}
    env["server"].requests.clear()

    started = _upload_new(client)
    manifest_requests = [r for r in env["server"].requests
                         if "post2020-manifest.json" in urllib.parse.unquote(r["path"])]
    assert manifest_requests == []
    assert "list_check" not in started
    new = _lists(client)[started["list_id"]]
    assert "list_check" not in new["data_used"]
    used = {d["dataset"]: d for d in new["data_used"]["datasets"]}
    assert used["int_dist"]["where"] == "s3"
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert {p: (p.read_bytes() if p.exists() else None) for p in before} == before


# ── T2: a new list needs no list read even when WRI's list cannot be read ─────────────────────────────────────
def test_a_new_list_with_an_unreadable_wri_list_still_reads_settings(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    (bucket / "post2020-manifest.json").unlink()
    before_lists = set(_lists(client))

    started = _upload_new(client)
    assert "list_check" not in started
    new = _lists(client)[started["list_id"]]
    assert set(_lists(client)) == before_lists | {started["list_id"]}
    used = {d["dataset"]: d for d in new["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert "list_check" not in new["data_used"]


# ── T3: readiness states the local read and setup, with no list-check cost or candidates ────────────────────
def test_readiness_carries_the_last_read_and_setup_without_a_request(env):
    cfg, client = env["cfg"], env["client"]
    _switch_int_dist(cfg, OLD_REL)
    previous = _read_list(env)
    env["server"].requests.clear()

    ready = client.get("/api/uploads/readiness").json()
    assert env["server"].requests == []
    assert ready["list_checked_at"] == previous["read_at"]
    assert ready["setup"] == {"kind": "none", "name": None}
    assert "list_check_cost" not in ready and "follow_candidates" not in ready


# ── T4: Check for updates covers S3, and an explicit older edition no longer moves ────────────────────────────
def test_updates_cover_s3_and_an_explicit_older_edition_does_not_move(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert body["list_ok"] is True and body["list_read_at"]
    entry = next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")
    assert entry["source_kind"] == "s3"
    assert entry["state"] == "moved" and entry["changed"] is True
    assert entry["moves_on_next_run"] is True

    # The user stores an explicitly older edition: following ends even though the read stays fresh.
    _switch_int_dist(cfg, OTHER_REL)
    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    entry = next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")
    assert body["list_ok"] is True
    assert entry["state"] == "moved" and entry["changed"] is True
    assert entry["moves_on_next_run"] is False


# ── T5: a failed read is never up to date ─────────────────────────────────────────────────────────────────────
def test_updates_when_the_read_fails_name_the_cause_and_claim_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    previous = _read_list(env)
    (bucket / "post2020-manifest.json").unlink()

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert body["list_ok"] is False
    assert body["list_failure_cause"]
    assert body["list_read_at"] == previous["read_at"]
    entry = next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")
    assert entry["state"] == "check_failed" and entry["changed"] is None
    assert entry["failure_cause"] and entry["moves_on_next_run"] is False


# ── T7: a read that does not move keeps following; the next run moves nothing ───────────────────────────────
def test_a_check_that_does_not_move_keeps_following_and_the_next_rerun_moves_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    entry = next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")
    assert entry["moves_on_next_run"] is True
    before = Path(cfg.datasets.source_store_path).read_bytes()

    started = _run(client, lid)
    assert "list_check" not in started
    assert _lists(client)[started["list_id"]]["data_used"].get("list_check") is None
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_a_check_that_does_not_move_keeps_following_and_the_next_new_list_moves_nothing(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    entry = next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")
    assert entry["moves_on_next_run"] is True
    before = Path(cfg.datasets.source_store_path).read_bytes()

    started = _upload_new(client)
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


# ── C3a: EVERY read that does not move a following path keeps it following ────────────────────────────────────
def test_a_plain_check_that_does_not_move_keeps_following_and_the_next_rerun_moves_nothing(env):
    """Check for updates WITHOUT s3 makes no list request; the saved list keeps following and the next rerun moves nothing."""
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    body = client.get("/api/settings/sources/updates", params={"check": "1"}).json()
    assert "list_ok" not in body  # no s3=1: exactly the old body

    started = _run(client, lid)
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"


def test_the_credential_tests_manifest_read_keeps_following_and_the_next_new_list_moves_nothing(env):
    """The Settings manifest read (the credential test's read) must not silently stop following either."""
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    r = client.post("/api/settings/upstream/manifest", json={"acknowledge_requester_pays": True})
    assert r.status_code == 200 and r.json()["ok"] is True
    before = Path(cfg.datasets.source_store_path).read_bytes()

    started = _upload_new(client)
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_an_explicit_source_choice_ends_following(env):
    """A user's stored path is the 5a rule's end: after an explicit older edition, no later run moves it."""
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert next(d for d in body["datasets"] if d["cfg_key"] == "int_dist")["moves_on_next_run"] is True

    _switch_int_dist(cfg, OTHER_REL)  # an explicit source write clears the mark
    before = Path(cfg.datasets.source_store_path).read_bytes()
    started = _run(client, lid)
    assert "list_check" not in started
    used = {d["dataset"]: d for d in _lists(client)[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OTHER_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


# ── F1: a failed start writes nothing ───────────────────────────────────────────────────────────────────────
def test_a_failed_start_writes_nothing(env):
    """A switch-on start whose list read fails is refused by name and leaves every Settings file byte-identical."""
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    (bucket / "post2020-manifest.json").unlink()
    paths = (Path(cfg.datasets.source_store_path), upstream.following_path(cfg),
             upstream.snapshot_path(cfg), profiles.store_path(cfg))
    before = {p: (p.read_bytes() if p.exists() else None) for p in paths}
    before_lists = set(_lists(client))

    r = client.post(f"/api/lists/{lid}/rerun",
                    json={"acknowledge_cost": True, "switch_to_latest": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "RERUN_LIST_CHECK_FAILED"
    assert {p: (p.read_bytes() if p.exists() else None) for p in paths} == before
    assert set(_lists(client)) == before_lists
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"


# ── F3: s3=1 reports the list outcome even with no copies and no S3-backed keys ─────────────────────────────
def test_s3_check_always_reports_the_list_outcome(env):
    cfg, client = env["cfg"], env["client"]
    # Every dataset reads its local store, and nothing has been downloaded: no copies, no S3-backed keys.
    assert not any(sourceconfig.effective_source(cfg, k).source_kind == "s3" for k in ("int_dist", "tcl_year"))

    body = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"}).json()
    assert "list_ok" in body and "list_read_at" in body and "list_failure_cause" in body
    assert body["list_ok"] is True
    assert body["list_read_at"]
    assert body["list_failure_cause"] is None


# ── F4: a refusal before the check neither reads nor moves ─────────────────────────────────────────────────
def test_a_cap_refusal_after_the_early_check_never_reads_or_moves(env, monkeypatch):
    """The atomic insert can lose a race the early in-flight check won. That refusal must come before the list
    check, otherwise the upload is refused after a billed read and a moved source."""
    from app import ingest

    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    env["server"].requests.clear()
    monkeypatch.setattr(ingest, "create_job", lambda *_a, **_k: False)  # the cap filled after the early check

    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(2), "application/geo+json")},
                    data={"list_name": "Plots"})
    assert r.status_code == 503, r.text
    manifest_requests = [x for x in env["server"].requests
                         if "post2020-manifest.json" in urllib.parse.unquote(x["path"])]
    assert manifest_requests == []
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
