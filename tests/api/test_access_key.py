# SPDX-License-Identifier: Apache-2.0
"""Access model: localhost by default; a network-interface bind needs an access key (app/api/access.py)."""

from __future__ import annotations

import os
import stat

import pytest
from click.testing import CliRunner
from fastapi.testclient import TestClient

from app import i18n
from app.api import access, main
from app.api.main import create_app
from app.config import load_config

KEY = "k" * 24


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    c = load_config("config.example.yaml")
    c.security.state_dir = str(tmp_path / "state")
    c.security.docker_secrets_dir = str(tmp_path / "secrets")
    c.output.duckdb_path = str(tmp_path / "data" / "results.duckdb")  # serve locks the display DB's folder
    return c


@pytest.mark.parametrize("host,expected", [
    ("127.0.0.1", True), ("127.1.2.3", True), ("::1", True), ("[::1]", True), ("localhost", True),
    ("0.0.0.0", False), ("::", False), ("192.168.1.10", False), ("example.org", False), ("", False),
])
def test_is_loopback(host, expected):
    assert access.is_loopback(host) is expected


def test_network_bind_without_key_is_refused():
    with pytest.raises(access.BindRefused):
        access.check_bind("0.0.0.0", None)
    with pytest.raises(access.BindRefused):
        access.check_bind("0.0.0.0", "short")
    access.check_bind("0.0.0.0", KEY)
    access.check_bind("127.0.0.1", None)


def test_key_sources_in_order(cfg, monkeypatch, tmp_path):
    assert access.load_key(cfg) is None
    key, created = access.ensure_key(cfg)
    assert created and len(key) >= access.MIN_KEY_LENGTH
    path = access.key_file_path(cfg)
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert access.ensure_key(cfg) == (key, False)
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()
    (secrets_dir / access.ENV_KEY).write_text("d" * 24 + "\n")
    assert access.load_key(cfg) == "d" * 24
    monkeypatch.setenv(access.ENV_KEY, "e" * 24)
    assert access.load_key(cfg) == "e" * 24


def test_no_key_means_open_on_localhost(client, monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    assert client.get("/api/lists").status_code == 200


def test_key_in_force_guards_every_route_but_health(client, monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/attribution").status_code == 401
    assert client.get("/").status_code == 401
    assert client.get("/api/attribution", headers={"X-LUC-Access-Key": "wrong"}).status_code == 401
    assert client.get("/api/attribution", headers={"X-LUC-Access-Key": KEY}).status_code == 200
    assert client.get("/api/attribution", headers={"Authorization": f"Bearer {KEY}"}).status_code == 200
    client.cookies.set(access.COOKIE, KEY)
    assert client.get("/api/attribution").status_code == 200


def test_key_link_sets_cookie_and_drops_the_key_from_the_url(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    client = TestClient(create_app())
    r = client.get(f"/lists?x=1&access_key={KEY}", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/lists?x=1"
    assert f"{access.COOKIE}={KEY}" in r.headers["set-cookie"]
    assert "httponly" in r.headers["set-cookie"].lower()
    fresh = TestClient(create_app())
    assert fresh.get("/api/attribution?access_key=wrong", follow_redirects=False).status_code == 401


def test_serve_generates_a_key_for_a_network_bind(cfg, monkeypatch, tmp_path):
    import uvicorn

    from app import cli

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: calls.append(k))
    monkeypatch.setattr(cli, "load_config", lambda _path: cfg)
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    monkeypatch.setenv(access.BIND_HOST_ENV, "127.0.0.1")  # serve records its bind host; restored after the test
    monkeypatch.setenv("CONFIG_PATH", "config.yaml")  # serve sets it; restored after the test
    monkeypatch.setenv("WEB_CONCURRENCY", "1")  # serve sets it; restored after the test
    result = CliRunner().invoke(cli.cli, ["serve", "--host", "0.0.0.0", "--port", "8123"])
    assert result.exit_code == 0, result.output
    assert calls == [{"host": "0.0.0.0", "port": 8123, "workers": 1}]
    assert access.key_file_path(cfg).is_file()
    assert "access_key=" in result.output
    assert os.environ[access.BIND_HOST_ENV] == "0.0.0.0"


def test_serve_on_localhost_needs_no_key(cfg, monkeypatch):
    import uvicorn

    from app import cli

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: calls.append(k))
    monkeypatch.setattr(cli, "load_config", lambda _path: cfg)
    monkeypatch.setenv("LUC_ANALYTICS_BIND_HOST", "127.0.0.1")  # serve records its bind host; restored after the test
    monkeypatch.setenv("CONFIG_PATH", "config.yaml")
    monkeypatch.setenv("WEB_CONCURRENCY", "1")
    result = CliRunner().invoke(cli.cli, ["serve"])
    assert result.exit_code == 0, result.output
    assert calls == [{"host": "127.0.0.1", "port": 8000, "workers": 1}]
    assert not access.key_file_path(cfg).exists()


def _set_cookie(r) -> str:
    return r.headers["set-cookie"]


def test_key_link_cookie_survives_a_browser_restart(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    r = TestClient(create_app()).get(f"/?access_key={KEY}", follow_redirects=False)
    sc = _set_cookie(r).lower()
    assert "max-age=34560000" in sc and "httponly" in sc and "samesite=strict" in sc


def test_welcome_link_answers_with_the_welcome_page(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    client = TestClient(create_app())
    r = client.get(f"/?access_key={KEY}&welcome=1", follow_redirects=False)
    assert r.status_code == 200
    assert f"http://testserver/?access_key={KEY}" in r.text
    assert "welcome=1" not in r.text
    assert 'id="luc-copy"' in r.text and 'href="/"' in r.text
    assert "http://" not in r.text.replace(f"http://testserver/?access_key={KEY}", "")  # no external resource
    sc = _set_cookie(r).lower()
    assert f"{access.COOKIE}={KEY}".lower() in sc and "max-age=34560000" in sc
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["referrer-policy"] == "no-referrer"


def test_welcome_with_an_existing_aws_key_offers_both_choices(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    monkeypatch.setattr(main, "_aws_key_present", lambda: True)
    r = TestClient(create_app()).get(f"/?access_key={KEY}&welcome=1", follow_redirects=False)
    assert r.status_code == 200
    assert i18n.t("en", "access.welcomeKeyExisting") in r.text
    assert i18n.t("en", "access.welcomeKeyKeep") in r.text
    assert 'href="/settings"' in r.text
    assert i18n.t("en", "access.welcomeNext") not in r.text


def test_welcome_without_an_existing_aws_key_shows_todays_text(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    monkeypatch.setattr(main, "_aws_key_present", lambda: False)
    r = TestClient(create_app()).get(f"/?access_key={KEY}&welcome=1", follow_redirects=False)
    assert r.status_code == 200
    assert i18n.t("en", "access.welcomeNext") in r.text
    assert 'href="/settings"' not in r.text
    assert i18n.t("en", "access.welcomeKeyExisting") not in r.text


@pytest.mark.parametrize("query", ["welcome=1", "access_key=wrong&welcome=1"])
def test_welcome_without_a_valid_key_is_the_locked_page(monkeypatch, query):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    r = TestClient(create_app()).get(f"/?{query}", follow_redirects=False)
    assert r.status_code == 401
    assert KEY not in r.text and 'id="luc-copy"' not in r.text


def test_welcome_link_still_welcomes_a_browser_that_holds_the_cookie(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    client = TestClient(create_app())
    client.cookies.set(access.COOKIE, KEY)
    r = client.get(f"/?access_key={KEY}&welcome=1", follow_redirects=False)
    assert r.status_code == 200 and 'id="luc-copy"' in r.text


def test_welcome_page_escapes_the_host_header(monkeypatch):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    r = TestClient(create_app()).get(f"/?access_key={KEY}&welcome=1", headers={"Host": "a<b>.example"})
    assert "<b>" not in r.text and "a&lt;b&gt;.example" in r.text


def test_access_log_redacts_the_key_of_a_welcome_request():
    from app.api.logsetup import redact

    line = f'GET /?access_key={KEY}&welcome=1 HTTP/1.1" 200'
    assert KEY not in redact(line) and "welcome=1" in redact(line)


@pytest.mark.parametrize("lang", ["en", "es", "fr", "id", "pt"])
def test_locked_page_gives_field_user_recovery_not_docker_logs(lang):
    page = access.locked_page(lang)
    assert "docker" not in page.lower() and "/data/state/access-key" in page
