# SPDX-License-Identifier: Apache-2.0
"""Tests that the CDSE tile URL carries a SHOWLOGO parameter resolved from config.

Sentinel Hub burns the "Copernicus - Europe's eyes on Earth" watermark into every tile unless
SHOWLOGO is false, which makes the map show repeated logos at every zoom. Sentinel Hub restricts
SHOWLOGO by account tier, so whether it takes effect depends on the instance; with SHOWLOGO=false
the same tile comes back without the watermark and otherwise identical.

The value comes from config (`cdse_show_logo`), never from a literal, so it can be changed by
editing the config file without a code change.
"""
from __future__ import annotations

from app.api.routers.basemap import _cdse_tile_url
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig

TEMPLATE = "https://example.invalid/ogc/wmts/__INSTANCE_ID__?SERVICE=WMTS&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"


def _cfg(**maps: object) -> AppConfig:
    base: dict[str, object] = {
        "cdse_enabled": True,
        "cdse_tiles_url_template": TEMPLATE,
        "cdse_tiles_attribution": "Contains modified Copernicus Sentinel data [Year]",
        "cdse_layer": "TRUE_COLOR",
        "cdse_tile_matrix_set": "PopularWebMercator256",
    }
    base.update(maps)
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(**base),  # type: ignore[arg-type]
    )


def _url(**maps: object) -> str:
    return _cdse_tile_url(_cfg(**maps), "INSTANCE", 12, 1998, 1214, "2026-08-14", "2026-09-11")


def test_default_suppresses_the_watermark() -> None:
    # The default renders correctly: the app shows the attribution (naming the imagery year) in
    # its own attribution bar, so it does not also need it stamped across the raster.
    assert "SHOWLOGO=false" in _url()


def test_the_logo_can_be_turned_back_on_by_CONFIG_alone() -> None:
    # Changing this behaviour is a config edit, not a code change. A test that only asserted the
    # default would pass equally against a hardcoded literal; this case tells config from constant.
    assert "SHOWLOGO=true" in _url(cdse_show_logo=True)


def test_showlogo_does_not_disturb_the_other_query_parameters() -> None:
    u = _url()
    for expected in (
        "LAYER=TRUE_COLOR",
        "TILEMATRIXSET=PopularWebMercator256",
        "PRIORITY=mostRecent",
        "MAXCC=100.0",
        "TIME=",
    ):
        assert expected in u, expected
    # exactly one SHOWLOGO, not one per arm of some conditional
    assert u.count("SHOWLOGO=") == 1


def test_the_instance_id_is_substituted_and_the_sentinel_is_gone() -> None:
    # Not the subject of these tests, but it shares this function, and a query-string change can
    # disturb it.
    u = _url()
    assert "__INSTANCE_ID__" not in u
    assert "/wmts/INSTANCE?" in u
