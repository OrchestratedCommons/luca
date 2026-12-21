# SPDX-License-Identifier: Apache-2.0

"""The one oracle for a cell's state, and the read-back.

`cell_state` decides the state of every cell of a chunk; `read_back` checks that a Location's stored
tiles are complete and readable before it is reported Ready.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Mapping

import numpy as np

from app.core import hydrate
from app.core import vizgrid_coarse_store
from app.core import vizgrid_store
from app.core.vizgrid_coarse import CoarseTile, CoarseUnreadable, _layout_for
from app.core.vizgrid_coarse_store import check_provenance
from app.core.vizgrid_ensure import _read_native_window_j
from app.core.vizgrid_native import (
    lattice_view, read_native, _read_store_attrs, source_extent, source_window_slice,
)
from app.core.vizgrid_publish import _decode_coarse_chunk
from app.core.vizgrid_selection import (
    density_exact, eftcl_latest_code, eftcl_year_shares, evaluate_chunk, evaluate_lanes, evaluate_native,
    Selection, share_code,
)
from app.core.vizgrid_store import (
    CHUNK, chunks_meeting, footprint, LAYER_DS_KEYS, NATIVE_FILL, store_dir, _validate_identity,
)
from app.core.vizgrid_wire import (
    CellState, coverage_pct, _emittable, encode_wire, Extents, extents, _window_cell_mask,
)
from app.tier_contract import NativeWindow, vizgrid_tier_factors

_log = logging.getLogger("app.core.vizgrid")


# ── the one oracle ──────────────────────────────────────────────────────────────────────────────────────────


@dataclass
class CellStates:
    """One layer's states over one store chunk, packed into the u16 wire.

    `provenance_failed`: the read check found at least one native chunk under this STORED coarse chunk
    whose sidecar entry does not match (missing, changed or undecodable). It is the one bit the cells route
    needs to queue a repair; an unreadable chunk, a job tile and every native read are never a failure.
    """

    layer: str
    edition: str
    factor: int
    R: int
    C: int
    wire: np.ndarray
    density_exact: bool
    provenance_failed: bool = False
    # eftcl only: u8 latest selected loss year - 2000 per cell, 0 wherever the wire state is not POSITIVE_1..3.
    year_codes: np.ndarray | None = None
    # coarse only: u8 `share_code` per cell (the positive share of the cell's calculated pixels); 0 = the share is
    # not known, or the wire state is not POSITIVE_1..3. None at f = 1 and wherever no tile was evaluated.
    share: np.ndarray | None = None
    # eftcl coarse only: the selected years with a count lane, and u8[h, w, len(years)] per-year share codes,
    # gated to positive states like `share`.
    share_years: tuple[int, ...] = ()
    year_shares: np.ndarray | None = None


def cell_state(
    cfg,
    layer: str,
    edition: str,
    factor: int,
    R: int,
    C: int,
    selection: Selection,
    extents: Extents,
    *,
    rehash: bool = False,
    j_tiles: Mapping | None = None,
) -> CellStates:
    """The one oracle: stored cells -> the state each map cell must show.

    Order per cell: provenance -> positive -> neutral -> partial -> in-extent coverage 0 -> absent.
    At f = 1 it reads native and never the coarse tier. Raises `ValueError` for an invalid
    layer/edition or a factor outside `viz.tier_factors`.

    `j_tiles` is the job table's tiles, keyed (layer, edition, factor, R, C):
    1. A coarse chunk present there SKIPS the provenance check and IS the chunk's data; its edge months
       resolve from job native where held, else the stored native. A job coarse tile was aggregated in the
       same pass from the native that pass wrote or read, so it is fresh by construction, and it is a
       calculation result shown only to its requester, never a stored claim. A native chunk present in
       `j_tiles` is the native data.
    2. Total: a cell whose (state, highest, coverage) the encoder cannot emit (e.g. `cov > f^2`, or
       positive with `cov == 0`) is served state 6 with coverage clamped to 0..100. The oracle never
       raises for data. At f = 1 state 6 is not in the native emittable set, so the fallback there is
       state 1 (partial) at coverage 0; the native assignments above are already emittable, so this
       branch is defensive only.
    3. For a STORED coarse chunk the tile is read BEFORE the provenance check, so a native chunk
       replaced between the two reads is caught by that same call. Residual, stated: a tile, its
       sidecar and its native all re-published between the two reads yields one stale answer, corrected
       on the next read.
    """
    _validate_identity(layer, edition)
    factor = int(factor)
    if factor not in vizgrid_tier_factors(cfg):
        raise ValueError(f"factor {factor} is not in viz.tier_factors")
    R = int(R)
    C = int(C)
    shape = (CHUNK, CHUNK)
    state = np.zeros(shape, dtype=np.int64)
    highest_bits = np.zeros(shape, dtype=bool)
    provenance_failed = False
    year_codes = None
    share = None
    share_years: tuple[int, ...] = ()
    year_shares = None

    if factor == 1:
        win = NativeWindow(R * CHUNK, C * CHUNK, (R + 1) * CHUNK, (C + 1) * CHUNK)
        values = _read_native_window_j(cfg, layer, edition, win, j_tiles)
        positive, high = evaluate_native(layer, values, selection)
        if layer == "eftcl":
            year_codes = eftcl_latest_code(values, selection)
        calculated = values != NATIVE_FILL[layer]
        state[positive] = int(CellState.POSITIVE_3)
        state[calculated & ~positive] = int(CellState.NEUTRAL)
        if high is not None:
            highest_bits = high & positive
        state[~calculated & extents.mask(1, R, C)] = int(CellState.PARTIAL)
        coverage = np.zeros(shape, dtype=np.int64)
        density = True
    else:
        j_payload = j_tiles.get((layer, edition, factor, R, C)) if j_tiles else None
        unreadable = False
        if j_payload is not None:
            # A job coarse tile bypasses the provenance check entirely; the tile is the chunk's data.
            try:
                j_layout = _layout_for(cfg, layer, edition, factor)
                tile = CoarseTile(
                    factor, R, C, _decode_coarse_chunk(j_payload, j_layout), j_layout
                )
            except Exception:  # noqa: BLE001 — an undecodable job tile is not a stored claim either
                tile = None
                unreadable = True
            failed = np.zeros(shape, dtype=bool)
        else:
            # The tile is read BEFORE the provenance check, so a native chunk replaced
                        # between the two reads is caught by THIS call's check.
            try:
                tile = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C)
            except CoarseUnreadable:
                tile = None
                unreadable = True
            failed = (
                np.zeros(shape, dtype=bool)
                if unreadable
                else check_provenance(cfg, layer, edition, factor, R, C, rehash=rehash).failed_cells()
            )
        # The one provenance bit the cells route reads to queue a repair. A job tile, an unreadable
                # chunk and every native read leave `failed` all-false, so they are never reported as failures.
        provenance_failed = bool(failed.any())
        if unreadable:
            state[:] = int(CellState.RECHECKING)
            coverage = np.zeros(shape, dtype=np.int64)
            density = True
        else:
            if tile is None:
                cov = np.zeros(shape, dtype=np.int64)
                positive = np.zeros(shape, dtype=bool)
                band = np.zeros(shape, dtype=np.int64)
                highest_arr = None
                density = True
            else:
                evaluation = evaluate_lanes(layer, tile, selection)
                if bool(evaluation.edge_cells.any()):
                    # Hand the SAME already-read tile to the edge resolution; a second
                                        # read_coarse could return a different tile version and mix cov with band.
                    refined = evaluate_chunk(
                        cfg, layer, edition, factor, R, C, selection, tile=tile, j_native=j_tiles
                    )
                    if refined is not None:
                        evaluation = refined
                cov = tile.lanes[..., 0].astype(np.int64)
                positive = evaluation.positive
                band = evaluation.band.astype(np.int64)
                highest_arr = evaluation.highest
                density = evaluation.density_exact
                if evaluation.counts is not None:
                    share = share_code(evaluation.counts, cov)
                if layer == "eftcl":
                    year_codes = eftcl_latest_code(tile, selection)
                    share_years, year_shares = eftcl_year_shares(tile, selection)
            f2 = factor * factor
            state[failed] = int(CellState.RECHECKING)
            pos = positive & ~failed
            pos_band = band[pos]
            state[pos] = np.where(pos_band > 0, 2 + pos_band, int(CellState.POSITIVE_3))
            state[~failed & ~positive & (cov == f2)] = int(CellState.NEUTRAL)
            state[~failed & ~positive & (cov > 0) & (cov < f2)] = int(CellState.PARTIAL)
            state[~failed & ~positive & (cov == 0) & extents.mask(factor, R, C)] = int(
                CellState.PARTIAL
            )
            coverage = coverage_pct(cov, factor)
            if highest_arr is not None:
                highest_bits = highest_arr & (state >= 3) & (state <= 5)

    # The oracle is TOTAL over data: a word the encoder cannot emit for this tier is
        # served state 6 with coverage clamped to 0..100, never an exception and never a wrong claim.
        # At f = 1 state 6 is not native-emittable, so the fallback word is state 1 at
        # coverage 0; the f1 assignments above already satisfy `_emittable`, so this only keeps the
        # "never raises for data" claim true if a future edit ever produces a non-emittable native word.
    emittable = _emittable(state, highest_bits, coverage, factor)
    if not bool(emittable.all()):
        fallback = int(CellState.RECHECKING) if factor > 1 else int(CellState.PARTIAL)
        state = np.where(emittable, state, fallback)
        highest_bits = np.where(emittable, highest_bits, False)
        coverage = np.clip(np.where(emittable, coverage, 0), 0, 100)

    wire = encode_wire(state, highest_bits, coverage, factor)
    if layer == "eftcl":
        if year_codes is None:
            year_codes = np.zeros(shape, dtype=np.uint8)
        year_codes = np.where((state >= 3) & (state <= 5), year_codes, 0).astype(np.uint8)
    drawn_positive = (state >= 3) & (state <= 5)
    if share is not None:
        share = np.where(drawn_positive, share, 0).astype(np.uint8)
    if year_shares is not None:
        year_shares = np.where(drawn_positive[..., None], year_shares, 0).astype(np.uint8)
    return CellStates(
        layer, edition, factor, R, C, wire, bool(density), provenance_failed, year_codes,
        share, share_years, year_shares,
    )


# ── the read-back (the Ready gate) ──────────────────────────────────────────────────────────────────────────


@dataclass
class ReadBack:
    """The store-checked Ready gate: every check runs, no short-circuit.

    `native_not_ready`: the native chunks meeting B that the read-back finds NOT CALCULATED
    (undecodable, missing, or holding fill inside B). It is the drain's re-derivation set, so the one
    recovery path for damaged native under a current edition needs no second oracle to name its chunks.
    """

    outcome: str
    footprint_px: int
    calculated_px: int
    failed: tuple[tuple[int, int, int], ...]
    short: tuple[tuple[int, int, int], ...]
    native_not_ready: tuple[tuple[int, int], ...] = ()


def _chunk_short(b: NativeWindow, factor: int, R: int, C: int, cov: np.ndarray) -> bool:
    """Does any cell of chunk (R, C) meeting `b` carry `cov` below its footprint pixel count?"""
    if b.row1 <= b.row0 or b.col1 <= b.col0:
        return False
    gr0 = b.row0 // factor
    gr1 = (b.row1 - 1) // factor
    gc0 = b.col0 // factor
    gc1 = (b.col1 - 1) // factor
    cr0 = max(gr0, int(R) * CHUNK)
    cr1 = min(gr1, (int(R) + 1) * CHUNK - 1)
    cc0 = max(gc0, int(C) * CHUNK)
    cc1 = min(gc1, (int(C) + 1) * CHUNK - 1)
    if cr1 < cr0 or cc1 < cc0:
        return False
    rows = np.arange(cr0, cr1 + 1)
    cols = np.arange(cc0, cc1 + 1)
    row0 = rows[:, None] * factor
    row1 = row0 + factor
    col0 = cols[None, :] * factor
    col1 = col0 + factor
    r0 = np.maximum(row0, b.row0)
    r1 = np.minimum(row1, b.row1)
    c0 = np.maximum(col0, b.col0)
    c1 = np.minimum(col1, b.col1)
    fp = np.clip(r1 - r0, 0, None) * np.clip(c1 - c0, 0, None)
    sub = np.asarray(cov)[cr0 - int(R) * CHUNK : cr1 + 1 - int(R) * CHUNK,
                          cc0 - int(C) * CHUNK : cc1 + 1 - int(C) * CHUNK]
    return bool(np.any(sub < fp))


def _source_extent_meets(cfg, layer: str, win: NativeWindow) -> bool:
    """Does `win` meet the layer's SOURCE extent at all?

    Read only on the read-back's no-store path, where nothing else can answer it: the store's recorded
    extent is absent, so the layer's own source is the only place the extent is known. A source that
    cannot be read or whose coordinates are off the lattice establishes nothing either way, so this
    answers True ("meets") and the caller keeps the `native_incomplete` reading: a could-not-look is
    never reported as a looked-and-absent.
    """
    from app.core import s3meter

    try:
        # the meter spans the open AND the extent read; an unreadable source still answers True below
        with s3meter.non_list_read(cfg, "hydrate", hydrate._cfg_key_for_ds(LAYER_DS_KEYS[layer])):
            ds_key = LAYER_DS_KEYS[layer]
            source = hydrate._open_layer_store(cfg, ds_key, local_first=True)
            extent = source_extent(lattice_view(source, win, dataset=ds_key))
    except Exception:  # noqa: BLE001 — an unreadable source proves no overlap either way
        return True
    return source_window_slice(extent, win) is not None


def read_back(cfg, layer: str, edition: str, geom) -> ReadBack:
    """Native complete over B, then every enabled-tier cell meeting B passes the provenance check
    (freshly hashed) and carries `cov` >= the footprint pixels under it. Outcome order: native_incomplete,
    provenance_failed, coverage_short, else ready.
    """
    _validate_identity(layer, edition)
    win = footprint(geom)
    area = max(0, win.row1 - win.row0) * max(0, win.col1 - win.col0)
    attrs = _read_store_attrs(store_dir(cfg, layer, edition, 1))
    if attrs is None:
        # A missing store does NOT mean "not calculated" for a footprint that does not meet
                # the layer's source extent AT ALL. There is nothing to calculate there and nothing to store, so
                # such a footprint reads `ready`, the SAME terminal it gets once any other Location has created
                # the store (the recorded-extent test just below). One rule, independent of tag order.
                #
                # The source that answers "does the footprint meet the extent" is the CURRENT source, so it may
                # only be consulted when `edition` IS the current edition. An old pinned edition with no store
                # has nothing calculated and is never opened (the drain reads old editions back only); judging it
                # against the current source could read `ready` for an edition that never stored anything.
                #
                # `current_edition` opens the source, so it can RAISE on an unreadable one. That is
                # a could-not-look, never a raise out of the read-back: it falls through to `native_incomplete`,
                # the same reading an unresolvable extent already gets.
        try:
            current = vizgrid_store.current_edition(cfg, layer)
        except Exception:  # noqa: BLE001 — an unreadable source proves nothing about the edition
            _log.exception("vizgrid read_back: could not resolve the current edition of %s", layer)
            current = None
        if current is not None and edition == current and not _source_extent_meets(cfg, layer, win):
            return ReadBack("ready", 0, 0, (), ())
        return ReadBack("native_incomplete", area, 0, (), ())
    try:
        ro = int(attrs["row_offset"])
        co = int(attrs["col_offset"])
        src_rows = int(attrs["src_rows"])
        src_cols = int(attrs["src_cols"])
    except (KeyError, TypeError, ValueError):
        # A store whose extent attrs are missing or malformed establishes nothing.
        return ReadBack("native_incomplete", area, 0, (), ())
    r0 = max(win.row0, ro)
    c0 = max(win.col0, co)
    r1 = min(win.row1, ro + src_rows)
    c1 = min(win.col1, co + src_cols)
    if r1 <= r0 or c1 <= c0:
        # The store's recorded extent does not MEET this footprint at all (the Location lies entirely
                # outside the source). Nothing is calculated there and nothing needs to be, so every check is
                # vacuous: `ready`, with zero footprint pixels, the same reading `_window_stored` gives an empty
                # intersection. (An inverted window must not raise out of `read_back`.)
        return ReadBack("ready", 0, 0, (), ())
    b = NativeWindow(r0, c0, r1, c1)
    footprint_px = max(0, b.row1 - b.row0) * max(0, b.col1 - b.col0)
    calculated_px = 0
    native_not_ready: set[tuple[int, int]] = set()
    if footprint_px > 0:
        damaged: list = []
        block = read_native(cfg, layer, edition, b, damaged=damaged)
        fill = NATIVE_FILL[layer]
        calculated_px = int(np.count_nonzero(block != fill))
        # FILL inside B means a chunk that was never written from the source (missing), could not
                # be decoded (`read_native` names it), OR holds a source value the encoding cannot hold. The
                # native table writes such an `unencodable` value as FILL too (tcl: > 254,
                # negative or fractional; alerts: a confidence outside {0, 2, 3, 4}, a day > 16,382, negative or
                # fractional), and the array cannot tell a written fill from an unwritten one. sbtn/jrc write an
                # explicit 0 for an absent source value, never FILL. The two readings are RECONCILED here, not
                # hidden: a footprint containing an unencodable pixel is re-derived on every tag and ends Idle
                # `lost` (the same stated limitation `_window_stored` carries) rather than getting a second
                # sentinel that would have to be stored and migrated.
        for R, C in chunks_meeting(b):
            r0 = max(b.row0, R * CHUNK)
            r1 = min(b.row1, (R + 1) * CHUNK)
            c0 = max(b.col0, C * CHUNK)
            c1 = min(b.col1, (C + 1) * CHUNK)
            if bool(np.any(block[r0 - b.row0 : r1 - b.row0, c0 - b.col0 : c1 - b.col0] == fill)):
                native_not_ready.add((int(R), int(C)))
        native_not_ready.update((int(r), int(c)) for r, c in damaged)

    failed: set[tuple[int, int, int]] = set()
    short: set[tuple[int, int, int]] = set()
    for factor in vizgrid_tier_factors(cfg):
        factor = int(factor)
        if factor == 1:
            continue
        for R, C in chunks_meeting(win, factor):
            provenance = check_provenance(cfg, layer, edition, factor, R, C, rehash=True)
            try:
                tile = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C)
            except CoarseUnreadable:
                # An undecodable coarse chunk serves every one of its cells as state 6.
                failed.add((factor, R, C))
                tile = None
            else:
                # A provenance failure counts only on the cells meeting B. A changed or damaged
                                # native chunk elsewhere under the same coarse chunk (up to 64x64 of them at f64)
                                # must not fail this Location's read-back when the oracle shows its own cells fine.
                if bool((provenance.failed_cells() & _window_cell_mask(b, factor, R, C)).any()):
                    failed.add((factor, R, C))
            if tile is None:
                cov = np.zeros((CHUNK, CHUNK), dtype=np.int64)
            else:
                cov = tile.lanes[..., 0].astype(np.int64)
            if _chunk_short(b, factor, R, C, cov):
                short.add((factor, R, C))

    if calculated_px < footprint_px:
        outcome = "native_incomplete"
    elif failed:
        outcome = "provenance_failed"
    elif short:
        outcome = "coverage_short"
    else:
        outcome = "ready"
    return ReadBack(
        outcome,
        footprint_px,
        calculated_px,
        tuple(sorted(failed)),
        tuple(sorted(short)),
        tuple(sorted(native_not_ready)),
    )
