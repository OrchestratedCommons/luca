# SPDX-License-Identifier: Apache-2.0
"""The render-bands precondition is a failing test, not a paragraph of prose.

The suite fails loudly at collection if `ui.render_bands` is absent from the config
model, rather than raising an AttributeError from a background drain thread. On a tree
without the render-band config surface this fails naming that missing surface.
"""
from __future__ import annotations

import pytest

pytestmark = pytest.mark.register


def test_render_bands_present_and_rows_carry_integer_agg():
    from app.config import AppConfig, UiConfig

    ui = UiConfig()  # the render-bands config surface
    assert hasattr(ui, "render_bands"), (
        "cfg.ui.render_bands is ABSENT — seam B cannot be built before "
        "seam A's ui.render_bands is live. See SPEC §0.3."
    )
    assert len(ui.render_bands) > 0
    for band in ui.render_bands:
        agg = band.agg
        assert isinstance(agg, (int, float)) and float(agg).is_integer() and not isinstance(agg, bool), (
            f"ui.render_bands row {band.zoom_min}-{band.zoom_max} has "
            f"non-integer agg {agg!r}"
        )
        assert int(agg) >= 1


def test_appconfig_exposes_render_bands():
    from app.config import AppConfig

    cfg = AppConfig(
        datasets=__import__("app.config", fromlist=["DatasetConfig"]).DatasetConfig(
            root="/x", uris={}, cache_dir="/c"
        )
    )
    bands = cfg.ui.render_bands
    assert len(bands) >= 1


def test_shipped_band_aggs_are_lattice_members():
    """The shipped band aggs (the lattice [1,8,16,125,960,7500,60000]) are legal under the
    ladder schema validator too: the ladder carries the same seven factors as the display table."""
    from app.config import AnalysisConfig, AppConfig, UiConfig

    cfg = AppConfig(
        datasets=__import__("app.config", fromlist=["DatasetConfig"]).DatasetConfig(
            root="/x", uris={}, cache_dir="/c"
        ),
        ui=UiConfig(),
        analysis=AnalysisConfig(tier_factor_ladder=[1, 8, 16, 125, 960, 7500, 60000]),
    )
    agg_values = {int(b.agg) for b in cfg.ui.render_bands}
    assert {1, 8, 16, 125, 960, 7500, 60000} <= agg_values
