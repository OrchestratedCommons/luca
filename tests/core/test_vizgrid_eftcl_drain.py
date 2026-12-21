# SPDX-License-Identifier: Apache-2.0
"""eftcl is on-demand: never drained, and its repair never moves viz_status."""
from __future__ import annotations

import pytest

from app.core import viz_status, vizgrid, viz_worker, vizgrid_repair, vizgrid_store
from tests.core.test_vizgrid_repair_queue import (  # noqa: F401 - autouse fixtures
    LIST_A, _clear_module_state, _connect, _force_status, _row, _seed_db, _single_process,
)


def _pins() -> dict:
    return {layer: {"edition": "a" * 16, "calculable": True} for layer in vizgrid.LAYERS}


def test_drain_editions_never_returns_eftcl():
    pins = _pins()
    assert pins["eftcl"]["calculable"] is True
    layers = [layer for layer, _e in viz_worker._drain_editions(pins)]
    assert layers == ["sbtn", "jrc", "tcl", "alerts"]
    assert "eftcl" not in layers


@pytest.mark.parametrize("layer,expected", [("eftcl", viz_status.COMPLETE), ("tcl", viz_status.IDLE)])
def test_on_lost_moves_status_only_for_drained_layers(tmp_path, monkeypatch, layer, expected):
    db = _seed_db(tmp_path, [{"list_id": LIST_A}])
    _force_status(db, LIST_A, 1, viz_status.COMPLETE)
    monkeypatch.setattr(vizgrid_store, "list_pins", lambda conn, cfg, list_id: _pins())
    con = _connect(db)
    try:
        vizgrid_repair._mark_lost(None, con, layer, "a" * 16, [(LIST_A, 1)])
    finally:
        con.close()
    assert _row(db, LIST_A)["status"] == expected
