# SPDX-License-Identifier: Apache-2.0

"""THE owner of "where on the map is this location": `centroid_lat` / `centroid_lon` derived from a
stored `geometry_geojson`.

One definition, used by every writer and reader of the two columns: the CENTROID of the location's
geometry in WGS84 (EPSG:4326), which is the same quantity `app.ingest.validators.check_land_water`
already takes at ingest (`geom.centroid`) and the one the column name states. A point location's AOI
is a disc around the point, so its centroid IS the location; a polygon's centroid is the polygon's.

Two consumers:
- `app.results.bridge` PERSISTS the value when a run is bridged into the display tables (the fix).
- the read paths call `fill_row_centroids` so a list committed BEFORE the bridge computed centroids
  still serves a real one, derived from the geometry it already stores (never a fabricated value,
  never a whole-list recompute at startup).

Shapely is imported lazily, as everywhere else outside the ingest path, so importing a results module
does not pull the geometry stack into the API process.
"""
from __future__ import annotations

import json
import math


def _shape(value):
    """The shapely geometry of a GeoJSON dict / JSON text, or None (unparseable, empty, not a geometry)."""
    if value is None:
        return None
    if isinstance(value, (bytes, bytearray)):
        try:
            value = value.decode("utf-8")
        except UnicodeDecodeError:
            return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return None
    if not isinstance(value, dict):
        return None
    try:
        from shapely.geometry import shape

        geom = shape(value)
    except Exception:  # noqa: BLE001 — a stored geometry that will not parse is "no centroid", never a 500
        return None
    if geom is None or geom.is_empty:
        return None
    return geom


def centroid_latlon(geometry_geojson) -> tuple[float | None, float | None]:
    """(lat, lon) of the geometry's centroid in WGS84, or (None, None). Never raises.

    GeoJSON stores coordinates x=lon, y=lat; the display columns are lat first, so the tuple is
    (y, x). A non-finite result (an empty or degenerate geometry) is no centroid, not a NaN written
    into the CSV.
    """
    geom = _shape(geometry_geojson)
    if geom is None:
        return None, None
    try:
        pt = geom.centroid
        lon, lat = float(pt.x), float(pt.y)
    except Exception:  # noqa: BLE001 — per-row, never fatal
        return None, None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None, None
    return lat, lon


def fill_row_centroids(rows: list[dict], *, only_ok: bool = True) -> list[dict]:
    """Fill `centroid_lat` / `centroid_lon` on display rows that have a geometry but no centroid.

    In place, and only for rows that already carry a real geometry: a row without one keeps NULL.
    `only_ok` keeps an error row NULL (an error row's geometry is the input outline, not a computed
    location, and the CSV must not present a marker for a location that failed).
    """
    for row in rows:
        if row.get("centroid_lat") is not None and row.get("centroid_lon") is not None:
            continue
        if only_ok and row.get("status") != "ok":
            continue
        if not row.get("geometry_geojson"):
            continue
        lat, lon = centroid_latlon(row.get("geometry_geojson"))
        if lat is None:
            continue
        row["centroid_lat"] = lat
        row["centroid_lon"] = lon
    return rows
