# SPDX-License-Identifier: Apache-2.0

"""Repair of damaged tiles: the repair itself, its queue and the `on_lost` consumer.
"""
from __future__ import annotations

import hashlib
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
import zarr

from app.core import viz_status
from app.core import vizgrid_coarse_store, vizgrid_identity, vizgrid_store
from app.core.vizgrid_clear import _display_locations
from app.core.vizgrid_coarse import CoarseUnreadable
from app.core.vizgrid_coarse_pass import CoarseResult, ensure_coarse
from app.core.vizgrid_coarse_store import _coarse_chunk_path, _parse_sidecar_key, _read_sidecar, _sidecar_path
from app.core.vizgrid_identity import _native_chunks_under
from app.core.vizgrid_inventory import inventory
from app.core.vizgrid_native import _is_store
from app.core.vizgrid_publish import current_epoch
from app.core.vizgrid_store import CHUNK, EF_LAYERS, root, store_dir, _validate_identity
from app.core.vizgrid_wire import ExtentsUnknown
from app.results import dbconnect
from app.results.viz_status_vocab import IDLE_LOST
from app.tier_contract import NativeWindow, vizgrid_tier_factors

_log = logging.getLogger("app.core.vizgrid")


# ── repair ───────────────────────────────────────────────────────────────────────────────────────────────


@dataclass
class RepairResult:
    """The outcome of one repair, with the footprints that met lost native and the damaged files."""

    outcome: str
    lost_native: tuple[tuple[int, int], ...]
    lost_footprints: tuple[tuple[str, int], ...]
    damaged: tuple[tuple[int, int], ...]
    coarse: CoarseResult | None = None
    detail: str | None = None


def _window_meets_chunk(win: NativeWindow, r: int, c: int) -> bool:
    return (
        win.row0 < (int(r) + 1) * CHUNK
        and win.row1 > int(r) * CHUNK
        and win.col0 < (int(c) + 1) * CHUNK
        and win.col1 > int(c) * CHUNK
    )


def _coarse_cov_positive(cov, factor: int, R: int, C: int, r: int, c: int) -> bool:
    """Does the coarse chunk (R, C) carry any coverage over native chunk (r, c)?

    The cells of coarse chunk (R, C) at factor `factor` that span native chunk (r, c), exactly the same
    span `Provenance.failed_cells` computes. With no usable sidecar this is the ONLY record of which
    native chunks the stored tile was aggregated from.
    """
    factor = int(factor)
    r0 = (int(r) * CHUNK) // factor - int(R) * CHUNK
    r1 = ((int(r) + 1) * CHUNK - 1) // factor - int(R) * CHUNK
    c0 = (int(c) * CHUNK) // factor - int(C) * CHUNK
    c1 = ((int(c) + 1) * CHUNK - 1) // factor - int(C) * CHUNK
    r0, c0 = max(r0, 0), max(c0, 0)
    r1, c1 = min(r1, CHUNK - 1), min(c1, CHUNK - 1)
    if r1 < r0 or c1 < c0:
        return False
    return bool((np.asarray(cov)[r0 : r1 + 1, c0 : c1 + 1] > 0).any())


def _lost_footprints(conn, lost_native) -> tuple[tuple[str, int], ...]:
    """Every display-DB Location, in ANY List, whose footprint B meets a lost native chunk.

    The geometry query and the `ExtentsUnknown` rule live ONCE, in `_display_locations`, which
    the clear's usage read shares; this function keeps its own signature and filters that reader's rows.
    An unparseable outline raises `ExtentsUnknown`, the fail-safe.
    """
    chunks = [(int(r), int(c)) for r, c in lost_native]
    return tuple(
        sorted(
            (row.list_id, row.location_id)
            for row in _display_locations(conn)
            if any(_window_meets_chunk(row.win, r, c) for r, c in chunks)
        )
    )


def _damaged_native_under(cfg, layer: str, edition: str, R: int, C: int, factor: int):
    """The PRESENT native chunks under coarse chunk (R, C) that cannot be decoded.

    Returns `(damaged, identities)`: the sorted damaged chunk keys, and the current identity of every
    present native chunk (freshly hashed). One decode attempt per present chunk, never a full scan.
    """
    native_store = store_dir(cfg, layer, edition, 1)
    under = _native_chunks_under(vizgrid_identity._list_native_chunks(native_store), R, C, factor)
    damaged: list[tuple[int, int]] = []
    identities: dict[tuple[int, int], str] = {}
    if not under:
        return damaged, identities
    try:
        array = zarr.open_array(str(native_store), mode="r")
    except Exception:  # noqa: BLE001 — an unreadable store leaves every present chunk unreadable
        array = None
    for key in sorted(under):
        if array is None:
            damaged.append(key)
        else:
            try:
                np.asarray(
                    array[key[0] * CHUNK : (key[0] + 1) * CHUNK,
                          key[1] * CHUNK : (key[1] + 1) * CHUNK]
                )
            except Exception:  # noqa: BLE001 — an undecodable chunk reads as fill (see `read_native`)
                damaged.append(key)
        identities[key] = vizgrid_identity.native_identity(cfg, layer, edition, key[0], key[1], rehash=True)
    return damaged, identities


_REPAIR_OUTCOMES = {
    "stored": "repaired",
    "already_stored": "nothing_to_repair",
    "no_native": "not_repaired_no_native",
    "not_stored_epoch_changed": "not_repaired_epoch_changed",
    "not_stored_disk_reserve": "not_repaired_disk_reserve",
    "not_stored_storage_limit": "not_repaired_storage_limit",
    "not_stored_chunk_unreadable": "not_repaired_coarse_unreadable",
    "not_stored_write_failed": "not_repaired_write_failed",
    # A coarse-store identity mismatch is its OWN token, never a write failure.
    "store_mismatch": "not_repaired_store_mismatch",
}


def repair(
    cfg,
    conn,
    layer: str,
    edition: str,
    factor: int,
    R: int,
    C: int,
    *,
    on_lost: Callable[[tuple[tuple[str, int], ...]], None] | None = None,
) -> RepairResult:
    """Re-aggregate one coarse chunk from the native present now, through the coarse pass.

    Reports `lost_native` (a previous sha16 now absent or unreadable) and `lost_footprints` (every
    Location, any List, whose B meets a lost native chunk), calls `on_lost` BEFORE it publishes, and
    leaves undecodable files in place (listed by `damaged`). Idempotent over unchanged "damaged"
    entries: the second repair answers `nothing_to_repair` and writes nothing. A missing/unreadable
    sidecar or a missing coarse chunk FILE is never `nothing_to_repair`: `ensure_coarse` rebuilds it,
    because the provenance check would otherwise keep reporting the damage forever.
    """
    _validate_identity(layer, edition)
    factor = int(factor)
    if factor <= 1:
        raise ValueError("repair needs a coarse factor > 1")
    if factor not in vizgrid_tier_factors(cfg):
        raise ValueError(f"factor {factor} is not in viz.tier_factors")
    R = int(R)
    C = int(C)
    if not _is_store(store_dir(cfg, layer, edition, 1)):
        return RepairResult("not_repaired_no_native", (), (), ())
    store = store_dir(cfg, layer, edition, factor)
    tile_present = _coarse_chunk_path(store, R, C).is_file()
    tile = None
    if tile_present:
        try:
            tile = vizgrid_coarse_store.read_coarse(cfg, layer, edition, factor, R, C)
        except CoarseUnreadable:
            return RepairResult("not_repaired_coarse_unreadable", (), (), ())

    start_epoch = current_epoch(layer, edition)
    previous_status, previous = _read_sidecar(store, R, C)
    previous_map: dict[tuple[int, int], str] = {}
    if previous_status == "ok" and previous is not None:
        for key, ident in previous.items():
            r, c = _parse_sidecar_key(key)
            if r is not None:
                previous_map[(r, c)] = ident

    damaged, identities = _damaged_native_under(cfg, layer, edition, R, C, factor)
    damaged_tuple = tuple(sorted(damaged))

    lost: list[tuple[int, int]] = []
    if previous_status == "ok":
        damaged_set = set(damaged)
        for (r, c), ident in previous_map.items():
            if ident == "damaged":
                continue
            if (r, c) in damaged_set:
                # Present but undecodable is lost.
                lost.append((r, c))
                continue
            current = vizgrid_identity.native_identity(cfg, layer, edition, r, c, rehash=True)
            if current in ("absent", "unreadable"):
                lost.append((r, c))
    elif tile is not None:
        # With no usable sidecar the stored tile itself is the record of which
                # native chunks it was aggregated from. A native chunk now absent (or present but undecodable)
                # whose coarse cells still carry coverage is LOST, and the Locations over it must be told before
                # the repair publishes. A chunk that never contributed (cov 0 over its cells) is not
                # lost: it was never calculated, so there is nothing to report.
        damaged_set = set(damaged)
        cov = np.asarray(tile.lanes[..., 0])
        for rr in range(R * factor, (R + 1) * factor):
            for cc in range(C * factor, (C + 1) * factor):
                if (rr, cc) in identities and (rr, cc) not in damaged_set:
                    continue  # present and decodable: not lost
                if _coarse_cov_positive(cov, factor, R, C, rr, cc):
                    lost.append((rr, cc))
    lost_native = tuple(sorted(lost))

    changed: set[tuple[int, int]] = set()
    for key, ident in identities.items():
        previous_ident = previous_map.get(key)
        if previous_ident is None:
            changed.add(key)
        elif previous_ident == "damaged":
            if key not in damaged:  # the same damaged bytes: nothing to rewrite
                changed.add(key)
        elif previous_ident != ident:
            changed.add(key)
    for key in previous_map:
        if key not in identities:
            changed.add(key)
    if not changed and previous_status == "ok" and tile_present:
        return RepairResult("nothing_to_repair", lost_native, (), damaged_tuple)

    lost_footprints: tuple[tuple[str, int], ...] = ()
    if lost_native:
        try:
            lost_footprints = _lost_footprints(conn, lost_native)
        except ExtentsUnknown:
            return RepairResult("not_repaired_usage_unknown", lost_native, (), damaged_tuple)
        if on_lost is not None:
            on_lost(lost_footprints)

    win = NativeWindow(
        R * CHUNK * factor,
        C * CHUNK * factor,
        (R + 1) * CHUNK * factor,
        (C + 1) * CHUNK * factor,
    )
    result = ensure_coarse(cfg, layer, edition, win, factor, epoch=start_epoch)
    outcome = _REPAIR_OUTCOMES.get(result.outcome, "not_repaired_write_failed")
    # The coarse result's own detail (the identity mismatch, the write error) is carried through, so
        # the caller never has to dig into `coarse` to learn the real cause.
    return RepairResult(
        outcome, lost_native, lost_footprints, damaged_tuple, coarse=result, detail=result.detail
    )


# ── repair queueing and the `on_lost` consumer ────────────────────────────────────────────────────────────
#
# The ONE queue for provenance failures: a cells request (or the drain, when a layer ends `lost`) asks for
# a repair of one coarse chunk, and the (layer, edition, factor, R, C, sidecar identity) key is remembered
# for the life of the process. A key that is queued, running, or has finished with ANY answer is never
# queued again; a repair that PUBLISHES writes a new sidecar, so a later failure on that chunk is a new
# key and is queued. The memo is process RAM and empties at restart.
_repair_memo: set[tuple[str, str, int, int, int, str]] = set()


_repair_guard = threading.Lock()


def _sidecar_identity(store: Path, R: int, C: int) -> str:
    """The queue key's sidecar identity: the sha16 of the sidecar BYTES, or `missing` / `unreadable`."""
    path = _sidecar_path(store, R, C)
    if not path.is_file():
        return "missing"
    try:
        payload = path.read_bytes()
    except OSError:
        return "unreadable"
    return hashlib.sha256(payload).hexdigest()[:16]


def _mark_lost(cfg, conn, layer: str, edition: str, lost_footprints) -> None:
    """The `on_lost` consumer: Complete -> Idle `lost`, BEFORE the repair publishes.

    Only a (List, Location) in the repair's `lost_footprints` whose List pin for THIS layer resolves to the
    repaired edition moves. `mark_idle(sources=(Complete,))` is a CAS under `viz_status._VIZ_DB_LOCK`, so
    the executor thread's write cannot race `_claim`; Requested, Processing, Failed and Idle rows are
    untouched by construction. An EF layer is on-demand and never drained, so `viz_status` does not describe it:
    its repair moves no row.
    """
    if layer in EF_LAYERS:
        return
    for list_id, location_id in lost_footprints:
        try:
            pin = vizgrid_store.list_pins(conn, cfg, str(list_id)).get(layer) or {}
            if pin.get("edition") != edition:
                continue
            # Only a COMPLETE row is a source. The check keeps a List that never tagged this
                        # Location from acquiring a spurious Idle row; `mark_idle`'s CAS still decides the move
                        # itself. `lost_footprints` covers ANY List, so a row that cannot be read (a missing row
                        # degrades to Idle, a raise is a could-not-look) is SKIPPED, never allowed to abort the
                        # repair before it publishes.
            row = viz_status.get_status_row(conn, str(list_id), int(location_id)) or {}
            if row.get("status") != viz_status.COMPLETE:
                continue
            viz_status.mark_idle(
                conn,
                str(list_id),
                int(location_id),
                reason=IDLE_LOST,
                sources=(viz_status.COMPLETE,),
            )
        except Exception:  # noqa: BLE001 — one bad row never aborts the repair's publish
            _log.exception(
                "vizgrid on_lost repair: skipping %s/%s (a row that cannot be read or moved)",
                list_id,
                location_id,
            )
            continue


def _lost_consumer(cfg, conn, layer: str, edition: str):
    """The `on_lost` hook handed to `repair` by the queued job."""

    def consume(lost_footprints):
        _mark_lost(cfg, conn, layer, edition, lost_footprints)

    return consume


def _forget_repair_key(key) -> None:
    """Drop one queued key from `_repair_memo` under the memo's OWN lock."""
    if key is None:
        return
    with _repair_guard:
        _repair_memo.discard(key)


def _run_repair(cfg, layer: str, edition: str, factor: int, R: int, C: int, key=None) -> None:
    """The executor body of a queued repair: its OWN RW connection, the `on_lost` consumer, then publish.

    The connection is opened HERE (never handed across threads) and closed in `finally`; `repair`'s
    `on_lost` runs before its publish, on this same connection, so the row transition and the publish are
    ordered as required. A repair that raises is logged and never leaves the executor's
    thread with an unhandled exception.

    A job that RAISES has not answered. On any exception (the connect, `on_lost`, or `repair`) the
    job discards its dedup `key`, so the next cells request or drain with the same sidecar identity queues
    one repair again instead of the chunk staying state 6 until the process restarts. A job that ANSWERED
    keeps its key, EXCEPT that a key whose sidecar identity has since changed (a repair that published
    wrote a new sidecar) is dropped: no later request can compute it again, and keeping it would make a
    later re-loss with the same `missing`/`unreadable` fallback identity collide.
    """
    conn = None
    failed = False
    try:
        conn = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        repair(
            cfg,
            conn,
            layer,
            edition,
            int(factor),
            int(R),
            int(C),
            on_lost=_lost_consumer(cfg, conn, layer, edition),
        )
    except Exception:  # noqa: BLE001 — a repair job never takes the process down
        failed = True
        _log.exception(
            "vizgrid repair failed for %s/%s f%s (%s, %s)", layer, edition, factor, R, C
        )
        _forget_repair_key(key)
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001 — an already-closed connection is not an error here
                pass
        if key is not None and not failed:
            try:
                current = _sidecar_identity(
                    store_dir(cfg, layer, edition, int(factor)), int(R), int(C)
                )
            except Exception:  # noqa: BLE001 — an unreadable identity proves no staleness
                current = None
            if current is not None and current != key[5]:
                _forget_repair_key(key)


def queue_repair(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> bool:
    """Queue ONE repair for a coarse chunk; True iff newly queued.

    False when this process holds no executor, or when the (layer, edition, factor, R, C,
    sidecar identity) key has already been queued, including a key whose repair finished with any answer,
    because a repair that published nothing leaves the sidecar bytes unchanged.
    """
    factor = int(factor)
    if factor <= 1:
        raise ValueError("queue_repair needs a coarse factor > 1")
    if factor not in vizgrid_tier_factors(cfg):
        raise ValueError(f"factor {factor} is not in viz.tier_factors")
    _validate_identity(layer, edition)
    # The executor is created and cleared at run time by start_executor / shutdown_executor, so read it when called.
    from app.core import vizgrid as _vg
    with _vg._executor_guard:
        executor = _vg._executor
    if executor is None:
        return False
    R = int(R)
    C = int(C)
    key = (layer, edition, factor, R, C, _sidecar_identity(store_dir(cfg, layer, edition, factor), R, C))
    with _repair_guard:
        if key in _repair_memo:
            return False
        _repair_memo.add(key)
    try:
        executor.submit(_run_repair, cfg, layer, edition, factor, R, C, key)
    except RuntimeError:
        # A submit after `shutdown_executor` raises: the key was never really queued, so drop it.
        with _repair_guard:
            _repair_memo.discard(key)
        return False
    return True


def damaged_files(cfg) -> list[dict]:
    """Every undecodable chunk file in the vizgrid stores.

    Discovery is a decode attempt per chunk file: the sidecar records native damage for repair, but an
    undecodable COARSE chunk has no other record, so both kinds are found by walking the stores'
    chunk files and trying to decode each. A user action (the Local data card), not a hot path.
    """
    base = root(cfg)
    if not base.is_dir():
        return []
    out: list[dict] = []
    for row in inventory(cfg):
        if row.get("layer") is None:
            continue
        store = base / str(row["path"])
        factor = int(row["factor"])
        try:
            array = zarr.open_array(str(store), mode="r")
        except Exception:  # noqa: BLE001 — an unopenable store leaves every chunk undecodable
            array = None
        chunk_root = store / "c"
        if not chunk_root.is_dir():
            continue
        for dirpath, _dirnames, filenames in os.walk(chunk_root):
            for name in sorted(filenames):
                if name.endswith(".tmp"):
                    continue
                path = Path(dirpath) / name
                parts = path.relative_to(chunk_root).parts
                if len(parts) == 2:
                    try:
                        r, c = int(parts[0]), int(parts[1])
                    except ValueError:
                        continue
                elif len(parts) == 3 and parts[2] == "0":
                    try:
                        r, c = int(parts[0]), int(parts[1])
                    except ValueError:
                        continue
                else:
                    continue
                if not _chunk_decodes(array, factor, r, c):
                    out.append(
                        {
                            "kind": "native" if factor == 1 else "coarse",
                            "layer": row["layer"],
                            "edition": row["edition"],
                            "factor": factor,
                            "R": r,
                            "C": c,
                            "path": str(path),
                            "size_bytes": path.stat().st_size,
                        }
                    )
    return sorted(out, key=lambda item: (item["kind"], item["factor"], item["R"], item["C"]))


def _chunk_decodes(array, factor: int, R: int, C: int) -> bool:
    """One decode attempt for a chunk file of a store already open (or `None`)."""
    if array is None:
        return False
    try:
        if int(factor) == 1:
            np.asarray(array[R * CHUNK : (R + 1) * CHUNK, C * CHUNK : (C + 1) * CHUNK])
        else:
            np.asarray(
                array[R * CHUNK : (R + 1) * CHUNK, C * CHUNK : (C + 1) * CHUNK, :]
            )
    except Exception:  # noqa: BLE001 — the decode is the measurement
        return False
    return True
