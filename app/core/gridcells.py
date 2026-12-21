# SPDX-License-Identifier: Apache-2.0

"""Map grid cells: choose the target grid for an AOI and aggregate layer values into its cells."""

from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np
import pyproj
from pyproj import Transformer
import rioxarray  # noqa: F401
import xarray as xr
from rasterio.crs import CRS
from rasterio.enums import Resampling
from rasterio.warp import transform_bounds
from shapely.geometry import box
from shapely.prepared import prep

from app.core.models import GridCell

_LATTICE_OVERSCAN = 4
ALERT_CONF_SATURATION: dict[int, float] = {3: 0.6, 4: 1.0}
SATURATION_EPS: float = 1e-6


@dataclass
class DateFilter:
    tcl_codes: set[int] | None = None
    alert_day_lo: int | None = None
    alert_day_hi: int | None = None


@dataclass
class TargetGrid:
    dx: float
    dy: float
    west: float
    south: float
    ncols: int
    nrows: int
    crs: str = "EPSG:4326"
    downsample_factor: int = 1


@dataclass
class LayerArrays:
    primary: xr.DataArray | None
    confidence: xr.DataArray | None = None
    empty: bool = False


@dataclass
class SourcePlane:
    arr: np.ndarray
    x: np.ndarray
    y: np.ndarray
    dx: float
    dy: float


def _extract_layer_arrays(ds: xr.Dataset, ds_key: str) -> LayerArrays:
    if int(ds.sizes.get("x", 0)) == 0 or int(ds.sizes.get("y", 0)) == 0:
        return LayerArrays(primary=None, confidence=None, empty=True)

    if ds_key == "int_dist_zarr":
        alert = ds.get("alert_date")
        confidence = ds.get("confidence")
        if alert is None or confidence is None:
            return LayerArrays(primary=None, confidence=None, empty=True)
        return LayerArrays(primary=alert, confidence=confidence, empty=False)

    if not ds.data_vars:
        return LayerArrays(primary=None, confidence=None, empty=True)

    var_name = next(iter(ds.data_vars))
    return LayerArrays(primary=ds[var_name], confidence=None, empty=False)


def _native_resolution_signed(clip: xr.DataArray) -> tuple[float, float]:
    try:
        rx, ry = clip.rio.resolution()
        return float(rx), float(ry)
    except Exception:
        transform = clip.rio.transform()
        rx = float(transform.a) if float(transform.a) != 0 else 1.0
        ry = float(transform.e) if float(transform.e) != 0 else 1.0
        return rx, ry


# Public alias of the single native-step accessor, so callers can read a clip's resolution
# without re-spelling `.rio.resolution()`.
native_resolution_signed = _native_resolution_signed


class SourceCrsRefused(ValueError):
    """A source raster cannot be faithfully converted to EPSG:4326 and must be refused."""

    def __init__(
        self,
        message: str | None = None,
        *,
        dataset: str | None = None,
        uri: str | None = None,
        declared_crs: str | None = None,
        reason: str = "unreadable",
    ) -> None:
        if message is None:
            label = dataset or "dataset"
            crs_text = declared_crs if declared_crs is not None else "an unreadable CRS"
            if reason == "area":
                message = (
                    f"{label} declares {crs_text}: area planes must be EPSG:4326; "
                    "re-export the dataset in EPSG:4326, then retry."
                )
            else:
                message = (
                    f"{label} declares {crs_text}: fix the CRS declaration or "
                    "re-export the dataset in EPSG:4326, then retry."
                )
        super().__init__(message)
        self.dataset = dataset
        self.uri = uri
        self.declared_crs = declared_crs
        self.reason = reason


def _crs_text(crs) -> str | None:
    if crs is None:
        return None
    try:
        return str(crs)
    except Exception:  # noqa: BLE001 - display only
        return repr(crs)


def _raw_declaration(ds) -> str | None:
    try:
        ref = ds.variables.get("spatial_ref")
    except Exception:  # noqa: BLE001 - display only
        return None
    if ref is None:
        return None
    attrs = getattr(ref, "attrs", {}) or {}
    for key in ("crs_wkt", "spatial_ref"):
        value = attrs.get(key)
        if value:
            return str(value)
    return None


def is_epsg4326(crs) -> bool:
    """True for EPSG:4326 and its CRS84 / authority-free WKT equivalents."""
    if crs is None:
        return False
    try:
        return pyproj.CRS.from_user_input(crs).equals(
            pyproj.CRS.from_user_input("EPSG:4326"), ignore_axis_order=True
        )
    except Exception:  # noqa: BLE001 - an unparseable CRS is not EPSG:4326
        return False


def declared_crs(ds, *, dataset: str | None = None, uri: str | None = None):
    """The CRS a store declares (promoting a spatial_ref data variable), or None when absent."""
    work = ds
    try:
        if isinstance(work, xr.Dataset) and "spatial_ref" in work.variables and "spatial_ref" not in work.coords:
            work = work.set_coords("spatial_ref")
        crs = work.rio.crs
    except Exception as exc:  # noqa: BLE001 - an unreadable declaration is a typed refusal
        raw = _raw_declaration(ds)
        raise SourceCrsRefused(
            dataset=dataset,
            uri=uri,
            declared_crs=raw,
            reason="unreadable",
        ) from exc
    if crs is None:
        return None
    if not isinstance(crs, CRS):
        try:
            crs = CRS.from_user_input(crs)
        except Exception as exc:  # noqa: BLE001
            raise SourceCrsRefused(
                dataset=dataset,
                uri=uri,
                declared_crs=_raw_declaration(ds) or _crs_text(crs),
                reason="unreadable",
            ) from exc
    return crs


def build_to_4326_transformer(crs, *, dataset: str | None = None, uri: str | None = None):
    """Build the CRS->EPSG:4326 transformer; an unbuildable CRS refuses as unreadable."""
    text = _crs_text(crs)
    try:
        source = pyproj.CRS.from_user_input(crs) if not isinstance(crs, pyproj.CRS) else crs
        return Transformer.from_crs(source, pyproj.CRS.from_user_input("EPSG:4326"), always_xy=True)
    except Exception as exc:  # noqa: BLE001
        raise SourceCrsRefused(
            dataset=dataset,
            uri=uri,
            declared_crs=text,
            reason="unreadable",
        ) from exc


def ensure_convertible_crs(crs, *, dataset: str | None = None, uri: str | None = None) -> None:
    """Fail at the open when no transformer from `crs` to EPSG:4326 can be built."""
    build_to_4326_transformer(crs, dataset=dataset, uri=uri)


def to_epsg4326(da, like):
    """Resample a declared-CRS plane onto the EPSG:4326 target lattice provided by `like`."""
    source_crs = declared_crs(da)
    declared_text = _crs_text(source_crs)
    if source_crs is None:
        raise SourceCrsRefused(
            declared_crs=declared_text,
            reason="unreadable",
            message="source plane declares no CRS; declare EPSG:4326 or a convertible CRS, then retry.",
        )
    # Build the transformer explicitly: a parseable-looking WKT can still have no usable transform.
    build_to_4326_transformer(source_crs)
    try:
        work = da
        if work.rio.crs is None and "spatial_ref" in work.variables and "spatial_ref" not in work.coords:
            work = work.set_coords("spatial_ref")
        return work.rio.reproject_match(like, resampling=Resampling.nearest)
    except Exception as exc:  # noqa: BLE001 - any transform failure is a typed refusal
        raise SourceCrsRefused(
            declared_crs=declared_text,
            reason="unreadable",
        ) from exc


def transform_bounds_to_crs(bounds: tuple[float, float, float, float], crs):
    """Transform an EPSG:4326 bbox into `crs`, densified (never a 4-corner approximation)."""
    west, south, east, north = bounds
    return transform_bounds(
        CRS.from_epsg(4326),
        CRS.from_user_input(crs),
        float(west), float(south), float(east), float(north),
        densify_pts=21,
    )


def transform_point_to_crs(lon: float, lat: float, crs) -> tuple[float, float]:
    source = pyproj.CRS.from_user_input(crs) if not isinstance(crs, pyproj.CRS) else crs
    transformer = Transformer.from_crs(
        pyproj.CRS.from_user_input("EPSG:4326"), source, always_xy=True
    )
    return transformer.transform(float(lon), float(lat))


def lattice_grid_for_bounds(west: float, south: float, east: float, north: float) -> xr.DataArray:
    """The EPSG:4326 target grid on the global lattice covering a bbox (pixel centres)."""
    from app import tier_contract as tc

    window = tc.native_window_for_bounds(west, south, east, north)
    pitch = tc.LATTICE_PITCH_DEG
    x = -180.0 + (np.arange(window.col0, window.col1, dtype=float) + 0.5) * pitch
    y = 90.0 - (np.arange(window.row0, window.row1, dtype=float) + 0.5) * pitch
    data = np.zeros((y.size, x.size), dtype=np.float32)
    like = xr.DataArray(data, dims=("y", "x"), coords={"y": y, "x": x}, name="like")
    return like.rio.write_crs(CRS.from_epsg(4326), inplace=False)


def _prepare_plane(da: xr.DataArray, like: xr.DataArray | None = None) -> SourcePlane:
    da2 = da
    crs = declared_crs(da2)
    if crs is not None and not is_epsg4326(crs):
        if like is None:
            raise SourceCrsRefused(
                declared_crs=_crs_text(crs),
                reason="unreadable",
                message=f"source plane declares CRS {crs}, expected EPSG:4326 (no target grid given)",
            )
        da2 = to_epsg4326(da2, like)
    # No-CRS planes reach here only after source_extent has proven the degree lattice.

    squeeze_dims = [d for d in da2.dims if d not in {"x", "y"} and int(da2.sizes.get(d, 0)) == 1]
    if squeeze_dims:
        da2 = da2.squeeze(dim=squeeze_dims, drop=True)

    if set(da2.dims) != {"x", "y"}:
        raise ValueError(f"Expected exactly x/y dims after squeeze, got dims={da2.dims}")

    arr = np.asarray(da2.transpose("y", "x").values)
    if arr.ndim == 0:
        arr = arr.reshape(1, 1)
    if arr.ndim != 2:
        raise ValueError(f"Expected 2D layer array, got shape {arr.shape}")

    x = np.asarray(da2["x"].values, dtype=float)
    y = np.asarray(da2["y"].values, dtype=float)
    dx, dy = _native_resolution_signed(da2)
    return SourcePlane(arr=arr, x=x, y=y, dx=dx, dy=dy)


def _clip_bounds(clip: xr.DataArray) -> tuple[float, float, float, float]:
    p = _prepare_plane(clip)
    dx = abs(p.dx)
    dy = abs(p.dy)
    west = float(np.min(p.x) - dx / 2.0)
    east = float(np.max(p.x) + dx / 2.0)
    south = float(np.min(p.y) - dy / 2.0)
    north = float(np.max(p.y) + dy / 2.0)
    return west, south, east, north


def _grid_shape(west: float, south: float, east: float, north: float, dx: float, dy: float) -> tuple[int, int]:
    ncols = max(1, int(math.ceil((east - west) / dx)))
    nrows = max(1, int(math.ceil((north - south) / dy)))
    return ncols, nrows


def _aoi_mask(target: TargetGrid, aoi_geom) -> np.ndarray:
    mask = np.zeros((target.nrows, target.ncols), dtype=bool)
    prepared = prep(aoi_geom)
    for row in range(target.nrows):
        y0 = target.south + row * target.dy
        y1 = y0 + target.dy
        for col in range(target.ncols):
            x0 = target.west + col * target.dx
            x1 = x0 + target.dx
            if prepared.intersects(box(x0, y0, x1, y1)):
                mask[row, col] = True
    return mask


class GridBudgetRefused(Exception):
    """The band-supplied factor yields a grid over the cell budget — REFUSE, never re-size.

    The budget is a REFUSAL BOUND, not a sizing input: growing the factor until the grid fits
    would be emergent sizing that nobody watches. This exception is the server's internal
    refusal signal; the /grid handler translates it into the response (currently an HTTP refusal).

    Structured attributes sit beside the message: `requested_cells` is the AOI render-cell count
    when the AOI cell count exceeds the budget, and `None` at the overscan guard (the AOI mask
    is not computed there: could not look, not zero); `bound` is the grid_max_cells the attempt
    was judged against, the source of the wire `binding_cells`. The lattice count is
    `_LATTICE_OVERSCAN`x larger and a different population, so it is never substituted into
    `requested_cells`.
    """

    def __init__(
        self,
        message: str,
        *,
        requested_cells: int | None = None,
        bound: int | None = None,
    ) -> None:
        super().__init__(message)
        self.requested_cells = requested_cells
        self.bound = bound


def choose_target_grid(
    clips: dict[str, xr.DataArray],
    *,
    factor: int,
    grid_max_cells: int,
    aoi_geom,
) -> TargetGrid:
    """Build the target grid from the band-supplied `factor` VERBATIM.

    Exactly one mechanism determines cell size — the band's `agg`, passed as `factor`.
    `grid_max_cells` is used ONLY to refuse: an over-budget grid raises `GridBudgetRefused`
    rather than silently growing the factor (a retained solve would be emergent sizing).
    """
    if not clips:
        raise ValueError("choose_target_grid requires at least one present clip")
    if not isinstance(factor, int) or isinstance(factor, bool) or factor < 1:
        raise ValueError(f"choose_target_grid factor must be a positive int, got {factor!r}")

    dx = min(abs(_native_resolution_signed(clip)[0]) for clip in clips.values())
    dy = min(abs(_native_resolution_signed(clip)[1]) for clip in clips.values())

    bounds = [_clip_bounds(clip) for clip in clips.values()]
    west = min(b[0] for b in bounds)
    south = min(b[1] for b in bounds)
    east = max(b[2] for b in bounds)
    north = max(b[3] for b in bounds)

    cdx = dx * factor
    cdy = dy * factor
    ncols, nrows = _grid_shape(west, south, east, north, cdx, cdy)

    # REFUSAL, not sizing: the pre-mask overscan bound then the AOI cell count.
    if ncols * nrows > _LATTICE_OVERSCAN * grid_max_cells:
        raise GridBudgetRefused(
            f"band factor {factor} yields {ncols}x{nrows}={ncols * nrows} grid cells, "
            f"over the {_LATTICE_OVERSCAN}*{grid_max_cells} budget ceiling",
            requested_cells=None,  # the AOI count is could-not-look here (no mask yet)
            bound=int(grid_max_cells),
        )

    candidate = TargetGrid(
        dx=cdx,
        dy=cdy,
        west=west,
        south=south,
        ncols=ncols,
        nrows=nrows,
        downsample_factor=factor,
    )
    aoi_cells = int(_aoi_mask(candidate, aoi_geom).sum())
    if aoi_cells > grid_max_cells:
        raise GridBudgetRefused(
            f"band factor {factor} yields {aoi_cells} AOI cells, over the "
            f"grid_max_cells budget {grid_max_cells}",
            requested_cells=aoi_cells,  # the AOI render-cell count this request implies
            bound=int(grid_max_cells),
        )
    return candidate


def _index_range_for_overlap(
    cell_lo: float,
    cell_hi: float,
    src_origin: float,
    src_step: float,
    src_cell_size: float,
    n: int,
) -> tuple[int, int] | None:
    half = src_cell_size / 2.0
    eps = 1e-12 * max(1.0, src_cell_size, abs(cell_hi - cell_lo))
    a = (cell_lo - half + eps - src_origin) / src_step
    b = (cell_hi + half - eps - src_origin) / src_step
    i0 = int(math.ceil(min(a, b)))
    i1 = int(math.floor(max(a, b)))
    if i1 < 0 or i0 >= n:
        return None
    return max(0, i0), min(n - 1, i1)


def build_cells(target: TargetGrid, aoi_geom) -> tuple[list[GridCell], np.ndarray]:
    mask = _aoi_mask(target, aoi_geom)
    cells: list[GridCell] = []
    for row in range(target.nrows):
        y0 = target.south + row * target.dy
        y1 = y0 + target.dy
        for col in range(target.ncols):
            if not mask[row, col]:
                continue
            x0 = target.west + col * target.dx
            x1 = x0 + target.dx
            idx = row * target.ncols + col
            cells.append(GridCell(index=idx, col=col, row=row, bounds=[x0, y0, x1, y1]))
    return cells, mask


def layer_cell_values(
    la: LayerArrays,
    layer_id: str,
    target: TargetGrid,
    date_filter: DateFilter | None,
    cells: list[GridCell],
) -> tuple[dict[str, float], dict[str, int] | None, bool]:
    if la.primary is None:
        return {}, ({} if layer_id in {"tcl", "alerts"} else None), True

    p = _prepare_plane(la.primary)
    ny, nx = p.arr.shape

    dated: dict[str, int] | None = {} if layer_id in {"tcl", "alerts"} else None
    values: dict[str, float] = {}

    if layer_id in {"sbtn", "jrc"}:
        P = np.isfinite(p.arr) & (p.arr > 0)
        V = P
        D = None
        M = None
    elif layer_id == "tcl":
        A = p.arr
        P = np.isfinite(A) & (A >= 1)
        if date_filter is not None and date_filter.tcl_codes is not None:
            V = P & np.isin(A, np.asarray(sorted(date_filter.tcl_codes), dtype=float))
        else:
            V = P
        D = A
        M = None
    elif layer_id == "alerts":
        if la.confidence is None:
            return {}, {}, True
        c = _prepare_plane(la.confidence)
        if c.arr.shape != p.arr.shape or not np.array_equal(c.x, p.x) or not np.array_equal(c.y, p.y):
            raise ValueError("alerts alert_date/confidence planes are not co-registered")

        A = p.arr
        F = c.arr
        G = np.isfinite(F) & (F >= 3) & np.isfinite(A)
        P = G
        V = G.copy()
        if date_filter is not None and date_filter.alert_day_lo is not None:
            V &= A >= date_filter.alert_day_lo
        if date_filter is not None and date_filter.alert_day_hi is not None:
            V &= A <= date_filter.alert_day_hi
        D = A
        M = F
    else:
        raise ValueError(f"Unknown layer_id: {layer_id}")

    for cell in cells:
        y0 = target.south + cell.row * target.dy
        y1 = y0 + target.dy
        x0 = target.west + cell.col * target.dx
        x1 = x0 + target.dx

        rows = _index_range_for_overlap(y0, y1, float(p.y[0]), p.dy, abs(p.dy), ny)
        cols = _index_range_for_overlap(x0, x1, float(p.x[0]), p.dx, abs(p.dx), nx)
        if rows is None or cols is None:
            continue

        r0, r1 = rows
        c0, c1 = cols
        Vb = V[r0 : r1 + 1, c0 : c1 + 1]
        Pb = P[r0 : r1 + 1, c0 : c1 + 1]
        Mb = M[r0 : r1 + 1, c0 : c1 + 1] if M is not None else None
        Db = D[r0 : r1 + 1, c0 : c1 + 1] if D is not None else None
        k = str(cell.index)

        if np.any(Vb):
            if layer_id == "alerts" and Mb is not None:
                # ALERTS: confidence gradient preserved (3→0.6, 4+→1.0).
                conf = int(np.max(Mb[Vb]))
                values[k] = ALERT_CONF_SATURATION.get(conf, 1.0)
            else:
                # TCL/SBTN/JRC: presence-preserving binary fill.
                values[k] = 1.0

        if dated is not None and Db is not None and np.any(Pb):
            dated[k] = int(np.max(Db[Pb]))

    return values, dated, len(values) == 0
