# SPDX-License-Identifier: Apache-2.0
"""The `CDSE_PARTIAL_CONFIG` refusal is gone because it can no longer fire.

The first pass resolved an absent or blank CDSE endpoint to the public default in a field validator, which made the
later `missing` check in `_check_cdse_provider_config` unreachable: a `str` field can hold neither None nor "" by the
time the model validator runs. A refusal that cannot fire is not a safety net, it is a false one — a reader believes
a partially-configured provider is refused at startup when it is filled in.

These tests pin the behaviour that replaced it: EACH endpoint, blanked on its own with the provider enabled, resolves
to the public default and loads. At the base commit every one of them raised `CDSE_PARTIAL_CONFIG`.

Original to LUC Analytics.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from app.config_maps import (
    CDSE_DEFAULT_LAYER,
    CDSE_DEFAULT_TILE_MATRIX_SET,
    CDSE_DEFAULT_TILES_ATTRIBUTION,
    CDSE_DEFAULT_TILES_URL_TEMPLATE,
    MapsConfig,
)

DEFAULTS = {
    "cdse_tiles_url_template": CDSE_DEFAULT_TILES_URL_TEMPLATE,
    "cdse_tiles_attribution": CDSE_DEFAULT_TILES_ATTRIBUTION,
    "cdse_layer": CDSE_DEFAULT_LAYER,
    "cdse_tile_matrix_set": CDSE_DEFAULT_TILE_MATRIX_SET,
}


@pytest.mark.parametrize("field", sorted(DEFAULTS))
@pytest.mark.parametrize("blank", [None, "", "   "])
def test_each_blank_endpoint_loads_on_its_public_default(field, blank):
    maps = MapsConfig(cdse_enabled=True, **{field: blank})
    assert getattr(maps, field) == DEFAULTS[field]


def test_the_removed_refusal_code_is_not_left_in_the_module():
    """A ratchet: the dead code stays dead. The message named the missing fields, which is what made it read like a
    working guard. The scan looks for the raise-shaped token (`CODE:`), so a comment explaining the removal is fine."""
    source = Path(__file__).resolve().parents[2].joinpath("app/config_maps.py").read_text(encoding="utf-8")
    assert "CDSE_PARTIAL_CONFIG:" not in source
