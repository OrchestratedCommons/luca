# SPDX-License-Identifier: Apache-2.0
"""Wiring guards for AOI geometry production (sizing and buffering at ingest).

The guard set lives in one module so a reviewer can read it in one pass. Every assertion
is an output property (geometry type, area, byte-identity, error code); there are no spies.
"""
from __future__ import annotations

import json
import math
import pathlib

import pyproj
import pytest
from shapely.geometry import shape

from app.config import AppConfig, DatasetConfig, IngestConfig
from app.ingest import (
    NoValidGeometryError,
    SizeColumnNotFoundError,
    SizeUnitRequiredError,
    SizeValueInvalidError,
    PointSizeRequiredError,
    SizingSpec,
    preview_and_report,
    validate_and_read,
)

pytestmark = pytest.mark.register

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests" / "fixtures"
CENTROIDS = FIXTURES / "04_SYN_4326_XY_Area_Centroids.geojson"
RADIUS_CSV = FIXTURES / "analysis_radius_002_km.csv"

_GEOD = pyproj.Geod(ellps="WGS84")


def _cfg(**ingest_overrides) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root="/tmp/none",
            uris={
                "pixel_area": "pixel_area.zarr",
                "sbtn_area": "sbtn_area.zarr",
                "jrc_area": "jrc_area.zarr",
                "int_dist": "int_dist.zarr",
                "tcl_drivers": "tcl_drivers.zarr",
                "tcl_year": "tcl_year.zarr",
            },
        ),
        ingest=IngestConfig(**ingest_overrides),
    )


def _true_area_m2(geom_mapping: dict) -> float:
    area, _ = _GEOD.geometry_area_perimeter(shape(geom_mapping))
    return abs(area)


# ══════════════════════════════════════════════════════════════════════════════
# The centroid fixture oracle, two-armed
# ══════════════════════════════════════════════════════════════════════════════
# ARM A is observed, not assumed. These constants were captured by running the unsized
# pipeline (app.ingest.reader.read_features) against the fixture and recording the result:
#
#   feature count: 5
#     id=1 name='0' type=Point Area_prop='3.74' derived_area_m2=0.0
#     id=2 name='1' type=Point Area_prop='2.61' derived_area_m2=0.0
#     id=3 name='2' type=Point Area_prop='1.14' derived_area_m2=0.0
#     id=4 name='3' type=Point Area_prop='2.76' derived_area_m2=0.0
#     id=5 name='4' type=Point Area_prop='2.32' derived_area_m2=0.0
#
# A test with only ARM B would prove "some polygons exist", not that sizing produced them.
ARM_A_OBSERVED_TYPES = ["Point", "Point", "Point", "Point", "Point"]
ARM_A_OBSERVED_AREAS_M2 = [0.0, 0.0, 0.0, 0.0, 0.0]
CENTROID_AREA_HA = [3.74, 2.61, 1.14, 2.76, 2.32]


def test_s3_centroid_corpus_imports_as_discs():
    """The centroid fixture oracle, both arms.

    ARM A (no sizing) — 5 bare Points, derived area 0.0.
    ARM B (sized from the `Area` column in ha) — 5 Polygons whose true
    areas match those hectares within 1 %.
    """
    cfg = _cfg()

    # ── ARM A: the unsized state, re-observed live and checked against the recording ──
    arm_a = validate_and_read(str(CENTROIDS), cfg)          # no sizing: bare points
    assert len(arm_a) == 5
    assert [f.geometry["type"] for f in arm_a] == ARM_A_OBSERVED_TYPES
    assert [_true_area_m2(f.geometry) for f in arm_a] == ARM_A_OBSERVED_AREAS_M2
    assert [f.attrs["Area"] for f in arm_a] == ["3.74", "2.61", "1.14", "2.76", "2.32"], (
        "the Area values are strings in the file; sizing coerces them"
    )

    # ── ARM B: the sized product ─────────────────────────────────────────────────
    sizing = SizingSpec(size_source="column", size_column="Area", size_unit="ha")
    arm_b = validate_and_read(str(CENTROIDS), cfg, sizing)

    assert len(arm_b) == 5, "row identity is preserved 1:1"
    assert [f.location_id for f in arm_b] == [1, 2, 3, 4, 5], "no renumber, no reorder"
    assert [f.geometry["type"] for f in arm_b] == ["Polygon"] * 5

    for feat, want_ha in zip(arm_b, CENTROID_AREA_HA):
        got_m2 = _true_area_m2(feat.geometry)
        assert abs(got_m2 - want_ha * 10_000) / (want_ha * 10_000) <= 0.01, (
            f"row {feat.location_id}: wanted {want_ha} ha, got {got_m2 / 10_000:.4f} ha"
        )
        assert feat.attrs["_aoi_derived"]["shape"] == "disc"
        assert feat.attrs["_aoi_source_geometry"]["type"] == "Point", "audit trail kept"


def test_s3_corpus_with_buffer_yields_annuli_excluding_the_centroids():
    """The same file, buffered: 5 annuli, each EXCLUDING its own source centroid."""
    cfg = _cfg()
    sizing = SizingSpec(
        size_source="column", size_column="Area", size_unit="ha",
        buffer_enabled=True, buffer_value=0.5, buffer_unit="km",
    )
    feats = validate_and_read(str(CENTROIDS), cfg, sizing)
    assert len(feats) == 5
    for feat in feats:
        geom = shape(feat.geometry)
        src = shape(feat.attrs["_aoi_source_geometry"])
        assert len(geom.interiors) == 1
        assert not geom.contains(src), "the ring EXCLUDES the AOI"
        assert feat.attrs["_aoi_derived"]["shape"] == "annulus"


# ══════════════════════════════════════════════════════════════════════════════
# The 2 mm trap, driven end-to-end through the ingest contract
# ══════════════════════════════════════════════════════════════════════════════
def test_analysis_radius_column_002_km_is_two_metres_not_two_millimetres():
    """A column literally named `Analysis Radius` holding 0.002, imported with
    size_unit="km", yields discs of r = 2 m — NOT 0.002 m.

    FAILS if the unit is ever taken from the column name. The `r > 0.01` assertion
    exists so a metres-reading fails LOUDLY rather than passing as "roughly zero".

    The xlsx twin is `A2_SYN_4326_XY_Radius.xlsx`; this fixture stays CSV because it
    guards the size-from-column unit contract on the CSV path.
    """
    cfg = _cfg()
    sizing = SizingSpec(
        size_source="column", size_column="Analysis Radius", size_unit="km"
    )
    feats = validate_and_read(str(RADIUS_CSV), cfg, sizing)

    assert len(feats) == 3
    for feat in feats:
        r = feat.attrs["_aoi_derived"]["radius_m"]
        assert 1.9 < r < 2.1, f"0.002 km must be ~2 m, got {r} m"
        assert r > 0.01, "a metres-reading (0.002 m = 2 mm) must fail loudly"
        got_m2 = _true_area_m2(feat.geometry)
        assert abs(got_m2 - math.pi * 4.0) / (math.pi * 4.0) <= 0.01, (
            f"expected ~12.566 m2, got {got_m2}"
        )


def test_size_unit_is_never_defaulted_at_the_contract_layer():
    """A size or buffer value with NO unit is a typed refusal."""
    cfg = _cfg()
    with pytest.raises(SizeUnitRequiredError) as ei:
        validate_and_read(str(CENTROIDS), cfg,
                          SizingSpec(size_source="column", size_column="Area"))
    assert ei.value.code == "SIZE_UNIT_REQUIRED" and ei.value.http_status == 422

    with pytest.raises(SizeUnitRequiredError):
        validate_and_read(str(CENTROIDS), cfg, SizingSpec(
            size_source="column", size_column="Area", size_unit="ha",
            buffer_enabled=True, buffer_value=0.5))


# ══════════════════════════════════════════════════════════════════════════════
# No second resolver
# ══════════════════════════════════════════════════════════════════════════════
@pytest.mark.parametrize("bad", ["area", "AREA", "Area ", " Area", "areas"])
def test_size_column_is_exact_match_no_fuzzy(bad):
    """`size_column` matches headers exactly, case-sensitively, untrimmed.

    Fails if sizing grows case-normalization, synonyms or sniffing. Fuzzy resolution has
    exactly one owner (validators.resolve_csv_columns).
    """
    cfg = _cfg()
    with pytest.raises(SizeColumnNotFoundError) as ei:
        validate_and_read(str(CENTROIDS), cfg,
                          SizingSpec(size_source="column", size_column=bad, size_unit="ha"))
    assert ei.value.code == "SIZE_COLUMN_NOT_FOUND"
    assert ei.value.http_status == 422
    assert "Area" in ei.value.detail["columns"], "the real headers are listed back"


def test_exact_header_still_resolves():
    """The positive control: the exact header DOES work."""
    feats = validate_and_read(str(CENTROIDS), _cfg(),
                              SizingSpec(size_source="column", size_column="Area", size_unit="ha"))
    assert all(f.geometry["type"] == "Polygon" for f in feats)


# ══════════════════════════════════════════════════════════════════════════════
# No regression: the no-sizing path is a true no-op
# ══════════════════════════════════════════════════════════════════════════════
def _polygon_fixture(tmp_path) -> str:
    fc = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"Location_Name": "poly-a"},
             "geometry": {"type": "Polygon", "coordinates": [[
                 [67.40, 48.10], [67.41, 48.10], [67.41, 48.11], [67.40, 48.11], [67.40, 48.10]]]}},
        ],
    }
    p = tmp_path / "polys.geojson"
    p.write_text(json.dumps(fc), encoding="utf-8")
    return str(p)


def test_no_sizing_leaves_geometry_byte_identical(tmp_path):
    """With no sizing supplied, geometry_geojson is BYTE-identical.

    FAILS if the identity path is not a true no-op — e.g. if the stage round-trips
    every polygon through a projection and back, drifting the coordinates.
    """
    path = _polygon_fixture(tmp_path)
    cfg = _cfg()

    baseline = json.dumps([f.geometry for f in validate_and_read(path, cfg)], sort_keys=True)
    for spec in (None, {}, SizingSpec(), SizingSpec(size_source="none")):
        again = json.dumps([f.geometry for f in validate_and_read(path, cfg, spec)], sort_keys=True)
        assert again == baseline, f"sizing={spec!r} perturbed an unsized list"

    # And the same holds for the point file.
    pts = json.dumps([f.geometry for f in validate_and_read(str(CENTROIDS), cfg)], sort_keys=True)
    pts2 = json.dumps([f.geometry for f in validate_and_read(str(CENTROIDS), cfg, SizingSpec())],
                      sort_keys=True)
    assert pts == pts2


def test_unbuffered_polygon_passes_through_the_stage_untouched(tmp_path):
    """A polygon list with buffer OFF but sizing ON is still untouched."""
    path = _polygon_fixture(tmp_path)
    cfg = _cfg()
    baseline = [f.geometry for f in validate_and_read(path, cfg)]
    sized = validate_and_read(path, cfg,
                              SizingSpec(size_source="manual", size_value=3.92, size_unit="ha"))
    assert [f.geometry for f in sized] == baseline
    assert "_aoi_derived" not in sized[0].attrs


def test_buffered_polygon_list_yields_collars(tmp_path):
    """Buffering applies to polygons as well as points.

    The buffer is 0.25 km, the only offered buffer unit. The subject here is the collar
    geometry, not the unit; the unit domain is asserted in tests/ingest/test_geometry_build.py
    and tests/api/test_api_geometry_s3.py.
    """
    path = _polygon_fixture(tmp_path)
    feats = validate_and_read(path, _cfg(), SizingSpec(
        buffer_enabled=True, buffer_value=0.25, buffer_unit="km"))
    geom = shape(feats[0].geometry)
    assert len(geom.interiors) == 1
    assert feats[0].attrs["_aoi_derived"]["shape"] == "collar"
    assert not geom.contains(shape(feats[0].attrs["_aoi_source_geometry"]))


# ══════════════════════════════════════════════════════════════════════════════
# Preview/commit parity
# ══════════════════════════════════════════════════════════════════════════════
def test_preview_and_commit_produce_identical_aoi_geometry(tmp_path):
    """The awaiting_commit review reports exactly what the commit path produces.

    Fails if AOI geometry production is wired into only one of the two paths.

    The observable is chosen so the two paths CANNOT agree by accident: the fixture mixes
    usable and unusable sizes, so the stage's outcome is visible in the preview's
    per-record verdicts. Comparing `validate_and_read` against itself would be a
    tautology (it proves determinism, not parity).
    """
    fc = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"Location_Name": "ok-1", "Area": "3.74"},
             "geometry": {"type": "Point", "coordinates": [67.40, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "bad-blank", "Area": ""},
             "geometry": {"type": "Point", "coordinates": [67.41, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "ok-2", "Area": "2.61"},
             "geometry": {"type": "Point", "coordinates": [67.42, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "bad-text", "Area": "n/a"},
             "geometry": {"type": "Point", "coordinates": [67.43, 48.10]}},
        ],
    }
    p = tmp_path / "parity.geojson"
    p.write_text(json.dumps(fc), encoding="utf-8")

    cfg = _cfg()
    sizing = SizingSpec(size_source="column", size_column="Area", size_unit="ha",
                        buffer_enabled=True, buffer_value=0.25, buffer_unit="km")

    preview = preview_and_report(str(p), cfg, sizing)
    committed = validate_and_read(str(p), cfg, sizing)

    # The commit path derived 2 annuli and dropped 2 rows' geometry.
    commit_ok = [f for f in committed if f.geometry is not None]
    commit_err = [f for f in committed if f.geometry is None]
    assert len(commit_ok) == 2 and len(commit_err) == 2
    assert all(shape(f.geometry).interiors for f in commit_ok), "buffered => annulus"

    # The PREVIEW must report the same verdicts, row for row. Without the stage wired
    # into preview_and_report, all four rows would still be bare points and the preview
    # would report 4 ok / 0 error.
    assert (preview.locations_ok, preview.locations_error) == (2, 2)
    assert [(r.load_order, r.status, r.error_code) for r in preview.records] == [
        (1, "ok", None),
        (2, "error", "SIZE_VALUE_INVALID"),
        (3, "ok", None),
        (4, "error", "SIZE_VALUE_INVALID"),
    ]
    assert [r.load_order for r in preview.records] == [f.location_id for f in committed]


# ══════════════════════════════════════════════════════════════════════════════
# Per-record tolerance + the whole-file "must prompt" gate
# ══════════════════════════════════════════════════════════════════════════════
def test_bad_size_value_is_per_record_not_fatal(tmp_path):
    """One unusable size value never aborts the list (mirrors GEOMETRY_INVALID)."""
    fc = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"Location_Name": "good", "Area": "3.74"},
             "geometry": {"type": "Point", "coordinates": [67.40, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "blank", "Area": ""},
             "geometry": {"type": "Point", "coordinates": [67.41, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "zero", "Area": "0"},
             "geometry": {"type": "Point", "coordinates": [67.42, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "text", "Area": "n/a"},
             "geometry": {"type": "Point", "coordinates": [67.43, 48.10]}},
        ],
    }
    p = tmp_path / "mixed.geojson"
    p.write_text(json.dumps(fc), encoding="utf-8")

    preview = preview_and_report(str(p), _cfg(),
                                 SizingSpec(size_source="column", size_column="Area", size_unit="ha"))
    assert preview.locations_ok == 1 and preview.locations_error == 3
    assert [r.error_code for r in preview.records] == [
        None, "SIZE_VALUE_INVALID", "SIZE_VALUE_INVALID", "SIZE_VALUE_INVALID"]
    assert [r.load_order for r in preview.records] == [1, 2, 3, 4], "row identity preserved"


def test_size_value_above_the_cap_is_rejected():
    """`aoi_max_radius_m` is a real ceiling, config-sourced."""
    # The fixture radii run 60.2 m .. 109.1 m; a 50 m ceiling rejects every row, a 100 m
    # ceiling rejects only the 3.74 ha one — both arms prove the cap is really applied
    # per record rather than being a decorative config key.
    # AOI geometry production runs before the later validity checks, so a list where every
    # row loses its geometry is reported as the whole-file no-valid-geometry refusal rather
    # than as a silently empty success.
    cfg = _cfg(aoi_max_radius_m=50.0)
    with pytest.raises(NoValidGeometryError):
        preview_and_report(str(CENTROIDS), cfg,
                           SizingSpec(size_source="column", size_column="Area", size_unit="ha"))

    partial = preview_and_report(str(CENTROIDS), _cfg(aoi_max_radius_m=100.0),
                                 SizingSpec(size_source="column", size_column="Area", size_unit="ha"))
    assert partial.locations_error == 1 and partial.records[0].error_code == "SIZE_VALUE_INVALID"

    with pytest.raises(SizeValueInvalidError):
        validate_and_read(str(CENTROIDS), cfg,
                          SizingSpec(size_source="manual", size_value=3.92, size_unit="ha"))


def test_all_point_file_without_sizing_is_422():
    """An all-point file with no sizing is "invalid, must prompt": a whole-file refusal.

    Config-gated (`aoi_require_point_size`) and off by default: turning it on by default
    would 422 every point list that ingests today. Both arms are guarded so the mechanism
    cannot silently rot.
    """
    # ARM OFF (the shipped default) — a point list still ingests, as it always has.
    feats = validate_and_read(str(CENTROIDS), _cfg())
    assert len(feats) == 5 and all(f.geometry["type"] == "Point" for f in feats)

    # ARM ON — the refusal fires, typed and 422, so the UI can prompt.
    with pytest.raises(PointSizeRequiredError) as ei:
        validate_and_read(str(CENTROIDS), _cfg(aoi_require_point_size=True))
    assert ei.value.code == "POINT_SIZE_REQUIRED" and ei.value.http_status == 422
    assert ei.value.detail["count"] == 5


def test_points_without_sizing_are_per_record_errors_when_sizing_is_active(tmp_path):
    """A MIXED list sized by column: points with no usable size fail per-record."""
    fc = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"Location_Name": "pt", "Area": "3.74"},
             "geometry": {"type": "Point", "coordinates": [67.40, 48.10]}},
            {"type": "Feature", "properties": {"Location_Name": "poly", "Area": "3.74"},
             "geometry": {"type": "Polygon", "coordinates": [[
                 [67.40, 48.10], [67.41, 48.10], [67.41, 48.11], [67.40, 48.11], [67.40, 48.10]]]}},
        ],
    }
    p = tmp_path / "mixed2.geojson"
    p.write_text(json.dumps(fc), encoding="utf-8")
    feats = validate_and_read(str(p), _cfg(),
                              SizingSpec(size_source="column", size_column="Area", size_unit="ha"))
    assert feats[0].attrs["_aoi_derived"]["shape"] == "disc"
    assert "_aoi_derived" not in feats[1].attrs, "an unbuffered polygon is untouched"


def test_geometry_build_can_be_disabled_by_config():
    """`geometry_build_enabled=False` turns the whole stage off (config-over-hardcoding)."""
    cfg = _cfg(geometry_build_enabled=False)
    feats = validate_and_read(str(CENTROIDS), cfg,
                              SizingSpec(size_source="column", size_column="Area", size_unit="ha"))
    assert all(f.geometry["type"] == "Point" for f in feats)


def test_sizing_accepts_a_json_string_from_the_persisted_job_row():
    """The worker reads sizing from the persisted row, i.e. a JSON string."""
    payload = json.dumps(SizingSpec(size_source="column", size_column="Area",
                                    size_unit="ha").to_dict())
    feats = validate_and_read(str(CENTROIDS), _cfg(), payload)
    assert all(f.geometry["type"] == "Polygon" for f in feats)
