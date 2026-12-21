# SPDX-License-Identifier: Apache-2.0

"""Log hygiene and response headers of the served app.

- The uvicorn access log never carries the access key from the first-visit link.
- The `app` logger writes INFO lines; `httpx` stays at WARNING (its INFO lines print request URLs).
- Every response carries a request id and the browser security headers.
- The access cookie is `Secure` when the browser came over https.
"""

from __future__ import annotations

import io
import logging

import pytest
from fastapi.testclient import TestClient

from app.api import access
from app.api.main import create_app

KEY = "k" * 24


def _format_access_line(*args) -> str:
    """Emit one access-log record through the real uvicorn.access logger and uvicorn's own access formatter."""
    from uvicorn.logging import AccessFormatter

    logger = logging.getLogger("uvicorn.access")
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False))
    old_level, old_propagate = logger.level, logger.propagate
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    try:
        logger.info('%s - "%s %s HTTP/%s" %d', *args)
    finally:
        logger.removeHandler(handler)
        logger.setLevel(old_level)
        logger.propagate = old_propagate
    return stream.getvalue()


def test_access_log_line_never_carries_the_key():
    create_app()
    out = _format_access_line("127.0.0.1:5000", "GET", f"/lists?x=1&access_key={KEY}", "1.1", 303)
    assert KEY not in out
    assert "access_key=[redacted]" in out
    assert "x=1" in out


def test_app_logger_writes_info_and_httpx_is_quiet():
    from app.api import logsetup

    create_app()
    assert logging.getLogger("app.api.main").isEnabledFor(logging.INFO)
    assert logging.getLogger("app.results.bridge").isEnabledFor(logging.INFO)
    handler = next(h for h in logging.getLogger("app").handlers if h.get_name() == logsetup._HANDLER_NAME)
    assert handler.level == logging.INFO
    logsetup.configure_logging("WARNING")
    try:
        assert handler.level == logging.WARNING
    finally:
        logsetup.configure_logging("INFO")
    assert not logging.getLogger("httpx").isEnabledFor(logging.INFO)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    monkeypatch.setenv(access.BIND_HOST_ENV, "127.0.0.1")
    return TestClient(create_app())


def test_every_response_carries_a_request_id(client):
    r1 = client.get("/api/health")
    r2 = client.get("/api/health")
    assert r1.headers["x-request-id"] and r2.headers["x-request-id"]
    assert r1.headers["x-request-id"] != r2.headers["x-request-id"]
    kept = client.get("/api/health", headers={"X-Request-ID": "trace-123"})
    assert kept.headers["x-request-id"] == "trace-123"
    unsafe = client.get("/api/health", headers={"X-Request-ID": "bad id\twith spaces"})
    assert unsafe.headers["x-request-id"] != "bad id\twith spaces"


def test_security_headers_on_api_and_refusals(client, monkeypatch):
    for r in (client.get("/api/health"), client.get("/api/does-not-exist")):
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.headers["referrer-policy"] == "strict-origin-when-cross-origin"
        assert r.headers["x-frame-options"] == "DENY"
        assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    monkeypatch.setenv(access.ENV_KEY, KEY)
    refused = TestClient(create_app()).get("/api/attribution")
    assert refused.status_code == 401
    assert refused.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("base_url, forwarded, secure", [
    ("https://testserver", None, True),
    ("http://testserver", "https", True),
    ("http://testserver", None, False),
])
def test_access_cookie_is_secure_over_https(monkeypatch, base_url, forwarded, secure):
    monkeypatch.setenv(access.ENV_KEY, KEY)
    client = TestClient(create_app(), base_url=base_url)
    headers = {"X-Forwarded-Proto": forwarded} if forwarded else {}
    r = client.get(f"/lists?access_key={KEY}", headers=headers, follow_redirects=False)
    assert r.status_code == 303
    assert ("secure" in r.headers["set-cookie"].lower()) is secure
