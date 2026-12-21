# SPDX-License-Identifier: Apache-2.0
"""The access key fails closed: a key file deleted while the server runs refuses requests, never opens the app."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api import access, deps
from app.api.main import create_app
from app.config import load_config


@pytest.fixture
def app_with_key_file(tmp_path, monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    cfg = load_config("config.example.yaml")
    cfg.security.state_dir = str(tmp_path / "state")
    cfg.security.docker_secrets_dir = str(tmp_path / "secrets")
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    key, created = access.ensure_key(cfg)
    assert created
    return cfg, key


MISSING = {"detail": "Access key unavailable; restart the server."}


def _assert_refused(client: TestClient) -> None:
    health = client.get("/api/health")  # exempt: its own readiness answer, never the access refusal
    assert health.status_code != 401 and health.json() != MISSING
    r = client.get("/api/attribution")
    assert r.status_code == 503
    assert r.json() == MISSING
    assert client.get("/").status_code == 503
    assert client.get("/api/attribution?access_key=anything", follow_redirects=False).status_code == 503


def test_key_file_deleted_while_running_refuses_every_protected_request(app_with_key_file, monkeypatch):
    cfg, key = app_with_key_file
    monkeypatch.setenv(access.BIND_HOST_ENV, "0.0.0.0")
    client = TestClient(create_app())
    assert client.get("/api/attribution").status_code == 401
    assert client.get("/api/attribution", headers={"X-LUC-Access-Key": key}).status_code == 200
    access.key_file_path(cfg).unlink()
    _assert_refused(client)
    # The browser cookie of the old key opens nothing either.
    client.cookies.set(access.COOKIE, key)
    assert client.get("/api/attribution").status_code == 503


def test_network_bind_refuses_when_the_key_file_is_gone_before_the_first_request(app_with_key_file, monkeypatch):
    cfg, _key = app_with_key_file
    monkeypatch.setenv(access.BIND_HOST_ENV, "0.0.0.0")
    client = TestClient(create_app())
    access.key_file_path(cfg).unlink()
    _assert_refused(client)


def test_a_key_seen_once_stays_required_on_localhost(app_with_key_file, monkeypatch):
    cfg, key = app_with_key_file
    monkeypatch.setenv(access.BIND_HOST_ENV, "127.0.0.1")
    client = TestClient(create_app())
    assert client.get("/api/attribution", headers={"X-LUC-Access-Key": key}).status_code == 200
    access.key_file_path(cfg).unlink()
    _assert_refused(client)


def test_localhost_without_any_key_stays_open(app_with_key_file, monkeypatch):
    cfg, _key = app_with_key_file
    access.key_file_path(cfg).unlink()
    monkeypatch.setenv(access.BIND_HOST_ENV, "127.0.0.1")
    client = TestClient(create_app())
    assert client.get("/api/attribution").status_code == 200
