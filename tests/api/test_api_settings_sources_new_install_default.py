# SPDX-License-Identifier: Apache-2.0

"""A new install's Settings list shows the six main datasets as WRI online, origin "default".

Original to LUC Analytics.

Before the first analysis there is no manifest snapshot, so the source's S3 path is not known yet. The listing must
still say WRI online (never "your own folder" or "not set up"), and it must decide currency from the stored snapshot
only: listing the cards issues no request.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.api.routers import settings as settings_router
from app.config import AppConfig, DatasetConfig, OutputConfig, SecurityConfig, resolved_uri
from app.core import upstream
from app.core.datasets import _DATASET_KEYS

pytestmark = pytest.mark.register


def _client(tmp_path) -> tuple[TestClient, AppConfig]:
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


def _items(client: TestClient) -> dict[str, dict]:
    response = client.get("/api/settings/sources")
    assert response.status_code == 200, response.text
    return {item["cfg_key"]: item for item in response.json()["sources"]}


def test_fresh_install_lists_wri_default(tmp_path):
    """No folder, no store, no snapshot: every main row is WRI online, origin "default", path resolved later."""
    client, _cfg = _client(tmp_path)

    items = _items(client)
    for cfg_key in _DATASET_KEYS:
        item = items[cfg_key]
        assert item["source_kind"] == "s3", cfg_key
        assert item["location_origin"] == "default", cfg_key
        assert item["requester_pays"] is True, cfg_key
        assert not item.get("location"), cfg_key
        assert "latest_remote_location" not in item, cfg_key
        assert item["upstream"]["state"] != "unknown_origin", cfg_key
        assert item["upstream"]["state"] == "not_checked", cfg_key


def test_listing_reads_nothing(tmp_path, monkeypatch):
    """The listing reads the stored snapshot only: a manifest read here would be a billed request on page load."""
    client, _cfg = _client(tmp_path)

    def _fail(*_args, **_kwargs):
        raise AssertionError("the listing must not read the WRI manifest")

    monkeypatch.setattr(upstream, "read_manifest", _fail)
    response = client.get("/api/settings/sources")
    assert response.status_code == 200, response.text
    assert len(response.json()["sources"]) == len(_DATASET_KEYS) + 4


def test_a_read_snapshot_without_the_entry_stays_local(tmp_path):
    """Once a manifest was read, a missing entry is not the new-install default: the card shows the real cause."""
    client, cfg = _client(tmp_path)
    upstream._write_snapshot(cfg, {
        "manifest_uri": "s3://wri/manifest.json",
        "read_at": "2026-01-01T00:00:00Z",
        "version": 1,
        "zarrs": [],
        "last_attempt": {"at": "2026-01-01T00:00:00Z", "ok": True, "cause": None, "aws_error_code": None},
    })

    item = _items(client)["pixel_area"]
    assert item["source_kind"] == "local"
    assert item["location_origin"] == "config"
    assert item["location"] == resolved_uri(cfg.datasets, "pixel_area")


def test_existing_folder_lists_local(tmp_path):
    """An existing default folder is still the source: the WRI default never replaces a local copy on disk."""
    client, cfg = _client(tmp_path)
    Path(resolved_uri(cfg.datasets, "pixel_area")).mkdir(parents=True)

    item = _items(client)["pixel_area"]
    assert item["source_kind"] == "local"
    assert item["location_origin"] == "config"
    assert item["location"] == resolved_uri(cfg.datasets, "pixel_area")
