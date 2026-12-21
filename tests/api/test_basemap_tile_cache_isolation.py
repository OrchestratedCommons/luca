# SPDX-License-Identifier: Apache-2.0

import asyncio
import os

import pytest

from app.api import deps
from app.api.routers import basemap
from app.config import AppConfig, DatasetConfig, OutputConfig


pytestmark = pytest.mark.skipif(
    os.environ.get("PKGA_FOLD2_WITNESS") != "1",
    reason="tile-cache isolation test; run explicitly with PKGA_FOLD2_WITNESS=1",
)


def _cfg() -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
    )


def test_seed_cache_then_clear_config_only():
    """Seed one tile cache entry, then do the config-clear action used across tests."""
    assert basemap.tile_cache_size() == 0

    cfg = _cfg()
    key_args = {
        "z": 10,
        "x": 341,
        "y": 520,
        "discriminant": "2025-01",
        "mosaic": "",
        "base_url": "",
        "template": "https://tiles.example/{z}/{y}/{x}.png",
    }

    key = basemap._tile_cache_key("planet", **key_args)

    asyncio.run(basemap._tile_cache_set(cfg, key, b"img", "image/jpeg"))
    deps.get_config.cache_clear()

    assert basemap.tile_cache_size() == 1


def test_cross_test_cache_isolation_after_config_clear():
    """Cross-test expectation: tile cache is reset alongside config-cache clear fixture."""
    assert basemap.tile_cache_size() == 0
