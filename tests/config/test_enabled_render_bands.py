# SPDX-License-Identifier: Apache-2.0
"""The enabled-bands reader (`enabled_render_bands`).

- /api/meta is unchanged, proven against a golden captured before the helper was introduced.
- ONE derivation: lists.py does not spell the enabled-set comprehension; it calls
  enabled_render_bands, so the helper's output and /api/meta's disabled flags agree by
  construction.
- Ordering is part of the contract: finest-first by agg ascending.
- Purity, made checkable: determinism, no config mutation, and no caller-visible mutation
  (copies of the mutable RenderBand rows).

The golden fixtures (tests/fixtures/api_meta_golden_{default,nondefault}.json)
record the `git rev-parse` at which they were captured in their `_captured_at`
field — a golden whose provenance is not recorded is a remembered payload.
"""
from __future__ import annotations

import copy
import json
import pathlib

import pytest

from app.api.routers.lists import meta
from app.config import AppConfig, AnalysisConfig, DatasetConfig, UiConfig
from app.tier_contract import enabled_render_bands

FIXTURES = pathlib.Path(__file__).resolve().parents[2] / "tests" / "fixtures"

ENABLED_DEFAULT = [1, 8, 16, 125]


def _cfg(ladder=None) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        analysis=AnalysisConfig(tier_factor_ladder=ladder or ENABLED_DEFAULT),
        ui=UiConfig(),
    )


def _load_golden(name: str) -> tuple[str, dict]:
    """Return (captured_sha, payload) from a golden fixture."""
    doc = json.loads((FIXTURES / f"api_meta_golden_{name}.json").read_text(encoding="utf-8"))
    return doc["_captured_at"], doc["payload"]


# ── /api/meta unchanged against the golden ───────────
def test_meta_default_matches_golden():
    """Semantic equality (parsed payload == golden, INCLUDING each band's disabled
    flag) for the shipped default ladder."""
    captured, golden = _load_golden("default")
    assert captured, "golden must record its provenance sha"
    payload = meta(cfg=_cfg()).model_dump()
    assert payload == golden
    # byte equality under a FIXED serialisation (key order fixed by sort_keys).
    fixed = lambda p: json.dumps(p, sort_keys=True, separators=(",", ":"))
    assert fixed(payload) == fixed(golden)


def test_meta_nondefault_matches_golden():
    """The same for one NON-default ladder (960 opt-in): /api/meta matches for any
    ladder, and the disabled flags reflect the opt-in set."""
    captured, golden = _load_golden("nondefault")
    assert captured, "golden must record its provenance sha"
    payload = meta(cfg=_cfg(ladder=[1, 8, 16, 125, 960])).model_dump()
    assert payload == golden
    fixed = lambda p: json.dumps(p, sort_keys=True, separators=(",", ":"))
    assert fixed(payload) == fixed(golden)


def test_golden_provenance_records_the_merge_base_capture():
    """The golden's provenance sha (the code the goldens were captured from) must be
    recorded as a full 40-char sha, never guessed."""
    for name in ("default", "nondefault"):
        captured, _ = _load_golden(name)
        assert len(captured) == 40 and all(c in "0123456789abcdef" for c in captured), (
            f"golden {name} provenance must be a 40-char sha, got {captured!r}"
        )


# ── ONE derivation ────────────────────────────────────────────────
def test_helper_and_meta_disabled_flags_agree_by_construction():
    """A band is DISABLED in /api/meta iff its agg is NOT in the helper's output —
    the helper is the single derivation the meta handler consumes."""
    cfg = _cfg()
    helper_aggs = {int(b.agg) for b in enabled_render_bands(cfg)}
    payload = meta(cfg=cfg).model_dump()
    by_agg = {int(b["agg"]): b for b in payload["render_bands"]}
    assert len(by_agg) == 7
    for agg, band in by_agg.items():
        assert band["disabled"] == (agg not in helper_aggs), (
            f"agg {agg}: disabled flag must agree with the enabled_render_bands set"
        )
    assert helper_aggs == set(ENABLED_DEFAULT)


# ── ordering is part of the contract ─────────────────────────────
def test_returns_finest_first_by_agg_ascending():
    """enabled_render_bands returns rows ordered finest-first by agg ASCENDING —
    asserted directly because callers that walk the bands depend on the order and
    an ordering nobody asserts is an ordering the next refactor is free to change."""
    for ladder in (ENABLED_DEFAULT, [1, 8, 16, 125, 960, 7500, 60000], [1]):
        cfg = _cfg(ladder=ladder)
        rows = enabled_render_bands(cfg)
        aggs = [int(b.agg) for b in rows]
        assert aggs == sorted(aggs), f"must be agg-ascending, got {aggs}"
        assert aggs == sorted({int(f) for f in cfg.analysis.tier_factor_ladder}), (
            f"enabled rows must equal the ladder, got {aggs}"
        )


# ── purity, made checkable ───────────────────────────────────────
def test_determinism():
    """Two calls with the same cfg return equal tuples; two cfg objects built from
    the same input return equal tuples. A clock or module-state dependence that
    survives this is not reachable from the helper's inputs."""
    cfg_a = _cfg()
    cfg_b = _cfg()
    assert enabled_render_bands(cfg_a) == enabled_render_bands(cfg_a)
    assert enabled_render_bands(cfg_a) == enabled_render_bands(cfg_b)


def test_no_config_mutation():
    """cfg is deep-compared before and after the call and is unchanged."""
    cfg = _cfg()
    before = copy.deepcopy(cfg)
    enabled_render_bands(cfg)
    assert cfg == before


def test_no_caller_visible_mutation():
    """Mutating a returned row must NOT mutate cfg's band: the tuple of existing
    mutable RenderBand objects would let a caller mutate shared config state, so
    the helper returns COPIES and this test proves it."""
    cfg = _cfg()
    rows = list(enabled_render_bands(cfg))
    assert rows, "expected at least the default enabled rows"
    original_aggs = [b.agg for b in cfg.ui.render_bands]
    row = rows[0]
    before_agg = row.agg
    row.agg = before_agg + 999999  # mutate the returned row in place
    assert row.agg != before_agg  # the returned row itself changed...
    assert [b.agg for b in cfg.ui.render_bands] == original_aggs  # ...but cfg is untouched
