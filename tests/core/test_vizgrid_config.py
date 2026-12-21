# SPDX-License-Identifier: Apache-2.0

"""The vizgrid tier set, its validation checks and the switch.

The analysis ladder and the render-band checks behave as before; the `viz.tier_factors` set is
read through ONE reader and validated by check 3a, a nesting check and check 3c.
"""
from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, RenderBand, VizConfig


def _cfg(tmp_path: Path, **viz: object) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}, cache_dir=str(tmp_path / "cache")),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(**viz),  # type: ignore[arg-type]
    )


def test_default_tier_set_and_reader(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    assert cfg.viz.tier_factors == [1, 8, 16, 64]
    assert tc.vizgrid_tier_factors(cfg) == (1, 8, 16, 64)

    # The old ladder and its materialisation set are untouched.
    assert cfg.analysis.tier_factor_ladder == [1, 8, 16, 125]
    assert tuple(s.factor for s in tc.materialisation_factors(cfg)) == (1, 8, 16, 125)

    # The reader reads `viz.tier_factors` and no other key.
    other = _cfg(tmp_path)
    other.analysis.tier_factor_ladder = [1, 2, 4]
    assert tc.vizgrid_tier_factors(other) == (1, 8, 16, 64)

    # Unsorted input is returned sorted.
    unsorted = _cfg(tmp_path, tier_factors=[64, 1, 16, 8])
    assert tc.vizgrid_tier_factors(unsorted) == (1, 8, 16, 64)

    opt_in = _cfg(tmp_path, tier_factors=[1, 8, 16, 64, 320, 960, 4800, 14400])
    assert tc.vizgrid_tier_factors(opt_in) == (1, 8, 16, 64, 320, 960, 4800, 14400)

    # The `viz` section may be absent entirely and the reader still answers.
    bare = AppConfig(datasets=DatasetConfig(uris={}))
    assert tc.vizgrid_tier_factors(bare) == (1, 8, 16, 64)

    # check 3a: 128 does not divide the native-grid gcd.
def test_tier_factor_validation_checks(tmp_path: Path) -> None:
    # check 3a — 128 does not divide the native-grid gcd.
    with pytest.raises(ValidationError) as excinfo:
        _cfg(tmp_path, tier_factors=[1, 8, 16, 128])
    assert "check 3a" in str(excinfo.value)
    # the nesting check: every enabled factor divides 64 or is divided by 64.
    # the new nesting check — every enabled factor divides 64 or is divided by 64.
    for bad in ([1, 8, 16, 64, 125], [1, 8, 16, 64, 7500], [1, 8, 16, 48, 64]):
        with pytest.raises(ValidationError) as excinfo:
            _cfg(tmp_path, tier_factors=bad)
        assert "nesting" in str(excinfo.value)
    # check 3c: f <= 65,535.
    # check 3c — f <= 65,535.
    with pytest.raises(ValidationError) as excinfo:
        _cfg(tmp_path, tier_factors=[1, 64, 14400, 72000])
    assert "check 3c" in str(excinfo.value)

    # a set without native (1), a duplicate, a bool and a value < 1 are all refused.
    with pytest.raises(ValidationError):
        _cfg(tmp_path, tier_factors=[8, 16, 64])
    with pytest.raises(ValidationError):
        _cfg(tmp_path, tier_factors=[1, 8, 8, 64])
    with pytest.raises(ValidationError):
        _cfg(tmp_path, tier_factors=[True, 8, 16, 64])
    with pytest.raises(ValidationError):
        _cfg(tmp_path, tier_factors=[0, 1, 8])
    with pytest.raises(ValidationError):
        _cfg(tmp_path, tier_factors=[1, -4])

    # the two opt-in sets load.
    for good in ([1, 8, 16, 64, 320, 960, 4800, 14400], [1, 2, 4, 8, 16, 32, 64]):
        assert tc.vizgrid_tier_factors(_cfg(tmp_path, tier_factors=good)) == tuple(sorted(good))

    # The render-band check 3a and the analysis ladder check are unchanged.
    from app.config import _validate_render_bands

    band = RenderBand(zoom_min=0, zoom_max=22, agg=128, cell_px=1)
    with pytest.raises(ValueError) as excinfo:
        _validate_render_bands(
            [band], hysteresis_zoom=0.5, projection_m_per_px_z0=156543.03
        )
    assert "check 3a" in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        AppConfig(
            datasets=DatasetConfig(uris={}),
            analysis={"tier_factor_ladder": [1, 8, 16, 125, 125]},
        )
    assert "duplicates" in str(excinfo.value)
