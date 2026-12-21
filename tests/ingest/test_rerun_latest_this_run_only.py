# SPDX-License-Identifier: Apache-2.0
"""The run-only Switch to Latest (manifest): one run reads WRI's list's editions without writing Settings.

Settings files (source store, following marks, loaded-setup state, saved WRI list) are compared byte for byte around
every run shape. The fake S3 bucket is tests/fakes3.py; nothing here reaches AWS.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import duckdb
import pytest

import app.core.engine as engine_mod
from app.config_datasets import ExtraManifestConfig
from app.core import cache_identity, profiles, sourceconfig, upstream
from tests.ingest.test_rerun_checks_wri_list import (  # noqa: F401 - `env` is a fixture pytest must see
    BUCKET,
    NEW_REL,
    OLD_REL,
    _VARS,
    _follow_latest_profile,
    _geojson,
    _lists,
    _manifest,
    _original,
    _read_list,
    _run,
    _switch_int_dist,
    _wait,
    _write,
    env,
)

pytestmark = pytest.mark.register

EF_ENTRIES = {
    "filtered_tcl_year": "filtered_tcl_zarr",
    "emis_co2": "forest_gross_emissions_co2",
    "emis_ch4": "forest_gross_emissions_ch4",
    "emis_n2o": "forest_gross_emissions_n2o",
}
EF_KEYS = list(EF_ENTRIES)
OLD_TCL_REL = "zarrs/tcl.old.zarr"


def _settings_bytes(cfg) -> dict[str, bytes | None]:
    paths = {
        "source_store": Path(cfg.datasets.source_store_path),
        "following": upstream.following_path(cfg),
        "profiles": profiles.store_path(cfg),
        "saved_list": upstream.snapshot_path(cfg),
    }
    return {name: (path.read_bytes() if path.exists() else None) for name, path in paths.items()}


def _raw_record(env, list_id: str, column: str = "dataset_version") -> dict:
    con = duckdb.connect(env["cfg"].output.duckdb_path, read_only=True)
    try:
        raw = con.execute(f"SELECT {column} FROM lists WHERE list_id = ?", [list_id]).fetchone()[0]
    finally:
        con.close()
    return json.loads(raw)


def _upload_new(client) -> dict:
    r = client.post("/api/uploads", files={"file": ("p.geojson", _geojson(2), "application/geo+json")},
                    data={"list_name": "Plots new", "commodity": "soy"})
    assert r.status_code == 202, r.text
    started = r.json()
    st = _wait(client, started["job_id"], terminal=("awaiting_commit", "error"))
    assert st["state"] == "awaiting_commit", st
    assert client.post(f"/api/uploads/{started['job_id']}/commit").status_code == 201
    return started


def _prepare(env):
    cfg, bucket = env["cfg"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    return lid


def _configure_ef(env) -> tuple[dict[str, str], dict[str, str]]:
    cfg, bucket = env["cfg"], env["bucket"]
    cfg.datasets.upstream.extra_manifests = [
        ExtraManifestConfig(uri=f"s3://{BUCKET}/ghg-manifest.json", entries=dict(EF_ENTRIES))]
    old_locs, new_locs = {}, {}
    zarrs = []
    for cfg_key, name in EF_ENTRIES.items():
        old_rel = f"zarrs/ef/{cfg_key}.old.zarr"
        new_rel = f"zarrs/ef/{cfg_key}.new.zarr"
        old_locs[cfg_key] = f"s3://{BUCKET}/{old_rel}"
        new_locs[cfg_key] = f"s3://{BUCKET}/{new_rel}"
        for rel in (old_rel, new_rel):
            _write(bucket / rel, {"band_data": ("float32", 1.0)})
        sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
            {"source_kind": "s3", "location": old_locs[cfg_key], "requester_pays": True}))
        zarrs.append({"name": name, "location": new_locs[cfg_key], "updatetime": "2026-12-01T00:00:00Z",
                      "hash": f"h-{cfg_key}-new"})
    (bucket / "ghg-manifest.json").write_text(json.dumps({"version": 1, "zarrs": zarrs}), encoding="utf-8")
    return old_locs, new_locs


# ── T1: Settings files are byte-identical after every run shape ─────────────────────────────────────────────
def test_t1_switch_off_in_place_writes_no_settings_file(env):
    lid = _prepare(env)
    before = _settings_bytes(env["cfg"])
    _run(env["client"], lid, mode="in_place")
    assert _settings_bytes(env["cfg"]) == before


def test_t1_switch_on_in_place_writes_no_settings_file(env):
    lid = _prepare(env)
    before = _settings_bytes(env["cfg"])
    started = _run(env["client"], lid, mode="in_place", switch_to_latest=True)
    assert _settings_bytes(env["cfg"]) == before
    used = {d["dataset"]: d for d in _lists(env["client"])[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"


def test_t1_switch_on_copy_writes_no_settings_file(env):
    lid = _prepare(env)
    before = _settings_bytes(env["cfg"])
    _run(env["client"], lid, switch_to_latest=True)
    assert _settings_bytes(env["cfg"]) == before


def test_t1_switch_on_failed_read_refused_writes_no_settings_file(env):
    lid = _prepare(env)
    (env["bucket"] / "post2020-manifest.json").unlink()
    before = _settings_bytes(env["cfg"])
    r = env["client"].post(f"/api/lists/{lid}/rerun",
                           json={"acknowledge_cost": True, "switch_to_latest": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "RERUN_LIST_CHECK_FAILED"
    assert _settings_bytes(env["cfg"]) == before


def test_t1_switch_on_with_the_earlier_list_writes_no_settings_file(env):
    lid = _prepare(env)
    previous = _read_list(env)          # the saved list now names NEW_REL
    (env["bucket"] / "post2020-manifest.json").unlink()
    before = _settings_bytes(env["cfg"])
    started = _run(env["client"], lid, switch_to_latest=True, use_list_from=previous["read_at"])
    assert _settings_bytes(env["cfg"]) == before
    used = {d["dataset"]: d for d in _lists(env["client"])[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"


def test_t1_add_emissions_factor_run_writes_no_settings_file(env):
    cfg = env["cfg"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _configure_ef(env)
    _read_list(env)
    before = _settings_bytes(cfg)
    started = _run(env["client"], lid, mode="in_place", add_analyses=["ef"], switch_to_latest=True)
    assert _settings_bytes(cfg) == before
    ef_record = _raw_record(env, started["list_id"], "ef_dataset_version")
    assert set(EF_KEYS) <= set(ef_record)


def test_t1_new_list_writes_no_settings_file(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    before = _settings_bytes(cfg)
    _upload_new(client)
    assert _settings_bytes(cfg) == before


# ── T2: marked reads the fresh named edition; local and absent read Settings ────────────────────────────────
def test_t2_marked_reads_fresh_edition_and_unmarked_reads_settings(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    old_tcl = f"s3://{BUCKET}/{OLD_TCL_REL}"
    _write(bucket / OLD_TCL_REL, _VARS["tcl_year"])
    sourceconfig.persist_source(cfg, "tcl_year", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": old_tcl, "requester_pays": True}))
    _read_list(env)                     # saved list names OLD_REL for int_dist
    _follow_latest_profile(cfg)         # a saved setup is active; the switch replaces int_dist only for this run
    _manifest(bucket, NEW_REL, tcl=False)   # fresh list names int_dist only (tcl_year absent)

    started = _run(client, lid, switch_to_latest=True)
    raw = _raw_record(env, started["list_id"])
    used = {d["dataset"]: d for d in _lists(client)[started["list_id"]]["data_used"]["datasets"]}
    assert used["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert used["tcl_year"]["location"].rstrip("/") == old_tcl
    assert used["pixel_area"]["where"] == "local"
    assert used["pixel_area"]["location"] == str(env["root"] / "pixel_area.zarr")
    assert raw["__vintage__"]["switch_to_latest"] is True
    assert raw["__vintage__"]["list_check"]["moved"] == []
    assert raw["int_dist"]["profile_name"] is None
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"


# ── T3: the four emissions factor datasets are marked and read the named edition ────────────────────────────
def test_t3_emissions_factor_datasets_are_marked_and_read_named_edition(env):
    cfg, client = env["cfg"], env["client"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _configure_ef(env)
    _read_list(env)
    env["server"].requests.clear()

    preview = client.get(f"/api/lists/{lid}/rerun/preview",
                         params={"add_analyses": "ef", "switch_to_latest": "true"}).json()
    assert env["server"].requests == []
    rows = {r["dataset"]: r for r in preview["dataset_rows"]}
    assert all(rows[k]["group"] == "emissions_factor" and rows[k]["marked"] is True for k in EF_KEYS)
    assert rows["pixel_area"]["group"] == "main" and rows["pixel_area"]["reason"] == "local"

    started = _run(client, lid, mode="in_place", add_analyses=["ef"], switch_to_latest=True)
    raw = _raw_record(env, started["list_id"], "ef_dataset_version")
    for cfg_key in EF_KEYS:
        assert raw[cfg_key]["uri"].rstrip("/") == f"s3://{BUCKET}/zarrs/ef/{cfg_key}.new.zarr"
    assert raw["pixel_area"]["source_kind"] == "local"


# ── T4: switch off makes no list request, records no check and shows no preview cost ────────────────────────
def test_t4_switch_off_reads_no_list_and_shows_no_cost(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    _read_list(env)
    _manifest(bucket, NEW_REL, tcl=True)
    env["server"].requests.clear()

    preview = client.get(f"/api/lists/{lid}/rerun/preview").json()
    assert preview["list_check_cost"] is None and preview["marked_estimate"] is None
    started = _run(client, lid)
    list_requests = [r for r in env["server"].requests
                     if "manifest.json" in r["path"]]
    assert list_requests == []
    assert "list_check" not in started
    raw = _raw_record(env, started["list_id"])
    assert "list_check" not in raw["__vintage__"]
    assert raw["__vintage__"]["switch_to_latest"] is False
    assert "list_check" not in _lists(client)[started["list_id"]]["data_used"]


# ── T5: a switch-off run concurrent with a switch-on run reads Settings ─────────────────────────────────────
def test_t5_concurrent_switch_off_run_reads_settings(env, monkeypatch):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid_a = _prepare(env)
    lid_b = _original(env)

    entered, release = threading.Event(), threading.Event()
    seen: list[tuple[bool, str]] = []
    real_process = engine_mod.process_features

    def wrapped(feats, datasets, cfg_, window, progress_cb=None, should_halt=None):
        seen.append((sourceconfig.run_switch_to_latest(cfg_),
                     sourceconfig.effective_source(cfg_, "int_dist").location.rstrip("/")))
        if sourceconfig.run_switch_to_latest(cfg_) and not release.is_set():
            entered.set()
            assert release.wait(timeout=20)
        return real_process(feats, datasets, cfg_, window, progress_cb=progress_cb, should_halt=should_halt)

    monkeypatch.setattr(engine_mod, "process_features", wrapped)
    r_a = client.post(f"/api/lists/{lid_a}/rerun",
                      json={"acknowledge_cost": True, "switch_to_latest": True})
    assert r_a.status_code == 202, r_a.text
    assert entered.wait(timeout=20)
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"

    started_b = _run(client, lid_b)
    used_b = {d["dataset"]: d for d in _lists(client)[started_b["list_id"]]["data_used"]["datasets"]}
    assert used_b["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    release.set()
    assert _wait(client, r_a.json()["job_id"])["state"] == "done"
    used_a = {d["dataset"]: d for d in _lists(client)[r_a.json()["list_id"]]["data_used"]["datasets"]}
    assert used_a["int_dist"]["location"].rstrip("/") == f"s3://{BUCKET}/{NEW_REL}"
    assert (False, f"s3://{BUCKET}/{OLD_REL}") in seen
    assert sourceconfig.effective_source(cfg, "int_dist").location.rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"


# ── T6: cache identity differs between the Settings edition and the switch edition ──────────────────────────
def test_t6_cache_identity_differs_for_the_switch_edition(env):
    cfg = env["cfg"]
    _switch_int_dist(cfg, OLD_REL)
    settings_identity = cache_identity.source_identity(cfg, "int_dist")
    snapshot = {"read_at": "2026-12-01T00:00:00Z", "zarrs": [
        {"name": "int_dist_zarr", "location": f"s3://{BUCKET}/{NEW_REL}", "hash": "h-new"}]}
    scoped = sourceconfig.run_scoped_config(
        cfg, switch_to_latest=True, sources={"int_dist": f"s3://{BUCKET}/{NEW_REL}"}, snapshot=snapshot)
    switch_identity = cache_identity.source_identity(scoped, "int_dist")
    assert switch_identity != settings_identity
    assert cache_identity.source_identity(cfg, "int_dist") == settings_identity


# ── T7: preview rows and flag-gated cost, with no request ───────────────────────────────────────────────────
def test_t7_preview_rows_reasons_and_flag_gated_cost_without_a_request(env):
    cfg, client, bucket = env["cfg"], env["client"], env["bucket"]
    lid = _original(env)
    _switch_int_dist(cfg, OLD_REL)
    old_tcl = f"s3://{BUCKET}/{OLD_TCL_REL}"
    sourceconfig.persist_source(cfg, "tcl_year", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": old_tcl, "requester_pays": True}))
    _manifest(bucket, OLD_REL, tcl=False)
    _read_list(env)                     # names int_dist OLD_REL, and not tcl_year
    env["server"].requests.clear()

    off = client.get(f"/api/lists/{lid}/rerun/preview").json()
    rows = {r["dataset"]: r for r in off["dataset_rows"]}
    assert rows["int_dist"]["marked"] is True and rows["int_dist"]["reason"] is None
    assert rows["int_dist"]["current_edition"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert rows["int_dist"]["list_edition"].rstrip("/") == f"s3://{BUCKET}/{OLD_REL}"
    assert rows["pixel_area"]["marked"] is False and rows["pixel_area"]["reason"] == "local"
    assert rows["tcl_year"]["marked"] is False and rows["tcl_year"]["reason"] == "not_in_list"
    assert rows["tcl_year"]["current_edition"] == old_tcl and rows["tcl_year"]["list_edition"] is None
    assert off["list_check_cost"] is None and off["marked_estimate"] is None
    assert env["server"].requests == []

    on = client.get(f"/api/lists/{lid}/rerun/preview",
                    params={"switch_to_latest": "true"}).json()
    assert env["server"].requests == []
    assert on["dataset_rows"] == off["dataset_rows"]
    cost = on["list_check_cost"]
    assert cost["requests"] >= 1 and cost["max_cost_usd"] > 0
    assert cost["price_label"] == cfg.datasets.cost_model.label
    assert on["marked_estimate"] is None     # no measured basis yet: unknown, never invented
