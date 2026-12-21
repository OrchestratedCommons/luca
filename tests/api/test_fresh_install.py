# SPDX-License-Identifier: Apache-2.0
"""A fresh install is empty, not broken.

In a new container the background workers open (and so create) the results database before any list exists,
so the file is there but holds no results tables (at most `viz_status`, app/core/viz_status.py `_ensure_table`)
until the first run commits. The list index is empty, the health route says ok with no warning, Settings > Map
visualizations answers 200 and Settings > Local data says the Lists were read (there are none), never "unknown"."""
from __future__ import annotations

import logging

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import deps, local_data_versions
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core import viz_status


def test_fresh_install_lists_index_is_empty(tmp_path, monkeypatch):
    db = tmp_path / "results.duckdb"
    duckdb.connect(str(db)).close()  # an empty database file, as a fresh container has
    monkeypatch.setattr(deps, "get_config", lambda: AppConfig(datasets=DatasetConfig(uris={}), output=OutputConfig(duckdb_path=str(db))))
    client = TestClient(create_app())
    r = client.get("/api/lists")
    assert r.status_code == 200, r.text
    assert r.json() == []


@pytest.fixture
def fresh_cfg(tmp_path):
    db = tmp_path / "results.duckdb"
    con = duckdb.connect(str(db))
    try:
        viz_status._ensure_table(con)   # what the map worker leaves behind on an empty volume
    finally:
        con.close()
    return AppConfig(
        datasets=DatasetConfig(uris={}, cache_dir=str(tmp_path / "cache")),
        output=OutputConfig(duckdb_path=str(db)),
    )


@pytest.fixture
def fresh_client(fresh_cfg, monkeypatch):
    monkeypatch.setattr(deps, "get_config", lambda: fresh_cfg)
    return TestClient(create_app())


def test_fresh_install_health_is_ok_without_a_warning(fresh_client, caplog):
    with caplog.at_level(logging.WARNING, logger="app.api.routers.health"):
        r = fresh_client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert (data["status"], data["db"], data["list_count"], data["duckdb_present"]) == ("ok", "ok", 0, True)
    assert [rec for rec in caplog.records if rec.name == "app.api.routers.health"] == []


def test_lists_table_without_the_view_still_fails_closed(fresh_cfg, fresh_client):
    # the negative control: once the results tables exist, a missing display view is a real failure
    con = duckdb.connect(fresh_cfg.output.duckdb_path)
    try:
        con.execute("CREATE TABLE lists (list_id TEXT)")
    finally:
        con.close()
    data = fresh_client.get("/api/health").json()
    assert (data["status"], data["db"], data["list_count"]) == ("degraded", "db_unavailable", 0)


def test_fresh_install_map_data_card_answers_200(fresh_client):
    r = fresh_client.get("/api/settings/map-data")
    assert r.status_code == 200
    assert r.json()["editions"] == []


def test_fresh_install_local_data_reads_no_lists_without_a_warning(fresh_cfg, caplog):
    with caplog.at_level(logging.WARNING, logger="app.api.local_data_versions"):
        assert local_data_versions.read_list_records(fresh_cfg) == []
    assert [rec for rec in caplog.records if rec.name == "app.api.local_data_versions"] == []
