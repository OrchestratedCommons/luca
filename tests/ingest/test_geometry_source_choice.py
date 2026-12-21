# SPDX-License-Identifier: Apache-2.0
"""The upload geometry source is chosen from the resolved columns' values."""
from __future__ import annotations

import csv

import openpyxl
import pytest

from app.config import AppConfig, DatasetConfig, IngestConfig
from app.ingest import (
    GeometrySourceAmbiguousError,
    NoValidGeometryError,
    preview_and_report,
    propose_field_map_for_file,
    validate_and_read,
)

pytestmark = pytest.mark.register

POLYGON = "POLYGON((0 0, 0 1, 1 1, 1 0, 0 0))"
BROKEN_WKT = "POLYGON((oops"


def _cfg(**overrides) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        ingest=IngestConfig(**overrides),
    )


def _by_target(proposal: dict) -> dict:
    return {t["target"]: t for t in proposal["targets"]}


def _write_csv(path, header: list[str], rows: list[list[str]]) -> str:
    with open(path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(header)
        writer.writerows(rows)
    return str(path)


def _write_xlsx(path, header: list[str], rows: list[list[str]]) -> str:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(header)
    for row in rows:
        ws.append(row)
    wb.save(path)
    wb.close()
    return str(path)


def _write_table(tmp_path, suffix: str, header, rows):
    path = tmp_path / f"table{suffix}"
    if suffix == ".csv":
        return _write_csv(path, header, rows)
    return _write_xlsx(path, header, rows)


def _coord_rows(shape_kind: str, n: int = 5) -> list[list[str]]:
    rows = []
    for i in range(1, n + 1):
        lat = f"{10 + i * 0.1:.1f}"
        lon = f"{20 + i * 0.1:.1f}"
        if shape_kind == "pairs":
            geom = f"{lon},{lat} {float(lon) + 0.1},{float(lat) + 0.1}"
        else:
            geom = f"[{lon},{lat}] [{float(lon) + 0.1},{float(lat) + 0.1}]"
        rows.append([f"P{i}", lat, lon, geom])
    return rows


# T1 D2: coordinate-list geometry plus numeric Lat/Lon -> point, geometry unmapped, note added.
@pytest.mark.parametrize("suffix", [".csv", ".xlsx"])
@pytest.mark.parametrize("shape_kind", ["pairs", "brackets"])
def test_coordinate_lists_resolve_to_points(tmp_path, suffix, shape_kind):
    header = ["Plot", "Lat", "Lon", "Geometry"]
    rows = _coord_rows(shape_kind)
    path = _write_table(tmp_path, suffix, header, rows)
    cfg = _cfg()

    proposal = propose_field_map_for_file(path, cfg)
    by_target = _by_target(proposal)
    assert proposal["geometry_source"] == "point"
    assert by_target["geometry"]["column"] is None
    notes = [n for n in proposal["notes"] if n["code"] == "FIELD_MAP_GEOMETRY_NOT_WKT"]
    assert len(notes) == 1
    for name in ("Geometry", "Lat", "Lon"):
        assert name in notes[0]["message"]

    preview = preview_and_report(path, cfg)
    assert preview.locations_ok == 5
    assert preview.locations_error == 0
    feats = validate_and_read(path, cfg)
    for feat, row in zip(feats, rows):
        lon, lat = feat.geometry["coordinates"]
        assert lon == pytest.approx(float(row[2]))
        assert lat == pytest.approx(float(row[1]))


# T2 D1: valid WKT in every non-empty cell stays wkt, with or without Lat/Lon.
def test_all_valid_wkt_stays_wkt(tmp_path):
    no_pair = _write_csv(
        tmp_path / "wkt_only.csv",
        ["Plot", "Geometry"],
        [["P1", POLYGON], ["P2", POLYGON]],
    )
    cfg = _cfg()
    proposal = propose_field_map_for_file(no_pair, cfg)
    assert proposal["geometry_source"] == "wkt"
    assert _by_target(proposal)["geometry"]["column"] == "Geometry"

    with_pair = _write_csv(
        tmp_path / "wkt_pair.csv",
        ["Plot", "Lat", "Lon", "Geometry"],
        [["P1", "10", "20", POLYGON], ["P2", "11", "21", POLYGON]],
    )
    proposal = propose_field_map_for_file(with_pair, cfg)
    assert proposal["geometry_source"] == "wkt"
    assert _by_target(proposal)["geometry"]["column"] == "Geometry"


# T3 D3: mixed WKT / coordinate lists plus numeric Lat/Lon -> ambiguous refusal.
def test_mixed_wkt_and_coordinate_lists_refuses_ambiguous(tmp_path):
    rows = [
        ["P1", "10", "20", POLYGON],
        ["P2", "11", "21", POLYGON],
        ["P3", "12", "22", POLYGON],
        ["P4", "13", "23", POLYGON],
        ["P5", "14", "24", "24,14 25,15"],
    ]
    path = _write_csv(tmp_path / "mixed.csv", ["Plot", "Lat", "Lon", "Geometry"], rows)
    cfg = _cfg()

    for call in (
        lambda: propose_field_map_for_file(path, cfg),
        lambda: validate_and_read(path, cfg),
    ):
        with pytest.raises(GeometrySourceAmbiguousError) as exc:
            call()
        err = exc.value
        assert err.code == "GEOMETRY_SOURCE_AMBIGUOUS"
        assert err.http_status == 422
        assert err.detail["wkt_rows"] == 4
        assert err.detail["point_rows"] == 5
        assert err.detail["geometry_column"] == "Geometry"
        assert err.detail["latitude_column"] == "Lat"
        assert err.detail["longitude_column"] == "Lon"
    assert "Geometry" in err.detail["geometry_column"]


# T4 D4: coordinate-list column and no Lat/Lon -> NO_VALID_GEOMETRY naming the column.
def test_coordinate_lists_without_point_pair_name_the_column(tmp_path):
    rows = [["P1", "20,10 21,11"], ["P2", "22,12 23,13"]]
    path = _write_csv(tmp_path / "lists_only.csv", ["Plot", "Geometry"], rows)
    cfg = _cfg()

    with pytest.raises(NoValidGeometryError) as exc:
        propose_field_map_for_file(path, cfg)
    err = exc.value
    assert err.code == "NO_VALID_GEOMETRY"
    assert "Geometry" in str(err)
    assert "WKT" in str(err)
    assert "in any of" not in str(err)
    assert err.detail["geometry_column"] == "Geometry"

    with pytest.raises(NoValidGeometryError) as exc2:
        validate_and_read(path, cfg)
    assert "Geometry" in str(exc2.value) and "WKT" in str(exc2.value)


# T5 full depth: WKT starting after the 50-row display sample is still seen.
def test_source_decision_sees_rows_past_display_sample(tmp_path):
    rows = []
    for i in range(1, 61):
        geom = f"{20 + i * 0.01},{10 + i * 0.01}" if i <= 50 else POLYGON
        rows.append([f"P{i}", str(10 + i * 0.01), str(20 + i * 0.01), geom])
    path = _write_csv(tmp_path / "deep.csv", ["Plot", "Lat", "Lon", "Geometry"], rows)
    cfg = _cfg(field_map_sample_rows=50)

    with pytest.raises(GeometrySourceAmbiguousError) as exc:
        propose_field_map_for_file(path, cfg)
    assert exc.value.detail["wkt_rows"] == 10
    assert exc.value.detail["point_rows"] == 60
    assert exc.value.detail["rows"] == 60


# T6 stated source or geometry override wins and is not second-guessed.
def test_stated_source_and_override_win(tmp_path):
    cfg = _cfg()
    t1_rows = _coord_rows("pairs")
    t1_path = _write_csv(tmp_path / "t1.csv", ["Plot", "Lat", "Lon", "Geometry"], t1_rows)

    with pytest.raises(NoValidGeometryError) as exc:
        validate_and_read(t1_path, cfg, geometry_source="wkt")
    assert "Geometry" in str(exc.value) and "WKT" in str(exc.value)

    t3_rows = [
        ["P1", "10", "20", POLYGON],
        ["P2", "11", "21", POLYGON],
        ["P3", "12", "22", POLYGON],
        ["P4", "13", "23", POLYGON],
        ["P5", "14", "24", "24,14 25,15"],
    ]
    t3_path = _write_csv(tmp_path / "t3.csv", ["Plot", "Lat", "Lon", "Geometry"], t3_rows)

    feats = validate_and_read(t3_path, cfg, geometry_source="point")
    assert len(feats) == 5
    for feat, row in zip(feats, t3_rows):
        lon, lat = feat.geometry["coordinates"]
        assert lon == pytest.approx(float(row[2]))
        assert lat == pytest.approx(float(row[1]))

    preview = preview_and_report(t3_path, cfg, field_map={"geometry": "Geometry"})
    assert preview.locations_ok == 4
    assert preview.locations_error == 1
    bad = next(r for r in preview.records if r.status == "error")
    assert bad.error_code == "GEOMETRY_INVALID"
    assert "Geometry" in bad.explanation and "not WKT" in bad.explanation


# T7 per-row reason: a non-WKT cell names the column instead of "no geometry in row".
def test_bad_wkt_row_reason_names_column(tmp_path):
    rows = [["P1", POLYGON], ["P2", BROKEN_WKT], ["P3", POLYGON]]
    path = _write_csv(tmp_path / "bad_wkt.csv", ["Plot", "Geometry"], rows)
    cfg = _cfg()

    preview = preview_and_report(path, cfg)
    assert preview.locations_ok == 2
    assert preview.locations_error == 1
    bad = next(r for r in preview.records if r.status == "error")
    assert bad.error_code == "GEOMETRY_INVALID"
    assert "Geometry" in bad.explanation
    assert "not WKT" in bad.explanation
    assert "no geometry in row" not in bad.explanation


# T9 an all-empty geometry column is no evidence: proposal and preview stay as before.
def test_empty_geometry_column_keeps_base_behavior(tmp_path):
    rows = [[f"P{i}", str(10 + i), str(20 + i), ""] for i in range(1, 6)]
    path = _write_csv(tmp_path / "empty_geom.csv", ["Plot", "Lat", "Lon", "Geometry"], rows)
    cfg = _cfg()

    proposal = propose_field_map_for_file(path, cfg)
    assert proposal["geometry_source"] == "wkt"
    assert _by_target(proposal)["geometry"]["column"] == "Geometry"
    assert not [n for n in proposal["notes"] if n["code"] == "FIELD_MAP_GEOMETRY_NOT_WKT"]

    preview = preview_and_report(path, cfg)
    assert preview.locations_ok == 5
    assert preview.locations_error == 0
