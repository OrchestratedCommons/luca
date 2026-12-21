# SPDX-License-Identifier: Apache-2.0

"""app.ingest.readers.kml_reader — native KML reader.

The KML parsing approach follows a polygon conversion utility produced by Elliott Ichimura,
with some elements derived from WRI content; only the parsing logic is reused, not its service layer.
KML is EPSG:4326 by OGC spec; assume_crs is only applied when declared and accepted by the
CRS guard. All geometry
funnels through app.ingest.reader._normalize_geometry so KML geometry is normalized
exactly like the other formats. A whole-file parse failure raises MalformedKMLError (422);
a per-placemark failure yields geometry=None plus attrs['_ingest_error'] (tolerated, and
reported as an error only if EVERY placemark failed).

Security: uses defusedxml.ElementTree (XXE / billion-laughs hardening). It is pure Python
and cross-platform.
"""
from __future__ import annotations

from typing import Any

import defusedxml.ElementTree as ET
from defusedxml.common import DefusedXmlException

from app.ingest.reader import (
    Feature,
    _feature_name,
    _normalize_geometry,
    source_crs_transform,
)


def read_kml(
    path: str,
    *,
    assume_crs: str | None = None,
    reproject: bool = True,
    crs_guard=None,
) -> list[Feature]:
    """Parse a KML file into the canonical Feature list.

    A declared assume_crs is applied when it is not 4326-equivalent and the guard accepts the
    untransformed coordinates.
    """
    from app.ingest.contract import MalformedKMLError  # lazy: break readers<->contract cycle

    # Whole-file XML validity: malformed XML and defusedxml hardening failures.
    try:
        tree = ET.parse(path)
        root = tree.getroot()
    except (ET.ParseError, DefusedXmlException, UnicodeDecodeError, ValueError) as e:
        raise MalformedKMLError(
            f"cannot parse the uploaded KML: {type(e).__name__}",
        )

    ns = _detect_ns(root)
    placemarks = _find_all(root, "Placemark", ns)
    if not placemarks:
        raise MalformedKMLError(
            "no <Placemark> elements in the uploaded KML",
        )

    pieces: list[tuple[dict[str, Any], dict | None]] = []
    for pm in placemarks:
        pieces.append((_extract_attrs(pm, ns), _placemark_geometry(pm, ns)))

    transform = source_crs_transform(assume_crs)
    if transform is not None and crs_guard is not None:
        crs_guard([geom_mapping for _attrs, geom_mapping in pieces if geom_mapping is not None])

    feats: list[Feature] = []
    for i, (attrs, geom_mapping) in enumerate(pieces, start=1):
        if geom_mapping is None:
            geom_dict, reason = None, "no supported geometry in placemark"
        else:
            geom_dict, reason = _normalize_geometry(geom_mapping, transform)
        if geom_dict is None:
            attrs["_ingest_error"] = reason
        feats.append(
            Feature(
                location_id=i,
                name=_feature_name(attrs, i),
                geometry=geom_dict,
                attrs=attrs,
            )
        )
    return feats


# borrowed-from: a polygon conversion utility produced by Elliott Ichimura, with some elements
# derived from WRI content: namespace detection
def _detect_ns(root) -> dict:
    """Return {'kml': <ns_url>} if namespaced, else {}."""
    if "}" in root.tag:
        return {"kml": root.tag.split("}")[0].strip("{")}
    return {}


# Follows the same utility: namespace-aware find.
def _find_all(node, tag: str, ns: dict) -> list:
    return node.findall(f".//kml:{tag}", ns) if ns else node.findall(f".//{tag}")


def _find_one(node, tag: str, ns: dict):
    return node.find(f"kml:{tag}", ns) if ns else node.find(tag)


def _get_text(node, tag: str, ns: dict) -> str | None:
    if node is None:
        return None
    el = _find_one(node, tag, ns)
    return el.text.strip() if (el is not None and el.text) else None


# Follows the same utility: coordinate parsing; altitude (Z) dropped.
def _parse_coords_str(coords_str: str) -> list[list[float]]:
    """'lon,lat,alt lon,lat,alt ...' -> [[lon,lat], ...]. Altitude dropped."""
    out: list[list[float]] = []
    for chunk in (coords_str or "").strip().split():
        parts = chunk.split(",")
        if len(parts) >= 2:
            try:
                out.append([float(parts[0]), float(parts[1])])
            except ValueError:
                continue
    return out


# Follows the same utility: polygon with holes.
def _parse_polygon(poly_node, ns: dict) -> list[list[list[float]]]:
    """Return [outer_ring, inner_ring1, ...] polygon coordinates."""
    outer = _find_one(poly_node, "outerBoundaryIs", ns)
    outer_ring: list[list[float]] = []
    if outer is not None:
        ring = _find_one(outer, "LinearRing", ns)
        c = _get_text(ring, "coordinates", ns) if ring is not None else None
        if c:
            outer_ring = _parse_coords_str(c)

    if not outer_ring:
        return []

    rings: list[list[list[float]]] = [outer_ring]
    for inner in _find_all(poly_node, "innerBoundaryIs", ns) or []:
        ring = _find_one(inner, "LinearRing", ns)
        c = _get_text(ring, "coordinates", ns) if ring is not None else None
        if c:
            r = _parse_coords_str(c)
            if r:
                rings.append(r)
    return rings


# Follows the same utility: geometry dispatch.
def _placemark_geometry(pm, ns: dict) -> dict | None:
    """Placemark geometry dispatch with MultiGeometry-first invariant."""
    multi = _find_one(pm, "MultiGeometry", ns)
    if multi is not None:
        return _multigeometry(multi, ns)

    poly = _find_one(pm, "Polygon", ns)
    if poly is not None:
        coords = _parse_polygon(poly, ns)
        return {"type": "Polygon", "coordinates": coords} if coords else None

    point = _find_one(pm, "Point", ns)
    if point is not None:
        pts = _parse_coords_str(_get_text(point, "coordinates", ns) or "")
        return {"type": "Point", "coordinates": pts[0]} if pts else None

    return None


def _multigeometry(multi, ns: dict) -> dict | None:
    """MultiGeometry -> MultiPolygon | MultiPoint | GeometryCollection."""
    polys = _find_all(multi, "Polygon", ns)
    points = _find_all(multi, "Point", ns)
    poly_coords = [c for c in (_parse_polygon(p, ns) for p in polys) if c]
    point_coords = [
        pts[0]
        for p in points
        if (pts := _parse_coords_str(_get_text(p, "coordinates", ns) or ""))
    ]

    parts: list[dict[str, Any]] = []
    parts += [{"type": "Polygon", "coordinates": c} for c in poly_coords]
    parts += [{"type": "Point", "coordinates": c} for c in point_coords]

    if not parts:
        return None
    if len(poly_coords) == len(parts):
        return {"type": "MultiPolygon", "coordinates": poly_coords}
    if len(point_coords) == len(parts):
        return {"type": "MultiPoint", "coordinates": point_coords}
    return {"type": "GeometryCollection", "geometries": parts}


# Follows the same utility: name and ExtendedData.
def _extract_attrs(pm, ns: dict) -> dict[str, Any]:
    """Extract Location_Name and ExtendedData attrs from a Placemark."""
    attrs: dict[str, Any] = {}
    name = _get_text(pm, "name", ns)
    if name:
        attrs["Location_Name"] = name

    description = _get_text(pm, "description", ns)
    if description:
        attrs["Description"] = description

    ext = _find_one(pm, "ExtendedData", ns)
    if ext is not None:
        for data in _find_all(ext, "Data", ns):
            k = data.get("name")
            v = _get_text(data, "value", ns)
            if k:
                attrs[k] = v
        for sd in _find_all(ext, "SimpleData", ns):
            k = sd.get("name")
            if k and sd.text:
                attrs[k] = sd.text.strip()
    return attrs
