# SPDX-License-Identifier: Apache-2.0

"""The intermittent list-page stall (the list rows not visible within 60 s after a deploy).

The backend opens the display DuckDB file from several threads of ONE process: request handlers read-only
(deps.get_db), the viz-drain loop read-write every poll (and s3meter.write_display after a metered
hydrate/precompute). DuckDB refuses, INSTANTLY, a connection to a file this process already holds under the other
configuration ("Can't open a connection to same database file with a different configuration than existing
connections"). When the list page's GET /api/lists landed inside a viz-drain RW window (~35 ms every 30 s on a
drvfs-backed state dir) it answered 500 in 8 ms; the page fetches once, renders its error and never shows a row.
Every display-DB connect of the API process (request dependencies, the viz-drain, the upload/rerun/refresh commit
paths, the S3 meter writes) therefore goes through app.results.dbconnect, which waits out that clash for a bounded,
configured time (output.connect_retry_s); the holders on the other side keep their connection for milliseconds. One
named exception: the on-demand hydrate's meter write waits 0 s (render.py), because its read-only holder is the
/grid request awaiting that hydrate.

Each test holds a REAL same-process connection of the other configuration and releases it shortly; without the wait
each fails (500 / ConnectionException). The control proves the wait is bounded."""

from __future__ import annotations

import threading
import time
from functools import lru_cache

import duckdb
import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config

pytestmark = pytest.mark.register

HOLD_S = 0.3
_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "tcl_year", "tcl_drivers", "int_dist")


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.config import loss_years
    from app.results import schema

    payload = {
        "output": {"duckdb_path": str(tmp_path / "results.duckdb")},
        "datasets": {"root": str(tmp_path / "datasets"), "uris": {k: "{root}/" + k + ".zarr" for k in _KEYS},
                     "source_store_path": str(tmp_path / "source_config.json"), "cache_dir": str(tmp_path / "cache")},
        "security": {"secret_key_file": str(tmp_path / "secret.key"), "secret_store_dir": str(tmp_path / "secrets.d"),
                     "credential_manager_pairs": {}, "credential_manager_names": {}},
        "ingest": {"async_upload": {"job_sweep_interval_s": 0}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
        "runtime": {"overlay_path": str(tmp_path / "runtime-overlay.yaml")},
    }
    cfg_path = tmp_path / "prod.yaml"
    cfg_path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    loader = lru_cache()(lambda: load_config(str(cfg_path)))
    monkeypatch.setattr(deps, "get_config", loader)
    cfg = loader()
    con = duckdb.connect(cfg.output.duckdb_path)
    schema.init_db(con, loss_years(cfg.analysis))
    con.close()
    client = TestClient(create_app(), raise_server_exceptions=False)
    return {"cfg": cfg, "client": client}


def _hold(con, seconds: float = HOLD_S) -> threading.Timer:
    t = threading.Timer(seconds, con.close)
    t.start()
    return t


def test_list_index_answers_while_the_viz_drain_holds_a_short_rw_connection(env):
    """The list page's first request, GET /api/lists, inside a same-process RW window -> 200 (not a 500 in ms)."""
    rw = duckdb.connect(env["cfg"].output.duckdb_path)  # what viz_worker._connect_rw holds during a drain pass
    timer = _hold(rw)
    try:
        r = env["client"].get("/api/lists")
    finally:
        timer.join()
    assert r.status_code == 200, f"GET /api/lists during a {HOLD_S}s same-process RW hold: {r.status_code} {r.text[:200]}"
    assert r.json() == []


def test_results_answer_while_a_short_rw_connection_is_held(env):
    """The second list-page request (results/post2020) goes through the same dependency: 404 for an unknown list is
    a REAL answer from the handler, never the connect-clash 500."""
    rw = duckdb.connect(env["cfg"].output.duckdb_path)
    timer = _hold(rw)
    try:
        r = env["client"].get("/api/lists/NOPE/results/post2020")
    finally:
        timer.join()
    assert r.status_code == 404, f"results during a same-process RW hold: {r.status_code} {r.text[:200]}"


def test_viz_drain_rw_connect_waits_out_a_short_ro_connection(env):
    """The other direction: the drain pass's RW connect while a request holds its RO connection (not an instant
    ConnectionException -> 'viz-drain pass failed')."""
    from app.core import viz_worker

    ro = duckdb.connect(env["cfg"].output.duckdb_path, read_only=True)
    timer = _hold(ro)
    try:
        con = viz_worker._connect_rw(env["cfg"])
    finally:
        timer.join()
    try:
        assert con.execute("select 1").fetchone() == (1,)
    finally:
        con.close()


def test_control_the_wait_is_bounded_and_a_long_hold_still_refuses(env):
    """Negative control: a hold longer than output.connect_retry_s is refused after ~the budget (no unbounded wait),
    as the busy 503 the RW dependency already uses, never a hang. (Every managed connection opens the file
    read-write, so the unmanaged holder of the OTHER configuration is a raw read-only one.)"""
    from app.results import dbconnect

    path = env["cfg"].output.duckdb_path
    rw = duckdb.connect(path, read_only=True)
    try:
        t0 = time.monotonic()
        with pytest.raises(duckdb.ConnectionException):
            dbconnect.connect(path, read_only=True, retry_s=0.2)
        waited = time.monotonic() - t0
        assert 0.15 <= waited < 1.5, waited
        r = env["client"].get("/api/lists")  # budget from config (default 2 s) exhausted -> 503 busy, not 500
        assert r.status_code == 503, r.text
    finally:
        rw.close()


def test_control_other_connect_errors_are_not_retried(tmp_path):
    """Only the same-process configuration clash is waited out: a missing file fails at once."""
    from app.results import dbconnect

    t0 = time.monotonic()
    with pytest.raises(duckdb.IOException):
        dbconnect.connect(str(tmp_path / "absent.duckdb"), read_only=True, retry_s=5.0)
    assert time.monotonic() - t0 < 1.0


def test_every_display_db_connect_in_the_api_process_goes_through_dbconnect():
    """Structural guard: no module the API process runs opens a DuckDB file with a bare
    duckdb.connect. Allowed: the helper itself, the CLI and the seeders (their own process) and the per-run DB writer
    (store.init_db: a run-private file). The jobstore (the jobs DB) goes through the helper too."""
    import pathlib

    allowed = {"app/results/dbconnect.py", "app/cli.py", "app/results/seed.py", "app/results/store.py"}
    root = pathlib.Path(__file__).resolve().parents[2]
    offenders = []
    for path in sorted((root / "app").rglob("*.py")):
        rel = path.relative_to(root).as_posix()
        if rel in allowed:
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if "duckdb.connect(" in line and not line.lstrip().startswith("#"):
                offenders.append(f"{rel}:{n}: {line.strip()}")
    assert not offenders, "bare duckdb.connect in the API process:\n" + "\n".join(offenders)


def test_connect_retry_budget_is_config_and_validated(tmp_path):
    from app.config import OutputConfig

    assert OutputConfig().connect_retry_s == 2.0
    assert OutputConfig.model_validate({"connect_retry_s": 0.5}).connect_retry_s == 0.5
    with pytest.raises(ValueError):
        OutputConfig.model_validate({"connect_retry_s": -1})


def test_the_same_process_attach_conflict_is_waited_out_too(tmp_path, monkeypatch):
    """Stress control (1 s drain poll): a connect racing another thread's open/close of the same file fails with
    BinderException 'Unique file handle conflict' -> a 500 on /results/alerts. It is the same transient: waited out."""
    from app.results import dbconnect

    path = str(tmp_path / "x.duckdb")
    duckdb.connect(path).close()
    real = duckdb.connect
    calls = {"n": 0}

    def flaky(p, read_only=False):
        calls["n"] += 1
        if calls["n"] <= 2:
            raise duckdb.BinderException(f'Binder Error: Unique file handle conflict: Cannot attach "x" - the database '
                                         f'file "{p}" is already attached by database "x"')
        return real(p, read_only=read_only)

    monkeypatch.setattr(dbconnect.duckdb, "connect", flaky)
    con = dbconnect.connect(path, read_only=True, retry_s=2.0)
    try:
        assert con.execute("select 1").fetchone() == (1,) and calls["n"] == 3
    finally:
        con.close()


def test_the_upload_commit_read_back_answers_busy_past_the_budget(env, monkeypatch):
    """Past the budget the commit read-back answers the busy 503 (not an unhandled 500)."""
    from fastapi import HTTPException

    from app.api.routers import uploads

    cfg = env["cfg"].model_copy(update={"output": env["cfg"].output.model_copy(update={"connect_retry_s": 0.2})})
    rw = duckdb.connect(cfg.output.duckdb_path, read_only=True)  # the other configuration is read-only
    try:
        with pytest.raises(HTTPException) as err:
            uploads._load_list_meta(cfg, "NOPE")
        assert err.value.status_code == 503
    finally:
        rw.close()
    assert uploads._load_list_meta(cfg, "NOPE") is None  # no clash: the real answer (no such list)
