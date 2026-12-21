# SPDX-License-Identifier: Apache-2.0
"""The run setup and per-dataset rows are stated before consent, without a request.

The fake S3 bucket and fixture are the WRI list-check tests' own, so this file proves the disclosure reads the
same source list, the same saved WRI list and the one resolver.
"""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from app.core import profiles, secretstore, sourceconfig, upstream
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - `env` is a fixture pytest must see
    BUCKET,
    NEW_REL,
    OLD_REL,
    OTHER_REL,
    TCL_REL,
    _follow_latest_profile,
    _geojson,
    _lists,
    _manifest,
    _original,
    _read_list,
    _run,
    _switch_int_dist,
    _VARS,
    _wait,
    _write,
    env,
)

pytestmark = pytest.mark.register


def _preview(client, list_id: str, **params) -> dict:
    r = client.get(f"/api/lists/{list_id}/rerun/preview", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _readiness(client) -> dict:
    r = client.get("/api/uploads/readiness")
    assert r.status_code == 200, r.text
    return r.json()


def _row(body: dict, dataset: str = "int_dist") -> dict | None:
    return next((r for r in body["dataset_rows"] if r["dataset"] == dataset), None)


def _manifest_all(bucket, int_rel: str = OLD_REL) -> None:
    """A manifest that names every main dataset, so the built-in Latest profile can be loaded."""
    from app.core.datasets import _DATASET_KEYS

    names = {
        "pixel_area": "pixel_area_zarr",
        "sbtn_area": "sbtn_area_zarr",
        "jrc_area": "jrc_area_zarr",
        "int_dist": "int_dist_zarr",
        "tcl_drivers": "tcl_drivers_zarr",
        "tcl_year": "tcl_zarr",
    }
    assert set(names) == set(_DATASET_KEYS)
    zarrs = []
    for key, name in names.items():
        rel = int_rel if key == "int_dist" else (TCL_REL if key == "tcl_year" else f"zarrs/{name}.zarr")
        zarrs.append({"name": name, "location": f"s3://{BUCKET}/{rel}", "updatetime": "2026-11-01T00:00:00Z"})
    (bucket / "post2020-manifest.json").write_text(
        __import__("json").dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")


# ── T1: no setup, and the stored path is the last list's edition ───────────────────────────────────────────────
def test_no_setup_lists_the_last_lists_edition_without_a_request(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    env["server"].requests.clear()

    con = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    try:
        raw = json.loads(con.execute(
            "SELECT dataset_version FROM lists WHERE list_id = ?", [lid]).fetchone()[0])
    finally:
        con.close()
    expected_last_from = raw["int_dist"]["source_kind"]
    assert expected_last_from == "local"

    body = _preview(client, lid)
    assert body["setup"] == {"kind": "none", "name": None}
    row = _row(body)
    assert row == {"dataset": "int_dist", "group": "main", "marked": True, "reason": None,
                   "current_edition": f"s3://{BUCKET}/{OLD_REL}",
                   "list_edition": f"s3://{BUCKET}/{OLD_REL}",
                   "last_edition": str((env["root"] / "int_dist.zarr").resolve()),
                   "last_date": None,
                   "this_edition": f"s3://{BUCKET}/{OLD_REL}",
                   "this_date": "2026-11-01",
                   "newer": True,
                   "from": "s3",
                   "last_from": expected_last_from}
    for r in body["dataset_rows"]:
        assert "last_from" in r and "last_from_" not in r
    local_row = _row(body, "pixel_area")
    assert local_row["marked"] is False and local_row["reason"] == "local"
    assert "follow_candidates" not in body
    assert env["server"].requests == []

    ready = _readiness(client)
    assert ready["setup"] == {"kind": "none", "name": None}
    assert "list_check_cost" not in ready and "follow_candidates" not in ready
    assert env["server"].requests == []

    # The same answer when the WRI key is missing (the DATASETS_KEY_MISSING readiness branch).
    assert secretstore.delete_credential("dataset_source_s3", cfg) is True
    missing = _readiness(client)
    assert (missing["ready"], missing["code"]) == (False, "DATASETS_KEY_MISSING")
    assert missing["setup"] == {"kind": "none", "name": None}
    assert env["server"].requests == []


# ── T2: an applied follow-latest saved setup ────────────────────────────────────────────────────────────────────
def test_an_applied_saved_setup_is_named_and_marks_the_listed_s3_dataset(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _follow_latest_profile(cfg)
    env["server"].requests.clear()

    body = _preview(client, lid)
    assert body["setup"] == {"kind": "saved", "name": "follow"}
    assert _row(body)["marked"] is True
    assert _readiness(client)["setup"] == {"kind": "saved", "name": "follow"}
    assert env["server"].requests == []


# ── T3: a hand edit after loading ───────────────────────────────────────────────────────────────────────────────
def test_a_hand_edit_reads_modified_and_names_both_editions(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _follow_latest_profile(cfg)
    _switch_int_dist(cfg, OTHER_REL)          # the user's hand choice after loading the profile
    assert profiles.active_state(cfg) == "modified"
    env["server"].requests.clear()

    body = _preview(client, lid)
    assert body["setup"] == {"kind": "modified", "name": "follow"}
    row = _row(body)
    assert row["marked"] is True
    assert row["current_edition"] == f"s3://{BUCKET}/{OTHER_REL}"
    assert row["list_edition"] == f"s3://{BUCKET}/{OLD_REL}"
    assert _readiness(client)["setup"] == {"kind": "modified", "name": "follow"}
    assert env["server"].requests == []


# ── T4: Latest (manifest) applied through the settings route ───────────────────────────────────────────────────
def test_latest_applied_through_the_load_path_is_reported_as_latest(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _manifest_all(bucket)
    _read_list(env)
    env["server"].requests.clear()

    r = client.post("/api/settings/profiles/apply",
                    json={"name": profiles.LATEST, "acknowledge_cost": True})
    assert r.status_code == 200, r.text
    assert env["server"].requests == []

    body = _preview(client, lid)
    assert body["setup"] == {"kind": "latest", "name": profiles.LATEST}
    assert _readiness(client)["setup"] == {"kind": "latest", "name": profiles.LATEST}
    assert env["server"].requests == []


# ── T5: marked datasets read the fresh list edition for this run, Settings untouched ───────────────────────────
def test_marked_dataset_reads_named_edition_for_this_run_and_settings_never_change(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    listed = [r["dataset"] for r in _preview(client, lid)["dataset_rows"] if r["marked"]]
    assert listed == ["int_dist"]

    _manifest(bucket, NEW_REL, tcl=True)
    before = Path(cfg.datasets.source_store_path).read_bytes()
    started = _run(client, lid, switch_to_latest=True)
    check = _lists(client)[started["list_id"]]["data_used"]["list_check"]
    assert check["moved"] == []
    used = {d["dataset"]: d for d in _lists(client)[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_a_switch_off_run_leaves_an_explicit_older_edition_as_settings_says(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OTHER_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    _read_list(env)

    started = _run(client, lid)
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OTHER_REL}"


# ── T6: a Check for updates read updates the saved-list editions in the rows; a run still reads Settings ───────
def test_a_check_for_updates_read_updates_the_rows_and_the_run_reads_settings(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    old_tcl_rel = "zarrs/tcl.old.zarr"
    _write(bucket / old_tcl_rel, _VARS["tcl_year"])
    _switch_int_dist(cfg, OLD_REL)
    sourceconfig.persist_source(cfg, "tcl_year", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{old_tcl_rel}", "requester_pays": True}))
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)

    checked = client.get("/api/settings/sources/updates", params={"check": "1", "s3": "1"})
    assert checked.status_code == 200, checked.text
    entry = next(d for d in checked.json()["datasets"] if d["cfg_key"] == "int_dist")
    assert entry["moves_on_next_run"] is True

    env["server"].requests.clear()
    body = _preview(client, lid)
    rows = {r["dataset"]: r for r in body["dataset_rows"] if r["reason"] != "local"}
    assert rows["int_dist"]["marked"] is True
    assert rows["int_dist"]["list_edition"] == f"s3://{BUCKET}/{NEW_REL}"
    assert rows["tcl_year"]["marked"] is True
    assert rows["tcl_year"]["list_edition"] == f"s3://{BUCKET}/{TCL_REL}"
    assert body["setup"] == {"kind": "none", "name": None}
    assert env["server"].requests == []
    before = Path(cfg.datasets.source_store_path).read_bytes()

    started = _run(client, lid)
    assert "list_check" not in started
    used = {d["dataset"]: d for d in _lists(client)[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert used["tcl_year"]["location"].rstrip("/") == f"s3://{BUCKET}/{old_tcl_rel}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_a_profile_path_and_an_explicit_older_path_are_both_marked_when_listed_and_the_run_leaves_them(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    old_tcl_rel = "zarrs/tcl.old.zarr"
    _write(bucket / old_tcl_rel, _VARS["tcl_year"])
    _switch_int_dist(cfg, OLD_REL)
    sourceconfig.persist_source(cfg, "tcl_year", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/{old_tcl_rel}", "requester_pays": True}))
    _read_list(env)
    _follow_latest_profile(cfg)
    assert profiles.active_state(cfg) == "applied"

    rows = {r["dataset"]: r for r in _preview(client, lid)["dataset_rows"] if r["reason"] != "local"}
    assert rows["int_dist"]["marked"] is True and rows["tcl_year"]["marked"] is True

    _manifest(bucket, NEW_REL, tcl=True)
    before = Path(cfg.datasets.source_store_path).read_bytes()
    started = _run(client, lid)
    assert "list_check" not in started
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert sourceconfig.effective_source(cfg, "tcl_year").location.rstrip("/") == f"s3://{BUCKET}/{old_tcl_rel}"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before
