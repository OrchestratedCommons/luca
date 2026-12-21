# SPDX-License-Identifier: Apache-2.0

"""The global grid store: public facade of the `vizgrid_*` modules.

The native tier of the one global lattice lives at `<cache_dir>/vizgrid/v1/<layer>/<edition>/f1/`: one Zarr v3
array per (layer, edition), readable by plain `zarr.open_array`, shape (LATTICE_ROWS, LATTICE_COLS), chunks
(512, 512), zstd level 3 with checksum on, dtype and fill per the native table in `vizgrid_store`. Each
layer's source array sits on that lattice at an INTEGER row/column offset derived from its own coordinates
(never hard-coded). Missing chunks read as the fill value, which means NOT CALCULATED, the value a reader
must never confuse with a calculated 0.

The code is split by concern into sibling modules, and this module re-exports the family for callers
(`render.py`, `settings.py` and `viz_worker.py` import it). It also owns the executor, the jobs and the
layer pass. Siblings import their real modules.

CONCURRENCY MODEL (one process). All writers live in the API process. The clear barrier and the clear epoch
are in-process state; the per-chunk lock is in-process AND cross-process (`hydrate._file_lock`), so a chunk
publish is atomic even against a second process, but a second process's pass would not see an epoch bump.
The store therefore assumes a single API process, and `exclusive_clear` is built on these primitives.

The startup sweep removes `*.tmp` files UNCONDITIONALLY. That is safe for one reason: the sweep runs at
lifespan start, before any writer exists, so no publish can be in flight.

Nothing in the store is gated on a switch: every function runs unconditionally. `publish_slot` and
`cell_state` validate their identity and refuse loudly on a bad one; `exclusive_clear` is an in-process
primitive (barrier + epoch bump) that touches no disk.
"""
from __future__ import annotations

import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Callable, Mapping, Sequence

from app.core import zarr_store
from app.tier_contract import (
    LATTICE_COLS, LATTICE_PITCH_DEG, LATTICE_ROWS, NativeWindow, vizgrid_tier_factors,
)

from app.core.vizgrid_store import (  # re-export
    VIZGRID_CONTRACT, CHUNK, LAYERS, CORE_LAYERS, EF_LAYERS, active_layers, LAYER_DS_KEYS, LAYER_CFG_KEYS, NATIVE_DTYPE, NATIVE_FILL,
    NATIVE_ENCODING, ALERT_CONF_CLASS, ALERT_DAY_MAX, _EDITION_RE, _STEP_TOL_DEG, _SLAB_ROWS, OffLattice,
    SourceExtent, SourceCopy, NativeResult, _StoreMismatch, root, _validate_layer, _validate_edition,
    _validate_identity, store_dir, lock_path, _create_lock_path, current_edition, list_pins,
    calculable_editions, geometry_of, footprint, chunks_meeting,
)
from app.core.vizgrid_native import (  # re-export
    lattice_view, source_extent, source_window_slice, read_source_copy, _encode_tcl, _encode_alerts,
    _encode_presence, _layer_arrays, encode_native, _is_store, _read_store_attrs, _read_native_from_array,
    read_native, _window_stored,
)
from app.core.vizgrid_coarse import (  # re-export
    ALERT_CLASSES, DEFAULT_ALERT_CLASSES, HORIZON_FIRST_YEAR, COARSE_DTYPE, COARSE_FILL, _TCL_PRE2020_MAX,
    LaneLayout, _is_flag_lane, _lane, lane_layout, layout_from_attrs, _new_layout, _layout_for, CoarseTile,
    CoarseUnreadable, _aggregate_native_chunk_full, aggregate_native_chunk, combine_partials,
)
from app.core.vizgrid_identity import (  # re-export
    _identity_memo, _damaged_memo, _memo_guard, _MEMO_MAX, _memo_store, _mark_damaged, _still_damaged,
    _seed_identity, native_identity, _list_native_chunks, _native_chunks_under, _native_chunks_under_cell,
    _cells_over_native,
)
from app.core.vizgrid_publish import (  # re-export
    _Barrier, _registry_guard, _barriers, _chunk_locks, _epochs, _barrier_for, _chunk_lock_for,
    current_epoch, _bump_epoch, publish_slot, exclusive_clear, _pipeline_guard, _codec_pipeline,
    _encode_chunk, _encode_chunk_dtype, _decode_chunk_dtype, _decode_native_chunk, _decode_coarse_chunk,
    _publish_chunk_file, _identity_mismatch, _extent_mismatch, _create_store,
)
from app.core.vizgrid_coarse_store import (  # re-export
    _coarse_chunk_path, _sidecar_path, _sidecar_key, _parse_sidecar_key, _coarse_identity_mismatch,
    _create_coarse_store, read_coarse, _publish_coarse_chunk_file, _publish_sidecar_file, _read_sidecar,
    write_coarse_chunk, Provenance, check_provenance,
)
from app.core.vizgrid_inventory import (  # re-export
    sweep, _STORE_RE, _FACTOR_RE, _parse_store, _store_row, _unlisted_path, unlisted_in_edition,
    unlisted_outside_current_contract, inventory,
)
from app.core.vizgrid_ensure import (  # re-export
    _detail, _min_free_gb, _reserve_breached, _storage_limit_bytes, _store_usage, _store_usage_bytes,
    _storage_limit_breached, _keep_native_keys, _keep_native_tiles, _native_block_for,
    _read_native_window_j, _keep_coarse_tiles, _rederive_window, ensure_native,
)
from app.core.vizgrid_coarse_pass import CoarseResult, ensure_coarse  # re-export
from app.core.vizgrid_selection import (  # re-export
    Selection, default_selection, selection_from_date_filter, LayerEval, _alert_year_aligned, density_exact,
    _month_masks, _band_from_counts, evaluate_lanes, evaluate_native, evaluate_chunk,
)
from app.core.vizgrid_wire import (  # re-export
    CellState, NATIVE_STATES, HIGHEST_BIT, Drawn, ExtentsUnknown, coverage_pct, _emittable, encode_wire,
    DecodedWire, decode_wire, _window_cell_mask, Extents, location_extents, extents_fingerprint,
    _extents_memo, _extents_lock, _read_extents, extents,
)
from app.core.vizgrid_cellstate import (  # re-export
    CellStates, cell_state, ReadBack, _chunk_short, _source_extent_meets, read_back,
)
from app.core.vizgrid_clear import (  # re-export
    CLEAR_OUTCOMES, CLEAR_ROW_SOURCES, ClearResult, _DisplayLocation, _display_locations, _Usage,
    _read_usage, _list_names, _sorted_refs, _window_cells, _ClearPlan, _clear_plan, _consent_refusal,
    _clear_rows, _clear_write_slot, _exclusive_editions, _coarse_chunks_for_cells, _clear_native_cells,
    _drop_coarse_chunk, _clear_rebuild_coarse,
)
from app.core.vizgrid_repair import (  # re-export
    RepairResult, _window_meets_chunk, _coarse_cov_positive, _lost_footprints, _damaged_native_under,
    _REPAIR_OUTCOMES, repair, _repair_memo, _repair_guard, _sidecar_identity, _mark_lost, _lost_consumer,
    _forget_repair_key, _run_repair, queue_repair, damaged_files, _chunk_decodes,
)
from app.core.vizgrid_clear_ops import (  # re-export
    _freed_bytes, _cleared, _failed, clear_overlap, clear_locations, _status_rows, _clear_all_editions,
    clear_all, _remove_store, clear_earlier_format, _damaged_decodes_now, clear_damaged,
)
from app.core.vizgrid_jobs import (  # re-export
    JOB_COMPUTING, JOB_READY, JOB_FAILED, JOB_EXPIRED, PERSIST_STORED, PERSIST_SESSION_ONLY,
    JOB_FINISHED_TTL_S, JOB_IDLE_TTL_S, JOB_RESTART_LIMIT, JOB_EXPIRED_KEEP_S, JOB_READY_OUTCOMES,
    JOB_FAILED_OUTCOMES, JOB_COARSE_ELIGIBLE, Job,
)


def ensure_tiers(
    cfg,
    layer: str,
    edition: str,
    win: NativeWindow,
    *,
    epoch: int | None = None,
) -> dict[int, NativeResult | CoarseResult]:
    """One pass over the tier set: one epoch read, ensure_native, then every enabled f > 1 ascending.

    Stops when the NATIVE outcome is not `stored` / `already_stored` (nothing coarser can be built).

    This is the PLAIN pass (no restarts, no `keep`, no `rederive`). `run_layer_pass` is the same pass
    with the epoch-restart loop, the job `keep` and the drain's re-derivation set; the job and the drain
    both go through it. Nothing in `app/` calls this one; it is the acceptance harness's entry.
    """
    _validate_identity(layer, edition)
    start_epoch = current_epoch(layer, edition) if epoch is None else int(epoch)
    results: dict[int, NativeResult | CoarseResult] = {}
    native = ensure_native(cfg, layer, edition, win, epoch=start_epoch)
    results[1] = native
    if native.outcome not in ("stored", "already_stored"):
        return results
    for factor in vizgrid_tier_factors(cfg):
        if factor == 1:
            continue
        results[factor] = ensure_coarse(cfg, layer, edition, win, factor, epoch=start_epoch)
    return results


# ── the layer pass: the job's and the drain's shared restart loop ────────────────────────────────────────


@dataclass
class LayerPass:
    """One `run_layer_pass` call: its outcome token, its per-factor results and its restart count."""

    outcome: str
    results: dict[int, "NativeResult | CoarseResult"]
    restarts: int


# The failure classes, as ONE precedence over the pass's per-factor outcomes. The tokens below are
# checked first and each ends the layer as a failure, including the named source CRS refusals.
# `_drain_pass_outcome` then checks the controls
# (`not_stored_epoch_changed`, `not_stored_storage_limit`, `not_stored_disk_reserve`), then the two
# version-unavailable causes (`source_unreadable`, then `edition_not_current`); everything else (stored,
# already_stored, not_stored_chunk_unreadable) is the RETRY class the drain answers with its ONE
# re-derivation re-pass.
#
# PUBLIC on purpose: this is the ONE copy of the failure class, and `viz_worker` imports
# it rather than keeping a second list that could drift from this one unnoticed.
PASS_FAILURE_OUTCOMES: tuple[str, ...] = (
    "store_mismatch",
    "source_off_lattice",
    "source_crs_unreadable",
    "source_area_crs",
    "not_stored_snapshot_changed",
    "not_stored_write_failed",
)


def _drain_pass_outcome(results: Mapping[int, object]) -> str:
    """The layer's outcome token for the DRAIN (keep=None), from its per-factor results.

    The job's rule (with `keep`) is the last result's own token; this
    aggregate is what a drain needs, because a refusal on ONE tier must not be masked by a later tier that
    published. `not_stored_chunk_unreadable` deliberately maps to the RETRY class: the re-pass either
    rewrites the damaged chunk and the layer reads back ready, or the layer ends `lost`.
    """
    outcomes = {str(getattr(result, "outcome", "")) for result in results.values()}
    for token in PASS_FAILURE_OUTCOMES:
        if token in outcomes:
            return token
    if "not_stored_epoch_changed" in outcomes:
        return "not_stored_epoch_changed"
    if "not_stored_storage_limit" in outcomes:
        return "not_stored_storage_limit"
    if "not_stored_disk_reserve" in outcomes:
        return "not_stored_disk_reserve"
    if "source_unreadable" in outcomes:
        return "source_unreadable"
    if "edition_not_current" in outcomes:
        return "edition_not_current"
    return "stored"


def run_layer_pass(
    cfg,
    layer: str,
    edition: str,
    win: NativeWindow,
    factors: Sequence[int],
    *,
    keep: dict | None = None,
    should_restart: Callable[[], bool] | None = None,
    rederive: frozenset[tuple[int, int]] = frozenset(),
) -> LayerPass:
    """ONE layer's pass, with epoch restarts: the loop the job and the drain share.

    A pass reads its epoch ONCE and hands it to BOTH tiers, so a clear that lands mid-pass abandons the
    whole pass (native and coarse alike) instead of letting the coarse tier publish from native tiles a
    refused native publish left in `keep`.

    - `keep=None` (the drain): the coarse tiers run only after native `stored` / `already_stored` (the
      `ensure_tiers` rule), nothing is held, and the returned outcome is `_drain_pass_outcome`'s aggregate.
      With `keep` (the job), the job's eligibility rule is unchanged and the outcome is the last result's
      own token.
    - `should_restart` is checked BEFORE every restart. The drain passes its PROCESSING guard, so a row
      that left Processing is never restarted; the job passes nothing (no row owns a job).
    - `rederive` is handed to `ensure_native`; the job never passes it.
    - Restarts count per CALL of this function: the re-derivation re-pass is a second call, never a
      restart, and never counts against `JOB_RESTART_LIMIT`.

    `JOB_RESTART_LIMIT` is read here and NOWHERE ELSE: `_run_job_layer` calls this function.
    """
    _validate_identity(layer, edition)
    wanted = tuple(int(factor) for factor in factors)
    restarts = 0
    results: dict[int, NativeResult | CoarseResult] = {}
    while True:
        # `keep=None` STAYS None all the way down. Handing a fresh `{}` to `ensure_native`
                # and `ensure_coarse` made every keep-is-not-None branch run for the drain, so a storage-limit or
                # epoch refusal encoded and held tiles nothing would ever read.
        held = keep
        if keep is not None:
            keep.clear()
        pass_epoch = current_epoch(layer, edition)
        native = ensure_native(
            cfg, layer, edition, win, epoch=pass_epoch, keep=held, rederive=rederive
        )
        results = {1: native}
        outcome = native.outcome
        if outcome == "not_stored_epoch_changed" and restarts < JOB_RESTART_LIMIT and _may_restart(
            should_restart
        ):
            restarts += 1
            continue
        eligible = ("stored", "already_stored") if keep is None else JOB_COARSE_ELIGIBLE
        if outcome in eligible:
            restarted = False
            for factor in wanted:
                if factor <= 1:
                    continue
                coarse = ensure_coarse(
                    cfg, layer, edition, win, factor, epoch=pass_epoch, keep=held
                )
                results[factor] = coarse
                outcome = coarse.outcome
                if (
                    outcome == "not_stored_epoch_changed"
                    and restarts < JOB_RESTART_LIMIT
                    and _may_restart(should_restart)
                ):
                    restarts += 1
                    restarted = True
                    break
            if restarted:
                continue
        break
    if keep is None:
        outcome = _drain_pass_outcome(results)
    return LayerPass(outcome, results, restarts)


def _may_restart(should_restart: Callable[[], bool] | None) -> bool:
    """A restart is allowed when no guard was given, or the guard says the row is still ours."""
    return should_restart is None or bool(should_restart())


_executor: ThreadPoolExecutor | None = None
_executor_guard = threading.Lock()
_jobs: dict[str, Job] = {}
_job_index: dict[tuple, str] = {}
_jobs_guard = threading.Lock()


def _publish_job_tiles(job: Job, keep: Mapping) -> None:
    """Publish `keep` as the job's tiles by SWAPPING a NEW dict under `_jobs_guard`.

    Copy-on-write, the ONE discipline for every writer: a dict any request thread can read is never
    mutated in place. `_run_job_layer` merges here; `_expire_jobs` and `_enforce_job_cap` swap in `{}`.
    A reader (the route's `j_tiles = job_obj.tiles`, `_read_native_window_j`, `bytes_held`) therefore
    always iterates one immutable snapshot and can never see `dictionary changed size during iteration`.
    """
    with _jobs_guard:
        job.tiles = {**job.tiles, **dict(keep)}


def _publish_job_layer(job: Job, layer: str, outcome: str, restarts: int) -> None:
    """Publish one layer's outcome and restart count by SWAPPING new dicts under `_jobs_guard`.

    The same copy-on-write discipline as `_publish_job_tiles`: a request thread may iterate or
    serialize `layer_outcomes` / `restarts` while the worker writes them, so a write is never in
    place (extended to every dict the worker publishes).
    """
    with _jobs_guard:
        job.layer_outcomes = {**job.layer_outcomes, layer: outcome}
        job.restarts = {**job.restarts, layer: restarts}


def _discard_job(job: Job, key: tuple) -> None:
    """Remove a job that never reached the executor, so a dead COMPUTING entry is never joinable."""
    with _jobs_guard:
        if _jobs.get(job.job_id) is job:
            _jobs.pop(job.job_id, None)
        if _job_index.get(key) == job.job_id:
            _job_index.pop(key, None)


def _single_process() -> bool:
    """The one parser of `WEB_CONCURRENCY` (the startup sweep in api/main_workers.py calls this too): single-worker
    when the value is at most 1 (unset reads as 1). `serve` always runs one worker (workers=1,
    WEB_CONCURRENCY=1) and holds a data-directory lock (app/serve_lock.py), so this is False only for a launch
    that bypasses `serve`. An unreadable value is NOT provably single-worker, so it answers False (fail-safe)."""
    try:
        return int(os.environ.get("WEB_CONCURRENCY", "1")) <= 1
    except ValueError:
        return False


def start_executor(cfg) -> bool:
    """Create the process's ONE calculation executor. False (and no executor) when multi-worker."""
    global _executor
    if not _single_process():
        return False
    with _executor_guard:
        if _executor is None:
            _executor = ThreadPoolExecutor(
                max_workers=max(1, int(cfg.viz.jit_workers)),
                thread_name_prefix="vizgrid-jit",
            )
    return True


def shutdown_executor() -> None:
    """End the executor at lifespan exit: pending jobs are cancelled and the job table (process RAM) ends with it."""
    global _executor
    with _executor_guard:
        executor, _executor = _executor, None
    if executor is not None:
        executor.shutdown(wait=False, cancel_futures=True)
    # A job cancelled by `cancel_futures=True` never runs its body, so any entry still COMPUTING
        # would keep `finished_at=None` forever and every later ensure with its key would join a dead job.
        # Mark such entries ended here (the job table is process RAM and this is its exit anyway).
    now = _now()
    with _jobs_guard:
        for job in _jobs.values():
            if job.finished_at is None:
                job.finished_at = now
                job.state = JOB_EXPIRED
                job.tiles = {}
                _job_index.pop(_job_key(job), None)


def _now() -> float:
    """The one clock the job table reads (injectable in tests by patching this name)."""
    return time.time()


def _job_key(job: Job) -> tuple:
    return (job.list_id, int(job.location_id), job.editions, int(job.factor))


def executor_ready() -> bool:
    """True when this process holds a live calculation executor (the 503 gate)."""
    with _executor_guard:
        return _executor is not None


def store_exists(cfg, layer: str, edition: str, factor: int = 1) -> bool:
    """Does this (layer, edition, factor) store exist? The `not_captured` discriminator."""
    return _is_store(store_dir(cfg, layer, edition, int(factor)))


def _expire_jobs(now: float) -> None:
    """The lazy job lifetime, judged on every table access (no new thread). Caller holds `_jobs_guard`."""
    for job_id, job in list(_jobs.items()):
        if job.finished_at is None:
            continue
        if job.state == JOB_EXPIRED:
            if now - job.finished_at > JOB_EXPIRED_KEEP_S:
                _jobs.pop(job_id, None)
            continue
        if now - job.finished_at > JOB_FINISHED_TTL_S or now - job.last_read_at > JOB_IDLE_TTL_S:
            job.state = JOB_EXPIRED
            job.tiles = {}  # swap, never mutate the dict a reader may be iterating
            _job_index.pop(_job_key(job), None)


def _enforce_job_cap(cfg) -> None:
    """The job table's RAM cap: over `viz.jit_cache_mb`, the OLDEST FINISHED job's tiles are dropped first.

    Two stated bounds, because a rule that says only "oldest first" is silent on both:
    a COMPUTING job is never dropped (it is the only source of its requester's map), and a lone
    finished job keeps its tiles even over the cap (there is no older job to drop, and dropping it would
    turn its own requester's `ready` answer into `expired`). So a single session-only job may exceed the
    cap; the cap is enforced across finished jobs.
    """
    cap = max(0, int(cfg.viz.jit_cache_mb)) * 1024 * 1024
    with _jobs_guard:
        _expire_jobs(_now())
        finished = sorted(
            (job for job in _jobs.values() if job.finished_at is not None and job.tiles),
            key=lambda job: (job.finished_at, job.job_id),
        )
        total = sum(job.bytes_held() for job in _jobs.values())
        while total > cap and len(finished) > 1:
            victim = finished.pop(0)
            total -= victim.bytes_held()
            victim.tiles = {}  # swap, never mutate the dict a reader may be iterating
            victim.state = JOB_EXPIRED
            _job_index.pop(_job_key(victim), None)


def ensure_job(cfg, list_id, location_id, win, factor, editions) -> Job:
    """Start, or join, the calculation job for `(List, Location, editions, factor)`.

    Joining is by the whole key under one lock (the in-flight idiom): two ensures with the same key
    return ONE `job_id`. The job body runs on the executor, so it outlives this request.

    Stated: a FINISHED job stays joinable until its lifetime ends, including a `failed` one,
    so a re-ensure inside the 600 s window joins the failed job instead of retrying it. That is the
    lifetime defined above; a caller that wants a retry must wait out that window (or name a fresh key).
    """
    key = (str(list_id), int(location_id), tuple(editions), int(factor))
    now = _now()
    with _jobs_guard:
        _expire_jobs(now)
        existing_id = _job_index.get(key)
        existing = _jobs.get(existing_id) if existing_id is not None else None
        if existing is not None and existing.state != JOB_EXPIRED:
            existing.last_read_at = now
            return existing
        job = Job(
            job_id=uuid.uuid4().hex,
            list_id=str(list_id),
            location_id=int(location_id),
            factor=int(factor),
            editions=tuple(editions),
            created_at=now,
            last_read_at=now,
        )
        _jobs[job.job_id] = job
        _job_index[key] = job.job_id
    with _executor_guard:
        executor = _executor
    if executor is None:
        _discard_job(job, key)
        raise RuntimeError("vizgrid executor is unavailable (WEB_CONCURRENCY > 1)")
    try:
        executor.submit(_run_job, cfg, job, win)
    except RuntimeError:
        # A submit after `shutdown_executor` raises: never leave the COMPUTING entry behind.
        _discard_job(job, key)
        raise
    return job


def job_for(list_id, job_id) -> Job | None:
    """The job `job_id` for `list_id`, or None: unknown, dropped, ended, or another List's.

    A live job's `last_read_at` is marked here; this read is what the 120 s idle lifetime counts from.
    """
    if not job_id:
        return None
    now = _now()
    with _jobs_guard:
        _expire_jobs(now)
        job = _jobs.get(str(job_id))
        if job is None or job.list_id != str(list_id) or job.state == JOB_EXPIRED:
            return None
        job.last_read_at = now
        return job


def _run_job_layer(cfg, job: Job, layer: str, edition: str, win: NativeWindow) -> None:
    """One layer's pass, through the ONE shared restart loop (`run_layer_pass`), and its outcome.

    A pass reads its epoch ONCE and hands it to BOTH tiers, so a clear that lands mid-pass abandons the
    whole pass (native and coarse alike) instead of letting the coarse tier publish from native tiles
    the refused native publish left in `keep`. After the restart limit the pass stops retrying and its
    tiles stay in the job table. The job never passes `rederive`: the re-derivation re-pass belongs to the
    drain, whose read-back names the chunks. `keep` is passed, so the job's coarse-eligibility rule and its
    last-result outcome token are unchanged.
    """
    keep: dict = {}
    result = run_layer_pass(cfg, layer, edition, win, (int(job.factor),), keep=keep)
    outcome = result.outcome
    if keep:
        # The pass published nothing (or only part of it) and its tiles are held in the job table for its
                # requester's session. The layer's outcome says so by name (the kept-in-table token), UNLESS the
                # pass itself hard-failed: a `store_mismatch` / `not_stored_chunk_unreadable` is never masked by
                # `session_only`. The tiles are still held either way (persist is decided below).
        _publish_job_tiles(job, keep)
        _enforce_job_cap(cfg)
        if outcome not in JOB_FAILED_OUTCOMES:
            outcome = PERSIST_SESSION_ONLY
    _publish_job_layer(job, layer, outcome, result.restarts)


def _run_job(cfg, job: Job, win: NativeWindow) -> None:
    """The job body: every calculable layer's pass, then the job-wide state."""
    try:
        for layer, edition in job.editions:
            _run_job_layer(cfg, job, layer, edition, win)
        # A layer that is not calculable at its pinned edition runs no pass. Published in
                # ONE swap so a reader never sees a half-built mapping.
        outcomes_map = dict(job.layer_outcomes)
        # The default covers the job's own layer set: the core layers, plus the EF layers when the job included any.
        job_layers = CORE_LAYERS + (EF_LAYERS if any(layer in EF_LAYERS for layer, _e in job.editions) else ())
        for layer in job_layers:
            outcomes_map.setdefault(layer, "edition_not_current")
        with _jobs_guard:
            job.layer_outcomes = outcomes_map
        outcomes = set(outcomes_map.values())
        # Persist is JOB-WIDE and refusals are per layer, so the rule is stated once: the job is
                # `session_only` if it holds ANY tile in the table (a layer's pass was refused, whether or not that
                # layer then also hard-failed), else `stored`.
        job.persist = PERSIST_SESSION_ONLY if job.tiles else PERSIST_STORED
        job.state = JOB_FAILED if outcomes & JOB_FAILED_OUTCOMES else JOB_READY
    except BaseException:  # noqa: BLE001 — a raised job is `failed`, never a silently dead entry
        job.state = JOB_FAILED
    finally:
        job.finished_at = _now()
        # The 120 s idle lifetime must count from the moment the job FINISHES, not from
                # its creation. A pass that computes for longer than that (a cold multi-layer footprint) would
                # otherwise be `expired` the instant it finished, before its requester could ever read `ready`.
        job.last_read_at = job.finished_at
        _enforce_job_cap(cfg)
