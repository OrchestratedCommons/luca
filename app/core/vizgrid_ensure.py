# SPDX-License-Identifier: Apache-2.0

"""The storage limit, the keep map and the native pass.

Disk-space and storage-limit checks, the keep map that carries already-stored tiles across a pass, and
`ensure_native`, which makes the native chunks for a window exist.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import zarr

from app.core import gridcells, hydrate, zarr_store
from app.core import vizgrid_coarse, vizgrid_coarse_store, vizgrid_store
from app.core import vizgrid_native, vizgrid_publish
from app.core.vizgrid_coarse import COARSE_DTYPE, COARSE_FILL, CoarseUnreadable, combine_partials
from app.core.vizgrid_coarse_store import _coarse_chunk_path
from app.core.vizgrid_identity import _cells_over_native, _native_chunks_under, _native_chunks_under_cell
from app.core.vizgrid_inventory import inventory
from app.core.vizgrid_native import (
    _is_store, read_native, _read_native_from_array, _read_store_attrs, source_extent, _window_stored,
)
from app.core.vizgrid_publish import (
    _create_store, current_epoch, _decode_native_chunk, _encode_chunk, _encode_chunk_dtype,
    _extent_mismatch, _identity_mismatch,
)
from app.core.vizgrid_store import (
    CHUNK, chunks_meeting, LAYER_DS_KEYS, NATIVE_DTYPE, NATIVE_FILL, NativeResult, OffLattice, store_dir,
    _StoreMismatch, _validate_identity,
)
from app.tier_contract import NativeWindow


def _detail(exc: BaseException, limit: int = 200) -> str:
    text = f"{type(exc).__name__}: {exc}"
    return text[:limit]


def _min_free_gb(cfg) -> float:
    raw = getattr(getattr(cfg.datasets, "zarr_store", None), "min_free_gb", None)
    return float(raw) if raw is not None else float(zarr_store.DEFAULT_MIN_FREE_GB)


def _reserve_breached(cfg, store: Path, incoming: int) -> bool:
    """`zarr_store._low_disk` measured on the nearest EXISTING ancestor of `store`.

    The store is created only AFTER this check, so the store itself (and usually its parent) does not exist
    yet; probing a non-existent path would make `_low_disk` fall back to the process CWD, which can be a
    different filesystem than the cache root. The nearest existing ancestor is the store's own filesystem.
    """
    probe = store
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    return zarr_store._low_disk(probe, incoming, _min_free_gb(cfg))


# ── the storage limit and the keep map ───────────────────────────────────────────────────────────────────


def _storage_limit_bytes(cfg) -> int:
    """`viz.grid_store_max_gb` in bytes, read from config at each pass."""
    raw = getattr(getattr(cfg, "viz", None), "grid_store_max_gb", None)
    return int(float(raw) * 1024 ** 3) if raw is not None else 0


def _store_usage(cfg) -> tuple[int, bool]:
    """The map store's counted bytes AND whether the walk measured it completely.

    `complete` is False when ANY inventory row is not fully measured: a store row whose walk hit a listing
    or `stat` error, an unrecognized file whose `stat` failed, or a directory this walk could not list
    (`status="unlisted"`, which is why an `unlisted` row nulls every figure whose bytes it could hold).
    `_store_usage_bytes` keeps the plain int the storage limit compares; this sibling carries the
    completeness the wire needs, so no partial figure is ever sent as a total.
    """
    total = 0
    complete = True
    for row in inventory(cfg):
        total += int(row.get("size_bytes") or 0)
        if not row.get("size_complete", True):
            complete = False
    return total, complete


def _store_usage_bytes(cfg) -> int:
    """The map store's size: the sum of `size_bytes` over `inventory(cfg)`.

    The COUNTED bytes only: `_storage_limit_breached` compares this int, and
    that limit is a soft budget that is never shown (its docstring states its bounds). Completeness rides
    BESIDE it in `_store_usage`, so no existing caller's type changes.
    """
    return _store_usage(cfg)[0]


def _storage_limit_breached(cfg, incoming: int) -> bool:
    """`usage + incoming > viz.grid_store_max_gb` GiB, checked beside the disk reserve.

    The bounds, stated: `usage` is the COMPRESSED on-disk byte sum (`inventory`), while
    `incoming` is an UNCOMPRESSED estimate, so the two are not the same unit and the check is
    conservative (it may refuse slightly early). `_store_usage_bytes` walks the whole `vizgrid/` tree,
    so its cost grows with the file count, not the area; it is one walk per tier per layer per pass.
    The check-then-publish is NOT atomic across `jit_workers` threads: two jobs admitted at once can
    overshoot the limit together. Both bounds are accepted here (the store is a soft budget, and a
    refusal skips the write only), not hidden.
    """
    limit = _storage_limit_bytes(cfg)
    return limit > 0 and _store_usage_bytes(cfg) + int(incoming) > limit


def _keep_native_keys(keep, layer: str, edition: str) -> set[tuple[int, int]]:
    """The native chunks a refused pass left in `keep` for this (layer, edition)."""
    if not keep:
        return set()
    return {
        (key[3], key[4])
        for key in keep
        if key[0] == layer and key[1] == edition and int(key[2]) == 1
    }


def _keep_native_tiles(keep, cfg, layer, edition, win, copy, chunks, *, array=None) -> None:
    """Put the native chunk each of `chunks` WOULD carry after this pass into `keep`.

    The chunk is the store's chunk (or fill when there is none) patched with this pass's pixels: the very
    bytes `_publish_chunk_file` would have written. `array` is an already-open native array when the
    caller holds one (the mid-pass epoch refusal); otherwise it is opened here, and a store that cannot
    be opened contributes fill, exactly as a read of it would.
    """
    if keep is None:
        return
    store = store_dir(cfg, layer, edition, 1)
    if array is None and _is_store(store):
        try:
            array = zarr.open_array(str(store), mode="r")
        except Exception:  # noqa: BLE001 — an unreadable store contributes fill
            array = None
    fill = NATIVE_FILL[layer]
    dtype = np.dtype(NATIVE_DTYPE[layer])
    rows, cols = copy.values.shape
    for R, C in chunks:
        r0 = max(win.row0, R * CHUNK)
        r1 = min(win.row1, (R + 1) * CHUNK)
        c0 = max(win.col0, C * CHUNK)
        c1 = min(win.col1, (C + 1) * CHUNK)
        sr0 = max(r0, copy.row)
        sr1 = min(r1, copy.row + rows)
        sc0 = max(c0, copy.col)
        sc1 = min(c1, copy.col + cols)
        if sr1 <= sr0 or sc1 <= sc0:
            continue
        chunk = np.full((CHUNK, CHUNK), fill, dtype=dtype)
        if array is not None:
            try:
                chunk = np.asarray(
                    array[R * CHUNK : (R + 1) * CHUNK, C * CHUNK : (C + 1) * CHUNK]
                ).copy()
            except Exception:  # noqa: BLE001 — a damaged chunk is fill here, never a failed pass
                chunk = np.full((CHUNK, CHUNK), fill, dtype=dtype)
        chunk[sr0 - R * CHUNK : sr1 - R * CHUNK, sc0 - C * CHUNK : sc1 - C * CHUNK] = copy.values[
            sr0 - copy.row : sr1 - copy.row, sc0 - copy.col : sc1 - copy.col
        ]
        keep[(layer, edition, 1, R, C)] = _encode_chunk(layer, chunk)


def _native_block_for(rr: int, cc: int, layer: str, edition: str, keep, native_array):
    """One native chunk's pixels for a refused coarse pass: the job's tile first, the store second."""
    payload = keep.get((layer, edition, 1, rr, cc)) if keep else None
    if payload is not None:
        try:
            return _decode_native_chunk(layer, payload)
        except Exception:  # noqa: BLE001 — an undecodable job tile contributes nothing, as a read would
            return None
    if native_array is None:
        return None
    try:
        return np.asarray(
            native_array[rr * CHUNK : (rr + 1) * CHUNK, cc * CHUNK : (cc + 1) * CHUNK]
        )
    except Exception:  # noqa: BLE001
        return None


def _read_native_window_j(
    cfg, layer: str, edition: str, win: NativeWindow, j_tiles, *, array=None
) -> np.ndarray:
    """A native window whose pixels prefer the job's tiles over the store.

    The store is read first (fill when there is none), then every job native chunk meeting the window
    overwrites its own slice, the same preference order `_native_block_for` applies per chunk. `array`
    is an already-open native array: the job-native edge path in `evaluate_chunk` opens the store
    ONCE for the whole coarse chunk and passes it here, instead of one open per edge cell.
    """
    if array is not None:
        out = _read_native_from_array(array, layer, win)
    else:
        out = read_native(cfg, layer, edition, win)
    if not j_tiles:
        return out
    for R, C in chunks_meeting(win):
        payload = j_tiles.get((layer, edition, 1, R, C))
        if payload is None:
            continue
        try:
            block = _decode_native_chunk(layer, payload)
        except Exception:  # noqa: BLE001 — an undecodable job tile contributes nothing
            continue
        r0 = max(win.row0, R * CHUNK)
        r1 = min(win.row1, (R + 1) * CHUNK)
        c0 = max(win.col0, C * CHUNK)
        c1 = min(win.col1, (C + 1) * CHUNK)
        out[r0 - win.row0 : r1 - win.row0, c0 - win.col0 : c1 - win.col0] = block[
            r0 - R * CHUNK : r1 - R * CHUNK, c0 - C * CHUNK : c1 - C * CHUNK
        ]
    return out


def _keep_coarse_tiles(keep, cfg, layer, edition, win, factor, layout, native_files, chunks=None) -> None:
    """Put the coarse chunk each of `chunks` WOULD carry after this pass into `keep`.

    Every cell the store's coarse tile already carries is kept as it is; the cells over the pass's native
    chunks are re-aggregated from job native tiles (preferred) plus the store's native. That is exactly the data
    the refused publish would have written, so a request carrying the job's id renders the same map the
    store would have served, and a neighbour's stored cells in the same coarse chunk still show through.
    """
    if keep is None:
        return
    factor = int(factor)
    store = store_dir(cfg, layer, edition, factor)
    native_store = store_dir(cfg, layer, edition, 1)
    native_array = None
    if _is_store(native_store):
        try:
            native_array = zarr.open_array(str(native_store), mode="r")
        except Exception:  # noqa: BLE001
            native_array = None
    for R, C in (chunks if chunks is not None else chunks_meeting(win, factor)):
        under = _native_chunks_under(native_files, R, C, factor)
        if not under:
            continue
        tile_lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
        if _is_store(store) and _coarse_chunk_path(store, R, C).is_file():
            try:
                tile_lanes = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C).lanes.copy()
            except CoarseUnreadable:
                tile_lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
        touched: set[tuple[int, int]] = set()
        for key in under:
            touched |= _cells_over_native(key[0], key[1], factor, R, C)
        partials_cache: dict[tuple[int, int], dict | None] = {}
        for cell in sorted(touched):
            parts: list[np.ndarray] = []
            for rr, cc in _native_chunks_under_cell(under, cell, factor):
                if (rr, cc) not in partials_cache:
                    block = _native_block_for(rr, cc, layer, edition, keep, native_array)
                    if block is None:
                        partials_cache[(rr, cc)] = None
                    else:
                        partials_cache[(rr, cc)] = vizgrid_coarse._aggregate_native_chunk_full(
                            layer, layout, block, rr * CHUNK, cc * CHUNK, factor
                        )[0]
                partials = partials_cache[(rr, cc)]
                if partials is not None and cell in partials:
                    parts.append(partials[cell])
            combined = (
                combine_partials(layout, parts)
                if parts
                else np.zeros(len(layout.names), dtype=np.int64)
            )
            local_r, local_c = cell[0] - R * CHUNK, cell[1] - C * CHUNK
            if 0 <= local_r < CHUNK and 0 <= local_c < CHUNK:
                tile_lanes[local_r, local_c, :] = combined.astype(np.uint32)
        full = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
        h = min(tile_lanes.shape[0], CHUNK)
        w = min(tile_lanes.shape[1], CHUNK)
        full[:h, :w, :] = tile_lanes[:h, :w, :]
        keep[(layer, edition, factor, R, C)] = _encode_chunk_dtype(COARSE_DTYPE, COARSE_FILL, full)


# ── the pass ─────────────────────────────────────────────────────────────────────────────────────────────


def _rederive_window(win: NativeWindow, rederive: frozenset[tuple[int, int]]) -> NativeWindow:
    """`win`, widened to whole CHUNK windows for every chunk in `rederive`.

    A re-derived chunk is REPLACED whole (so a neighbour Location's pixels in it are restored too), which
    needs the source's pixels over the chunk, not only over the tagged footprint. With an empty set this is
    exactly `win`, so the ordinary pass reads exactly what it always read.
    """
    if not rederive:
        return win
    rows = [win.row0, win.row1]
    cols = [win.col0, win.col1]
    for R, C in rederive:
        rows += [int(R) * CHUNK, (int(R) + 1) * CHUNK]
        cols += [int(C) * CHUNK, (int(C) + 1) * CHUNK]
    return NativeWindow(min(rows), min(cols), max(rows), max(cols))


def _crs_refusal(exc: gridcells.SourceCrsRefused, ds_key: str) -> NativeResult:
    """The named refusal outcome and structured detail for a source CRS that cannot be shown."""
    if exc.reason == "area":
        outcome, code, number = "source_area_crs", "SOURCE_AREA_CRS", 2005
    else:
        outcome, code, number = "source_crs_unreadable", "SOURCE_CRS_UNREADABLE", 2004
    return NativeResult(
        outcome,
        0,
        0,
        0,
        0,
        detail={
            "code": code,
            "number": number,
            "dataset": exc.dataset or ds_key,
            "declared_crs": exc.declared_crs,
        },
    )


def ensure_native(
    cfg,
    layer: str,
    edition: str,
    win: NativeWindow,
    *,
    epoch: int | None = None,
    keep: dict | None = None,
    rederive: frozenset[tuple[int, int]] = frozenset(),
) -> NativeResult:
    """Copy the window's pixels from the source into the native store, or say why not.

    The order of the checks is the contract: identity -> edition -> store identity -> already stored
    (never opening the source) -> source -> lattice -> snapshot -> epoch -> source copy -> storage limit ->
    reserve -> store creation -> per-chunk publish. The store is created only once there is something to
    write and BOTH the limit and the reserve admit it, so a refusal leaves no directory behind.

    `keep`: on `not_stored_storage_limit` / `not_stored_disk_reserve` /
    `not_stored_epoch_changed`, every chunk of the pass NOT PUBLISHED is put in
    `keep[(layer, edition, 1, R, C)]` as the encoded bytes the chunk file would have carried. The refusal
    skips the WRITE only: the pass still computes its pixels, which is what makes a session-only map
    possible.

    The ONE exception: the PRE-COPY epoch check (right after the snapshot check, before
    `read_source_copy`) keeps nothing, because it has computed nothing, so there are no pixels to hold.
    It reports the raw `not_stored_epoch_changed` token, which is not a failure. The mid-pass
    epoch check, which runs after the copy, does keep every chunk it had not yet published.

    `rederive`: a non-empty set of native chunks that the drain's read-back found NOT
    CALCULATED. Such a pass skips the `already_stored` short-circuit (which READS the window's pixels) and
    never reads the previous bytes of a named chunk: the chunk is REPLACED from the source over the whole
    chunk within the source extent, through the ordinary atomic chunk publish. That is the ONE recovery
    path for an undecodable chunk under a CURRENT edition (everywhere else it stays byte-identical).
    An empty set behaves exactly as an ordinary pass.
    """
    rederive = frozenset((int(R), int(C)) for R, C in rederive)
    _validate_identity(layer, edition)
    if edition != vizgrid_store.current_edition(cfg, layer):
        return NativeResult("edition_not_current", 0, 0, 0, 0)

    store = store_dir(cfg, layer, edition, 1)
    attrs = _read_store_attrs(store)
    if attrs is not None:
        mismatch = _identity_mismatch(attrs, layer, edition)
        if mismatch:
            return NativeResult("store_mismatch", 0, 0, 0, 0, detail=mismatch)
        if not rederive and _window_stored(cfg, layer, edition, attrs, win):
            return NativeResult("already_stored", 0, 0, 0, 0)

    from app.core import s3meter

    snapshot: list = []
    # the meter spans the open AND the read of the source (the lazy chunk GETs), ending after the last use
    with s3meter.non_list_read(cfg, "hydrate", hydrate._cfg_key_for_ds(LAYER_DS_KEYS[layer])):
        try:
            source = hydrate._open_layer_store(
                cfg, LAYER_DS_KEYS[layer], local_first=True, snapshot_out=snapshot
            )
        except Exception as exc:  # noqa: BLE001 — every source failure is one outcome
            return NativeResult("source_unreadable", 0, 0, 0, 0, detail=_detail(exc))
        ds_key = LAYER_DS_KEYS[layer]
        read_win = _rederive_window(win, rederive)
        try:
            source = vizgrid_native.lattice_view(source, read_win, dataset=ds_key)
        except gridcells.SourceCrsRefused as exc:
            return _crs_refusal(exc, ds_key)
        try:
            extent = source_extent(source)
        except OffLattice as exc:
            return NativeResult("source_off_lattice", 0, 0, 0, 0, detail=_detail(exc))
        if attrs is not None:
            mismatch = _extent_mismatch(attrs, extent)
            if mismatch:
                return NativeResult("store_mismatch", 0, 0, 0, 0, detail=mismatch)

        opened_snapshot = snapshot[0] if snapshot else None
        if attrs is not None:
            recorded = attrs.get("snapshot_id")
            if recorded and opened_snapshot and recorded != opened_snapshot:
                return NativeResult("not_stored_snapshot_changed", 0, 0, 0, 0)

        start_epoch = current_epoch(layer, edition) if epoch is None else int(epoch)
        if current_epoch(layer, edition) != start_epoch:
            return NativeResult("not_stored_epoch_changed", 0, 0, 0, 0)

        # The copy is read and the reserve is checked BEFORE the store is created, so a window with
        # nothing to write, or a refused reserve, leaves no store directory on disk.
        # A re-derivation pass reads the source over each named chunk WHOLE (widened window), so the
        # replaced chunk holds the source's pixels over the whole chunk within the source extent.
        try:
            copy = vizgrid_native.read_source_copy(layer, source, extent, read_win)
        except gridcells.SourceCrsRefused as exc:
            return _crs_refusal(exc, ds_key)
    if copy is None:
        return NativeResult("stored", 0, 0, 0, 0)

    chunks = chunks_meeting(win)
    incoming = len(chunks) * CHUNK * CHUNK * np.dtype(NATIVE_DTYPE[layer]).itemsize
    if _storage_limit_breached(cfg, incoming):
        _keep_native_tiles(keep, cfg, layer, edition, win, copy, chunks)
        return NativeResult("not_stored_storage_limit", 0, 0, 0, copy.unencodable_px)
    if _reserve_breached(cfg, store, incoming):
        _keep_native_tiles(keep, cfg, layer, edition, win, copy, chunks)
        return NativeResult("not_stored_disk_reserve", 0, 0, 0, copy.unencodable_px)

    if attrs is None:
        try:
            _create_store(cfg, layer, edition, extent, opened_snapshot)
        except _StoreMismatch as exc:
            return NativeResult("store_mismatch", 0, 0, 0, 0, detail=_detail(exc))
        except OSError as exc:
            return NativeResult("not_stored_write_failed", 0, 0, 0, 0, detail=_detail(exc))

    try:
        array = zarr.open_array(str(store), mode="r")
    except Exception as exc:  # noqa: BLE001 — an unreadable store cannot be modified in place
        return NativeResult("not_stored_chunk_unreadable", 0, 0, 0, 0, detail=_detail(exc))

    published = 0
    unchanged = 0
    written = 0
    rows, cols = copy.values.shape
    for index, (R, C) in enumerate(chunks):
        if (R, C) in rederive:
            # A NAMED chunk is replaced over the WHOLE chunk (within the source extent), so the
            # source pixels of every Location in it are restored, not only the tagged footprint's.
            r0, r1 = R * CHUNK, (R + 1) * CHUNK
            c0, c1 = C * CHUNK, (C + 1) * CHUNK
        else:
            r0 = max(win.row0, R * CHUNK)
            r1 = min(win.row1, (R + 1) * CHUNK)
            c0 = max(win.col0, C * CHUNK)
            c1 = min(win.col1, (C + 1) * CHUNK)
        sr0 = max(r0, copy.row)
        sr1 = min(r1, copy.row + rows)
        sc0 = max(c0, copy.col)
        sc1 = min(c1, copy.col + cols)
        if sr1 <= sr0 or sc1 <= sc0:
            unchanged += 1
            continue
        with vizgrid_publish.publish_slot(cfg, layer, edition, 1, R, C):
            if current_epoch(layer, edition) != start_epoch:
                _keep_native_tiles(
                    keep, cfg, layer, edition, win, copy, chunks[index:], array=array
                )
                return NativeResult(
                    "not_stored_epoch_changed", published, unchanged, written, copy.unencodable_px
                )
            try:
                if (R, C) in rederive:
                    # A NAMED chunk is replaced whole from the source; its previous bytes are never
                    # read, so an undecodable chunk cannot stop the pass that exists to rewrite it.
                    chunk = np.full(
                        (CHUNK, CHUNK), NATIVE_FILL[layer], dtype=np.dtype(NATIVE_DTYPE[layer])
                    )
                else:
                    chunk = np.asarray(
                        array[R * CHUNK : (R + 1) * CHUNK, C * CHUNK : (C + 1) * CHUNK]
                    ).copy()
            except Exception as exc:  # noqa: BLE001 — a damaged chunk is left byte-identical
                return NativeResult(
                    "not_stored_chunk_unreadable",
                    published,
                    unchanged,
                    written,
                    copy.unencodable_px,
                    detail=_detail(exc),
                )
            patch = copy.values[
                sr0 - copy.row : sr1 - copy.row, sc0 - copy.col : sc1 - copy.col
            ]
            chunk[
                sr0 - R * CHUNK : sr1 - R * CHUNK, sc0 - C * CHUNK : sc1 - C * CHUNK
            ] = patch
            try:
                vizgrid_publish._publish_chunk_file(store, R, C, chunk, layer)
            except OSError as exc:
                return NativeResult(
                    "not_stored_write_failed",
                    published,
                    unchanged,
                    written,
                    copy.unencodable_px,
                    detail=_detail(exc),
                )
            published += 1
            written += int(patch.size)
    return NativeResult("stored", published, unchanged, written, copy.unencodable_px)
