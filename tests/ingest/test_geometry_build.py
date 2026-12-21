# SPDX-License-Identifier: Apache-2.0
"""Guard tests for the geometry contract in app/ingest/geometry_build.py.

Each test asserts an output property of the produced geometry (area, interior-ring count,
containment), never a spy or a call-assertion, which would leave the behaviour unguarded.
"""
from __future__ import annotations

import math

import pyproj
import pytest
from shapely.geometry import Point, Polygon, shape

from app.ingest import geometry_build as gb

_GEOD = pyproj.Geod(ellps="WGS84")


def _true_area_m2(geom) -> float:
    """Geodesic area on the WGS84 ellipsoid — independent of the CRS the builder chose."""
    area, _perimeter = _GEOD.geometry_area_perimeter(geom)
    return abs(area)


def _within_pct(actual: float, expected: float, pct: float) -> bool:
    return abs(actual - expected) / expected <= pct / 100.0


# ── Disc from an area ─────────────────────────────────────────────────────────
def test_area_ha_yields_disc_of_requested_area():
    """Point + area(ha) -> solid disc whose true area is within 1 % of the ask.

    FAILS on any wrong constant: a missing x10_000 (ha->m2), a missing sqrt, or pi in
    the wrong place all move the produced area by orders of magnitude.
    """
    requested_ha = 3.92
    r = gb.radius_m_from_size(requested_ha, "ha")
    assert _within_pct(r, math.sqrt(requested_ha * 10_000 / math.pi), 0.001)

    disc = gb.build_aoi(Point(-75.78, 5.16), radius_m=r, buffer_m=None, quad_segs=32)
    assert disc.geom_type == "Polygon"
    assert _within_pct(_true_area_m2(disc), requested_ha * 10_000, 1.0)


# ── Disc from a radius ────────────────────────────────────────────────────────
def test_radius_km_yields_disc_of_that_radius():
    """Point + radius -> solid disc of r = km*1000.

    FAILS on any unit-scaling error (km read as m => 1000x too small).

    Metres are not an offered radius unit anywhere in the stack, and the converter refuses
    them rather than converting them; that refusal is asserted in
    `test_metres_is_not_a_size_unit` below.
    """
    assert gb.radius_m_from_size(0.5, "km") == pytest.approx(500.0)
    assert gb.radius_m_from_size(0.002, "km") == pytest.approx(2.0)   # the 2 mm trap, km-side

    disc = gb.build_aoi(Point(-75.78, 5.16), radius_m=500.0, buffer_m=None, quad_segs=64)
    # A 64-quad-segment polygon under-fills the true circle by <0.1 %.
    assert _within_pct(_true_area_m2(disc), math.pi * 500.0**2, 1.0)


# ── Unbuffered output is solid ────────────────────────────────────────────────
def test_unbuffered_output_is_solid_disc_not_annulus():
    """UNBUFFERED => SOLID. Zero interior rings, and it contains its own point.

    FAILS if an always-annulus behaviour (a pinhole `eps` subtracted at the centre) is
    re-introduced.
    """
    src = Point(-75.78, 5.16)
    disc = gb.build_aoi(src, radius_m=111.7, buffer_m=None, quad_segs=32)

    assert len(disc.interiors) == 0, "unbuffered output must have NO interior ring"
    assert disc.contains(src), "a solid disc contains its own source point"


# ── Buffered output is an annulus ─────────────────────────────────────────────
def test_buffered_point_is_annulus_excluding_the_aoi():
    """BUFFERED => ANNULUS, and the annulus is wanted.

    FAILS if anyone "fixes" the donut into a solid disc. This is the deliberate inverse
    of the unbuffered case: both must hold simultaneously. The ring excludes the AOI,
    and that separation is the entire point of the feature.
    """
    src = Point(-75.78, 5.16)
    r, b = 111.7, 500.0
    ring = gb.build_aoi(src, radius_m=r, buffer_m=b, quad_segs=64)

    assert ring.geom_type == "Polygon"
    assert len(ring.interiors) == 1, "a buffered point must yield EXACTLY one interior ring"
    assert not ring.contains(src), "the ring must EXCLUDE the AOI it surrounds"

    expected = math.pi * ((r + b) ** 2 - r**2)
    assert _within_pct(_true_area_m2(ring), expected, 1.0)


# ── Unit is required (unit-raise arm) ─────────────────────────────────────────
def test_size_without_unit_raises():
    """AC-6: the unit is REQUIRED and never defaulted.

    FAILS the instant any layer introduces a default unit — which is exactly how the
    source's 2 mm bug is re-introduced. This is the mechanised form of "never infer the
    unit": a static claim would be unguarded; a refusal is a fact about behaviour.
    """
    for bad in (None, "", "   "):
        with pytest.raises(gb.SizeUnitError):
            gb.radius_m_from_size(3.92, bad)
    with pytest.raises(gb.SizeUnitError):
        gb.radius_m_from_size(3.92, "hectares")      # not in the explicit domain
    with pytest.raises(gb.SizeUnitError):
        gb.buffer_m_from_size(0.5, None)
    with pytest.raises(gb.SizeUnitError):
        gb.buffer_m_from_size(0.5, "ha")             # a buffer is a length, not an area
    with pytest.raises(gb.SizeUnitError):
        gb.derive_readback(size_value=3.92, size_unit=None)


# ── unit-domain guards ──────────────────────────────────────────────────────────
# Radius accepts ha and km only; buffer accepts m and km. An unknown unit is always
# refused so no fallback path can silently reinterpret a value.
#
# NOTE the separation of concerns from `test_size_without_unit_raises` above: that test
# guards unit ABSENCE (the end-to-end 2 mm contract). These guard the accepted UNIT DOMAIN.
def test_metres_is_not_a_size_unit():
    """`radius_m_from_size` accepts exactly ha + km."""
    with pytest.raises(gb.SizeUnitError):
        gb.radius_m_from_size(4, "m")
    # And the accepted pair still converts, so this is a narrowing, not a breakage.
    assert gb.radius_m_from_size(0.5, "km") == pytest.approx(500.0)
    assert gb.radius_m_from_size(3.92, "ha") == pytest.approx(math.sqrt(3.92 * 10_000 / math.pi))


def test_buffer_accepts_metres_and_km_and_unknown_units_still_raise():
    """Explicit m/km arms, no fallback arm.

    The accepted pair is explicit (`m`, `km`). Unknown tokens must still raise so no
    fallback interpretation path can silently return a distance.
    """
    assert gb.buffer_m_from_size(250, "m") == pytest.approx(250.0)
    assert gb.buffer_m_from_size(0.5, "km") == pytest.approx(500.0)
    for bad in ("mi", "metres", "0", "", None):
        with pytest.raises(gb.SizeUnitError):
            gb.buffer_m_from_size(250, bad)


def test_no_module_level_unit_domain_survives():
    """`geometry_build` carries no copy of the offered unit domain.

    Their absence is what makes `IngestConfig.aoi_units` the single owner of that domain.
    """
    assert not hasattr(gb, "UNITS")
    assert not hasattr(gb, "BUFFER_UNITS")


def test_size_value_invalid_is_typed_not_a_crash():
    """Corpus values are STRINGS ("3.74"); blanks/zeroes must be typed refusals."""
    assert gb.coerce_size_value("3.74") == pytest.approx(3.74)
    for bad in (None, "", "  ", "n/a", 0, -1, float("nan")):
        with pytest.raises(gb.SizeValueError):
            gb.coerce_size_value(bad)


def test_point_without_size_raises():
    """A point with no size is invalid — it must prompt for one."""
    with pytest.raises(gb.PointWithoutSizeError):
        gb.build_aoi(Point(-75.78, 5.16), radius_m=None, buffer_m=None)


# ── Latitude correctness ──────────────────────────────────────────────────────
def test_disc_area_holds_at_high_latitude():
    """Metric-CRS correctness at latitude: 3.92 ha at 60 N, within 1 %.

    A degrees-space buffer() in EPSG:4326 is off by ~50 % here, so this FAILS loudly.
    A test only at the equator would pass while that bug is present.
    """
    requested_ha = 3.92
    r = gb.radius_m_from_size(requested_ha, "ha")
    disc = gb.build_aoi(Point(10.0, 60.0), radius_m=r, buffer_m=None, quad_segs=64)
    assert _within_pct(_true_area_m2(disc), requested_ha * 10_000, 1.0)


def test_local_metric_crs_falls_back_outside_utm_validity():
    """|lat| > 84 is outside UTM validity — fall back to 3857, never a wrong zone."""
    assert gb.utm_epsg(-75.78, 5.16) == 32618          # UTM 18N
    assert gb.utm_epsg(10.0, -60.0) == 32732           # UTM 32S
    assert gb.utm_epsg(0.0, 88.0) is None
    assert gb.local_metric_crs(0.0, 88.0).to_epsg() == 3857
    # And it still produces a usable disc up there rather than raising.
    disc = gb.build_aoi(Point(0.0, 88.0), radius_m=500.0, buffer_m=None, quad_segs=32)
    assert disc.geom_type == "Polygon" and not disc.is_empty


# ── Polygons ──────────────────────────────────────────────────────────────────
def test_buffered_polygon_yields_collar_excluding_original():
    """A buffered POLYGON yields poly.buffer(b) - poly.

    FAILS if buffering is implemented for points only.
    """
    poly = Polygon([(-75.78, 5.16), (-75.77, 5.16), (-75.77, 5.17), (-75.78, 5.17)])
    collar = gb.build_aoi(poly, radius_m=None, buffer_m=250.0, quad_segs=32)

    assert collar.geom_type == "Polygon"
    assert len(collar.interiors) == 1, "a buffered polygon must yield exactly one interior ring"
    assert not collar.contains(poly), "the collar must EXCLUDE the original polygon"
    assert not collar.contains(poly.representative_point())


def test_unbuffered_polygon_is_identity():
    """No buffer => the same object back.

    Identity (not merely equality) proves no projection round-trip can drift the
    coordinates of an existing list.
    """
    poly = Polygon([(-75.78, 5.16), (-75.77, 5.16), (-75.77, 5.17), (-75.78, 5.17)])
    out = gb.build_aoi(poly, radius_m=None, buffer_m=None)
    assert out is poly


# ── readback ownership ────────────────────────────────────────────────────────
def test_derive_readback_is_the_single_formula_owner():
    """The readback the API serves and the UI renders — computed in exactly one place."""
    rb = gb.derive_readback(size_value=3.92, size_unit="ha", buffer_value=0.5, buffer_unit="km")
    assert rb["radius_m"] == pytest.approx(111.68, abs=0.05)
    assert rb["area_ha"] == pytest.approx(3.92, rel=1e-9)
    assert rb["ring_inner_m"] == pytest.approx(rb["radius_m"])
    assert rb["ring_outer_m"] == pytest.approx(rb["radius_m"] + 500.0)
    assert rb["ring_area_ha"] == pytest.approx(
        (math.pi * rb["ring_outer_m"] ** 2 - math.pi * rb["radius_m"] ** 2) / 10_000.0
    )

    bare = gb.derive_readback(size_value=2, size_unit="km")
    assert bare["radius_m"] == pytest.approx(2000.0)
    assert bare["ring_inner_m"] is None and bare["ring_outer_m"] is None


def test_two_millimetre_trap_at_the_contract_layer():
    """0.002 km is 2 METRES, not 2 millimetres. The unit comes from the selector."""
    r = gb.radius_m_from_size(0.002, "km")
    assert 1.9 < r < 2.1
    assert r > 0.01, "a metres-reading would give 0.002 m — fail loudly, not 'roughly zero'"
    disc = gb.build_aoi(Point(-75.78, 5.16), radius_m=r, buffer_m=None, quad_segs=64)
    assert _within_pct(_true_area_m2(disc), math.pi * 4.0, 1.0)


def test_build_aoi_round_trips_through_geojson_mappings():
    """The ingest stage hands shapely geometries built from GeoJSON mappings."""
    geom = shape({"type": "Point", "coordinates": [-75.78, 5.16]})
    out = gb.build_aoi(geom, radius_m=100.0, buffer_m=None, quad_segs=16)
    assert out.geom_type == "Polygon" and len(out.interiors) == 0


# ── Geodesic ground truth for the production sizing path ─────────────────────
@pytest.mark.parametrize("lat", [0.0, 45.0, 60.0, -33.0])
def test_four_hectare_disc_is_four_hectares_by_geodesic_ground_truth(lat):
    """A requested 4 ha disc measures 4 ha at every latitude, by a second instrument.

    The disc-from-area test checks the builder against `pyproj.Geod` at one location. This
    generalises it across the latitudes that drive UTM areal-scale distortion (equator,
    mid-latitude, high-latitude, southern hemisphere) at a 0.5 % tolerance. It shows the
    production conversion path is correct, so a measured area far from the requested one
    cannot originate here; it would originate in the measurement path (engine.py).

    Deliberately NOT verified with `geometry_build.area_ha_from_radius_m`: that is the
    module's own inverse and would be a tautology. Geodesic area on the WGS84 ellipsoid is
    an independent instrument.
    """
    requested_ha = 4.0
    r = gb.radius_m_from_size(requested_ha, "ha")

    disc = gb.build_aoi(Point(-75.78, lat), radius_m=r, buffer_m=None, quad_segs=256)

    measured_ha = _true_area_m2(disc) / 10_000.0
    assert _within_pct(measured_ha, requested_ha, 0.5), (
        f"lat={lat}: a 4 ha request produced {measured_ha:.4f} ha "
        f"({100 * (measured_ha - requested_ha) / requested_ha:+.3f}%)"
    )


def test_geodesic_ground_truth_negative_control():
    """Negative control: a wrong conversion must be caught by the geodesic instrument.

    Reproduces the classic 'missing x10_000' (ha read as m^2) error. If the tolerance or
    instrument above were vacuous, this would also pass 0.5 %, so it shows the guard has teeth.
    """
    wrong_r = math.sqrt(4.0 / math.pi)          # ha treated as m^2 => r ~ 1.13 m, not 112.8 m
    disc = gb.build_aoi(Point(-75.78, 45.0), radius_m=wrong_r, buffer_m=None, quad_segs=256)
    measured_ha = _true_area_m2(disc) / 10_000.0
    assert not _within_pct(measured_ha, 4.0, 0.5), (
        "the geodesic ground-truth instrument failed to reject a 10 000x conversion error"
    )
