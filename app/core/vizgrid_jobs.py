# SPDX-License-Identifier: Apache-2.0

"""Job states, outcome sets and the `Job` record used by the facade's executor.
"""
from __future__ import annotations

from dataclasses import dataclass, field


# ── the calculation executor and the job table ─────────────────────────────────────────────────────────────
#
# The executor outlives the request that submitted a job: it is created ONCE in the API lifespan
# beside the viz-drain thread, and only under the single-worker precondition. The job table is process
# RAM: its tiles are never written to disk, and a request sees them only by carrying their `job_id` and
# the job's List. Nothing here removes stored visualization data: the table holds exactly the results
# that must not persist beyond the session.
# ────────────────────────────────────────────────────────────────────────────────────────────────────────

JOB_COMPUTING = "computing"


JOB_READY = "ready"
JOB_FAILED = "failed"
JOB_EXPIRED = "expired"
PERSIST_STORED = "stored"
PERSIST_SESSION_ONLY = "session_only"


# A finished job ends 600 s after finishing or 120 s after its last read; a computing job does not end.
JOB_FINISHED_TTL_S = 600.0


JOB_IDLE_TTL_S = 120.0


# A pass that meets a clear epoch change restarts while it has restarted fewer than 3 times in a row.
JOB_RESTART_LIMIT = 3


# The lazy purge of already-expired entries (kept only long enough to answer `expired` by name).
JOB_EXPIRED_KEEP_S = 2 * JOB_FINISHED_TTL_S


# The layer-outcome vocabulary, enumerated ONCE. Every token is an `ensure_native` /
# `ensure_coarse` outcome, plus the two the job itself decides:
# - `session_only`: the pass published nothing and its tiles are held in the job table;
# - `edition_not_current`: the layer is not calculable at its pinned edition, so no pass ran.
JOB_READY_OUTCOMES = frozenset(
    {
        "stored",
        "already_stored",
        "no_native",
        "edition_not_current",
        "source_unreadable",
        "session_only",
        # A refusal that kept NOTHING leaves its raw refusal token as the layer's outcome. It is not
                # a failure, so the enumeration must name it here too, or clients receive unnamed tokens.
        "not_stored_storage_limit",
        "not_stored_disk_reserve",
        "not_stored_epoch_changed",
    }
)


JOB_FAILED_OUTCOMES = frozenset(
    {
        "store_mismatch",
        "source_off_lattice",
        "source_crs_unreadable",
        "source_area_crs",
        "not_stored_snapshot_changed",
        "not_stored_chunk_unreadable",
        "not_stored_write_failed",
    }
)


# The native outcomes after which the coarse tier is still worth building: the native pixels exist either
# in the store or in `keep`, and a refused publish is exactly the case the job table exists for.
JOB_COARSE_ELIGIBLE = frozenset(
    {
        "stored",
        "already_stored",
        "source_unreadable",
        "not_stored_storage_limit",
        "not_stored_disk_reserve",
        "not_stored_epoch_changed",
    }
)


@dataclass
class Job:
    """One on-demand calculation: its key, its state, its layer outcomes and its unstored tiles.

    `tiles` is keyed `(layer, edition, factor, R, C)` and holds the ENCODED chunk-file bytes, the very
    bytes a publish would have written, so `cell_state` serves them through the store's own codec.
    """

    job_id: str
    list_id: str
    location_id: int
    factor: int
    editions: tuple[tuple[str, str], ...]
    state: str = JOB_COMPUTING
    persist: str = PERSIST_STORED
    layer_outcomes: dict[str, str] = field(default_factory=dict)
    restarts: dict[str, int] = field(default_factory=dict)
    created_at: float = 0.0
    finished_at: float | None = None
    last_read_at: float = 0.0
    tiles: dict[tuple[str, str, int, int, int], bytes] = field(default_factory=dict)

    def bytes_held(self) -> int:
        """The job's footprint in RAM: the byte length of every tile it holds.

        `self.tiles` is read as a snapshot: a published dict is never mutated in place, so this
        iteration cannot race a writer.
        """
        return sum(len(payload) for payload in self.tiles.values())
