# SPDX-License-Identifier: Apache-2.0

"""Selection and evaluation (pure).

A `Selection` (loss years and alert classes/days) and the evaluation of coarse lanes, native pixels or a
whole chunk against it, giving a state and a band per cell.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Mapping

import numpy as np
import zarr

from app.core import datasets
from app.core import vizgrid_coarse_store
from app.core.vizgrid_coarse import (
    ALERT_CLASSES, CoarseTile, DEFAULT_ALERT_CLASSES, HORIZON_FIRST_YEAR, _lane, LaneLayout,
)
from app.core.vizgrid_ensure import _keep_native_keys, _read_native_window_j
from app.core.vizgrid_native import _is_store, _read_native_from_array
from app.core.vizgrid_store import CHUNK, NATIVE_FILL, store_dir, _validate_identity, _validate_layer
from app.tier_contract import NativeWindow


# ── selection and evaluation (pure) ──────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Selection:
    """A user selection: TCL codes (year - 2000), an inclusive alert day range, and the class set."""

    tcl_codes: frozenset[int]
    alert_day_lo: int
    alert_day_hi: int
    alert_classes: frozenset[str] = DEFAULT_ALERT_CLASSES
    alert_latest_day: int | None = None
    # the eftcl look-back layer's own year codes (year - 2000); empty = the layer is not requested
    ef_tcl_codes: frozenset[int] = frozenset()


def default_selection(tcl_last_year: int, alert_latest_day: int) -> Selection:
    """TCL 2021..tcl_last_year; Alerts 1 Jan (tcl_last_year + 1)..alert_latest_day; high+highest."""
    tcl_last_year = int(tcl_last_year)
    latest = int(alert_latest_day)
    codes = frozenset(range(2021 - 2000, tcl_last_year - 2000 + 1))
    lo = (date(tcl_last_year + 1, 1, 1) - datasets._ALERTS_EPOCH).days
    return Selection(codes, int(lo), latest, DEFAULT_ALERT_CLASSES, latest)


def selection_from_date_filter(
    df,
    *,
    default: Selection,
    alert_classes: frozenset[str] | None = None,
) -> Selection:
    """The adapter from the ONE date parser (`render._parse_date_filter`) to a `Selection`.

    `alert_classes` overrides the default's class set (the request's `conf` list). `None` keeps the
    default's set, so every existing caller is unchanged.
    """
    if df is None:
        return default if alert_classes is None else Selection(
            default.tcl_codes,
            default.alert_day_lo,
            default.alert_day_hi,
            alert_classes,
            default.alert_latest_day,
            default.ef_tcl_codes,
        )
    codes = default.tcl_codes if df.tcl_codes is None else frozenset(int(c) for c in df.tcl_codes)
    lo = default.alert_day_lo if df.alert_day_lo is None else int(df.alert_day_lo)
    hi = default.alert_day_hi if df.alert_day_hi is None else int(df.alert_day_hi)
    classes = default.alert_classes if alert_classes is None else alert_classes
    return Selection(codes, lo, hi, classes, default.alert_latest_day, default.ef_tcl_codes)


@dataclass
class LayerEval:
    """The evaluation of one layer over one coarse chunk. Edge cells are left unresolved here."""

    positive: np.ndarray
    band: np.ndarray
    highest: np.ndarray | None
    density_exact: bool
    edge_cells: np.ndarray
    # the exact positive-pixel count per cell behind `band`; None when the band is not exact
    counts: np.ndarray | None = None


def _alert_year_aligned(sel: Selection) -> bool:
    """Exact density needs 1 Jan Y1 -> 31 Dec Y2, or 1 Jan Y1 -> the edition's end."""
    lo = max(int(sel.alert_day_lo), (date(HORIZON_FIRST_YEAR, 1, 1) - datasets._ALERTS_EPOCH).days)
    hi = int(sel.alert_day_hi)
    start = datasets._ALERTS_EPOCH + timedelta(days=lo)
    if (start.month, start.day) != (1, 1):
        return False
    if sel.alert_latest_day is not None and hi >= int(sel.alert_latest_day):
        return True
    end = datasets._ALERTS_EPOCH + timedelta(days=hi)
    return (end.month, end.day) == (12, 31)


def density_exact(layer: str, layout: LaneLayout, sel: Selection) -> bool:
    """Is the band exact for this (layer, selection)?"""
    _validate_layer(layer)
    if layer in ("sbtn", "jrc", "eftcl"):
        return True   # eftcl keeps one exact count lane per year
    if layer == "tcl":
        before = {int(code) for code in sel.tcl_codes if int(code) < 20}
        if not before:
            return True
        return before == set(range(1, 20))
    if set(sel.alert_classes) != set(DEFAULT_ALERT_CLASSES):
        return False
    return _alert_year_aligned(sel)


def _month_masks(layout: LaneLayout, sel: Selection) -> tuple[np.ndarray, np.ndarray]:
    """The bit masks of fully selected months and of edge months, over the layout's horizon.

    Invariant: `sel.alert_latest_day` must be the latest alert day OF THE EDITION THE NATIVE WAS
    AGGREGATED FROM. No stored native pixel may carry a later day; a stale/early caller value would make
    the month containing it read as fully selected while pixels past the caller's value exist, i.e. it
    yields OVER-SELECTION. Callers resolve the pin from the same source the native was aggregated from.
    """
    if layout.horizon is None:
        raise ValueError("an alerts lane layout needs a horizon")
    first_year, last_year = layout.horizon
    years = last_year - 2014
    masks = -(-12 * years // 32)
    full = np.zeros(masks, dtype=np.uint32)
    edge = np.zeros(masks, dtype=np.uint32)
    lo = max(int(sel.alert_day_lo), (date(first_year, 1, 1) - datasets._ALERTS_EPOCH).days)
    hi = int(sel.alert_day_hi)
    edition_end = None if sel.alert_latest_day is None else int(sel.alert_latest_day)
    for k in range(12 * years):
        year = first_year + k // 12
        month = k % 12 + 1
        first = (date(year, month, 1) - datasets._ALERTS_EPOCH).days
        if month == 12:
            last = (date(year + 1, 1, 1) - datasets._ALERTS_EPOCH).days - 1
        else:
            last = (date(year, month + 1, 1) - datasets._ALERTS_EPOCH).days - 1
        effective_last = last if edition_end is None else min(last, edition_end)
        if first > hi or last < lo:
            continue
        if lo <= first and effective_last <= hi:
            full[k // 32] |= np.uint32(1 << (k % 32))
        else:
            edge[k // 32] |= np.uint32(1 << (k % 32))
    return full, edge


def _band_from_counts(counts: np.ndarray, cov: np.ndarray, positive: np.ndarray) -> np.ndarray:
    """Band 1 when 10n < cov; 2 when 10n >= cov and 5n <= 2cov; 3 when 5n > 2cov."""
    band = np.zeros(counts.shape, dtype=np.uint8)
    selected = positive & (cov > 0)
    band[selected & (10 * counts < cov)] = 1
    band[selected & (10 * counts >= cov) & (5 * counts <= 2 * cov)] = 2
    band[selected & (5 * counts > 2 * cov)] = 3
    return band


def evaluate_lanes(layer: str, tile: CoarseTile, sel: Selection) -> LayerEval:
    """Pure: positivity, density band and `highest` from the lanes; edge cells are left unresolved."""
    _validate_layer(layer)
    layout = tile.layout
    lanes = np.asarray(tile.lanes)
    shape = lanes.shape[:2]
    cov = lanes[..., 0].astype(np.int64)
    positive = np.zeros(shape, dtype=bool)
    edge = np.zeros(shape, dtype=bool)
    highest: np.ndarray | None = None
    counts = np.zeros(shape, dtype=np.int64)
    exact = density_exact(layer, layout, sel)

    if layer == "tcl":
        mask = lanes[..., _lane("ymask", layout)].astype(np.int64)
        selected_bits = 0
        for code in sel.tcl_codes:
            if 1 <= int(code) <= 32:
                selected_bits |= 1 << (int(code) - 1)
        positive = (mask & np.int64(selected_bits)) != 0
        if all(int(code) in sel.tcl_codes for code in range(1, 20)):
            counts += lanes[..., _lane("n_pre2020", layout)].astype(np.int64)
        for code in sel.tcl_codes:
            if int(code) >= 20:
                name = f"n_{2000 + int(code)}"
                if name in layout.names:
                    counts += lanes[..., _lane(name, layout)].astype(np.int64)
    elif layer == "eftcl":
        mask = lanes[..., _lane("ymask", layout)].astype(np.int64)
        selected_bits = 0
        for code in sel.ef_tcl_codes:
            if 1 <= int(code) <= 32:
                selected_bits |= 1 << (int(code) - 1)
        positive = (mask & np.int64(selected_bits)) != 0
        for code in sel.ef_tcl_codes:
            name = f"n_{2000 + int(code)}"
            if name in layout.names:
                counts += lanes[..., _lane(name, layout)].astype(np.int64)
    elif layer in ("sbtn", "jrc"):
        counts = lanes[..., _lane("n", layout)].astype(np.int64)
        positive = counts > 0
    else:
        if layout.horizon is None:
            raise ValueError("an alerts tile needs a horizon")
        first_year, last_year = layout.horizon
        years = last_year - 2014
        masks = -(-12 * years // 32)
        full, edge_mask = _month_masks(layout, sel)
        selected_classes = [klass for klass in ALERT_CLASSES if klass in sel.alert_classes]
        any_full = np.zeros(shape, dtype=bool)
        any_edge = np.zeros(shape, dtype=bool)
        highest_full = np.zeros(shape, dtype=bool)
        highest_edge = np.zeros(shape, dtype=bool)
        for klass in selected_classes:
            base = _lane(f"m_{klass}_0", layout)
            block = lanes[..., base : base + masks].astype(np.int64)
            any_full |= ((block & full[None, None, :]) != 0).any(axis=-1)
            any_edge |= ((block & edge_mask[None, None, :]) != 0).any(axis=-1)
            if klass == "highest":
                highest_full = ((block & full[None, None, :]) != 0).any(axis=-1)
                highest_edge = ((block & edge_mask[None, None, :]) != 0).any(axis=-1)
        positive = any_full
        edge = (~any_full) & any_edge
        # A cell positive through a full month whose only highest-class bit is in an edge month
        # must still resolve `highest` from the stored native; `highest_full` alone would answer False.
        edge |= highest_edge & ~highest_full
        highest = highest_full.copy()
        if exact:
            lo = max(int(sel.alert_day_lo), (date(first_year, 1, 1) - datasets._ALERTS_EPOCH).days)
            start = datasets._ALERTS_EPOCH + timedelta(days=lo)
            if sel.alert_latest_day is not None and int(sel.alert_day_hi) >= int(sel.alert_latest_day):
                end = datasets._ALERTS_EPOCH + timedelta(days=int(sel.alert_latest_day))
            else:
                end = datasets._ALERTS_EPOCH + timedelta(days=int(sel.alert_day_hi))
            for year in range(start.year, end.year + 1):
                name = f"n_{year}"
                if name in layout.names:
                    counts += lanes[..., _lane(name, layout)].astype(np.int64)

    if exact:
        band = _band_from_counts(counts, cov, positive)
    else:
        band = np.zeros(shape, dtype=np.uint8)
        band[positive] = 3
    return LayerEval(positive, band, highest, exact, edge, counts if exact else None)


def evaluate_native(
    layer: str,
    values: np.ndarray,
    sel: Selection,
    *,
    alerts_last_year: int | None = None,
) -> tuple[np.ndarray, np.ndarray | None]:
    """Pure, f = 1: `(positive, highest)` per native pixel.

    `alerts_last_year` is the coarse store's horizon end. When given, the same representability
    rule the lanes apply is applied here: a day past 31 Dec of that year, a day below 1 (no date)
    or a day before the horizon's first year never marks a cell positive, so edge resolution
    cannot disagree with the coarse semantics.
    """
    _validate_layer(layer)
    v = np.asarray(values).astype(np.int64)
    if layer == "tcl":
        codes = np.asarray(sorted(int(code) for code in sel.tcl_codes), dtype=np.int64)
        if codes.size == 0:
            return np.zeros(v.shape, dtype=bool), None
        return (v != NATIVE_FILL["tcl"]) & np.isin(v, codes), None
    if layer == "eftcl":
        codes = np.asarray(sorted(int(code) for code in sel.ef_tcl_codes), dtype=np.int64)
        if codes.size == 0:
            return np.zeros(v.shape, dtype=bool), None
        return (v != NATIVE_FILL["eftcl"]) & np.isin(v, codes), None
    if layer in ("sbtn", "jrc"):
        return v == 1, None
    klass = (v >> 14) & 0x3
    day = v & 0x3FFF
    class_ok = np.zeros(v.shape, dtype=bool)
    for code, name in ((1, "nominal"), (2, "high"), (3, "highest")):
        if name in sel.alert_classes:
            class_ok |= klass == code
    representable = v != NATIVE_FILL["alerts"]
    lo = int(sel.alert_day_lo)
    if alerts_last_year is not None:
        max_day = (date(int(alerts_last_year), 12, 31) - datasets._ALERTS_EPOCH).days
        representable = representable & (day <= max_day) & (day >= 1)
        lo = max(lo, (date(HORIZON_FIRST_YEAR, 1, 1) - datasets._ALERTS_EPOCH).days)
    positive = representable & (day >= lo) & (day <= int(sel.alert_day_hi)) & class_ok
    return positive, positive & (klass == 3)


def eftcl_latest_code(source, sel: Selection) -> np.ndarray:
    """u8 per cell: the latest selected eftcl loss-year code (year - 2000), 0 = none.

    `source` is a native window (an array of year codes) or a coarse tile (ymask lane; code = bit
    index + 1, the bit rule of `evaluate_lanes`). Both reuse `sel.ef_tcl_codes`.
    """
    if isinstance(source, CoarseTile):
        lanes = np.asarray(source.lanes)
        mask = lanes[..., _lane("ymask", source.layout)].astype(np.int64)
        selected_bits = 0
        for code in sel.ef_tcl_codes:
            if 1 <= int(code) <= 32:
                selected_bits |= 1 << (int(code) - 1)
        hit = mask & np.int64(selected_bits)
        out = np.zeros(hit.shape, dtype=np.uint8)
        for bit in range(32):
            out[(hit >> bit) & 1 == 1] = bit + 1
        return out
    v = np.asarray(source).astype(np.int64)
    positive, _ = evaluate_native("eftcl", v, sel)
    return np.where(positive, v, 0).astype(np.uint8)


def share_code(counts: np.ndarray, cov: np.ndarray) -> np.ndarray:
    """u8 per cell: the positive share of the cell's calculated pixels, ceil(255 * counts / cov); 0 = not known.

    Rounded UP, so a share that is present is never served as 0. A count above cov is clamped to 255.
    """
    counts = np.asarray(counts).astype(np.int64)
    cov = np.asarray(cov).astype(np.int64)
    known = (counts > 0) & (cov > 0)
    code = -(-(255 * counts) // np.where(cov > 0, cov, 1))
    return np.where(known, np.clip(code, 1, 255), 0).astype(np.uint8)


def eftcl_year_shares(tile: CoarseTile, sel: Selection) -> tuple[tuple[int, ...], np.ndarray]:
    """(years, u8[h, w, len(years)]): for each selected loss year, that year's `share_code` in each cell.

    The years are the selected eftcl years that have a count lane, ascending. Same lanes and the same selection
    as `evaluate_lanes`, so the per-year counts add up to the count behind the cell's band.
    """
    lanes = np.asarray(tile.lanes)
    cov = lanes[..., 0].astype(np.int64)
    years = tuple(
        2000 + code
        for code in sorted(int(c) for c in sel.ef_tcl_codes)
        if f"n_{2000 + code}" in tile.layout.names
    )
    out = np.zeros(cov.shape + (len(years),), dtype=np.uint8)
    for i, year in enumerate(years):
        out[..., i] = share_code(lanes[..., _lane(f"n_{year}", tile.layout)], cov)
    return years, out


def evaluate_chunk(
    cfg,
    layer: str,
    edition: str,
    factor: int,
    R: int,
    C: int,
    sel: Selection,
    *,
    win: NativeWindow | None = None,
    tile: CoarseTile | None = None,
    j_native: Mapping | None = None,
) -> LayerEval | None:
    """`read_coarse` + `evaluate_lanes` + edge resolution from STORED native (`read_native`).

    `None` = no coarse chunk file. Edge months are resolved only for cells whose full months decide
    nothing, and only from the store's native pixels (never the source). `tile` lets a caller that
    already read the chunk (the oracle's first step) hand the SAME tile to the edge resolution, so one
    chunk version is evaluated. `j_native` is the job table's native tiles: an edge cell
    whose native is held there reads the job table FIRST and the store second, so a session-only map's edge
    months resolve from the very pixels the pass computed.
    """
    factor = int(factor)
    if factor <= 1:
        raise ValueError("evaluate_chunk needs a coarse factor > 1 (f = 1 reads native)")
    _validate_identity(layer, edition)
    if tile is None:
        tile = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C)
    if tile is None:
        return None
    evaluation = evaluate_lanes(layer, tile, sel)
    if not bool(evaluation.edge_cells.any()):
        return evaluation
    native_store = store_dir(cfg, layer, edition, 1)
    has_j = bool(_keep_native_keys(j_native, layer, edition))
    if not _is_store(native_store) and not has_j:
        return evaluation
    last_year = tile.layout.horizon[1] if tile.layout.horizon is not None else None
    if has_j:
        # The job-native path reads per cell through the one preference rule (`_native_block_for`),
        # because the job tiles are not a zarr array. The store, when present, is opened ONCE here and
        # handed to `_read_native_window_j`, so an edge cell never reopens it.
        native_array = None
        if _is_store(native_store):
            try:
                native_array = zarr.open_array(str(native_store), mode="r")
            except Exception:  # noqa: BLE001 — an unopenable store contributes fill, as a read would
                native_array = None
        for local_r, local_c in np.argwhere(evaluation.edge_cells):
            cell_r = int(R) * CHUNK + int(local_r)
            cell_c = int(C) * CHUNK + int(local_c)
            r0, c0 = cell_r * factor, cell_c * factor
            r1, c1 = r0 + factor, c0 + factor
            if win is not None:
                r0, r1 = max(r0, win.row0), min(r1, win.row1)
                c0, c1 = max(c0, win.col0), min(c1, win.col1)
                if r1 <= r0 or c1 <= c0:
                    continue
            block = _read_native_window_j(
                cfg, layer, edition, NativeWindow(r0, c0, r1, c1), j_native, array=native_array
            )
            found, highest = evaluate_native(layer, block, sel, alerts_last_year=last_year)
            if not bool(evaluation.positive[local_r, local_c]) and bool(found.any()):
                evaluation.positive[local_r, local_c] = True
                evaluation.band[local_r, local_c] = 3
            if highest is not None and bool(highest.any()):
                evaluation.highest[local_r, local_c] = True
        return evaluation
    # The native store is opened ONCE for the whole coarse chunk; every edge cell reads its own
    # window from this one handle, instead of reopening the store per cell.
    try:
        native_array = zarr.open_array(str(native_store), mode="r")
    except Exception:  # noqa: BLE001 — a store that cannot be opened leaves the edge cells unresolved
        return evaluation
    for local_r, local_c in np.argwhere(evaluation.edge_cells):
        cell_r = int(R) * CHUNK + int(local_r)
        cell_c = int(C) * CHUNK + int(local_c)
        r0, c0 = cell_r * factor, cell_c * factor
        r1, c1 = r0 + factor, c0 + factor
        if win is not None:
            r0, r1 = max(r0, win.row0), min(r1, win.row1)
            c0, c1 = max(c0, win.col0), min(c1, win.col1)
            if r1 <= r0 or c1 <= c0:
                continue
        block = _read_native_from_array(native_array, layer, NativeWindow(r0, c0, r1, c1))
        found, highest = evaluate_native(layer, block, sel, alerts_last_year=last_year)
        if not bool(evaluation.positive[local_r, local_c]) and bool(found.any()):
            evaluation.positive[local_r, local_c] = True
            evaluation.band[local_r, local_c] = 3
        if highest is not None and bool(highest.any()):
            evaluation.highest[local_r, local_c] = True
    return evaluation
