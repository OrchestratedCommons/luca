# SPDX-License-Identifier: Apache-2.0

"""Backend checks after the old tier/grid routes were removed.

  - The four old routes answer 404, and the ensure/cells routes answer normally with a config that carries
    no `viz.grid_store` key at all (no `vizgrid_disabled`).
  - The removed backend code and its config fields are gone (files absent, no token left in the source),
    `/api/meta` carries no `viz.grid_store`, and both api_meta goldens match.
  - `load_config` accepts a config.yaml carrying every removed key, including the two values the old
    validators refused (`analysis.tier_cache_budget_gb: 0`, `viz.grid_store: false`), and the loaded config
    has none of them.
  - Every reason in `ALL_FAILURE_REASONS` still renders its known copy. The drain side (a Location reaching
    Ready, the store written and read back before the Ready claim, with no switch in the config) is covered by
    `tests/core/test_vizgrid_drain.py::test_drain_complete_after_read_back`.

The source greps run over the tracked tree (`git grep`, the index-backed form), so a `.pyc` under the
ignored `__pycache__` cannot be mistaken for a source reference.
"""

from __future__ import annotations

import json
import pathlib
import subprocess

import duckdb
import pytest
import yaml
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, OutputConfig, load_config
from app.results import schema
from app.results.viz_status_vocab import ALL_FAILURE_REASONS

pytestmark = pytest.mark.register

REPO = pathlib.Path(__file__).resolve().parents[2]
_GEOJSON = '{"type":"Polygon","coordinates":[[[1.5,1.5],[1.5,3.5],[4.5,3.5],[4.5,1.5],[1.5,1.5]]]}'

# The four retired routes (the tier routes are prefixed by the list/location pair they were served under).
OLD_ROUTES = (
    "/api/lists/L1/locations/1/tier/available",
    "/api/lists/L1/locations/1/tier/16",
    "/api/lists/L1/locations/1/grid",
    "/api/lists/L1/locations/1/render",
)

# Tokens that must no longer appear in the source.
REMOVED_TOKENS = (
    "get_or_compute_tier",
    "prebuild_map_windows",
    r"location_grid\b",
    r"location_render\b",
    "decide_terminal",
    "classify_tier_result",
    "tier_cache_budget_gb",
    "tier_cache_ttl_s",
    "partial_is_failure",
    "on_demand_compute_timeout_s",
    "max_render_px_per_axis",
    r"(?<!viz)grid_store\b",
)

REMOVED_FILES = (
    "app/core/tier.py",
    "app/api/routers/tier.py",
    "app/core/summarize.py",
    "app/core/colorize.py",
)


def _min_db(tmp_path: pathlib.Path) -> str:
    path = str(tmp_path / "b6.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES ('L1', 'B6', 1, ['post2020'])"
        )
        con.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES ('L1', 1, 1, 'AOI', 'ok', ?)",
            [_GEOJSON],
        )
    finally:
        con.close()
    return path


def _client(cfg: AppConfig, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    app = create_app()
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    return TestClient(app)


# ── old routes ───────────────────────────────────────────────────────────────────────────────────────────


def test_old_routes_answer_404_and_the_new_routes_need_no_switch(tmp_path, monkeypatch):
    """The four old routes are unrouted (FastAPI's default 404), and ensure/cells answer with a
    config whose `viz` section carries NO `grid_store` key: their own refusals, never `vizgrid_disabled`."""
    db = _min_db(tmp_path)
    # A config built WITHOUT any `viz.grid_store` key: the attribute does not exist at all.
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=db),
    )
    assert not hasattr(cfg.viz, "grid_store"), "the switch must not be an attribute any more"

    with _client(cfg, monkeypatch) as client:
        for url in OLD_ROUTES:
            resp = client.get(url)
            assert resp.status_code == 404, (url, resp.status_code, resp.text)
            # FastAPI's default 404 body is `{"detail": "Not Found"}`, NOT the coded refusal body
            # the retired switch used, so an unrouted path cannot be mistaken for a live one.
            assert "vizgrid_disabled" not in resp.text, (url, resp.text)

        # The new routes are ROUTED and reach their own checks. A location that does not exist is
        # `location_not_found` and a list that does not exist is `list_not_found`: both prove the route
        # ran with the store ON, because the retired switch would have answered `vizgrid_disabled` first.
        ensure = client.post("/api/lists/synthetic-b6-nope/locations/999/viz/ensure?factor=16")
        assert ensure.status_code == 404, ensure.text
        assert ensure.json()["detail"]["code"] == "location_not_found", ensure.text

        cells = client.get("/api/lists/synthetic-b6-nope/viz/cells?factor=16&zoom=12&bbox=1,1,2,2")
        assert cells.status_code == 404, cells.text
        assert cells.json()["detail"]["code"] == "list_not_found", cells.text


# ── removed code and fields ──────────────────────────────────────────────────────────────────────────────


def test_no_reference_to_the_removed_backend_remains():
    """The files are absent, the token grep over `app/` + `config.example.yaml` is empty,
    `/api/meta` has no `viz.grid_store`, and both api_meta goldens match the live payload."""
    from app.api.routers.lists import meta
    from app.config import AnalysisConfig, UiConfig

    for rel in REMOVED_FILES:
        assert not (REPO / rel).exists(), f"{rel} must be deleted by this carrier"

    from tests.source_scan import grep_tree

    for token in REMOVED_TOKENS:
        hits = grep_tree(token, ["app", "config.example.yaml"])
        assert hits == [], f"{token!r} still referenced: {hits}"

    def _cfg(ladder):
        return AppConfig(
            datasets=DatasetConfig(uris={}),
            analysis=AnalysisConfig(tier_factor_ladder=ladder),
            ui=UiConfig(),
        )

    # /api/meta stops emitting the switch, and the payload is byte-identical to the regenerated goldens.
    for name, ladder in (("default", [1, 8, 16, 125]), ("nondefault", [1, 8, 16, 125, 960])):
        doc = json.loads((REPO / "tests" / "fixtures" / f"api_meta_golden_{name}.json").read_text("utf-8"))
        golden = doc["payload"]
        assert "grid_store" not in golden["viz"], f"golden {name} still carries the switch"
        payload = meta(cfg=_cfg(ladder)).model_dump()
        assert payload == golden, name
        fixed = lambda p: json.dumps(p, sort_keys=True, separators=(",", ":"))  # noqa: E731
        assert fixed(payload) == fixed(golden), name


# ── old config files still load ──────────────────────────────────────────────────────────────────────────


def test_load_config_accepts_every_removed_key(tmp_path):
    """A config.yaml written for the old build still starts the app, and none of the removed keys
    becomes an attribute of the loaded models."""
    base = yaml.safe_load((REPO / "config.example.yaml").read_text(encoding="utf-8"))
    # EVERY removed key, including the two values the old validators REFUSED:
    # `analysis.tier_cache_budget_gb: 0` (the old validator required > 0) and `viz.grid_store: false`.
    base.setdefault("analysis", {}).update(
        {
            "tier_cache_budget_gb": 0,
            "tier_cache_ttl_s": -1,
            "on_demand_compute_timeout_s": 45.0,
            "max_render_px_per_axis": 1500,
        }
    )
    base.setdefault("viz", {})["grid_store"] = False
    base.setdefault("viz_worker", {})["partial_is_failure"] = True
    base.setdefault("datasets", {}).setdefault("zarr_store", {})["prebuild_map_windows"] = True
    cfg_path = tmp_path / "old-build.yaml"
    cfg_path.write_text(yaml.safe_dump(base, sort_keys=False), encoding="utf-8")

    cfg = load_config(str(cfg_path))   # must NOT raise

    for key in ("tier_cache_budget_gb", "tier_cache_ttl_s", "on_demand_compute_timeout_s", "max_render_px_per_axis"):
        assert not hasattr(cfg.analysis, key), f"analysis.{key} must be gone"
    assert not hasattr(cfg.viz, "grid_store"), "viz.grid_store must be gone"
    assert not hasattr(cfg.viz_worker, "partial_is_failure"), "viz_worker.partial_is_failure must be gone"
    assert not hasattr(cfg.datasets.zarr_store, "prebuild_map_windows"), (
        "datasets.zarr_store.prebuild_map_windows must be gone"
    )
    # the config still carries the keys that were kept
    assert cfg.viz.tier_factors
    assert cfg.viz.grid_store_max_gb > 0
    assert cfg.analysis.tier_factor_ladder


# ── stored failure reasons ───────────────────────────────────────────────────────────────────────────────


def test_stored_failure_reasons_still_render_their_copy():
    """A stored viz_status row carrying ANY reason in `ALL_FAILURE_REASONS` still
    renders its known copy, and the vocabulary the wire validates against is unchanged."""
    from app.api import schemas
    from app.core import viz_worker

    # the import-time guard already asserts set-equality; assert the DISPLAY half here, per reason
    assert set(ALL_FAILURE_REASONS) == set(viz_worker._FAILURE_MESSAGES)
    for reason in ALL_FAILURE_REASONS:
        copy = viz_worker._safe_error_message(reason, layers=("tcl_zarr",))
        assert copy and copy.strip(), reason
        assert len(copy) <= viz_worker._ERROR_MESSAGE_MAX, reason
        assert "/" not in copy and "://" not in copy, (reason, copy)

    # the wire field still admits every one of them (a stored row cannot become unreadable)
    for reason in ALL_FAILURE_REASONS:
        assert reason in schemas.FailureReason.__args__, reason
