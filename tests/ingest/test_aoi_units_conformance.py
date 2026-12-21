# SPDX-License-Identifier: Apache-2.0
"""The AOI unit domain has ONE owner, and the unit-absence tests are preserved.

Two independent guards live here, both fail-loud by construction:

  * the CONFORMANCE guard: every unit `IngestConfig.aoi_units` OFFERS must be one
    `app.ingest.geometry_build` can actually CONVERT. Config and converter share one owner
    plus one fail-closed dispatch; nothing structurally prevents someone widening the config
    without widening the converter, so the divergence is asserted instead of assumed.

  * the PRESERVATION control: the two test FUNCTIONS that guard unit ABSENCE end-to-end
    (a size with no unit must be refused, never defaulted) must stay byte-identical. The UI
    unit select mechanism does not change what reaches the backend, because a statically
    determined unit label still SENDS a unit. Relaxing those two functions would weaken the
    contract, so their source is pinned rather than trusted.
"""
from __future__ import annotations

import ast
import json
import pathlib

import pytest

import app.ingest.geometry_build as gb
from app.config import IngestConfig

pytestmark = pytest.mark.register

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]


# ── the single owner ────────────────────────────────────────────────────
def test_aoi_units_is_the_single_owner_of_the_offered_domain():
    cfg = IngestConfig()
    assert cfg.aoi_units == {"area": ["ha"], "radius": ["km"], "buffer": ["m"]}


def test_size_and_buffer_unit_lists_are_derived_views_not_second_sources():
    """They must FOLLOW `aoi_units`, and must not be independently assignable."""
    cfg = IngestConfig()
    assert cfg.aoi_size_units == ["ha", "km"]     # area units then radius units
    assert cfg.aoi_buffer_units == ["m"]          # offered buffer entry unit
    assert cfg.aoi_buffer_accepted_units == ["m", "km"]

    # Derivation is real, not a coincidence of matching defaults.
    widened = IngestConfig(aoi_units={"area": ["ha"], "radius": ["km", "mi"], "buffer": ["m"]})
    assert widened.aoi_size_units == ["ha", "km", "mi"]
    assert widened.aoi_buffer_units == ["m"]
    assert widened.aoi_buffer_accepted_units == ["m", "km"]

    # And there is no second ASSIGNABLE source: the old field names are properties now, so
    # a stray kwarg cannot reintroduce metres behind the config's back.
    assert IngestConfig(aoi_size_units=["ha", "km", "m"]).aoi_size_units == ["ha", "km"]
    assert IngestConfig(aoi_buffer_units=["km", "m"]).aoi_buffer_units == ["m"]
    assert IngestConfig(aoi_buffer_accepted_units=["km", "m"]).aoi_buffer_accepted_units == ["m", "km"]
    with pytest.raises((AttributeError, ValueError)):
        IngestConfig().aoi_size_units = ["ha", "km", "m"]     # type: ignore[misc]


# ── the conformance guard, plus its own negative control ────────────────
def _unconvertible(units: dict[str, list[str]]) -> list[str]:
    """Every OFFERED unit that the converter cannot actually convert.

    Probes the real converters with a real value, so it tracks the dispatch arms rather
    than any list of what they are believed to be.
    """
    bad: list[str] = []
    for kind in ("area", "radius"):
        for unit in units.get(kind, []):
            try:
                gb.radius_m_from_size(1.0, unit)
            except gb.SizeUnitError:
                bad.append(f"size:{unit}")
    for unit in units.get("buffer", []):
        try:
            gb.buffer_m_from_size(1.0, unit)
        except gb.SizeUnitError:
            bad.append(f"buffer:{unit}")
    return bad


def test_every_offered_unit_is_convertible():
    """The shipped config offers nothing `geometry_build` would refuse."""
    assert _unconvertible(IngestConfig().aoi_units) == []


def test_the_conformance_guard_fails_loudly_on_a_seeded_bogus_unit():
    """Negative control: the guard above is only worth having if it can fail.

    Seeds exactly the mistake a shared owner makes possible: a unit added to the OFFERED
    domain that no converter arm handles. The API would reject it with a 422 at runtime, i.e.
    the control would be advertised to users and then refused.
    """
    seeded = IngestConfig(aoi_units={"area": ["ha"], "radius": ["km", "mi"], "buffer": ["km"]})
    assert _unconvertible(seeded.aoi_units) == ["size:mi"]

    seeded_buffer = IngestConfig(aoi_units={"area": ["ha"], "radius": ["km"], "buffer": ["m", "mi"]})
    assert _unconvertible(seeded_buffer.aoi_units) == ["buffer:mi"]


# ── the published surfaces ──────────────────────────────────────────────
def test_meta_publishes_the_unit_domain():
    """`/api/meta` is the frontend's ONLY source of the unit lists."""
    from app.api import schemas

    cfg = IngestConfig()
    body = schemas.MetaResponse(
        loss_years=[2021], driver_keys=[], driver_labels={}, none_floor_ha=0.0,
        mixed_threshold=0.0,
        units={kind: list(units) for kind, units in cfg.aoi_units.items()},
    )
    assert body.units == {"area": ["ha"], "radius": ["km"], "buffer": ["m"]}


# ── the unit-absence tests stay byte-identical ──────────────
PRESERVED_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "preserved_unit_absence_functions.json"


def _function_source(rel_path: str, name: str) -> str:
    src = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
    for node in ast.parse(src).body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            segment = ast.get_source_segment(src, node)
            assert segment is not None
            return segment
    raise AssertionError(f"{name} has been REMOVED from {rel_path} — AC-15 breach")


def test_the_unit_absence_contract_functions_are_byte_unmodified():
    """A FUNCTION-level check, deliberately NOT a whole-file diff.

    Both files legitimately change elsewhere, so a file-level diff would false-fail. Only
    these two named functions are pinned.

    If this fails, do NOT update the fixture. The fixture IS the contract, and these two
    functions guard the 2 mm bug class for direct-API, stale-bundle and non-UI clients that
    a UI-side static label cannot reach.
    """
    expected = json.loads(PRESERVED_FIXTURE.read_text(encoding="utf-8"))
    assert len(expected) == 2, "the fixture must pin exactly the two #157 AC-6 functions"

    for key, want in expected.items():
        rel_path, name = key.split("::")
        assert _function_source(rel_path, name) == want, (
            f"{key} was modified. A7 retires the #158 UI select mechanism ONLY; the #157 "
            f"backend unit-ABSENCE refusal is out of scope and must stay exactly as it is."
        )
