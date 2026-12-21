# SPDX-License-Identifier: Apache-2.0

"""The lifespan's background workers: errors are logged, and shutdown joins every thread with a bounded wait."""

import logging
import threading
import time
from types import SimpleNamespace

from app.api import main_workers


def _slow_stopping_thread(name, delay_s):
    stop = threading.Event()

    def _run():
        stop.wait()
        time.sleep(delay_s)

    t = threading.Thread(target=_run, name=name, daemon=True)
    t.start()
    return stop, t


def test_stop_workers_joins_every_thread():
    state = SimpleNamespace()
    for stop_attr, thread_attr in main_workers._THREAD_ATTRS:
        stop, t = _slow_stopping_thread(thread_attr, 0.2)
        setattr(state, stop_attr, stop)
        setattr(state, thread_attr, t)
    app = SimpleNamespace(state=state)

    main_workers.stop_workers(app, join_timeout_s=5.0)

    for _, thread_attr in main_workers._THREAD_ATTRS:
        assert not getattr(state, thread_attr).is_alive()


def test_stop_workers_wait_is_bounded_and_logged(caplog):
    stuck_release = threading.Event()
    stuck = threading.Thread(target=stuck_release.wait, name="stuck-sweep", daemon=True)
    stuck.start()
    state = SimpleNamespace(sweep_stop=threading.Event(), sweep_thread=stuck)
    try:
        started = time.monotonic()
        with caplog.at_level(logging.WARNING, logger="app.api.main"):
            main_workers.stop_workers(SimpleNamespace(state=state), join_timeout_s=0.2)
        assert time.monotonic() - started < 3.0
        assert any("did not stop" in r.getMessage() for r in caplog.records)
    finally:
        stuck_release.set()
        stuck.join(timeout=5)


def test_startup_cache_reconcile_failure_is_logged(monkeypatch, caplog):
    from app.core import hydrate

    def _boom(_cfg):
        raise RuntimeError("reconcile failed")

    monkeypatch.setattr(hydrate, "reconcile_cache", _boom)
    with caplog.at_level(logging.WARNING, logger="app.api.main"):
        main_workers.reconcile_caches()
    assert any("cache reconcile failed" in r.getMessage() for r in caplog.records)


def test_upload_sweep_loop_errors_are_logged(tmp_path, monkeypatch, caplog):
    """A failing periodic sweep logs a warning (rate-limited) instead of failing silently."""
    from app import ingest
    from app.api import deps
    from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig

    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")),
        ingest=IngestConfig(async_upload=AsyncUploadConfig(job_sweep_interval_s=1)),
    )
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    failed = threading.Event()

    def _boom(*_a, **_k):
        failed.set()
        raise RuntimeError("sweep failed")

    monkeypatch.setattr(ingest, "sweep_expired", _boom)
    app = SimpleNamespace(state=SimpleNamespace())
    with caplog.at_level(logging.WARNING, logger="app.api.main"):
        main_workers.start_upload_jobs(app)
        try:
            assert failed.wait(10)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not any(
                "upload job sweep failed" in r.getMessage() for r in caplog.records
            ):
                time.sleep(0.05)
        finally:
            main_workers.stop_workers(app)
    assert app.state.async_uploads_ok is True
    assert any("upload job sweep failed" in r.getMessage() for r in caplog.records)
