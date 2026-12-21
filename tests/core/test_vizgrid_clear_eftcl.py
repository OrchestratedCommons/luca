# SPDX-License-Identifier: Apache-2.0
"""Clear-all and the eftcl layer: configured or not, an eftcl store on disk is inventoried, barriered and cleared."""
from __future__ import annotations

from pathlib import Path

import pytest

from app.core import vizgrid, vizgrid_clear_ops
from tests.core.test_vizgrid_clear import TCL_KEY, SNAP, _band_source, _clear_module_state  # noqa: F401
from tests.core.test_vizgrid_clear_all import _ac6_seed, _clear_all

pytestmark = pytest.mark.register

EF_KEY = "filtered_tcl_year"
EDITION = "ab" * 8


def _seed_eftcl_store(cfg) -> Path:
    store = vizgrid.store_dir(cfg, "eftcl", EDITION, 1)
    store.mkdir(parents=True)
    (store / "0.0").write_bytes(b"x" * 64)
    return store


def test_clear_all_removes_configured_eftcl_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.core.test_vizgrid_clear import _inject
    cfg, db, _edition = _ac6_seed(tmp_path, monkeypatch)
    cfg.datasets.uris[EF_KEY] = "f.zarr"
    _inject(monkeypatch, {TCL_KEY: _band_source(16 * SNAP, 16 * SNAP), EF_KEY: _band_source(16 * SNAP, 16 * SNAP)})
    store = _seed_eftcl_store(cfg)
    assert store.is_dir()
    assert "eftcl" in vizgrid.active_layers(cfg)
    assert _clear_all(cfg, db).outcome == "cleared"
    assert not store.exists()


def test_unconfigured_eftcl_store_is_inventoried_barriered_and_cleared(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, _edition = _ac6_seed(tmp_path, monkeypatch)
    assert "eftcl" not in vizgrid.active_layers(cfg)
    store = _seed_eftcl_store(cfg)
    rows = [r for r in vizgrid.inventory(cfg) if r.get("layer") == "eftcl"]
    assert len(rows) == 1
    assert rows[0]["edition"] == EDITION and rows[0]["status"] != "unrecognized"
    import duckdb
    con = duckdb.connect(db)
    try:
        assert ("eftcl", EDITION) in vizgrid_clear_ops._clear_all_editions(cfg, con)
    finally:
        con.close()
    assert _clear_all(cfg, db).outcome == "cleared"
    assert not store.exists()
