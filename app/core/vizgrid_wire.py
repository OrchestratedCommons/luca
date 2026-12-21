# SPDX-License-Identifier: Apache-2.0

"""The map-cell wire format and the per-Location extents.

`CellState` and `Drawn` code a cell's state; `encode_wire` / `decode_wire` pack and unpack the raster the
map reads; `extents` gives the footprint windows of a Location, memoised per list.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass
from enum import IntEnum

import numpy as np

from app.core.vizgrid_store import CHUNK, footprint
from app.tier_contract import NativeWindow


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# the cell state and the u16 wire
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════


class CellState(IntEnum):
    """The map cell's state, wire bits 0-2."""

    ABSENT = 0
    PARTIAL = 1
    NEUTRAL = 2
    POSITIVE_1 = 3
    POSITIVE_2 = 4
    POSITIVE_3 = 5
    RECHECKING = 6
    RESERVED = 7


# The native emittable set is 0/1/2/5 (1 means in an extent and not calculated).
NATIVE_STATES = frozenset({0, 1, 2, 5})


HIGHEST_BIT = 1 << 3


class Drawn(IntEnum):
    """What a decoded word shows; the client maps it to pixels."""

    NOTHING = 0
    GRAY = 1
    NEUTRAL = 2
    POSITIVE = 3


class ExtentsUnknown(Exception):
    """A Location's geometry did not parse, so its List's extents are unknown."""

    def __init__(self, list_id, location_id) -> None:
        self.list_id = list_id
        self.location_id = location_id
        super().__init__(f"unparseable geometry for ({list_id!r}, {location_id!r})")


def coverage_pct(cov: np.ndarray, factor: int) -> np.ndarray:
    """The u8 coverage field: 0 iff `cov == 0`; 100 iff `cov == f^2`; else max(1, floor(100 cov / f^2))."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    values = np.asarray(cov, dtype=np.int64)
    f2 = factor * factor
    out = np.zeros(values.shape, dtype=np.uint8)
    nonzero = values > 0
    pct = np.maximum((100 * values) // f2, 1)
    out[nonzero] = pct[nonzero].astype(np.uint8)
    out[values >= f2] = 100
    return out


def _emittable(state: np.ndarray, highest: np.ndarray, coverage: np.ndarray, factor: int) -> np.ndarray:
    """Elementwise: can the encoder emit this (state, highest, coverage) for the tier?"""
    ok = np.zeros(state.shape, dtype=bool)
    if int(factor) == 1:
        # The native emittable set is NATIVE_STATES at coverage 0; only 5 may carry bit 3.
        ok |= np.isin(state, sorted(NATIVE_STATES - {5})) & (coverage == 0) & ~highest
        ok |= (state == 5) & (coverage == 0)
        return ok
    ok |= (state == 0) & (coverage == 0) & ~highest
    ok |= (state == 1) & (coverage >= 0) & (coverage <= 99) & ~highest
    ok |= (state == 2) & (coverage == 100) & ~highest
    ok |= ((state >= 3) & (state <= 5)) & (coverage >= 1) & (coverage <= 100)
    ok |= (state == 6) & (coverage >= 0) & (coverage <= 100) & ~highest
    return ok


def encode_wire(
    state: np.ndarray, highest: np.ndarray, coverage: np.ndarray, factor: int
) -> np.ndarray:
    """Pack (state, highest, coverage) into the u16 wire for the tier.

    `factor == 1` selects the native emittable set, `factor > 1` the coarse set; a word that is not
    emittable for that tier raises `ValueError`. Bits 11-15 are always 0.
    """
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    state = np.asarray(state, dtype=np.int64)
    highest = np.asarray(highest, dtype=bool)
    coverage = np.asarray(coverage, dtype=np.int64)
    if state.shape != highest.shape or state.shape != coverage.shape:
        raise ValueError("state, highest and coverage must share one shape")
    if state.size and not bool(_emittable(state, highest, coverage, factor).all()):
        raise ValueError(
            f"a word is not emittable for factor {factor}: state/highest/coverage out of range"
        )
    word = (state & 0x7) | (highest.astype(np.int64) * HIGHEST_BIT) | (coverage << 4)
    return word.astype(np.uint16)


@dataclass
class DecodedWire:
    """One decoded u16 raster. An unknown word carries `known=False`, `drawn=GRAY` and ZEROED
    state/highest/coverage: nothing is known, so nothing is echoed."""

    state: np.ndarray
    highest: np.ndarray
    coverage: np.ndarray
    known: np.ndarray
    drawn: np.ndarray


def decode_wire(raster: np.ndarray, factor: int) -> DecodedWire:
    """Unpack the u16 wire. A word the encoder could not emit for the tier is `known=False` and
    draws GRAY, never NOTHING or NEUTRAL."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    raw = np.asarray(raster, dtype=np.int64)
    state = raw & 0x7
    highest = (raw & HIGHEST_BIT).astype(bool)
    coverage = (raw >> 4) & 0x7F
    reserved = (raw >> 11) & 0x1F
    known = (reserved == 0) & _emittable(state, highest, coverage, factor)
    drawn = np.full(raw.shape, int(Drawn.GRAY), dtype=np.int64)
    drawn[known & (state == 0)] = int(Drawn.NOTHING)
    drawn[known & (state == 2)] = int(Drawn.NEUTRAL)
    drawn[known & (state >= 3) & (state <= 5)] = int(Drawn.POSITIVE)
    out_state = np.where(known, state, 0)
    out_highest = np.where(known, highest, False)
    out_coverage = np.where(known, coverage, 0)
    return DecodedWire(out_state, out_highest, out_coverage, known, drawn)


# ── extents (the footprint of each Location) ─────────────────────────────────────────────────────────────


def _window_cell_mask(win: NativeWindow, factor: int, R: int, C: int) -> np.ndarray:
    """bool (512, 512): does each cell of coarse chunk (R, C) at `factor` meet `win`?

    The one cell-range rule shared by `Extents.mask` and the read-back's per-cell provenance judgement.
    """
    out = np.zeros((CHUNK, CHUNK), dtype=bool)
    if win.row1 <= win.row0 or win.col1 <= win.col0:
        return out
    base_r = int(R) * CHUNK
    base_c = int(C) * CHUNK
    r0 = win.row0 // factor
    r1 = (win.row1 - 1) // factor
    c0 = win.col0 // factor
    c1 = (win.col1 - 1) // factor
    lr0 = max(r0, base_r) - base_r
    lr1 = min(r1, base_r + CHUNK - 1) - base_r
    lc0 = max(c0, base_c) - base_c
    lc1 = min(c1, base_c + CHUNK - 1) - base_c
    if lr1 >= lr0 and lc1 >= lc0:
        out[lr0 : lr1 + 1, lc0 : lc1 + 1] = True
    return out


@dataclass(frozen=True)
class Extents:
    """The footprint of every Location of one List."""

    windows: tuple[NativeWindow, ...]
    location_ids: tuple[int, ...]
    skipped: int = 0

    def mask(self, factor: int, R: int, C: int) -> np.ndarray:
        """bool (512, 512): does each cell of coarse chunk (R, C) at `factor` meet some window?"""
        factor = int(factor)
        if factor < 1:
            raise ValueError(f"factor must be >= 1, got {factor}")
        out = np.zeros((CHUNK, CHUNK), dtype=bool)
        for win in self.windows:
            out |= _window_cell_mask(win, factor, R, C)
        return out


def location_extents(geom) -> Extents:
    """One Location's own footprint, for the read-back and the per-Location oracle."""
    return Extents((footprint(geom),), (), 0)


def extents_fingerprint(conn, list_id: str) -> tuple[int, int | None]:
    """`(count, bit_xor(hash(location_id, geometry_geojson)))` over the List's Location rows.

    The aggregate row (location_id -1) is excluded. An empty List gives `(0, None)`.
    """
    row = conn.execute(
        "SELECT count(*), bit_xor(hash(location_id, geometry_geojson)) "
        "FROM post2020_results WHERE list_id = ? AND location_id != -1",
        [list_id],
    ).fetchone()
    count = int(row[0])
    fingerprint = None if row[1] is None else int(row[1])
    return count, fingerprint


_extents_memo: dict[str, tuple[tuple[int, int | None], Extents]] = {}
_extents_lock = threading.Lock()


def _read_extents(conn, list_id: str) -> Extents:
    """Read and parse every Location's geometry for the List (the memoized body)."""
    cur = conn.execute(
        "SELECT location_id, geometry_geojson FROM post2020_results "
        "WHERE list_id = ? AND location_id != -1 ORDER BY location_id",
        [list_id],
    )
    windows: list[NativeWindow] = []
    ids: list[int] = []
    skipped = 0
    for loc_id, geom in cur.fetchall():
        if geom is None:
            skipped += 1
            continue
        try:
            win = footprint(geom)
        except Exception as exc:  # noqa: BLE001 — an unparseable outline is a loud unknown
            raise ExtentsUnknown(list_id, int(loc_id)) from exc
        windows.append(win)
        ids.append(int(loc_id))
    return Extents(tuple(windows), tuple(ids), skipped)


def extents(conn, list_id: str) -> Extents:
    """Every Location of the List's footprint, memoized by (list_id, fingerprint).

    The fingerprint is read on EVERY call; an unchanged one returns the memo with no geometry read.
    The whole `(fingerprint, Extents)` tuple is swapped under one lock, so a concurrent thread never sees
    a torn entry. Nothing is memoized when the geometry read raises `ExtentsUnknown`.
    """
    fingerprint = extents_fingerprint(conn, list_id)
    with _extents_lock:
        entry = _extents_memo.get(list_id)
        if entry is not None and entry[0] == fingerprint:
            return entry[1]
    result = _read_extents(conn, list_id)
    with _extents_lock:
        _extents_memo[list_id] = (fingerprint, result)
    return result
