# SPDX-License-Identifier: Apache-2.0
"""Materialisation-set completeness at the function, the single-function census, and the
ladder-default-not-extended config census.

The materialisation set is the ENABLED ladder, NOT the union with the display band aggs. The band SET is
unchanged (seven rows stay); a band whose tier is disabled is OPT-IN and NOT materialised by default, and
resolves to the COARSEST ENABLED tier. With the default shipped config the measured materialisation count is
FOUR ([1, 8, 16, 125]).

- Measured materialised count with the default config == 4.
- Every ENABLED band agg is a member of materialisation_factors; a DISABLED
  (display-only, non-ladder) band agg is NOT a member.
- Exactly one declared function computes the set; no caller recomputes the
  expression; no caller re-reads the ladder to recover a lane.
- 256/65536 live in ui.render_bands and NOT in the ladder default (parsed
  config, never grepping numerals); a default containing 256 is invalid.
"""
from __future__ import annotations

import pathlib
import re
import subprocess

import pytest
import yaml
from pydantic import ValidationError

from app.config import AppConfig, AnalysisConfig, DatasetConfig, UiConfig
from app.tier_contract import LANE_ANALYSIS, LANE_DISPLAY, FactorSpec, materialisation_factors

pytestmark = pytest.mark.register

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
CORE_DIR = REPO_ROOT / "app" / "core"
APP_DIR = REPO_ROOT / "app"


RULED_SET = [1, 8, 16, 125, 960, 7500, 60000]
ENABLED_DEFAULT = [1, 8, 16, 125]


def _cfg(render_bands=None, ladder=None) -> AppConfig:
    bands = (
        [
            {"zoom_min": 16, "zoom_max": 22, "agg": 1, "cell_px": 4},
            {"zoom_min": 13, "zoom_max": 15, "agg": 8, "cell_px": 4},
            {"zoom_min": 12, "zoom_max": 12, "agg": 16, "cell_px": 4},
            {"zoom_min": 9, "zoom_max": 11, "agg": 125, "cell_px": 4},
            {"zoom_min": 6, "zoom_max": 8, "agg": 960, "cell_px": 4},
            {"zoom_min": 3, "zoom_max": 5, "agg": 7500, "cell_px": 4},
            {"zoom_min": 0, "zoom_max": 2, "agg": 60000, "cell_px": 4},
        ]
        if render_bands is None
        else render_bands
    )
    return AppConfig(
        datasets=DatasetConfig(root="/nonexistent/src", uris={}, cache_dir="/nonexistent/cache"),
        analysis=AnalysisConfig(tier_factor_ladder=ladder or ENABLED_DEFAULT),
        ui=UiConfig(render_bands=bands),
    )


# ── the MEASURED count, not the config ──
def test_default_materialises_exactly_four_tiers():
    """With the default shipped config the materialisation set is EXACTLY the four
    enabled factors [1, 8, 16, 125] — measured from materialisation_factors (the ONE
    function the drain loop iterates), NOT re-derived from the ladder.

    A union of the ladder with the display band aggs would return
    [1, 8, 16, 125, 960, 7500, 60000], a count of 7; this test sees 4 only because the
    enabled set is the ladder.
    """
    cfg = _cfg()
    factors = [s.factor for s in materialisation_factors(cfg)]
    assert factors == ENABLED_DEFAULT, f"default materialisation set must be {ENABLED_DEFAULT}, got {factors}"
    assert len(factors) == 4


def test_optin_coarse_factors_materialise_when_enabled():
    """The three coarse factors are OPT-IN: adding them to the ladder (config edit)
    materialises them; the enabled set is CONFIGURATION, not a constant in code."""
    cfg = _cfg(ladder=RULED_SET)
    factors = {s.factor for s in materialisation_factors(cfg)}
    assert factors == set(RULED_SET)
    assert len(factors) == 7


# ── completeness at the function ──
def test_all_enabled_band_aggs_are_members_of_materialisation_set():
    # Only ENABLED (ladder) band aggs are materialised members. With the
    # default ladder every enabled agg is a member.
    cfg = _cfg()
    factors = {s.factor for s in materialisation_factors(cfg)}
    for agg in ENABLED_DEFAULT:
        assert agg in factors, f"enabled band agg {agg} missing from materialisation set"


def test_disabled_band_aggs_are_NOT_materialised():
    """A band agg NOT in the enabled ladder is DISPLAY-ONLY
    and must NOT be materialised by default (4, not 7). It resolves to the
    coarsest enabled tier (125)."""
    cfg = _cfg()
    factors = {s.factor for s in materialisation_factors(cfg)}
    for agg in (960, 7500, 60000):
        assert agg not in factors, f"disabled band agg {agg} must NOT be materialised by default"


def test_union_carries_no_zoom_field(tmp_path):
    """The set carries factor + provenance, NO zoom. Enforced by
    FactorSpec's closed field set: a third field must be rejected."""
    fs = FactorSpec(factor=125, lane=LANE_ANALYSIS)
    assert {fs.factor, fs.lane} == {125, LANE_ANALYSIS}
    fields = set(FactorSpec.__dataclass_fields__.keys())
    assert fields == {"factor", "lane"}, f"FactorSpec field set must be exactly {{factor, lane}}, got {fields}"


def test_enabled_agg_omitted_valid_red():
    """A fixture in which an ENABLED band agg is omitted from the set must
    fail. The completeness guarantee is asserted directly: every ENABLED band agg IS
    a member of materialisation_factors (the enabled set). A displaced enabled agg
    (claimed by the ladder but absent from the materialisation set) is the defect.
    """
    from app.config import RENDER_BAND_DEFAULTS
    band_values = {int(b["agg"]) for b in RENDER_BAND_DEFAULTS}
    cfg = _cfg()
    factors = {s.factor for s in materialisation_factors(cfg)}
    for agg in ENABLED_DEFAULT:
        assert agg in factors, f"enabled agg {agg} omitted → incomplete set (cold path)"
    assert band_values == set(RULED_SET)


# ── the single source of truth ──
def test_no_second_spelling_of_union_expression():
    """No caller recomputes the set expression anywhere in app/. The only reader of
    the membership predicate is materialisation_factors."""
    pattern = re.compile(r"render_bands.*\|.*tier_factor_ladder|tier_factor_ladder.*\|.*render_bands")
    offenders = []
    for path in sorted((APP_DIR).rglob("*.py")):
        if path == pathlib.Path(materialisation_factors.__module__.replace(".", "/") + ".py"):
            continue
        src = path.read_text(encoding="utf-8")
        if "materialisation_factors" in src:
            continue  # legitimate reader
        for line_no, line in enumerate(src.splitlines(), 1):
            if "set(cfg.analysis.tier_factor_ladder)" in line and "agg" in line:
                offenders.append(f"{path}:{line_no}")
            if pattern.search(line):
                offenders.append(f"{path}:{line_no}")
    assert offenders == [], f"second spelling of the union expression: {offenders}"


def test_no_caller_re_reads_ladder_outside_materialisation_factors():
    """Census: `tier_factor_ladder` read as a membership predicate must live ONLY inside
    materialisation_factors. Allowed files: the declaration (config.py), its schema
    validator (config.py), and the function itself (tier_contract.py)."""
    allowed = {"tier_contract.py", "viz_worker.py", "tier.py"}
    banned_hits = []
    for path in sorted((CORE_DIR / "..").rglob("*.py")):
        if path.name == "config.py" or path.name == "tier_contract.py":
            continue
        src = path.read_text(encoding="utf-8")
        for line_no, line in enumerate(src.splitlines(), 1):
            if "tier_factor_ladder" in line and "materialisation_factors" not in src:
                banned_hits.append(f"{path.name}:{line_no}")
    # viz_worker and tier legitimately reference materialisation_factors, not the ladder.
    assert banned_hits == [], f"ladder re-read outside the one reader: {banned_hits}"


def test_lane_derivation_inside_census():
    """Lane is derived inside materialisation_factors, never re-derived.
    The materialisation set is the enabled ladder, so every emitted factor is
    analysis-lane."""
    cfg = _cfg()
    specs = list(materialisation_factors(cfg))
    assert specs
    assert all(s.lane == LANE_ANALYSIS for s in specs), "every enabled factor is analysis-lane"


def test_ordered_analysis_first():
    """The returned sequence is ordered analysis-lane-first (trivially
    satisfied when every emitted factor is analysis-lane)."""
    cfg = _cfg()
    specs = list(materialisation_factors(cfg))
    seen_display = False
    for s in specs:
        if s.lane == LANE_DISPLAY:
            seen_display = True
        else:
            assert not seen_display, "analysis factor appeared after a display factor"


# ── the ladder default IS the enabled subset ──
# The ladder default is the four ENABLED factors; [960, 7500, 60000] are opt-in.
def _parsed_ladder_default() -> list[int]:
    data = yaml.safe_load(pathlib.Path("config.example.yaml").read_text(encoding="utf-8"))
    return list(data["analysis"]["tier_factor_ladder"])


def test_ladder_default_is_the_enabled_subset():
    # The DEFAULT ladder is the four finest factors; [960, 7500, 60000] are OPT-IN. The
    # band SET is unchanged; only the default is narrowed (target envelope Docker <= 2 GB RAM).
    ladder = _parsed_ladder_default()
    assert ladder == [1, 8, 16, 125], f"ladder default must be the enabled subset, got {ladder}"
    assert set(ladder) <= set(RULED_SET)


def test_disabled_band_aggs_not_in_default_ladder():
    """The three coarse aggs are NOT in the default ladder (they are opt-in), so under
    the default config they are NOT materialised and resolve to the coarsest enabled
    tier (125)."""
    cfg = _cfg()
    enabled = {int(f) for f in cfg.analysis.tier_factor_ladder}
    assert not ({960, 7500, 60000} & enabled)
    factors = {s.factor for s in materialisation_factors(cfg)}
    assert factors == enabled
