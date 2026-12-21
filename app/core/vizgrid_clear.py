# SPDX-License-Identifier: Apache-2.0

"""Clear support: usage, display locations, the clear plan and the per-file clear primitives.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Mapping, Sequence

import numpy as np
import zarr

from app.core import hydrate, viz_status
from app.core import vizgrid_coarse, vizgrid_coarse_store, vizgrid_identity, vizgrid_publish, vizgrid_store
from app.core.vizgrid_coarse import CoarseTile, combine_partials, _lane, _layout_for
from app.core.vizgrid_coarse_store import _coarse_chunk_path, _sidecar_key, _sidecar_path
from app.core.vizgrid_ensure import _detail
from app.core.vizgrid_identity import _cells_over_native, _native_chunks_under, _native_chunks_under_cell
from app.core.vizgrid_native import _is_store
from app.core.vizgrid_publish import _chunk_lock_for, exclusive_clear
from app.core.vizgrid_store import (
    CHUNK, footprint, LAYERS, lock_path, NATIVE_FILL, store_dir, _validate_identity,
)
from app.core.vizgrid_wire import ExtentsUnknown
from app.results.viz_status_vocab import IDLE_CLEARED
from app.tier_contract import FOOTPRINT_SNAP_FACTOR, NativeWindow


# ── Clear (Location / List / Hard / app-wide) and the damaged-file clears ──────────────────────────────────
#
# WHAT THIS SECTION OWNS. The four clear operations over whole f64 cells of `footprint(L)`, and the one
# usage reader they share with `_lost_footprints`. It owns no new module, table, registry or config file:
# the barrier/epoch (`exclusive_clear`), the native publish (`_publish_chunk_file`), the coarse
# aggregation (`_aggregate_native_chunk_full` / `combine_partials`), the two coarse publishes
# (`_publish_coarse_chunk_file` / `_publish_sidecar_file`), the inventory, the storage accounting and the
# readiness vocabulary are all reused.
#
# THE ORDER IS THE WHOLE SAFETY ARGUMENT: the first usage read and its row moves, then `exclusive_clear`
# (the epoch bump) for every (layer, edition) the plan clears, then the SECOND usage read and its row
# moves, then the native fill, then the coarse rebuild with sidecars. Every byte write happens after every
# row move of the second plan, and only on editions whose barrier is held, so no path can leave a Complete
# row over removed bytes: a crash or a refusal can only UNDER-claim.
#
# THE CLEAR'S OWN WRITES never take `publish_slot`: it takes the barrier SHARED, and the clear already
# holds it EXCLUSIVE, so calling it would deadlock on itself. `_clear_write_slot` is the chunk lock plus
# the cross-process file lock, and nothing else.
#
# WHY THE COARSE REBUILD IS NOT `ensure_coarse`: `ensure_coarse` publishes through `publish_slot` (the
# deadlock above), is refused by the storage limit and the disk reserve (a clear only shrinks the store,
# so "clear to free space" would be refused exactly when it is needed), and refuses to touch an
# undecodable coarse chunk (which is the file `clear_damaged` exists to replace). Its AGGREGATION and its
# two publish files are reused verbatim here; only the three policies differ.
# ────────────────────────────────────────────────────────────────────────────────────────────────────────

CLEAR_OUTCOMES: tuple[str, ...] = (
    "cleared",
    "usage_unknown",
    "overlap_changed",
    "clear_failed",
)


# The row sources a clear may move. `mark_idle` refuses Failed and Idle by construction, and a row
# that does not exist is never created.
CLEAR_ROW_SOURCES: tuple[str, ...] = (
    viz_status.REQUESTED,
    viz_status.PROCESSING,
    viz_status.COMPLETE,
)


@dataclass(frozen=True)
class ClearResult:
    """One clear's answer: the outcome, the bytes freed and what was kept, moved or removed."""

    outcome: str
    freed_bytes: int | None = 0
    kept_cells: int = 0
    kept_lists: tuple[tuple[str, str], ...] = ()
    overlap: tuple[tuple[str, str], ...] = ()
    rows_cleared: int = 0
    files_removed: int = 0
    detail: str | None = None


@dataclass(frozen=True)
class _DisplayLocation:
    """One display-DB Location with its footprint B."""

    list_id: str
    location_id: int
    win: NativeWindow


def _display_locations(conn) -> tuple[_DisplayLocation, ...]:
    """Every display-DB Location (any List, `location_id != -1`, geometry not null) with its B.

    The ONE geometry query and the ONE `ExtentsUnknown` rule: the clear's usage read and
    `_lost_footprints` both come through here, so a footprint cannot come to mean two things. An
    unparseable outline raises BEFORE anything is planned, moved or removed (the fail-safe).
    """
    rows = conn.execute(
        "SELECT list_id, location_id, geometry_geojson FROM post2020_results WHERE location_id != -1"
    ).fetchall()
    out: list[_DisplayLocation] = []
    for list_id, loc_id, geom in rows:
        if geom is None:
            continue
        try:
            win = footprint(geom)
        except Exception as exc:  # noqa: BLE001 — fail-safe: nothing is removed on an unknown area
            raise ExtentsUnknown(list_id, int(loc_id)) from exc
        out.append(_DisplayLocation(str(list_id), int(loc_id), win))
    return tuple(out)


@dataclass(frozen=True)
class _Usage:
    """One display-DB Location's footprint and its List's pinned edition per layer."""

    list_id: str
    location_id: int
    win: NativeWindow
    editions: Mapping[str, str | None]


def _read_usage(cfg, conn) -> tuple[_Usage, ...]:
    """The usage read: per Location of the display DB, its B and its List's pin per layer.

    Built from `_display_locations` and the ONE pin resolver (`list_pins`), so a Clear and the map read
    the same editions. Raises `ExtentsUnknown` on an unparseable outline (the fail-safe).
    """
    rows = _display_locations(conn)
    pins: dict[str, dict] = {}
    out: list[_Usage] = []
    for row in rows:
        if row.list_id not in pins:
            pins[row.list_id] = vizgrid_store.list_pins(conn, cfg, row.list_id)
        editions = {layer: pins[row.list_id][layer]["edition"] for layer in LAYERS}
        out.append(_Usage(row.list_id, row.location_id, row.win, editions))
    return tuple(out)


def _list_names(conn) -> dict[str, str]:
    """`list_id -> name` for the display DB's Lists. A List with no row falls back to its own id."""
    return {
        str(list_id): str(name)
        for list_id, name in conn.execute("SELECT list_id, name FROM lists").fetchall()
    }


def _sorted_refs(names: Mapping[str, str], list_ids) -> tuple[tuple[str, str], ...]:
    """`(list_id, name)` sorted by name then id."""
    return tuple(
        sorted(((str(lid), names.get(str(lid), str(lid))) for lid in list_ids), key=lambda ref: (ref[1], ref[0]))
    )


def _window_cells(win: NativeWindow, factor: int = FOOTPRINT_SNAP_FACTOR) -> set[tuple[int, int]]:
    """The whole `factor` cells a window meets. B is snapped out to whole f64 cells, so a cell
    of any tier that divides or is divided by the snap factor is wholly removed or wholly kept."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    if win.row1 <= win.row0 or win.col1 <= win.col0:
        return set()
    r0, r1 = win.row0 // factor, (win.row1 - 1) // factor
    c0, c1 = win.col0 // factor, (win.col1 - 1) // factor
    return {(r, c) for r in range(r0, r1 + 1) for c in range(c0, c1 + 1)}


@dataclass(frozen=True)
class _ClearPlan:
    """One usage read's answer."""

    rows: tuple[tuple[str, int], ...]
    removals: Mapping[tuple[str, str], frozenset[tuple[int, int]]]
    kept_cells: int
    kept_lists: tuple[tuple[str, str], ...]
    overlap: tuple[tuple[str, str], ...]


def _clear_plan(conn, usage: Sequence[_Usage], targets, *, hard: bool) -> _ClearPlan:
    """Compute the plan from ONE usage read: the keep-set, the rows, the overlap and the numbers.

    Per (layer, edition) e: `T_e` is the target Locations whose List pins the layer to e and `K_e` every
    OTHER display-DB Location whose List pins it to e. A Clear removes `∪B(T_e) − ∪B(K_e)`, a Hard clear
    `∪B(T_e)`; both are whole f64 cells. The targets' own List is EXCLUDED from the overlap but INCLUDED
    in `kept_lists`.
    """
    target_set = {(str(list_id), int(loc_id)) for list_id, loc_id in targets}
    target_lists = {list_id for list_id, _ in target_set}
    names = _list_names(conn)
    removals: dict[tuple[str, str], set[tuple[int, int]]] = {}
    moved_rows: set[tuple[str, int]] = set(target_set)
    kept_cells: set[tuple[int, int]] = set()
    kept_lists: set[str] = set()
    overlap: set[str] = set()
    for layer in LAYERS:
        groups: dict[str, list[_Usage]] = {}
        for row in usage:
            if (row.list_id, row.location_id) not in target_set:
                continue
            edition = row.editions.get(layer)
            if edition:
                groups.setdefault(str(edition), []).append(row)
        for edition, group in groups.items():
            target_cells: set[tuple[int, int]] = set()
            for row in group:
                target_cells |= _window_cells(row.win)
            keep_cells: set[tuple[int, int]] = set()
            for row in usage:
                if (row.list_id, row.location_id) in target_set:
                    continue
                if row.editions.get(layer) != edition:
                    continue
                cells = _window_cells(row.win)
                if cells & target_cells:
                    # This other Location shares the cleared area. It is named by the
                                        # consent when its List is not a target's List (for a Clear AND a Hard clear), it
                                        # keeps its pixels (a Clear only), and a Hard clear moves its row.
                    if row.list_id not in target_lists:
                        overlap.add(row.list_id)
                    if hard:
                        moved_rows.add((row.list_id, row.location_id))
                    else:
                        kept_lists.add(row.list_id)
                keep_cells |= cells
            if not hard:
                kept_cells |= target_cells & keep_cells
            removals.setdefault((layer, edition), set()).update(
                target_cells if hard else target_cells - keep_cells
            )
    return _ClearPlan(
        rows=tuple(sorted(moved_rows)),
        removals={key: frozenset(cells) for key, cells in removals.items() if cells},
        kept_cells=len(kept_cells),
        kept_lists=_sorted_refs(names, kept_lists),
        overlap=_sorted_refs(names, overlap),
    )


def _consent_refusal(overlap, acknowledged) -> str | None:
    """A Hard clear proceeds only when every overlapping List is acknowledged.

    Returns `None` when the consent holds (a SHRUNK set proceeds) and the refusal detail otherwise. The
    comparison is over list_ids, both sides of list_id strings.
    """
    missing = sorted({list_id for list_id, _name in overlap} - {str(item) for item in acknowledged})
    if not missing:
        return None
    return f"the overlapping Lists changed: {missing} are not acknowledged"


def _clear_rows(conn, rows) -> tuple[int, str | None]:
    """Move every named row Idle `cleared`: no row is created and no Failed or Idle row moves.

    The PERSISTED status is read FIRST, exactly as `_mark_lost` does, because `mark_idle`'s CAS inserts a
    placeholder row for a (List, Location) that has none: a clear must never bring a row into existence.
    Only Requested, Processing and Complete are sources; an undetermined read is a could-not-look and
    claims nothing. A row that cannot be moved ABORTS the clear before any byte changes (the caller
    answers `clear_failed`): removing pixels under a row that still claims them is exactly what the
    order forbids. Rows already moved stay Idle `cleared`, so an abort only under-claims.
    """
    moved = 0
    for list_id, location_id in rows:
        try:
            row = viz_status.get_status_row(conn, str(list_id), int(location_id)) or {}
            if row.get("status") not in CLEAR_ROW_SOURCES:
                continue
            if viz_status.mark_idle(
                conn,
                str(list_id),
                int(location_id),
                reason=IDLE_CLEARED,
                sources=CLEAR_ROW_SOURCES,
            ):
                moved += 1
        except Exception as exc:  # noqa: BLE001 — a row that cannot be moved stops the clear
            return moved, _detail(exc)
    return moved, None


@contextmanager
def _clear_write_slot(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> Iterator[None]:
    """The clear's OWN publish slot: the in-process chunk lock and the cross-process file lock.

    NEVER the barrier: the clear holds it exclusive, and `publish_slot` would take it shared again and
    deadlock on itself. The lock ORDER is unchanged (`publish_slot`'s own). Only the PUBLISH or the UNLINK
    runs inside this slot; `_clear_native_cells` reads its chunk before entering it, which is safe
    because the exclusive barrier the caller already holds keeps every other writer out.
    """
    _validate_identity(layer, edition)
    with _chunk_lock_for(layer, edition, factor, R, C):
        with hydrate._file_lock(lock_path(cfg, layer, edition, factor, R, C)):
            yield


@contextmanager
def _exclusive_editions(keys) -> Iterator[None]:
    """Hold `exclusive_clear` for every (layer, edition) in `keys`, acquired in sorted order."""
    with ExitStack() as stack:
        for layer, edition in sorted((str(layer), str(edition)) for layer, edition in keys):
            stack.enter_context(exclusive_clear(layer, edition))
        yield


def _coarse_chunks_for_cells(cells, factor: int) -> tuple[tuple[int, int], ...]:
    """The coarse chunks, at `factor`, that cover the given f64 cells.

    One coarse chunk is CHUNK coarse cells, and a coarse cell at factor f covers f NATIVE pixels, so
    an f64 cell r falls in coarse chunk (r * FOOTPRINT_SNAP_FACTOR) // (f * CHUNK): r//64 at f8 and
    r//128 at f16, NOT r//CHUNK (which holds only at f64). A coarse cell at f8 or f16 is SMALLER than
    an f64 cell, so dividing the f64 index by CHUNK alone would leave the chunk over the removed pixels
    stale (its sidecar still naming native chunks that are gone, so its cells read state 6).
    """
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    return tuple(
        sorted(
            {
                (
                    (int(r) * FOOTPRINT_SNAP_FACTOR) // (factor * CHUNK),
                    (int(c) * FOOTPRINT_SNAP_FACTOR) // (factor * CHUNK),
                )
                for r, c in cells
            }
        )
    )


def _clear_native_cells(cfg, layer: str, edition: str, cells) -> tuple[str, int, str | None]:
    """Fill the removed f64 cells' native pixels. Returns `(outcome, files_removed, detail)`.

    One read-modify-write per NATIVE CHUNK meeting the removal set, through the ordinary atomic chunk
    publish; a chunk left ALL FILL is REMOVED rather than republished (its absence already reads as not
    calculated). A chunk file that is absent has nothing stored to remove, and a DAMAGED chunk is left
    byte-identical: it already reads as fill, and nothing here rewrites it.
    """
    store = store_dir(cfg, layer, edition, 1)
    if not _is_store(store):
        return "stored", 0, None
    per_chunk: dict[tuple[int, int], set[tuple[int, int]]] = {}
    for r, c in cells:
        key = ((int(r) * FOOTPRINT_SNAP_FACTOR) // CHUNK, (int(c) * FOOTPRINT_SNAP_FACTOR) // CHUNK)
        per_chunk.setdefault(key, set()).add((int(r), int(c)))
    try:
        array = zarr.open_array(str(store), mode="r")
    except Exception:  # noqa: BLE001 — an unreadable store holds nothing a reader can call calculated
        return "stored", 0, None
    fill = NATIVE_FILL[layer]
    removed = 0
    for R, C in sorted(per_chunk):
        path = store / "c" / str(R) / str(C)
        if not path.is_file():
            continue
        try:
            chunk = np.asarray(
                array[R * CHUNK : (R + 1) * CHUNK, C * CHUNK : (C + 1) * CHUNK]
            ).copy()
        except Exception:  # noqa: BLE001 — a damaged chunk is left byte-identical
            continue
        for r, c in sorted(per_chunk[(R, C)]):
            r0 = max(r * FOOTPRINT_SNAP_FACTOR, R * CHUNK) - R * CHUNK
            r1 = min((r + 1) * FOOTPRINT_SNAP_FACTOR, (R + 1) * CHUNK) - R * CHUNK
            c0 = max(c * FOOTPRINT_SNAP_FACTOR, C * CHUNK) - C * CHUNK
            c1 = min((c + 1) * FOOTPRINT_SNAP_FACTOR, (C + 1) * CHUNK) - C * CHUNK
            if r1 > r0 and c1 > c0:
                chunk[r0:r1, c0:c1] = fill
        try:
            with _clear_write_slot(cfg, layer, edition, 1, R, C):
                if bool(np.all(chunk == fill)):
                    path.unlink()
                    removed += 1
                else:
                    vizgrid_publish._publish_chunk_file(store, R, C, chunk, layer)
        except Exception as exc:  # noqa: BLE001 — a refused write is a defined outcome, not an escape
            return "not_stored_write_failed", removed, _detail(exc)
    return "stored", removed, None


def _drop_coarse_chunk(store: Path, R: int, C: int) -> tuple[str, int, str | None]:
    """Remove a coarse chunk left with ZERO coverage, with its sidecar.

    Absent reads as not calculated, and no stored pixel is claimed, so publishing an empty chunk (which
    would then be a claim that the area was calculated to nothing) is exactly what must not happen.

    Called under `_clear_write_slot`, so its two removals are serialized against a publish. The two
    unlinks are ordered, not atomic: a refused sidecar unlink is reported `not_stored_write_failed` with
    the chunk already removed (and counted), never as a silent success.
    """
    removed = 0
    try:
        chunk_file = _coarse_chunk_path(store, R, C)
        if chunk_file.is_file():
            chunk_file.unlink()
            removed += 1
        sidecar = _sidecar_path(store, R, C)
        if sidecar.is_file():
            sidecar.unlink()
    except Exception as exc:  # noqa: BLE001 — a refused removal is a defined outcome, not an escape
        return "not_stored_write_failed", removed, _detail(exc)
    return "removed", removed, None


def _clear_rebuild_coarse(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> tuple[str, int, str | None]:
    """Rebuild one coarse chunk from the native present now, chunk then sidecar.

    The tile is re-aggregated from ZERO over every PRESENT native chunk under it, so it is exactly the
    truth of the store's native at this moment, and the sidecar records that same set, so the provenance
    check then passes for every cell. A rebuild that leaves zero coverage REMOVES the chunk with its
    sidecar instead of publishing an empty one. A chunk file that is absent is left absent: its cells are
    already not calculated, and no native change can make a claim appear out of nothing.
    """
    factor = int(factor)
    store = store_dir(cfg, layer, edition, factor)
    if not _is_store(store):
        return "stored", 0, None
    chunk_file = _coarse_chunk_path(store, R, C)
    if not chunk_file.is_file():
        return "stored", 0, None
    native_store = store_dir(cfg, layer, edition, 1)
    native_files = vizgrid_identity._list_native_chunks(native_store) if _is_store(native_store) else {}
    under = _native_chunks_under(native_files, R, C, factor)
    try:
        layout = _layout_for(cfg, layer, edition, factor)
    except Exception as exc:  # noqa: BLE001 — an unreadable layout leaves the chunk unrebuilt (defined)
        return "not_stored_write_failed", 0, _detail(exc)
    tile_lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
    sidecar_new: dict[str, str] = {}
    partials: dict[tuple[int, int], dict] = {}
    array = None
    if under:
        try:
            array = zarr.open_array(str(native_store), mode="r")
        except Exception:  # noqa: BLE001 — an unreadable native store holds nothing to aggregate
            array = None
    for key in sorted(under):
        block = None
        if array is not None:
            try:
                block = np.asarray(
                    array[key[0] * CHUNK : (key[0] + 1) * CHUNK, key[1] * CHUNK : (key[1] + 1) * CHUNK]
                )
            except Exception:  # noqa: BLE001 — an undecodable native chunk reads as fill
                block = None
        if block is None:
            sidecar_new[_sidecar_key(*key)] = "damaged"
            continue
        cell_partials, _unrepresentable = vizgrid_coarse._aggregate_native_chunk_full(
            layer, layout, block, key[0] * CHUNK, key[1] * CHUNK, factor
        )
        partials[key] = cell_partials
        sidecar_new[_sidecar_key(*key)] = vizgrid_identity.native_identity(cfg, layer, edition, key[0], key[1])
    touched: set[tuple[int, int]] = set()
    for key in partials:
        touched |= _cells_over_native(key[0], key[1], factor, R, C)
    for cell in sorted(touched):
        gathered: list[np.ndarray] = []
        for key in _native_chunks_under_cell(under, cell, factor):
            cell_partials = partials.get(key)
            if cell_partials is not None and cell in cell_partials:
                gathered.append(cell_partials[cell])
        combined = (
            combine_partials(layout, gathered)
            if gathered
            else np.zeros(len(layout.names), dtype=np.int64)
        )
        local_r, local_c = cell[0] - R * CHUNK, cell[1] - C * CHUNK
        if 0 <= local_r < CHUNK and 0 <= local_c < CHUNK:
            tile_lanes[local_r, local_c, :] = combined.astype(np.uint32)
    if not bool(tile_lanes[:, :, _lane("cov", layout)].any()):
        try:
            with _clear_write_slot(cfg, layer, edition, factor, R, C):
                return _drop_coarse_chunk(store, R, C)
        except Exception as exc:  # noqa: BLE001 — a slot that cannot be taken is a defined outcome
            return "not_stored_write_failed", 0, _detail(exc)
    try:
        with _clear_write_slot(cfg, layer, edition, factor, R, C):
            vizgrid_coarse_store._publish_coarse_chunk_file(store, R, C, CoarseTile(factor, R, C, tile_lanes, layout))
            vizgrid_coarse_store._publish_sidecar_file(store, R, C, sidecar_new)
    except Exception as exc:  # noqa: BLE001 — a refused publish is a defined outcome, not an escape
        return "not_stored_write_failed", 0, _detail(exc)
    return "stored", 0, None
