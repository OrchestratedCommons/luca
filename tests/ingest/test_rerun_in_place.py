# SPDX-License-Identifier: Apache-2.0

"""A rename keeps every derived field, and "Run again with current data" can update a list IN PLACE.

Everything runs the REAL pipeline (the real synchronous POST /lists path, the real rerun worker, the real bridge)
with a FAKE `process_features` and a FAKE datasets opener. The fake engine is BLOCKABLE (it stops after the k-th
location) and it adds a deterministic measured S3 read to the active meter, so the rules of an in-place update
(no metrics or exports until the analysis has finished) are observable mid-run. No dataset, no S3, no AWS.

Rename: PATCH /lists/{id} serves the same derived fields (chip, data_used, s3_reads) as GET /lists.
Naming: a copy is named "<name> (2)"/" (3)" (never a date); an absent mode is a copy; a legacy "<name> 2" list
      is never renamed and an in-place update keeps the list's name.
In place: during an in-place update nothing new is shown or exported, and no copy is made.
Swap: at completion ONE swap replaces the results, keeping identity, name, notes and per-run figures.
Failure: a failed/discarded/interrupted/deleted update leaves the list exactly as it was.
Concurrency: one update at a time per list, refused by name; the other refusals still hold.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
import app.ingest.contract as contract_mod
from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import AlertsResult, Post2020Result
from app.results import schema as result_schema

pytestmark = pytest.mark.register

# The six datasets the config knows (the same set app.core.datasets._DATASET_KEYS names).
_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
BYTES_PER_RUN = 1000      # the fake engine's measured read for serial n is n * BYTES_PER_RUN


def _geojson(n: int) -> bytes:
    feats = []
    for i in range(n):
        feats.append({
            "type": "Feature",
            "properties": {"Location_Name": f"L{i + 1}"},
            "geometry": {"type": "Point", "coordinates": [i + 1, i + 1]},
        })
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode("utf-8")


def _install_engine(monkeypatch, control: dict) -> None:
    """A fake `process_features`: blockable after the k-th location, and it measures a per-serial S3 read so an
    in-place swap's served analysis reads can be told apart from the superseded run's."""
    import app.core.engine as engine_mod
    from app.core import s3meter

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        serial = control["serial"]
        meter = s3meter.active()
        if meter is not None:
            meter.add("int_dist", "GET", BYTES_PER_RUN * serial)
        if control.get("fail"):
            raise control["fail"]
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            post.append(Post2020Result(location_id=feat.location_id, name=feat.name, status="ok",
                                       geometry_geojson=feat.geometry, total_area_ha=float(serial)))
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
            if control.get("block_at") == i:
                control["entered"].set()
                control["release"].wait(timeout=10)
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)


@pytest.fixture
def env(tmp_path, monkeypatch):
    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(root=str(tmp_path / "ds"),
                               uris={k: str(tmp_path / "ds" / f"{k}.zarr") for k in _KEYS}),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=True, progress_flush_ms=0, max_concurrent_jobs=1,
                                           max_inflight_jobs=32, job_sweep_interval_s=0),
        ),
    )
    deps.get_config.cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg

    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    control = {"serial": 1, "block_at": None, "entered": threading.Event(), "release": threading.Event(),
               "fail": None}
    _install_engine(monkeypatch, control)
    contract_mod.reset_async_state()
    client = TestClient(app)
    yield {"cfg": cfg, "client": client, "control": control, "db": db}
    control["release"].set()


# ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def _arm(control: dict, *, serial: int, block_at: int | None) -> None:
    control["serial"] = serial
    control["block_at"] = block_at
    control["fail"] = None
    control["entered"].clear()
    control["release"].clear()


def _make_list(client, n: int = 4, name: str = "Brazil plots") -> str:
    r = client.post("/api/lists", files={"file": ("p.geojson", _geojson(n), "application/geo+json")},
                    data={"list_name": name})
    assert r.status_code == 201, r.text
    return r.json()["list_id"]


def _lists(client) -> dict:
    r = client.get("/api/lists")
    assert r.status_code == 200, r.text
    return {x["list_id"]: x for x in r.json()}


def _list_row(client, list_id: str) -> dict:
    return _lists(client)[list_id]


def _locations(env, list_id: str) -> list[int]:
    con = duckdb.connect(env["db"], read_only=True)
    try:
        return [r[0] for r in con.execute(
            "SELECT location_id FROM post2020_results WHERE list_id = ? ORDER BY location_id", [list_id]).fetchall()]
    finally:
        con.close()


def _current_run_id(env, list_id: str) -> str | None:
    con = duckdb.connect(env["db"], read_only=True)
    try:
        return con.execute("SELECT current_run_id FROM lists WHERE list_id = ?", [list_id]).fetchone()[0]
    finally:
        con.close()


def _run_history(env, list_id: str) -> list[dict]:
    con = duckdb.connect(env["db"], read_only=True)
    try:
        rows = con.execute(
            "SELECT run_id, run_started_at, run_finished_at, processed_date, dataset_version "
            "FROM list_run_history WHERE list_id = ? ORDER BY superseded_at", [list_id]).fetchall()
    finally:
        con.close()
    return [{"run_id": r[0], "run_started_at": r[1], "run_finished_at": r[2],
             "processed_date": r[3], "dataset_version": r[4]} for r in rows]


def _naive_utc(value):
    """The wire's ISO-8601 UTC instant as the naive UTC datetime the display DB stores."""
    from datetime import datetime, timezone
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc).replace(tzinfo=None)


def _analysis_rows(env, list_id: str, run_id: str | None = None) -> list[tuple]:
    con = duckdb.connect(env["db"], read_only=True)
    try:
        sql = ("SELECT run_id, dataset, op, requests, bytes FROM s3_metering "
               "WHERE list_id = ? AND phase = 'analysis'")
        params = [list_id]
        if run_id is not None:
            sql += " AND run_id = ?"
            params.append(run_id)
        return con.execute(sql + " ORDER BY run_id, dataset, op", params).fetchall()
    finally:
        con.close()


def _display_fingerprint(env, list_id: str) -> str:
    """Every stored byte of a list: its lists row, result rows, measurement and history."""
    con = duckdb.connect(env["db"], read_only=True)
    h = hashlib.sha256()
    try:
        for table, order in (("lists", "list_id"), ("post2020_results", "location_id"),
                             ("alerts_results", "location_id"), ("alert_day_bins", "location_id, day_number"),
                             ("viz_status", "location_id"), ("s3_metering", "run_id, phase, dataset, op"),
                             ("list_run_history", "run_id")):
            rows = con.execute(f"SELECT * FROM {table} WHERE list_id = ? ORDER BY {order}", [list_id]).fetchall()
            h.update(table.encode())
            h.update(repr(rows).encode())
    finally:
        con.close()
    return h.hexdigest()


def _annotations(env, list_id: str) -> dict[int, str]:
    con = duckdb.connect(env["db"], read_only=True)
    try:
        return {r[0]: r[1] for r in con.execute(
            "SELECT location_id, annotation FROM post2020_results "
            "WHERE list_id = ? AND annotation IS NOT NULL", [list_id]).fetchall()}
    finally:
        con.close()


def _force_legacy_vintage(env, list_id: str, location: str = "/elsewhere/int_dist.zarr") -> None:
    """Record a vintage for `int_dist` that differs from what the config reads now -> the newer-data chip is ON.
    (The other datasets are absent from the record, so their comparison is `unknown`, never `changed`.)"""
    con = duckdb.connect(env["db"])
    try:
        con.execute("UPDATE lists SET dataset_version = ? WHERE list_id = ?",
                    [json.dumps({"int_dist": {"source_kind": "local", "uri": location, "root": "/elsewhere"}}),
                     list_id])
    finally:
        con.close()


def _job_state(cfg, job_id: str) -> str | None:
    from app.ingest import jobstore
    job = jobstore.get_job(cfg, job_id)
    return job.state if job is not None else None


def _job_code(cfg, job_id: str) -> str | None:
    from app.ingest import jobstore
    job = jobstore.get_job(cfg, job_id)
    return job.error_code if job is not None else None


def _wait_state(cfg, job_id: str, terminal, timeout_s=10.0) -> str:
    t0, last = time.time(), None
    while time.time() - t0 < timeout_s:
        last = _job_state(cfg, job_id)
        if last in terminal:
            return last
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} did not reach {terminal}; last={last}")


def _rerun(client, list_id: str, **body):
    return client.post(f"/api/lists/{list_id}/rerun", json=body)


# ── a rename keeps every derived field ───────────────────────────────────────────────────────────────────────────────
def test_rename_keeps_every_derived_field(env):
    client = env["client"]
    lid = _make_list(client, n=2)
    _force_legacy_vintage(env, lid)
    before = _list_row(client, lid)
    assert before["newer_data_available"] is True            # the chip is ON before the rename
    assert before["data_used"] is not None                     # a vintage statement is served (legacy: not recorded)
    assert before["s3_reads"] is not None and before["s3_reads"]["analysis"]["requests"] == 1

    r = client.patch(f"/api/lists/{lid}", json={"name": "Renamed"})
    assert r.status_code == 200, r.text
    after = r.json()
    assert after["name"] == "Renamed"
    for k, v in before.items():
        if k == "name":
            continue
        assert after[k] == v, k

    now = _list_row(client, lid)
    assert now["name"] == "Renamed"
    for k, v in before.items():
        if k == "name":
            continue
        assert now[k] == v, k


def test_rename_control_a_list_whose_sources_match_stays_false(env):
    client = env["client"]
    lid = _make_list(client, n=1)
    before = _list_row(client, lid)
    assert before["newer_data_available"] is False
    r = client.patch(f"/api/lists/{lid}", json={"name": "Still old data"})
    assert r.status_code == 200, r.text
    assert r.json()["newer_data_available"] is False
    assert _list_row(client, lid)["newer_data_available"] is False


# ── the copy path names a copy without a date ────────────────────────────────────────────────────────────────────────
def test_copy_path_names_without_a_date_and_absent_mode_is_copy(env):
    client, cfg = env["client"], env["cfg"]
    lid = _make_list(client, n=2, name="Brazil plots")
    before = _display_fingerprint(env, lid)

    r = _rerun(client, lid, mode="copy", date_label="9/25/2026")
    assert r.status_code == 202, r.text
    new_id = r.json()["list_id"]
    assert new_id != lid
    assert r.json()["name"] == "Brazil plots (2)"           # never a date, whatever date_label says
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    assert _list_row(client, new_id)["name"] == "Brazil plots (2)"
    assert _display_fingerprint(env, lid) == before          # the original is byte-identical

    r2 = _rerun(client, lid)                                  # absent mode means copy
    assert r2.status_code == 202, r2.text
    assert r2.json()["name"] == "Brazil plots (3)"
    assert _wait_state(cfg, r2.json()["job_id"], ("done", "error")) == "done"


def test_copy_name_collision_takes_the_next_suffix(env):
    client = env["client"]
    lid = _make_list(client, n=1, name="Farm A")
    other = _make_list(client, n=1, name="tmp1")
    third = _make_list(client, n=1, name="tmp2")
    assert client.get(f"/api/lists/{lid}/rerun/preview").json()["new_name"] == "Farm A (2)"
    assert client.patch(f"/api/lists/{other}", json={"name": "Farm A (2)"}).status_code == 200
    assert client.get(f"/api/lists/{lid}/rerun/preview").json()["new_name"] == "Farm A (3)"
    assert client.patch(f"/api/lists/{third}", json={"name": "Farm A (3)"}).status_code == 200
    assert client.get(f"/api/lists/{lid}/rerun/preview").json()["new_name"] == "Farm A (4)"


def test_copy_never_renames_a_legacy_list_and_in_place_keeps_the_copy_name(env):
    """Nothing is renamed: a legacy "Farm A 2" list does not collide with the new "Farm A (2)"
    form, and the copy re-run leaves both the source and the legacy list byte-identical. An in-place re-run of the
    copy keeps the copy's own name, never re-derives it to "Farm A (2) (2)"."""
    client, cfg = env["client"], env["cfg"]
    lid = _make_list(client, n=2, name="Farm A")
    legacy = _make_list(client, n=2, name="tmp-legacy")
    assert client.patch(f"/api/lists/{legacy}", json={"name": "Farm A 2"}).status_code == 200
    src_before = _display_fingerprint(env, lid)
    legacy_before = _display_fingerprint(env, legacy)

    r = _rerun(client, lid, mode="copy")
    assert r.status_code == 202, r.text
    new_id = r.json()["list_id"]
    assert r.json()["name"] == "Farm A (2)"                  # the legacy "Farm A 2" does not collide with " (2)"
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    assert _list_row(client, new_id)["name"] == "Farm A (2)"
    assert _display_fingerprint(env, lid) == src_before      # the source is byte-identical
    assert _display_fingerprint(env, legacy) == legacy_before  # the legacy "Farm A 2" is byte-identical

    inplace = _rerun(client, new_id, mode="in_place")
    assert inplace.status_code == 202, inplace.text
    assert inplace.json()["list_id"] == new_id
    assert inplace.json()["name"] == "Farm A (2)"            # in-place keeps the list's own name
    assert _wait_state(cfg, inplace.json()["job_id"], ("done", "error")) == "done"
    assert _list_row(client, new_id)["name"] == "Farm A (2)"


# ── an in-place update shows only the previous complete results ──────────────────────────────────────────────────────
def test_in_place_midrun_shows_only_the_previous_complete_results(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    before_row = _list_row(client, lid)
    before_lists = set(_lists(client))
    before_post = client.get(f"/api/lists/{lid}/results/post2020").json()
    before_alerts = client.get(f"/api/lists/{lid}/results/alerts").json()
    before_export = client.get(f"/api/lists/{lid}/export", params={"analysis": "post2020"}).content
    before_export_alerts = client.get(f"/api/lists/{lid}/export", params={"analysis": "alerts"}).content
    before_sidecar = client.get(f"/api/lists/{lid}/export/data-used", params={"analysis": "post2020"}).content
    before_fp = _display_fingerprint(env, lid)

    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert r.json()["list_id"] == lid                        # the SAME list id, no copy
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)

    assert set(_lists(client)) == before_lists               # no list was created
    row = _list_row(client, lid)
    for k, v in before_row.items():
        if k == "update_in_progress":
            continue
        assert row[k] == v, k
    assert row["update_in_progress"] == {"job_id": job_id, "done": 2, "total": 4}

    assert client.get(f"/api/lists/{lid}/results/post2020").json() == before_post
    assert client.get(f"/api/lists/{lid}/results/alerts").json() == before_alerts
    assert client.get(f"/api/lists/{lid}/export", params={"analysis": "post2020"}).content == before_export
    assert client.get(f"/api/lists/{lid}/export", params={"analysis": "alerts"}).content == before_export_alerts
    assert client.get(f"/api/lists/{lid}/export/data-used", params={"analysis": "post2020"}).content == before_sidecar
    assert _display_fingerprint(env, lid) == before_fp       # no new-run value in any display row

    control["release"].set()
    assert _wait_state(cfg, job_id, ("done", "error")) == "done"


# ── the swap at completion ───────────────────────────────────────────────────────────────────────────────────────────
def test_swap_at_completion_replaces_results_keeping_identity_name_and_notes(env):
    client, cfg, control = env["client"], env["cfg"], env["control"]
    lid = _make_list(client, n=4)
    _force_legacy_vintage(env, lid)
    before = _list_row(client, lid)
    assert before["newer_data_available"] is True
    old_run_id = _current_run_id(env, lid)
    old_started, old_finished = before["run_started_at"], before["run_finished_at"]
    locs = _locations(env, lid)
    assert client.patch(f"/api/lists/{lid}/locations/{locs[0]}", json={"annotation": "kept note"}).status_code == 200

    _arm(control, serial=2, block_at=2)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    job_id = r.json()["job_id"]
    assert control["entered"].wait(timeout=5)
    # a rename and a second note made DURING the run must survive the swap
    assert client.patch(f"/api/lists/{lid}", json={"name": "Renamed mid-run"}).status_code == 200
    assert client.patch(f"/api/lists/{lid}/locations/{locs[1]}", json={"annotation": "mid-run note"}).status_code == 200
    control["release"].set()
    assert _wait_state(cfg, job_id, ("done", "error")) == "done"

    after = _list_row(client, lid)
    assert after["name"] == "Renamed mid-run"
    assert after["created_at"] == before["created_at"]
    assert after["last_run"] > before["last_run"]
    assert after["newer_data_available"] is False
    assert after["update_in_progress"] is None
    assert after["status"] == "COMPLETE" and after["computed"] == 4 and after["total"] == 4

    rows = {r["location_id"]: r for r in client.get(f"/api/lists/{lid}/results/post2020").json()["rows"]}
    assert rows[locs[0]]["total_area_ha"] == 2.0             # the new run's value, not the old run's 1.0
    assert _annotations(env, lid) == {locs[0]: "kept note", locs[1]: "mid-run note"}

    # the served analysis reads are the NEW run's alone; the old run's rows stay stored under its run id
    assert after["s3_reads"]["analysis"]["requests"] == 1
    assert after["s3_reads"]["analysis"]["bytes"] == 2 * BYTES_PER_RUN
    assert after["s3_reads"]["bytes"] == 2 * BYTES_PER_RUN
    assert _analysis_rows(env, lid, old_run_id) == [(old_run_id, "int_dist", "GET", 1, BYTES_PER_RUN)]
    assert len(_analysis_rows(env, lid)) == 2

    # the superseded run's figures remain in the per-list history, under the previous run id
    hist = _run_history(env, lid)
    assert [h["run_id"] for h in hist] == [old_run_id]
    assert hist[0]["run_started_at"] == _naive_utc(old_started)
    assert hist[0]["run_finished_at"] == _naive_utc(old_finished)
    assert _current_run_id(env, lid) not in (None, old_run_id)
