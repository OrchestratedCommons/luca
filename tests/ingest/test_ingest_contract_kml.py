# SPDX-License-Identifier: Apache-2.0
"""Tests for the KML reader and its place in the upload ingest contract.

Covers KML geometry types, namespaces, extended data, error handling, parity with GeoJSON
and the reader registry.
"""

import json

import pytest

from app.ingest import (
    validate_and_read, NoValidGeometryError, MalformedKMLError, UnsupportedFormatError,
    supported_extensions,
)
from tests.structural_checks import ImportBoundaryCheck, StructuralCheckFailure, run_structural_checks
from tests.ingest.test_ingest_contract import (
    ROOT, _cfg, _stub_upload_datasets, _upload_client, _write_geojson, _write_text,
)

pytestmark = pytest.mark.register

def _write_kml(tmp_path, placemarks_xml: str, name: str = "in.kml",
               ns: str = "http://www.opengis.net/kml/2.2") -> str:
    xmlns = f' xmlns="{ns}"' if ns else ""
    body = (f'<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<kml{xmlns}><Document>{placemarks_xml}</Document></kml>')
    p = tmp_path / name
    p.write_text(body, encoding="utf-8")
    return str(p)


# --- Reader registry and KML ---

def test_existing_formats_behavior_preserved():
    from app.ingest.readers import detect_format

    assert detect_format("x.ZIP") == "shapefile"
    assert detect_format("x.geojson") == "geojson"
    assert detect_format("x.JSON") == "geojson"
    assert detect_format("x.csv") == "csv"


def test_kml_point_accepted(tmp_path):
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>-62.5,10.25</coordinates></Point></Placemark>",
    )
    feats = validate_and_read(path, _cfg())
    assert len(feats) == 1
    assert feats[0].geometry["type"] == "Point"
    assert feats[0].geometry["coordinates"] == (-62.5, 10.25)


def test_kml_polygon_accepted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><Polygon>
          <outerBoundaryIs><LinearRing><coordinates>
            0,0 0,2 2,2 2,0 0,0
          </coordinates></LinearRing></outerBoundaryIs>
        </Polygon></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert len(feats) == 1
    assert feats[0].geometry["type"] == "Polygon"


def test_kml_polygon_holes_accepted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><Polygon>
          <outerBoundaryIs><LinearRing><coordinates>
            0,0 0,4 4,4 4,0 0,0
          </coordinates></LinearRing></outerBoundaryIs>
          <innerBoundaryIs><LinearRing><coordinates>
            1,1 1,2 2,2 2,1 1,1
          </coordinates></LinearRing></innerBoundaryIs>
        </Polygon></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["type"] == "Polygon"
    assert len(feats[0].geometry["coordinates"]) == 2


def test_kml_inner_ring_without_outer_dropped(tmp_path):
    from app.ingest.readers.kml_reader import read_kml

    path = _write_kml(
        tmp_path,
        """
        <Placemark><Polygon>
          <innerBoundaryIs><LinearRing><coordinates>
            1,1 1,2 2,2 2,1 1,1
          </coordinates></LinearRing></innerBoundaryIs>
        </Polygon></Placemark>
        """,
    )
    feats = read_kml(path)
    assert len(feats) == 1
    assert feats[0].geometry is None


def test_kml_multipolygon_accepted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><MultiGeometry>
          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              0,0 0,1 1,1 1,0 0,0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>
          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              2,2 2,3 3,3 3,2 2,2
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>
        </MultiGeometry></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["type"] == "MultiPolygon"
    assert len(feats[0].geometry["coordinates"]) == 2


def test_kml_mixed_multigeometry_geometrycollection(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><MultiGeometry>
          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              0,0 0,1 1,1 1,0 0,0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>
          <Point><coordinates>5,6</coordinates></Point>
        </MultiGeometry></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["type"] == "GeometryCollection"
    assert len(feats[0].geometry["geometries"]) == 2


def test_kml_multigeometry_not_double_counted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><MultiGeometry>
          <Polygon>
            <outerBoundaryIs><LinearRing><coordinates>
              0,0 0,1 1,1 1,0 0,0
            </coordinates></LinearRing></outerBoundaryIs>
          </Polygon>
        </MultiGeometry></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["type"] == "MultiPolygon"


def test_kml_multipoint_accepted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><MultiGeometry>
          <Point><coordinates>1,2</coordinates></Point>
          <Point><coordinates>3,4</coordinates></Point>
        </MultiGeometry></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["type"] == "MultiPoint"
    assert len(feats[0].geometry["coordinates"]) == 2


@pytest.mark.parametrize("ns", ["http://www.opengis.net/kml/2.2", "http://earth.google.com/kml/2.0", ""])
def test_kml_namespace_variants(tmp_path, ns):
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>1,2</coordinates></Point></Placemark>",
        ns=ns,
    )
    feats = validate_and_read(path, _cfg())
    assert len(feats) == 1
    assert feats[0].geometry["type"] == "Point"


def test_kml_z_coordinates_stripped(tmp_path):
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>1,2,999</coordinates></Point></Placemark>",
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].geometry["coordinates"] == (1.0, 2.0)
    assert len(feats[0].geometry["coordinates"]) == 2


def test_kml_extended_data_extracted(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark>
          <Point><coordinates>1,2</coordinates></Point>
          <ExtendedData>
            <Data name="foo"><value>bar</value></Data>
            <SimpleData name="baz">qux</SimpleData>
          </ExtendedData>
        </Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].attrs["foo"] == "bar"
    assert feats[0].attrs["baz"] == "qux"


def test_kml_name_maps_to_location_name(tmp_path):
    path = _write_kml(
        tmp_path,
        "<Placemark><name>Foo</name><Point><coordinates>1,2</coordinates></Point></Placemark>",
    )
    feats = validate_and_read(path, _cfg())
    assert feats[0].attrs["Location_Name"] == "Foo"
    assert feats[0].name == "Foo"


def test_kml_all_null_geometry_raises_no_valid_geometry(tmp_path):
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates></coordinates></Point></Placemark>",
    )
    with pytest.raises(NoValidGeometryError):
        validate_and_read(path, _cfg())


def test_kml_malformed_xml_raises(tmp_path):
    path = _write_text(tmp_path, "bad.kml", "not-xml")
    with pytest.raises(MalformedKMLError) as exc:
        validate_and_read(path, _cfg())
    assert exc.value.http_status == 422 and exc.value.code == "MALFORMED_KML"


def test_kml_zero_placemarks_raises(tmp_path):
    path = _write_kml(tmp_path, "")
    with pytest.raises(MalformedKMLError) as exc:
        validate_and_read(path, _cfg())
    assert exc.value.http_status == 422 and exc.value.code == "MALFORMED_KML"


def test_kml_disabled_raises_unsupported(tmp_path):
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>1,2</coordinates></Point></Placemark>",
    )
    with pytest.raises(UnsupportedFormatError) as exc:
        validate_and_read(path, _cfg(kml_enabled=False))
    assert exc.value.http_status == 415 and exc.value.code == "UNSUPPORTED_FORMAT"


def test_kml_polygon_parity_with_geojson(tmp_path):
    geom = {
        "type": "Polygon",
        "coordinates": [[[0.0, 0.0], [0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]],
    }
    kml = _write_kml(
        tmp_path,
        """
        <Placemark><Polygon>
          <outerBoundaryIs><LinearRing><coordinates>
            0,0 0,1 1,1 1,0 0,0
          </coordinates></LinearRing></outerBoundaryIs>
        </Polygon></Placemark>
        """,
        name="a.kml",
    )
    gj = _write_geojson(
        tmp_path,
        [{"geometry": geom, "properties": {"Location_Name": "L1"}}],
        name="a.geojson",
    )
    kml_feats = validate_and_read(kml, _cfg())
    gj_feats = validate_and_read(gj, _cfg())
    assert json.dumps(kml_feats[0].geometry) == json.dumps(gj_feats[0].geometry)


def test_kml_point_parity_with_geojson(tmp_path):
    kml = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>2.0,1.0</coordinates></Point></Placemark>",
        name="p.kml",
    )
    gj = _write_geojson(
        tmp_path,
        [{"geometry": {"type": "Point", "coordinates": [2.0, 1.0]}, "properties": {"Location_Name": "L1"}}],
        name="p.geojson",
    )
    kml_feats = validate_and_read(kml, _cfg())
    gj_feats = validate_and_read(gj, _cfg())
    assert json.dumps(kml_feats[0].geometry) == json.dumps(gj_feats[0].geometry)


def test_kml_per_placemark_error_tolerated(tmp_path):
    path = _write_kml(
        tmp_path,
        """
        <Placemark><Point><coordinates></coordinates></Point></Placemark>
        <Placemark><Point><coordinates>2,1</coordinates></Point></Placemark>
        """,
    )
    feats = validate_and_read(path, _cfg())
    assert len(feats) == 2
    assert feats[0].geometry is None
    assert "_ingest_error" in feats[0].attrs
    assert feats[1].geometry["type"] == "Point"


def test_registry_single_source():
    src = (ROOT / "app/ingest/contract.py").read_text(encoding="utf-8")
    assert "_SHAPE_EXTS" not in src
    assert "_GEOJSON_EXTS" not in src
    assert "_CSV_EXTS" not in src


def test_supported_extensions_includes_kml():
    exts = supported_extensions()
    assert {".zip", ".geojson", ".json", ".csv", ".kml"}.issubset(exts)


def test_kml_reader_has_borrow_provenance():
    src = (ROOT / "app/ingest/readers/kml_reader.py").read_text(encoding="utf-8")
    assert "borrowed-from" in src


def test_kml_entity_bomb_raises(tmp_path):
    bomb = """<?xml version='1.0'?>
<!DOCTYPE lolz [
 <!ENTITY lol 'lol'>
 <!ENTITY lol1 '&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;'>
]>
<kml xmlns='http://www.opengis.net/kml/2.2'>
  <Document>
    <Placemark><Point><coordinates>&lol1;,1</coordinates></Point></Placemark>
  </Document>
</kml>"""
    path = _write_text(tmp_path, "bomb.kml", bomb)
    with pytest.raises(MalformedKMLError):
        validate_and_read(path, _cfg())


def test_no_service_layer_imports():
    forbidden = (
        "flask",
        "firebase_admin",
        "google.cloud",
        "gcs",
        "geopandas",
        "app.results",
        "app.api",
        "app.core",
    )
    run_structural_checks(
        [
            ImportBoundaryCheck(
                check_id="SC-6",
                module_under_test="app.ingest.readers.kml_reader",
                forbidden_prefixes=forbidden,
            ),
            ImportBoundaryCheck(
                check_id="SC-6",
                module_under_test="app.ingest.readers",
                forbidden_prefixes=forbidden,
            ),
        ]
    )


def test_no_service_layer_imports_negative_control():
    with pytest.raises(StructuralCheckFailure) as exc:
        run_structural_checks(
            [
                ImportBoundaryCheck(
                    check_id="SC-6",
                    module_under_test="app.results.seed",
                    forbidden_prefixes=("app.results",),
                )
            ]
        )
    assert "[SC-6]" in str(exc.value)


# --- KML upload errors never name the server's temporary upload file ---

def test_kml_disabled_upload_hides_temp_name(tmp_path, monkeypatch):
    client, _ = _upload_client(tmp_path, monkeypatch, kml_enabled=False)
    _stub_upload_datasets(monkeypatch)
    path = _write_kml(
        tmp_path,
        "<Placemark><Point><coordinates>1,2</coordinates></Point></Placemark>",
    )

    with open(path, "rb") as fh:
        payload = fh.read()
    r = client.post(
        "/api/lists",
        files={"file": ("in.kml", payload, "application/vnd.google-earth.kml+xml")},
        data={"list_name": "Test List", "commodity": "cocoa"},
    )
    assert r.status_code == 415
    body = r.json()
    assert body["code"] == "UNSUPPORTED_FORMAT"
    assert "luc_upload_" not in body["message"]
    assert "luc_upload_" not in json.dumps(body["detail"])
    assert "path" not in body["detail"]


@pytest.mark.parametrize(
    "content, filename",
    [
        ("not-xml", "bad.kml"),
        ('<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>', "empty.kml"),
    ],
)
def test_kml_parse_upload_hides_temp_name(tmp_path, monkeypatch, content, filename):
    client, _ = _upload_client(tmp_path, monkeypatch)
    _stub_upload_datasets(monkeypatch)

    r = client.post(
        "/api/lists",
        files={"file": (filename, content.encode("utf-8"), "application/vnd.google-earth.kml+xml")},
        data={"list_name": "Test List", "commodity": "cocoa"},
    )
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "MALFORMED_KML"
    assert "luc_upload_" not in body["message"]
    assert "luc_upload_" not in json.dumps(body["detail"])
    assert "path" not in body["detail"]
