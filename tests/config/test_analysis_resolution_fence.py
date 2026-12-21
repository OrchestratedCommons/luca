# SPDX-License-Identifier: Apache-2.0
"""Analysis-resolution fence: the analysis lane always resolves at NATIVE resolution.

`test_analysis_resolves_at_native` asserts the property itself: whatever tier-factor ladder
is configured, the analysis lane's factor set equals that ladder exactly (nothing dropped,
added or substituted by a coarser factor).
"""
from __future__ import annotations

import pytest

from app.config import AppConfig, AnalysisConfig, DatasetConfig
from app.tier_contract import (
    LANE_ANALYSIS,
    FactorSpec,
    factors_in_union,
    materialisation_factors,
)


def _cfg(ladder) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        analysis=AnalysisConfig(tier_factor_ladder=ladder),
    )


def test_analysis_resolves_at_native():
    """The analysis path resolves at NATIVE resolution across three ladders.

    The observable is the analysis lane's factor set. Ladders covered: the shipped
    default [1,8,16,125], one non-default, and the single-rung [1].

    Per ladder, every FactorSpec returned for the analysis lane carries
    lane == LANE_ANALYSIS and the factor set equals the configured ladder EXACTLY, so no
    factor is dropped, none is added, and none is SUBSTITUTED by a coarser one. A coarsened
    ladder would emit fewer factors (or the native rung would vanish) and fail here.
    """
    # The three ladders:
    for ladder in ([1, 8, 16, 125], [1, 8, 16, 125, 960, 7500], [1]):
        specs = materialisation_factors(_cfg(ladder))
        assert all(s.lane == LANE_ANALYSIS for s in specs), (
            "every analysis factor must be analysis-lane"
        )
        factors = [s.factor for s in specs]
        assert factors == ladder, (
            f"analysis must resolve at native {ladder}, got {factors} — "
            "a dropped/added/substituted factor is a coarsened analysis path"
        )

    # Cheap exact check on one configuration: the default tuples.
    cfg = _cfg([1, 8, 16, 125])
    assert materialisation_factors(cfg) == (
        FactorSpec(1, LANE_ANALYSIS),
        FactorSpec(8, LANE_ANALYSIS),
        FactorSpec(16, LANE_ANALYSIS),
        FactorSpec(125, LANE_ANALYSIS),
    )
    assert factors_in_union(cfg) == (1, 8, 16, 125)
