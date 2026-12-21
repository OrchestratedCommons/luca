# SPDX-License-Identifier: Apache-2.0
# Adapted from post2020.py in World Resources Institute's GNW Self-Hosted
# Monitoring scripts (https://github.com/wri/gnw-self-hosted-monitoring),
# licensed under Apache-2.0. Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""app.core.engine: per-location analysis compute, adapted from post2020.py (WRI GNW Self-Hosted Monitoring).

Adapts the clip and process functions of post2020.py. Additions:
  1. per-year post-2020 loss — sbtn/jrc × loss_year_min..max
  2. per-location try/except -> status/error row (the run never halts)
  3. per-location wall_time_s recorded
  4. alerts computed alongside post2020 (confidence >= 3: high and highest)
Invariants preserved: baseline mask '> 0' (NaN-safe multiplicative), ha = m²/10000 round(4),
tcl_year > 20 for post-2020 loss, drivers band_data == 1..7.
"""
from __future__ import annotations

import logging
import math
import time
import warnings
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date

import numpy as np
import shapely
import xarray as xr
from rioxarray.exceptions import NoDataInBounds
from shapely import STRtree
from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
    box,
    shape,
)
from shapely.ops import polygonize_full, unary_union
from shapely.validation import explain_validity

from app.config import resolve_alerts_window
from app.config_analysis import AnalysisConfig
from app.core.models import AlertsDayBin, AlertsResult, EfLossYearBin, EfResult, Post2020Result
from app.results.alerts_dates import ALERTS_EPOCH
from app.results.area_check import is_not_reconciled, warn_pct
from app.results.drivers import DRIVER_KEYS

_LOG = logging.getLogger(__name__)

_ALERTS_EPOCH = ALERTS_EPOCH   # alias; the one definition (the post2020.py day-count origin) is in alerts_dates


class UnsupportedGeometryError(ValueError):
    """The old zero-area refusal; no raiser now. The reader classifies a stored message by its text,
    not by this class: an old `UnsupportedGeometryError:` row reads as the neutral LEGACY_UNCODED
    (9002) unless the startup migration can read the row's own geometry and rewrite it to the true
    point/line geometry code."""


class LossLayerMissingError(Exception):
    """The tree cover loss layer used for emissions has no data over this location.

    ghg.py stops its run here; LUC Analytics writes this location's error row (2003) and continues with
    the next one. A pixel inside the layer that is 0 is valid data (no loss), not a missing layer.
    """


class PlotTooSmallError(NoDataInBounds):
    """The location is smaller than one pixel of the data, so no pixel centre lies inside it.

    The pixel-area layer covers 80N to 60S and is dense inside that extent: no data from it over a
    plot inside the extent means the plot is too small, not that the datasets lack coverage. A plot
    wholly outside the extent has no coverage at all (2002), not a too-small error. It subclasses
    NoDataInBounds so every existing handler still catches it; the type is what selects the stable
    error code 1013 instead of 2002.
    """


class GeometryProblemError(ValueError):
    """One location with several geometry problems, in order: the row reports every code it carries.

    The message leads with the bracketed code list (`[A,B] `) and then gives each code's explanation,
    joined by `; `. A message without the bracket list still classifies through the legacy
    `GeometryProblemError` -> GEOMETRY_INVALID mapping; the list is what newer readers show.
    """

    def __init__(self, codes: list[str]) -> None:
        from app.results.queries import ERROR_CODE_EXPLANATION_MAP

        self.codes = [str(code).strip().upper() for code in codes if str(code).strip()]
        explanations = "; ".join(
            ERROR_CODE_EXPLANATION_MAP.get(code) or code for code in self.codes
        )
        super().__init__(f"[{','.join(self.codes)}] {explanations}")


_POINT_KINDS = (Point, MultiPoint)
_LINE_KINDS = (LineString, MultiLineString)

_PROBLEM_ORDER = (
    "GEOMETRY_SELF_INTERSECTION",
    "GEOMETRY_PINCHED",
    "GEOMETRY_SPIKE",
    "GEOMETRY_PARTS_SHARE_EDGE",
    "GEOMETRY_PARTS_OVERLAP",
    "GEOMETRY_HOLE_CROSSING",
    "GEOMETRY_HOLE_OUTSIDE",
    "GEOMETRY_HOLES_SPLIT",
)

_EMPTY_REGION = Polygon()


def _xy_extent(xy: np.ndarray) -> float:
    """The ring's size in XY units; tolerances and STRtree distance are measured in those units."""
    return max(1.0, float(np.ptp(xy, axis=0).max())) if len(xy) else 1.0


def _cover(line, xy) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Noded pieces of the ring, how many ring segments cover each (count) and the net by direction (net)."""
    pieces = np.asarray(shapely.get_parts(shapely.node(line)))
    starts = shapely.get_coordinates(shapely.get_point(pieces, 0))
    ends = shapely.get_coordinates(shapely.get_point(pieces, 1))
    midpoints = shapely.points((starts + ends) / 2)   # first segment's midpoint: never a vertex
    segments = shapely.linestrings(np.stack([xy[:-1], xy[1:]], axis=1))
    hit, seg = STRtree(segments).query(
        midpoints, predicate="dwithin", distance=1e-9 * _xy_extent(xy)
    )
    sign = np.sign(np.einsum("ij,ij->i", (ends - starts)[hit], (xy[1:] - xy[:-1])[seg]))
    count = np.bincount(hit, minlength=len(pieces))
    net = np.bincount(hit, weights=sign, minlength=len(pieces))
    return pieces, midpoints, count, net


def _odd_region(faces, drawn, spikes, eps) -> Polygon:
    """Even-odd region: the faces whose interior point the drawn ring encloses an odd number of times.

    A cut or dangle lies inside a face (it is not on the face's boundary), so the interior point of a
    face it touches is taken off it. The parity test is GEOS's point-in-area locator, one batched call.
    """
    fs = np.asarray(shapely.get_parts(faces))
    if not len(fs):
        return _EMPTY_REGION
    probe = fs
    if not spikes.is_empty:
        touched = shapely.intersects(fs, spikes)
        if touched.any():
            probe = fs.copy()
            probe[touched] = shapely.difference(fs[touched], shapely.buffer(spikes, eps))
    points = shapely.get_coordinates(shapely.point_on_surface(probe))
    inside = shapely.contains_xy(drawn, points[:, 0], points[:, 1])
    return shapely.coverage_union_all(fs[inside]) if inside.any() else _EMPTY_REGION


def _ring_analysis(coords) -> tuple[set[str], Polygon]:
    """The outline problems of one ring and the area it encloses as drawn (its even-odd region).

    A simple ring has none and is its own polygon. Otherwise GEOS nodes the ring into its faces. A
    dangling or cut edge is a spike. Drawn area D is the ring's polygon area; even-odd region E is the
    area covered an odd number of times. A crossing winds some area twice or with the opposite sign,
    so D and E differ in area or centroid; without a crossing the ring only touches itself.
    """
    line = LineString(coords)
    if line.is_simple:                                        # GEOS: no self-contact at all
        return set(), Polygon(coords)
    found: set[str] = set()
    xy = np.asarray(line.coords, dtype="float64")[:, :2]
    whole = unary_union(line)
    faces, cuts, dangles, _ = polygonize_full(whole)
    spikes = unary_union([cuts, dangles])
    if not spikes.is_empty:
        found.add("GEOMETRY_SPIKE")                            # an edge with no area on either side
    drawn = Polygon(coords)                                   # GEOS area and centroid weight each point by its winding
    eps = 1e-9 * _xy_extent(xy)
    region = _odd_region(faces, drawn, spikes, eps)
    pieces, midpoints, count, net = _cover(line, xy)
    same = not (np.abs(net) >= 2).any() and math.isclose(
        abs(drawn.area), region.area, rel_tol=1e-9, abs_tol=1e-12
    )
    if same and region.area > 0:                              # second, independent witness: the centroid
        drawn_centroid, region_centroid = drawn.centroid, region.centroid
        tolerance = 1e-9 * max(1.0, *(abs(v) for v in region.bounds))
        same = (
            abs(drawn_centroid.x - region_centroid.x) <= tolerance
            and abs(drawn_centroid.y - region_centroid.y) <= tolerance
        )
    if not same:
        found.add("GEOMETRY_SELF_INTERSECTION")               # some area wound twice or with the opposite sign
        return found, region
    clean = whole.difference(spikes) if not spikes.is_empty else whole
    parts = shapely.get_parts(shapely.node(clean))
    ends = shapely.get_coordinates(
        np.concatenate([shapely.get_point(parts, 0), shapely.get_point(parts, -1)])
    )
    on_spike = shapely.dwithin(midpoints, spikes, eps) if not spikes.is_empty else np.zeros(len(midpoints), bool)
    if (len(ends) and np.unique(ends, axis=0, return_counts=True)[1].max() >= 3) or (
        count[~on_spike] >= 2
    ).any():
        found.add("GEOMETRY_PINCHED")                         # the outline meets itself at a point or along an edge
    if not found:
        # A non-simple ring is never accepted: even if every test above misses, it touches itself.
        found.add("GEOMETRY_PINCHED")
    return found, region


def _ring_problems(coords) -> set[str]:
    """The outline problems of one ring: a crossing, a pinch, or a zero-width spike."""
    return _ring_analysis(coords)[0]


def ring_region(coords) -> Polygon:
    """The area a ring encloses as drawn: its polygon if simple, else its even-odd region."""
    return _ring_analysis(coords)[1]


def geometry_problems(geom) -> list[str]:
    """The geometry input problems this shape carries, as registry codes, in number order.

    A point (or a collection whose leaves are only points) has no size -> 1002. A line, or a
    collection of lines and points -> 1004. An empty shape -> 1001. An invalid polygon or
    multipolygon is checked ring by ring: a crossing -> 1005, a self-contact (a point or an edge)
    -> 1006, a zero-width spike -> 1007; a ring with too few points or an invalid coordinate ->
    1001. A multipolygon's parts are also checked: sharing an edge -> 1008, overlapping -> 1009.
    A hole that crosses or runs along the shell, or overlaps or shares an edge with another hole ->
    1010; a hole outside the shell or inside another hole -> 1011; holes that cut the shape apart
    (GEOS "Interior is disconnected", when nothing else was found) -> 1012. A collection holding a
    polygon is checked by that same polygon path over all its polygon leaves; point and line leaves
    beside a polygon are ignored.
    """
    if geom is None or geom.is_empty:
        return ["GEOMETRY_INVALID"]
    if isinstance(geom, _POINT_KINDS):
        return ["POINT_SIZE_REQUIRED"]
    if isinstance(geom, _LINE_KINDS):
        return ["GEOMETRY_NOT_AREA"]
    if isinstance(geom, (Polygon, MultiPolygon)):
        if geom.is_valid:
            return []
        why = explain_validity(geom)
        if why.startswith(("Too few points", "Invalid Coordinate")):
            return ["GEOMETRY_INVALID"]
        polygons = [geom] if isinstance(geom, Polygon) else list(geom.geoms)
        found: set[str] = set()
        part_regions: list = []
        for polygon in polygons:
            rings = [_ring_analysis(ring.coords) for ring in [polygon.exterior, *polygon.interiors]]
            for codes, _region in rings:
                found |= codes
            shell = rings[0][1]
            holes = [region for _codes, region in rings[1:]]
            for hole in holes:
                if hole.is_empty or shell.is_empty:
                    continue
                inside = hole.intersection(shell).area
                if inside == 0 and not hole.within(shell):
                    found.add("GEOMETRY_HOLE_OUTSIDE")            # wholly outside the outline
                elif not math.isclose(inside, hole.area, rel_tol=1e-9, abs_tol=1e-12) or (
                    hole.boundary.intersection(shell.boundary).length > 0
                ):
                    found.add("GEOMETRY_HOLE_CROSSING")           # crosses, runs along, or overflows the outline
            good = [hole for hole in holes if not hole.is_empty]
            if len(good) > 1:
                candidates = STRtree(good).query(good, predicate="intersects")
                for i, j in zip(*candidates):
                    if i >= j:
                        continue
                    first, second = good[i], good[j]
                    if first.within(second) or second.within(first):
                        found.add("GEOMETRY_HOLE_OUTSIDE")        # a hole inside another hole
                        continue
                    overlap = first.intersection(second)
                    if overlap.area > 0 or overlap.length > 0:
                        found.add("GEOMETRY_HOLE_CROSSING")       # holes overlap or share an edge
            part_regions.append(shell.difference(unary_union(good)) if good else shell)
        if len(part_regions) > 1:
            candidates = STRtree(part_regions).query(part_regions, predicate="intersects")
            for i, j in zip(*candidates):
                if i >= j:
                    continue
                first, second = part_regions[i], part_regions[j]
                if first.is_empty or second.is_empty:
                    continue
                overlap = first.intersection(second)
                if overlap.area > 0:
                    found.add("GEOMETRY_PARTS_OVERLAP")
                elif overlap.length > 0:
                    found.add("GEOMETRY_PARTS_SHARE_EDGE")
        if not found and why.startswith("Interior is disconnected"):
            found.add("GEOMETRY_HOLES_SPLIT")                     # the one GEOS-label rule
        return [code for code in _PROBLEM_ORDER if code in found]
    if isinstance(geom, GeometryCollection):
        leaves: list = []

        def _collect(node) -> None:
            if isinstance(node, GeometryCollection):
                for part in node.geoms:
                    _collect(part)
            else:
                leaves.append(node)

        _collect(geom)
        polygon_parts: list = []
        for leaf in leaves:
            if isinstance(leaf, Polygon):
                polygon_parts.append(leaf)
            elif isinstance(leaf, MultiPolygon):
                polygon_parts.extend(leaf.geoms)
        if polygon_parts:
            return geometry_problems(MultiPolygon(polygon_parts))
        if leaves and all(isinstance(part, _POINT_KINDS) for part in leaves):
            return ["POINT_SIZE_REQUIRED"]
        if leaves and all(
            isinstance(part, _POINT_KINDS + _LINE_KINDS) for part in leaves
        ) and any(isinstance(part, _LINE_KINDS) for part in leaves):
            return ["GEOMETRY_NOT_AREA"]
    return []


def _require_area(geom) -> None:
    """Refuse a point or line: no number is produced for a zero-area location (owner ruling, departure D4).

    The check runs at every analysis entry, before any clipping, so a point or line never reaches the
    nearest-cell path and never reports a one-pixel area as if it were the location's size. A shape the
    classifier has no code for but that has no usable area is the 1001 backstop, so no zero-area shape
    reaches the clip path.
    """
    codes = geometry_problems(geom)
    if codes:
        raise GeometryProblemError(codes)
    if geom.is_empty or geom.area <= 0:
        raise GeometryProblemError(["GEOMETRY_INVALID"])


def _format_error_message(exc: Exception) -> str:
    prefix = f"{type(exc).__name__}: "
    try:
        detail = str(exc)
    except Exception:  # noqa: BLE001 - never let error rendering violate never-halt
        detail = "<unrenderable detail>"
    return f"{prefix}{detail}"


@dataclass
class _Post2020Acc:
    loss_year_min: int
    loss_year_max: int
    total_area_m2: float = 0.0
    sbtn_area_m2: float = 0.0
    jrc_area_m2: float = 0.0
    sbtn_loss_m2: float = 0.0
    jrc_loss_m2: float = 0.0
    sbtn_by_year_m2: dict = field(default_factory=lambda: defaultdict(float))
    jrc_by_year_m2: dict = field(default_factory=lambda: defaultdict(float))
    driver_area_m2: dict = field(default_factory=lambda: defaultdict(float))


@dataclass
class _AlertsAcc:
    total_area_m2: float = 0.0
    alert_area_m2: float = 0.0
    sbtn_alert_m2: float = 0.0
    jrc_alert_m2: float = 0.0


@dataclass
class _BinsAcc:
    start_day: int
    end_day: int
    n: int
    a_al: "np.ndarray"
    a_sb: "np.ndarray"
    a_jr: "np.ndarray"

    @classmethod
    def make(cls, start_day: int, end_day: int) -> "_BinsAcc":
        n = end_day - start_day + 1
        return cls(start_day, end_day, n,
                   np.zeros(n, float), np.zeros(n, float), np.zeros(n, float))


@dataclass
class _EfAcc:
    """Exact sums across tiles: all-AOI pixel area m2, and per gas and target year the non-overlapping float
    partials of sum(emissions x pixel area x weight). The partials are carried, never the pixels, so the final
    `math.fsum` is the correctly rounded exact sum for any tiling or order. The per-loss-year e_m2 sums are kept
    for the bins view."""
    area_parts: list = field(default_factory=list)
    tcl_covered: bool = False
    e_m2: dict = field(default_factory=lambda: {g: defaultdict(float) for g in _EF_GAS_KEYS})
    t_parts: dict = field(default_factory=lambda: {g: defaultdict(list) for g in _EF_GAS_KEYS})


_EF_GAS_KEYS = {"co2": "emis_co2_zarr", "ch4": "emis_ch4_zarr", "n2o": "emis_n2o_zarr"}
_EF_TCL_KEY = "filtered_tcl_zarr"


def process_features(
    features,
    datasets,
    cfg,
    window: dict | None = None,
    *,
    progress_cb=None,
    should_halt=None,
) -> tuple[list[Post2020Result], list[AlertsResult], list[AlertsDayBin]]:
    """Iterate features; per-location try/except -> (Post2020Result, AlertsResult, AlertsDayBin) per
    feature. Never raises for a single bad geometry. Returns three aligned/flat lists."""
    post_rows, alert_rows, alert_bins = [], [], []
    total = len(features)
    for i, feat in enumerate(features, start=1):
        if should_halt is not None and should_halt():
            break
        t0 = time.perf_counter()
        try:
            geom = shape(feat.geometry)                 # raises on invalid ring
            _require_area(geom)
            clips = _clip_all(datasets, geom, location_id=feat.location_id)
            p = _compute_post2020(feat, clips, cfg)
            a = _compute_alerts(feat, clips, cfg, window)
            # compute day-bins if we have alerts data and window bounds
            win = window if window is not None else resolve_alerts_window(cfg.analysis)
            start_day, end_day = _window_day_bounds(win)
            bins = _compute_alert_bins(feat, clips, start_day, end_day)
            alert_bins.extend(bins)
        except Exception as e:                           # noqa: BLE001 — invariant: never halt
            msg = _format_error_message(e)
            p = Post2020Result(location_id=feat.location_id, name=feat.name,
                               status="error", error=msg, geometry_geojson=feat.geometry)
            a = AlertsResult(location_id=feat.location_id, name=feat.name,
                             status="error", error=msg)
        wt = round(time.perf_counter() - t0, 4)
        p.wall_time_s = wt
        a.wall_time_s = wt
        post_rows.append(p)
        alert_rows.append(a)
        if progress_cb is not None:
            try:
                progress_cb(i, total)
            except Exception:  # noqa: BLE001
                _LOG.debug("progress callback failed", exc_info=True)
    return post_rows, alert_rows, alert_bins


def process_features_tiled(
    features,
    datasets,
    cfg,
    window: dict | None = None,
    tile_size_deg: float = 0.5,
    *,
    progress_cb=None,
    should_halt=None,
) -> tuple[list[Post2020Result], list[AlertsResult], list[AlertsDayBin]]:
    """Spatial-tiling engine mode. Numerically identical to process_features; bounds peak-RSS
    by processing each polygon in a non-overlapping grid of tile_size_deg tiles, accumulating
    RAW m² sums / bincount arrays across tiles (single round at finalize)."""
    if tile_size_deg <= 0:
        raise ValueError(f"tile_size_deg must be > 0, got {tile_size_deg}")

    post_rows, alert_rows, alert_bins = [], [], []
    total = len(features)
    for i, feat in enumerate(features, start=1):
        if should_halt is not None and should_halt():
            break
        t0 = time.perf_counter()
        try:
            geom = shape(feat.geometry)
            _require_area(geom)
            win = window if window is not None else resolve_alerts_window(cfg.analysis)
            start_day, end_day = _window_day_bounds(win)

            p_acc = _Post2020Acc(cfg.analysis.loss_year_min, cfg.analysis.loss_year_max)
            a_acc = _AlertsAcc()
            b_acc = _BinsAcc.make(start_day, end_day)
            saw_data_tile = False
            every_tile_too_small = True

            for tile_geom, tile_bounds, is_last_x, is_last_y in _tile_geoms(
                geom, tile_size_deg, with_bounds=True
            ):
                try:
                    clips = _clip_all(
                        datasets,
                        tile_geom,
                        half_open_bounds=tile_bounds,
                        include_max_x=is_last_x,
                        include_max_y=is_last_y,
                        location_id=feat.location_id,
                        owner_geom=geom,
                    )
                except PlotTooSmallError:
                    continue
                except NoDataInBounds:
                    every_tile_too_small = False
                    continue
                saw_data_tile = True
                every_tile_too_small = False
                _accumulate_post2020(p_acc, clips)
                _accumulate_alerts(a_acc, clips, start_day, end_day, 3)
                _accumulate_alert_bins(b_acc, clips)
                del clips

            if not saw_data_tile:
                if every_tile_too_small:
                    raise PlotTooSmallError(_PLOT_TOO_SMALL_MESSAGE)
                raise NoDataInBounds("No data found in bounds.")

            p = _finalize_post2020(p_acc, feat, cfg)
            a = _finalize_alerts(a_acc, feat, win, cfg)
            alert_bins.extend(_finalize_alert_bins(b_acc, feat))
        except Exception as e:                           # noqa: BLE001 — invariant: never halt
            msg = _format_error_message(e)
            p = Post2020Result(location_id=feat.location_id, name=feat.name,
                               status="error", error=msg, geometry_geojson=feat.geometry)
            a = AlertsResult(location_id=feat.location_id, name=feat.name,
                             status="error", error=msg)

        wt = round(time.perf_counter() - t0, 4)
        p.wall_time_s = wt
        a.wall_time_s = wt
        post_rows.append(p)
        alert_rows.append(a)
        if progress_cb is not None:
            try:
                progress_cb(i, total)
            except Exception:  # noqa: BLE001
                _LOG.debug("progress callback failed", exc_info=True)
    return post_rows, alert_rows, alert_bins


def _is_degenerate_bounds(bounds: tuple[float, float, float, float]) -> bool:
    """True when an AOI bbox has zero extent in x or y — i.e. the 1x1 nearest-cell path.

    ONE predicate, two consumers: `_clip` branches on it, `_clip_all` logs on it.
    Keeping it single-sourced means the flag can never drift out of step with the branch it
    is flagging.
    """
    return bounds[0] == bounds[2] or bounds[1] == bounds[3]


def _warn_degenerate_aoi(geom, *, location_id=None) -> None:
    """The 1x1 nearest-cell sampling path must NEVER be silent.

    A zero-area AOI is measured as a SINGLE nearest cell (~0.01 ha at 10 m), so any POINT
    that reaches analysis unsized (geometry build skipped, disabled, or errored per-record)
    reports an area that is "far off" the requested size BY CONSTRUCTION. Emitting a wrong
    number with no signal would be a trust failure, so this logs a warning. Logged once per location (from `_clip_all`), not once per dataset.
    """
    _LOG.warning(
        "degenerate_aoi_single_cell_sample location_id=%s bounds=%r — a zero-area "
        "(point/line) AOI is being measured as ONE nearest raster cell; the reported area "
        "is a single-pixel sample, NOT the requested size",
        location_id, tuple(geom.bounds),
    )


def _padded_span(coords, lo: float, hi: float) -> slice:
    """Index slice of the 1-D coords within [lo, hi] (either order), padded one cell each side."""
    idx = np.flatnonzero((coords >= lo) & (coords <= hi))
    if idx.size == 0:
        raise NoDataInBounds("No data found in bounds.")
    return slice(max(int(idx[0]) - 1, 0), int(idx[-1]) + 2)


def _padded_islice(coords, lo: float, hi: float) -> slice:
    """Index slice covering [lo, hi] within coords, padded one pixel each side (either orientation)."""
    values = np.asarray(coords, dtype=float)
    if values.size == 0:
        raise NoDataInBounds("No data found in bounds.")
    xlo, xhi = (float(lo), float(hi)) if lo <= hi else (float(hi), float(lo))
    idx = np.flatnonzero((values >= xlo) & (values <= xhi))
    if idx.size == 0:
        mid = (xlo + xhi) / 2.0
        idx = np.array([int(np.argmin(np.abs(values - mid)))])
    return slice(max(int(idx[0]) - 1, 0), min(int(idx[-1]) + 2, values.size))


def _needs_conversion(ds) -> bool:
    from app.core import gridcells

    crs = gridcells.declared_crs(ds)
    return crs is not None and not gridcells.is_epsg4326(crs)


def _padded_like(like):
    """The target grid padded one pixel on every side (keeps the exact lattice step)."""
    from app import tier_contract as tc
    from app.core import gridcells

    x = np.asarray(like.x.values, dtype=float)
    y = np.asarray(like.y.values, dtype=float)
    pitch = float(tc.LATTICE_PITCH_DEG)
    col_pos = (x + 180.0) / pitch - 0.5
    row_pos = (90.0 - y) / pitch - 0.5
    if (
        np.allclose(col_pos, np.round(col_pos), atol=1e-4)
        and np.allclose(row_pos, np.round(row_pos), atol=1e-4)
    ):
        cols = np.round(col_pos).astype(np.int64)
        rows = np.round(row_pos).astype(np.int64)
        x_new = -180.0 + (np.arange(int(cols.min()) - 1, int(cols.max()) + 2) + 0.5) * pitch
        y_new = 90.0 - (np.arange(int(rows.min()) - 1, int(rows.max()) + 2) + 0.5) * pitch
        if x.size > 1 and x[0] > x[-1]:
            x_new = x_new[::-1]
        if y.size > 1 and y[0] < y[-1]:
            y_new = y_new[::-1]
    else:
        dx = float(x[1] - x[0]) if x.size > 1 else pitch
        dy = float(y[1] - y[0]) if y.size > 1 else -pitch
        x_new = np.concatenate([[x[0] - dx], x, [x[-1] + dx]]) if x.size > 1 else np.array(
            [x[0] - abs(dx), x[0], x[0] + abs(dx)]
        )
        y_new = np.concatenate([[y[0] - dy], y, [y[-1] + dy]]) if y.size > 1 else np.array(
            [y[0] - dy, y[0], y[0] + dy]
        )
    data = np.zeros((y_new.size, x_new.size), dtype=np.float32)
    out = xr.DataArray(data, dims=("y", "x"), coords={"y": y_new, "x": x_new}, name="like")
    crs = gridcells.declared_crs(like)
    return out.rio.write_crs(crs, inplace=False) if crs is not None else out


def _convert_to_target(ds, source_crs, target_grid, bounds):
    from app.core import gridcells

    tx0, ty0, tx1, ty1 = gridcells.transform_bounds_to_crs(bounds, source_crs)
    sliced = ds.isel(
        x=_padded_islice(ds.x.values, tx0, tx1),
        y=_padded_islice(ds.y.values, ty0, ty1),
    )
    like = target_grid if target_grid is not None else gridcells.lattice_grid_for_bounds(*bounds)
    return gridcells.to_epsg4326(sliced, _padded_like(like))


def _clip(
    ds,
    geom,
    *,
    half_open_bounds: tuple[float, float, float, float] | None = None,
    include_max_x: bool = False,
    include_max_y: bool = False,
    owner_geom=None,
    target_grid=None,
):
    # owner_geom (half-open tiled mode): the ORIGINAL feature geometry. Pixel membership is decided by
    # rio.clip with it - the same call the untiled path makes - never by the tile-intersection polygon;
    # the tile's half-open box (`_apply_half_open_tile_ownership`) then decides which tile owns the pixel.
    b = geom.bounds  # (minx, miny, maxx, maxy)
    from app.core import gridcells

    source_crs = gridcells.declared_crs(ds)
    if source_crs is not None and not gridcells.is_epsg4326(source_crs):
        if _is_degenerate_bounds(b):
            sx, sy = gridcells.transform_point_to_crs(b[0], b[1], source_crs)
            xs = np.asarray(ds.x.values, dtype=float)
            ys = np.asarray(ds.y.values, dtype=float)
            xmin, xmax = (float(xs.min()), float(xs.max()))
            ymin, ymax = (float(ys.min()), float(ys.max()))
            if not (xmin <= sx <= xmax and ymin <= sy <= ymax):
                raise NoDataInBounds("No data found in bounds.")
            sliced = ds.isel(
                x=_padded_islice(xs, sx, sx),
                y=_padded_islice(ys, sy, sy),
            )
            like = (
                target_grid
                if target_grid is not None
                else gridcells.lattice_grid_for_bounds(b[0], b[1], b[0], b[1])
            )
            ds = gridcells.to_epsg4326(sliced, _padded_like(like))
        elif half_open_bounds is not None and owner_geom is not None:
            ob = owner_geom.bounds
            hx0, hy0, hx1, hy1 = half_open_bounds
            bounds = (max(ob[0], hx0), max(ob[1], hy0), min(ob[2], hx1), min(ob[3], hy1))
            ds = _convert_to_target(ds, source_crs, target_grid, bounds)
        else:
            ds = _convert_to_target(ds, source_crs, target_grid, b)

    # Point/line AOIs have zero area and can raise NoDataInBounds with rio.clip despite
    # lying on valid raster coordinates. Treat them as nearest-cell samples (1x1 window)
    # so per-location point uploads are first-class and deterministic.
    # NOTE: this branch is flagged at the `_clip_all` level — see
    # `_warn_degenerate_aoi`; the flag lives there so it fires once per location rather
    # than once per dataset.
    if _is_degenerate_bounds(b):
        x0, x1 = float(ds.x.values[0]), float(ds.x.values[-1])
        y0, y1 = float(ds.y.values[0]), float(ds.y.values[-1])
        xmin, xmax = (x0, x1) if x0 <= x1 else (x1, x0)
        ymin, ymax = (y0, y1) if y0 <= y1 else (y1, y0)
        if not (xmin <= b[0] <= xmax and ymin <= b[1] <= ymax):
            raise NoDataInBounds("No data found in bounds.")
        clipped = ds.sel(x=[b[0]], y=[b[1]], method="nearest")
        if "band" in clipped.dims:
            clipped = clipped.squeeze("band", drop=True)
        return clipped.load()

    if half_open_bounds is not None and owner_geom is not None:
        ob = owner_geom.bounds
        hx0, hy0, hx1, hy1 = half_open_bounds
        # Pixels whose centres lie in the owner bbox restricted to the tile box (edge centres included; the
        # mask drops them), padded by one pixel per side: rio.clip cannot clip a one-pixel-wide slice.
        sliced = ds.isel(
            x=_padded_span(ds.x.values, max(ob[0], hx0), min(ob[2], hx1)),
            y=_padded_span(ds.y.values, max(ob[1], hy0), min(ob[3], hy1)),
        )
        geom = owner_geom
    else:
        sliced = ds.sel(x=slice(b[0], b[2]), y=slice(b[3], b[1]))   # descending y (as in post2020.py)
    if "band" in sliced.dims:
        sliced = sliced.squeeze("band", drop=True)
    # Eagerly materialize the (small, bbox-cropped) clip so the oversized source chunk that
    # produced it is released before the next dataset is opened. This bounds peak memory:
    # the downstream multiplicative products in _sum_ha / _compute_alert_bins then operate on
    # small in-memory arrays instead of triggering concurrent full-physical-chunk reads across
    # all six datasets. Materialize-only => byte-identical values.
    clipped = sliced.rio.clip([geom]).load()
    if half_open_bounds is not None:
        clipped = _apply_half_open_tile_ownership(
            clipped,
            half_open_bounds,
            include_max_x=include_max_x,
            include_max_y=include_max_y,
        )
    return clipped


_PLOT_TOO_SMALL_MESSAGE = "Plot too small: no data pixel has its center inside the location."


def _overlaps_layer_extent(ds, bounds) -> bool:
    """True when an AOI bbox meets a layer's grid extent (cell centres plus half a cell each side)."""
    xs = np.asarray(ds.x.values, dtype=float)
    ys = np.asarray(ds.y.values, dtype=float)
    x_pad = abs(float(xs[1] - xs[0])) / 2.0 if xs.size > 1 else 0.0
    y_pad = abs(float(ys[1] - ys[0])) / 2.0 if ys.size > 1 else 0.0
    x_min, x_max = float(xs.min()) - x_pad, float(xs.max()) + x_pad
    y_min, y_max = float(ys.min()) - y_pad, float(ys.max()) + y_pad
    minx, miny, maxx, maxy = bounds
    return not (maxx < x_min or minx > x_max or maxy < y_min or miny > y_max)


def _clip_all(
    datasets,
    geom,
    *,
    half_open_bounds: tuple[float, float, float, float] | None = None,
    include_max_x: bool = False,
    include_max_y: bool = False,
    location_id=None,
    owner_geom=None,
):
    if _is_degenerate_bounds(geom.bounds):
        _warn_degenerate_aoi(geom, location_id=location_id)
    if half_open_bounds is None:
        kw = {}
    else:
        own = {} if owner_geom is None else {"owner_geom": owner_geom}
        kw = {
            "half_open_bounds": half_open_bounds,
            "include_max_x": include_max_x,
            "include_max_y": include_max_y,
            **own,
        }
    clipped = {}
    target_grid = None

    def _clip_one(key, ds):
        call_kw = dict(kw)
        if target_grid is not None and _needs_conversion(ds):
            call_kw["target_grid"] = target_grid
        return _clip(ds, geom, **call_kw)

    if "pixel_area_zarr" in datasets:
        ds = datasets["pixel_area_zarr"]
        try:
            clipped["pixel_area_zarr"] = _clip(ds, geom, **kw)
        except NoDataInBounds:
            # The pixel-area layer is dense inside its 80N-60S extent, so no data from it over an AOI
            # inside that extent means the AOI itself is smaller than one pixel. A plot wholly outside
            # the extent has no coverage (2002), not too small. Any OTHER layer's absent data stays
            # ordinary 2002.
            if _overlaps_layer_extent(ds, geom.bounds):
                raise PlotTooSmallError(_PLOT_TOO_SMALL_MESSAGE) from None
            raise
        target_grid = clipped["pixel_area_zarr"]
    for key, ds in datasets.items():
        if key == "pixel_area_zarr":
            continue
        try:
            clipped[key] = _clip_one(key, ds)
        except NoDataInBounds:
            if key == "pixel_area_zarr" and _overlaps_layer_extent(ds, geom.bounds):
                raise PlotTooSmallError(_PLOT_TOO_SMALL_MESSAGE) from None
            raise
    return clipped


def _apply_half_open_tile_ownership(
    clipped,
    bounds: tuple[float, float, float, float],
    *,
    include_max_x: bool = False,
    include_max_y: bool = False,
):
    """Deterministic pixel ownership in tiled mode.

    Shared/internal edges stay half-open ([min,max)) to guarantee single ownership.
    The global outer max boundary is inclusive (<=) on the last tile in each direction,
    so edge centroids on feature maxx/maxy are not dropped.
    """
    minx, miny, maxx, maxy = bounds
    x_keep = (clipped.x >= minx) & ((clipped.x <= maxx) if include_max_x else (clipped.x < maxx))
    y_keep = (clipped.y >= miny) & ((clipped.y <= maxy) if include_max_y else (clipped.y < maxy))
    # If ownership removes all pixels, this is a legitimate zero-contribution tile
    # (distinct from rio.clip NoDataInBounds: no source data in bounds). Return the
    # empty clip so accumulation contributes 0 and ownership mistakes surface via
    # baseline-vs-tiled identity checks instead of being silently skipped.
    return clipped.where(x_keep, drop=True).where(y_keep, drop=True)


def _sum_m2(masked) -> float:
    """Raw m² sum over (x,y) — NO /10000, NO round. Accumulate these across tiles.
    Identity: _sum_ha(m) == round(_sum_m2(m) / 10000.0, 4)."""
    return float(masked.sum(dim=("x", "y")).compute())


def _sum_ha(masked) -> float:
    return round(float(masked.sum(dim=("x", "y")).compute()) / 10000.0, 4)


_FSUM_MAX_PASSES = 40


def _exact_parts(values) -> list[float]:
    """Non-overlapping floats whose sum is exactly sum(values), via repeated `math.fsum` residuals.

    s1 = fsum(values); s2 = fsum(values, -s1); s3 = fsum(values, -s1, -s2); ... until the next residual is 0.
    `math.fsum(parts)` then returns the correctly rounded exact sum, independent of how the values were grouped
    into clips or tiles."""
    vals = np.asarray(values, dtype=np.float64)
    vals = vals[~np.isnan(vals)]
    vals = vals[vals != 0.0]
    if vals.size == 0:
        return []
    floats = vals.tolist()
    parts: list[float] = []
    residual_terms: list[float] = []
    for _ in range(_FSUM_MAX_PASSES):
        s = math.fsum(floats + residual_terms)
        if s == 0.0:
            return parts
        parts.append(s)
        residual_terms.append(-s)
    raise ArithmeticError(f"exact fsum did not converge in {_FSUM_MAX_PASSES} passes")


def _tile_geoms(geom, tile_size_deg: float, *, with_bounds: bool = False):
    """Yield polygonal tile∩geom intersections over a non-overlapping grid aligned to
    tile_size_deg multiples, covering geom.bounds. Only non-empty polygonal parts are
    yielded (empty / line / point intersections skipped). Deterministic + reproducible.

    When with_bounds=True, yield
    (inter_geom, (tx0, ty0, tx1, ty1), is_last_x, is_last_y).
    """
    minx, miny, maxx, maxy = geom.bounds
    ts = tile_size_deg
    x0 = math.floor(minx / ts) * ts
    y0 = math.floor(miny / ts) * ts
    nx = max(1, math.ceil((maxx - x0) / ts))
    ny = max(1, math.ceil((maxy - y0) / ts))
    xe = [x0 + i * ts for i in range(nx + 1)]    # each shared edge is ONE value: max of tile i, min of tile i+1
    ye = [y0 + j * ts for j in range(ny + 1)]
    for i in range(nx):
        for j in range(ny):
            tx0, ty0, tx1, ty1 = xe[i], ye[j], xe[i + 1], ye[j + 1]
            inter = geom.intersection(box(tx0, ty0, tx1, ty1))
            if inter.is_empty or inter.area <= 0.0:
                continue
            gt = inter.geom_type
            if gt == "GeometryCollection":
                from shapely.geometry import MultiPolygon

                polys = [g for g in inter.geoms if g.geom_type in ("Polygon", "MultiPolygon")]
                if not polys:
                    continue
                inter = MultiPolygon(
                    [p for g in polys for p in (g.geoms if g.geom_type == "MultiPolygon" else [g])]
                )
                if inter.is_empty or inter.area <= 0.0:
                    continue
            elif gt not in ("Polygon", "MultiPolygon"):
                continue
            if with_bounds:
                yield inter, (tx0, ty0, tx1, ty1), (i == nx - 1), (j == ny - 1)
            else:
                yield inter


def _accumulate_post2020(acc: _Post2020Acc, clips):
    pixel = clips["pixel_area_zarr"].band_data.astype(np.float64)
    sbtn_data = clips["sbtn_area_zarr"].band_data.astype(np.float64)
    jrc_data = clips["jrc_area_zarr"].band_data.astype(np.float64)
    tcl = clips["tcl_zarr"]
    drv = clips["tcl_drivers_zarr"]
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="invalid value encountered in cast",
                                category=RuntimeWarning)
        acc.total_area_m2 += _sum_m2(pixel)
        acc.sbtn_area_m2 += _sum_m2(sbtn_data)
        acc.jrc_area_m2 += _sum_m2(jrc_data)
        post2020 = tcl.band_data > 20
        acc.sbtn_loss_m2 += _sum_m2(post2020 * sbtn_data)
        acc.jrc_loss_m2 += _sum_m2(post2020 * jrc_data)
        for year in range(acc.loss_year_min, acc.loss_year_max + 1):
            code = year - 2000
            mask = tcl.band_data == code
            acc.sbtn_by_year_m2[year] += _sum_m2(mask * sbtn_data)
            acc.jrc_by_year_m2[year] += _sum_m2(mask * jrc_data)
        for idx, key in enumerate(DRIVER_KEYS, start=1):
            acc.driver_area_m2[key] += _sum_m2((drv.band_data == idx) * pixel)


def _accumulate_alerts(acc: _AlertsAcc, clips, start_day: int, end_day: int, conf_min: int = 3):
    pixel = clips["pixel_area_zarr"].band_data.astype(np.float64)
    sbtn_data = clips["sbtn_area_zarr"].band_data.astype(np.float64)
    jrc_data = clips["jrc_area_zarr"].band_data.astype(np.float64)
    intd = clips["int_dist_zarr"]
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="invalid value encountered in cast",
                                category=RuntimeWarning)
        acc.total_area_m2 += _sum_m2(pixel)
        alert = _alert_mask(intd.alert_date, intd.confidence, start_day, end_day, conf_min) \
            * pixel
        acc.alert_area_m2 += _sum_m2(alert)
        acc.sbtn_alert_m2 += _sum_m2(alert * (sbtn_data > 0))
        acc.jrc_alert_m2 += _sum_m2(alert * (jrc_data > 0))


def _accumulate_alert_bins(acc: _BinsAcc, clips, conf_min: int = 3):
    pixel_area = clips["pixel_area_zarr"]
    sbtn = clips["sbtn_area_zarr"]
    jrc = clips["jrc_area_zarr"]
    intd = clips["int_dist_zarr"]
    start_day, end_day, n = acc.start_day, acc.end_day, acc.n
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="invalid value encountered in cast",
                                category=RuntimeWarning)
        m = np.asarray(_alert_mask(intd.alert_date, intd.confidence,
                                   start_day, end_day, conf_min).values, dtype=bool)
        days = np.asarray(intd.alert_date.values)
        pix = np.nan_to_num(np.asarray(pixel_area.band_data.values, dtype=float), nan=0.0)
        sbtn_b = np.asarray((sbtn.band_data > 0).values, dtype=float)
        jrc_b = np.asarray((jrc.band_data > 0).values, dtype=float)
    if not m.any():
        return
    idx = (days[m].astype(np.int64) - start_day)
    w = pix[m]
    in_bounds = (idx >= 0) & (idx < n)
    if not in_bounds.any():
        return
    idx = idx[in_bounds]
    w = w[in_bounds]
    sbtn_b = sbtn_b[m][in_bounds]
    jrc_b = jrc_b[m][in_bounds]
    acc.a_al += np.bincount(idx, weights=w, minlength=n)
    acc.a_sb += np.bincount(idx, weights=w * sbtn_b, minlength=n)
    acc.a_jr += np.bincount(idx, weights=w * jrc_b, minlength=n)


def _area_ha_target_of(feat) -> float | None:
    """The analytic area target recorded by the ingest geometry builder, or None."""
    derived = getattr(feat, "attrs", None)
    if not isinstance(derived, dict):
        return None
    aoi = derived.get("_aoi_derived")
    if not isinstance(aoi, dict):
        return None
    target = aoi.get("area_ha_target")
    if target is None:
        return None
    try:
        target = float(target)
    except (TypeError, ValueError):
        return None
    # A zero/negative target is not a reconcilable denominator — treat as "no target".
    return target if target > 0 else None


def _reconcile_area(feat, measured_ha: float, cfg, *, analysis: str
                    ) -> tuple[float | None, float | None]:
    """Reconcile the MEASURED area against the ANALYTIC target.

    Returns (area_ha_target, area_deviation) — both None when no analytic target exists.
    `area_deviation` is the SIGNED fraction (measured - target)/target. Above the
    configured threshold this logs a structured WARNING (fail-loud visibility) — it NEVER
    mutates `total_area_ha`: the measured number is reported unchanged and MARKED (a value
    the system cannot reconcile is visibly marked, not silently displayed, and not silently
    "corrected" either).
    """
    target = _area_ha_target_of(feat)
    if target is None:
        return None, None
    deviation = (float(measured_ha) - target) / target
    threshold = warn_pct(cfg)
    # SAME predicate the API serves to the frontend (app.results.area_check) — the log and
    # the user-visible mark can never disagree about which values are unreconciled.
    if is_not_reconciled(deviation, threshold):
        _LOG.warning(
            "area_not_reconciled analysis=%s location_id=%s target_ha=%.4f measured_ha=%.4f "
            "deviation=%+.4f threshold=%.4f",
            analysis, getattr(feat, "location_id", None), target, float(measured_ha),
            deviation, threshold,
        )
    return target, deviation


def _finalize_post2020(acc: _Post2020Acc, feat, cfg=None) -> Post2020Result:
    def ha(m2):
        return round(m2 / 10000.0, 4)

    sbtn_by_year = {y: ha(acc.sbtn_by_year_m2[y])
                    for y in range(acc.loss_year_min, acc.loss_year_max + 1)}
    jrc_by_year = {y: ha(acc.jrc_by_year_m2[y])
                   for y in range(acc.loss_year_min, acc.loss_year_max + 1)}
    driver_area = {k: ha(acc.driver_area_m2[k]) for k in DRIVER_KEYS}
    total_area_ha = ha(acc.total_area_m2)
    target, deviation = _reconcile_area(feat, total_area_ha, cfg, analysis="post2020")
    return Post2020Result(
        location_id=feat.location_id, name=feat.name, status="ok",
        total_area_ha=total_area_ha,
        sbtn_area_ha=ha(acc.sbtn_area_m2), jrc_area_ha=ha(acc.jrc_area_m2),
        sbtn_loss_ha=ha(acc.sbtn_loss_m2), jrc_loss_ha=ha(acc.jrc_loss_m2),
        sbtn_loss_by_year=sbtn_by_year, jrc_loss_by_year=jrc_by_year,
        driver_area_ha=driver_area, geometry_geojson=feat.geometry,
        area_ha_target=target, area_deviation=deviation,
    )


def _finalize_alerts(acc: _AlertsAcc, feat, win, cfg=None) -> AlertsResult:
    def ha(m2):
        return round(m2 / 10000.0, 4)

    total_area_ha = ha(acc.total_area_m2)
    target, deviation = _reconcile_area(feat, total_area_ha, cfg, analysis="alerts")
    return AlertsResult(
        location_id=feat.location_id, name=feat.name, status="ok",
        total_area_ha=total_area_ha, alert_area_ha=ha(acc.alert_area_m2),
        sbtn_alert_area_ha=ha(acc.sbtn_alert_m2), jrc_alert_area_ha=ha(acc.jrc_alert_m2),
        window=win,
        area_ha_target=target, area_deviation=deviation,
    )


def _finalize_alert_bins(acc: _BinsAcc, feat) -> list:
    bins = []
    for k in range(acc.n):
        if acc.a_al[k] == 0.0:
            continue
        bins.append(AlertsDayBin(
            location_id=feat.location_id, day_number=acc.start_day + k,
            alert_area_ha=round(float(acc.a_al[k]) / 10000.0, 4),
            sbtn_alert_area_ha=round(float(acc.a_sb[k]) / 10000.0, 4),
            jrc_alert_area_ha=round(float(acc.a_jr[k]) / 10000.0, 4),
        ))
    return bins


def _compute_post2020(feat, clips, cfg):
    acc = _Post2020Acc(cfg.analysis.loss_year_min, cfg.analysis.loss_year_max)
    _accumulate_post2020(acc, clips)
    return _finalize_post2020(acc, feat, cfg)


def _window_day_bounds(window: dict) -> tuple[int, int]:
    """(start_day, end_day) day-counts from a resolved window dict (already floor/stamp-clamped)."""
    start_day = (date.fromisoformat(window["start_date"]) - _ALERTS_EPOCH).days
    end_day = (date.fromisoformat(window["end_date"]) - _ALERTS_EPOCH).days
    return start_day, end_day


def _alert_day_bounds(cfg) -> tuple[int, int]:
    """(start_day, end_day) INCLUSIVE day-counts from _ALERTS_EPOCH for the resolved window."""
    w = resolve_alerts_window(cfg.analysis)
    return _window_day_bounds(w)


def _alert_mask(alert_date, confidence, start_day: int, end_day: int, conf_min: int = 3):
    """Boolean/array mask: inclusive [start_day, end_day] AND confidence >= conf_min.
    Pure — no xarray/zarr needed; unit-testable directly."""
    return (alert_date >= start_day) & (alert_date <= end_day) & (confidence >= conf_min)


def _compute_alert_bins(feat, clips, start_day: int, end_day: int, conf_min: int = 3):
    """Single-pass per-day bins for [start_day, end_day]. Reuses _alert_mask (same
    conf≥3 + inclusive bounds) and the ha = m²/10000 round(4) invariant; baseline
    masks use '> 0' (NaN-safe). O(pixels) via np.bincount — NO per-day loop."""
    acc = _BinsAcc.make(start_day, end_day)
    _accumulate_alert_bins(acc, clips, conf_min)
    return _finalize_alert_bins(acc, feat)


def _compute_alerts(feat, clips, cfg, window: dict | None = None):
    win = window if window is not None else resolve_alerts_window(cfg.analysis)
    start_day, end_day = _window_day_bounds(win)
    acc = _AlertsAcc()
    _accumulate_alerts(acc, clips, start_day, end_day, 3)
    return _finalize_alerts(acc, feat, win, cfg)


def _clip_sparse(ds, geom, target_grid=None, **kw):
    """A SPARSE layer's clip, or None where the layer has no data over this AOI (it then contributes nothing)."""
    call_kw = dict(kw)
    if target_grid is not None and _needs_conversion(ds):
        call_kw["target_grid"] = target_grid
    try:
        return _clip(ds, geom, **call_kw)
    except NoDataInBounds:
        return None


def _clip_ef(datasets, ef_datasets, geom, *, location_id=None, **tile_kw):
    """Clip pixel area (dense: no data over the AOI means the AOI is too small, NoDataInBounds, a per-location
    error row) and the ef layers (sparse: absent over a tile = no filtered loss / no emissions of that gas there;
    `_compute_ef` turns an absent tree cover loss layer over the whole location into LossLayerMissingError)."""
    clips = _clip_all({"pixel_area_zarr": datasets["pixel_area_zarr"]}, geom, location_id=location_id, **tile_kw)
    target_grid = clips.get("pixel_area_zarr")
    for key, ds in ef_datasets.items():
        clips[key] = _clip_sparse(ds, geom, target_grid=target_grid, **tile_kw)
    return clips


def _accumulate_ef(acc: _EfAcc, clips, loss_year_max: int):
    from app.ingest import ef_inputs

    code_max = loss_year_max - 2000
    pixel = clips["pixel_area_zarr"].band_data.astype(np.float64)
    loss_ds = clips.get(_EF_TCL_KEY)
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="invalid value encountered in cast",
                                category=RuntimeWarning)
        acc.area_parts.extend(_exact_parts(np.asarray(pixel.values, dtype=float)))
        if loss_ds is None:
            return
        if np.isfinite(np.asarray(loss_ds.band_data.values, dtype=float)).any():
            acc.tcl_covered = True      # NaN = no data (a 0 inside coverage is a valid pixel)
        for gas, key in _EF_GAS_KEYS.items():
            emis = clips.get(key)
            if emis is None:
                continue
            loss, weighted = xr.align(loss_ds.band_data, emis.band_data.astype(np.float64) * pixel, join="inner")
            code = np.nan_to_num(np.asarray(loss.values, dtype=float), nan=0.0).astype(np.int64)
            q = np.nan_to_num(np.asarray(weighted.values, dtype=float), nan=0.0)
            lost = (code >= 1) & (code <= code_max)
            if not lost.any():
                continue
            # The per-loss-year bins stay (the per-year view, the map and exports read them).
            sums = np.bincount(code[lost], weights=q[lost], minlength=code_max + 1)
            for c, v in enumerate(sums):
                if v != 0.0:
                    acc.e_m2[gas][c] += float(v)
            # ghg.py's order: each pixel's emissions x area x weight, then the exact sum.
            for year in ef_inputs.supported_years(loss_year_max):
                k = year - 2000 - code
                w = np.where((code >= 1) & (code <= code_max) & (k >= 0) & (k < 20),
                             0.0975 - 0.005 * k, 0.0)
                p = q * w
                p = p[p != 0.0]
                if p.size:
                    acc.t_parts[gas][year].extend(_exact_parts(p))


def _finalize_ef(acc: _EfAcc, feat, cfg=None) -> EfResult:
    from app.ingest import ef_inputs

    total_area_ha = math.fsum(acc.area_parts) / 10000.0   # exact; rounded only where a factor is formed
    year_max = (cfg.analysis if cfg is not None else AnalysisConfig()).loss_year_max
    target_year_sums = {
        gas: {year: math.fsum(acc.t_parts[gas].get(year, [])) / 10000.0
              for year in ef_inputs.supported_years(year_max)}
        for gas in _EF_GAS_KEYS
    }
    target, deviation = _reconcile_area(feat, total_area_ha, cfg, analysis="ef")
    return EfResult(
        location_id=feat.location_id, name=feat.name, status="ok",
        total_area_ha=total_area_ha,
        target_year_sums=target_year_sums,
        area_ha_target=target, area_deviation=deviation, **_ef_commodity(feat),
    )


def _ef_commodity(feat) -> dict:
    """The commodity the ingest attached to the feature (`_ef_commodity`), as EfResult fields."""
    c = (getattr(feat, "attrs", None) or {}).get("_ef_commodity") or {}
    return {"commodity": c.get("display"), "commodity_code": c.get("code")}


def _finalize_ef_bins(acc: _EfAcc, feat) -> list:
    return [
        EfLossYearBin(location_id=feat.location_id, gas=gas, loss_year=2000 + code,
                      mgco2e=acc.e_m2[gas][code] / 10000.0)
        for gas in _EF_GAS_KEYS for code in sorted(acc.e_m2[gas])
    ]


def _compute_ef(feat, datasets, ef_datasets, cfg, geom, *, tile_size_deg: float | None = None):
    """One location's (EfResult, [EfLossYearBin]); whole-geometry pass, or tiled when tile_size_deg is set."""
    acc = _EfAcc()
    year_max = (cfg.analysis if cfg is not None else AnalysisConfig()).loss_year_max
    if tile_size_deg is None:
        _accumulate_ef(acc, _clip_ef(datasets, ef_datasets, geom, location_id=feat.location_id), year_max)
    else:
        saw_data_tile = False
        every_tile_too_small = True
        for tile_geom, tile_bounds, is_last_x, is_last_y in _tile_geoms(geom, tile_size_deg, with_bounds=True):
            try:
                clips = _clip_ef(datasets, ef_datasets, tile_geom, location_id=feat.location_id,
                                 half_open_bounds=tile_bounds, include_max_x=is_last_x, include_max_y=is_last_y,
                                 owner_geom=geom)
            except PlotTooSmallError:
                continue
            except NoDataInBounds:
                every_tile_too_small = False
                continue
            saw_data_tile = True
            every_tile_too_small = False
            _accumulate_ef(acc, clips, year_max)
            del clips
        if not saw_data_tile:
            if every_tile_too_small:
                raise PlotTooSmallError(_PLOT_TOO_SMALL_MESSAGE)
            raise NoDataInBounds("No data found in bounds.")
    if not acc.tcl_covered:
        raise LossLayerMissingError(
            "No tree cover loss data over this location, so no emissions factor can be computed."
        )
    return _finalize_ef(acc, feat, cfg), _finalize_ef_bins(acc, feat)


def process_features_ef(
    features,
    datasets,
    ef_datasets,
    cfg,
    tile_size_deg: float | None = None,
    *,
    progress_cb=None,
    should_halt=None,
) -> tuple[list[EfResult], list[EfLossYearBin]]:
    """Emissions-factor analysis, run only for a list that opted in. `datasets` is the main set (only
    pixel_area_zarr is read); `ef_datasets` the ef-only layers (`open_ef_datasets`). Per-location try/except ->
    status/error row, the run never halts (a too-small AOI is a NoDataInBounds error row). Returns the result rows
    and the flat per-gas, per-loss-year rows."""
    if tile_size_deg is not None and tile_size_deg <= 0:
        raise ValueError(f"tile_size_deg must be > 0, got {tile_size_deg}")
    ef_rows, ef_bins = [], []
    total = len(features)
    for i, feat in enumerate(features, start=1):
        if should_halt is not None and should_halt():
            break
        t0 = time.perf_counter()
        try:
            geom = shape(feat.geometry)
            _require_area(geom)
            e, bins = _compute_ef(feat, datasets, ef_datasets, cfg, geom,
                                  tile_size_deg=tile_size_deg)
            ef_bins.extend(bins)
        except Exception as exc:                         # noqa: BLE001 — invariant: never halt
            e = EfResult(location_id=feat.location_id, name=feat.name,
                         status="error", error=_format_error_message(exc), **_ef_commodity(feat))
        e.wall_time_s = round(time.perf_counter() - t0, 4)
        ef_rows.append(e)
        if progress_cb is not None:
            try:
                progress_cb(i, total)
            except Exception:  # noqa: BLE001
                _LOG.debug("ef progress callback failed", exc_info=True)
    return ef_rows, ef_bins
