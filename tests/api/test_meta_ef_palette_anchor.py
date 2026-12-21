# SPDX-License-Identifier: Apache-2.0
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.config_viz import UiConfig
from tests.vizgrid_routes_support import LIST_ID, _cfg, _client, _clear_module_state, _db, _single_process  # noqa: F401


def _meta(tmp_path: Path, monkeypatch, anchor=None, configured=True):
    cfg = _cfg(tmp_path)
    if configured:
        cfg.datasets.uris["filtered_tcl_year"] = "f.zarr"
    if anchor is not None:
        cfg.ui.ef_palette_anchor = anchor
    cfg.output.duckdb_path = _db(tmp_path, [{"list_id": LIST_ID}])
    with _client(cfg, monkeypatch) as client:
        return client.get("/api/meta").json()["ef_lookback"]


def test_default_is_absolute(tmp_path, monkeypatch):
    assert _meta(tmp_path, monkeypatch)["palette_anchor"] == "absolute"


def test_option_latest(tmp_path, monkeypatch):
    assert _meta(tmp_path, monkeypatch, "latest")["palette_anchor"] == "latest"


def test_bad_value_refused_at_load():
    with pytest.raises(ValidationError):
        UiConfig(ef_palette_anchor="sideways")


def test_null_ef_lookback_stays_null(tmp_path, monkeypatch):
    assert _meta(tmp_path, monkeypatch, "latest", configured=False) is None
