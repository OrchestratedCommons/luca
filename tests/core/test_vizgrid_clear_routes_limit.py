# SPDX-License-Identifier: Apache-2.0
"""The map-size limit is live for later passes, never evicts, and rejects invalid values; map-data sizes are never partial."""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

import pytest
import yaml

from app.config import load_config
from app.core import viz_status, viz_worker, vizgrid
from app.results.viz_status_vocab import IDLE_STORAGE_FULL
from tests.core.test_vizgrid_clear import LIST_X, NAMES, TCL_KEY, _ac7_seed, _band_source, _cfg, _inject, _pin, _refusing_rename, _row, _scandir_raises, _seed_db, _seed_status, _stat_raises, _snapshot_tree

from tests.core.test_vizgrid_clear_routes import (
    OVERLAY_NAME,
    WIN1,
    WIN2,
    _await_job,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _client,
    _code,
    _earlier_format_store,
    _loader_client,
    _tag,
    _write_yaml,
)

pytestmark = pytest.mark.register


def _map_config_payload(base: Path, *, overlay_path: Path) -> dict:
    """A strict config file (an explicit path loads strictly) with the map store live and a 2.0 GB limit."""
    return {
        "datasets": {
            "root": str((base / "src").resolve()),
            "uris": {
                "tcl_year": "tcl.zarr",
                "int_dist": "alerts.zarr",
                "sbtn_area": "sbtn.zarr",
                "jrc_area": "jrc.zarr",
            },
            "sources": {},
            "cache_dir": str((base / "cache").resolve()),
        },
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000},
        "runtime": {"overlay_path": str(overlay_path.resolve())},
        "security": {
            "secret_key_file": str((base / "secret.key").resolve()),
            "secret_store_dir": str((base / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": str((base / "results.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
        "viz": {"grid_store_max_gb": 2.0},
    }


def _limit_seed(base: Path, monkeypatch: pytest.MonkeyPatch):
    """A real config file + overlay, an lru_cache-wrapped `load_config` and a display DB with two
    Locations of one List: the first's pixels are STORED, the second's are not (so a limit below the
    usage refuses the second's pass, exactly as `test_job_storage_limit` drives it)."""
    cfg_path = base / "prod.yaml"
    overlay_path = base / OVERLAY_NAME
    _write_yaml(cfg_path, _map_config_payload(base, overlay_path=overlay_path))
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr("app.api.deps.get_config", loader)
    _inject(monkeypatch, {TCL_KEY: _band_source(1024, 1024)})
    cfg = loader()
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, WIN1), (2, WIN2)],
                "dataset_version": _pin(cfg, tcl=edition),
            }
        ],
    )
    vizgrid.ensure_tiers(cfg, "tcl", edition, vizgrid.footprint(WIN1))
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    return cfg_path, overlay_path, loader, db


def test_limit_put_overlay(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The PUT adds or replaces EXACTLY ONE overlay key, the next get_config reads it, and the widened
    allowlist accepts it while any other `viz` key still rejects the overlay."""
    cfg_path, overlay_path, loader, db = _limit_seed(tmp_path, monkeypatch)
    _write_yaml(
        overlay_path,
        {
            "analysis": {"memory_budget_gb": 2.0, "os_reserve_gb": 4.0},
            "datasets": {"zarr_store": {"max_gb": 20}},
        },
    )
    before = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    client = _loader_client(loader, monkeypatch)

    resp = client.put("/api/settings/map-data/limit", json={"max_gb": 0.5})
    assert resp.status_code == 200, resp.text
    assert resp.json()["max_gb"] == 0.5

    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay["viz"] == {"grid_store_max_gb": 0.5}
    assert set(overlay) == set(before) | {"viz"}, "exactly one top-level key was added"
    assert overlay["analysis"] == before["analysis"], "every other overlay key reads back equal"
    assert overlay["datasets"] == before["datasets"]

    assert loader().viz.grid_store_max_gb == 0.5, "the next get_config reads the saved limit"
    assert load_config(str(cfg_path)).viz.grid_store_max_gb == 0.5, "a fresh load accepts the key"

    # the allowlist widened by exactly ONE key: any other `viz` key rejects the whole overlay
    overlay["viz"]["other_key"] = 1
    _write_yaml(overlay_path, overlay)
    with pytest.raises(ValueError, match="schema_violation"):
        load_config(str(cfg_path))


def test_limit_reaches_passes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The saved limit applies to the NEXT passes with no restart: the drain ends Idle `storage_full`, an
    ensure pass reports `not_stored_storage_limit`, and after raising it the drain stores and ends
    Complete."""
    cfg_path, overlay_path, loader, db = _limit_seed(tmp_path, monkeypatch)
    client = _loader_client(loader, monkeypatch)
    cfg = loader()
    edition = vizgrid.current_edition(cfg, "tcl")
    win2 = vizgrid.footprint(WIN2)
    assert vizgrid.read_back(cfg, "tcl", edition, WIN1).outcome == "ready"

    resp = client.put("/api/settings/map-data/limit", json={"max_gb": 1e-9})
    assert resp.status_code == 200, resp.text
    cfg = loader()
    assert cfg.viz.grid_store_max_gb == 1e-9
    assert vizgrid._storage_limit_bytes(cfg) == 1
    assert vizgrid._store_usage_bytes(cfg) > vizgrid._storage_limit_bytes(cfg)

    # the drain loop's next iteration reads the new limit: the tagged row ends Idle `storage_full`
    _tag(db, LIST_X, 2)
    results = viz_worker.run_drain_pass(cfg)
    assert [result.terminal for result in results] == [viz_status.IDLE]
    assert _row(db, LIST_X, 2)["failure_reason"] == IDLE_STORAGE_FULL

    # a new ensure pass reports the refusal by name and holds its computed tiles in J
    assert vizgrid.start_executor(cfg)
    job = _await_job(vizgrid.ensure_job(cfg, LIST_X, 2, win2, 16, (("tcl", edition),)))
    assert job.persist == "session_only"
    assert job.layer_outcomes["tcl"] == "session_only"
    assert job.tiles, "a refused publish keeps its computed tiles in J"
    assert (
        vizgrid.run_layer_pass(cfg, "tcl", edition, win2, (16,)).outcome
        == "not_stored_storage_limit"
    )

    # after PUT 5 the NEXT drain pass stores and ends Complete: no restart in between
    resp = client.put("/api/settings/map-data/limit", json={"max_gb": 5})
    assert resp.status_code == 200, resp.text
    raised = loader()
    assert raised.viz.grid_store_max_gb == 5
    assert raised is not cfg, "the config was re-read through cache_clear, not restarted"
    _tag(db, LIST_X, 2)
    viz_worker.run_drain_pass(raised)
    row = _row(db, LIST_X, 2)
    assert row["status"] == viz_status.COMPLETE
    assert row["viz_contract"] == vizgrid.VIZGRID_CONTRACT


def test_no_eviction(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A limit below the usage removes NOTHING: the map store and the zarr cache are byte-identical and
    `/local-data` answers the same body (the limit never evicts)."""
    cfg_path, overlay_path, loader, db = _limit_seed(tmp_path, monkeypatch)
    client = _loader_client(loader, monkeypatch)
    cfg = loader()
    store_before = _snapshot_tree(vizgrid.root(cfg))
    assert store_before, "the fixture stored something"
    usage_before = vizgrid._store_usage_bytes(cfg)
    local_before = client.get("/api/settings/local-data").json()
    meta_before = client.get("/api/meta").json()

    resp = client.put("/api/settings/map-data/limit", json={"max_gb": 1e-9})
    assert resp.status_code == 200, resp.text
    cfg = loader()
    assert vizgrid._store_usage_bytes(cfg) > vizgrid._storage_limit_bytes(cfg)

    assert _snapshot_tree(vizgrid.root(cfg)) == store_before, "no eviction: every map file is unchanged"
    assert vizgrid._store_usage_bytes(cfg) == usage_before
    assert client.get("/api/settings/local-data").json() == local_before
    assert client.get("/api/meta").json() == meta_before


def test_limit_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Every refused value is 422 with the max-size route's own vocabulary, and NO overlay write happens;
    the docstring no longer calls the limit restart-bound."""
    cfg_path, overlay_path, loader, db = _limit_seed(tmp_path, monkeypatch)
    client = _loader_client(loader, monkeypatch)
    before = overlay_path.read_bytes() if overlay_path.exists() else None

    for payload, expected in (
        ({"max_gb": 0}, "max_gb: value_out_of_range"),
        ({"max_gb": -1}, "max_gb: value_out_of_range"),
        ({"max_gb": True}, "max_gb: value_not_numeric"),
        ({"max_gb": "x"}, "max_gb: value_not_numeric"),
        ({"max_gb": 10001}, "max_gb: value_out_of_range"),
    ):
        resp = client.put("/api/settings/map-data/limit", json=payload)
        assert resp.status_code == 422, (payload, resp.text)
        assert resp.json()["detail"] == expected, payload

    # NaN is not JSON — sent as a raw body (Python's json accepts the literal)
    resp = client.put(
        "/api/settings/map-data/limit",
        content='{"max_gb": NaN}',
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "max_gb: value_not_finite"
    after = overlay_path.read_bytes() if overlay_path.exists() else None
    assert after == before, "no refused value is ever written"

    # the positive control: both legal endpoints are accepted
    for value in (1, 10000):
        resp = client.put("/api/settings/map-data/limit", json={"max_gb": value})
        assert resp.status_code == 200, (value, resp.text)
        assert resp.json()["max_gb"] == value

    source = (Path(__file__).resolve().parents[2] / "app" / "config.py").read_text(encoding="utf-8")
    assert "ALL FIVE ARE RESTART-BOUND" not in source


def _seed_unreadable_edition(base: Path, monkeypatch: pytest.MonkeyPatch):
    """`_ac7_seed`'s two editions, with ONE unreadable file in the tcl store (simulated)."""
    cfg, db, tcl_edition, alerts_edition = _ac7_seed(base, monkeypatch)
    (vizgrid.store_dir(cfg, "tcl", tcl_edition, 1) / "locked.bin").write_bytes(b"unreadable bytes")
    _stat_raises(monkeypatch, {"locked.bin": PermissionError})
    return cfg, db, tcl_edition, alerts_edition


def test_map_data_sizes_null_when_unmeasured(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The map-data route and the clear routes never send a figure whose walk was incomplete."""
    # (a) an incomplete edition, an incomplete earlier-format row, and a fully read edition beside them
    cfg, _db, tcl_edition, alerts_edition = _seed_unreadable_edition(tmp_path / "a", monkeypatch)
    earlier_chunk = _earlier_format_store(cfg, size_bytes=1000)
    (earlier_chunk / "locked.bin").write_bytes(b"unreadable earlier-format bytes")
    client = _client(cfg, monkeypatch)

    body = client.get("/api/settings/map-data").json()
    assert body["used_bytes"] is None, "an incomplete row anywhere nulls the total"
    assert body["earlier_format_bytes"] is None, "an incomplete earlier-format row nulls its breakdown"
    by_edition = {item["edition"]: item for item in body["editions"]}
    assert by_edition[tcl_edition]["size_bytes"] is None, "an incomplete row nulls its own edition"
    alerts_expected = sum(
        int(row["size_bytes"])
        for row in vizgrid.inventory(cfg)
        if row.get("status") == "current" and row.get("layer") == "alerts"
    )
    assert alerts_expected > 0
    assert by_edition[alerts_edition]["size_bytes"] == alerts_expected, (
        "an edition fully read in the same payload keeps its number"
    )

    # (b) an `unlisted` ROOT (the map store itself could not be listed) nulls both breakdown figures
    cfg_root = _cfg(tmp_path / "root")
    _seed_db(tmp_path / "root", [])
    vizgrid.root(cfg_root).mkdir(parents=True, exist_ok=True)
    root_client = _client(cfg_root, monkeypatch)
    real_scandir = os.scandir
    _scandir_raises(monkeypatch, "vizgrid")
    try:
        root_body = root_client.get("/api/settings/map-data").json()
    finally:
        monkeypatch.setattr(os, "scandir", real_scandir)
    assert root_body["used_bytes"] is None
    assert root_body["earlier_format_bytes"] is None, "the map-store root counts as outside the contract"
    assert root_body["editions"] == []

    # (c) a 200 clear whose measurement was incomplete: `freed_bytes` is null, not a figure
    cfg_clear, _db_clear, _clear_edition, _ = _seed_unreadable_edition(tmp_path / "clear", monkeypatch)
    _earlier_format_store(cfg_clear, size_bytes=1000)
    clear_client = _client(cfg_clear, monkeypatch)
    cleared = clear_client.post("/api/settings/map-data/clear-earlier-format")
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["outcome"] == "cleared"
    assert cleared.json()["files_removed"] == 1
    assert cleared.json()["freed_bytes"] is None

    # (d) the same clear with the rename refused: a 503 whose detail CARRIES `freed_bytes: null`
    cfg_failed, _db_failed, _failed_edition, _ = _seed_unreadable_edition(tmp_path / "failed", monkeypatch)
    _earlier_format_store(cfg_failed, size_bytes=1000)
    failed_client = _client(cfg_failed, monkeypatch)
    with _refusing_rename(monkeypatch):
        refused = failed_client.post("/api/settings/map-data/clear-earlier-format")
    assert refused.status_code == 503 and _code(refused) == "clear_failed", refused.text
    refused_detail = refused.json()["detail"]
    assert "freed_bytes" in refused_detail, "an unmeasured freed figure is stated, never omitted"
    assert refused_detail["freed_bytes"] is None

    # (e) every readable case keeps its numbers, and a refusal that freed 0 leaves the key OUT
    cfg_ok, _db_ok, _ok_edition, _ = _ac7_seed(tmp_path / "readable", monkeypatch)
    _earlier_format_store(cfg_ok, size_bytes=1000)
    ok_client = _client(cfg_ok, monkeypatch)
    ok_body = ok_client.get("/api/settings/map-data").json()
    assert ok_body["used_bytes"] == vizgrid._store_usage_bytes(cfg_ok)
    assert ok_body["earlier_format_bytes"] == 1000
    assert all(isinstance(item["size_bytes"], int) for item in ok_body["editions"])

    with _refusing_rename(monkeypatch):
        ok_refused = ok_client.post("/api/settings/map-data/clear-earlier-format")
    assert ok_refused.status_code == 503 and _code(ok_refused) == "clear_failed", ok_refused.text
    assert "freed_bytes" not in ok_refused.json()["detail"], "a 0 freed figure stays omitted"
