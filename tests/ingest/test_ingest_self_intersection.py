# SPDX-License-Identifier: Apache-2.0
"""A polygon with a crossing, a pinch, or a zero-width spike is a per-row ingest error."""
from __future__ import annotations

import csv
import json

import pytest

from app.config import AppConfig, DatasetConfig, IngestConfig
from app.ingest import preview_and_report
from app.ingest.contract import validate_and_read
from app.ingest.geometry_build import SizingSpec

pytestmark = pytest.mark.register

SELF_INTERSECTION = {"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]]}
PINCHED = {
    "type": "Polygon",
    "coordinates": [[[0, 0], [4, 0], [4, 4], [2, 0], [0, 4], [0, 0]]],
}
INWARD_LOOP_2TOUCH = {
    "type": "Polygon",
    "coordinates": [[
        [0, 0], [5, 0], [3, 5], [5, 10], [7, 5], [5, 0], [10, 0], [10, 10], [5, 10], [0, 10], [0, 0]
    ]],
}
SHARED_EDGE = {
    "type": "MultiPolygon",
    "coordinates": [
        [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]],
    ],
}
SPIKE = {
    "type": "Polygon",
    "coordinates": [[[0, 0], [4, 0], [4, 2], [6, 2], [4, 2], [4, 4], [0, 4], [0, 0]]],
}
CROSSING_AND_SPIKE = {
    "type": "Polygon",
    "coordinates": [[[0, 0], [2, 2], [2, 0], [3, 0], [2, 0], [0, 2], [0, 0]]],
}
PINCH_AND_SPIKE = {
    "type": "Polygon",
    "coordinates": [[[0, 0], [4, 0], [4, 2], [6, 2], [4, 2], [4, 4], [2, 0], [0, 4], [0, 0]]],
}
KEYHOLE = {
    "type": "Polygon",
    "coordinates": [
        [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0], [2, 2], [2, 4], [4, 4], [4, 2], [2, 2], [0, 0]]
    ],
}
SQUARE = {"type": "Polygon", "coordinates": [[[10, 10], [10, 11], [11, 11], [11, 10], [10, 10]]]}
DONUT = {
    "type": "Polygon",
    "coordinates": [
        [[10, 10], [18, 10], [18, 18], [10, 18], [10, 10]],
        [[12, 12], [16, 12], [16, 16], [12, 16], [12, 12]],
    ],
}

CASES = [
    ("self_intersection", SELF_INTERSECTION, ["GEOMETRY_SELF_INTERSECTION"], "Self-intersection"),
    ("pinched", PINCHED, ["GEOMETRY_PINCHED"], "Pinched shape"),
    ("inward_loop_2touch", INWARD_LOOP_2TOUCH, ["GEOMETRY_PINCHED"], "Pinched shape"),
    ("shared_edge", SHARED_EDGE, ["GEOMETRY_PARTS_SHARE_EDGE"], "Shared edges"),
    ("spike", SPIKE, ["GEOMETRY_SPIKE"], "Zero-width spike"),
    ("keyhole", KEYHOLE, ["GEOMETRY_SPIKE"], "Zero-width spike"),
    (
        "crossing_and_spike",
        CROSSING_AND_SPIKE,
        ["GEOMETRY_SELF_INTERSECTION", "GEOMETRY_SPIKE"],
        "Self-intersection; Zero-width spike",
    ),
    (
        "pinch_and_spike",
        PINCH_AND_SPIKE,
        ["GEOMETRY_PINCHED", "GEOMETRY_SPIKE"],
        "Pinched shape; Zero-width spike",
    ),
]


def _cfg() -> AppConfig:
    return AppConfig(datasets=DatasetConfig(root="/tmp/none", uris={}), ingest=IngestConfig())


def _write_geojson(tmp_path, geometries) -> str:
    features = [
        {"type": "Feature", "geometry": geom, "properties": {"Location_Name": f"L{i}"}}
        for i, geom in enumerate(geometries)
    ]
    path = tmp_path / "in.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    return str(path)


def _write_csv(tmp_path, rows) -> str:
    path = tmp_path / "in.csv"
    with open(path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["geometry", "Location_Name"])
        writer.writerows(rows)
    return str(path)


def _write_kml(tmp_path, placemarks_xml: str) -> str:
    path = tmp_path / "in.kml"
    path.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
        f'{placemarks_xml}</Document></kml>',
        encoding="utf-8",
    )
    return str(path)


WKT_BOWTIE = "POLYGON ((0 0, 1 1, 1 0, 0 1, 0 0))"
WKT_SQUARE = "POLYGON ((10 10, 10 11, 11 11, 11 10, 10 10))"
WKT_DONUT = (
    "POLYGON ((10 10, 18 10, 18 18, 10 18, 10 10), "
    "(12 12, 16 12, 16 16, 12 16, 12 12))"
)


def test_geojson_records_carry_every_outline_problem(tmp_path):
    geometries = [geom for _name, geom, _codes, _text in CASES] + [SQUARE, DONUT]
    preview = preview_and_report(_write_geojson(tmp_path, geometries), _cfg())
    records = preview.records
    for record, (name, _geom, codes, explanation) in zip(records, CASES):
        assert record.status == "error", (name, record)
        assert record.error_codes == codes, (name, record)
        assert record.error_code == codes[0], (name, record)
        assert record.explanation == explanation, (name, record)
    assert records[-2].status == "ok"
    assert records[-1].status == "ok"


def test_geojson_collection_with_a_crossing_polygon_is_refused(tmp_path):
    collection = {"type": "GeometryCollection", "geometries": [SELF_INTERSECTION]}
    preview = preview_and_report(_write_geojson(tmp_path, [collection, SQUARE]), _cfg())
    record, square = preview.records
    assert record.status == "error"
    assert record.error_codes == ["GEOMETRY_SELF_INTERSECTION"]
    assert square.status == "ok"


def test_kml_collection_with_a_pinched_polygon_and_point_is_refused(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><MultiGeometry>
          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              0,0 4,0 4,4 2,0 0,4 0,0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>
          <Point><coordinates>5,6</coordinates></Point>
        </MultiGeometry></Placemark>
        <Placemark><Polygon>
          <outerBoundaryIs><LinearRing><coordinates>
            10,10 10,11 11,11 11,10 10,10
          </coordinates></LinearRing></outerBoundaryIs>
        </Polygon></Placemark>
        """,
    )
    preview = preview_and_report(path, _cfg())
    record, square = preview.records
    assert record.status == "error"
    assert record.error_codes == ["GEOMETRY_PINCHED"]
    assert square.status == "ok"


def test_csv_wkt_bowtie_errors_square_and_donut_stay_ok(tmp_path):
    path = _write_csv(tmp_path, [[WKT_BOWTIE, "bad"], [WKT_SQUARE, "ok"], [WKT_DONUT, "donut"]])
    bowtie, square, donut = preview_and_report(path, _cfg()).records
    assert bowtie.status == "error"
    assert bowtie.error_codes == ["GEOMETRY_SELF_INTERSECTION"]
    assert bowtie.explanation == "Self-intersection"
    assert square.status == "ok"
    assert donut.status == "ok"


def test_bad_outline_with_polygon_buffer_errors_and_is_not_buffered(tmp_path):
    path = _write_geojson(tmp_path, [SELF_INTERSECTION, SQUARE])
    sizing = SizingSpec(buffer_enabled=True, buffer_value=100.0, buffer_unit="m")
    preview = preview_and_report(path, _cfg(), sizing=sizing)
    record, square = preview.records
    assert record.status == "error"
    assert record.error_codes == ["GEOMETRY_SELF_INTERSECTION"]
    assert square.status == "ok"

    feats = validate_and_read(path, _cfg(), sizing=sizing)
    bad, _square = feats
    assert bad.geometry is None
    assert bad.attrs.get("_aoi_source_geometry") is None
    assert bad.attrs.get("_ingest_error_codes") == ["GEOMETRY_SELF_INTERSECTION"]
