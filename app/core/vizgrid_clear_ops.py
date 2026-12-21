# SPDX-License-Identifier: Apache-2.0

"""The clear operations: by Location, everything, the earlier format and damaged files.
"""
from __future__ import annotations

import logging
import os
import shutil
import uuid
from pathlib import Path
from typing import Sequence

import zarr

from app.core import viz_status
from app.core import vizgrid_clear, vizgrid_store
from app.core.vizgrid_clear import (
    _clear_plan, _clear_rebuild_coarse, _clear_rows, ClearResult, _coarse_chunks_for_cells,
    _consent_refusal, _exclusive_editions,
)
from app.core.vizgrid_ensure import _detail, _store_usage
from app.core.vizgrid_inventory import inventory
from app.core.vizgrid_publish import _barriers, _epochs, exclusive_clear, _registry_guard
from app.core.vizgrid_repair import _chunk_decodes, damaged_files, _window_meets_chunk
from app.core.vizgrid_store import _EDITION_RE, LAYERS, active_layers, root, store_dir
from app.tier_contract import vizgrid_tier_factors

_log = logging.getLogger("app.core.vizgrid")


def _freed_bytes(cfg, usage_before: tuple[int, bool]) -> int | None:
    """The ONE accounting: `freed = max(0, usage_before - usage_after)`.

    `usage` is the STORE (`_store_usage`), so "freed" means removed from the store, not from the
    disk: an app-wide clear whose `rmtree` fails leaves its trash on disk, and those bytes still
    count as freed from the store, exactly as the clear leaves the trash for the sweep. It is `None` when
    EITHER measurement was incomplete: the difference of two partial walks is not a figure, so
    the wire states "unknown" rather than a number that silently left unreadable files out.
    """
    after_bytes, after_complete = _store_usage(cfg)
    before_bytes, before_complete = usage_before
    if not (before_complete and after_complete):
        return None
    return max(0, int(before_bytes) - int(after_bytes))


def _cleared(cfg, usage_before: tuple[int, bool], rows_cleared: int, files_removed: int) -> ClearResult:
    """A `cleared` answer with the ONE accounting (`_freed_bytes`)."""
    return ClearResult(
        "cleared",
        freed_bytes=_freed_bytes(cfg, usage_before),
        rows_cleared=rows_cleared,
        files_removed=files_removed,
    )


def _failed(cfg, usage_before: tuple[int, bool], rows_cleared: int, files_removed: int, detail: str | None) -> ClearResult:
    """A `clear_failed` answer that still carries what WAS removed.

    A refusal part-way through a clear leaves the bytes it already removed removed, so the result reports
    them: reporting zero removed after files were removed is the lie this exists to prevent. A freed
    figure that could not be measured is `None`, never a partial number.
    """
    return ClearResult(
        "clear_failed",
        freed_bytes=_freed_bytes(cfg, usage_before),
        rows_cleared=rows_cleared,
        files_removed=files_removed,
        detail=detail,
    )


def clear_overlap(cfg, conn, targets: Sequence[tuple[str, int]]) -> tuple[tuple[str, str], ...]:
    """The overlap preview: the Lists other than the targets' Lists that share the target area.

    Raises `ExtentsUnknown` when a Location's outline does not parse.
    """
    usage = vizgrid_clear._read_usage(cfg, conn)
    return _clear_plan(conn, usage, targets, hard=False).overlap


def clear_locations(
    cfg,
    conn,
    targets: Sequence[tuple[str, int]],
    *,
    hard: bool = False,
    acknowledged: frozenset[str] = frozenset(),
) -> ClearResult:
    """A Clear (or Hard clear) of one Location's or several Locations' footprints.

    The order is fixed, and every step's failure mode is stated at its own line. The coarse rebuild covers
    the factors in `vizgrid_tier_factors(cfg)`: a coarse store left at a factor no longer configured is
    not rebuilt (the enabled tiers are the rebuild set).
    """
    targets = tuple((str(list_id), int(loc_id)) for list_id, loc_id in targets)
    usage_before = _store_usage(cfg)
    try:
        usage = vizgrid_clear._read_usage(cfg, conn)
    except Exception as exc:  # noqa: BLE001 — an unknown usage removes nothing, not even a row
        return ClearResult("usage_unknown", detail=_detail(exc))
    try:
        plan = _clear_plan(conn, usage, targets, hard=hard)
    except Exception as exc:  # noqa: BLE001 — a plan that cannot be computed removes nothing
        return ClearResult("usage_unknown", detail=_detail(exc))
    if hard:
        refusal = _consent_refusal(plan.overlap, acknowledged)
        if refusal is not None:
            return ClearResult("overlap_changed", overlap=plan.overlap, detail=refusal)
    moved, error = _clear_rows(conn, plan.rows)
    if error is not None:
        return _failed(cfg, usage_before, moved, 0, error)
    files_removed = 0
    held = set(plan.removals)
    factors = tuple(factor for factor in vizgrid_tier_factors(cfg) if factor > 1)
    with _exclusive_editions(sorted(held)):
        try:
            usage_second = vizgrid_clear._read_usage(cfg, conn)
        except Exception as exc:  # noqa: BLE001 — rows already moved stay moved (under-claim only)
            return ClearResult("usage_unknown", rows_cleared=moved, detail=_detail(exc))
        try:
            plan_second = _clear_plan(conn, usage_second, targets, hard=hard)
        except Exception as exc:  # noqa: BLE001 — a plan that cannot be computed removes nothing
            return ClearResult("usage_unknown", rows_cleared=moved, detail=_detail(exc))
        if hard:
            refusal = _consent_refusal(plan_second.overlap, acknowledged)
            if refusal is not None:
                return ClearResult(
                    "overlap_changed",
                    overlap=plan_second.overlap,
                    rows_cleared=moved,
                    detail=refusal,
                )
        moved_second, error = _clear_rows(conn, plan_second.rows)
        moved += moved_second
        if error is not None:
            return _failed(cfg, usage_before, moved, files_removed, error)
        skipped: list[tuple[str, str]] = []
        for key in sorted(plan_second.removals):
            if key not in held:
                # The bytes removed are the SECOND plan's, on the editions whose barriers are held.
                                # An edition the second read names but the first did not is REPORTED, never silently
                                # dropped: its pixels stay stored (under-claim), and `detail` names what was skipped.
                skipped.append(key)
                continue
            layer, edition = key
            cells = plan_second.removals[key]
            outcome, removed, detail = vizgrid_clear._clear_native_cells(cfg, layer, edition, cells)
            files_removed += removed
            if outcome != "stored":
                return _failed(cfg, usage_before, moved, files_removed, detail)
            for factor in factors:
                for R, C in _coarse_chunks_for_cells(cells, factor):
                    outcome, removed, detail = _clear_rebuild_coarse(
                        cfg, layer, edition, factor, R, C
                    )
                    files_removed += removed
                    if outcome == "not_stored_write_failed":
                        return _failed(
                            cfg,
                            usage_before,
                            moved,
                            files_removed,
                            f"coarse chunk {layer}/{edition}/f{factor} ({R}, {C}) left unrebuilt: {detail}",
                        )
    result = _cleared(cfg, usage_before, moved, files_removed)
    return ClearResult(
        result.outcome,
        freed_bytes=result.freed_bytes,
        kept_cells=plan_second.kept_cells,
        kept_lists=plan_second.kept_lists,
        rows_cleared=result.rows_cleared,
        files_removed=result.files_removed,
        detail=(
            f"the second plan named editions whose barriers were not held: {skipped}"
            if skipped
            else None
        ),
    )


def _status_rows(conn, status: str) -> tuple[tuple[str, int], ...]:
    """Every row of the display DB in one status, ascending."""
    rows = conn.execute(
        "SELECT list_id, location_id FROM viz_status WHERE status = ? ORDER BY list_id, location_id",
        [status],
    ).fetchall()
    return tuple((str(list_id), int(location_id)) for list_id, location_id in rows)


def _clear_all_editions(cfg, conn) -> tuple[tuple[str, str], ...]:
    """Every (layer, edition) that could hold or receive data, so no pass can be missed.

    Four sources, all of them: every edition in `inventory`, every edition in this process's barrier or
    epoch registry, every edition any List pins, and each layer's current edition. An entry whose edition
    is not a 16-hex identity is dropped: it is not a store path and `exclusive_clear` would refuse it.
    """
    keys: set[tuple[str, str]] = set()
    for row in inventory(cfg):
        layer, edition = row.get("layer"), row.get("edition")
        if layer and edition:
            keys.add((str(layer), str(edition)))
    with _registry_guard:
        keys.update((str(layer), str(edition)) for layer, edition in _barriers)
        keys.update((str(layer), str(edition)) for layer, edition in _epochs)
    for layer in active_layers(cfg):
        keys.add((layer, vizgrid_store.current_edition(cfg, layer)))
    for list_id, _name in conn.execute("SELECT list_id, name FROM lists").fetchall():
        pins = vizgrid_store.list_pins(conn, cfg, str(list_id))
        for layer in LAYERS:
            edition = pins[layer].get("edition")
            if edition:
                keys.add((layer, str(edition)))
    return tuple(sorted((layer, edition) for layer, edition in keys if _EDITION_RE.match(edition)))


def clear_all(cfg, conn) -> ClearResult:
    """The app-wide clear: every Complete row Idle `cleared`, one rename, then the trash.

    Order, and the reason for each step: the rows move first; then, holding `exclusive_clear` for
    every edition that could hold or receive data, the row move runs AGAIN (every Complete row Idle
    `cleared`, every Processing row back to Requested through the existing `requeue`), which is what makes
    a drain pass that read its store back before the bump fail its Complete CAS; then ONE rename of
    `vizgrid/` to one `vizgrid.trash-<uuid4 hex>`; then, OUTSIDE the barriers, the trash is deleted. A
    refused rename answers `clear_failed` with the store byte-identical (the rows already moved stay
    moved: under-claim only), and a failed delete leaves the trash for the existing sweep.
    """
    usage_before = _store_usage(cfg)
    moved, error = _clear_rows(conn, _status_rows(conn, viz_status.COMPLETE))
    if error is not None:
        return _failed(cfg, usage_before, moved, 0, error)
    base = root(cfg)
    try:
        editions = _clear_all_editions(cfg, conn)
    except Exception as exc:  # noqa: BLE001 — a registry/pin read that fails leaves the store untouched
        return _failed(cfg, usage_before, moved, 0, _detail(exc))
    with _exclusive_editions(editions):
        moved_second, error = _clear_rows(conn, _status_rows(conn, viz_status.COMPLETE))
        moved += moved_second
        if error is not None:
            return _failed(cfg, usage_before, moved, 0, error)
        for list_id, location_id in _status_rows(conn, viz_status.PROCESSING):
            try:
                viz_status.requeue(
                    conn, list_id, location_id, sources=(viz_status.PROCESSING,)
                )
            except Exception as exc:  # noqa: BLE001 — a row that cannot be requeued stops the clear
                return _failed(cfg, usage_before, moved, 0, _detail(exc))
        if not base.is_dir():
            return ClearResult("cleared", freed_bytes=0, rows_cleared=moved)
        trash = Path(cfg.datasets.cache_dir) / f"vizgrid.trash-{uuid.uuid4().hex}"
        try:
            os.rename(base, trash)
        except OSError as exc:
            return _failed(cfg, usage_before, moved, 0, _detail(exc))
    try:
        shutil.rmtree(trash)
    except OSError:  # noqa: BLE001 — the existing sweep removes a trash a failed delete leaves behind
        _log.warning("vizgrid clear: the trash %s could not be deleted; the sweep will remove it", trash)
    return _cleared(cfg, usage_before, moved, 0)


def _remove_store(cfg, path: Path) -> str | None:
    """Rename one store to a `vizgrid.trash-<uuid4 hex>` sibling, then delete it. Returns
    the refusal detail, or `None`. A refused rename leaves the store byte-identical."""
    trash = Path(cfg.datasets.cache_dir) / f"vizgrid.trash-{uuid.uuid4().hex}"
    try:
        os.rename(path, trash)
    except OSError as exc:
        return _detail(exc)
    try:
        shutil.rmtree(trash)
    except OSError:  # noqa: BLE001 — the existing sweep removes a trash a failed delete leaves behind
        _log.warning("vizgrid clear: the trash %s could not be deleted; the sweep will remove it", trash)
    return None


def clear_earlier_format(cfg) -> ClearResult:
    """Remove every store the inventory lists as `earlier_format`, and nothing else.

    No barrier: nothing writes an old contract, and no row moves (those rows already read
    `format_changed`). A refused rename answers `clear_failed` with the stores it did not remove intact.
    `files_removed` counts the STORE DIRECTORIES removed (one per earlier-format store), not files: for
    this operation a store is the unit.
    """
    usage_before = _store_usage(cfg)
    rows = [row for row in inventory(cfg) if row.get("status") == "earlier_format"]
    files_removed = 0
    for row in rows:
        store = root(cfg) / str(row["path"])
        refusal = _remove_store(cfg, store)
        if refusal is not None:
            return _failed(cfg, usage_before, 0, files_removed, refusal)
        files_removed += 1
    return _cleared(cfg, usage_before, 0, files_removed)


def _damaged_decodes_now(cfg, item) -> bool:
    """Decode the named chunk again under the barrier. A pass may have rewritten it, so it may hold
    a Complete row's pixels and must not be removed."""
    store = store_dir(cfg, item["layer"], item["edition"], int(item["factor"]))
    try:
        array = zarr.open_array(str(store), mode="r")
    except Exception:  # noqa: BLE001 — a store that cannot be opened is still undecodable
        return False
    return _chunk_decodes(array, int(item["factor"]), int(item["R"]), int(item["C"]))


def clear_damaged(cfg, conn) -> ClearResult:
    """Clear the damaged files `damaged_files` lists NOW (the client sends no paths).

    Native files first, then coarse ones. Per file, under `exclusive_clear` of its (layer, edition): the
    file is decoded AGAIN and skipped when it now decodes. A native file moves the rows that meet its
    chunk window, is removed, and the coarse chunks over it are rebuilt. A coarse file is NEVER
    removed while it can be rebuilt: the chunk rebuilt from the intact native under it, then its sidecar,
    replace it, so no moment exists in which the chunk is absent; a rebuild left with ZERO coverage
    removes the chunk with its sidecar instead. A refused publish leaves the damaged file
    byte-identical, still listed, its cells still state 6, and answers `clear_failed`. The coarse rebuild
    covers the factors in `vizgrid_tier_factors(cfg)`.
    """
    usage_before = _store_usage(cfg)
    items = sorted(
        damaged_files(cfg),
        key=lambda item: (
            0 if item["kind"] == "native" else 1,
            int(item["factor"]),
            int(item["R"]),
            int(item["C"]),
        ),
    )
    factors = tuple(factor for factor in vizgrid_tier_factors(cfg) if factor > 1)
    rows_cleared = 0
    files_removed = 0
    for item in items:
        layer, edition = str(item["layer"]), str(item["edition"])
        factor, R, C = int(item["factor"]), int(item["R"]), int(item["C"])
        with exclusive_clear(layer, edition):
            if _damaged_decodes_now(cfg, item):
                continue
            if item["kind"] == "native":
                try:
                    usage = vizgrid_clear._read_usage(cfg, conn)
                except Exception as exc:  # noqa: BLE001 — an unknown usage removes nothing
                    return ClearResult(
                        "usage_unknown",
                        freed_bytes=_freed_bytes(cfg, usage_before),
                        rows_cleared=rows_cleared,
                        files_removed=files_removed,
                        detail=_detail(exc),
                    )
                meeting = tuple(
                    (row.list_id, row.location_id)
                    for row in usage
                    if row.editions.get(layer) == edition and _window_meets_chunk(row.win, R, C)
                )
                moved, error = _clear_rows(conn, meeting)
                rows_cleared += moved
                if error is not None:
                    return _failed(cfg, usage_before, rows_cleared, files_removed, error)
                try:
                    Path(str(item["path"])).unlink()
                except OSError as exc:
                    return _failed(cfg, usage_before, rows_cleared, files_removed, _detail(exc))
                files_removed += 1
                for coarse_factor in factors:
                    outcome, removed, detail = _clear_rebuild_coarse(
                        cfg, layer, edition, coarse_factor, R // coarse_factor, C // coarse_factor
                    )
                    files_removed += removed
                    if outcome == "not_stored_write_failed":
                        return _failed(
                            cfg,
                            usage_before,
                            rows_cleared,
                            files_removed,
                            f"coarse chunk {layer}/{edition}/f{coarse_factor} left unrebuilt: {detail}",
                        )
            else:
                outcome, removed, detail = _clear_rebuild_coarse(cfg, layer, edition, factor, R, C)
                files_removed += removed
                if outcome == "not_stored_write_failed":
                    return _failed(
                        cfg,
                        usage_before,
                        rows_cleared,
                        files_removed,
                        f"damaged coarse chunk {layer}/{edition}/f{factor} ({R}, {C}) "
                        f"left byte-identical: {detail}",
                    )
    return _cleared(cfg, usage_before, rows_cleared, files_removed)
