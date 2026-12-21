# SPDX-License-Identifier: Apache-2.0

"""Dataset config profiles, run vintage and the "Data used" statement.
Every download runs a REAL s3fs client against tests/fakes3.py; nothing reaches AWS.

- save profile A (pinned version v1) and B (latest) -> run under A, then B -> two runs whose vintage rows differ;
  reload A -> identical inputs to the first run.
- an "as of" pin resolves to the newest retained version on or before the date; none retained -> named.
- control: a run with no vintage recorded reads "vintage not recorded", never a guessed date.
- switching / saving / renaming / deleting profiles never deletes or alters an existing list or run.
"""

from __future__ import annotations
from app.results import dbconnect  # in-process opens share the app's configuration

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import duckdb
import pytest
import xarray as xr

from app.config import loss_years
from app.core import profiles, sourceconfig
from app.results import vintage as vintage_read
from tests.core.test_dataset_version_history import (
    BUCKET,
    _read_manifest,
    _store,
    _two_downloads,
    env,
    reference_fingerprint,
    s3,
)  # noqa: F401 - fixtures
from tests.results.test_detail_export_chokepoint import _client as _chokepoint_client, armed_chokepoint_db, chokepoint_db  # noqa: F401

pytestmark = pytest.mark.register

KIND, VER = profiles.PAYLOAD_KIND, profiles.PAYLOAD_VERSION


def _downloads(env) -> tuple[dict, dict]:
    """The two retained versions (v1 then v2), identified by their manifest updatetime — the version-history helper orders them by
    `copied_at`, which has one-second resolution, so two fast fake-S3 downloads can tie and swap."""
    a, b, _ = _two_downloads(env)
    first, second = sorted((a, b), key=lambda r: r["updatetime"])
    assert (first["updatetime"], second["updatetime"]) == ("2026-07-08T00:00:00Z", "2026-09-08T00:00:00Z")
    return first, second


def _payload(datasets: dict, as_of: str | None = None) -> dict:
    return {"kind": KIND, "version": VER, "as_of": as_of, "datasets": datasets}


def _save(client, name: str, payload: dict) -> None:
    r = client.post("/api/settings/profiles", json={"name": name, "payload": payload})
    assert r.status_code == 200, r.text


def _apply(client, name: str, ack: bool = False):
    return client.post("/api/settings/profiles/apply", json={"name": name, "acknowledge_cost": ack})


def _run(cfg, tag: str) -> tuple[dict, float, tuple]:
    """A run through the real open call + the real insert_run: what it read, and what its run record stores."""
    from app.core.datasets import dataset_versions
    from app.results import store

    call = sourceconfig.open_zarr_call_args(cfg, "pixel_area")
    uri, kwargs = call[0], call[1]
    value = float(xr.open_zarr(uri, **kwargs)["band_data"].values.mean())
    db = str(Path(cfg.output.duckdb_path).with_suffix(f".{os.getpid()}.{tag}.run.duckdb"))
    con = store.init_db(db, [2021])
    try:
        now = datetime.now(timezone.utc)
        store.insert_run(con, f"run-{tag}", "f.geojson", now, now, 1, 0, dataset_versions(cfg))
        recorded = json.loads(con.execute(f"SELECT dataset_versions FROM runs WHERE run_id = 'run-{tag}'").fetchone()[0])
    finally:
        con.close()
    return recorded, value, (uri, json.dumps(kwargs, sort_keys=True, default=str))


# ── profiles and run vintage ─────────────────────────────────────────────────────────────────────────────────
def test_two_profiles_give_two_runs_with_different_vintage_and_reloading_one_reproduces_the_first_inputs(env):
    first, second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    _save(client, "A", _payload({"pixel_area": {"source_kind": "local", "version": first["version_id"]}}))
    _save(client, "B", _payload({"pixel_area": {"source_kind": "local", "version": "latest"}}))

    assert _apply(client, "A").status_code == 200
    run_a, value_a, inputs_a = _run(cfg, "a")
    assert _apply(client, "B").status_code == 200
    run_b, value_b, _inputs_b = _run(cfg, "b")

    assert (value_a, value_b) == (1.0, 2.0)
    a, b = run_a["pixel_area"], run_b["pixel_area"]
    assert (a["version_id"], a["upstream_updatetime"], a["upstream_hash"]) == (first["version_id"], "2026-07-08T00:00:00Z", "h-v1")
    assert (b["version_id"], b["upstream_updatetime"], b["upstream_hash"]) == (second["version_id"], "2026-09-08T00:00:00Z", "h-v2")
    assert (a["source_kind"], a["profile_name"], b["profile_name"]) == ("local", "A", "B")
    assert run_a["__vintage__"]["profile"] == {"name": "A", "state": "applied", "as_of": None}
    assert run_b["__vintage__"]["profile"]["name"] == "B"
    assert a["source_identity"] != b["source_identity"]

    # reload A -> identical inputs to the first run
    assert _apply(client, "A").status_code == 200
    run_a2, value_a2, inputs_a2 = _run(cfg, "a2")
    assert (value_a2, inputs_a2) == (value_a, inputs_a)
    strip = lambda rec: {k: v for k, v in rec.items() if k != "__vintage__"}  # noqa: E731 - recorded_at differs
    assert strip(run_a2) == strip(run_a)

    # a hand edit after loading reads as "modified", never as the profile
    sel = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": second["version_id"]})
    assert sel.status_code == 200, sel.text
    assert profiles.run_profile(cfg) == {"name": "A", "state": "modified", "as_of": None}
    assert client.get("/api/settings/profiles").json()["state"] == "modified"


def test_latest_builtin_returns_to_the_manifest_in_one_action_and_names_billed_reads(env):
    first, second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": first["version_id"]})
    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    # pixel_area is static -> a local copy of the latest entry (v2) is read; datasets with no local copy read S3 ($)
    assert plan["datasets"]["pixel_area"]["target"] == "local"
    assert plan["datasets"]["pixel_area"]["version_id"] == second["version_id"]
    assert plan["datasets"]["int_dist"]["target"] == "s3" and plan["datasets"]["int_dist"]["billed"] is True
    assert "int_dist" in plan["billed"]
    # datasets whose entry the manifest does not carry are refused BY NAME; the whole load refuses, nothing changes
    assert plan["refused"]["sbtn_area"] == "manifest_entry_unknown"
    before = Path(cfg.datasets.source_store_path).read_bytes()
    r = _apply(client, profiles.LATEST, ack=True)
    assert r.status_code == 422 and r.json()["detail"] == "profile_unresolved"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_builtin_latest_loads_when_every_entry_is_known_and_needs_the_cost_acknowledgement(env, monkeypatch):
    from app.core import upstream

    first, second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    snap = upstream.load_snapshot(cfg)
    names = {k: upstream.entry_name(cfg, k) for k in ("sbtn_area", "jrc_area", "tcl_drivers", "tcl_year")}
    snap["zarrs"] += [{"name": n, "location": f"s3://{BUCKET}/zarrs/{n}.v1.zarr", "updatetime": "2026-01-01T00:00:00Z",
                       "hash": f"h-{n}"} for n in names.values() if n]
    upstream._write_snapshot(cfg, snap)
    client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": first["version_id"]})
    r = _apply(client, profiles.LATEST)
    assert r.status_code == 422 and r.json()["detail"] == "cost_not_acknowledged"
    r = _apply(client, profiles.LATEST, ack=True)
    assert r.status_code == 200, r.text
    assert sourceconfig.effective_source(cfg, "pixel_area").location == second["local_path"]
    int_dist = sourceconfig.effective_source(cfg, "int_dist")
    assert int_dist.source_kind == "s3" and int_dist.requester_pays is True
    assert profiles.run_profile(cfg)["name"] == profiles.LATEST


# ── as-of pins ───────────────────────────────────────────────────────────────────────────────────────────────
def test_as_of_pin_resolves_to_the_newest_retained_version_on_or_before_the_date_and_names_none(env):
    first, second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    latest = {"pixel_area": {"source_kind": "local", "version": "latest"}}
    for name, as_of, expect in (("aug", "2026-08-01", first), ("jul8", "2026-07-08", first), ("sep", "2026-09-30", second)):
        _save(client, name, _payload(latest, as_of))
        plan = client.post("/api/settings/profiles/resolve", json={"name": name}).json()
        assert plan["refused"] == {}, plan
        assert plan["as_of"] == as_of and plan["datasets"]["pixel_area"]["version_id"] == expect["version_id"], (name, plan)
        assert plan["datasets"]["pixel_area"]["target"] == "local"  # a retained local copy wins over the S3 path

    _save(client, "june", _payload(latest, "2026-06-01"))
    plan = client.post("/api/settings/profiles/resolve", json={"name": "june"}).json()
    assert plan["refused"] == {"pixel_area": "no_version_as_of"} and plan["datasets"] == {}
    before = Path(cfg.datasets.source_store_path).read_bytes()
    r = _apply(client, "june")
    assert r.status_code == 422 and r.json()["detail"] == "profile_unresolved"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before  # all or nothing

    # loading the August pin makes the next run read v1 and record the pin
    assert _apply(client, "aug").status_code == 200
    run, value, _ = _run(cfg, "aug")
    assert value == 1.0 and run["pixel_area"]["version_id"] == first["version_id"]
    assert run["__vintage__"]["profile"] == {"name": "aug", "state": "applied", "as_of": "2026-08-01"}


def test_an_adopted_copy_with_no_recorded_updatetime_is_never_guessed_into_an_as_of_window(env, tmp_path):
    from tests.core.test_dataset_version_history import _store

    client = env["client"]
    folder = tmp_path / "adopted" / "pixel.area.zarr"
    _store(tmp_path / "adopted", "pixel.area.zarr", 5.0)
    r = client.post("/api/settings/sources/pixel_area/adopt", json={"path": str(folder), "link": False})
    assert r.status_code == 200, r.text
    _save(client, "old", _payload({"pixel_area": {"source_kind": "local", "version": "latest"}}, "2030-01-01"))
    plan = client.post("/api/settings/profiles/resolve", json={"name": "old"}).json()
    assert plan["refused"] == {"pixel_area": "no_version_as_of"}


def test_deleting_the_active_profile_detaches_the_pointer_so_runs_never_record_a_deleted_name(env):
    """The active pointer must not keep naming a profile that no longer exists."""
    first, _second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    _save(client, "A", _payload({"pixel_area": {"source_kind": "local", "version": first["version_id"]}}))
    _save(client, "keep", _payload({"pixel_area": {"source_kind": "local", "version": first["version_id"]}}))
    assert _apply(client, "A").status_code == 200
    client.post("/api/settings/profiles/delete", json={"name": "keep"})  # deleting ANOTHER profile leaves the pointer
    assert profiles.run_profile(cfg)["name"] == "A"
    body = client.post("/api/settings/profiles/delete", json={"name": "A"}).json()
    assert body["active"] is None and body["state"] == "none"
    assert profiles.run_profile(cfg) == {"name": None, "state": "none", "as_of": None}
    run, value, _ = _run(cfg, "after-delete")
    assert value == 1.0 and run["__vintage__"]["profile"]["name"] is None  # the sources stay as they were
    assert run["pixel_area"]["version_id"] == first["version_id"]


def test_profile_store_names_refusals_and_is_the_saved_config_idiom(env):
    client, cfg = env["client"], env["cfg"]
    p = _payload({"pixel_area": {"source_kind": "s3", "version": None, "location": f"s3://{BUCKET}/x.zarr"}})
    for bad, code in (("", "name_missing"), ("Latest (manifest)", "name_reserved"), ("__latest__", "name_reserved"),
                      ("a\nb", "name_invalid")):
        r = client.post("/api/settings/profiles", json={"name": bad, "payload": p})
        assert r.status_code == 422 and r.json()["detail"] == code, (bad, r.text)
    r = client.post("/api/settings/profiles", json={"name": "x", "payload": {"kind": "other"}})
    assert r.status_code == 422 and r.json()["detail"] == "payload_invalid"
    _save(client, "one", p)
    _save(client, "two", p)
    _save(client, "one", p)  # upsert by name: replaces the slot, newest first
    assert [x["name"] for x in client.get("/api/settings/profiles").json()["profiles"]] == ["one", "two"]
    r = client.post("/api/settings/profiles/rename", json={"name": "two", "new_name": "one"})
    assert r.status_code == 422 and r.json()["detail"] == "name_taken"
    r = client.post("/api/settings/profiles/rename", json={"name": "two", "new_name": "three"})
    assert [x["name"] for x in r.json()["profiles"]] == ["one", "three"]
    r = client.post("/api/settings/profiles/delete", json={"name": "one"})
    assert [x["name"] for x in r.json()["profiles"]] == ["three"]
    body = client.get("/api/settings/profiles").json()
    assert body["builtin"]["name"] == "__latest__" and body["state"] == "none"
    # save-from-current captures what every dataset reads now (no payload in the request)
    r = client.post("/api/settings/profiles", json={"name": "now"})
    assert r.status_code == 200
    now = next(x for x in r.json()["profiles"] if x["name"] == "now")
    assert now["payload"]["datasets"]["pixel_area"]["location"] == f"s3://{BUCKET}/zarrs/v20260708/pixel.area.zarr"
    assert profiles.store_path(cfg).name == "dataset_profiles.json"


# ── no vintage recorded ──────────────────────────────────────────────────────────────────────────────────────
N3_ERA = {"pixel_area": {"uri": "s3://b/p.zarr", "source_kind": "s3", "version_id": "ver-x", "upstream_updatetime": "2026-07-08T00:00:00Z"}}


@pytest.mark.parametrize("stored", [None, "demo-synthetic-v1", json.dumps(N3_ERA), "{not json", json.dumps({"__vintage__": "x"})])
def test_control_a_run_without_vintage_reads_vintage_not_recorded_never_a_guessed_date(stored):
    du = vintage_read.data_used(stored)
    assert du == {"recorded": False, "recorded_at": None, "profile": None, "datasets": []}
    text = vintage_read.sidecar_csv(du).decode()
    assert "vintage not recorded" in text and "2026-07-08" not in text


def test_the_api_carries_recorded_and_not_recorded_vintage_on_lists_and_detail(env):
    from app.results import seed

    client, cfg = env["client"], env["cfg"]
    db = cfg.output.duckdb_path
    seed.seed_synthetic(db, list_id="old-001", n=3, years=loss_years(cfg.analysis), processed_date="2026-02-01")
    seed.seed_synthetic(db, list_id="new-001", n=3, years=loss_years(cfg.analysis), processed_date="2026-02-01")
    recorded = {"pixel_area": {"source_kind": "local", "version_id": "ver-1", "upstream_updatetime": "2026-07-08T00:00:00Z",
                               "upstream_hash": "h-v1", "currency_state": "stale", "profile_name": "A"},
                "int_dist": {"source_kind": "s3", "version_id": None, "currency_state": "current", "profile_name": "A"},
                "__vintage__": {"schema": 1, "recorded_at": "2026-09-24T00:00:00Z", "profile": {"name": "A", "state": "applied", "as_of": None}}}
    con = duckdb.connect(db)
    con.execute("UPDATE lists SET dataset_version = ? WHERE list_id = 'new-001'", [json.dumps(recorded)])
    con.close()
    lists = {x["list_id"]: x for x in client.get("/api/lists").json()}
    assert lists["old-001"]["data_used"]["recorded"] is False and lists["old-001"]["data_used"]["datasets"] == []
    new = lists["new-001"]["data_used"]
    assert new["recorded"] is True and new["profile"]["name"] == "A"
    assert [(d["dataset"], d["date"], d["where"], d["currency_state"]) for d in new["datasets"]] == [
        ("pixel_area", "2026-07-08T00:00:00Z", "local", "stale"), ("int_dist", None, "s3", "current")]
    loc = client.get("/api/lists/new-001/results/post2020").json()["rows"][0]["location_id"]
    detail = client.get(f"/api/lists/new-001/locations/{loc}/detail").json()
    assert detail["data_used"] == new
    assert client.get(f"/api/lists/old-001/locations/{loc}/detail").json()["data_used"]["recorded"] is False
    side = client.get("/api/lists/new-001/export/data-used")
    assert side.status_code == 200 and side.headers["content-disposition"].endswith('.data-used.csv"')
    # The sidecar carries the byte-order mark, like the export it accompanies (so Excel reads it as UTF-8 too).
    assert side.content.startswith(b"\xef\xbb\xbf")
    rows = side.content.decode("utf-8-sig").split("\r\n")
    assert rows[0].startswith("dataset,version_id,date") and rows[1].startswith("pixel_area,ver-1,2026-07-08T00:00:00Z")
    assert "int_dist,,date not recorded" in side.text
    assert "vintage not recorded" in client.get("/api/lists/old-001/export/data-used").text
    # The LIST sidecar is gated like the list export it accompanies: a list
    # whose export is refused (nothing computed) refuses its sidecar with the same code; an unknown list is 404
    con = duckdb.connect(db)
    con.execute("DELETE FROM post2020_results WHERE list_id = 'new-001'")
    con.execute("DELETE FROM alerts_results WHERE list_id = 'new-001'")
    con.execute("UPDATE lists SET status = 'INCOMPLETE', computed = 0 WHERE list_id = 'new-001'")
    con.close()
    refused = client.get("/api/lists/new-001/export?analysis=post2020")
    assert refused.status_code == 409  # the list export is refused
    gated = client.get("/api/lists/new-001/export/data-used?analysis=post2020")
    assert gated.status_code == 409 and gated.json()["detail"]["code"] == refused.json()["detail"]["code"]
    assert client.get("/api/lists/nope-404/export/data-used").status_code == 404


def test_a_location_sidecar_is_gated_like_its_location_export_not_the_list(armed_chokepoint_db, monkeypatch):
    """A LOCATION CSV sidecar calls the export
    chokepoint with that location's scope — permitted when that location is finished while the list is not; refused
    BY THE CHOKEPOINT (integrity.assert_detail_export_finished, code EXPORT_NOT_FINISHED) when it is not."""
    from app.results import export as export_mod
    from app.results.integrity import EXPORT_NOT_FINISHED

    # the chokepoint suite's armed list (location 1 alerts 'Requested', the rest finished), and the list not finished
    con = duckdb.connect(armed_chokepoint_db)
    con.execute("UPDATE lists SET status = 'INCOMPLETE', computed = 4, total = 5 WHERE list_id = 'demo-001'")
    con.close()
    client = _chokepoint_client(monkeypatch, armed_chokepoint_db)
    assert next(x for x in client.get("/api/lists").json() if x["list_id"] == "demo-001")["status"] != "COMPLETE"

    calls: list[tuple[str, int]] = []
    real_gate = export_mod.assert_detail_export_finished

    def spy(conn, list_id, loc_id, **kw):
        calls.append((list_id, loc_id))
        return real_gate(conn, list_id, loc_id, **kw)

    monkeypatch.setattr(export_mod, "assert_detail_export_finished", spy)

    # the finished location: its export and its sidecar are both permitted, while the list is not finished
    finished_export = client.get("/api/lists/demo-001/locations/3/export")
    assert finished_export.status_code == 200, finished_export.text
    calls.clear()
    ok = client.get("/api/lists/demo-001/export/data-used?loc_id=3")
    assert ok.status_code == 200, ok.text
    assert calls == [("demo-001", 3)]  # decided by the chokepoint, with the location's scope
    assert ok.headers["content-disposition"].endswith('location-3-detail.data-used.csv"')
    # the one statement (the list's recorded provenance), though the list's own sidecar is refused until it is COMPLETE
    from app.results import queries as results_queries, vintage as vintage_mod
    con = duckdb.connect(armed_chokepoint_db)
    try:
        one_statement = vintage_mod.sidecar_csv(vintage_mod.data_used(results_queries.get_list_dataset_versions(con).get("demo-001")))
    finally:
        con.close()
    assert ok.content == one_statement
    list_sidecar = client.get("/api/lists/demo-001/export/data-used")
    assert list_sidecar.status_code == 409 and list_sidecar.json()["detail"]["code"] == "EXPORT_LIST_INCOMPLETE"

    # the unfinished location: its export and its sidecar are refused the same way, by the chokepoint
    blocked_export = client.get("/api/lists/demo-001/locations/1/export")
    calls.clear()
    blocked = client.get("/api/lists/demo-001/export/data-used?loc_id=1")
    assert calls == [("demo-001", 1)]
    assert blocked.status_code == blocked_export.status_code == 409
    assert blocked.json() == blocked_export.json() and blocked.json()["detail"]["code"] == EXPORT_NOT_FINISHED
    assert client.get("/api/lists/demo-001/export/data-used?loc_id=99999").status_code == 404


# ── profile changes leave lists and runs alone ────────────────────────────────────────────────────────────────
def _db_fingerprint(db: str) -> dict:
    con = dbconnect.connect(db, read_only=True, retry_s=2.0)
    try:
        out = {}
        for (table,) in con.execute("SELECT table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE'").fetchall():
            rows = con.execute(f'SELECT * FROM "{table}"').fetchall()
            out[table] = (len(rows), hashlib.sha256(repr(sorted(map(repr, rows))).encode()).hexdigest())
        return out
    finally:
        con.close()


def test_switching_profiles_never_deletes_or_alters_an_existing_list_or_run(env):
    from app.results import seed

    first, second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    db = cfg.output.duckdb_path
    seed.seed_synthetic(db, list_id="keep-001", n=5, years=loss_years(cfg.analysis), processed_date="2026-02-01")
    seed.seed_synthetic(db, list_id="keep-002", n=4, years=loss_years(cfg.analysis), processed_date="2026-02-01")
    run_db, _v, _i = _run(cfg, "kept")
    before = _db_fingerprint(db)
    assert before["lists"][0] == 2 and before["post2020_results"][0] > 0

    _save(client, "A", _payload({"pixel_area": {"source_kind": "local", "version": first["version_id"]}}))
    _save(client, "B", _payload({"pixel_area": {"source_kind": "local", "version": "latest"}}))
    for name in ("A", "B", "A", "B"):
        assert _apply(client, name).status_code == 200
    client.post("/api/settings/profiles/rename", json={"name": "A", "new_name": "A2"})
    client.post("/api/settings/profiles/delete", json={"name": "B"})
    assert _db_fingerprint(db) == before
    runs = sorted(Path(db).parent.glob("*.kept.run.duckdb"))
    assert runs and _db_fingerprint(str(runs[0]))["runs"][0] == 1
    # both retained versions are still on disk: nothing a profile switch does removes a version
    assert Path(first["local_path"]).is_dir() and Path(second["local_path"]).is_dir()


# ── one reader per recorded fact ──────────────────────────────────────────────────────────────────────────────
K3_ENTRY = {
    "source_kind": "local",
    "version_id": "ver-k3-synthetic-fixture",
    "uri": "/synthetic-local-fixture/pixel.area.zarr",
    "upstream_location": "s3://synthetic-bucket-fixture/zarrs/v20260708/pixel.area.zarr",
    "source_identity": "a" * 16,
    "upstream_hash": "synthetic-hash-fixture",
    "upstream_updatetime": "2026-07-08T00:00:00Z",
    "version_copied_at": "2026-10-01T12:00:00Z",
}
K3_MARKER = {"schema": 1, "recorded_at": "2026-10-01T00:00:00Z", "profile": {"name": "A", "state": "applied", "as_of": None}}


def _k3_record(entry: dict, *, marker: bool = True) -> dict:
    record = {"pixel_area": dict(entry)}
    if marker:
        record["__vintage__"] = dict(K3_MARKER)
    return record


def _k3_both(record: dict) -> tuple:
    """The raw string and the already-parsed dict of one record: `recorded_version` must give the same answer."""
    return json.dumps(record), record


def test_recorded_version_states():
    """ONE reader of a List's record for one dataset, with its three states (`recorded` / `unrecorded` /
    `not_captured`) and the entry's fields, for the raw string and for the already-parsed dict."""
    for stored in (None, "", "demo-synthetic-v1", "{not json"):
        for value in (stored, vintage_read.parse_versions(stored)):
            answer = vintage_read.recorded_version(value, "pixel_area")
            assert answer["state"] == "unrecorded", (stored, answer)
            assert answer["identity"] is None and answer["date"] is None and answer["date_kind"] is None
            assert answer["vintage_recorded"] is False

    # a record that carries no entry for the dataset captured nothing
    for value in _k3_both({"int_dist": dict(K3_ENTRY), "__vintage__": dict(K3_MARKER)}):
        answer = vintage_read.recorded_version(value, "pixel_area")
        assert answer["state"] == "not_captured" and answer["identity"] is None

    # an entry with no `source_identity` is unrecorded, yet keeps the fields `rerun.compare` still compares
    pre_identity = {k: v for k, v in K3_ENTRY.items() if k != "source_identity"}
    for value in _k3_both(_k3_record(pre_identity)):
        answer = vintage_read.recorded_version(value, "pixel_area")
        assert answer["state"] == "unrecorded" and answer["identity"] is None
        assert answer["uri"] == pre_identity["uri"]
        assert answer["source_kind"] == "local" and answer["version_id"] == "ver-k3-synthetic-fixture"

    # a full entry: the entry's identity, content id, date and date kind
    for value in _k3_both(_k3_record(K3_ENTRY)):
        answer = vintage_read.recorded_version(value, "pixel_area")
        assert answer["state"] == "recorded"
        assert answer["version_id"] == "ver-k3-synthetic-fixture"
        assert answer["content_id"] == "synthetic-hash-fixture"
        assert answer["identity"] == "a" * 16
        assert (answer["date"], answer["date_kind"]) == ("2026-07-08T00:00:00Z", "manifest_updatetime")
        assert answer["vintage_recorded"] is True

    # the content id falls back to the local fingerprint, and the date rule never uses `created_at`
    assert vintage_read.recorded_version(_k3_record({**K3_ENTRY, "upstream_hash": None, "local_fingerprint": "b" * 16}),
                                         "pixel_area")["content_id"] == "b" * 16
    assert vintage_read.recorded_version(_k3_record({**K3_ENTRY, "upstream_updatetime": None}),
                                         "pixel_area")["date_kind"] == "copied"
    created_only = vintage_read.recorded_version(
        _k3_record({**K3_ENTRY, "upstream_updatetime": None, "version_copied_at": None,
                    "created_at": "2026-10-14T00:00:00Z"}), "pixel_area")
    assert (created_only["date"], created_only["date_kind"]) == (None, None)

    # a full entry in a record WITHOUT the vintage marker keeps its date and says the marker is absent
    unmarked = vintage_read.recorded_version(_k3_record(K3_ENTRY, marker=False), "pixel_area")
    assert unmarked["state"] == "recorded" and unmarked["vintage_recorded"] is False
    assert (unmarked["date"], unmarked["date_kind"]) == ("2026-07-08T00:00:00Z", "manifest_updatetime")


def test_recorded_date_equals_version_date(env):
    """The date a run records is the date of the version it read — the one rule, read on both sides."""
    from app.core import sourceconfig, versions

    first, _second = _downloads(env)
    client, cfg = env["client"], env["cfg"]
    sel = client.post("/api/settings/sources/pixel_area/select", json={"target": "version", "version_id": first["version_id"]})
    assert sel.status_code == 200, sel.text
    recorded, _value, _inputs = _run(cfg, "k3-date")

    row = versions.selected_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
    assert row["version_id"] == first["version_id"]
    assert row["updatetime"] and row["copied_at"] and row["updatetime"] != row["copied_at"]

    answer = vintage_read.recorded_version(recorded, "pixel_area")
    expected = versions.version_date(row)
    assert (answer["date"], answer["date_kind"]) == (expected.date, expected.date_kind)
    assert answer["date"] == row["updatetime"] and answer["date_kind"] == "manifest_updatetime"


# ── all ten datasets: the four emissions-factor layers and the Latest skip rule ─────────────────────────────────
EF_KEYS = ["filtered_tcl_year", "emis_co2", "emis_ch4", "emis_n2o"]
MAIN_KEYS = ["pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year"]


def _use_ef_manifest(cfg, *, enabled: bool = True) -> None:
    from app.config_datasets import ExtraManifestConfig
    from tests.conftest import SHIPPED_EXTRA_MANIFESTS

    if not enabled:
        cfg.datasets.upstream.extra_manifests = []
        return
    cfg.datasets.upstream.extra_manifests = [ExtraManifestConfig(**SHIPPED_EXTRA_MANIFESTS[0])]
    cfg.datasets.upstream.extra_manifests[0].uri = f"s3://{BUCKET}/ghg-manifest.json"


def _write_main_manifest(cfg, bucket, *, missing: tuple[str, ...] = ()) -> None:
    zarrs = []
    for cfg_key, name in cfg.datasets.upstream.entries.items():
        if cfg_key in missing:
            continue
        zarrs.append({"name": name, "location": f"s3://{BUCKET}/zarrs/{name}.zarr",
                      "updatetime": "2026-09-08T00:00:00Z", "hash": f"h-{name}"})
    (bucket / "post2020-manifest.json").write_text(json.dumps({"version": 4, "zarrs": zarrs}), encoding="utf-8")


def _write_ghg_manifest(cfg, bucket, zarrs: list[tuple[str, str, str]]) -> None:
    payload = {"version": 1, "zarrs": [{"name": n, "location": loc, "updatetime": "2026-08-11T00:00:00Z", "hash": h}
                                       for n, loc, h in zarrs]}
    (bucket / "ghg-manifest.json").write_text(json.dumps(payload), encoding="utf-8")


def _ef_store_entries(cfg) -> dict[str, bytes | None]:
    path = Path(cfg.datasets.source_store_path)
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    sources = data.get("sources") if isinstance(data.get("sources"), dict) else {}
    return {k: (json.dumps(sources[k], sort_keys=True).encode() if k in sources else None) for k in EF_KEYS}


def test_builtin_latest_lists_all_ten_datasets_and_parses_ef_rows(env):
    from app.core.datasets import dataset_keys

    client, cfg = env["client"], env["cfg"]
    builtin = client.get("/api/settings/profiles").json()["builtin"]
    assert list(builtin["payload"]["datasets"]) == list(dataset_keys(ef=True)) == MAIN_KEYS + EF_KEYS
    for cfg_key in EF_KEYS:
        assert builtin["payload"]["datasets"][cfg_key]["source_kind"] == "local"
    parsed = profiles.parse_payload(_payload({"emis_co2": {"source_kind": "local", "version": "latest"}}))
    assert list(parsed["datasets"]) == ["emis_co2"]
    with pytest.raises(profiles.ProfileRefused) as exc:
        profiles.parse_payload(_payload({"not_a_dataset": {"source_kind": "local", "version": "latest"}}))
    assert exc.value.code == "payload_invalid"
    assert exc.value.datasets == {"not_a_dataset": "unknown_dataset"}


def test_an_ef_dataset_named_by_wri_is_planned_written_and_resolved(env):
    from app.core import versions

    client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    _write_main_manifest(cfg, bucket)
    folder = env["root"] / "ef_local" / "emis_co2.zarr"
    _store(env["root"], "ef_local/emis_co2.zarr", 1.0)
    fp = reference_fingerprint(folder)
    _use_ef_manifest(cfg)
    names = cfg.datasets.upstream.extra_manifests[0].entries
    _write_ghg_manifest(cfg, bucket, [
        (names["emis_co2"], f"s3://{BUCKET}/zarrs/ef/emis_co2.zarr", fp),
        (names["emis_ch4"], f"s3://{BUCKET}/zarrs/ef/emis_ch4.zarr", "h-ch4"),
        (names["emis_n2o"], f"s3://{BUCKET}/zarrs/ef/emis_n2o.zarr", "h-n2o"),
        (names["filtered_tcl_year"], f"s3://{BUCKET}/zarrs/ef/filtered.zarr", "h-filtered"),
    ])
    _read_manifest(client)
    adopted = client.post("/api/settings/sources/emis_co2/adopt", json={"path": str(folder), "link": True})
    assert adopted.status_code == 200, adopted.text
    versions.wait_for_scans()

    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["refused"] == {} and plan["skipped"] == {}
    assert plan["datasets"]["emis_co2"]["target"] == "local"
    assert plan["datasets"]["emis_co2"]["location"] == str(folder.resolve())
    for cfg_key in ("filtered_tcl_year", "emis_ch4", "emis_n2o"):
        assert plan["datasets"][cfg_key]["target"] == "s3"
        assert plan["datasets"][cfg_key]["note"] == "no_local_copy_of_latest"
        assert cfg_key in plan["billed"]
    r = _apply(client, profiles.LATEST, ack=True)
    assert r.status_code == 200, r.text
    active = r.json()["active"]
    assert "emis_co2" in active["resolved"] and "emis_ch4" in active["resolved"]
    source = sourceconfig.effective_source(cfg, "emis_co2")
    assert source.source_kind == "local" and str(Path(source.location)) == str(folder.resolve())
    source2 = sourceconfig.effective_source(cfg, "emis_ch4")
    assert source2.source_kind == "s3" and source2.location.rstrip("/") == f"s3://{BUCKET}/zarrs/ef/emis_ch4.zarr"


def test_ef_datasets_wri_does_not_name_are_skipped_and_their_sources_stay(env):
    client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    _write_main_manifest(cfg, bucket)
    _use_ef_manifest(cfg, enabled=False)
    _read_manifest(client)
    sourceconfig.persist_source(cfg, "emis_co2", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/existing/emis_co2.zarr", "requester_pays": True}))
    before = _ef_store_entries(cfg)
    assert before["emis_co2"] is not None and before["emis_ch4"] is None

    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["refused"] == {}
    assert plan["skipped"] == {k: "manifest_entry_unknown" for k in EF_KEYS}
    assert all(k not in plan["datasets"] and k not in plan["billed"] for k in EF_KEYS)
    r = _apply(client, profiles.LATEST, ack=True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["plan"]["skipped"] == {k: "manifest_entry_unknown" for k in EF_KEYS}
    assert _ef_store_entries(cfg) == before
    assert not any(k in body["active"]["resolved"] for k in EF_KEYS)
    assert all(k in body["active"]["resolved"] for k in MAIN_KEYS)
    assert profiles.active_state(cfg) == "applied"


def test_an_ef_dataset_with_no_upstream_location_is_skipped_too(env):
    from app.core import upstream

    client, cfg = env["client"], env["cfg"]
    cfg.datasets.upstream.published_locations = {}
    _use_ef_manifest(cfg)
    names = cfg.datasets.upstream.extra_manifests[0].entries
    zarrs = [{"name": name, "location": f"s3://{BUCKET}/zarrs/{name}.zarr",
              "updatetime": "2026-09-08T00:00:00Z", "hash": f"h-{name}"}
             for name in cfg.datasets.upstream.entries.values()]
    zarrs += [
        {"name": names["emis_co2"], "location": None, "updatetime": None, "hash": None},
        {"name": names["emis_ch4"], "location": f"s3://{BUCKET}/zarrs/ef/emis_ch4.zarr",
         "updatetime": "2026-08-11T00:00:00Z", "hash": "h-ch4"},
    ]
    snapshot = {"manifest_uri": cfg.datasets.upstream.manifest_uri, "read_at": "2026-09-08T00:00:00Z",
                "version": 4, "zarrs": zarrs,
                "last_attempt": {"at": "2026-09-08T00:00:00Z", "ok": True, "cause": None,
                                 "aws_error_code": None, "seq": "1"}}
    upstream._write_snapshot(cfg, snapshot)
    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["refused"] == {}
    assert plan["skipped"]["emis_co2"] == "no_upstream_location"
    assert "emis_co2" not in plan["datasets"]


def test_a_main_dataset_refusal_still_refuses_the_whole_latest_load(env):
    client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    _write_main_manifest(cfg, bucket, missing=("sbtn_area",))
    _use_ef_manifest(cfg, enabled=False)
    _read_manifest(client)
    plan = client.post("/api/settings/profiles/resolve", json={"name": profiles.LATEST}).json()
    assert plan["refused"] == {"sbtn_area": "manifest_entry_unknown"}
    assert plan["skipped"] == {k: "manifest_entry_unknown" for k in EF_KEYS}
    before = Path(cfg.datasets.source_store_path).read_bytes()
    r = _apply(client, profiles.LATEST, ack=True)
    assert r.status_code == 422 and r.json()["detail"] == "profile_unresolved"
    assert Path(cfg.datasets.source_store_path).read_bytes() == before


def test_a_six_row_setup_saved_before_the_change_loads_unchanged(env):
    client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    sourceconfig.persist_source(cfg, "emis_co2", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/existing/emis_co2.zarr", "requester_pays": True}))
    before = _ef_store_entries(cfg)
    rows = {k: {"source_kind": "s3", "version": None, "location": f"s3://{BUCKET}/zarrs/{k}.zarr"} for k in MAIN_KEYS}
    _save(client, "old-setup", _payload(rows))
    plan = client.post("/api/settings/profiles/resolve", json={"name": "old-setup"}).json()
    assert set(plan["datasets"]) == set(MAIN_KEYS)
    assert plan["skipped"] == {}
    assert not any(k in plan["datasets"] for k in EF_KEYS)
    r = _apply(client, "old-setup", ack=True)
    assert r.status_code == 200, r.text
    assert r.json()["plan"]["skipped"] == {}
    assert _ef_store_entries(cfg) == before


def test_capture_current_saves_an_ef_row_only_when_it_has_a_source(env):
    _client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    without = profiles.capture_current(cfg)
    assert list(without["datasets"]) == MAIN_KEYS
    assert not any(k in without["datasets"] for k in EF_KEYS)
    sourceconfig.persist_source(cfg, "emis_co2", sourceconfig.parse_source_config(
        {"source_kind": "s3", "location": f"s3://{BUCKET}/zarrs/emis_co2.zarr", "requester_pays": True}))
    with_one = profiles.capture_current(cfg)
    assert list(with_one["datasets"]) == MAIN_KEYS + ["emis_co2"]
    assert with_one["datasets"]["emis_co2"]["source_kind"] == "s3"


def test_follow_latest_and_run_record_exclude_a_skipped_ef_dataset(env):
    from app.core import datasets as datasets_mod

    client, cfg, bucket = env["client"], env["cfg"], env["bucket"]
    _write_main_manifest(cfg, bucket)
    _use_ef_manifest(cfg)
    names = cfg.datasets.upstream.extra_manifests[0].entries
    _write_ghg_manifest(cfg, bucket, [
        (names["emis_co2"], f"s3://{BUCKET}/zarrs/ef/emis_co2.zarr", "h-co2"),
    ])
    _read_manifest(client)
    for cfg_key in EF_KEYS:
        sourceconfig.persist_source(cfg, cfg_key, sourceconfig.parse_source_config(
            {"source_kind": "s3", "location": f"s3://{BUCKET}/existing/{cfg_key}.zarr", "requester_pays": True}))
    rows = {k: {"source_kind": "s3", "version": "latest"} for k in MAIN_KEYS + EF_KEYS}
    _save(client, "follow-setup", _payload(rows))
    plan = client.post("/api/settings/profiles/resolve", json={"name": "follow-setup"}).json()
    assert plan["refused"] == {}
    skipped = [k for k in EF_KEYS if k != "emis_co2"]
    assert plan["skipped"] == {k: "manifest_entry_unknown" for k in skipped}
    assert "emis_co2" in plan["datasets"]
    r = _apply(client, "follow-setup", ack=True)
    assert r.status_code == 200, r.text
    assert profiles.active_state(cfg) == "applied"

    follow = profiles.follow_latest_datasets(cfg)
    assert "emis_co2" in follow
    assert set(skipped).isdisjoint(follow)
    assert follow <= set(r.json()["active"]["resolved"])
    recorded = datasets_mod.dataset_versions(cfg, ef=True)
    assert recorded["emis_co2"]["profile_name"] == "follow-setup"
    for cfg_key in skipped:
        assert recorded[cfg_key]["profile_name"] is None
    assert recorded["pixel_area"]["profile_name"] == "follow-setup"
    assert recorded["__vintage__"]["profile"] == {"name": "follow-setup", "state": "applied", "as_of": None}
