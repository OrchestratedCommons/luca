# SPDX-License-Identifier: Apache-2.0
"""Registry-keyed conformance suite for every registered ingest format.

Runs the same source-CRS and record cases through both entry points for each format,
so a reader that skips a shared CRS step fails the same case as its siblings.
"""
from __future__ import annotations

import json
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
import pyogrio
import pyproj
import pytest
from shapely.geometry import shape

from app.ingest import (
    SourceCRSInvalidError,
    SourceCRSRequiredError,
    preview_and_report,
    validate_and_read,
)
from app.ingest.readers import _EXTENSIONS, detect_format
from tests.ingest.test_geometry_source_choice import _write_csv, _write_xlsx
from tests.ingest.test_ingest_contract_kml import _write_kml
from tests.ingest.test_source_crs_reproject import (
    _assert_matches_twin,
    _both_read,
    _both_refuse,
    _cfg,
    _to_3857,
    _twin_polygon_4326,
)

pytestmark = pytest.mark.register

_twin = _twin_polygon_4326(_cfg())
_g4326 = _twin[0].geometry
_g3857 = _to_3857(_g4326)


def _shapefile_zip(tmp_path: Path, geoms: list[dict | None], prj: str | None) -> Path:
    folder = tmp_path / "shapefile"
    folder.mkdir()
    shp = folder / "layer.shp"
    wkb = np.array(
        [shape(geom).wkb if geom is not None else None for geom in geoms],
        dtype=object,
    )
    names = [f"L{i}" for i in range(1, len(geoms) + 1)]
    pyogrio.raw.write(
        str(shp),
        geometry=wkb,
        field_data=[np.array(names, dtype=object)],
        fields=["Location_Name"],
        driver="ESRI Shapefile",
        geometry_type="Polygon",
        crs=None,
    )
    archive = tmp_path / "layer.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for member in sorted(folder.iterdir()):
            if member.suffix.lower() == ".prj":
                continue
            z.write(member, arcname=member.name)
        if prj is not None:
            z.writestr("layer.prj", prj)
    return archive


def _write_shapefile(tmp_path: Path, geoms: list[dict | None], *, prj: str | None = None) -> Path:
    return _shapefile_zip(tmp_path, geoms, prj)


def _write_geojson(tmp_path: Path, geoms: list[dict | None], *, prj: str | None = None) -> Path:
    payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"Location_Name": f"L{i}"},
                "geometry": geom,
            }
            for i, geom in enumerate(geoms, start=1)
        ],
    }
    path = tmp_path / "layer.geojson"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _kml_placemark(geom: dict | None, index: int) -> str:
    if geom is None:
        return f"<Placemark><name>L{index}</name></Placemark>"
    exterior = list(shape(geom).exterior.coords)
    coords = "\n".join(f"{x},{y},0" for x, y in exterior)
    return (
        f"<Placemark><name>L{index}</name><Polygon><outerBoundaryIs><LinearRing>"
        f"<coordinates>\n{coords}\n</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>"
    )


def _write_kml_fixture(tmp_path: Path, geoms: list[dict | None], *, prj: str | None = None) -> Path:
    placemarks = "".join(_kml_placemark(geom, i) for i, geom in enumerate(geoms, start=1))
    return Path(_write_kml(tmp_path, placemarks))


def _wkt(geom: dict | None) -> str:
    return "" if geom is None else shape(geom).wkt


def _write_csv_fixture(tmp_path: Path, geoms: list[dict | None], *, prj: str | None = None) -> Path:
    rows = [[f"L{i}", _wkt(geom)] for i, geom in enumerate(geoms, start=1)]
    return Path(_write_csv(tmp_path / "layer.csv", ["Plot", "geometry"], rows))


def _write_xlsx_fixture(tmp_path: Path, geoms: list[dict | None], *, prj: str | None = None) -> Path:
    rows = [[f"L{i}", _wkt(geom)] for i, geom in enumerate(geoms, start=1)]
    return Path(_write_xlsx(tmp_path / "layer.xlsx", ["Plot", "geometry"], rows))


def _garbage_prj_zip(tmp_path: Path) -> Path:
    return _shapefile_zip(tmp_path, [_g3857], "GARBAGE")


@dataclass(frozen=True)
class FormatFixture:
    write: Callable[..., Path]
    undeclared_projected: Callable[[Path], Path]


FORMAT_FIXTURES: dict[str, FormatFixture] = {
    "shapefile": FormatFixture(
        write=_write_shapefile,
        undeclared_projected=_garbage_prj_zip,
    ),
    "geojson": FormatFixture(
        write=_write_geojson,
        undeclared_projected=lambda tmp: _write_geojson(tmp, [_g3857]),
    ),
    "csv": FormatFixture(
        write=_write_csv_fixture,
        undeclared_projected=lambda tmp: _write_csv_fixture(tmp, [_g3857]),
    ),
    "kml": FormatFixture(
        write=_write_kml_fixture,
        undeclared_projected=lambda tmp: _write_kml_fixture(tmp, [_g3857]),
    ),
    "xlsx": FormatFixture(
        write=_write_xlsx_fixture,
        undeclared_projected=lambda tmp: _write_xlsx_fixture(tmp, [_g3857]),
    ),
}

FORMATS = sorted(FORMAT_FIXTURES)


def test_format_fixtures_match_registry():
    assert set(FORMAT_FIXTURES) == set(_EXTENSIONS)


@pytest.mark.parametrize("fmt", FORMATS)
def test_writer_produces_its_format(fmt, tmp_path):
    path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g4326])
    assert detect_format(str(path)) == fmt


@pytest.mark.parametrize("fmt", FORMATS)
def test_declared_projected_3857_is_accepted_and_matches_twin(fmt, tmp_path):
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g3857])
    got = _both_read(path, cfg, source_crs="EPSG:3857")
    _assert_matches_twin(got, [_twin[0]])


@pytest.mark.parametrize("fmt", FORMATS)
def test_declared_crs_outside_area_of_use_is_refused(fmt, tmp_path):
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g3857])
    err = _both_refuse(path, cfg, SourceCRSInvalidError, source_crs="EPSG:24818")
    aou = pyproj.CRS("EPSG:24818").area_of_use
    assert set(err.detail) == {"source_crs", "area", "locations", "format", "choices"}
    assert err.detail["source_crs"] == "EPSG:24818"
    assert err.detail["area"] == [aou.west, aou.south, aou.east, aou.north]
    assert err.detail["locations"] == 1
    assert err.detail["format"] == fmt
    assert err.detail["choices"] == cfg.ingest.source_crs_choices
    assert "fall outside the area" in str(err)


@pytest.mark.parametrize("fmt", FORMATS)
def test_projected_declaration_on_angular_coordinates_is_refused(fmt, tmp_path):
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g4326])
    err = _both_refuse(path, cfg, SourceCRSInvalidError, source_crs="EPSG:3857")
    assert "already latitude/longitude" in str(err)
    assert err.detail["format"] == fmt
    assert err.detail["source_crs"] == "EPSG:3857"
    assert err.detail["choices"] == cfg.ingest.source_crs_choices


@pytest.mark.parametrize("fmt", FORMATS)
def test_undeclared_projected_is_refused(fmt, tmp_path):
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].undeclared_projected(tmp_path)
    err = _both_refuse(path, cfg, SourceCRSRequiredError)
    assert err.code == "SOURCE_CRS_REQUIRED"
    assert err.detail["choices"] == cfg.ingest.source_crs_choices


@pytest.mark.parametrize("fmt", FORMATS)
def test_mixed_geometry_and_null_record_loads(fmt, tmp_path):
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].write(
        tmp_path,
        [_g4326, None],
        prj=pyproj.CRS("EPSG:4326").to_wkt("WKT1_ESRI"),
    )
    preview = preview_and_report(str(path), cfg)
    validated = validate_and_read(str(path), cfg)
    assert preview.locations_ok == 1
    assert preview.locations_error == 1
    assert len(validated) == 2
    assert sum(1 for feature in validated if feature.geometry is None) == 1
    missing = next(feature for feature in validated if feature.geometry is None)
    assert missing.attrs.get("_ingest_error")


@pytest.mark.parametrize("fmt", FORMATS)
def test_dispatch_is_the_only_declared_area_check(fmt, tmp_path, monkeypatch):
    monkeypatch.setattr(
        "app.ingest.contract._check_declared_area_of_use",
        lambda *args, **kwargs: None,
    )
    cfg = _cfg()
    path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g3857])
    got = _both_read(path, cfg, source_crs="EPSG:24818")
    assert len(got) == 1


def test_declared_area_check_precedes_intrinsic_field_map_refusal(tmp_path):
    cfg = _cfg()
    for fmt in ("shapefile", "geojson"):
        path = FORMAT_FIXTURES[fmt].write(tmp_path, [_g3857])
        with pytest.raises(SourceCRSInvalidError) as ei:
            validate_and_read(
                str(path),
                cfg,
                field_map={"location_name": "no_such_column"},
                source_crs="EPSG:24818",
            )
        assert ei.value.detail["source_crs"] == "EPSG:24818"
        assert "fall outside the area" in str(ei.value)
