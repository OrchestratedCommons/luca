# SPDX-License-Identifier: Apache-2.0

"""The new currency states survive the API schema (B1).

Original to LUC Analytics.

`GET /api/settings/sources` renders every card's currency through `schemas.UpstreamStatus`, whose `state` is a closed
vocabulary. A state the core can decide but the schema lacks is a 500 on the whole Settings page — exactly the defect a
host with a successful manifest read and an unmatched auto-registered copy hits. These tests drive the two states the
auto-registration work added through the real route.
"""

from __future__ import annotations

import threading

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.api.routers import settings as settings_router
from app.config import AppConfig, DatasetConfig, OutputConfig, SecurityConfig
from app.core import versions
from app.core.datasets import _DATASET_KEYS
from tests.core.test_local_version_identity import _shipped_root, _snapshot

pytestmark = pytest.mark.register


def _client(tmp_path, monkeypatch) -> tuple[TestClient, AppConfig]:
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "data"),
            uris={cfg_key: f"{{root}}/v5/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS},
            source_store_path=str(tmp_path / "source_config.json"),
        ),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )

    def override_config() -> AppConfig:
        return cfg

    client = TestClient(create_app(), raise_server_exceptions=False)
    client.app.dependency_overrides[settings_router.get_config] = override_config
    client.app.dependency_overrides[deps.get_config] = override_config
    return client, cfg


def _item(client: TestClient, cfg_key: str) -> dict:
    response = client.get("/api/settings/sources")
    assert response.status_code == 200, response.text
    return next(item for item in response.json()["sources"] if item["cfg_key"] == cfg_key)


def test_an_unmatched_auto_registered_copy_lists_with_its_own_state(tmp_path, monkeypatch):
    """A successful manifest read whose entries match no configured store: the card says `no_manifest_match`, not 500."""
    client, cfg = _client(tmp_path, monkeypatch)
    _shipped_root(cfg)
    # a manifest read that succeeded, naming a version none of these copies is
    _snapshot(cfg, {
        cfg_key: {"name": f"{cfg_key}_zarr", "location": f"s3://gnw/zarrs/{cfg_key}.zarr",
                  "hash": "1" * 64, "updatetime": "2026-07-08T00:00:00Z"}
        for cfg_key in _DATASET_KEYS
    })
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)

    item = _item(client, "pixel_area")
    assert item["upstream"]["state"] == "no_manifest_match"
    assert item["upstream"]["state"] != "unknown_origin"
    assert item["selected_version"]["version_id"]


def test_a_scanning_auto_registered_copy_lists_with_scan_pending(tmp_path, monkeypatch):
    """While the fingerprint is still being computed the card says `scan_pending`, never 500 and never "unknown"."""
    client, cfg = _client(tmp_path, monkeypatch)
    _shipped_root(cfg)
    entered, released = threading.Event(), threading.Event()
    real_scan = versions.scan_folder

    def held_scan(folder):
        entered.set()
        released.wait(timeout=20)
        return real_scan(folder)

    monkeypatch.setattr(versions, "scan_folder", held_scan)
    try:
        versions.ensure_configured_local_versions(cfg)
        assert entered.wait(timeout=20), "the background scan never started"
        item = _item(client, "pixel_area")
        assert item["upstream"]["state"] == "scan_pending"
        assert item["selected_version"]["state"] == "scanning"
    finally:
        released.set()
        versions.wait_for_scans(timeout_s=30)
