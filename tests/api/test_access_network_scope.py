# SPDX-License-Identifier: Apache-2.0

"""A request that arrives on a network address is refused when no access key is in force.

`serve` records its bind host, but a bare `uvicorn --host 0.0.0.0` launch does not; the access check also
reads the address the connection arrived on, so such a launch fails closed instead of serving the app openly.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api import access
from app.api.main import create_app


@pytest.fixture(autouse=True)
def _no_key_no_bind_record(monkeypatch):
    monkeypatch.delenv(access.ENV_KEY, raising=False)
    monkeypatch.delenv(access.BIND_HOST_ENV, raising=False)


def test_network_address_without_a_key_is_refused():
    client = TestClient(create_app(), base_url="http://192.168.1.10")
    r = client.get("/api/attribution")
    assert r.status_code == 503
    assert client.get("/api/health").status_code == 200  # the liveness route stays exempt


@pytest.mark.parametrize("base_url", ["http://127.0.0.1", "http://localhost", "http://testserver"])
def test_loopback_without_a_key_stays_open(base_url):
    assert TestClient(create_app(), base_url=base_url).get("/api/attribution").status_code == 200
