# SPDX-License-Identifier: Apache-2.0

"""app.ingest.geometry_build — the single owner of the AOI geometry formula.

Pure module: no I/O, no config object, no FastAPI import, no network. Every caller
(ingest contract, REST readback endpoint, CLI) consumes THIS module; nobody re-derives
a radius. The geometry contract lives in a pure module reachable from CLI and REST alike;
the UI is a caller, never the owner.

The contract is:

    Input                     | No buffer            | With buffer b
    --------------------------|----------------------|------------------------------
    Polygon                   | the polygon as-is    | annulus/collar: poly.buffer(b) - poly
    Point + area (ha)         | solid circle r=sqrt(A/pi) | annulus: buffer(r+b) - buffer(r)
    Point + radius (km)       | solid circle r=km*1000    | annulus: buffer(r+b) - buffer(r)
    Point, no size            | invalid - must prompt     | invalid

Rules: (i) size from a column OR one manual value applied to all point
rows - never inferred from a column name; (ii) buffer is opt-in and independent of the
size source; (iii) the ring EXCLUDES the AOI - that separation is the entire point;
(iv) the derived radius and the resulting ring extent are surfaced as a readback;
(v) applies to polygons as well as points; (vi) all buffering in a local metric CRS,
unprojected back to EPSG:4326.

Two behaviours point in OPPOSITE directions on purpose and both ship:
  * unbuffered  => SOLID disc (no pinhole, no interior ring),
  * buffered    => ANNULUS that EXCLUDES the AOI (do not "fix" the donut away).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

import pyproj
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform as _shapely_transform

# This module keeps CONVERSION SEMANTICS ONLY (it stays pure: no config import). The
# *offered* unit domain has a single owner, `IngestConfig.aoi_units`, enforced at the
# contract/API layer; `tests/ingest/test_aoi_units_conformance.py` fails loudly if the two
# ever diverge.
_WGS84 = pyproj.CRS("EPSG:4326")
_WEB_MERCATOR = pyproj.CRS("EPSG:3857")

# UTM is only defined for |lat| <= 84; beyond that we fall back to 3857.
_UTM_LAT_LIMIT = 84.0


class GeometryBuildError(Exception):
    """Base for every geometry-production failure raised by this module."""


class SizeUnitError(GeometryBuildError):
    """A size/buffer unit is missing or outside the explicit selector's domain.

    There is NO default unit anywhere in the stack. A bare `0.002` read as metres is
    2 mm; read as kilometres it is 2 m. Defaulting the unit is exactly how that bug is
    re-introduced, so the unit is REQUIRED and its absence is an error, not a fallback.
    """


class SizeValueError(GeometryBuildError):
    """A size/buffer value is non-numeric or non-positive."""


class PointWithoutSizeError(GeometryBuildError):
    """A Point was supplied with no size — the "must prompt" row of the contract."""


@dataclass(frozen=True)
class SizingSpec:
    """The per-upload sizing option object.

    `size_column` is an EXACT, case-sensitive header match. NO fuzzy matching, NO
    content sniffing, NO synonym table: fuzzy resolution has exactly one owner
    (`app.ingest.validators.resolve_csv_columns`), and a second resolver here would
    duplicate it.
    """

    size_source: Literal["none", "manual", "column"] = "none"
    size_value: float | None = None
    size_column: str | None = None
    size_unit: str | None = None
    buffer_enabled: bool = False
    buffer_value: float | None = None
    buffer_unit: str | None = None

    def to_dict(self) -> dict:
        return {
            "size_source": self.size_source,
            "size_value": self.size_value,
            "size_column": self.size_column,
            "size_unit": self.size_unit,
            "buffer_enabled": self.buffer_enabled,
            "buffer_value": self.buffer_value,
            "buffer_unit": self.buffer_unit,
        }

    @classmethod
    def from_dict(cls, data: dict | None) -> "SizingSpec":
        if not data:
            return cls()
        return cls(
            size_source=data.get("size_source") or "none",
            size_value=data.get("size_value"),
            size_column=data.get("size_column"),
            size_unit=data.get("size_unit"),
            buffer_enabled=bool(data.get("buffer_enabled", False)),
            buffer_value=data.get("buffer_value"),
            buffer_unit=data.get("buffer_unit"),
        )

    @property
    def active(self) -> bool:
        """True when this spec asks for any geometry production at all."""
        return self.size_source != "none" or self.buffer_enabled


def coerce_size_value(value) -> float:
    """Coerce a source value (often a STRING in the corpus geojson) to a float.

    `None`, `""`, whitespace, non-numeric text, NaN/inf and values <= 0 are all
    SizeValueError — never a crash and never a silent zero.
    """
    if value is None:
        raise SizeValueError("size value is missing")
    if isinstance(value, str):
        value = value.strip()
        if not value:
            raise SizeValueError("size value is empty")
    try:
        out = float(value)
    except (TypeError, ValueError):
        raise SizeValueError(f"size value {value!r} is not a number") from None
    if math.isnan(out) or math.isinf(out):
        raise SizeValueError(f"size value {value!r} is not finite")
    if out <= 0:
        raise SizeValueError(f"size value {out} must be greater than zero")
    return out


def radius_m_from_size(value: float, unit: str) -> float:
    """Derive a radius in METRES from an explicit (value, unit) pair.

    ha -> sqrt(value * 10_000 / pi)   (a hectare is 10 000 m^2; A = pi r^2)
    km -> value * 1000

    FAIL-CLOSED EXPLICIT DISPATCH: every accepted unit has its own
    named branch and anything else — `"m"` included — RAISES. There is no trailing
    "otherwise treat it as metres" arm, because that arm is exactly how a value gets
    silently misread by 1000x. There is likewise NO DEFAULT unit: absence raises too.
    """
    if unit is None or not str(unit).strip():
        raise SizeUnitError("a size unit is required; there is no default unit")
    unit = str(unit).strip()
    if unit == "ha":
        return math.sqrt(coerce_size_value(value) * 10_000.0 / math.pi)
    if unit == "km":
        return coerce_size_value(value) * 1000.0
    raise SizeUnitError(f"unknown size unit {unit!r}; expected one of ['ha', 'km']")


def buffer_m_from_size(value: float, unit: str) -> float:
    """Derive a buffer distance in METRES from an explicit (value, unit) pair.

    m  -> value
    km -> value * 1000   (legacy persisted rows still carry km)

    Fail-closed explicit dispatch: each accepted unit has its own arm and unknown units
    raise. There is deliberately no trailing fallback arm.
    """
    if unit is None or not str(unit).strip():
        raise SizeUnitError("a buffer unit is required; there is no default unit")
    unit = str(unit).strip()
    if unit == "m":
        return coerce_size_value(value)
    if unit == "km":
        return coerce_size_value(value) * 1000.0
    raise SizeUnitError(f"unknown buffer unit {unit!r}; expected one of ['m', 'km']")


def area_ha_from_radius_m(radius_m: float) -> float:
    """Inverse of the `ha` branch — used by the readback, never by the builder."""
    return math.pi * radius_m * radius_m / 10_000.0


def utm_epsg(lon: float, lat: float) -> int | None:
    """EPSG code of the UTM zone containing (lon, lat), or None outside UTM validity."""
    if abs(lat) > _UTM_LAT_LIMIT:
        return None
    zone = int(math.floor((lon + 180.0) / 6.0)) + 1
    # Normalize the antimeridian edge (lon == 180 would give zone 61).
    zone = ((zone - 1) % 60) + 1
    return (32600 if lat >= 0 else 32700) + zone


def local_metric_crs(lon: float, lat: float) -> pyproj.CRS:
    """A local METRIC CRS for buffering near (lon, lat).

    Buffering in degrees (EPSG:4326) is wrong everywhere except by accident: at 60°N a
    degree of longitude is half a degree of latitude, so a "circle" comes out ~50 % off
    in area. UTM is metric and locally accurate; beyond |lat| > 84 UTM is undefined and
    we fall back to EPSG:3857.
    """
    epsg = utm_epsg(lon, lat)
    if epsg is None:
        return _WEB_MERCATOR
    return pyproj.CRS.from_epsg(epsg)


def _representative_lonlat(geom4326: BaseGeometry) -> tuple[float, float]:
    pt = geom4326.representative_point()
    return float(pt.x), float(pt.y)


def _transformers(geom4326: BaseGeometry):
    lon, lat = _representative_lonlat(geom4326)
    crs = local_metric_crs(lon, lat)
    fwd = pyproj.Transformer.from_crs(_WGS84, crs, always_xy=True).transform
    inv = pyproj.Transformer.from_crs(crs, _WGS84, always_xy=True).transform
    return fwd, inv


def build_aoi(
    geom4326: BaseGeometry,
    *,
    radius_m: float | None,
    buffer_m: float | None,
    quad_segs: int = 32,
) -> BaseGeometry:
    """Implement the module-docstring table exactly: project -> operate in metres -> unproject.

    point   + radius, no buffer  -> solid disc (NO interiors)
    point   + radius, buffer     -> disc(r+b).difference(disc(r))      (annulus)
    polygon + no buffer          -> geometry UNCHANGED (identity, no reprojection)
    polygon + buffer             -> poly.buffer(b).difference(poly)    (collar)
    point   + radius_m is None   -> PointWithoutSizeError
    """
    if geom4326 is None or geom4326.is_empty:
        raise GeometryBuildError("cannot build an AOI from an empty geometry")

    is_point = geom4326.geom_type in ("Point", "MultiPoint")
    has_buffer = buffer_m is not None and buffer_m > 0

    if is_point and (radius_m is None or radius_m <= 0):
        raise PointWithoutSizeError(
            "a point location needs a size (area or radius) before it can become an AOI"
        )

    # IDENTITY PATH: a polygon with no buffer is returned byte-identically. No
    # projection round-trip, so no float drift can leak into an existing list.
    if not is_point and not has_buffer:
        return geom4326

    fwd, inv = _transformers(geom4326)
    projected = _shapely_transform(fwd, geom4326)

    if is_point:
        inner = projected.buffer(radius_m, quad_segs=quad_segs)
        if not has_buffer:
            # UNBUFFERED => SOLID DISC. No pinhole, no eps, no always-annulus.
            out = inner
        else:
            outer = projected.buffer(radius_m + buffer_m, quad_segs=quad_segs)
            out = outer.difference(inner)
    else:
        outer = projected.buffer(buffer_m, quad_segs=quad_segs)
        # THE RING EXCLUDES THE AOI — that separation is the entire point.
        out = outer.difference(projected)

    return _shapely_transform(inv, out)


def derive_readback(
    size_value=None,
    size_unit: str | None = None,
    buffer_value=None,
    buffer_unit: str | None = None,
) -> dict:
    """THE ONE readback owner. The API and the UI both consume this; neither re-derives.

    Returns {radius_m, area_ha, ring_inner_m, ring_outer_m, ring_area_ha}. Ring keys are
    None when no buffer was supplied. Raises SizeUnitError / SizeValueError so a missing
    unit is a refusal at every layer, not a silently defaulted number.
    """
    radius_m = None
    area_ha = None
    if size_value is not None and str(size_value).strip() != "":
        radius_m = radius_m_from_size(size_value, size_unit)
        area_ha = area_ha_from_radius_m(radius_m)

    ring_inner_m = ring_outer_m = ring_area_ha = None
    if buffer_value is not None and str(buffer_value).strip() != "":
        buffer_m = buffer_m_from_size(buffer_value, buffer_unit)
        inner = radius_m if radius_m is not None else 0.0
        ring_inner_m = inner
        ring_outer_m = inner + buffer_m
        ring_area_ha = area_ha_from_radius_m(ring_outer_m) - area_ha_from_radius_m(inner)

    return {
        "radius_m": radius_m,
        "area_ha": area_ha,
        "ring_inner_m": ring_inner_m,
        "ring_outer_m": ring_outer_m,
        "ring_area_ha": ring_area_ha,
    }
