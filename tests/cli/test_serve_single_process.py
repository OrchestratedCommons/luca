# SPDX-License-Identifier: Apache-2.0

"""`serve` runs exactly one worker and refuses to start on a data directory another server holds."""

from __future__ import annotations

import os

import pytest
from click.testing import CliRunner

from app.api import access
from app.config import load_config

LOCK_NAME = ".luc-serve.lock"


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    monkeypatch.setenv(access.BIND_HOST_ENV, "127.0.0.1")  # serve records its bind host; restored after the test
    monkeypatch.setenv("CONFIG_PATH", "config.yaml")
    monkeypatch.setenv("WEB_CONCURRENCY", "4")  # serve must override it; restored after the test
    c = load_config("config.example.yaml")
    c.security.state_dir = str(tmp_path / "state")
    c.security.docker_secrets_dir = str(tmp_path / "secrets")
    c.output.duckdb_path = str(tmp_path / "data" / "results.duckdb")
    return c


def _serve(cfg, monkeypatch):
    import uvicorn

    from app import cli

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: calls.append((k, os.environ.get("WEB_CONCURRENCY"))))
    monkeypatch.setattr(cli, "load_config", lambda _path: cfg)
    return CliRunner().invoke(cli.cli, ["serve"]), calls


def test_serve_runs_one_worker(cfg, monkeypatch):
    result, calls = _serve(cfg, monkeypatch)
    assert result.exit_code == 0, result.output
    assert calls == [({"host": "127.0.0.1", "port": 8000, "workers": 1}, "1")]


def test_second_serve_on_the_same_data_dir_fails_fast(cfg, monkeypatch, tmp_path):
    fcntl = pytest.importorskip("fcntl")
    data = tmp_path / "data"
    data.mkdir(parents=True, exist_ok=True)
    with open(data / LOCK_NAME, "a+") as held:
        fcntl.flock(held.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)  # a running server holds this
        result, calls = _serve(cfg, monkeypatch)
    assert result.exit_code != 0
    assert calls == []
    assert "already using the data directory" in result.output


def test_the_lock_is_released_when_serve_returns(cfg, monkeypatch):
    first, _ = _serve(cfg, monkeypatch)
    second, calls = _serve(cfg, monkeypatch)
    assert first.exit_code == 0 and second.exit_code == 0, second.output
    assert len(calls) == 1
