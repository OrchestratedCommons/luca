# SPDX-License-Identifier: Apache-2.0

"""The coarse pass: `ensure_coarse` builds the coarse tiles over the stored native chunks of a window.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import zarr

from app.core import vizgrid_coarse, vizgrid_coarse_store, vizgrid_identity
from app.core import vizgrid_ensure
from app.core.vizgrid_coarse import (
    COARSE_DTYPE, CoarseTile, CoarseUnreadable, combine_partials, layout_from_attrs, _new_layout,
)
from app.core.vizgrid_coarse_store import (
    _coarse_chunk_path, _coarse_identity_mismatch, _create_coarse_store, _parse_sidecar_key, _read_sidecar,
    _sidecar_key,
)
from app.core.vizgrid_ensure import _detail, _keep_coarse_tiles, _keep_native_keys, _storage_limit_breached
from app.core.vizgrid_identity import (
    _cells_over_native, _mark_damaged, _native_chunks_under, _native_chunks_under_cell, _still_damaged,
)
from app.core.vizgrid_jobs import PERSIST_SESSION_ONLY
from app.core.vizgrid_native import _is_store, _read_store_attrs
from app.core.vizgrid_publish import current_epoch, _decode_native_chunk
from app.core.vizgrid_store import CHUNK, chunks_meeting, store_dir, _StoreMismatch, _validate_identity
from app.tier_contract import NativeWindow, vizgrid_tier_factors


# ── the coarse pass ──────────────────────────────────────────────────────────────────────────────────────


@dataclass
class CoarseResult:
    """The outcome of one `ensure_coarse` pass, with its counts."""

    outcome: str
    chunks_published: int
    chunks_unchanged: int
    cells_reaggregated: int
    unrepresentable_px: int
    detail: str | None = None


def ensure_coarse(
    cfg,
    layer: str,
    edition: str,
    win: NativeWindow,
    factor: int,
    *,
    epoch: int | None = None,
    keep: dict | None = None,
) -> CoarseResult:
    """Aggregate one coarse tier from the STORE's native pixels (never a window, never the source).

    Order: factor -> identity -> tier set -> native store -> coarse store attrs -> epoch ->
    storage limit -> reserve -> store creation -> per-chunk (R, C) pass. When the native store exists but
    no native chunk lies under the range, the answer is `already_stored` with zero chunks (nothing to do,
    nothing changed).

    `keep` is BOTH an output and an input. Output: on `not_stored_storage_limit` /
    `not_stored_disk_reserve` / `not_stored_epoch_changed`, every chunk of the pass NOT PUBLISHED is put
    in `keep[(layer, edition, factor, R, C)]`. Input: the native pixels are read from the job tiles (the same
    pass's native tiles, which a refusal left in `keep`) FIRST and from the store second, so a coarse tier is
    still built when the native publish was refused. The refusal skips the WRITE only.

    The native and coarse passes carry DIFFERENT `incoming` estimates, so a footprint can
    have its native publish refused while this pass alone would be admitted. When the native pass of
    THIS layer was refused and left tiles in `keep` (their store path is None, so `native_identity` is
    'absent'), this pass is KEEP-ONLY: it computes the would-be chunk into `keep` and publishes
    nothing. A published coarse chunk would carry 'absent' sidecar entries that `check_provenance`
    compares against 'absent' and passes, so the store would then serve, to every session, a result
    built from native pixels that were never stored; the refusal must reach the coarse pass too.
    """
    factor = int(factor)
    if factor <= 1:
        raise ValueError("ensure_coarse needs a coarse factor > 1 (native is f1)")
    _validate_identity(layer, edition)
    if factor not in vizgrid_tier_factors(cfg):
        raise ValueError(f"factor {factor} is not in viz.tier_factors")

    native_store = store_dir(cfg, layer, edition, 1)
    native_present = _is_store(native_store)
    native_files: dict[tuple[int, int], Path | None] = (
        dict(vizgrid_identity._list_native_chunks(native_store)) if native_present else {}
    )
    for key in _keep_native_keys(keep, layer, edition):
        native_files.setdefault(key, None)
    if not native_present and not native_files:
        return CoarseResult("no_native", 0, 0, 0, 0)

    store = store_dir(cfg, layer, edition, factor)
    attrs = _read_store_attrs(store)
    if attrs is not None:
        mismatch = _coarse_identity_mismatch(attrs, layer, edition, factor)
        if mismatch:
            return CoarseResult("store_mismatch", 0, 0, 0, 0, detail=mismatch)
        try:
            layout = layout_from_attrs(attrs)
        except ValueError as exc:
            return CoarseResult("store_mismatch", 0, 0, 0, 0, detail=str(exc))
    else:
        layout = _new_layout(layer)

    start_epoch = current_epoch(layer, edition) if epoch is None else int(epoch)
    if current_epoch(layer, edition) != start_epoch:
        _keep_coarse_tiles(keep, cfg, layer, edition, win, factor, layout, native_files)
        return CoarseResult("not_stored_epoch_changed", 0, 0, 0, 0)

    chunks = chunks_meeting(win, factor)
    incoming = len(chunks) * CHUNK * CHUNK * len(layout.names) * np.dtype(COARSE_DTYPE).itemsize
    if _storage_limit_breached(cfg, incoming):
        _keep_coarse_tiles(keep, cfg, layer, edition, win, factor, layout, native_files)
        return CoarseResult("not_stored_storage_limit", 0, 0, 0, 0)
    if vizgrid_ensure._reserve_breached(cfg, store, incoming):
        _keep_coarse_tiles(keep, cfg, layer, edition, win, factor, layout, native_files)
        return CoarseResult("not_stored_disk_reserve", 0, 0, 0, 0)

    # This pass would be ADMITTED on its own (much smaller) estimate, but the
    # NATIVE pass of this layer was refused and its pixels are held only in `keep`. Publishing here
    # would persist a coarse chunk built from native pixels the store never stored, with sidecar
    # entries of 'absent' that `check_provenance` compares against 'absent' and passes, so every
    # session would then be served a result no native store backs. The native refusal reaches this
    # pass: it is keep-only. Same shape as the epoch refusal above: compute the would-be chunk into
    # `keep`, create no store, publish nothing.
    if _keep_native_keys(keep, layer, edition):
        _keep_coarse_tiles(keep, cfg, layer, edition, win, factor, layout, native_files)
        return CoarseResult(PERSIST_SESSION_ONLY, 0, 0, 0, 0)

    if attrs is None:
        try:
            _create_coarse_store(cfg, layer, edition, factor, layout)
        except _StoreMismatch as exc:
            return CoarseResult("store_mismatch", 0, 0, 0, 0, detail=_detail(exc))
        except OSError as exc:
            return CoarseResult("not_stored_write_failed", 0, 0, 0, 0, detail=_detail(exc))
    try:
        array = zarr.open_array(str(store), mode="r")
    except Exception as exc:  # noqa: BLE001 — an unreadable coarse store cannot be modified in place
        return CoarseResult("not_stored_chunk_unreadable", 0, 0, 0, 0, detail=_detail(exc))
    native_array = None
    if native_present:
        try:
            native_array = zarr.open_array(str(native_store), mode="r")
        except Exception as exc:  # noqa: BLE001 — the native store was present but is now unreadable
            return CoarseResult("not_stored_chunk_unreadable", 0, 0, 0, 0, detail=_detail(exc))

    published = 0
    unchanged = 0
    reaggregated = 0
    unrepresentable = 0
    for chunk_index, (R, C) in enumerate(chunks):
        under = _native_chunks_under(native_files, R, C, factor)
        previous_status, previous = _read_sidecar(store, R, C)
        current: dict[tuple[int, int], str] = {}
        for key in under:
            current[key] = vizgrid_identity.native_identity(cfg, layer, edition, key[0], key[1])

        chunk_file = _coarse_chunk_path(store, R, C)
        previous_map: dict[tuple[int, int], str] = {}
        if previous_status == "ok":
            for key, ident in previous.items():
                r, c = _parse_sidecar_key(key)
                if r is not None:
                    previous_map[(r, c)] = ident
        if previous_status != "ok" or not chunk_file.is_file():
            # With no usable previous sidecar, or with the coarse chunk FILE itself lost,
            # the WHOLE tile is rebuilt from zero. Patching only the cells over chunks present NOW
            # would leave the other cells at cov 0 - the lost chunk file carried them - while the new
            # sidecar (listing only the current chunks) lets check_provenance call that tile "ok".
            # A vanished chunk with no present native under it is still unchanged.
            if not under and not chunk_file.is_file():
                unchanged += 1
                continue
            if chunk_file.is_file():
                # An existing coarse chunk that cannot be decoded is never overwritten,
                # whichever way the previous sidecar read went; repair handles it separately.
                try:
                    vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C)
                except CoarseUnreadable as exc:
                    return CoarseResult(
                        "not_stored_chunk_unreadable", published, unchanged, reaggregated,
                        unrepresentable, detail=_detail(exc),
                    )
            tile_lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
            touched: set[tuple[int, int]] = set()
            for key in under:
                touched |= _cells_over_native(key[0], key[1], factor, R, C)
        else:
            changed: set[tuple[int, int]] = set()
            for key, ident in current.items():
                previous_ident = previous_map.get(key)
                if previous_ident == "damaged":
                    # A chunk recorded damaged stays unchanged while its bytes do. Comparing its
                    # fresh sha16 against the word "damaged" would re-publish the tile on every pass.
                    path = native_files.get(key)
                    if path is None or not _still_damaged(path):
                        changed.add(key)
                elif previous_ident != ident:
                    changed.add(key)
            for key in previous_map:
                if key not in current:
                    changed.add(key)
            if not changed:
                unchanged += 1
                continue

            if chunk_file.is_file():
                try:
                    tile_lanes = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C).lanes.copy()
                except CoarseUnreadable as exc:
                    return CoarseResult(
                        "not_stored_chunk_unreadable", published, unchanged, reaggregated,
                        unrepresentable, detail=_detail(exc),
                    )
            else:
                tile_lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
            touched = set()
            for key in changed:
                touched |= _cells_over_native(key[0], key[1], factor, R, C)

        sidecar_new: dict[str, str] = {}
        for (r, c), ident in current.items():
            path = native_files.get((r, c))
            if previous_map.get((r, c)) == "damaged" and path is not None and _still_damaged(path):
                # The damage marker must survive a re-publish caused by ANOTHER chunk. The bytes
                # that failed to decode have not changed, so `check_provenance` must keep flagging this cell.
                sidecar_new[_sidecar_key(r, c)] = "damaged"
            else:
                sidecar_new[_sidecar_key(r, c)] = (
                    "damaged" if ident in ("unreadable", "damaged") else ident
                )

        cache: dict[tuple[int, int], np.ndarray | None] = {}

        def _native_block(rr: int, cc: int):
            if (rr, cc) not in cache:
                # The same pass's job-native tile wins over the store; the store is opened once.
                payload = keep.get((layer, edition, 1, rr, cc)) if keep else None
                if payload is not None:
                    try:
                        cache[(rr, cc)] = _decode_native_chunk(layer, payload)
                    except Exception:  # noqa: BLE001 — an undecodable job tile reads as fill
                        cache[(rr, cc)] = None
                elif native_array is None:
                    cache[(rr, cc)] = None
                else:
                    try:
                        cache[(rr, cc)] = np.asarray(
                            native_array[rr * CHUNK : (rr + 1) * CHUNK, cc * CHUNK : (cc + 1) * CHUNK]
                        )
                    except Exception:  # noqa: BLE001 — an undecodable chunk reads as fill and is recorded
                        cache[(rr, cc)] = None
            return cache[(rr, cc)]

        # ONE aggregation per native chunk, reused by every cell it touches (a coarse chunk spans
        # up to f x f native chunks; aggregating per cell would re-read each one hundreds of times).
        partials_cache: dict[tuple[int, int], dict | None] = {}

        def _partials_for(rr: int, cc: int):
            nonlocal unrepresentable
            if (rr, cc) not in partials_cache:
                block = _native_block(rr, cc)
                if block is None:
                    sidecar_new[_sidecar_key(rr, cc)] = "damaged"
                    path = under.get((rr, cc))
                    if path is not None:  # a job-only native key has no store path to stat
                        _mark_damaged(path)
                    partials_cache[(rr, cc)] = None
                else:
                    partials, count = vizgrid_coarse._aggregate_native_chunk_full(
                        layer, layout, block, rr * CHUNK, cc * CHUNK, factor
                    )
                    unrepresentable += count
                    partials_cache[(rr, cc)] = partials
            return partials_cache[(rr, cc)]

        for cell in sorted(touched):
            parts: list[np.ndarray] = []
            for rr, cc in _native_chunks_under_cell(under, cell, factor):
                partials = _partials_for(rr, cc)
                if partials is None:
                    continue
                if cell in partials:
                    parts.append(partials[cell])
            if parts:
                combined = combine_partials(layout, parts)
            else:
                combined = np.zeros(len(layout.names), dtype=np.int64)
            local_r, local_c = cell[0] - R * CHUNK, cell[1] - C * CHUNK
            if 0 <= local_r < CHUNK and 0 <= local_c < CHUNK:
                tile_lanes[local_r, local_c, :] = combined.astype(np.uint32)
            reaggregated += 1

        outcome = vizgrid_coarse_store.write_coarse_chunk(
            cfg,
            layer,
            edition,
            factor,
            R,
            C,
            CoarseTile(factor, R, C, tile_lanes, layout),
            sidecar_new,
            epoch=start_epoch,
        )
        if outcome != "stored":
            _keep_coarse_tiles(
                keep,
                cfg,
                layer,
                edition,
                win,
                factor,
                layout,
                native_files,
                chunks=chunks[chunk_index:],
            )
            return CoarseResult(outcome, published, unchanged, reaggregated, unrepresentable)
        published += 1

    return CoarseResult(
        "stored" if published else "already_stored",
        published,
        unchanged,
        reaggregated,
        unrepresentable,
    )
