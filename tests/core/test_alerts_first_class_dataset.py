# SPDX-License-Identifier: Apache-2.0
"""Alerts are a first-class dataset and analysis.

`demo.parity_state` does not gate BEHAVIOUR: viz_worker.expected_ds_keys includes int_dist_zarr in every state.

  - config: the default + example parity_state is "production" (it claims no alerts parity with any other
    tool) and /api/health reports it; the layer `validated` label admits it.
  - alerts are REQUIRED in the precompute under EVERY parity_state (no preview branch).
  - while the precompute runs the location is "Processing" for alerts and exports refuse by name; after the normal
    drain job finishes it is Complete and exports.
"""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from app.config import AppConfig, DatasetConfig, DemoConfig
from app.core import datasets, viz_status, viz_worker
from app.results import export, integrity
from tests.core.test_viz_worker import (  # noqa: F401 — the two autouse fixtures apply to this module too
    _DB_NAME,
    _GEOJSON,
    _clear_inflight_state,
    _fixture_resolution_matches_sources,
    _force_processing,
    _u3_cfg,
    _u3_db,
)

pytestmark = pytest.mark.register

_REPO = Path(__file__).resolve().parents[2]
_SERVED_BEFORE = "post2020_w2_validated"   # the previously served parity_state
_LIST = "v37e-list"


def _seed_real_shaped_location(con, loc_id: int = 1) -> None:
    """A location as the upload job leaves it: the list declares BOTH analyses, both result rows are ok."""
    con.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, ?, ?) "
        "ON CONFLICT (list_id) DO NOTHING",
        [_LIST, "V37-E list", 1, ["post2020", "alerts"]],
    )
    con.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson) "
        "VALUES (?, ?, ?, ?, 'ok', ?)",
        [_LIST, loc_id, loc_id, f"AOI-{loc_id}", _GEOJSON],
    )
    con.execute(
        "INSERT INTO alerts_results (list_id, location_id, load_order, name, status, alert_area_ha) "
        "VALUES (?, ?, ?, ?, 'ok', 1.0)",
        [_LIST, loc_id, loc_id, f"AOI-{loc_id}"],
    )


def _alerts_blocked(con, loc_id: int) -> list[dict]:
    """The detail-export refusal payload, or [] when the export is permitted."""
    try:
        integrity.assert_detail_export_finished(con, _LIST, loc_id)
    except integrity.ExportBlocked as exc:
        return integrity.export_blocked_payload(exc)["offending"]
    return []


def _alerts_scoped_blocked(con, loc_id: int) -> list[tuple]:
    try:
        integrity.assert_export_scope_finished(con, _LIST, [loc_id], analysis="alerts")
    except integrity.ExportBlocked as exc:
        return list(exc.offending)
    return []


# ── config default ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_parity_state_is_production_in_config(client):
    assert DemoConfig().parity_state == "production"
    example = yaml.safe_load((_REPO / "config.example.yaml").read_text(encoding="utf-8"))
    assert example["demo"]["parity_state"] == "production"
    assert client.get("/api/health").json()["parity_state"] == "production"
    assert "production" in datasets.ALERTS_VALIDATED_STATES


# ── alerts required in the precompute ──────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("parity_state", [_SERVED_BEFORE, "production", "alerts_validated", "any-other-state"])
def test_alerts_required_in_precompute_under_every_parity_state(parity_state):
    cfg = AppConfig(datasets=DatasetConfig(uris={}), demo=DemoConfig(parity_state=parity_state))
    assert viz_worker.expected_ds_keys(cfg) == ("sbtn_area_zarr", "jrc_area_zarr", "tcl_zarr", "int_dist_zarr")


# ── processing, then complete ──────────────────────────────────────────────────────────────────────────────────────
def test_processing_refuses_then_the_normal_drain_finishes_and_exports(tmp_path):
    con = _u3_db(tmp_path)
    try:
        _seed_real_shaped_location(con)
        _force_processing(con, _LIST, 1)
        assert integrity.resolve_object_state(con, _LIST, 1, analysis="alerts") == integrity.PROCESSING
        assert {"location_id": 1, "analysis": "alerts", "state": "Processing"} in _alerts_blocked(con, 1)
        assert _alerts_scoped_blocked(con, 1) == [(1, "Processing")]

        # the app's normal job: re-request (Idle -> Requested) and drain with every source healthy
        con.execute("UPDATE viz_status SET status='Idle' WHERE list_id=? AND location_id=1", [_LIST])
        assert viz_status.tag(con, _LIST, 1) is True
        cfg = _u3_cfg(tmp_path / "cfg", db_path=tmp_path / _DB_NAME)
        res = viz_worker.drain_one(cfg, _LIST, 1, con=None)

        assert res.terminal == viz_status.COMPLETE, res
        assert integrity.resolve_object_state(con, _LIST, 1, analysis="alerts") == integrity.COMPLETE
        assert _alerts_blocked(con, 1) == []
        assert _alerts_scoped_blocked(con, 1) == []
        csv_text = export.build_alerts_csv(con, _LIST)
        header, row = csv_text.strip().splitlines()[:2]
        cols = dict(zip(header.split(","), row.split(",")))
        assert cols["finished_state"] == "Complete"
        assert float(cols["alert_area_ha"]) == 1.0
    finally:
        con.close()
