# SPDX-License-Identifier: Apache-2.0
"""list_pins for the on-demand eftcl layer: not_captured unless configured AND the list has ef, before any identity call."""
from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core import vizgrid, vizgrid_store
from app.results import schema

CORE_URIS = {"tcl_year": "t.zarr", "int_dist": "a.zarr", "sbtn_area": "s.zarr", "jrc_area": "j.zarr"}


def _cfg(tmp_path: Path, *, ef_uri: bool) -> AppConfig:
    uris = dict(CORE_URIS, **({"filtered_tcl_year": "f.zarr"} if ef_uri else {}))
    return AppConfig(datasets=DatasetConfig(root=str(tmp_path / "src"), uris=uris, cache_dir=str(tmp_path / "c")),
                     output=OutputConfig(duckdb_path=str(tmp_path / "r.duckdb")))


def _con(analyses: list[str], record: dict):
    con = duckdb.connect()
    for ddl in schema._all_ddl([2021]):
        con.execute(ddl)
    con.execute("INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
                "VALUES ('L', 'n', 0, ?, 'COMPLETE', ?)", [analyses, json.dumps(record)])
    return con


def _record(with_ef: bool) -> dict:
    rec = {k: {"source_identity": "e" * 16} for k in CORE_URIS}
    if with_ef:
        rec["filtered_tcl_year"] = {"source_identity": "f" * 16}
    rec["__vintage__"] = {"schema": 1, "recorded_at": "2026-01-01T00:00:00Z", "profile": {"name": "__latest__"}}
    return rec


def _patch_edition(monkeypatch, calls):
    def fake(cfg, layer):
        calls.append(layer)
        return "f" * 16 if layer == "eftcl" else "e" * 16
    monkeypatch.setattr(vizgrid_store, "current_edition", fake)


def test_unconfigured_is_not_captured_with_no_identity_call(tmp_path, monkeypatch):
    calls: list[str] = []
    _patch_edition(monkeypatch, calls)
    pins = vizgrid.list_pins(_con(["post2020", "ef"], _record(True)), _cfg(tmp_path, ef_uri=False), "L")
    assert pins["eftcl"] == {"edition": None, "calculable": False, "version_date": None,
                             "date_source": None, "disclosure": "not_captured"}
    assert "eftcl" not in calls


def test_list_without_ef_is_not_captured(tmp_path, monkeypatch):
    calls: list[str] = []
    _patch_edition(monkeypatch, calls)
    pins = vizgrid.list_pins(_con(["post2020"], _record(True)), _cfg(tmp_path, ef_uri=True), "L")
    assert pins["eftcl"]["edition"] is None and pins["eftcl"]["disclosure"] == "not_captured"
    assert "eftcl" not in calls


def test_configured_with_ef_records_identity(tmp_path, monkeypatch):
    _patch_edition(monkeypatch, [])
    pins = vizgrid.list_pins(_con(["post2020", "ef"], _record(True)), _cfg(tmp_path, ef_uri=True), "L")
    assert pins["eftcl"]["edition"] == "f" * 16
    assert pins["eftcl"]["calculable"] is True and pins["eftcl"]["disclosure"] == "pinned"
    assert list(pins)[-1] == "eftcl" and list(pins)[:4] == list(vizgrid.CORE_LAYERS)
