# SPDX-License-Identifier: Apache-2.0

"""Coarse-tier layout and aggregation (pure).

The lane layout of a coarse chunk (per-year loss lanes, alert-class lanes and flag lanes) and the pure
aggregation of one native chunk into per-cell partial lanes.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Mapping

import numpy as np

from app.core import datasets
from app.core.vizgrid_native import _read_store_attrs
from app.core.vizgrid_store import NATIVE_FILL, store_dir, _validate_layer


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# coarse tiers
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

ALERT_CLASSES: tuple[str, ...] = ("nominal", "high", "highest")


DEFAULT_ALERT_CLASSES = frozenset({"high", "highest"})
HORIZON_FIRST_YEAR = 2015
COARSE_DTYPE = "uint32"
COARSE_FILL = 0
_TCL_PRE2020_MAX = 19


@dataclass(frozen=True)
class LaneLayout:
    """One layer's coarse lane order, recorded once in the store's attrs."""

    layer: str
    names: tuple[str, ...]
    tcl_last_code: int | None
    horizon: tuple[int, int] | None


def _is_flag_lane(name: str) -> bool:
    """A flag lane reduces by OR; every other lane (cov and the count lanes) reduces by SUM."""
    return name == "ymask" or name.startswith("m_")


def _lane(name: str, layout: LaneLayout) -> int:
    return layout.names.index(name)


def lane_layout(
    layer: str,
    *,
    tcl_last_code: int | None = None,
    alerts_last_year: int | None = None,
) -> LaneLayout:
    """The lane order of one layer's coarse store.

    TCL: `cov`, `ymask` (bit code-1 for codes 1..T), `n_pre2020` (codes 1..19), `n_2020`..`n_<2000+T>`.
    Alerts: `cov`, one month mask per class over H = 2015..Y_last, `n_2015`..`n_<Y_last>` (class >= high).
    SBTN/JRC: `cov`, `n`.
    """
    _validate_layer(layer)
    if layer in ("tcl", "eftcl"):
        if tcl_last_code is None:
            raise ValueError(f"the {layer} lane layout needs tcl_last_code")
        last = int(tcl_last_code)
        if last < 1:
            raise ValueError(f"tcl_last_code must be >= 1, got {tcl_last_code!r}")
        if last > 32:
            raise ValueError(
                f"tcl_last_code {last} > 32: `ymask` is ONE u32 lane, so a later code needs a "
                "change to the stored lane layout"
            )
        if layer == "eftcl":
            # one exact count lane per code 1..T: a look-back window may split 2001-2019
            names = ["cov", "ymask"] + [f"n_{2000 + code}" for code in range(1, last + 1)]
        else:
            names = ["cov", "ymask", "n_pre2020"]
            names += [f"n_{2000 + code}" for code in range(20, last + 1)]
        return LaneLayout(layer, tuple(names), last, None)
    if layer == "alerts":
        if alerts_last_year is None:
            raise ValueError("the alerts lane layout needs alerts_last_year")
        last_year = int(alerts_last_year)
        if last_year < HORIZON_FIRST_YEAR:
            raise ValueError(
                f"alerts_last_year must be >= {HORIZON_FIRST_YEAR}, got {alerts_last_year!r}"
            )
        years = last_year - 2014
        masks = -(-12 * years // 32)
        names = ["cov"]
        for klass in ALERT_CLASSES:
            names += [f"m_{klass}_{k}" for k in range(masks)]
        names += [f"n_{year}" for year in range(HORIZON_FIRST_YEAR, last_year + 1)]
        return LaneLayout(layer, tuple(names), None, (HORIZON_FIRST_YEAR, last_year))
    return LaneLayout(layer, ("cov", "n"), None, None)


def layout_from_attrs(attrs: Mapping) -> LaneLayout:
    """Read back the lane order a coarse store recorded at creation."""
    layer = attrs.get("layer")
    names = attrs.get("lanes")
    if not isinstance(layer, str) or not isinstance(names, (list, tuple)) or not names:
        raise ValueError("coarse store attrs carry no lane layout")
    horizon = attrs.get("horizon")
    if horizon is not None:
        horizon = (int(horizon[0]), int(horizon[1]))
    tcl_last_code = attrs.get("tcl_last_code")
    return LaneLayout(layer, tuple(str(name) for name in names), tcl_last_code, horizon)


def _new_layout(layer: str) -> LaneLayout:
    """The layout a NEW coarse store is created with: T from the encoding ceiling,
    Y_last = the UTC calendar year of creation."""
    if layer == "tcl":
        return lane_layout(
            "tcl", tcl_last_code=int(datasets._ENCODING_CEILING[("tcl_zarr", "band_data")])
        )
    if layer == "eftcl":
        return lane_layout(
            "eftcl", tcl_last_code=int(datasets._ENCODING_CEILING[("filtered_tcl_zarr", "band_data")])
        )
    if layer == "alerts":
        return lane_layout("alerts", alerts_last_year=datetime.now(timezone.utc).year)
    return lane_layout(layer)


def _layout_for(cfg, layer: str, edition: str, factor: int) -> LaneLayout:
    """The lane layout a coarse tier is read/written with: the STORE's recorded one when it exists,
    else the layout a new store would be created with (`_new_layout`).

    `ensure_coarse` records the layout in the store's attrs at creation, so a job's coarse tile encoded
    by a refused pass must be decoded with the SAME layout; this is that one reader.
    """
    attrs = _read_store_attrs(store_dir(cfg, layer, edition, factor))
    if attrs is not None:
        try:
            return layout_from_attrs(attrs)
        except ValueError:
            pass
    return _new_layout(layer)


# ── aggregation (pure) ───────────────────────────────────────────────────────────────────────────────────


@dataclass
class CoarseTile:
    """One 512 x 512 cell coarse chunk: `lanes[..., 0]` is `cov` (0 = not calculated)."""

    factor: int
    R: int
    C: int
    lanes: np.ndarray
    layout: LaneLayout


class CoarseUnreadable(RuntimeError):
    """An existing coarse chunk file could not be decoded."""


def _aggregate_native_chunk_full(
    layer: str,
    layout: LaneLayout,
    values: np.ndarray,
    r0: int,
    c0: int,
    factor: int,
) -> tuple[dict[tuple[int, int], np.ndarray], int]:
    """One native chunk (global origin r0, c0) -> per-cell partial lanes (int64) + unrepresentable px."""
    _validate_layer(layer)
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    source = np.asarray(values)
    if source.ndim != 2:
        raise ValueError("aggregate_native_chunk needs a 2-D native chunk")
    h, w = source.shape
    count = len(layout.names)
    if h == 0 or w == 0:
        return {}, 0
    v = source.astype(np.int64)
    rows = int(r0) + np.arange(h, dtype=np.int64)
    cols = int(c0) + np.arange(w, dtype=np.int64)
    cell_rows = rows // factor
    cell_cols = cols // factor
    r_min, r_max = int(cell_rows.min()), int(cell_rows.max())
    c_min, c_max = int(cell_cols.min()), int(cell_cols.max())
    n_r, n_c = r_max - r_min + 1, c_max - c_min + 1
    n_cell = n_r * n_c
    flat = ((cell_rows - r_min)[:, None] * n_c + (cell_cols - c_min)[None, :]).ravel()
    out = np.zeros((n_cell, count), dtype=np.int64)

    def add(name: str, mask: np.ndarray) -> None:
        col = np.bincount(flat[np.asarray(mask).ravel()], minlength=n_cell)
        out[:, _lane(name, layout)] += col.astype(np.int64)

    def or_bits(name: str, indices: np.ndarray, bits: np.ndarray) -> None:
        np.bitwise_or.at(out[:, _lane(name, layout)], indices, bits)

    if layer in ("tcl", "eftcl"):
        fill = NATIVE_FILL[layer]
        last = int(layout.tcl_last_code)
        calculated = v != fill
        representable = calculated & (v <= last)
        unrepresentable = int(np.count_nonzero(calculated & (v > last)))
        add("cov", representable)
        lost = representable & (v >= 1)
        if lost.any():
            or_bits("ymask", flat[lost.ravel()], np.int64(1) << (v[lost] - 1))
        if layer == "tcl":
            add("n_pre2020", representable & (v >= 1) & (v <= _TCL_PRE2020_MAX))
        for code in range(1 if layer == "eftcl" else 20, last + 1):
            name = f"n_{2000 + code}"
            if name in layout.names:
                add(name, representable & (v == code))
    elif layer == "alerts":
        if layout.horizon is None:
            raise ValueError("an alerts lane layout needs a horizon")
        last_year = int(layout.horizon[1])
        max_day = (date(last_year, 12, 31) - datasets._ALERTS_EPOCH).days
        calculated = v != NATIVE_FILL["alerts"]
        klass = (v >> 14) & 0x3
        day = v & 0x3FFF
        representable = calculated & (day <= max_day)
        unrepresentable = int(np.count_nonzero(calculated & (day > max_day)))
        add("cov", representable)
        alert = representable & (klass >= 1) & (day >= 1)
        if alert.any():
            alert_day = day[alert]
            # The epoch comes from the one source (`datasets._ALERTS_EPOCH`), never a literal.
            stamps = np.datetime64(datasets._ALERTS_EPOCH) + alert_day.astype("timedelta64[D]")
            years = stamps.astype("datetime64[Y]").astype(np.int64) + 1970
            months = (stamps.astype("datetime64[M]").astype(np.int64) % 12) + 1
            k = 12 * (years - HORIZON_FIRST_YEAR) + (months - 1)
            klass_alert = klass[alert]
            index = flat[alert.ravel()]
            for klass_name, code in (("nominal", 1), ("high", 2), ("highest", 3)):
                selected = klass_alert == code
                if not selected.any():
                    continue
                kk = k[selected]
                ii = index[selected]
                for lane_no in np.unique(kk // 32):
                    name = f"m_{klass_name}_{int(lane_no)}"
                    if name not in layout.names:
                        continue
                    sub = (kk // 32) == lane_no
                    or_bits(name, ii[sub], np.int64(1) << (kk[sub] % 32))
            years_all = np.zeros(v.shape, dtype=np.int64)
            years_all[alert] = years
            high = alert & (klass >= 2)
            for year in np.unique(years_all[high]):
                name = f"n_{int(year)}"
                if name in layout.names:
                    add(name, high & (years_all == year))
    else:
        calculated = v != NATIVE_FILL[layer]
        unrepresentable = 0
        add("cov", calculated)
        add("n", calculated & (v == 1))

    result: dict[tuple[int, int], np.ndarray] = {}
    for i in range(n_cell):
        result[(r_min + i // n_c, c_min + i % n_c)] = out[i]
    return result, unrepresentable


def aggregate_native_chunk(
    layer: str,
    layout: LaneLayout,
    values: np.ndarray,
    r0: int,
    c0: int,
    factor: int,
) -> dict[tuple[int, int], np.ndarray]:
    """Pure: one native chunk (global origin r0, c0) -> per-cell partial lanes, keyed by global (R, C)."""
    result, _unrepresentable = _aggregate_native_chunk_full(layer, layout, values, r0, c0, factor)
    return result


def combine_partials(layout: LaneLayout, parts) -> np.ndarray:
    """Combine one cell's partial lanes: SUM for cov/count lanes, OR for flags.

    Raises `ValueError` when a lane would exceed the u32 maximum (2**32 - 1), the store's bound.
    """
    total = np.zeros(len(layout.names), dtype=np.int64)
    for arr in parts:
        partial = np.asarray(arr, dtype=np.int64)
        if partial.shape != total.shape:
            raise ValueError(
                f"partial lane vector must carry {total.shape[0]} lanes, got {partial.shape}"
            )
        for i, name in enumerate(layout.names):
            if _is_flag_lane(name):
                total[i] |= partial[i]
            else:
                total[i] += partial[i]
    if np.any(total > 2**32 - 1):
        raise ValueError("a lane exceeds the u32 maximum (2**32 - 1)")
    if np.any(total < 0):
        raise ValueError("a lane is below zero")
    return total
