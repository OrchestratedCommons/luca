# SPDX-License-Identifier: Apache-2.0

"""The background work the app starts and stops with its lifespan.

`app.api.main` builds the FastAPI app; this module holds the start-up passes (cache reconcile, display-DB
migration, the vizgrid sweep) and the start of each background worker (upload sweep, source downloads, the
viz drain, the calculation executor, the credential warm-up). Each start records an `app.state.*_ok` flag
that /api/health reports. Every start is best-effort: a failure degrades its feature and is logged, and never
fails the start-up. `stop_workers` signals every loop and joins its thread with a bounded wait.
"""

from __future__ import annotations

import logging
import threading
import time

log = logging.getLogger("app.api.main")

# How long shutdown waits for each background thread to notice its stop event.
THREAD_JOIN_TIMEOUT_S = 5.0
# A failing periodic sweep logs at most once per this many seconds.
SWEEP_ERROR_LOG_INTERVAL_S = 600.0

_THREAD_ATTRS = (
    ("sweep_stop", "sweep_thread"),
    ("viz_drain_stop", "viz_drain_thread"),
    ("download_stop", "download_thread"),
)


def reconcile_caches() -> None:
    """Live config at startup: clear any stale import-time lru_cache value, apply the configured log level, then
    reconcile the caches."""
    try:
        from app.api import deps, logsetup
        from app.core import hydrate, zarr_store

        cache_clear = getattr(deps.get_config, "cache_clear", None)
        if callable(cache_clear):
            cache_clear()
        logsetup.configure_logging(deps.get_config().logging.level)
        hydrate.reconcile_cache(deps.get_config())
        # One eviction pass at startup, next to the hydrate reconcile.
        zarr_store.enforce(deps.get_config())
    except Exception:  # noqa: BLE001 - best-effort; the caches are reconciled again on use
        log.warning("startup cache reconcile failed; continuing", exc_info=True)


def migrate_display_db() -> None:
    """Migrate the display DB BEFORE the first request.

    The list read path selects `lists.run_started_at` / `run_finished_at`; without this, a deploy onto an
    existing display DB answered `GET /api/lists` with a BinderException 500 until some run committed. One
    mechanism (`schema.init_db`, the same call bridge.py makes), best-effort: startup never fails here.
    """
    try:
        from app.api.deps import get_config
        from app.config import loss_years
        from app.results import startup as results_startup

        _cfg = get_config()
        results_startup.migrate_display_db(
            _cfg.output.duckdb_path,
            retry_s=_cfg.output.connect_retry_s,
            years=loss_years(_cfg.analysis),
        )
    except Exception:  # noqa: BLE001 — resolving config is not a startup failure either
        log.exception("display DB migration init failed; continuing")


def sweep_vizgrid() -> None:
    """The vizgrid startup sweep, AFTER the display-DB migration.

    It removes only unpublished writes (`*.tmp`) and Clear-made trash, never a store. The sweep is safe only
    when exactly one process runs, so it is skipped unless the process is provably single-worker (one parser:
    `vizgrid._single_process`): with a second worker, this worker's start-up sweep could unlink the other
    worker's in-flight chunk `.tmp` and make that worker's `os.replace` fail. `serve` always runs one worker
    and holds the data-directory lock, so a second `serve` on the same data cannot start. A launch that
    passes `uvicorn --workers N` without setting WEB_CONCURRENCY is not detectable from inside the process;
    a false negative here is a corrupted in-flight chunk `.tmp`, never a data loss (the publish is atomic).
    """
    try:
        from app.api.deps import get_config as _get_viz_config
        from app.core import vizgrid as _vizgrid

        _viz_cfg = _get_viz_config()
        if not _vizgrid._single_process():
            log.warning(
                "vizgrid startup sweep skipped: WEB_CONCURRENCY is not 1, which breaks the single-worker "
                "precondition (a second worker's sweep can unlink an in-flight chunk .tmp)"
            )
        else:
            _vizgrid.sweep(_viz_cfg)
    except Exception:  # noqa: BLE001 — the sweep is best-effort, like its neighbours
        log.exception("vizgrid startup sweep failed; continuing")


def start_upload_jobs(_app) -> None:
    """Upload jobs: recover what a previous process left, then start the periodic sweep loop."""
    _app.state.async_uploads_ok = True
    _app.state.sweep_stop = None
    _app.state.sweep_thread = None
    try:
        from app.api.deps import get_config
        from app import ingest
        from app.core import vizgrid
        from app.ingest import jobstore, rerun

        cfg = get_config()
        if not vizgrid._single_process():
            log.warning(
                "async uploads and the map-grid drain worker require a single worker; "
                "WEB_CONCURRENCY>1 can corrupt job state and duplicate precompute effort"
            )

        ingest.init_jobstore(cfg)
        ingest.sweep_interrupted(cfg)
        try:
            removed = rerun.sweep_orphan_placeholders(cfg)
            if removed:
                log.warning("removed %d rerun placeholder list(s) left by an interrupted run", len(removed))
        except Exception:  # noqa: BLE001 - a placeholder left in place is retried at the next start
            log.warning("rerun placeholder sweep failed; continuing", exc_info=True)
        ingest.sweep_orphan_run_dbs(cfg, cfg.ingest.async_upload.job_artifact_ttl_s)

        iv = cfg.ingest.async_upload.job_sweep_interval_s
        if iv > 0:
            stop = threading.Event()

            def _sweep_loop():
                last_logged = 0.0
                while not stop.wait(iv):
                    try:
                        c = get_config()
                        ingest.sweep_expired(c, c.ingest.async_upload.job_commit_ttl_s)
                        ingest.sweep_orphan_run_dbs(c, c.ingest.async_upload.job_artifact_ttl_s)
                        jobstore.sweep_stale_active(c, rerun._stale_ceiling_s(c))
                    except Exception:  # noqa: BLE001 - the loop keeps running; the error is logged, rate-limited
                        now = time.monotonic()
                        if now - last_logged >= SWEEP_ERROR_LOG_INTERVAL_S or last_logged == 0.0:
                            last_logged = now
                            log.warning("upload job sweep failed; continuing", exc_info=True)

            t = threading.Thread(target=_sweep_loop, daemon=True, name="upload-sweep")
            t.start()
            _app.state.sweep_stop = stop
            _app.state.sweep_thread = t
    except Exception:  # noqa: BLE001
        log.exception("async upload init failed; async uploads degraded")
        _app.state.async_uploads_ok = False


def start_download_worker(_app) -> None:
    """Download jobs a previous process left mid-flight become `interrupted` (the user is told and resumes
    electively), then the supervised worker drains queued jobs."""
    _app.state.download_worker_ok = True
    _app.state.download_stop = None
    _app.state.download_thread = None
    try:
        from app.api.deps import get_config
        from app.core import source_download

        cfg = get_config()
        source_download.recover_on_startup(cfg)
        try:  # an adopted folder's unfinished scan restarts (free: local, read only)
            from app.core import versions

            versions.resume_scans_on_startup(cfg)
            # A configured local store (a shipped or mounted data root) registers and scans now, so its version
            # identity is ready before the first analysis run instead of reading `scan_pending`.
            versions.ensure_configured_local_versions(cfg)
        except Exception:  # noqa: BLE001
            log.warning("version scans not resumed", exc_info=True)
        dl_iv = int(getattr(cfg.datasets, "download_poll_interval_s", 0) or 0)
        if dl_iv > 0:
            dl_stop = threading.Event()

            def _download_loop():
                fails = 0
                while not dl_stop.wait(dl_iv):
                    try:
                        c = get_config()
                        while source_download.run_download_pass(c) is not None and not dl_stop.is_set():
                            pass
                        fails = 0
                        _app.state.download_worker_ok = True
                    except Exception:  # noqa: BLE001
                        log.exception("download pass failed; continuing")
                        fails += 1
                        if fails >= 3:
                            _app.state.download_worker_ok = False

            dl_t = threading.Thread(target=_download_loop, daemon=True, name="source-download")
            dl_t.start()
            _app.state.download_stop = dl_stop
            _app.state.download_thread = dl_t
    except Exception:  # noqa: BLE001
        log.exception("download worker init failed; downloads degraded")
        _app.state.download_worker_ok = False


def start_viz_worker(_app) -> None:
    """The viz drain loop (large-AOI precompute), after reclaiming work a dead process left Processing."""
    _app.state.viz_worker_ok = True
    _app.state.viz_drain_stop = None
    _app.state.viz_drain_thread = None
    _app.state.viz_drain_fail_streak = 0
    try:
        from app.api.deps import get_config
        from app.core import viz_worker

        cfg = get_config()
        if cfg.viz_worker.enabled:
            if cfg.viz_worker.reclaim_on_startup:
                viz_worker.fail_dead_processing_on_startup(cfg)

            if cfg.viz_worker.poll_interval_s > 0:
                stop = threading.Event()

                def _viz_drain_loop():
                    while not stop.is_set():
                        c = get_config()
                        iv = c.viz_worker.poll_interval_s
                        if not c.viz_worker.enabled or iv <= 0:
                            if stop.wait(60):
                                return
                            continue
                        if stop.wait(iv):
                            return
                        try:
                            viz_worker.run_drain_pass(c)
                            _app.state.viz_drain_fail_streak = 0
                            _app.state.viz_worker_ok = True
                        except Exception:  # noqa: BLE001
                            log.exception("viz-drain pass failed; continuing")
                            _app.state.viz_drain_fail_streak += 1
                            if _app.state.viz_drain_fail_streak >= 3:
                                _app.state.viz_worker_ok = False

                t = threading.Thread(target=_viz_drain_loop, daemon=True, name="viz-drain")
                t.start()
                _app.state.viz_drain_stop = stop
                _app.state.viz_drain_thread = t
    except Exception:  # noqa: BLE001
        log.exception("viz worker init failed; large-AOI precompute degraded")
        _app.state.viz_worker_ok = False


def start_executor(_app) -> None:
    """The on-demand calculation executor, beside the viz-drain thread.

    It is under the same single-worker check the sweep carries (read inside `vizgrid.start_executor`), so a
    multi-worker process creates no executor and `ensure` answers 503 `executor_unavailable` (the cells route
    still answers from the store). A failure here is a degradation, never a start-up failure.
    """
    _app.state.viz_executor_ok = False
    try:
        from app.api.deps import get_config
        from app.core import vizgrid

        if vizgrid.start_executor(get_config()):
            _app.state.viz_executor_ok = True
    except Exception:  # noqa: BLE001
        log.exception("vizgrid executor init failed; on-demand calculation degraded")
        _app.state.viz_executor_ok = False


def start_credential_warmup(_app) -> None:
    """The cold first credential read.

    The process starts cold (the first credential-manager read uses security.cred_resolver_cold_timeout_s);
    when cred_resolver_warmup is on, start a background warm-up that resolves every configured
    credential-manager provider through the one chain a job uses, so the first job after a start finds a warm
    cache and no CredRead happens. The lifespan never waits on the warm-up and never fails because of it
    (warmup_credential_manager catches its own faults).
    """
    _app.state.cred_warmup_thread = None
    try:
        from app.api.deps import get_config
        from app.core import secretstore

        cfg = get_config()
        if cfg.security.cred_resolver_warmup:
            warm = threading.Thread(
                target=secretstore.warmup_credential_manager,
                args=(cfg,),
                daemon=True,
                name="cred-warmup",
            )
            warm.start()
            _app.state.cred_warmup_thread = warm
    except Exception:  # noqa: BLE001
        log.exception("credential warm-up init failed; continuing cold")


def stop_workers(_app, *, join_timeout_s: float = THREAD_JOIN_TIMEOUT_S) -> None:
    """Signal every background loop, join each thread with a bounded wait, then shut the executor down."""
    for stop_attr, _ in _THREAD_ATTRS:
        stop = getattr(_app.state, stop_attr, None)
        if stop is not None:
            stop.set()
    for _, thread_attr in _THREAD_ATTRS:
        thread = getattr(_app.state, thread_attr, None)
        if thread is not None and thread.is_alive():
            thread.join(timeout=join_timeout_s)
            if thread.is_alive():
                log.warning("background thread %s did not stop within %.1f s", thread.name, join_timeout_s)
    # The executor ends with the process. Pending jobs are cancelled and the job table is
    # process RAM, so it ends here too; nothing of it is ever written to disk.
    try:
        from app.core import vizgrid as _vizgrid

        _vizgrid.shutdown_executor()
    except Exception:  # noqa: BLE001 — shutdown never fails a lifespan exit
        log.exception("vizgrid executor shutdown failed; continuing")
