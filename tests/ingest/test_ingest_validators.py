# SPDX-License-Identifier: Apache-2.0
"""Tests for the upload validators in app.ingest.validators.

Covers CSV column resolution, coordinate checks, self-intersection and land/water checks.
"""
import json
import re

import pytest
from shapely.geometry import GeometryCollection, Point, Polygon, mapping

from app.ingest import validators

pytestmark = pytest.mark.register


def _codes(notes):
    return [n["code"] for n in notes]


@pytest.fixture(autouse=True)
def _reset_land_cache():
    validators._LAND_CACHE["path"] = None
    validators._LAND_CACHE["tree"] = None
    validators._LAND_CACHE["geoms"] = None
    validators._LAND_CACHE["status"] = None


def test_resolve_csv_columns_synonyms_applied_note():
    lat, lon, wkt, notes = validators.resolve_csv_columns(
        ["Lat", "LONG", "WKT", "PlotID"],
        "latitude",
        "longitude",
        "geometry",
    )
    assert (lat, lon, wkt) == ("Lat", "LONG", "WKT")
    assert "FIELD_MAP_APPLIED" in _codes(notes)


def test_resolve_csv_columns_exact_headers_no_notes():
    lat, lon, wkt, notes = validators.resolve_csv_columns(
        ["latitude", "longitude", "geometry", "id"],
        "latitude",
        "longitude",
        "geometry",
    )
    assert (lat, lon, wkt) == ("latitude", "longitude", "geometry")
    assert notes == []


def test_resolve_csv_columns_ambiguous_warns():
    _lat, _lon, _wkt, notes = validators.resolve_csv_columns(
        ["lat", "latitude", "longitude", "geometry", "id"],
        "lat_col",
        "longitude",
        "geometry",
    )
    assert "FIELD_MAP_AMBIGUOUS" in _codes(notes)


def test_resolve_csv_columns_custom_synonyms_normalized():
    lat, lon, _wkt, notes = validators.resolve_csv_columns(
        ["Y Coord", "X-Coord", "id"],
        "latitude",
        "longitude",
        "geometry",
        synonyms={"latitude": ["Y_Coord"], "longitude": ["x coord"], "id": ["id"]},
    )
    assert (lat, lon) == ("Y Coord", "X-Coord")
    assert "FIELD_MAP_APPLIED" in _codes(notes)


def test_resolve_csv_columns_id_unmapped_note():
    _lat, _lon, _wkt, notes = validators.resolve_csv_columns(
        ["latitude", "longitude", "geometry"],
        "latitude",
        "longitude",
        "geometry",
    )
    assert "FIELD_MAP_UNMAPPED" in _codes(notes)


def test_resolve_csv_columns_empty_header():
    lat, lon, wkt, notes = validators.resolve_csv_columns([], "latitude", "longitude", "geometry")
    assert (lat, lon, wkt, notes) == (None, None, None, [])


def test_check_coord_validity_range_and_clean():
    bad_lat = validators.check_coord_validity(95.0, 120.0)
    bad_lon = validators.check_coord_validity(45.0, 200.0)
    good = validators.check_coord_validity(45.0, -120.0)
    assert _codes(bad_lat) == ["COORD_OUT_OF_RANGE"]
    assert _codes(bad_lon) == ["COORD_OUT_OF_RANGE"]
    assert good == []


def test_check_coord_validity_swap_and_negative_control():
    swapped = validators.check_coord_validity(120.0, 45.0)
    clean = validators.check_coord_validity(45.0, 120.0)
    assert _codes(swapped) == ["LATLON_SWAP"]
    assert "latitude=45.0" in (swapped[0].get("suggestion") or "")
    assert clean == []


def test_coord_symmetric_no_swap_flag():
    assert validators.check_coord_validity(45.0, 45.0) == []


def test_check_coord_validity_non_finite():
    out = validators.check_coord_validity(float("nan"), 10.0)
    assert _codes(out) == ["COORD_OUT_OF_RANGE"]


def test_check_self_intersection_bowtie_and_valid_polygon():
    bowtie = mapping(Polygon([(0, 0), (1, 1), (1, 0), (0, 1), (0, 0)]))
    square = mapping(Polygon([(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)]))
    bad = validators.check_self_intersection(bowtie)
    good = validators.check_self_intersection(square)
    assert _codes(bad) == ["SELF_INTERSECTION"]
    assert bad[0]["message"]
    assert good == []


def test_check_self_intersection_non_polygon_skips():
    assert validators.check_self_intersection(mapping(Point(1, 2))) == []


def test_check_self_intersection_geometrycollection_best_effort():
    invalid = Polygon([(0, 0), (1, 1), (1, 0), (0, 1), (0, 0)])
    gc_bad = mapping(GeometryCollection([invalid, Point(10, 10)]))
    gc_good = mapping(GeometryCollection([Polygon([(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)]), Point(10, 10)]))
    assert "SELF_INTERSECTION" in _codes(validators.check_self_intersection(gc_bad))
    assert validators.check_self_intersection(gc_good) == []


def _land_fixture(tmp_path):
    p = tmp_path / "land.geojson"
    fc = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[-1.0, -1.0], [-1.0, 1.0], [1.0, 1.0], [1.0, -1.0], [-1.0, -1.0]]],
                },
            }
        ],
    }
    p.write_text(json.dumps(fc), encoding="utf-8")
    return str(p)


def test_load_land_index_and_check_land_water(tmp_path):
    path = _land_fixture(tmp_path)
    idx = validators.load_land_index(path)
    assert idx is not None

    water = validators.check_land_water({"type": "Point", "coordinates": [-30.0, 0.0]}, idx)
    land = validators.check_land_water({"type": "Point", "coordinates": [0.0, 0.0]}, idx)
    assert _codes(water) == ["IN_WATER"]
    assert land == []


def test_check_land_water_none_index_noop():
    assert validators.check_land_water({"type": "Point", "coordinates": [0.0, 0.0]}, None) == []


def test_load_land_index_missing_file_logs_once(caplog, tmp_path):
    missing = str(tmp_path / "missing.geojson")
    with caplog.at_level("WARNING"):
        assert validators.load_land_index(missing) is None
        assert validators.load_land_index(missing) is None
    warns = [r.message for r in caplog.records if re.search("land dataset not found", r.message)]
    assert len(warns) == 1
