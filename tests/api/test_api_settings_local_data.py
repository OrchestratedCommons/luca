# SPDX-License-Identifier: Apache-2.0

"""Tests for the GET/POST/PUT /api/settings/local-data routes.

The routes are thin pass-throughs over `app/core/zarr_store.py`: the inventory is its `inventory`, the delete
outcome is its `delete` (unchanged, token for token), and the cap write is the same path-safe atomic overlay
write the memory PUT uses plus one `enforce` pass under the reloaded config.

Fixtures: a real store/edition layout (one shared store per kind, one `pixel_area`, one in use, one manual
edition outside the app roots), driven through the same config/overlay fixture pattern as
`tests/api/test_api_settings_memory.py` - an lru_cache-wrapped `load_config` so the PUT's cache_clear demonstrably
re-reads the overlay from disk.
"""

from __future__ import annotations

import logging
import shutil
from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

import app.runtime_settings as runtime_settings
from app.config import load_config
from app.core import cache_identity, zarr_store
from tests.zarr_store_support import KEY, make_store, write_zarr

ROOT = Path(__file__).resolve().parents[2]
GIB = 1024 ** 3

PA = "pixel_area"
ALERTS = "int_dist"
TCL_YEAR = "tcl_year"
DRIVERS = "tcl_drivers"
SBTN = "sbtn_area"
ALL_KEYS = (PA, ALERTS, TCL_YEAR, DRIVERS, SBTN, "jrc_area")


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def _config_payload(tmp_path: Path, *, max_gb: float | None = None, drivers_source: str | None = None) -> dict:
    zarr: dict = {"root": str((tmp_path / "zstore").resolve())}
    if max_gb is not None:
        zarr["max_gb"] = max_gb
    sources: dict = {}
    if drivers_source is not None:
        sources[DRIVERS] = {"source_kind": "local", "location": drivers_source}
    return {
        "datasets": {
            "root": "s3://bucket",
            "uris": {k: "{root}/%s.zarr" % k for k in ALL_KEYS},
            "sources": sources,
            "cache_dir": str((tmp_path / "cache").resolve()),
            "zarr_store": zarr,
            "download_roots": [str((tmp_path / "downloads").resolve())],
        },
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }


def _seed_stores(tmp_path: Path) -> dict:
    """The fixture layout: three shared stores (one in use, one first_cached, one undated), a download copy that
    IS the dataset's current source, and a manual edition outside the app roots."""
    root = tmp_path / "zstore"
    make_store(root, PA, "ident-1", size_bytes=1000, version_date="2025-03-01")
    make_store(root, ALERTS, "ident-1", size_bytes=500, first_cached="2026-10-02T12:00:00+00:00")
    make_store(root, TCL_YEAR, "ident-1", size_bytes=250)

    downloads = tmp_path / "downloads"
    dl_dir = downloads / "tcl_drivers_copy"
    write_zarr(dl_dir, [[1.0, 2.0], [3.0, 4.0]])
    manual_dir = tmp_path / "somewhere_else" / "sbtn_copy"
    write_zarr(manual_dir, [[1.0, 2.0], [3.0, 4.0]])
    rows = [
        {"version_id": "ver-dl", "cfg_key": DRIVERS, "origin": "downloaded", "local_path": str(dl_dir),
         "copied_at": "2025-01-15T00:00:00+00:00", "size": 40},
        {"version_id": "ver-man", "cfg_key": SBTN, "origin": "user_designated", "local_path": str(manual_dir),
         "copied_at": "2023-12-01T00:00:00+00:00", "size": 20},
    ]
    return {"rows": rows, "dl_dir": dl_dir, "manual_dir": manual_dir}


@pytest.fixture
def local_data_client(tmp_path, monkeypatch):
    """TestClient over a strict config file + a real overlay, with the fixture stores seeded.

    `deps.get_config` is an lru_cache-wrapped `load_config`, so the PUT's cache_clear demonstrably re-reads the
    overlay from disk."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import settings as settings_router

    fixture = _seed_stores(tmp_path)
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _config_payload(tmp_path, drivers_source=str(fixture["dl_dir"])))

    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    monkeypatch.setattr("app.core.versions.list_versions",
                        lambda cfg, cfg_key: [r for r in fixture["rows"] if r["cfg_key"] == cfg_key])

    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader

    # one shared store is "being read by a running job" (a live lease on THIS pid)
    zarr_store._acquire_lease(loader(), Path(tmp_path / "zstore" / ALERTS / "ident-1"))
    yield client, cfg_path, tmp_path / "runtime-overlay.yaml", loader, fixture
    zarr_store.release_leases()


# ── the inventory route ──────────────────────────────────────────────────────────────────────────────────────

def test_inventory_route(local_data_client):
    client, _cfg_path, _overlay, _loader, fixture = local_data_client
    resp = client.get("/api/settings/local-data")
    assert resp.status_code == 200
    body = resp.json()

    entries = body["entries"]
    by_id = {e["id"]: e for e in entries}
    assert set(by_id) == {
        f"shared:{PA}:ident-1",
        f"shared:{ALERTS}:ident-1",
        f"shared:{TCL_YEAR}:ident-1",
        f"edition:{DRIVERS}:ver-dl",
        f"edition:{SBTN}:ver-man",
    }
    # every entry carries all of the store inventory's keys plus first_cached
    keys = {"id", "dataset", "kind", "version_date", "date_source", "first_cached", "size_bytes",
            "current", "in_use", "deletable", "refusal", "path"}
    for entry in entries:
        assert keys <= set(entry), entry

    kinds = {e["id"]: e["kind"] for e in entries}
    assert kinds[f"shared:{PA}:ident-1"] == "shared"
    assert kinds[f"edition:{DRIVERS}:ver-dl"] == "download"
    assert kinds[f"edition:{SBTN}:ver-man"] == "manual"

    # the per-kind totals: only `shared` counts toward the limit
    assert body["cache_used_bytes"] == 1000 + 500 + 250
    assert body["other_bytes"] == 40 + 20

    # the in-use lease and the refusal it produces ride through unchanged
    in_use = by_id[f"shared:{ALERTS}:ident-1"]
    assert in_use["in_use"] is True and in_use["deletable"] is False and in_use["refusal"] == "in_use"
    # the download copy IS the dataset's current source, the manual edition is outside the app roots
    assert by_id[f"edition:{DRIVERS}:ver-dl"]["refusal"] == "selected_source"
    assert by_id[f"edition:{SBTN}:ver-man"]["refusal"] == "outside_app_roots"
    # first_cached is the field a "First saved <date>" row renders
    assert in_use["first_cached"] == "2026-10-02T12:00:00+00:00"
    # the entry carries its version's date (a store no List or row names is dated by its first-saved instant)
    assert in_use["version_date"] == in_use["first_cached"] and in_use["date_source"] == "first_cached"


# ── the delete route passes the store's outcome through, token for token ────────────────────────────────────

def test_delete_outcomes(local_data_client, monkeypatch):
    client, _cfg_path, _overlay, _loader, fixture = local_data_client
    zstore = Path(_cfg_path.parent / "zstore")
    pa_id = f"shared:{PA}:ident-1"
    alerts_id = f"shared:{ALERTS}:ident-1"
    dl_id = f"edition:{DRIVERS}:ver-dl"
    man_id = f"edition:{SBTN}:ver-man"

    out = client.post("/api/settings/local-data/delete", json={"ids": [pa_id]}).json()
    assert out == {"deleted": [pa_id], "refused": {}}          # pixel_area IS deletable here
    assert not (zstore / PA / "ident-1").exists()

    # in_use — the lease holder refuses, and the store stays
    out = client.post("/api/settings/local-data/delete", json={"ids": [alerts_id]}).json()
    assert out == {"deleted": [], "refused": {alerts_id: "in_use"}}
    assert (zstore / ALERTS / "ident-1").exists()

    # selected_source — the copy the dataset currently reads
    out = client.post("/api/settings/local-data/delete", json={"ids": [dl_id]}).json()
    assert out == {"deleted": [], "refused": {dl_id: "selected_source"}}
    assert fixture["dl_dir"].exists()

    # outside_app_roots — a manual edition the app will not remove
    out = client.post("/api/settings/local-data/delete", json={"ids": [man_id]}).json()
    assert out == {"deleted": [], "refused": {man_id: "outside_app_roots"}}
    assert fixture["manual_dir"].exists()

    # unknown_id — an id the store does not know is not a 422
    resp = client.post("/api/settings/local-data/delete", json={"ids": ["shared:nope:nope"]})
    assert resp.status_code == 200
    assert resp.json() == {"deleted": [], "refused": {"shared:nope:nope": "unknown_id"}}

    # delete_failed — an OSError during removal is named for what happened (never unknown_id)
    tcl_id = f"shared:{TCL_YEAR}:ident-1"
    target = zstore / TCL_YEAR / "ident-1"
    real_rmtree = shutil.rmtree

    def _rmtree(path, *args, **kwargs):
        if Path(path) == target:
            raise OSError("simulated file lock")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(zarr_store.shutil, "rmtree", _rmtree)
    out = client.post("/api/settings/local-data/delete", json={"ids": [tcl_id]}).json()
    assert out == {"deleted": [], "refused": {tcl_id: "delete_failed"}}


def test_delete_validation(local_data_client):
    client, _cfg_path, _overlay, _loader, _fixture = local_data_client
    zstore = _cfg_path.parent / "zstore"
    before = sorted(p.relative_to(zstore) for p in zstore.rglob("*"))

    assert client.post("/api/settings/local-data/delete", json={"ids": []}).status_code == 422
    assert client.post("/api/settings/local-data/delete", json={"ids": []}).json()["detail"] == "ids_empty"

    too_many = [f"shared:x:{i}" for i in range(501)]
    resp = client.post("/api/settings/local-data/delete", json={"ids": too_many})
    assert resp.status_code == 422 and resp.json()["detail"] == "ids_too_many"

    dup = [f"shared:{PA}:ident-1", f"shared:{PA}:ident-1"]
    resp = client.post("/api/settings/local-data/delete", json={"ids": dup})
    assert resp.status_code == 422 and resp.json()["detail"] == "ids_duplicate"

    # nothing was removed by any refused request
    assert sorted(p.relative_to(zstore) for p in zstore.rglob("*")) == before
    assert (zstore / PA / "ident-1").exists()


# ── the max-size route ───────────────────────────────────────────────────────────────────────────────────────

def test_max_size_default_and_config_fallback(local_data_client):
    client, cfg_path, _overlay, loader, _fixture = local_data_client

    body = client.get("/api/settings/local-data/max-size").json()
    assert body["max_gb"] == 50
    assert body["max_gb_source"] == "default"
    # the inventory route carries the same cap and source
    assert client.get("/api/settings/local-data").json()["max_gb_source"] == "default"

    # a config value (no overlay value) is the source: `config`
    payload = _config_payload(cfg_path.parent, max_gb=30, drivers_source=str(_fixture["dl_dir"]))
    _write_yaml(cfg_path, payload)
    loader.cache_clear()
    body = client.get("/api/settings/local-data/max-size").json()
    assert body["max_gb"] == 30
    assert body["max_gb_source"] == "config"


def test_max_size_put_writes_overlay_and_enforces(local_data_client, monkeypatch):
    client, _cfg_path, overlay_path, _loader, _fixture = local_data_client
    # a pre-existing overlay: the analysis keys must survive the write byte-equal
    _write_yaml(overlay_path, {"analysis": {"memory_budget_gb": 2.0, "os_reserve_gb": 4.0}})
    before_analysis = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))["analysis"]

    calls: list = []
    monkeypatch.setattr(zarr_store, "enforce", lambda cfg: calls.append(cfg))

    resp = client.put("/api/settings/local-data/max-size", json={"max_gb": 20})
    assert resp.status_code == 200
    body = resp.json()
    assert body["max_gb"] == 20 and body["max_gb_source"] == "overlay"
    assert len(calls) == 1, "the PUT runs exactly ONE eviction pass"

    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay["datasets"]["zarr_store"]["max_gb"] == 20
    assert overlay["analysis"] == before_analysis, "existing overlay keys are preserved byte-equal"

    # a following GET reads the overlay value back
    again = client.get("/api/settings/local-data/max-size").json()
    assert again["max_gb"] == 20 and again["max_gb_source"] == "overlay"


def test_max_size_validation(local_data_client, monkeypatch):
    client, _cfg_path, overlay_path, _loader, _fixture = local_data_client
    monkeypatch.setattr(zarr_store, "enforce", lambda cfg: None)
    before = overlay_path.read_bytes() if overlay_path.exists() else None

    for payload in ({"max_gb": 0}, {"max_gb": -1}, {"max_gb": 10001}, {"max_gb": True}, {"max_gb": "x"}):
        resp = client.put("/api/settings/local-data/max-size", json=payload)
        assert resp.status_code == 422, payload
        assert resp.json()["detail"].startswith("max_gb: "), payload

    # NaN is not JSON — send it as a raw body (Python's json accepts the literal)
    resp = client.put(
        "/api/settings/local-data/max-size",
        content='{"max_gb": NaN}',
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "max_gb: value_not_finite"

    after = overlay_path.read_bytes() if overlay_path.exists() else None
    assert after == before, "no refused value is ever written"


def test_max_size_put_boundary_values_accepted(local_data_client, monkeypatch):
    """The positive control for max-size validation: the two legal endpoints are accepted."""
    client, _cfg_path, overlay_path, _loader, _fixture = local_data_client
    monkeypatch.setattr(zarr_store, "enforce", lambda cfg: None)

    for value in (1, 10000):
        resp = client.put("/api/settings/local-data/max-size", json={"max_gb": value})
        assert resp.status_code == 200, value
        assert resp.json()["max_gb"] == value
        overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
        assert overlay["datasets"]["zarr_store"]["max_gb"] == value


# ── one oracle for the cap value; the overlay decides only the source label ──────────────────────────────

def test_max_gb_value_is_zarr_store_oracle(local_data_client, monkeypatch):
    """The overlay holds 20 and the store oracle answers 37: the route must report the oracle's VALUE and the
    overlay's SOURCE, because the value the store enforces is the only one that may be shown."""
    client, _cfg_path, overlay_path, _loader, _fixture = local_data_client
    _write_yaml(overlay_path, {"datasets": {"zarr_store": {"max_gb": 20}}})
    monkeypatch.setattr(zarr_store, "max_gb", lambda cfg: 37.0)

    body = client.get("/api/settings/local-data").json()
    assert body["max_gb"] == 37.0
    assert body["max_gb_source"] == "overlay"
    # the max-size route carries the same value and source
    assert client.get("/api/settings/local-data/max-size").json()["max_gb"] == 37.0


# ── the read-only GET survives an unsafe overlay path ────────────────────────────────────────────────────

def test_get_local_data_survives_overlay_path_safety_failure(local_data_client, monkeypatch, caplog):
    """The path-safety re-assertion is reached only when the cfg carries `_load_resolved_paths` (the
    `local_data_client` fixture loads through `load_config`); a directly-built AppConfig never calls it and the
    test would pass vacuously. With it raising, the GET must answer 200 with the store oracle's value and the
    config/default source rule (this fixture's config sets no `datasets.zarr_store.max_gb`, so: "default")."""
    client, _cfg_path, _overlay, loader, _fixture = local_data_client

    def _raise_unsafe(**_kwargs):
        raise ValueError("overlay path outside the app roots")

    monkeypatch.setattr(runtime_settings, "assert_overlay_path_safe", _raise_unsafe)
    with caplog.at_level(logging.WARNING, logger="app.api.routers.settings"):
        resp = client.get("/api/settings/local-data")

    assert resp.status_code == 200
    body = resp.json()
    assert body["max_gb"] == zarr_store.max_gb(loader())
    assert body["max_gb_source"] in {"config", "default"}
    assert body["max_gb_source"] == "default"  # the fixture's config sets no max_gb (the model_fields_set rule)
    messages = [r.getMessage() for r in caplog.records if r.name == "app.api.routers.settings"]
    assert any("overlay" in m and "max_gb" in m for m in messages), messages


# ── the schemas comment matches the model it sits above ──────────────────────────────────────────────────

def test_local_data_entry_model_matches_its_comment():
    """`refusal` / `date_source` are free strings (a new store token renders); `kind` is a closed set and
    unknown keys are refused (a new kind or key fails loudly until it is added here)."""
    from pydantic import ValidationError

    from app.api import schemas

    base = {
        "id": "shared:tcl_year:i1",
        "dataset": "tcl_year",
        "kind": "shared",
        "date_source": "a_new_source",
        "size_bytes": 1,
        "current": False,
        "in_use": False,
        "deletable": True,
        "path": "/zstore/tcl_year/i1",
    }
    entry = schemas.LocalDataEntry(**{**base, "refusal": "a_token_from_the_future"})
    assert entry.refusal == "a_token_from_the_future"
    assert entry.date_source == "a_new_source"
    with pytest.raises(ValidationError):
        schemas.LocalDataEntry(**{**base, "kind": "a_new_kind"})
    with pytest.raises(ValidationError):
        schemas.LocalDataEntry(**{**base, "surprise": 1})
    comment_source = (ROOT / "app" / "api" / "schemas.py").read_text(encoding="utf-8")
    assert "stay permissive strings" not in comment_source


# ── the wire never sends a partial figure ────────────────────────────────────────────────────────────────

def _wire_entry(entry_id: str, dataset: str, kind: str, size_bytes: int, *, size_complete: bool = True) -> dict:
    """One inventory entry as the store hands it to the route: the wire translation is the route's job."""
    return {
        "id": entry_id, "dataset": dataset, "kind": kind, "version_date": None, "date_source": "unknown",
        "first_cached": None, "size_bytes": size_bytes, "size_complete": size_complete,
        "current": False, "in_use": False, "deletable": True, "refusal": None, "path": f"/zstore/{entry_id}",
    }


def test_totals_and_over_limit_tristate(local_data_client, monkeypatch):
    """An incomplete entry is sent as `size_bytes: null` with no `size_complete` key, each total is null
    when ANY of its parts is null, and `over_limit` is true | false | null per the known-bytes rule."""
    client, _cfg_path, _overlay, _loader, _fixture = local_data_client

    def body(entries: list[dict], max_gb: float) -> dict:
        monkeypatch.setattr(zarr_store, "inventory", lambda cfg: entries)
        monkeypatch.setattr(zarr_store, "max_gb", lambda cfg: max_gb)
        resp = client.get("/api/settings/local-data")
        assert resp.status_code == 200, resp.text
        return resp.json()

    complete = _wire_entry(f"shared:{TCL_YEAR}:i1", TCL_YEAR, "shared", 2 * GIB)
    incomplete = _wire_entry(f"shared:{TCL_YEAR}:i2", TCL_YEAR, "shared", 100, size_complete=False)
    edition_ok = _wire_entry(f"edition:{DRIVERS}:v1", DRIVERS, "download", 40)
    edition_bad = _wire_entry(f"edition:{DRIVERS}:v2", DRIVERS, "download", 7, size_complete=False)

    # (1) a part unmeasured and the KNOWN bytes already over the cap: over_limit is TRUE, and no partial figure
    #     reaches the wire — the incomplete entry's size, the shared total — and `size_complete` is not a key.
    payload = body([complete, incomplete, edition_ok], 1)
    by_id = {e["id"]: e for e in payload["entries"]}
    assert by_id[complete["id"]]["size_bytes"] == 2 * GIB
    assert by_id[incomplete["id"]]["size_bytes"] is None
    assert "size_complete" not in by_id[incomplete["id"]]
    assert payload["cache_used_bytes"] is None
    assert payload["other_bytes"] == 40
    assert payload["over_limit"] is True

    # (2) the same parts under a cap the known bytes do NOT exceed: over_limit is NULL — the app cannot tell.
    payload = body([complete, incomplete, edition_ok], 50)
    assert payload["cache_used_bytes"] is None and payload["other_bytes"] == 40
    assert payload["over_limit"] is None

    # (3) a NON-shared part unmeasured: `other_bytes` is null; the shared total and the flag are untouched.
    payload = body([complete, edition_bad], 50)
    assert payload["cache_used_bytes"] == 2 * GIB
    assert payload["other_bytes"] is None
    assert payload["over_limit"] is False

    # (4) every part measured: the plain comparison, both answers.
    assert body([complete, edition_ok], 1)["over_limit"] is True
    payload = body([complete, edition_ok], 50)
    assert payload["cache_used_bytes"] == 2 * GIB and payload["other_bytes"] == 40
    assert payload["over_limit"] is False


# ── the version home on the payload ──────────────────────────────────────────────────────────────────────

_REAL_SOURCE_IDENTITY = cache_identity.source_identity


def _seed_lists(tmp_path: Path, rows: list[tuple[str, str, str | None]]) -> None:
    import duckdb

    from app.results import schema

    con = duckdb.connect(str(tmp_path / "test.duckdb"))
    try:
        schema.init_db(con)
        for list_id, name, dataset_version in rows:
            con.execute("INSERT INTO lists (list_id, name, dataset_version) VALUES (?, ?, ?)",
                        [list_id, name, dataset_version])
    finally:
        con.close()


def test_payload_datasets_in_card_order(local_data_client):
    from app.core import vizgrid
    from app.core.datasets import _DATASET_KEYS

    client, cfg_path, _overlay, _loader, _fixture = local_data_client
    make_store(cfg_path.parent / "zstore", "old_tcl", "aaaabbbbccccdddd", size_bytes=10)
    body = client.get("/api/settings/local-data").json()
    assert [d["cfg_key"] for d in body["datasets"]] == [*_DATASET_KEYS, "old_tcl"]
    layers = {d["cfg_key"]: d["map_layer"] for d in body["datasets"]}
    assert layers == {**{k: None for k in _DATASET_KEYS}, "old_tcl": None,
                      **{cfg_key: layer for layer, cfg_key in ((l, vizgrid.LAYER_CFG_KEYS[l]) for l in vizgrid.CORE_LAYERS)}}
    version_of = {key: v for d in body["datasets"] for v in d["versions"] for key in v["copies"]}
    assert set(version_of) == {e["id"] for e in body["entries"]}
    for entry in body["entries"]:
        version = version_of[entry["id"]]
        assert entry["version_key"] == version["key"]
        assert (entry["version_date"], entry["date_source"]) == (version["date"], version["date_kind"] or "unknown")
        assert {"identity", "users"} <= set(entry)
    assert body["lists_state"] == "ok"


def test_lists_unreadable_is_unknown_not_empty(local_data_client, monkeypatch):
    client, cfg_path, _overlay, _loader, _fixture = local_data_client
    _seed_lists(cfg_path.parent, [("l1", "List A", None)])

    def boom(conn):
        raise RuntimeError("lists table unreadable")

    monkeypatch.setattr("app.results.list_records.get_list_records", boom)
    body = client.get("/api/settings/local-data").json()
    assert body["lists_state"] == "unknown"
    assert body["entries"]
    assert any(d["versions"] for d in body["datasets"])
    assert all(v["lists"] == [] for d in body["datasets"] for v in d["versions"])
    assert all(d["lists_unrecorded"] == [] for d in body["datasets"])
    assert {c for d in body["datasets"] for v in d["versions"] for c in v["copies"]} == {e["id"] for e in body["entries"]}


def test_join_through_real_write_path(local_data_client, monkeypatch):
    import json

    from app.core import datasets

    client, cfg_path, _overlay, loader, fixture = local_data_client
    monkeypatch.setattr(cache_identity, "source_identity", _REAL_SOURCE_IDENTITY)
    # the dataset's source IS the download copy D0; the record is what the run writer stores for it
    written = datasets.dataset_versions(loader())
    _seed_lists(cfg_path.parent, [("l1", "List A", json.dumps(written))])
    body = client.get("/api/settings/local-data").json()
    entry = next(e for e in body["entries"] if e["id"] == f"edition:{DRIVERS}:ver-dl")
    assert [u["list_id"] for u in entry["users"]] == ["l1"]


def test_payload_configured_flag(local_data_client):
    """`configured` is the dataset's source being set, never a function of copies or Lists; a folder no card owns has none."""
    from app.core.datasets import _DATASET_KEYS

    client, cfg_path, _overlay, _loader, _fixture = local_data_client
    make_store(cfg_path.parent / "zstore", "old_tcl", "aaaabbbbccccdddd", size_bytes=10)
    body = client.get("/api/settings/local-data").json()
    flags = {d["cfg_key"]: d["configured"] for d in body["datasets"]}
    assert set(flags) == {*_DATASET_KEYS, "old_tcl"}
    assert flags[DRIVERS] is True
    assert flags[ALERTS] is True
    assert flags["old_tcl"] is False
