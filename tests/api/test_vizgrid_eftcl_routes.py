# SPDX-License-Identifier: Apache-2.0
"""eftcl on the cells and ensure routes: served only on request; the base responses and job keys are unchanged."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.core import vizgrid
from tests.vizgrid_routes_support import (  # noqa: F401
    LIST_ID, _bbox, _geom_native, _cells, _cfg, _clear_module_state, _client, _db, _inject, _single_process, _sources,
)

BBOX = _bbox(_geom_native(0, 64, 0, 64))
BASE = ("sbtn", "jrc", "tcl", "alerts")
EF_PIN = {"edition": "f" * 16, "calculable": True, "version_date": None, "date_source": None, "disclosure": "pinned"}


def _setup(tmp_path: Path, monkeypatch):
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    cfg.output.duckdb_path = _db(tmp_path, [{"list_id": LIST_ID}])
    return cfg


def _with_calculable_ef(monkeypatch):
    real = vizgrid.list_pins
    monkeypatch.setattr(vizgrid, "list_pins", lambda c, cfg, lid: {**real(c, cfg, lid), "eftcl": dict(EF_PIN)})


def test_cells_without_ef_years_serve_core_layers_only(tmp_path, monkeypatch):
    cfg = _setup(tmp_path, monkeypatch)
    _with_calculable_ef(monkeypatch)
    seen: list[str] = []
    real_cs = vizgrid.cell_state

    def spy(cfg_, layer, *a, **k):
        seen.append(layer)
        return real_cs(cfg_, layer, *a, **k)

    monkeypatch.setattr(vizgrid, "cell_state", spy)
    with _client(cfg, monkeypatch) as client:
        status, body = _cells(client, LIST_ID, BBOX)
    assert status == 200
    assert [e["id"] for e in body["layers"]] == list(vizgrid.CORE_LAYERS) == list(BASE)
    assert "eftcl" not in seen
    assert body["selection"]["ef_tcl_years"] is None


def test_cells_with_ef_years_add_one_eftcl_layer_and_clamp(tmp_path, monkeypatch):
    cfg = _setup(tmp_path, monkeypatch)
    with _client(cfg, monkeypatch) as client:
        status, body = _cells(client, LIST_ID, BBOX, ef_tcl_years=list(range(2006, 2026)))
        assert status == 200
        ids = [e["id"] for e in body["layers"]]
        assert ids == [*BASE, "eftcl"]
        assert [e for e in body["layers"] if e["id"] == "eftcl"][0]["density_exact"] is True
        assert body["selection"]["ef_tcl_years"] == list(range(2006, 2026))
        status, body = _cells(client, LIST_ID, BBOX, ef_tcl_years=[1999, 2000, 2001, 2025, 2026, 2040])
        assert body["selection"]["ef_tcl_years"] == [2001, 2025]


def test_ensure_job_editions_only_include_eftcl_on_request(tmp_path, monkeypatch):
    cfg = _setup(tmp_path, monkeypatch)
    _with_calculable_ef(monkeypatch)
    calls: list[tuple] = []
    monkeypatch.setattr(vizgrid, "executor_ready", lambda: True)
    monkeypatch.setattr(
        vizgrid, "ensure_job",
        lambda cfg_, lid, loc, win, factor, editions: calls.append(tuple(editions)) or SimpleNamespace(job_id="j", state="computing"),
    )
    with _client(cfg, monkeypatch) as client:
        base = client.post(f"/api/lists/{LIST_ID}/locations/1/viz/ensure?factor=16")
        ef = client.post(f"/api/lists/{LIST_ID}/locations/1/viz/ensure?factor=16&ef_lookback=true")
    assert base.status_code == ef.status_code == 200
    assert [layer for layer, _e in calls[0]] == list(BASE)
    assert [layer for layer, _e in calls[1]] == [*BASE, "eftcl"]
