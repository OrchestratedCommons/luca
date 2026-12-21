# SPDX-License-Identifier: Apache-2.0
from unittest.mock import patch
import pathlib
import pytest
from shapely.geometry import shape
from app.ingest.reader import read_features
from app.core.engine import process_features

DATA = pathlib.Path(__file__).resolve().parent.parent / "fixtures"


def test_crs_sense_identity():
    f38 = read_features(str(DATA / "04_SYN_3857_XY_Area_Centroids.geojson"))
    f43 = read_features(str(DATA / "04_SYN_4326_XY_Area_Centroids.geojson"))
    assert len(f38) == len(f43) and len(f38) >= 1
    for a, b in zip(f38, f43):
        assert shape(a.geometry).equals_exact(shape(b.geometry), 1e-6)


def test_unparseable_geometry():
    # Stub the vector-file read to return custom feature dicts (no CRS)
    mock_items = [
        {
            "properties": {"Location_Name": "Good Location"},
            "geometry": {"type": "Point", "coordinates": [10.0, 20.0]},
            "id": "1"
        },
        {
            "properties": {"Location_Name": "Bad Geometry Location"},
            "geometry": {"type": "Polygon", "coordinates": "totally_invalid_coordinates_string"},
            "id": "2"
        }
    ]

    with patch("app.ingest.reader._open_vector", return_value=(None, mock_items)):
        features = read_features("dummy_path.geojson")

    assert len(features) == 2
    assert features[0].geometry is not None
    assert features[1].geometry is None
    assert "_ingest_error" in features[1].attrs

    # Process through the engine and verify it produces an error row
    post_rows, alert_rows, _ = process_features(features, datasets={}, cfg=None)

    assert len(post_rows) == 2
    assert len(alert_rows) == 2

    # Second feature must be an error row with a clear geometric/NoneType error message from shapely.shape()
    assert post_rows[1].status == "error"
    assert alert_rows[1].status == "error"
    assert any(term in post_rows[1].error for term in ["NoneType", "geometry", "shape", "AttributeError"])
