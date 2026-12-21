# SPDX-License-Identifier: Apache-2.0
"""A config seeded before the CDSE endpoint values existed loads and works.

The `:8100` container's `/data/config.yaml` was seeded 2026-10-18, before `config.example.yaml` carried the WMTS
template, layer, tile matrix set and attribution. It holds `cdse_enabled: false` with all four fields `null`, and the
entrypoint never upgrades an existing config, so the app reported "the provider is misconfigured on the server" for a
config that was simply empty. These tests pin the two halves of the fix:

* An ENABLED block whose four endpoint fields are `null`/blank resolves to the public defaults.
* The EXACT old-seed block (`cdse_enabled: false` with all four fields present and null) loads as enabled.
  Anything else — the key omitted, or any endpoint set — keeps the operator's own `false`.

Original to LUC Analytics.
"""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError

from app.config import load_config
from app.config_maps import (
    CDSE_DEFAULT_LAYER,
    CDSE_DEFAULT_TILE_MATRIX_SET,
    CDSE_DEFAULT_TILES_ATTRIBUTION,
    CDSE_DEFAULT_TILES_URL_TEMPLATE,
    MapsConfig,
)

# The CDSE block exactly as the old example shipped it: the provider named, every part of it empty.
OLD_SEED_CDSE_BLOCK = {
    "cdse_enabled": False,
    "cdse_credential_ref": "cdse",
    "cdse_tiles_url_template": None,
    "cdse_tiles_attribution": None,
    "cdse_layer": None,
    "cdse_tile_matrix_set": None,
    "cdse_priority": "mostRecent",
    "cdse_max_cloud_cover_pct": 100.0,
    "cdse_max_date_span_days": 366,
    "cdse_show_logo": False,
    "cdse_min_date": "2015-06-23",
    "cdse_upstream_timeout_s": 20.0,
}

ENDPOINT_FIELDS = (
    "cdse_tiles_url_template",
    "cdse_tiles_attribution",
    "cdse_layer",
    "cdse_tile_matrix_set",
)


def _strict_config(tmp_path: Path, maps: dict) -> Path:
    """A complete config file (a non-default path loads strictly) carrying one `maps:` block."""
    payload = {
        "datasets": {"uris": {}},
        "analysis": {"memory_budget_gb": 1.5, "grid_max_cells": 40000},
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": "results.duckdb"},
        "maps": maps,
    }
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    return path


# ── null endpoints resolve to the public defaults ────────────────────────────────────────────────────────


def test_A1_enabled_block_with_null_endpoints_loads_on_the_defaults(tmp_path):
    """At the base commit this raises CDSE_PARTIAL_CONFIG: four `null` fields read as an empty provider."""
    maps = {**OLD_SEED_CDSE_BLOCK, "cdse_enabled": True}
    cfg = load_config(str(_strict_config(tmp_path, maps)))

    assert cfg.maps.cdse_enabled is True
    assert cfg.maps.cdse_layer == "TRUE_COLOR"
    assert cfg.maps.cdse_tile_matrix_set == "PopularWebMercator256"
    assert cfg.maps.cdse_tiles_url_template == CDSE_DEFAULT_TILES_URL_TEMPLATE
    assert cfg.maps.cdse_tiles_attribution == CDSE_DEFAULT_TILES_ATTRIBUTION
    # the sentinel the proxy substitutes is still there, so a tile request carries the instance id
    assert "__INSTANCE_ID__" in cfg.maps.cdse_tiles_url_template


def test_A1_blank_strings_resolve_to_the_defaults_too():
    """A hand-edited `cdse_layer: ""` is "not set" as well; only a VALUE is an operator's own statement."""
    maps = MapsConfig(
        cdse_enabled=True,
        cdse_tiles_url_template="",
        cdse_tiles_attribution="   ",
        cdse_layer="",
        cdse_tile_matrix_set="",
    )
    assert maps.cdse_layer == CDSE_DEFAULT_LAYER
    assert maps.cdse_tile_matrix_set == CDSE_DEFAULT_TILE_MATRIX_SET


def test_A1_an_operator_value_is_never_rewritten():
    """The defaults fill a hole, they do not overrule a value: a private layer name survives validation."""
    maps = MapsConfig(
        cdse_enabled=True,
        cdse_layer="CUSTOM-S2-L2A",
        cdse_tile_matrix_set="WGS84",
        cdse_tiles_attribution="© Copernicus",
    )
    assert maps.cdse_layer == "CUSTOM-S2-L2A"
    assert maps.cdse_tile_matrix_set == "WGS84"
    assert maps.cdse_tiles_attribution == "© Copernicus"


def test_A1_negative_control_a_broken_operator_template_still_refuses():
    """The defaults must not paper over a template the operator DID set: a non-https one is still refused."""
    with pytest.raises(ValidationError) as exc:
        MapsConfig(cdse_enabled=True, cdse_tiles_url_template="http://cdse.example/__INSTANCE_ID__/{z}/{y}/{x}")
    assert "CDSE_TEMPLATE_NOT_HTTPS" in str(exc.value)


# ── the exact old-seed block loads as ENABLED ───────────────────────────────────────────────────────────


def test_A4_the_exact_old_seed_block_loads_as_enabled(tmp_path):
    """Today this loads as disabled and every tile request reports the provider as misconfigured."""
    cfg = load_config(str(_strict_config(tmp_path, dict(OLD_SEED_CDSE_BLOCK))))

    assert cfg.maps.cdse_enabled is True
    assert cfg.maps.cdse_layer == CDSE_DEFAULT_LAYER
    assert cfg.maps.cdse_tile_matrix_set == CDSE_DEFAULT_TILE_MATRIX_SET


def test_A4_the_auto_enabled_block_keeps_a_loadable_zoom_cap(tmp_path):
    """A config that listed the per-provider zoom map without `cdse` loaded before and must still load: the
    documented CDSE ceiling is filled in rather than the config refused at startup."""
    maps = {
        **OLD_SEED_CDSE_BLOCK,
        "basemap_provider_max_zoom": {"osm": 19, "google": 22, "satellite": 20, "planet": 18},
    }
    cfg = load_config(str(_strict_config(tmp_path, maps)))

    assert cfg.maps.cdse_enabled is True
    assert cfg.maps.basemap_provider_max_zoom["cdse"] == 14
    assert cfg.maps.basemap_provider_max_zoom["planet"] == 18


@pytest.mark.parametrize("endpoint", ENDPOINT_FIELDS)
def test_A4_a_seed_with_any_endpoint_set_keeps_the_operator_false(tmp_path, endpoint):
    """NEGATIVE CONTROL for the old-seed boundary: `false` beside a real endpoint value is an operator's own statement
    (they configured the provider and turned it off), so it is kept literally."""
    maps = {**OLD_SEED_CDSE_BLOCK, endpoint: "a-value-the-operator-set"}
    if endpoint == "cdse_tiles_url_template":
        maps[endpoint] = CDSE_DEFAULT_TILES_URL_TEMPLATE
    cfg = load_config(str(_strict_config(tmp_path, maps)))

    assert cfg.maps.cdse_enabled is False


def test_A4_a_seed_that_omits_the_endpoints_keeps_the_operator_false(tmp_path):
    """`cdse_enabled: false` alone is an explicit decision, not the old-seed pattern (which NAMES the four fields)."""
    maps = {"cdse_enabled": False}
    cfg = load_config(str(_strict_config(tmp_path, maps)))

    assert cfg.maps.cdse_enabled is False


def test_A4_an_enabled_seed_is_untouched_by_the_rule(tmp_path):
    """The rule only ever turns the provider ON for the old-seed pattern; an enabled config passes through."""
    cfg = load_config(str(_strict_config(tmp_path, {**OLD_SEED_CDSE_BLOCK, "cdse_enabled": True})))
    assert cfg.maps.cdse_enabled is True
