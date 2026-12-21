# SPDX-License-Identifier: Apache-2.0
from pathlib import Path

from tests.vizgrid_routes_support import LIST_ID, _cfg, _client, _clear_module_state, _db, _single_process  # noqa: F401


def test_meta_ef_lookback_configured(tmp_path: Path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.datasets.uris["filtered_tcl_year"] = "f.zarr"
    cfg.output.duckdb_path = _db(tmp_path, [{"list_id": LIST_ID}])
    with _client(cfg, monkeypatch) as client:
        meta = client.get("/api/meta").json()
    assert meta["ef_lookback"] == {"years": list(range(2001, 2026)), "window_years": 20, "palette_anchor": "absolute"}


def test_meta_ef_lookback_not_configured(tmp_path: Path, monkeypatch):
    cfg = _cfg(tmp_path)
    cfg.output.duckdb_path = _db(tmp_path, [{"list_id": LIST_ID}])
    with _client(cfg, monkeypatch) as client:
        assert client.get("/api/meta").json()["ef_lookback"] is None
