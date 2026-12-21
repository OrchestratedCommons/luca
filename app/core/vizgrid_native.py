# SPDX-License-Identifier: Apache-2.0

"""The native tier: the source's place on the lattice, the native encoding, and reading.

`source_extent` derives a source array's integer offset on the global lattice from its own coordinates.
`encode_native` turns source pixels into the stored dtype (unencodable values become FILL and are
counted, never a calculated 0), and `read_native` reads a window back.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Mapping

import numpy as np
import zarr
from rasterio.crs import CRS
from rasterio.warp import transform_bounds

from app import tier_contract
from app.core import datasets, gridcells
from app.core.vizgrid_store import (
    ALERT_CONF_CLASS, ALERT_DAY_MAX, CHUNK, chunks_meeting, LAYER_DS_KEYS, NATIVE_DTYPE, NATIVE_FILL,
    OffLattice, _SLAB_ROWS, SourceCopy, SourceExtent, _STEP_TOL_DEG, store_dir, _validate_identity,
    _validate_layer,
)
from app.tier_contract import EDGE_TOL_PX, NativeWindow


# ── the source's place on the lattice ────────────────────────────────────────────────────────────────────


def _window_bounds(win: NativeWindow) -> tuple[float, float, float, float]:
    """The EPSG:4326 (west, south, east, north) edges of a native lattice window."""
    pitch = tier_contract.LATTICE_PITCH_DEG
    west = -180.0 + float(win.col0) * pitch
    east = -180.0 + float(win.col1) * pitch
    north = 90.0 - float(win.row0) * pitch
    south = 90.0 - float(win.row1) * pitch
    return west, south, east, north


def _padded_source_slice(coords, lo: float, hi: float) -> slice:
    """A source index slice over [lo, hi] padded one cell each side, either orientation."""
    values = np.asarray(coords, dtype=float)
    if values.size == 0:
        raise ValueError("source has no coordinates")
    xlo, xhi = (float(lo), float(hi)) if lo <= hi else (float(hi), float(lo))
    idx = np.flatnonzero((values >= xlo) & (values <= xhi))
    if idx.size == 0:
        mid = (xlo + xhi) / 2.0
        idx = np.array([int(np.argmin(np.abs(values - mid)))])
    return slice(max(int(idx[0]) - 1, 0), min(int(idx[-1]) + 2, values.size))


def _source_footprint_window(ds, crs) -> NativeWindow:
    """The lattice window covering the source's own footprint, after transforming its bounds to 4326."""
    x = np.asarray(ds["x"].values, dtype=float)
    y = np.asarray(ds["y"].values, dtype=float)
    if x.size == 0 or y.size == 0:
        return NativeWindow(0, 0, 1, 1)
    pitch = tier_contract.LATTICE_PITCH_DEG
    dx = abs(float(x[1] - x[0])) if x.size > 1 else pitch
    dy = abs(float(y[1] - y[0])) if y.size > 1 else pitch
    west = float(np.min(x)) - dx / 2.0
    east = float(np.max(x)) + dx / 2.0
    south = float(np.min(y)) - dy / 2.0
    north = float(np.max(y)) + dy / 2.0
    fw, fs, fe, fn = transform_bounds(
        CRS.from_user_input(crs),
        CRS.from_epsg(4326),
        west,
        south,
        east,
        north,
        densify_pts=21,
    )
    col0_f = (float(fw) + 180.0) / pitch
    col1_f = (float(fe) + 180.0) / pitch
    row0_f = (90.0 - float(fn)) / pitch
    row1_f = (90.0 - float(fs)) / pitch
    tol = 0.05

    def _lo(u: float) -> int:
        nearest = round(u)
        return int(nearest) if abs(u - nearest) <= tol else int(math.floor(u))

    def _hi(u: float) -> int:
        nearest = round(u)
        return int(nearest) if abs(u - nearest) <= tol else int(math.floor(u)) + 1

    col0 = min(max(_lo(col0_f), 0), tier_contract.LATTICE_COLS)
    col1 = min(max(_hi(col1_f), 0), tier_contract.LATTICE_COLS)
    row0 = min(max(_lo(row0_f), 0), tier_contract.LATTICE_ROWS)
    row1 = min(max(_hi(row1_f), 0), tier_contract.LATTICE_ROWS)
    if col1 <= col0:
        col1 = min(col0 + 1, tier_contract.LATTICE_COLS)
        col0 = max(col1 - 1, 0)
    if row1 <= row0:
        row1 = min(row0 + 1, tier_contract.LATTICE_ROWS)
        row0 = max(row1 - 1, 0)
    return NativeWindow(row0, col0, row1, col1)


def lattice_view(ds, win: NativeWindow, *, dataset: str | None = None):
    """The source as an EPSG:4326 lattice view covering `win`.

    An absent CRS or an EPSG:4326 declaration returns `ds` unchanged. A declared other CRS is sliced
    to the padded window and resampled onto a 4326 lattice template; an area layer refuses before any
    conversion, using the shared area dataset set.
    """
    crs = gridcells.declared_crs(ds, dataset=dataset)
    if crs is None or gridcells.is_epsg4326(crs):
        return ds
    declared_text = str(crs)
    gridcells.ensure_convertible_crs(crs, dataset=dataset)
    if dataset is not None and dataset in datasets._AREA_CRS_KEYS:
        raise gridcells.SourceCrsRefused(
            dataset=dataset, declared_crs=declared_text, reason="area"
        )

    footprint = _source_footprint_window(ds, crs)
    row0 = max(win.row0, footprint.row0)
    col0 = max(win.col0, footprint.col0)
    row1 = min(win.row1, footprint.row1)
    col1 = min(win.col1, footprint.col1)
    if row1 <= row0 or col1 <= col0:
        # No overlap: a one-cell view on the source's footprint, disjoint from `win`, so the extent
        # answers "misses" and nothing is copied.
        cell = NativeWindow(footprint.row0, footprint.col0, footprint.row0 + 1, footprint.col0 + 1)
        return gridcells.lattice_grid_for_bounds(*_window_bounds(cell))

    bounds = _window_bounds(NativeWindow(row0, col0, row1, col1))
    template = gridcells.lattice_grid_for_bounds(*bounds)
    tx0, ty0, tx1, ty1 = gridcells.transform_bounds_to_crs(bounds, crs)
    sliced = ds.isel(
        x=_padded_source_slice(ds["x"].values, tx0, tx1),
        y=_padded_source_slice(ds["y"].values, ty0, ty1),
    )
    try:
        return gridcells.to_epsg4326(sliced, template)
    except gridcells.SourceCrsRefused as exc:
        if exc.dataset is not None:
            raise
        raise gridcells.SourceCrsRefused(
            dataset=dataset,
            declared_crs=exc.declared_crs or declared_text,
            reason=exc.reason,
        ) from exc


def source_extent(ds) -> SourceExtent:
    """The source array's integer place on the global lattice, from its OWN coordinates.

    Raises `OffLattice` for a y-ascending source, coordinates that are not lattice pixel centres, a step
    that is not the lattice pitch, or an extent that leaves the lattice.
    """
    y = np.asarray(ds["y"].values, dtype=float)
    x = np.asarray(ds["x"].values, dtype=float)
    if y.size == 0 or x.size == 0:
        raise OffLattice("source has no coordinates")
    if y.size > 1 and not bool(np.all(np.diff(y) < 0)):
        raise OffLattice("source y is not descending (y ascending)")
    if x.size > 1 and not bool(np.all(np.diff(x) > 0)):
        raise OffLattice("source x is not ascending")

    pitch = tier_contract.LATTICE_PITCH_DEG
    ry = (90.0 - float(y[0])) / pitch - 0.5
    rx = (float(x[0]) + 180.0) / pitch - 0.5
    if abs(ry - round(ry)) > EDGE_TOL_PX or abs(rx - round(rx)) > EDGE_TOL_PX:
        raise OffLattice("source coordinates are off the global lattice")
    if y.size > 1 and abs((float(y[0]) - float(y[1])) - pitch) > _STEP_TOL_DEG:
        raise OffLattice("source y step is not the lattice pitch")
    if x.size > 1 and abs((float(x[1]) - float(x[0])) - pitch) > _STEP_TOL_DEG:
        raise OffLattice("source x step is not the lattice pitch")

    row_offset = int(round(ry))
    col_offset = int(round(rx))
    if row_offset < 0 or row_offset + int(y.size) > tier_contract.LATTICE_ROWS:
        raise OffLattice("source rows leave the lattice")
    if col_offset < 0 or col_offset + int(x.size) > tier_contract.LATTICE_COLS:
        raise OffLattice("source columns leave the lattice")
    return SourceExtent(row_offset, col_offset, int(y.size), int(x.size))


def source_window_slice(extent: SourceExtent, win: NativeWindow) -> tuple[int, int, int, int] | None:
    """The source-local (row0, row1, col0, col1) covering `win` intersected with the source extent."""
    r0 = max(win.row0, extent.row_offset)
    r1 = min(win.row1, extent.row_offset + extent.src_rows)
    c0 = max(win.col0, extent.col_offset)
    c1 = min(win.col1, extent.col_offset + extent.src_cols)
    if r1 <= r0 or c1 <= c0:
        return None
    return (r0 - extent.row_offset, r1 - extent.row_offset, c0 - extent.col_offset, c1 - extent.col_offset)


def read_source_copy(layer: str, ds, extent: SourceExtent, win: NativeWindow) -> SourceCopy | None:
    """Read, decode and encode the window's pixels from an OPEN source.

    Read in slabs of `_SLAB_ROWS` rows and encoded slab by slab, so the float64 intermediate is bounded to
    one slab rather than the whole window; the returned encoded array is the only O(px) allocation.
    """
    _validate_layer(layer)
    window_slice = source_window_slice(extent, win)
    if window_slice is None:
        return None
    lr0, lr1, lc0, lc1 = window_slice
    rows = lr1 - lr0
    cols = lc1 - lc0
    values = np.empty((rows, cols), dtype=np.dtype(NATIVE_DTYPE[layer]))
    unencodable = 0
    for start in range(0, rows, _SLAB_ROWS):
        stop = min(start + _SLAB_ROWS, rows)
        slab = ds.isel(y=slice(lr0 + start, lr0 + stop), x=slice(lc0, lc1))
        encoded, count = encode_native(layer, slab)
        unencodable += count
        values[start:stop] = encoded
    return SourceCopy(
        values=values,
        unencodable_px=unencodable,
        row=extent.row_offset + lr0,
        col=extent.col_offset + lc0,
    )


# ── the native encoding ──────────────────────────────────────────────────────────────────────────────────


def _encode_tcl(a: np.ndarray) -> tuple[np.ndarray, int]:
    out = np.full(a.shape, NATIVE_FILL["tcl"], dtype=np.uint8)
    finite = np.isfinite(a)
    out[~finite] = 0  # the source's own absence value: a calculated "no loss"
    integral = finite & (a == np.floor(a))
    ok = integral & (a >= 0.0) & (a <= 254.0)
    out[ok] = a[ok].astype(np.uint8)
    return out, int(np.count_nonzero(finite & ~ok))


def _encode_alerts(a: np.ndarray, confidence: np.ndarray) -> tuple[np.ndarray, int]:
    out = np.full(a.shape, NATIVE_FILL["alerts"], dtype=np.uint16)
    finite = np.isfinite(a) & np.isfinite(confidence)
    out[~finite] = 0  # either component non-finite: a calculated "no alert"
    classes = np.zeros(a.shape, dtype=np.uint16)
    for code, klass in ALERT_CONF_CLASS.items():
        classes[confidence == float(code)] = klass
    in_class = np.zeros(a.shape, dtype=bool)
    for code in ALERT_CONF_CLASS:
        in_class |= confidence == float(code)
    days_ok = (a == np.floor(a)) & (a >= 0.0) & (a <= float(ALERT_DAY_MAX))
    ok = finite & in_class & days_ok
    days = np.where(ok, a, 0.0).astype(np.uint16)
    out[ok] = (classes[ok] << 14) | days[ok]
    return out, int(np.count_nonzero(finite & ~ok))


def _encode_presence(a: np.ndarray) -> tuple[np.ndarray, int]:
    out = np.zeros(a.shape, dtype=np.uint8)
    out[np.isfinite(a) & (a > 0.0)] = 1
    return out, 0


def _layer_arrays(layer: str, src):
    """The layer's arrays from an OPEN source, with the data variable chosen BY NAME.

    `gridcells._extract_layer_arrays` takes `next(iter(ds.data_vars))` for the non-alert layers, and the
    local TCL/SBTN/JRC zarrs carry TWO data vars (`band_data` and a scalar `spatial_ref`) whose ORDER
    varies between processes: when `spatial_ref` comes first, every read decodes the scalar and
    `_prepare_plane` refuses it (`Expected exactly x/y dims after squeeze, got dims=()`). The name used
    here is the one the analysis reads (`datasets._EXPECTED_VAR`: `band_data` by default; the alert layers
    are named by `_extract_layer_arrays` itself), so the pick never depends on the store's var order.
    `gridcells` itself is untouched.
    """
    ds_key = LAYER_DS_KEYS[layer]
    if ds_key == LAYER_DS_KEYS["alerts"]:  # alert_date + confidence are already selected by name there
        return gridcells._extract_layer_arrays(src, ds_key)
    var = datasets._EXPECTED_VAR.get(ds_key, "band_data")
    if var not in src.data_vars:
        return gridcells.LayerArrays(primary=None, confidence=None, empty=True)
    return gridcells._extract_layer_arrays(src[[var]], ds_key)


def encode_native(layer: str, src) -> tuple[np.ndarray, int]:
    """Encode a source window into the native table: `(values, unencodable_px)`.

    Every row of the table is a direct reading of the analysis predicate: SBTN/JRC are
    `isfinite & > 0`, TCL is the loss code 0..254, Alerts packs the confidence class and the alert day.
    A value the encoding cannot hold (TCL > 254, negative or fractional; an Alerts confidence outside
    {0, 2, 3, 4}; an alert day > 16,382, negative or fractional) is written as FILL and counted: it never
    becomes a calculated 0.
    """
    _validate_layer(layer)
    arrays = _layer_arrays(layer, src)
    if arrays.primary is None:
        raise ValueError(f"vizgrid source for {layer!r} holds no layer array")
    plane = gridcells._prepare_plane(arrays.primary)
    values = np.asarray(plane.arr, dtype=float)
    if layer == "alerts":
        if arrays.confidence is None:
            raise ValueError("vizgrid alerts source holds no confidence array")
        confidence = np.asarray(gridcells._prepare_plane(arrays.confidence).arr, dtype=float)
        if confidence.shape != values.shape:
            raise ValueError("alerts alert_date/confidence planes are not co-registered")
        return _encode_alerts(values, confidence)
    if layer in ("tcl", "eftcl"):
        return _encode_tcl(values)
    return _encode_presence(values)


# ── reading ──────────────────────────────────────────────────────────────────────────────────────────────


def _is_store(store: Path) -> bool:
    return (store / "zarr.json").is_file()


def _read_store_attrs(store: Path) -> dict | None:
    path = store / "zarr.json"
    if not path.is_file():
        return None
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    attributes = document.get("attributes") if isinstance(document, dict) else None
    return attributes if isinstance(attributes, dict) else None


def _read_native_from_array(
    array, layer: str, win: NativeWindow, damaged: list | None = None
) -> np.ndarray:
    """The window's pixels read from an ALREADY-OPEN native array; FILL means not calculated.

    `evaluate_chunk` opens the native store once for a whole coarse chunk and resolves every edge
    cell through this helper, instead of one `zarr.open_array` per edge cell (up to 512*512 of them).
    A missing, deleted or undecodable chunk reads as fill; an undecodable one is appended to `damaged`
    as `(R, C)`. It is never deleted or repaired here.
    """
    fill = NATIVE_FILL[layer]
    dtype = np.dtype(NATIVE_DTYPE[layer])
    out = np.full((win.row1 - win.row0, win.col1 - win.col0), fill, dtype=dtype)
    for R, C in chunks_meeting(win):
        r0 = max(win.row0, R * CHUNK)
        r1 = min(win.row1, (R + 1) * CHUNK)
        c0 = max(win.col0, C * CHUNK)
        c1 = min(win.col1, (C + 1) * CHUNK)
        try:
            block = np.asarray(array[r0:r1, c0:c1])
        except Exception:  # noqa: BLE001 — an unreadable chunk is not calculated, and is reported
            if damaged is not None:
                damaged.append((R, C))
            continue
        out[r0 - win.row0 : r1 - win.row0, c0 - win.col0 : c1 - win.col0] = block
    return out


def read_native(
    cfg,
    layer: str,
    edition: str,
    win: NativeWindow,
    *,
    damaged: list | None = None,
) -> np.ndarray:
    """The window's native pixels; FILL means not calculated.

    A missing chunk, a deleted chunk and an undecodable chunk all read as fill. A chunk that cannot be
    decoded is appended to `damaged` as `(R, C)`; it is never deleted or repaired here.
    """
    _validate_identity(layer, edition)
    fill = NATIVE_FILL[layer]
    dtype = np.dtype(NATIVE_DTYPE[layer])
    out = np.full((win.row1 - win.row0, win.col1 - win.col0), fill, dtype=dtype)
    store = store_dir(cfg, layer, edition, 1)
    if not _is_store(store):
        return out
    try:
        array = zarr.open_array(str(store), mode="r")
    except Exception:  # noqa: BLE001 — a store that cannot be opened is not calculated
        return out
    return _read_native_from_array(array, layer, win, damaged)


def _window_stored(cfg, layer: str, edition: str, attrs: Mapping, win: NativeWindow) -> bool:
    """`already_stored`: every pixel of the window INTERSECTED WITH THE RECORDED SOURCE EXTENT is non-fill.

    Pixels outside the source extent are never written, so they can never force a re-copy. A pixel
    the encoding cannot hold is written as fill, so a window containing one is copied again on every call;
    that is deliberate: the array cannot distinguish a written fill from an unwritten one, and
    the served data holds no such value.
    """
    row_offset = int(attrs["row_offset"])
    col_offset = int(attrs["col_offset"])
    r0 = max(win.row0, row_offset)
    r1 = min(win.row1, row_offset + int(attrs["src_rows"]))
    c0 = max(win.col0, col_offset)
    c1 = min(win.col1, col_offset + int(attrs["src_cols"]))
    if r1 <= r0 or c1 <= c0:
        return True
    block = read_native(cfg, layer, edition, NativeWindow(r0, c0, r1, c1))
    return bool(np.all(block != NATIVE_FILL[layer]))
