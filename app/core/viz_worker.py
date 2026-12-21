# SPDX-License-Identifier: Apache-2.0

"""Large-AOI precompute drain worker.

Drains viz_status rows in Requested, computes the map grid for each on the global grid store, and
drives the viz_status state machine to a terminal state.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Iterator, Sequence

import duckdb
from shapely.geometry import shape

from app.config import AppConfig, loss_years
from app.core import datasets, footprint, hydrate, viz_status, vizgrid
from app.results import dbconnect, queries
from app.results.viz_status_vocab import (
    ALL_FAILURE_REASONS,
    IDLE_LOST,
    IDLE_STORAGE_FULL,
    REASON_BAD_GEOMETRY,
    REASON_FACTOR_FAIL,
    REASON_LADDER_ERROR,
    REASON_NO_GEOMETRY,
    REASON_NOT_FOUND,
    REASON_PARTIAL_FAIL,
    REASON_RESOLUTION_MISMATCH,
    REASON_TIMEOUT,
    REASON_TOTAL_FAIL,
    REASON_WORKER_DIED,
    VERSION_UNAVAILABLE_PREFIX,
    is_version_unavailable,
)

_log = logging.getLogger(__name__)

# The four worker control values, never persisted. The failure reasons are single-sourced in
# `app.results.viz_status_vocab` (ALL_FAILURE_REASONS) and imported above under their REASON_* names.
REASON_COMPLETE = "complete"
REASON_CANCELLED = "cancelled"
REASON_NOT_CLAIMED = "not_claimed"
REASON_INFLIGHT = "inflight"

_FAILURE_MESSAGES: dict[str, str] = {
    REASON_TOTAL_FAIL: "Tier precompute failed for all layers: {names}.",
    REASON_FACTOR_FAIL: "Tier precompute failed for an entire tier factor; missing layers: {names}.",
    REASON_PARTIAL_FAIL: "Tier precompute failed for layers: {names}.",
    REASON_NOT_FOUND: "Location not found.",
    REASON_NO_GEOMETRY: "Location has no geometry.",
    REASON_BAD_GEOMETRY: "Location geometry is not an area.",
    REASON_LADDER_ERROR: "Tier precompute could not satisfy the tier summarization contract; see server logs.",
    REASON_TIMEOUT: "Tier precompute exceeded the configured time limit.",
    REASON_RESOLUTION_MISMATCH: "Tier precompute cannot verify the declared native resolution for the active datasets; see server logs.",
    REASON_WORKER_DIED: "Visualization worker stopped responding; the job did not finish. Retry to run it again.",
}

_missing = set(ALL_FAILURE_REASONS) - set(_FAILURE_MESSAGES)
_extra = set(_FAILURE_MESSAGES) - set(ALL_FAILURE_REASONS)
if _missing or _extra:
    raise ImportError(
        "viz_worker failure-message map drifted from ALL_FAILURE_REASONS: "
        f"missing={sorted(_missing)} extra={sorted(_extra)}"
    )

_ERROR_MESSAGE_MAX = 200


@dataclass(frozen=True)
class DrainResult:
    list_id: str
    location_id: int
    terminal: str | None = None
    reason: str = REASON_NOT_CLAIMED
    error_message: str | None = None


_INFLIGHT_LOCK: threading.Lock = threading.Lock()
_INFLIGHT_KEYS: set[str] = set()
_INFLIGHT_REFS: dict[str, int] = {}
_INFLIGHT_PAIRS: set[tuple[str, int]] = set()
# Claim timestamps let the staleness watchdog tell a pair claimed just now (a live worker)
# from a pair whose `finally` never ran (a stale entry that must not disable the watchdog).
# In-memory only, lost on restart by design.
_INFLIGHT_CLAIMED_AT: dict[tuple[str, int], float] = {}


def _compute_key(list_id: str, loc_id: int, window_key: str) -> str:
    return f"{list_id}:{loc_id}:{window_key}"


def _try_claim_inflight(key: str, pair: tuple[str, int]) -> bool:
    with _INFLIGHT_LOCK:
        if key in _INFLIGHT_KEYS:
            return False
        _INFLIGHT_KEYS.add(key)
        _INFLIGHT_REFS[key] = _INFLIGHT_REFS.get(key, 0) + 1
        _INFLIGHT_PAIRS.add(pair)
        _INFLIGHT_CLAIMED_AT[pair] = time.monotonic()
        return True


def _release_inflight(key: str, pair: tuple[str, int]) -> None:
    with _INFLIGHT_LOCK:
        refs = _INFLIGHT_REFS.get(key, 0) - 1
        if refs <= 0:
            _INFLIGHT_REFS.pop(key, None)
            _INFLIGHT_KEYS.discard(key)
            _INFLIGHT_PAIRS.discard(pair)
            _INFLIGHT_CLAIMED_AT.pop(pair, None)
        else:
            _INFLIGHT_REFS[key] = refs


def _inflight_ages_snapshot() -> dict[tuple[str, int], float]:
    """Return {pair: elapsed-seconds-since-claim} for every in-flight pair.

    A pair younger than its own threshold suppresses the watchdog; an older pair does
    not. A pair present in the registry without a stamp (should not happen; every claim
    stamps it) is treated as age 0 (fresh, so it suppresses): an unrecorded claim is never
    misread as dead.
    """
    with _INFLIGHT_LOCK:
        now = time.monotonic()
        return {
            pair: now - _INFLIGHT_CLAIMED_AT.get(pair, now)
            for pair in _INFLIGHT_PAIRS
        }


def _connect_rw(cfg: AppConfig) -> duckdb.DuckDBPyConnection:
    # Request handlers hold read-only connections to the same file in this process; wait them out
    return dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)


@contextmanager
def _db(
    cfg: AppConfig,
    con: duckdb.DuckDBPyConnection | None,
) -> Iterator[duckdb.DuckDBPyConnection]:
    if con is not None:
        yield con
        return
    c = _connect_rw(cfg)
    try:
        yield c
    finally:
        c.close()


def expected_ds_keys(cfg: AppConfig) -> tuple[str, ...]:
    """Every render dataset the precompute must materialise (and must resolution-join).

    Alerts are a first-class dataset: nothing exempts int_dist_zarr, so an alerts tier failure fails the
    location's precompute exactly like any other layer (and the analysis-finished rule then withholds the
    alerts metrics and exports). `cfg` stays in the signature for the callers; nothing in it narrows the set.
    """
    del cfg
    return tuple(ds_key for _layer_id, _label, ds_key, _hue in datasets.RENDER_LAYER_DEFS)


def _safe_error_message(kind: str, *, layers: Sequence[str] = ()) -> str:
    names = ", ".join(sorted(set(layers)))
    text = _FAILURE_MESSAGES.get(kind, "Tier precompute failed.")
    return text.format(names=names)[:_ERROR_MESSAGE_MAX]


def _location_geometry(
    cfg: AppConfig,
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
):
    try:
        detail = queries.get_location_detail(con, list_id, location_id, loss_years(cfg.analysis), cfg)
    except Exception:  # noqa: BLE001
        _log.exception("viz-drain: get_location_detail failed for %s/%s", list_id, location_id)
        return None, REASON_BAD_GEOMETRY

    if detail is None:
        return None, REASON_NOT_FOUND

    geojson = detail.get("geometry_geojson")
    if geojson is None:
        return None, REASON_NO_GEOMETRY

    try:
        geom = shape(geojson)
    except Exception:  # noqa: BLE001
        _log.exception("viz-drain: malformed geometry for %s/%s", list_id, location_id)
        return None, REASON_BAD_GEOMETRY

    if geom.is_empty or geom.area <= 0.0:
        return None, REASON_BAD_GEOMETRY

    return geom, None


def _result(list_id: str, location_id: int, **kw) -> DrainResult:
    return DrainResult(list_id=list_id, location_id=location_id, **kw)


def _claim_then_fail(
    cfg: AppConfig,
    con: duckdb.DuckDBPyConnection | None,
    list_id: str,
    location_id: int,
    reason: str,
) -> DrainResult:
    msg = _safe_error_message(reason)
    with _db(cfg, con) as c:
        if not viz_status.claim_processing(c, list_id, location_id):
            return _result(list_id, location_id, reason=REASON_NOT_CLAIMED)
        moved = viz_status.mark_failed(
            c, list_id, location_id, error_message=msg, failure_reason=reason
        )
        if not moved:
            return _result(list_id, location_id, reason=REASON_CANCELLED)
    return _result(
        list_id,
        location_id,
        terminal=viz_status.FAILED,
        reason=reason,
        error_message=msg,
    )


def drain_one(
    cfg: AppConfig,
    list_id: str,
    location_id: int,
    con: duckdb.DuckDBPyConnection | None = None,
) -> DrainResult:
    """Whatever this location's precompute reads from S3 is appended to its list's measurement."""
    from app.core import s3meter

    meter = None
    try:
        with s3meter.metering(list_id, "precompute") as meter:
            return _drain_one(cfg, list_id, location_id, con)
    finally:
        try:
            s3meter.write_display(cfg.output.duckdb_path, meter, connect_retry_s=cfg.output.connect_retry_s,
                                  cost_model=cfg.datasets.cost_model)
        except Exception:  # noqa: BLE001 - a failed measurement write never fails the precompute
            _log.warning("viz-drain could not record the S3 reads of %s/%s", list_id, location_id, exc_info=True)


# ── The drain on the global grid ──────────────────────────────────────────────────────────────────────────────────
#
# The functions below reuse the geometry read, the in-flight claim, the claim, the PROCESSING guard and the
# heartbeat, and then: resolve the pins once (`vizgrid.list_pins`), run the one shared layer pass
# (`vizgrid.run_layer_pass`), read the store back, and only then claim Ready. A layer the read-back does not
# confirm gets one re-derivation re-pass; a visualization-only outcome ends Idle with its reason, never
# Failed, so no alert metric moves.
LAYER_DONE = "done"
LAYER_STORAGE_FULL = "storage_full"
LAYER_LOST = "lost"
LAYER_REQUEUE = "requeue"
LAYER_FAILED = "failed"
# The pass's RETRY class: the read-back refused Ready and the one re-derivation re-pass is the
# answer. An internal control value, never persisted and never a row reason.
_LAYER_RETRY = "retry"
REASON_REQUEUED = "requeued"

_IDLE_EDITION_NOT_CURRENT = VERSION_UNAVAILABLE_PREFIX + "edition_not_current"


def _now() -> float:
    """The drain's own clock: one indirection, so a test patches the worker's clock
    (`viz_worker._now`) instead of `time.monotonic` for the whole process. A process-wide patch also
    moves the in-flight claim's stamp (`_try_claim_inflight`) and the per-location deadline, so a fixed
    tick sequence would be consumed by callers the test never meant to move and the deadline it asserts
    would not be the one it computed. Only this drain's deadline reads this clock.
    """
    return time.monotonic()


# The failure class: one list, owned by vizgrid as `PASS_FAILURE_OUTCOMES` and used
# below through `vizgrid.PASS_FAILURE_OUTCOMES` — the worker keeps no second copy to drift from it.
_LAYER_STORAGE_OUTCOMES = frozenset({"not_stored_storage_limit", "not_stored_disk_reserve"})


def _vizgrid_guard(cfg, con, list_id: str, location_id: int) -> bool:
    """The PROCESSING guard and the heartbeat, on the same connection, in one block.

    False when the row has left Processing (a cancel, or a clear's `cleared`), so the caller stops at this
    boundary: no later layer, no re-pass, no restart, no mark. The heartbeat is the same
    `touch_processing` call, status-guarded so a cancelled row is never resurrected.
    """
    with _db(cfg, con) as c:
        if viz_status.get_status_row(c, list_id, location_id)["status"] != viz_status.PROCESSING:
            return False
        viz_status.touch_processing(c, list_id, location_id)
    return True


def _drain_editions(pins: dict) -> tuple[tuple[str, str], ...]:
    """Every layer whose pin records an edition, in `vizgrid.CORE_LAYERS` order (EF layers are on-demand, never drained).

    A layer with no pin entry (`not_captured`, edition null) is SKIPPED. A pinned edition that is no
    longer current is READ BACK ONLY: `ensure_native` answers `edition_not_current` without opening the
    source, so an old edition whose store already holds the footprint still ends the row Complete, and an
    old edition whose store does not ends it Idle `version_unavailable:edition_not_current`.
    """
    return tuple(
        (layer, pins[layer]["edition"]) for layer in vizgrid.CORE_LAYERS if pins[layer].get("edition")
    )


def _queue_lost_repairs(cfg, layer: str, edition: str, factors, native_not_ready) -> None:
    """A layer that ends `lost` queues ONE repair per enabled factor for the coarse chunk
    covering each still-not-ready native chunk. `vizgrid.queue_repair` owns the dedup key
    (chunk, sidecar identity), so a second drain with the same identities queues nothing.
    """
    for factor in factors:
        factor = int(factor)
        if factor <= 1:
            continue
        for r, c in native_not_ready:
            try:
                vizgrid.queue_repair(
                    cfg, layer, edition, factor, int(r) // factor, int(c) // factor
                )
            except Exception:  # noqa: BLE001 — a queue failure never turns a lost layer Failed
                _log.exception(
                    "viz-drain vizgrid: could not queue a repair for %s/%s f%s (%s, %s)",
                    layer,
                    edition,
                    factor,
                    r,
                    c,
                )


def _layer_token(pass_outcome: str, ready: bool) -> str:
    """The layer-result table: the pass's outcome AND the read-back's answer.

    `ready` is the read-back's own answer about the STORE, never the pass's belief. The FAILURE class
    is decided first: a pass that hard-failed (a `store_mismatch`, an off-lattice source, a snapshot change,
    a refused write) has no claim the read-back could confirm, and a read-back over a store whose recorded
    identity is wrong would be reading the wrong bytes. `not_stored_chunk_unreadable` deliberately falls
    through to `_LAYER_RETRY`: the re-pass either rewrites the named chunks and the layer reads back ready,
    or the layer ends `lost`.
    """
    if pass_outcome in vizgrid.PASS_FAILURE_OUTCOMES:
        return LAYER_FAILED
    if ready:
        return LAYER_DONE
    if pass_outcome == "not_stored_epoch_changed":
        return LAYER_REQUEUE
    if pass_outcome in _LAYER_STORAGE_OUTCOMES:
        return LAYER_STORAGE_FULL
    if pass_outcome == "edition_not_current":
        return _IDLE_EDITION_NOT_CURRENT
    if pass_outcome == "source_unreadable":
        return VERSION_UNAVAILABLE_PREFIX + "source_unreadable"
    return _LAYER_RETRY


def _vizgrid_idle(cfg, con, list_id: str, location_id: int, reason: str, version_date=None) -> DrainResult:
    """End the row Idle with its reason: the readiness Idle transition, never a Failed one."""
    with _db(cfg, con) as c:
        moved = viz_status.mark_idle(
            c,
            list_id,
            location_id,
            reason=reason,
            sources=(viz_status.PROCESSING,),
            version_date=version_date,
        )
    if not moved:
        return _result(list_id, location_id, reason=REASON_CANCELLED)
    return _result(list_id, location_id, terminal=viz_status.IDLE, reason=reason)


def _vizgrid_fail(cfg, con, list_id: str, location_id: int, reason: str, *, layers=()) -> DrainResult:
    """A genuine calculation error: Failed, with the existing reason vocabulary and prose."""
    msg = _safe_error_message(reason, layers=layers)
    with _db(cfg, con) as c:
        moved = viz_status.mark_failed(
            c, list_id, location_id, error_message=msg, failure_reason=reason
        )
    if not moved:
        return _result(list_id, location_id, reason=REASON_CANCELLED)
    return _result(
        list_id, location_id, terminal=viz_status.FAILED, reason=reason, error_message=msg
    )


def _vizgrid_requeue(cfg, con, list_id: str, location_id: int) -> DrainResult:
    """Back to Requested — end of the queue, never Failed and never Idle without a reason."""
    with _db(cfg, con) as c:
        moved = viz_status.requeue(c, list_id, location_id, sources=(viz_status.PROCESSING,))
    if not moved:
        return _result(list_id, location_id, reason=REASON_CANCELLED)
    return _result(list_id, location_id, terminal=viz_status.REQUESTED, reason=REASON_REQUEUED)


def _drain_one(
    cfg: AppConfig,
    list_id: str,
    location_id: int,
    con: duckdb.DuckDBPyConnection | None = None,
) -> DrainResult:
    """One Location's tag, computed and STORED on the global grid, then read back before Ready.

    Order, and the reason for it:
      1. geometry (the existing reader), then the existing in-flight claim and Requested -> Processing CAS;
      2. `vizgrid.list_pins` once at the pass start, and once more before the mark (step 5): the
         covered layers are every layer whose pin has an edition;
      3. per layer, in `vizgrid.CORE_LAYERS` order: guard+heartbeat, the shared pass, the read-back, and — only
         for the RETRY class — ONE re-derivation re-pass with the chunks the read-back named;
      4. the row terminal by precedence (failed > requeue > storage_full > lost >
         version_unavailable > Complete);
      5. before Ready, a SECOND `vizgrid.list_pins` read: pins that changed mid-pass re-queue the row
         instead;
      6. `mark_complete(viz_contract=vizgrid.VIZGRID_CONTRACT)`, so the Ready claim records the contract it
         was determined on (a completion must not record NULL).
    """
    with _db(cfg, con) as c:
        geom, why = _location_geometry(cfg, c, list_id, location_id)
    if why is not None:
        return _claim_then_fail(cfg, con, list_id, location_id, why)

    try:
        win = vizgrid.footprint(geom)
    except Exception:  # noqa: BLE001 — an unreadable outline is a loud failure, never a crash
        _log.exception("viz-drain vizgrid: unreadable footprint for %s/%s", list_id, location_id)
        return _claim_then_fail(cfg, con, list_id, location_id, REASON_BAD_GEOMETRY)

    window_key = hydrate.window_key_for_geom(geom)
    key = _compute_key(list_id, location_id, window_key)
    pair = (list_id, location_id)
    _log.info("viz-drain vizgrid claim %s/%s window=%s", list_id, location_id, window_key)

    if not _try_claim_inflight(key, pair):
        return _result(list_id, location_id, reason=REASON_INFLIGHT)

    try:
        with _db(cfg, con) as c:
            if not viz_status.claim_processing(c, list_id, location_id):
                return _result(list_id, location_id, reason=REASON_NOT_CLAIMED)

        with _db(cfg, con) as c:
            pins = vizgrid.list_pins(c, cfg, list_id)
        editions = _drain_editions(pins)
        if not editions:
            # A pin with no layer edition at all can never reach Ready. The cause is the closed
            # vocabulary's `edition_not_current`; with no version_date, the List cell renders the
            # "Date unknown" wording (a new cause would widen the closed reason vocabulary).
            return _vizgrid_idle(cfg, con, list_id, location_id, _IDLE_EDITION_NOT_CURRENT)

        deadline = (
            _now() + cfg.viz_worker.per_location_timeout_s
            if cfg.viz_worker.per_location_timeout_s > 0
            else None
        )
        factors = vizgrid.vizgrid_tier_factors(cfg)
        tokens: list[tuple[str, str]] = []

        def _guard() -> bool:
            return _vizgrid_guard(cfg, con, list_id, location_id)

        def _expired() -> bool:
            return deadline is not None and _now() > deadline

        for layer, edition in editions:
            if not _guard():
                return _result(list_id, location_id, reason=REASON_CANCELLED)
            if _expired():
                # The per-Location deadline ends Failed `timeout`.
                return _vizgrid_fail(cfg, con, list_id, location_id, REASON_TIMEOUT)
            try:
                layer_pass = vizgrid.run_layer_pass(
                    cfg, layer, edition, win, factors, should_restart=_guard
                )
                read_back = vizgrid.read_back(cfg, layer, edition, geom)
                token = _layer_token(layer_pass.outcome, read_back.outcome == "ready")
                if token == _LAYER_RETRY:
                    # The one re-derivation re-pass, with exactly the native chunks the read-back
                    # found not calculated. An empty set (native complete, a coarse tier not ready) is a
                    # plain re-pass. It is a second `run_layer_pass` call, never a restart, so it does not
                    # count against `JOB_RESTART_LIMIT`.
                    if not _guard():
                        return _result(list_id, location_id, reason=REASON_CANCELLED)
                    if _expired():
                        return _vizgrid_fail(cfg, con, list_id, location_id, REASON_TIMEOUT)
                    layer_pass = vizgrid.run_layer_pass(
                        cfg,
                        layer,
                        edition,
                        win,
                        factors,
                        should_restart=_guard,
                        rederive=frozenset(read_back.native_not_ready),
                    )
                    read_back = vizgrid.read_back(cfg, layer, edition, geom)
                    token = _layer_token(layer_pass.outcome, read_back.outcome == "ready")
                    if token == _LAYER_RETRY:
                        # The re-pass answered the RETRY class and the store still does not read
                        # back. The layer is LOST; the still-not-ready native chunks are logged here and
                        # are what one repair per enabled factor is queued for.
                        token = LAYER_LOST
                        _log.warning(
                            "viz-drain vizgrid layer %s of %s/%s ends lost; native chunks not ready: %s",
                            layer,
                            list_id,
                            location_id,
                            tuple(read_back.native_not_ready),
                        )
                        _queue_lost_repairs(
                            cfg, layer, edition, factors, read_back.native_not_ready
                        )
            except Exception:  # noqa: BLE001 — an exception in a layer is that layer's FAILED
                _log.exception(
                    "viz-drain vizgrid layer %s raised for %s/%s", layer, list_id, location_id
                )
                token = LAYER_FAILED
            tokens.append((layer, token))

        # ── The row terminal, by precedence. `tokens` is in vizgrid.CORE_LAYERS order. ──
        failed = [layer for layer, token in tokens if token == LAYER_FAILED]
        if failed:
            reason = REASON_TOTAL_FAIL if len(failed) == len(tokens) else REASON_PARTIAL_FAIL
            return _vizgrid_fail(cfg, con, list_id, location_id, reason, layers=failed)
        if any(token == LAYER_REQUEUE for _layer, token in tokens):
            return _vizgrid_requeue(cfg, con, list_id, location_id)
        if any(token == LAYER_STORAGE_FULL for _layer, token in tokens):
            return _vizgrid_idle(cfg, con, list_id, location_id, IDLE_STORAGE_FULL)
        if any(token == LAYER_LOST for _layer, token in tokens):
            return _vizgrid_idle(cfg, con, list_id, location_id, IDLE_LOST)
        unavailable = [(layer, token) for layer, token in tokens if is_version_unavailable(token)]
        if unavailable:
            layer, token = unavailable[0]
            return _vizgrid_idle(
                cfg,
                con,
                list_id,
                location_id,
                token,
                version_date=pins[layer]["version_date"],
            )

        # Every covered layer is done: the pre-mark re-read, then the Ready claim.
        if not _guard():
            return _result(list_id, location_id, reason=REASON_CANCELLED)
        if _expired():
            return _vizgrid_fail(cfg, con, list_id, location_id, REASON_TIMEOUT)
        with _db(cfg, con) as c:
            re_read = _drain_editions(vizgrid.list_pins(c, cfg, list_id))
        if re_read != editions:
            _log.info(
                "viz-drain vizgrid pins changed mid-pass for %s/%s — requeueing",
                list_id,
                location_id,
            )
            return _vizgrid_requeue(cfg, con, list_id, location_id)
        with _db(cfg, con) as c:
            moved = viz_status.mark_complete(
                c, list_id, location_id, viz_contract=vizgrid.VIZGRID_CONTRACT
            )
        if not moved:
            return _result(list_id, location_id, reason=REASON_CANCELLED)
        return _result(
            list_id, location_id, terminal=viz_status.COMPLETE, reason=REASON_COMPLETE
        )
    finally:
        _release_inflight(key, pair)


def fail_dead_processing(
    cfg: AppConfig,
    con: duckdb.DuckDBPyConnection | None = None,
) -> list[tuple[str, int]]:
    """The viz-staleness watchdog: a Processing row whose updated_at froze past a
    SIZE-SCALED threshold transitions to Failed / worker_died and becomes one-click
    retryable.

    Returns the pairs moved to Failed. Logs at WARNING (a dead worker is not routine),
    recording list_id, location_id, freeze_age_s, est_bytes and the threshold that fired
    so a false fire is diagnosable without re-deriving it.
    """
    floor = cfg.viz_worker.stale_floor_s
    ceiling = cfg.viz_worker.stale_processing_timeout_s
    if floor <= 0 or ceiling <= 0:
        return []

    with _db(cfg, con) as c:
        candidates = viz_status.list_frozen_processing(c, floor)
        if not candidates:
            return []
        ages = _inflight_ages_snapshot()
        moved: list[tuple[str, int]] = []
        for list_id, location_id, freeze_age_s in candidates:
            geom, why = _location_geometry(cfg, c, list_id, location_id)
            est_bytes = None
            if why is not None:
                # A Processing row for a location that cannot even be read is not a job in
                # progress — fail it at the floor, not the size-scaled threshold.
                threshold_s = floor
            else:
                est_bytes = footprint.estimate_window_bytes(geom.bounds)
                scaled = math.ceil(
                    cfg.viz_worker.stale_multiplier * est_bytes / cfg.viz_worker.stale_bytes_per_s
                )
                threshold_s = min(ceiling, max(floor, scaled))

            in_flight_age = ages.get((list_id, location_id))
            if in_flight_age is not None and in_flight_age < threshold_s:
                # A live worker owns it (pair younger than its own threshold).
                continue
            if freeze_age_s <= threshold_s:
                continue

            msg = _safe_error_message(REASON_WORKER_DIED)
            ok = viz_status.mark_failed(
                c,
                list_id,
                location_id,
                error_message=msg,
                failure_reason=REASON_WORKER_DIED,
            )
            if not ok:
                # The CAS from PROCESSING failed — the worker revived and moved the row
                # between the read and here. No override, no log noise.
                continue
            moved.append((list_id, location_id))
            _log.warning(
                "viz-drain watchdog: failed dead Processing %s/%s freeze_age_s=%.1f "
                "est_bytes=%s threshold_s=%s reason=worker_died",
                list_id,
                location_id,
                freeze_age_s,
                est_bytes,
                threshold_s,
            )
        return moved


def run_drain_pass(
    cfg: AppConfig,
    con: duckdb.DuckDBPyConnection | None = None,
) -> list[DrainResult]:
    fail_dead_processing(cfg, con)
    with _db(cfg, con) as c:
        pending = viz_status.list_requested(c, cfg.viz_worker.batch_limit)

    results: list[DrainResult] = []
    for list_id, location_id in pending:
        try:
            results.append(drain_one(cfg, list_id, location_id, con))
        except Exception:  # noqa: BLE001
            _log.exception("viz-drain drain_one raised for %s/%s", list_id, location_id)
    return results


def fail_dead_processing_on_startup(cfg: AppConfig) -> list[tuple[str, int]]:
    if not cfg.viz_worker.reclaim_on_startup:
        return []
    return fail_dead_processing(cfg, None)
