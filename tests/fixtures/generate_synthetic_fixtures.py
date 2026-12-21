#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Generate every synthetic test fixture under tests/fixtures/ (and the web goldens).

The repository ships no real location data. Everything here is invented: five small
"plots" and a 14-row "fields" table placed on land inside one made-up inland region on
the central Asian steppe, named "Synthetic Plot NN", with IDs such as "SYN-0001".
Output is deterministic (seeded RNG, fixed zip timestamps, fixed workbook properties),
so re-running reproduces the committed files byte for byte.

Run from the repository root:

    python tests/fixtures/generate_synthetic_fixtures.py            # (re)write the fixtures
    python tests/fixtures/generate_synthetic_fixtures.py --check    # compare, write nothing
    python tests/fixtures/generate_synthetic_fixtures.py --goldens  # also rewrite web goldens

Needs shapely, pyproj, pyogrio, numpy and openpyxl. `--goldens` also imports the app and rewrites
the two JSON files under web/src/test/fixtures/ from the live ingest responses.

Properties the tests rely on, and that this script preserves:

* 4326 and 3857 twins agree to well under 1e-6 degrees (both come from one pyproj
  transform of the same polygons).
* CSV row counts and column sets/order, CRLF versus LF line endings, the UTF-8 BOM on
  the fields CSV, and the 10-significant-digit CSV versus full-precision XLSX numbers.
* Area values 3.74, 2.61, 1.14, 2.76 and 2.32 ha, which the sizing tests turn into radii;
  each polygon's geodesic area equals its Area value.
* Zipped shapefiles with the same member sets, and KML with the same element structure.
* Row-count semantics of the RC twin: 3 rows in file, 2 parsed, 1 dropped.
* Width-bound XLSX fixtures (see xlsx/generate_width_bound_fixtures.py).
"""

from __future__ import annotations

import argparse
import csv
import importlib.util
import io
import json
import math
import random
import re
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

import numpy as np
import openpyxl
import pyogrio
import pyproj
from shapely.geometry import Polygon, shape

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LAND_GEOJSON = ROOT / "app" / "ingest" / "assets" / "ne_10m_land.geojson"
WEB_GOLDENS = ROOT / "web" / "src" / "test" / "fixtures"

SEED = 20260101
ZIP_TIME = (2026, 1, 1, 0, 0, 0)
XLSX_TIME = datetime(2026, 1, 1)

# The invented region: a steppe box that lies entirely on land in ne_10m_land.
REGION_BOX = (66.8, 47.6, 68.2, 48.9)  # min lon, min lat, max lon, max lat
PLOT_CENTRE = (67.40, 48.10)  # lon, lat of the five-plot cluster
FIELDS_CENTRE = (67.70, 48.40)  # lon, lat of the 14-field cluster

PLOT_AREAS_HA = ["3.74", "2.61", "1.14", "2.76", "2.32"]
PLOT_RING_POINTS = [29, 38, 20, 19, 8]  # ring length including the closing vertex
PLOT_OFFSETS_M = [(0, 0), (-420, 350), (480, -310), (-150, -560), (330, 500)]
FIELD_RING_POINTS = [177, 10, 12, 16, 18, 36, 63, 150, 218, 51, 14, 62, 251, 290]

_GEOD = pyproj.Geod(ellps="WGS84")
_TO_3857 = pyproj.Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
_TO_4326 = pyproj.Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)

# A local metric grid for the "projected KML with no declared CRS" fixture. Easting and
# northing stay near 500 km so the app sees a UTM-sized, un-hintable projected file.
LOCAL_GRID = pyproj.CRS.from_proj4(
    "+proj=tmerc +lat_0=48.1 +lon_0=67.4 +k=0.9996 +x_0=500000 +y_0=500000 +datum=WGS84 +units=m +no_defs"
)
_TO_LOCAL = pyproj.Transformer.from_crs("EPSG:4326", LOCAL_GRID, always_xy=True)

PRJ_4326 = (
    'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,'
    'AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,'
    'AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],'
    'AUTHORITY["EPSG","4326"]]'
)
PRJ_3857 = (
    'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",'
    'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],'
    'UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],'
    'PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],'
    'PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],'
    'PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]'
)

SHP_ATTRS = {
    "Commodity": "CROP",
    "Country": "Synthland",
    "State": "North Synth",
    "Sub_State": "Synth District",
}


# ── number formatting ─────────────────────────────────────────────────────────


def g10(value: float) -> str:
    return f"{value:.10g}"


def g15(value: float) -> str:
    return f"{value:.15g}"


def fx15(value: float) -> str:
    return f"{value:.15f}"


def plot_name(i: int) -> str:
    return f"Synthetic Plot {i:02d}"


# ── geometry ──────────────────────────────────────────────────────────────────


def _local_to_lonlat(centre: tuple[float, float], xy: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out = []
    for x, y in xy:
        dist = math.hypot(x, y)
        az = math.degrees(math.atan2(x, y))
        lon, lat, _ = _GEOD.fwd(centre[0], centre[1], az, dist)
        out.append((lon, lat))
    return out


def make_blob(rng: random.Random, centre: tuple[float, float], n_points: int, area_m2: float) -> list[tuple[float, float]]:
    """A simple, star-shaped, counter-clockwise ring with `n_points` vertices (the last
    repeats the first) whose geodesic area equals `area_m2`."""
    n = n_points - 1
    gap = 2 * math.pi / n
    start = rng.uniform(0, 2 * math.pi)
    jitter = [rng.uniform(-0.3, 0.3) * gap for _ in range(n)]
    angles = [start + i * gap + jitter[i] for i in range(n)]
    harmonics = [(k, rng.uniform(0.05, 0.16), rng.uniform(0, 2 * math.pi)) for k in (2, 3, 4)]
    unit = []
    for th in angles:
        r = 1.0 + sum(a * math.cos(k * th + ph) for k, a, ph in harmonics) + rng.uniform(-0.04, 0.04)
        unit.append((r * math.cos(th), r * math.sin(th)))
    shoelace = abs(Polygon(unit).area)
    scale = math.sqrt(area_m2 / shoelace)
    for _ in range(4):
        ring = _local_to_lonlat(centre, [(x * scale, y * scale) for x, y in unit])
        area, _ = _GEOD.geometry_area_perimeter(Polygon(ring))
        scale *= math.sqrt(area_m2 / abs(area))
    ring = _local_to_lonlat(centre, [(x * scale, y * scale) for x, y in unit])
    poly = Polygon(ring)
    assert poly.is_valid and poly.area > 0, "degenerate synthetic polygon"
    return ring + [ring[0]]


def _offset(centre: tuple[float, float], east_m: float, north_m: float) -> tuple[float, float]:
    lon, lat, _ = _GEOD.fwd(centre[0], centre[1], math.degrees(math.atan2(east_m, north_m)), math.hypot(east_m, north_m))
    return lon, lat


class Plot:
    """One synthetic polygon with every derived representation the fixtures need."""

    def __init__(self, name: str, ring: list[tuple[float, float]], area_ha: str | None):
        self.name = name
        self.ring = ring
        self.area_ha = area_ha
        poly = Polygon(ring)
        c = poly.centroid
        self.lon, self.lat = c.x, c.y
        self.web_ring = [_TO_3857.transform(x, y) for x, y in ring]
        self.web_x, self.web_y = _TO_3857.transform(self.lon, self.lat)

    @property
    def poly(self) -> Polygon:
        return Polygon(self.ring)


def build_plots() -> list[Plot]:
    rng = random.Random(SEED)
    plots = []
    for i, (npts, area, off) in enumerate(zip(PLOT_RING_POINTS, PLOT_AREAS_HA, PLOT_OFFSETS_M), start=1):
        centre = _offset(PLOT_CENTRE, *off)
        ring = make_blob(rng, centre, npts, float(area) * 10_000.0)
        plots.append(Plot(plot_name(i), ring, area))
    return plots


def build_fields() -> list[Plot]:
    rng = random.Random(SEED + 1)
    out = []
    for i, npts in enumerate(FIELD_RING_POINTS, start=1):
        row, col = divmod(i - 1, 4)
        centre = _offset(FIELDS_CENTRE, (col - 1.5) * 3200 + rng.uniform(-200, 200), (row - 1.5) * 3200 + rng.uniform(-200, 200))
        radius = 45.0 + 4.2 * npts ** 0.95
        ring = make_blob(rng, centre, npts, math.pi * radius * radius)
        out.append(Plot(plot_name(i), ring, None))
    return out


def assert_on_land(shapes: list[Polygon]) -> None:
    with open(LAND_GEOJSON, encoding="utf-8") as fh:
        land = [shape(f["geometry"]) for f in json.load(fh)["features"]]
    for geom in shapes:
        assert any(land_geom.contains(geom) for land_geom in land), "synthetic geometry is not on land"


# ── file writers ──────────────────────────────────────────────────────────────


def write_csv(path: Path, header: list[str], rows: list[list[str]], *, crlf: bool, bom: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\r\n" if crlf else "\n")
    writer.writerow(header)
    writer.writerows(rows)
    data = buf.getvalue().encode("utf-8")
    path.write_bytes((b"\xef\xbb\xbf" if bom else b"") + data)


def _zip_members(path: Path, members: list[tuple[str, bytes]]) -> None:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for name, payload in members:
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zout.writestr(info, payload)


def normalise_xlsx(path: Path, sheet_mutator=None) -> None:
    """Rewrite a workbook with fixed member timestamps; optionally edit sheet1.xml."""
    with zipfile.ZipFile(path, "r") as zin:
        members = [(i.filename, zin.read(i.filename)) for i in zin.infolist()]
    fixed = []
    for name, payload in members:
        if name == "xl/worksheets/sheet1.xml" and sheet_mutator is not None:
            payload = sheet_mutator(payload.decode("utf-8")).encode("utf-8")
        elif name == "docProps/core.xml":
            # openpyxl stamps the save time here; pin it so output is reproducible.
            payload = re.sub(rb"(<dcterms:modified[^>]*>)[^<]*", rb"\g<1>2026-01-01T00:00:00Z", payload, count=1)
        fixed.append((name, payload))
    members = fixed
    _zip_members(path, members)


def save_workbook(wb: openpyxl.Workbook, path: Path, sheet_mutator=None) -> None:
    wb.properties.creator = "synthetic"
    wb.properties.lastModifiedBy = "synthetic"
    wb.properties.created = XLSX_TIME
    wb.properties.modified = XLSX_TIME
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    wb.close()
    normalise_xlsx(path, sheet_mutator)


def _widths(ws, widths: dict[str, float]) -> None:
    for col, w in widths.items():
        ws.column_dimensions[col].width = w


# ── individual fixtures ───────────────────────────────────────────────────────


def write_point_csvs(out: Path, plots: list[Plot]) -> None:
    rows4326 = [[p.name, g10(p.lat), g10(p.lon)] for p in plots]
    rows3857 = [[p.name, g10(p.web_x), g10(p.web_y)] for p in plots]
    area4326 = [[p.name, g10(p.lat), g10(p.lon), p.area_ha] for p in plots]
    area3857 = [[p.name, g10(p.web_x), g10(p.web_y), p.area_ha] for p in plots]
    write_csv(out / "mapped_values" / "A1_SYN_4326_XY.csv", ["Plot", "Lat", "Lon"], rows4326, crlf=True)
    write_csv(out / "source_crs" / "A1_SYN_4326_XY.csv", ["Plot", "Lat", "Lon"], rows4326, crlf=True)
    write_csv(out / "source_crs" / "A1_SYN_3857_XY.csv", ["Plot", "Lon", "Lat"], rows3857, crlf=True)
    write_csv(out / "source_crs" / "A2_SYN_4326_XY_Area.csv", ["Plot", "Lat", "Lon", "Area"], area4326, crlf=True)
    write_csv(out / "source_crs" / "A2_SYN_3857_XY_Area.csv", ["Plot", "Lon", "Lat", "Area"], area3857, crlf=True)
    # Same rows as the CRLF file, LF line endings: the upload-smoke variant.
    write_csv(out / "source_crs" / "A2_SYN_3857_XY_Area_lf.csv", ["Plot", "Lon", "Lat", "Area"], area3857, crlf=False)


def write_radius_csv(out: Path, plots: list[Plot]) -> None:
    rows = [[f"Synthetic Plot {i:02d}", fx15(p.lat), fx15(p.lon), "0.002"] for i, p in enumerate(plots[:3], start=1)]
    write_csv(out / "analysis_radius_002_km.csv", ["Location_Name", "latitude", "longitude", "Analysis Radius"], rows, crlf=False)


def write_geojsons(out: Path, plots: list[Plot]) -> None:
    lines = [
        "{",
        '"type": "FeatureCollection",',
        '"name": "SYN_4326_XY_Area_Centroids",',
        '"crs": { "type": "name", "properties": { "name": "urn:ogc:def:crs:OGC:1.3:CRS84" } },',
        '"features": [',
    ]
    feats = []
    for i, p in enumerate(plots, start=1):
        feats.append(
            '{ "type": "Feature", "properties": { "fid": %d, "Plot": "%s", "Lat": "%s", "Lon": "%s", "Area": "%s" }, '
            '"geometry": { "type": "Point", "coordinates": [ %s, %s ] } }'
            % (i, p.name, fx15(p.lat), fx15(p.lon), p.area_ha, fx15(p.lon), fx15(p.lat))
        )
    lines.append(",\n".join(feats))
    lines += ["]", "}", ""]
    (out / "04_SYN_4326_XY_Area_Centroids.geojson").write_text("\n".join(lines), encoding="utf-8")

    # The 3857 twin of the file above: same properties, Web-Mercator metres, declared CRS.
    lines = [
        "{",
        '"type": "FeatureCollection",',
        '"name": "SYN_3857_XY_Area_Centroids",',
        '"crs": { "type": "name", "properties": { "name": "urn:ogc:def:crs:EPSG::3857" } },',
        '"features": [',
    ]
    feats = []
    for i, p in enumerate(plots, start=1):
        feats.append(
            '{ "type": "Feature", "properties": { "fid": %d, "Plot": "%s", "Lat": "%s", "Lon": "%s", "Area": "%s" }, '
            '"geometry": { "type": "Point", "coordinates": [ %s, %s ] } }'
            % (i, p.name, fx15(p.lat), fx15(p.lon), p.area_ha, fx15(p.web_x), fx15(p.web_y))
        )
    lines.append(",\n".join(feats))
    lines += ["]", "}", ""]
    (out / "04_SYN_3857_XY_Area_Centroids.geojson").write_text("\n".join(lines), encoding="utf-8")

    first = plots[0]
    (out / "source_crs" / "A5_SYN_3857_Points.geojson").write_text(
        "{\n"
        '  "type": "FeatureCollection",\n'
        '  "features": [\n'
        "    {\n"
        '      "type": "Feature",\n'
        '      "properties": {"Location_Name": "Projected Point"},\n'
        '      "geometry": {"type": "Point", "coordinates": [%s, %s]}\n'
        "    }\n"
        "  ]\n"
        "}\n" % (g10(first.web_x), g10(first.web_y)),
        encoding="utf-8",
    )


def _kml_attr_block(p: Plot) -> str:
    return (
        '\t\t<SimpleData name="Location_N">%s</SimpleData>\n'
        '\t\t<SimpleData name="Latitude">%.2f</SimpleData>\n'
        '\t\t<SimpleData name="Longitude">%.2f</SimpleData>\n'
        '\t\t<SimpleData name="Analysis_A">%s</SimpleData>\n'
        '\t\t<SimpleData name="Commodity">%s</SimpleData>\n'
        '\t\t<SimpleData name="Country">%s</SimpleData>\n'
        '\t\t<SimpleData name="State">%s</SimpleData>\n'
        '\t\t<SimpleData name="Sub_State">%s</SimpleData>\n'
        '\t\t<SimpleData name="gadmid">SYN.1.%d</SimpleData>\n'
    ) % (p.name, p.lat, p.lon, p.area_ha, *SHP_ATTRS.values(), int(p.name[-2:]))


def write_kmls(out: Path, plots: list[Plot]) -> None:
    schema_fields = ["Location_N", "Latitude", "Longitude", "Analysis_R", "Analysis_A", "Commodity", "Country", "State", "Sub_State", "gadmid"]
    parts = [
        '<?xml version="1.0" encoding="utf-8" ?>\n'
        '<kml xmlns="http://www.opengis.net/kml/2.2">\n'
        '<Document id="root_doc">\n'
        '<Schema name="SYN_4326_Polygons" id="SYN_4326_Polygons">\n'
    ]
    parts += [f'\t<SimpleField name="{f}" type="string"></SimpleField>\n' for f in schema_fields]
    parts.append("</Schema>\n<Folder><name>SYN_4326_Polygons</name>\n")
    for i, p in enumerate(plots, start=1):
        coords = " ".join(f"{g15(x)},{g15(y)}" for x, y in p.ring)
        parts.append(
            f'  <Placemark id="SYN_4326_Polygons.{i}">\n'
            "\t<Style><LineStyle><color>ff0000ff</color></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>\n"
            '\t<ExtendedData><SchemaData schemaUrl="#SYN_4326_Polygons">\n'
            f"{_kml_attr_block(p)}"
            "\t</SchemaData></ExtendedData>\n"
            "      <MultiGeometry><Polygon><outerBoundaryIs><LinearRing><coordinates>"
            f"{coords}"
            "</coordinates></LinearRing></outerBoundaryIs></Polygon></MultiGeometry>\n"
            "  </Placemark>\n"
        )
    parts.append("</Folder>\n</Document></kml>\n")
    (out / "source_crs" / "SYN_4326_Polygons.kml").write_text("".join(parts), encoding="utf-8")

    # A projected polygon with no declared CRS (local metric grid, ~500 km coordinates).
    c = plots[0]
    corners = [(-160, -90), (150, -110), (170, 100), (-140, 120), (-160, -90)]
    local = []
    for east, north in corners:
        lon, lat = _offset((c.lon, c.lat), east, north)
        x, y = _TO_LOCAL.transform(lon, lat)
        local.append((round(x), round(y)))
    coord_lines = "\n".join(f"              {x},{y},0" for x, y in local)
    (out / "source_crs" / "A4_SYN_UTM_Polygons.kml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<kml xmlns="http://www.opengis.net/kml/2.2">\n'
        "  <Document>\n"
        "    <Placemark>\n"
        "      <name>Projected Polygon</name>\n"
        "      <Polygon>\n"
        "        <outerBoundaryIs>\n"
        "          <LinearRing>\n"
        "            <coordinates>\n"
        f"{coord_lines}\n"
        "            </coordinates>\n"
        "          </LinearRing>\n"
        "        </outerBoundaryIs>\n"
        "      </Polygon>\n"
        "    </Placemark>\n"
        "  </Document>\n"
        "</kml>\n",
        encoding="utf-8",
    )


def _qmd() -> str:
    wkt = pyproj.CRS.from_epsg(4326).to_wkt()
    return (
        "<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>\n"
        '<qgis version="3.40.0-Bratislava">\n'
        "  <identifier></identifier>\n  <parentidentifier></parentidentifier>\n  <language></language>\n"
        "  <type>dataset</type>\n  <title></title>\n  <abstract></abstract>\n  <links/>\n  <dates/>\n"
        "  <fees></fees>\n  <encoding></encoding>\n  <crs>\n"
        '    <spatialrefsys nativeFormat="Wkt">\n'
        f"      <wkt>{wkt}</wkt>\n"
        "      <proj4>+proj=longlat +datum=WGS84 +no_defs</proj4>\n"
        "      <srsid>3452</srsid>\n      <srid>4326</srid>\n      <authid>EPSG:4326</authid>\n"
        "      <description>WGS 84</description>\n      <projectionacronym>longlat</projectionacronym>\n"
        "      <ellipsoidacronym>EPSG:7030</ellipsoidacronym>\n      <geographicflag>true</geographicflag>\n"
        "    </spatialrefsys>\n  </crs>\n  <extent/>\n</qgis>\n"
    )


def _write_shapefile_zip(path: Path, plots: list[Plot], *, projected: bool) -> None:
    stem = "synthetic_3857" if projected else "synthetic_4326"
    rows = [
        {
            "Location_N": p.name,
            "Latitude": f"{p.lat:.2f}",
            "Longitude": f"{p.lon:.2f}",
            "Analysis_R": None,
            "Analysis_A": p.area_ha,
            "Commodity": SHP_ATTRS["Commodity"],
            "Country": SHP_ATTRS["Country"],
            "State": SHP_ATTRS["State"],
            "Sub_State": SHP_ATTRS["Sub_State"],
            "gadmid": f"SYN.1.{int(p.name[-2:])}",
        }
        for p in plots
    ]
    fields = list(rows[0])
    with tempfile.TemporaryDirectory() as tmp:
        shp = Path(tmp) / f"{stem}.shp"
        pyogrio.raw.write(
            str(shp),
            geometry=np.array([Polygon(p.web_ring if projected else p.ring).wkb for p in plots], dtype=object),
            field_data=[np.array([r[k] for r in rows], dtype=object) for k in fields],
            fields=fields,
            driver="ESRI Shapefile",
            geometry_type="Polygon",
            crs="EPSG:3857" if projected else "EPSG:4326",
            encoding="UTF-8",
        )
        dbf = bytearray((Path(tmp) / f"{stem}.dbf").read_bytes())
        dbf[1:4] = bytes([126, 1, 1])  # last-update date in the header: 2026-01-01
        shp_b = (Path(tmp) / f"{stem}.shp").read_bytes()
        shx_b = (Path(tmp) / f"{stem}.shx").read_bytes()
    prj = (PRJ_3857 if projected else PRJ_4326).encode("ascii")
    if projected:
        members = [
            (f"{stem}.prj", prj),
            (f"{stem}.qmd", _qmd().encode("utf-8")),
            (f"{stem}.shp", shp_b),
            (f"{stem}.shx", shx_b),
            (f"{stem}.cpg", b"UTF-8"),
            (f"{stem}.dbf", bytes(dbf)),
        ]
    else:
        members = [(f"{stem}.dbf", bytes(dbf)), (f"{stem}.prj", prj), (f"{stem}.shp", shp_b), (f"{stem}.shx", shx_b)]
    path.parent.mkdir(parents=True, exist_ok=True)
    _zip_members(path, members)


def write_shapefiles(out: Path, plots: list[Plot]) -> None:
    _write_shapefile_zip(out / "source_crs" / "05_SYN_4326.zip", plots, projected=False)
    _write_shapefile_zip(out / "source_crs" / "05_SYN_3857.zip", plots, projected=True)


def _polygon_strings(p: Plot) -> dict[str, str]:
    return {
        "Centroid": f"[ {g10(p.lon)}, {g10(p.lat)} ]",
        "WebCentroid": f"{g10(p.web_x)}, {g10(p.web_y)}",
        "Geometry": " ".join(f"{g15(x)},{g15(y)}" for x, y in p.ring),
        "WebGeometry": "[ " + ", ".join(f"[ {fx15(x)}, {fx15(y)} ]" for x, y in p.web_ring) + " ]",
    }


def write_polygon_pair(out: Path, plots: list[Plot]) -> None:
    header = ["Plot", "Lat", "Lon", "WebLat", "WebLon", "Area", "Centroid", "WebCentroid", "Geometry", "WebGeometry"]
    rows, xlsx_rows = [], []
    for p in plots:
        s = _polygon_strings(p)
        rows.append([p.name, g10(p.lat), g10(p.lon), g10(p.web_y), g10(p.web_x), p.area_ha, s["Centroid"], s["WebCentroid"], s["Geometry"], s["WebGeometry"]])
        xlsx_rows.append([p.name, float(g10(p.lat)), float(g10(p.lon)), float(g10(p.web_y)), float(g10(p.web_x)), float(p.area_ha), s["Centroid"], s["WebCentroid"], s["Geometry"], s["WebGeometry"]])
    write_csv(out / "xlsx" / "00_SYN_4326_3857_XY_Area_Polygon.csv", header, rows, crlf=True)
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "00_SYN_4326_3857_XY_Area_Poly"
    ws.append(header)
    for r in xlsx_rows:
        ws.append(r)
    _widths(ws, {"A": 15.7, "B": 11.8, "C": 12.5, "D": 11.8, "E": 12.5, "F": 4.8, "G": 25.6, "H": 25.6, "I": 15.1})
    save_workbook(wb, out / "xlsx" / "00_SYN_4326_3857_XY_Area_Polygon.xlsx")


def write_fields_pair(out: Path, fields: list[Plot]) -> None:
    header = ["Field_ID", "Farmer_ID", "Field_Name", "Longitude", "Latitude", "Centroid", "Geometry"]
    rows, xlsx_rows = [], []
    for i, p in enumerate(fields, start=1):
        centroid = f"[ {fx15(p.lon)},  {fx15(p.lat)} ]"
        geometry = " ".join(f"[{x!r},{y!r}]" for x, y in p.ring)
        rows.append([f"SYN-{i:04d}", f"SYN-F{i:03d}", p.name, f"{p.lon:.8f}", f"{p.lat:.8f}", centroid, geometry])
        xlsx_rows.append([f"SYN-{i:04d}", f"SYN-F{i:03d}", p.name, p.lon, p.lat, centroid, geometry])
    write_csv(out / "xlsx" / "01_synthetic_fields_XY_Centroid_Polygon.csv", header, rows, crlf=True, bom=True)
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "synthetic_fields"
    ws.append(header)
    for r in xlsx_rows:
        ws.append(r)
    _widths(ws, {"A": 10.5, "B": 10.5, "C": 20.0, "D": 12.5, "F": 40.9, "G": 8.9})
    save_workbook(wb, out / "xlsx" / "01_synthetic_fields_XY_Centroid_Polygon.xlsx")


def write_radius_xlsx(out: Path, plots: list[Plot]) -> None:
    for tag, header, picks in (
        ("3857", ["Plot", "Lon", "Lat", "Radius"], lambda p: [float(g10(p.web_x)), float(g10(p.web_y))]),
        ("4326", ["Plot", "Lat", "Lon", "Radius"], lambda p: [p.lat, p.lon]),
    ):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "SyntheticSites4326_Point"
        ws.append(header)
        for p in plots:
            ws.append([p.name, *picks(p), 0.5])
        _widths(ws, {"A": 23.8, "B": 12.5, "C": 11.8, "D": 13.4})
        save_workbook(wb, out / "xlsx" / f"A2_SYN_{tag}_XY_Radius.xlsx")


def write_rowcount_twin(out: Path, plots: list[Plot]) -> None:
    a, b = plots[0], plots[1]
    la, lo_a = float(g10(a.lat)), float(g10(a.lon))
    lb, lo_b = float(g10(b.lat)), float(g10(b.lon))
    csv_text = f"Plot,Lat,Lon\nRC-1,{la!r},{lo_a!r}\n\nRC-2,{lb!r},{lo_b!r}\n\n\n"
    (out / "xlsx" / "RC_rowcount_twin.csv").write_text(csv_text, encoding="utf-8")

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Plot", "Lat", "Lon"])
    ws.append(["RC-1", la, lo_a])
    ws["A4"], ws["B4"], ws["C4"] = "RC-2", lb, lo_b

    def _blank_rows(xml: str) -> str:
        xml = xml.replace('<row r="4"', '<row r="3"/><row r="4"', 1)
        return xml.replace("</sheetData>", '<row r="5"/><row r="6"/></sheetData>', 1)

    save_workbook(wb, out / "xlsx" / "RC_rowcount_twin.xlsx", _blank_rows)


def write_width_bound(out: Path) -> None:
    spec = importlib.util.spec_from_file_location("generate_width_bound_fixtures", HERE / "xlsx" / "generate_width_bound_fixtures.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["generate_width_bound_fixtures"] = module
    sys.dont_write_bytecode = True
    spec.loader.exec_module(module)
    module.generate(out / "xlsx")


def generate(out: Path) -> None:
    plots = build_plots()
    fields = build_fields()
    assert_on_land([p.poly for p in plots + fields])
    out.mkdir(parents=True, exist_ok=True)
    write_point_csvs(out, plots)
    write_radius_csv(out, plots)
    write_geojsons(out, plots)
    write_kmls(out, plots)
    write_shapefiles(out, plots)
    write_polygon_pair(out, plots)
    write_fields_pair(out, fields)
    write_radius_xlsx(out, plots)
    write_rowcount_twin(out, plots)
    write_width_bound(out)


# ── web goldens (need the app importable) ─────────────────────────────────────


def write_goldens() -> None:
    from fastapi.testclient import TestClient

    import app.api.routers.lists as lists_mod
    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, IngestConfig
    from app.ingest import SourceCRSRequiredError, validate_and_read

    uris = {k: f"{k}.zarr" for k in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")}
    cfg = AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris=uris),
        ingest=IngestConfig(upload_enabled=True, field_map_ui_enabled=True),
    )
    deps.get_config.cache_clear()
    orig_deps, orig_lists = deps.get_config, lists_mod.get_config
    deps.get_config = lambda: cfg
    lists_mod.get_config = lambda: cfg
    try:
        application = create_app()
        application.dependency_overrides[orig_deps] = lambda: cfg
        application.dependency_overrides[orig_lists] = lambda: cfg
        client = TestClient(application)

        def inspect(path: Path, name: str, mime: str) -> dict:
            r = client.post("/api/uploads/inspect", files={"file": (name, path.read_bytes(), mime)})
            assert r.status_code == 200, r.text
            return r.json()

        inspect_golden = {
            "geojson": inspect(HERE / "04_SYN_4326_XY_Area_Centroids.geojson", "fixture.geojson", "application/geo+json"),
            "kml": inspect(HERE / "source_crs" / "SYN_4326_Polygons.kml", "fixture.kml", "application/vnd.google-earth.kml+xml"),
        }
    finally:
        deps.get_config = orig_deps
        lists_mod.get_config = orig_lists

    def required(path: Path) -> dict:
        try:
            validate_and_read(str(path), cfg)
        except SourceCRSRequiredError as exc:
            return exc.detail
        raise AssertionError(f"{path.name} was not refused")

    refusals = {
        "a2_csv_3857_xy_area_operator": required(HERE / "source_crs" / "A2_SYN_3857_XY_Area_lf.csv"),
        "a4_syn_utm_polygons_kml": required(HERE / "source_crs" / "A4_SYN_UTM_Polygons.kml"),
        "a5_syn_3857_points_geojson": required(HERE / "source_crs" / "A5_SYN_3857_Points.geojson"),
    }
    WEB_GOLDENS.mkdir(parents=True, exist_ok=True)
    for name, payload in (("inspectIntrinsic.generated.json", inspect_golden), ("sourceCrsRequired.generated.json", refusals)):
        (WEB_GOLDENS / name).write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


# ── entry point ───────────────────────────────────────────────────────────────


def check() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        generate(tmp_path)
        bad = 0
        for fresh in sorted(p for p in tmp_path.rglob("*") if p.is_file()):
            rel = fresh.relative_to(tmp_path)
            committed = HERE / rel
            if not committed.is_file() or committed.read_bytes() != fresh.read_bytes():
                print("DIFFERS:", rel)
                bad += 1
        print("fixtures match the generator" if not bad else f"{bad} fixture(s) differ")
        return 1 if bad else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="regenerate to a temp dir and compare; write nothing")
    parser.add_argument("--goldens", action="store_true", help="also rewrite the web golden JSON files from the live app")
    args = parser.parse_args()
    if args.check:
        return check()
    generate(HERE)
    print("Generated synthetic fixtures in", HERE)
    if args.goldens:
        sys.path.insert(0, str(ROOT))
        write_goldens()
        print("Wrote web goldens in", WEB_GOLDENS)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
