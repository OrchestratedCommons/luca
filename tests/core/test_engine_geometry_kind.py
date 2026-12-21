# SPDX-License-Identifier: Apache-2.0
"""A point and a line are told apart by their geometry, not by the message text.

Owner ruling (2026-12-07): a point with no size is error 1002 "Point with no size"; a line is error 1004
"Line object". The synthetic grid is 40 x 40 pixels of 100 m2; box(10, 10, 14, 14) holds 16 of them.
"""
from __future__ import annotations

import math
import time

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
    box,
    mapping,
)

from app.config import AnalysisConfig, AppConfig, DatasetConfig
from app.core import engine
from app.ingest.reader import Feature
from app.results import queries
from tests.core.ring_shapes import RING_CASES

N = 40


def _layer(fill: float) -> xr.Dataset:
    x = np.arange(N, dtype="float64") + 0.5
    y = (np.arange(N, dtype="float64") + 0.5)[::-1]
    ds = xr.Dataset(
        {"band_data": (("y", "x"), np.full((N, N), fill, dtype="float64"))},
        coords={"y": y, "x": x},
    )
    return ds.rio.write_crs("EPSG:4326", inplace=True)


def _datasets():
    main = {
        "pixel_area_zarr": _layer(100.0),
        "sbtn_area_zarr": _layer(100.0),
        "jrc_area_zarr": _layer(100.0),
        "tcl_zarr": _layer(25.0),
        "tcl_drivers_zarr": _layer(1.0),
        "int_dist_zarr": xr.Dataset(
            {
                "alert_date": (("y", "x"), np.zeros((N, N), dtype="int32")),
                "confidence": (("y", "x"), np.zeros((N, N), dtype="int8")),
            },
            coords={"y": (np.arange(N, dtype="float64") + 0.5)[::-1],
                    "x": np.arange(N, dtype="float64") + 0.5},
        ).rio.write_crs("EPSG:4326", inplace=True),
    }
    ef = {
        "filtered_tcl_zarr": _layer(25.0),
        "emis_co2_zarr": _layer(50.0),
        "emis_ch4_zarr": _layer(2.0),
        "emis_n2o_zarr": _layer(1.0),
    }
    return main, ef


def _feature(geom, loc: int = 1) -> Feature:
    return Feature(location_id=loc, name=f"loc{loc}", geometry=mapping(geom))


def _cfg() -> AppConfig:
    return AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig())


ENTRIES = ["post2020", "tiled", "ef"]


def _run(entry: str, geom):
    main, ef = _datasets()
    cfg = _cfg()
    feat = _feature(geom)
    if entry == "post2020":
        rows, _alerts, _bins = engine.process_features([feat], main, cfg)
        return rows
    if entry == "tiled":
        rows, _alerts, _bins = engine.process_features_tiled([feat], main, cfg, tile_size_deg=2.0)
        return rows
    rows, _bins = engine.process_features_ef([feat], main, ef, cfg)
    return rows


POINT_OR_LINE = {
    "point": (Point(12.0, 12.0), "POINT_SIZE_REQUIRED"),
    "multipoint": (MultiPoint([(12.0, 12.0), (13.0, 13.0)]), "POINT_SIZE_REQUIRED"),
    "line": (LineString([(10.5, 12.5), (14.5, 12.5)]), "GEOMETRY_NOT_AREA"),
    "diagonal_line": (LineString([(10.5, 10.5), (14.5, 14.5)]), "GEOMETRY_NOT_AREA"),
    "multi_line": (
        MultiLineString([[(10.5, 12.5), (14.5, 12.5)], [(10.5, 13.5), (14.5, 13.5)]]),
        "GEOMETRY_NOT_AREA",
    ),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(POINT_OR_LINE))
def test_point_gets_1002_and_line_gets_1004(entry: str, kind: str):
    geom, code = POINT_OR_LINE[kind]
    rows = _run(entry, geom)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == [code], (entry, kind, row.error)
    assert queries.classify_error_code(row.error) == code
    assert queries.error_number(code) in (1002, 1004)
    assert queries.error_number(code) == (1002 if code == "POINT_SIZE_REQUIRED" else 1004)
    assert queries.ERROR_CODE_EXPLANATION_MAP[code] in row.error
    assert row.total_area_ha == 0.0


@pytest.mark.parametrize("entry", ENTRIES)
def test_empty_polygon_gets_1001(entry: str):
    rows = _run(entry, Polygon())
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error"
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_INVALID"]
    assert queries.error_number("GEOMETRY_INVALID") == 1001
    assert row.total_area_ha == 0.0


@pytest.mark.parametrize("entry", ENTRIES)
def test_a_bowtie_with_no_area_is_the_1001_backstop(entry: str):
    """Until 3B a zero-area bowtie reached the 1001 backstop; it is now 1005."""
    bowtie = Polygon([(10, 10), (14, 14), (14, 10), (10, 14), (10, 10)])
    assert bowtie.area == 0.0
    rows = _run(entry, bowtie)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error"
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_SELF_INTERSECTION"]
    assert row.total_area_ha == 0.0


BOWTIE = Polygon([(10, 10), (14, 14), (14, 10), (10, 14), (10, 10)])


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize(
    "kind,geom,code",
    [
        ("multipolygon_bowtie", MultiPolygon([BOWTIE]), "GEOMETRY_SELF_INTERSECTION"),
        ("collection_bowtie", GeometryCollection([BOWTIE]), "GEOMETRY_SELF_INTERSECTION"),
        (
            "nested_collection_point",
            GeometryCollection([GeometryCollection([Point(12.0, 12.0)])]),
            "POINT_SIZE_REQUIRED",
        ),
        (
            "collection_line_and_point",
            GeometryCollection([LineString([(10.5, 12.5), (14.5, 12.5)]), Point(12.0, 12.0)]),
            "GEOMETRY_NOT_AREA",
        ),
    ],
)
def test_a_collection_is_classified_by_its_leaves(entry: str, kind: str, geom, code: str):
    rows = _run(entry, geom)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == [code], (entry, kind, row.error)
    assert row.total_area_ha == 0.0


def _ring_polygon(rings):
    closed = [[*ring, ring[0]] for ring in rings]
    return Polygon(closed[0], closed[1:])


@pytest.mark.parametrize(
    "name,rings,codes,region_area", RING_CASES, ids=[case[0] for case in RING_CASES]
)
@pytest.mark.parametrize("beside_point", [False, True], ids=["alone", "beside_point"])
def test_ring_shapes_keep_their_codes_inside_a_collection(
    name, rings, codes, region_area, beside_point
):
    polygon = _ring_polygon(rings)
    members = [polygon, Point(20.0, 20.0)] if beside_point else [polygon]
    unwrapped = engine.geometry_problems(polygon)
    wrapped = engine.geometry_problems(GeometryCollection(members))
    assert wrapped == unwrapped, name
    if codes:
        assert unwrapped, name


def test_collection_parts_are_checked_between_members():
    overlapping = GeometryCollection([box(0, 0, 2, 2), box(1, 1, 3, 3)])
    assert engine.geometry_problems(overlapping) == ["GEOMETRY_PARTS_OVERLAP"]
    edge_sharing = GeometryCollection([box(0, 0, 1, 1), box(1, 0, 2, 1)])
    assert engine.geometry_problems(edge_sharing) == ["GEOMETRY_PARTS_SHARE_EDGE"]


def test_collection_with_a_valid_polygon_and_a_point_has_no_problems():
    collection = GeometryCollection([box(0, 0, 1, 1), Point(5.0, 5.0)])
    assert engine.geometry_problems(collection) == []


def test_nested_collections_are_flattened():
    nested = GeometryCollection([
        GeometryCollection([box(0, 0, 1, 1), Point(5.0, 5.0)]),
        box(1, 0, 2, 1),
    ])
    assert engine.geometry_problems(nested) == ["GEOMETRY_PARTS_SHARE_EDGE"]


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize(
    "kind,geom",
    [
        ("polygon", box(10, 10, 14, 14)),
        ("square_0_48_ha", box(10, 10, 10 + math.sqrt(48), 10 + math.sqrt(48))),
        ("built_disc", Point(12.0, 12.0).buffer(1.0)),
    ],
)
def test_polygon_and_built_disc_still_analyze(entry: str, kind: str, geom):
    rows = _run(entry, geom)
    assert len(rows) == 1
    assert rows[0].status == "ok", (entry, kind, rows[0])
    assert rows[0].total_area_ha > 0.0

SELF_INTERSECTIONS = {
    "bowtie": Polygon([(0, 0), (2, 2), (2, 0), (0, 2)]),
    "noded_bowtie": Polygon([(0, 0), (1, 1), (2, 2), (2, 0), (1, 1), (0, 2)]),
    "noded_figure_eight": Polygon([
        (10, 10), (12, 12), (16, 16), (16, 8), (12, 12), (10, 14),
    ]),
    "x_through_vertex": Polygon([
        (10, 10), (12, 12), (10, 14), (8, 12), (10, 10), (12, 8), (10, 6), (8, 8),
    ]),
    "double_loop": Polygon([
        (0, 0), (4, 0), (4, 4), (0, 4), (0, 0), (4, 0), (4, 4), (0, 4),
    ]),
    "inward_curl_at_vertex": Polygon([
        (0, 0), (10, 0), (10, 10), (0, 10), (0, 0), (3, 2), (2, 3),
    ]),
    "curl_wound_twice": Polygon([
        (0, 0), (10, 0), (10, 10), (0, 10), (0, 2), (6, 2), (6, 6), (2, 6), (2, -2),
    ]),
    "zigzag_k8": Polygon(
        [(i, i % 2) for i in range(9)] + [(i, 1 - (i % 2)) for i in range(8, -1, -1)]
    ),
    "lobes_traced_twice": Polygon([
        (1, 0), (0, 1), (2, 1), (1, 2), (1, 0), (0, 1), (2, 1), (1, 2),
    ]),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(SELF_INTERSECTIONS))
def test_a_crossing_ring_gets_1005(entry: str, kind: str):
    rows = _run(entry, SELF_INTERSECTIONS[kind])
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_SELF_INTERSECTION"]
    assert row.total_area_ha == 0.0


INWARD_PINCH = [
    (0, 0), (5, 0), (3, 3), (7, 3), (5, 0), (10, 0), (10, 10), (0, 10),
]

PINCHED = {
    "vertex_on_edge": Polygon([(0, 0), (4, 0), (4, 4), (2, 0), (0, 4)]),
    "two_lobes": Polygon([
        (10, 10), (12, 12), (10, 14), (8, 12), (10, 10), (8, 8), (10, 6), (12, 8),
    ]),
    "inward_pinch": Polygon(INWARD_PINCH),
    "inward_pinch_cw": Polygon(INWARD_PINCH[::-1]),
    "inward_pinch_at_vertex": Polygon([
        (0, 0), (10, 0), (10, 10), (0, 10), (0, 0), (2, 3), (3, 2),
    ]),
    "lobes_share_edge": Polygon([
        (0, 0), (2, 0), (2, 2), (0, 2), (0, 0), (0, -2), (2, -2), (2, 0),
    ]),
    "edge_retraced_three_times": Polygon([
        (0, 0), (4, 0), (0, 0), (4, 0), (4, 4), (0, 4),
    ]),
    "edge_retraced_three_times_small": Polygon([
        (0, 0), (2, 1), (0, 1), (2, 1), (0, 1),
    ]),
    "pinched_hole": Polygon(
        [(0, 0), (10, 0), (10, 10), (0, 10)],
        [[(2, 2), (4, 2), (4, 4), (3, 2), (2, 4)]],
    ),
    "hole_inward_pinch": Polygon(
        [(-5, -5), (15, -5), (15, 15), (-5, 15)],
        [INWARD_PINCH],
    ),
    "inward_loop_2touch": Polygon([
        (0, 0), (5, 0), (3, 5), (5, 10), (7, 5), (5, 0), (10, 0), (10, 10), (5, 10), (0, 10),
    ]),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(PINCHED))
def test_a_pinched_ring_gets_1006(entry: str, kind: str):
    rows = _run(entry, PINCHED[kind])
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_PINCHED"]
    assert row.total_area_ha == 0.0


SPIKES = {
    "spike_out": Polygon([(0, 0), (4, 0), (4, 2), (6, 2), (4, 2), (4, 4), (0, 4)]),
    "spike_in": Polygon([(0, 0), (4, 0), (4, 2), (2, 2), (4, 2), (4, 4), (0, 4)]),
    "flat_ring": Polygon([(0, 0), (1, 0), (2, 0), (1, 0)]),
    "spiked_hole": Polygon(
        [(0, 0), (10, 0), (10, 10), (0, 10)],
        [[(2, 2), (4, 2), (4, 3), (5, 3), (4, 3), (4, 4), (2, 4)]],
    ),
    "keyhole": Polygon([
        (0, 0), (10, 0), (10, 10), (0, 10), (0, 0), (2, 2), (2, 4), (4, 4), (4, 2),
        (2, 2),
    ]),
    "keyhole_mid_edge": Polygon([
        (0, 0), (5, 0), (5, 3), (4, 3), (4, 5), (6, 5), (6, 3), (5, 3), (5, 0),
        (10, 0), (10, 10), (0, 10),
    ]),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(SPIKES))
def test_a_zero_width_spike_gets_1007(entry: str, kind: str):
    rows = _run(entry, SPIKES[kind])
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_SPIKE"]
    assert row.total_area_ha == 0.0


SEVERAL_PROBLEMS = {
    "crossing_and_spike": (
        Polygon([(0, 0), (2, 2), (2, 0), (3, 0), (2, 0), (0, 2)]),
        ["GEOMETRY_SELF_INTERSECTION", "GEOMETRY_SPIKE"],
    ),
    "pinch_and_spike": (
        Polygon([(0, 0), (4, 0), (4, 2), (6, 2), (4, 2), (4, 4), (2, 0), (0, 4)]),
        ["GEOMETRY_PINCHED", "GEOMETRY_SPIKE"],
    ),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(SEVERAL_PROBLEMS))
def test_every_problem_on_one_ring_is_reported_in_number_order(entry: str, kind: str):
    geom, expected = SEVERAL_PROBLEMS[kind]
    rows = _run(entry, geom)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == expected
    assert row.total_area_ha == 0.0


@pytest.mark.parametrize("entry", ENTRIES)
def test_donut_with_a_hole_touching_the_shell_at_one_point_still_analyzes(entry: str):
    # 8 x 8 degrees of 100 m2 pixels = 64 cells; the triangular hole covers 16 of them.
    donut = Polygon(
        [(10, 10), (18, 10), (18, 18), (10, 18)],
        [[(18, 11), (11, 13), (13, 17)]],
    )
    assert donut.is_valid
    rows = _run(entry, donut)
    assert len(rows) == 1
    assert rows[0].status == "ok", (entry, rows[0])
    assert rows[0].total_area_ha == pytest.approx(0.48)

SHARED_EDGE = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(1, 0), (2, 0), (2, 1), (1, 1)]),
])
PARTIAL_SHARED_EDGE = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(1, 0.5), (2, 0.5), (2, 2), (1, 2)]),
])
ISLAND_ON_HOLE_EDGE = MultiPolygon([
    Polygon([(0, 0), (10, 0), (10, 10), (0, 10)], [[(2, 2), (8, 2), (8, 8), (2, 8)]]),
    box(2, 4, 4, 6),
])
OVERLAP = MultiPolygon([
    Polygon([(0, 0), (2, 0), (2, 2), (0, 2)]),
    Polygon([(1, 1), (3, 1), (3, 3), (1, 3)]),
])
NESTED_PARTS = MultiPolygon([
    Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]),
    box(2, 2, 3, 3),
])
DUPLICATE_PARTS = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
])
OVERLAP_AND_SHARED_EDGE = MultiPolygon([
    Polygon([(0, 0), (2, 0), (2, 2), (0, 2)]),
    Polygon([(1, 1), (3, 1), (3, 3), (1, 3)]),
    Polygon([(2, 0), (3, 0), (3, 1), (2, 1)]),
])
SPIKE_PART_AND_SHARED_EDGE = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(1, 0), (2, 0), (2, 1), (1, 1)]),
    Polygon([(5, 0), (6, 0), (6, 0.5), (7, 0.5), (6, 0.5), (6, 1), (5, 1)]),
])
BOWTIE_PART_OVERLAPPING_PART = MultiPolygon([
    Polygon([(0, 0), (2, 2), (2, 0), (0, 2)]),
    Polygon([(1, 0.2), (3, 0.2), (3, 3), (1, 3)]),
])
CORNER_TOUCHING_PARTS = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(1, 1), (2, 1), (2, 2), (1, 2)]),
])
DISJOINT_PARTS = MultiPolygon([
    Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
    Polygon([(3, 3), (4, 3), (4, 4), (3, 4)]),
])
ISLAND_IN_HOLE = MultiPolygon([
    Polygon([(0, 0), (10, 0), (10, 10), (0, 10)], [[(2, 2), (8, 2), (8, 8), (2, 8)]]),
    box(4, 4, 6, 6),
])
PART_IN_INWARD_PINCH = MultiPolygon([
    Polygon(INWARD_PINCH),
    box(4.6, 1.6, 5.4, 2.4),
])

PART_PROBLEMS = {
    "shared_edge": (SHARED_EDGE, ["GEOMETRY_PARTS_SHARE_EDGE"]),
    "partial_shared_edge": (PARTIAL_SHARED_EDGE, ["GEOMETRY_PARTS_SHARE_EDGE"]),
    "island_on_hole_edge": (ISLAND_ON_HOLE_EDGE, ["GEOMETRY_PARTS_SHARE_EDGE"]),
    "overlap": (OVERLAP, ["GEOMETRY_PARTS_OVERLAP"]),
    "nested_parts": (NESTED_PARTS, ["GEOMETRY_PARTS_OVERLAP"]),
    "duplicate_parts": (DUPLICATE_PARTS, ["GEOMETRY_PARTS_OVERLAP"]),
    "overlap_and_shared_edge": (
        OVERLAP_AND_SHARED_EDGE,
        ["GEOMETRY_PARTS_SHARE_EDGE", "GEOMETRY_PARTS_OVERLAP"],
    ),
    "spike_part_and_shared_edge": (
        SPIKE_PART_AND_SHARED_EDGE,
        ["GEOMETRY_SPIKE", "GEOMETRY_PARTS_SHARE_EDGE"],
    ),
    "bowtie_part_overlapping_part": (
        BOWTIE_PART_OVERLAPPING_PART,
        ["GEOMETRY_SELF_INTERSECTION", "GEOMETRY_PARTS_OVERLAP"],
    ),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(PART_PROBLEMS))
def test_a_multipart_problem_is_reported_in_number_order(entry: str, kind: str):
    geom, expected = PART_PROBLEMS[kind]
    rows = _run(entry, geom)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == expected
    assert row.total_area_ha == 0.0


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize(
    "kind,geom",
    [
        ("corner_touching_parts", CORNER_TOUCHING_PARTS),
        ("disjoint_parts", DISJOINT_PARTS),
        ("island_in_hole", ISLAND_IN_HOLE),
    ],
)
def test_accepted_multi_part_shapes_still_analyze(entry: str, kind: str, geom):
    rows = _run(entry, geom)
    assert len(rows) == 1
    assert rows[0].status == "ok", (entry, kind, rows[0])
    assert rows[0].total_area_ha > 0.0


@pytest.mark.parametrize("entry", ENTRIES)
def test_a_part_inside_an_inward_pinched_loop_is_outside_not_overlapping(entry: str):
    rows = _run(entry, PART_IN_INWARD_PINCH)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, row)
    assert queries.classify_error_codes(row.error) == ["GEOMETRY_PINCHED"]
    assert row.total_area_ha == 0.0


def test_two_thousand_edge_sharing_parts_are_checked_in_under_a_second():
    parts = [box(i, 0, i + 1, 1) for i in range(2000)]
    started = time.perf_counter()
    assert engine.geometry_problems(MultiPolygon(parts)) == ["GEOMETRY_PARTS_SHARE_EDGE"]
    assert time.perf_counter() - started < 1.0

HOLE_PROBLEMS = {
    "hole_crossing": (
        Polygon([(0, 0), (4, 0), (4, 4), (0, 4)], [[(2, 1), (6, 1), (6, 3), (2, 3)]]),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "hole_through_vertices": (
        Polygon([(0, 0), (4, 0), (4, 4), (0, 4)], [[(2, 2), (4, 1), (6, 2), (4, 3)]]),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "hole_along_an_edge": (
        Polygon([(0, 0), (4, 0), (4, 4), (0, 4)], [[(0, 1), (2, 1), (2, 3), (0, 3)]]),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "hole_equal_to_shell": (
        Polygon([(0, 0), (1, 0), (1, 1), (0, 1)], [[(0, 0), (1, 0), (1, 1), (0, 1)]]),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "holes_overlapping": (
        Polygon(
            [(0, 0), (10, 0), (10, 10), (0, 10)],
            [[(2, 2), (5, 2), (5, 5), (2, 5)], [(4, 4), (7, 4), (7, 7), (4, 7)]],
        ),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "holes_sharing_an_edge": (
        Polygon(
            [(0, 0), (10, 0), (10, 10), (0, 10)],
            [[(2, 2), (4, 2), (4, 4), (2, 4)], [(4, 2), (6, 2), (6, 4), (4, 4)]],
        ),
        ["GEOMETRY_HOLE_CROSSING"],
    ),
    "hole_outside": (
        Polygon([(0, 0), (1, 0), (1, 1), (0, 1)], [[(5, 5), (6, 5), (6, 6)]]),
        ["GEOMETRY_HOLE_OUTSIDE"],
    ),
    "hole_outside_touching": (
        Polygon([(0, 0), (1, 0), (1, 1), (0, 1)], [[(1, 0), (2, 0), (2, 1)]]),
        ["GEOMETRY_HOLE_OUTSIDE"],
    ),
    "hole_in_a_hole": (
        Polygon(
            [(0, 0), (10, 0), (10, 10), (0, 10)],
            [[(1, 1), (9, 1), (9, 9), (1, 9)], [(3, 3), (6, 3), (6, 6), (3, 6)]],
        ),
        ["GEOMETRY_HOLE_OUTSIDE"],
    ),
    "hole_touching_the_shell_at_two_points": (
        Polygon([(0, 0), (10, 0), (10, 10), (0, 10)], [[(0, 5), (5, 0), (6, 6)]]),
        ["GEOMETRY_HOLES_SPLIT"],
    ),
    "chain_of_holes": (
        Polygon(
            [(0, 0), (10, 0), (10, 10), (0, 10)],
            [[(0, 5), (5, 3), (5, 7)], [(5, 7), (10, 5), (8, 9)]],
        ),
        ["GEOMETRY_HOLES_SPLIT"],
    ),
    "spiked_shell_with_a_hole_outside": (
        Polygon(
            [(0, 0), (4, 0), (4, 2), (6, 2), (4, 2), (4, 4), (0, 4)],
            [[(8, 8), (9, 8), (9, 9)]],
        ),
        ["GEOMETRY_SPIKE", "GEOMETRY_HOLE_OUTSIDE"],
    ),
    "hole_in_an_inward_loop": (
        Polygon(
            INWARD_PINCH,
            [[(4.6, 1.6), (5.4, 1.6), (5.4, 2.4), (4.6, 2.4)]],
        ),
        ["GEOMETRY_PINCHED", "GEOMETRY_HOLE_OUTSIDE"],
    ),
    "hole_in_the_pinched_body": (
        Polygon(INWARD_PINCH, [[(1, 6), (2, 6), (2, 7), (1, 7)]]),
        ["GEOMETRY_PINCHED"],
    ),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(HOLE_PROBLEMS))
def test_a_hole_problem_is_reported_in_number_order(entry: str, kind: str):
    geom, expected = HOLE_PROBLEMS[kind]
    rows = _run(entry, geom)
    assert len(rows) == 1
    row = rows[0]
    assert row.status == "error", (entry, kind, row)
    assert queries.classify_error_codes(row.error) == expected
    assert row.total_area_ha == 0.0


HOLE_ACCEPTED = {
    "donut": Polygon(
        [(0, 0), (10, 0), (10, 10), (0, 10)],
        [[(4, 4), (6, 4), (6, 6), (4, 6)]],
    ),
    "hole_touching_the_shell_at_one_point": Polygon(
        [(0, 0), (10, 0), (10, 10), (0, 10)],
        [[(0, 5), (5, 4), (5, 6)]],
    ),
    "two_holes_touching_at_a_point": Polygon(
        [(0, 0), (10, 0), (10, 10), (0, 10)],
        [[(2, 2), (4, 2), (4, 4)], [(4, 4), (6, 4), (6, 6)]],
    ),
}


@pytest.mark.parametrize("entry", ENTRIES)
@pytest.mark.parametrize("kind", sorted(HOLE_ACCEPTED))
def test_accepted_hole_shapes_still_analyze(entry: str, kind: str):
    rows = _run(entry, HOLE_ACCEPTED[kind])
    assert len(rows) == 1
    assert rows[0].status == "ok", (entry, kind, rows[0])
    assert rows[0].total_area_ha > 0.0


def test_two_thousand_holes_are_checked_in_under_a_second():
    holes = [
        [(2 * i + 1, 2), (2 * i + 1.5, 2), (2 * i + 1.5, 3), (2 * i + 1, 3)]
        for i in range(2000)
    ]
    geom = Polygon(
        [(0, 0), (5000, 0), (5000, 10), (0, 10)],
        holes + [[(1.2, 2.2), (1.4, 2.2), (1.4, 2.8)]],
    )
    started = time.perf_counter()
    assert engine.geometry_problems(geom) == ["GEOMETRY_HOLE_OUTSIDE"]
    assert time.perf_counter() - started < 1.0
