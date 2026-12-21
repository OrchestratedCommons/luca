# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import pytest

from app.config import IngestConfig
from app.ingest.validators import propose_field_map

pytestmark = pytest.mark.register


def _proposal(header: list[str], rows: list[dict]) -> dict:
    return propose_field_map(header, IngestConfig(), rows)


def test_area_detected():
    p = _proposal(
        ["AREA_HA", "Lat", "Long"],
        [{"AREA_HA": "3.7", "Lat": "1", "Long": "2"}],
    )
    assert p["size_suggestion"] == {"column": "AREA_HA", "kind": "area"}


def test_radius_detected():
    p = _proposal(
        ["radius_km", "Lat", "Long"],
        [{"radius_km": "2.5", "Lat": "1", "Long": "2"}],
    )
    assert p["size_suggestion"] == {"column": "radius_km", "kind": "radius"}


def test_none_when_absent():
    p = _proposal(
        ["Plot", "Lat", "Long"],
        [{"Plot": "A", "Lat": "1", "Long": "2"}],
    )
    assert p["size_suggestion"] is None


def test_text_named_area_not_suggested():
    p = _proposal(
        ["area", "Lat", "Long"],
        [{"area": "large", "Lat": "1", "Long": "2"}],
    )
    assert p["size_suggestion"] is None


def test_ambiguous_yields_null_plus_note():
    p = _proposal(
        ["AREA_HA", "radius_km", "Lat", "Long"],
        [{"AREA_HA": "3.7", "radius_km": "2.5", "Lat": "1", "Long": "2"}],
    )
    assert p["size_suggestion"] is None
    assert any(n.get("code") == "SIZE_COLUMN_AMBIGUOUS" for n in p["notes"])
