# SPDX-License-Identifier: Apache-2.0

"""Only the busy/clash case of a results-DB connect becomes the 503 "busy" answer.

A connect failure other than a config clash (a corrupt file, a permission-denied file, a directory at the
configured path) must not tell the user to retry. deps.get_db_rw, deps.get_db and uploads._load_list_meta all go
through deps.connect_for_request: the clash stays the 503 busy answer; any other failure is a 500 whose body
carries no path or driver text, and the server log names the exception type."""

from __future__ import annotations

import logging
import os
import pathlib
from functools import lru_cache

import duckdb
import pytest
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.config import load_config

pytestmark = pytest.mark.register

_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "tcl_year", "tcl_drivers", "int_dist")
_LEAKS = ("IO Error", "duckdb", "DuckDB", "Permission denied", "not a valid", "busy")


def _env(tmp_path, monkeypatch, *, retry_s: float = 2.0):
    from app.api import deps
    from app.api.main import create_app
    from app.config import loss_years
    from app.results import schema

    payload = {
        "output": {"duckdb_path": str(tmp_path / "results.duckdb"), "connect_retry_s": retry_s},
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
    return cfg, TestClient(create_app(), raise_server_exceptions=False)


def _corrupt(cfg) -> str:
    """A stand-in results file DuckDB refuses to open (not a clash): garbage bytes at the configured path."""
    path = cfg.output.duckdb_path
    pathlib.Path(path).write_bytes(b"not a duckdb database " * 512)
    return path


def _assert_surfaced(r, path: str, caplog) -> None:
    assert r.status_code == 500, f"non-clash connect failure answered {r.status_code}: {r.text[:200]}"
    for leak in (path, os.path.basename(path), *_LEAKS):
        assert leak not in r.text, f"500 body carries {leak!r}: {r.text[:200]}"
    assert any(rec.levelno >= logging.ERROR and "IOException" in rec.getMessage() for rec in caplog.records), \
        "the server log does not name the exception type: " + repr([rec.getMessage() for rec in caplog.records])


def test_get_db_rw_corrupt_file_is_a_500_not_busy(tmp_path, monkeypatch, caplog):
    cfg, client = _env(tmp_path, monkeypatch)
    path = _corrupt(cfg)
    with caplog.at_level(logging.ERROR):
        r = client.delete("/api/lists/NOPE")                 # lists.delete_list_endpoint: Depends(get_db_rw)
    _assert_surfaced(r, path, caplog)


@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root ignores file modes")
def test_get_db_rw_permission_denied_is_a_500_not_busy(tmp_path, monkeypatch, caplog):
    cfg, client = _env(tmp_path, monkeypatch)
    path = cfg.output.duckdb_path
    os.chmod(path, 0)
    try:
        with caplog.at_level(logging.ERROR):
            r = client.delete("/api/lists/NOPE")
    finally:
        os.chmod(path, 0o600)
    _assert_surfaced(r, path, caplog)


def _clashing_holder(cfg):
    """An unmanaged read-only holder. dbconnect opens EVERY in-process connection read-write (the process's one
    configuration), whatever the caller's read-only intent, so this holder clashes with get_db AND get_db_rw.
    Proven here, not assumed: a managed connect while it is held is refused with a config clash."""
    from app.results import dbconnect

    holder = duckdb.connect(cfg.output.duckdb_path, read_only=True)
    with pytest.raises(Exception) as refused:
        dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=0)
    assert dbconnect.is_config_clash(refused.value), repr(refused.value)
    return holder


def test_get_db_rw_clash_still_answers_busy(tmp_path, monkeypatch):
    """Preservation control: an unmanaged holder of the other configuration past the budget -> 503 busy."""
    cfg, client = _env(tmp_path, monkeypatch, retry_s=0.2)
    holder = _clashing_holder(cfg)
    try:
        r = client.delete("/api/lists/NOPE")
    finally:
        holder.close()
    assert r.status_code == 503 and "busy" in r.text, f"{r.status_code} {r.text[:200]}"
    assert client.delete("/api/lists/NOPE").status_code == 404   # no clash: the handler's real answer


def test_get_db_corrupt_file_is_a_clean_500_named_in_the_log(tmp_path, monkeypatch, caplog):
    cfg, client = _env(tmp_path, monkeypatch)
    path = _corrupt(cfg)
    with caplog.at_level(logging.ERROR):
        r = client.get("/api/lists")                         # lists.list_index: Depends(get_db)
    _assert_surfaced(r, path, caplog)


def test_get_db_clash_still_answers_busy(tmp_path, monkeypatch):
    cfg, client = _env(tmp_path, monkeypatch, retry_s=0.2)
    holder = _clashing_holder(cfg)
    try:
        r = client.get("/api/lists")
    finally:
        holder.close()
    assert r.status_code == 503 and "busy" in r.text, f"{r.status_code} {r.text[:200]}"
    assert client.get("/api/lists").status_code == 200   # no clash: the handler's real answer


def test_upload_commit_read_back_corrupt_file_is_a_500_not_the_driver_error(tmp_path, monkeypatch, caplog):
    from app.api.routers import uploads

    cfg, _client = _env(tmp_path, monkeypatch)
    path = _corrupt(cfg)
    with caplog.at_level(logging.ERROR), pytest.raises(HTTPException) as err:
        uploads._load_list_meta(cfg, "NOPE")
    assert err.value.status_code == 500
    for leak in (path, *_LEAKS):
        assert leak not in str(err.value.detail), err.value.detail
    assert any("IOException" in rec.getMessage() for rec in caplog.records)


def test_one_producer_of_the_busy_answer():
    """Structural guard: the busy answer has ONE producer (deps.connect_for_request), so no site can map a
    non-clash connect failure to it again by copying the literal."""
    root = pathlib.Path(__file__).resolve().parents[2]
    hits = [f"{p.relative_to(root).as_posix()}:{n}"
            for p in sorted((root / "app").rglob("*.py"))
            for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1)
            if "database is busy" in line]
    assert len(hits) == 1 and hits[0].startswith("app/api/deps.py:"), hits
