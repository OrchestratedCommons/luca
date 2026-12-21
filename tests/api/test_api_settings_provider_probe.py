# SPDX-License-Identifier: Apache-2.0
"""``POST /api/settings/providers/{provider}/probe`` (basemap provider Test connection).

The dataset-source two-button model (``probe_source`` + ``probeSourceSetting`` + ``sourceTested``) is
carried to the three basemap provider cards. This file is the API half:

* the endpoint exists for exactly planet/google/cdse, answers with a CLOSED outcome vocabulary
  (``ok | unauthorized | unreachable | timed_out | misconfigured | not_configured``) and a body whose keys
  are exactly ``provider, outcome, detail_code, credential_origin`` (no message/detail free text).
* a body probes the value AS TYPED (``credential_origin="form"``); no body probes the stored/resolved
  credential (``credential_origin`` = the secret-store source). NEITHER writes: ``GET /api/settings/providers``
  and the secret-store directory are unchanged.
* the credential never appears in a log record, the response body, an ``HTTPException`` detail or
  captured stdio, even when the upstream error message contains it. Only ``_key_fingerprint`` may be logged.
* refusals are STATIC strings (422 for a half planet pair, 404 for an unknown / non-basemap provider)
  and every leg is bounded by ``cfg.security.probe_timeout_s`` (a lowered bound answers ``timed_out``).

No test makes a network call: the upstream is the ``_patch_upstream_client`` seam every basemap test uses
(``tests/api/test_basemap_proxy.py``), which monkeypatches ``app.api.routers.basemap._get_upstream_client``.
Fixtures are non-key-shaped synthetic values (never shaped like an AWS or Google key).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig
from tests.api.test_basemap_proxy import _patch_upstream_client, _resp

GOOGLE_KEY = "synthetic-google-key-fixture"
PLANET_KEY = "synthetic-planet-key-fixture"
PLANET_USER = "synthetic-planet-user-fixture"
CDSE_ID = "synthetic-cdse-instance-fixture"

BASEMAP_PROVIDERS = ("planet", "google", "cdse")
CDSE_TEMPLATE = "https://cdse.example/ogc/tiles/1.0.0/collections/s2/__INSTANCE_ID__/{z}/{y}/{x}"


def _form_body(provider: str) -> dict[str, str]:
    """The typed card values for one provider — the exact object the page sends."""
    if provider == "planet":
        return {"api_key": PLANET_KEY, "username": PLANET_USER}
    if provider == "cdse":
        return {"api_key": CDSE_ID}
    return {"api_key": GOOGLE_KEY}


@pytest.fixture(autouse=True)
def _clean_basemap_state(monkeypatch):
    for var in ("GOOGLE_MAPS_API_KEY", "PLANET_API_KEY", "CDSE_INSTANCE_ID"):
        monkeypatch.delenv(var, raising=False)
    from app.api.routers import basemap

    basemap._GOOGLE_SESSION_CACHE.clear()
    basemap._GOOGLE_SESSION_LOCKS.clear()
    basemap._GOOGLE_AUTH_CACHE.clear()
    basemap._GOOGLE_AUTH_LOCK = asyncio.Lock()
    basemap._UPSTREAM_CLIENT = None
    basemap._last_resolution_signature = None
    basemap._warned_yaml_ignored = False
    basemap._warned_probe_fail.clear()
    yield


@pytest.fixture()
def probe_client(tmp_path):
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(
            google_maps_js_api_key=None,
            cdse_enabled=True,
            cdse_tiles_url_template=CDSE_TEMPLATE,
            cdse_tiles_attribution="© Copernicus",
            cdse_layer="SENTINEL-2-L2A",
            cdse_tile_matrix_set="WebMercatorQuad",
        ),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    app = create_app()
    app.dependency_overrides[get_config] = lambda: cfg
    return TestClient(app), cfg


def _tile_handler(status: int = 200):
    """A recorded upstream handler: 2xx for tiles, a minted session for google createSession."""
    seen: dict = {}

    async def handler(method, url, **kwargs):
        seen["method"] = method
        seen["url"] = url
        seen["kwargs"] = kwargs
        if "createSession" in url:
            return _resp(method, url, status, json={"session": "S-FIXTURE", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, status, content=b"tile-bytes", headers={"content-type": "image/png"})

    return seen, handler


def _dir_snapshot(path: Path) -> dict[str, bytes]:
    if not path.exists():
        return {}
    return {entry.name: entry.read_bytes() for entry in sorted(path.iterdir()) if entry.is_file()}


def _auth_cache_snapshot() -> dict:
    """A byte-for-byte snapshot of the shared Google auth cache.

    The cache holds ``_GoogleAuthProbe`` values keyed by (key fingerprint, base URL); the
    snapshot records both fields so a probe that writes ANY entry (ok or fail TTL) shows up.
    """
    from app.api.routers import basemap

    return {k: (v.authorized, v.expiry.isoformat()) for k, v in basemap._GOOGLE_AUTH_CACHE.items()}


def _upstream_credential_seen(provider: str, seen: dict) -> str | None:
    """The credential the mocked upstream actually received, per provider."""
    if provider == "google":
        return seen["url"].split("key=", 1)[1] if "key=" in seen["url"] else None
    if provider == "planet":
        auth = seen["kwargs"].get("auth") or ("", "")
        return auth[0]
    return CDSE_ID if CDSE_ID in seen["url"] else None


# ── the endpoint and its closed outcome vocabulary ─────────────────────


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
def test_probe_returns_ok_and_closed_vocabulary_for_each_provider(probe_client, monkeypatch, provider):
    client, _cfg = probe_client
    _seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"provider", "outcome", "detail_code", "credential_origin"}
    assert body["provider"] == provider
    assert body["outcome"] == "ok"
    assert body["credential_origin"] == "form"
    assert body["detail_code"] == "ok"


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
@pytest.mark.parametrize("status", [401, 403])
def test_probe_reports_unauthorized_on_rejection(probe_client, monkeypatch, provider, status):
    client, _cfg = probe_client
    _seen, handler = _tile_handler(status)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "unauthorized"


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
@pytest.mark.parametrize("status", [400, 404, 429, 500, 502])
def test_probe_reports_a_provider_fault_as_unreachable_never_ok(probe_client, monkeypatch, provider, status):
    """A status that is neither 2xx nor 401/403 is could-not-look for the credential question. Every
    provider, google included, answers `unreachable`, never `ok` (the google leg must not inherit the
    tile proxy's "keep the provider visible" True)."""
    client, _cfg = probe_client
    _seen, handler = _tile_handler(status)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "unreachable"


def test_probe_google_never_takes_the_shared_auth_lock(probe_client, monkeypatch):
    """The probe is a READ; it must not hold `_GOOGLE_AUTH_LOCK` for the
    upstream round trip (a hanging Test connection would stall every tile-path auth)."""
    from app.api.routers import basemap

    client, _cfg = probe_client
    seen: dict = {}

    async def handler(method, url, **kwargs):
        seen["lock_held_during_upstream"] = basemap._GOOGLE_AUTH_LOCK.locked()
        return _resp(method, url, 200, json={"session": "S-FIXTURE", "expiry": "2099-01-01T00:00:00Z"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/google/probe", json=_form_body("google"))

    assert resp.status_code == 200 and resp.json()["outcome"] == "ok"
    assert seen["lock_held_during_upstream"] is False
    assert basemap._GOOGLE_SESSION_CACHE == {}  # and it minted no session for the tile path


def test_probe_google_honours_the_configured_timeout_as_timed_out(probe_client, monkeypatch):
    client, cfg = probe_client
    cfg.security.probe_timeout_s = 0.05

    async def handler(method, url, **kwargs):
        await asyncio.sleep(0.6)
        return _resp(method, url, 200, json={"session": "S-FIXTURE", "expiry": "2099-01-01T00:00:00Z"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/google/probe", json=_form_body("google"))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "timed_out"


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
def test_probe_reports_unreachable_on_connect_error(probe_client, monkeypatch, provider):
    client, _cfg = probe_client

    async def handler(method, url, **kwargs):
        raise httpx.ConnectError("connection refused", request=httpx.Request(method, url))

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "unreachable"


def test_probe_honours_a_lowered_configured_timeout_as_timed_out(probe_client, monkeypatch):
    client, cfg = probe_client
    cfg.security.probe_timeout_s = 0.05

    async def handler(method, url, **kwargs):
        await asyncio.sleep(0.6)
        return _resp(method, url, 200, content=b"late", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/planet/probe", json=_form_body("planet"))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "timed_out"


def test_probe_reports_misconfigured_for_a_broken_provider_config(probe_client, monkeypatch):
    client, cfg = probe_client
    cfg.maps.planet_auth_mode = "not-a-mode"
    _seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/planet/probe", json=_form_body("planet"))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "misconfigured"


def test_probe_reports_not_configured_when_there_is_nothing_to_test(probe_client, monkeypatch):
    client, _cfg = probe_client
    _seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    # no body, nothing stored -> not_configured, and the origin says so
    resp = client.post("/api/settings/providers/google/probe")
    assert resp.status_code == 200
    assert resp.json()["outcome"] == "not_configured"
    assert resp.json()["credential_origin"] == "none"

    # an empty typed value is the same answer, never a probe of the empty string
    resp = client.post("/api/settings/providers/google/probe", json={})
    assert resp.status_code == 200
    assert resp.json()["outcome"] == "not_configured"


# ── a body probes the typed value, no body the stored one, neither writes ─


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
def test_probe_form_body_is_probed_as_typed(probe_client, monkeypatch, provider):
    client, _cfg = probe_client
    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))

    assert resp.status_code == 200
    assert resp.json()["credential_origin"] == "form"
    assert _upstream_credential_seen(provider, seen) == _form_body(provider)["api_key"]


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
def test_probe_without_body_uses_the_stored_credential(probe_client, monkeypatch, provider):
    client, _cfg = probe_client
    put = client.put(f"/api/settings/providers/{provider}", json=_form_body(provider))
    assert put.status_code == 200

    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post(f"/api/settings/providers/{provider}/probe")

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "ok"
    assert body["credential_origin"] == "store"
    assert _upstream_credential_seen(provider, seen) == _form_body(provider)["api_key"]


def test_probe_without_body_cdse_with_an_empty_ref_probes_the_default_cdse_record(probe_client, monkeypatch):
    """With ``cdse_credential_ref`` empty the value resolver and the origin
    descriptor must fall back to the SAME literal ``cdse`` record (one ref function), so a
    stored cdse id probes `ok` with origin `store` instead of a misconfigured/empty-ref split."""
    client, cfg = probe_client
    monkeypatch.setattr(cfg.maps, "cdse_credential_ref", "")
    put = client.put("/api/settings/providers/cdse", json={"api_key": CDSE_ID})
    assert put.status_code == 200

    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe")

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "ok"
    assert resp.json()["credential_origin"] == "store"
    assert _upstream_credential_seen("cdse", seen) == CDSE_ID


def test_probe_without_body_reports_env_as_the_origin_when_env_wins(probe_client, monkeypatch):
    """The origin names the record that was probed. With an env var AND a
    store record, env wins for both the value and the origin (one resolver, one order)."""
    client, _cfg = probe_client
    put = client.put("/api/settings/providers/google", json={"api_key": GOOGLE_KEY})
    assert put.status_code == 200
    env_key = "synthetic-google-env-key-fixture"
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", env_key)

    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/google/probe")

    assert resp.status_code == 200
    assert resp.json()["credential_origin"] == "env"
    assert _upstream_credential_seen("google", seen) == env_key


def test_probe_without_body_reports_a_stored_half_planet_pair_as_misconfigured(probe_client, monkeypatch):
    """A stored planet key without its username is a configuration fault,
    not a credential the upstream rejected; it is never sent upstream."""
    from app.core import secretstore

    client, cfg = probe_client
    # seed the half pair through the store writer itself (the PUT refuses a half pair)
    secretstore.store_credential("planet", PLANET_KEY, None, cfg)
    assert secretstore.describe_credential("planet", cfg).source == "store"

    async def handler(method, url, **kwargs):
        raise AssertionError("a half pair must never reach an upstream")

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/planet/probe")

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "misconfigured"
    assert PLANET_KEY not in resp.text


def test_probe_persists_nothing(probe_client, monkeypatch):
    client, cfg = probe_client
    store_dir = Path(cfg.security.secret_store_dir)
    before_providers = client.get("/api/settings/providers").text
    before_store = _dir_snapshot(store_dir)
    # "Persists nothing" must cover the SHARED GOOGLE AUTH CACHE too. A successful probe must not
    # leave an authorized=True entry behind, which the tile proxy would then trust for the TTL: a
    # probe write that the providers-listing snapshot cannot see.
    before_auth_cache = _auth_cache_snapshot()

    _seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)
    for provider in BASEMAP_PROVIDERS:
        resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))
        assert resp.status_code == 200

    assert client.get("/api/settings/providers").text == before_providers
    assert _dir_snapshot(store_dir) == before_store
    assert _auth_cache_snapshot() == before_auth_cache


@pytest.mark.parametrize("status", [200, 401, 403])
def test_probe_never_mutates_the_google_auth_cache(probe_client, monkeypatch, status):
    """A probe is a READ of the upstream, never a writer of the shared auth cache.

    Neither a successful probe nor a rejected one may call ``_auth_cache_put`` (ok_ttl / fail_ttl);
    otherwise a typed key that FAILED its probe would be cached as authorized for the tile proxy.
    The cache must be byte-for-byte unchanged by either outcome.
    """
    client, _cfg = probe_client
    before = _auth_cache_snapshot()

    _seen, handler = _tile_handler(status)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/google/probe", json=_form_body("google"))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == ("ok" if status == 200 else "unauthorized")
    assert _auth_cache_snapshot() == before


# ── the credential never reaches a log, a body, a detail or stdio ──────


@pytest.mark.parametrize("provider", BASEMAP_PROVIDERS)
def test_probe_credential_never_logged_nor_on_stdio(probe_client, monkeypatch, caplog, capsys, provider):
    client, _cfg = probe_client
    credential = _form_body(provider)["api_key"]

    async def handler(method, url, **kwargs):
        # the hostile upstream: its error text echoes the credential
        raise httpx.ConnectError(f"upstream echoed {credential}", request=httpx.Request(method, url))

    _patch_upstream_client(monkeypatch, handler)

    with caplog.at_level(logging.DEBUG):
        resp = client.post(f"/api/settings/providers/{provider}/probe", json=_form_body(provider))
    captured = capsys.readouterr()

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "unreachable"
    assert credential not in resp.text
    assert credential not in str(resp.json().get("detail"))
    assert credential not in caplog.text
    assert credential not in captured.out
    assert credential not in captured.err
    # and no derived fragment of the value leaks either (a prefix/suffix would pass a
    # literal-only check while still being a disclosure of the credential)
    assert credential[:12] not in caplog.text
    assert credential[-12:] not in caplog.text
    assert credential[:12] not in captured.out + captured.err
    assert credential[-12:] not in captured.out + captured.err


# ── static refusals, and every leg bounded by configured time ──────────


@pytest.mark.parametrize("failure", ["http_500", "connect_error", "read_timeout"])
def test_probe_cdse_instance_id_never_logged_nor_on_stdio(probe_client, monkeypatch, caplog, capsys, failure):
    """The cdse instance id (the credential) is redacted on EVERY cdse probe failure path.

    Non-2xx (the ``_cdse_log_upstream_error`` path), a
    transport error and a timeout, each with an upstream whose own text echoes the id. The
    id must appear in no log record, no captured stdio, no response body and no exception
    detail — while the diagnostic itself survives (the redaction MARKER is in the log), so
    this cannot be discharged by logging nothing.
    """
    client, _cfg = probe_client
    credential = CDSE_ID

    async def handler(method, url, **kwargs):
        if failure == "http_500":
            return _resp(method, url, 500, content=f"upstream error echoing {credential}".encode())
        if failure == "connect_error":
            raise httpx.ConnectError(f"upstream echoed {credential}", request=httpx.Request(method, url))
        raise httpx.ReadTimeout(f"deadline echoing {credential}", request=httpx.Request(method, url))

    _patch_upstream_client(monkeypatch, handler)

    with caplog.at_level(logging.DEBUG):
        resp = client.post("/api/settings/providers/cdse/probe", json=_form_body("cdse"))
        # Positive control: a DEBUG canary through an app.* logger IS captured, so an empty
        # caplog cannot pass this test by never having reached DEBUG.
        logging.getLogger("app.api.routers.basemap").debug("SYNTH-PROBE-CANARY-0001")
    captured = capsys.readouterr()
    logged = "\n".join(r.getMessage() for r in caplog.records)

    assert resp.status_code == 200
    assert resp.json()["outcome"] == ("unreachable" if failure != "read_timeout" else "timed_out")
    assert "SYNTH-PROBE-CANARY-0001" in logged
    assert credential not in resp.text
    assert credential not in str(resp.json().get("detail"))
    assert credential not in logged
    assert credential not in captured.out
    assert credential not in captured.err
    if failure == "http_500":
        # Redact, don't silence: the diagnostic the log exists for is still there, with the
        # value replaced by the marker (this is the half that fails if the fix deletes it).
        assert "<redacted>" in logged
        assert "status=500" in logged


def test_probe_reports_misconfigured_for_a_cdse_config_fault(probe_client, monkeypatch):
    """A server-side cdse config fault is a could-not-look, never a claim about upstream.

    A future ``cdse_min_date`` makes ``_validate_cdse_dates`` raise an HTTPException that is
    NOT ``CDSE_MISCONFIGURED``; reporting that as ``unreachable`` would say the provider is down
    when in fact the request never left the server.
    """
    client, cfg = probe_client
    cfg.maps.cdse_min_date = "2099-01-01"

    async def handler(method, url, **kwargs):
        raise AssertionError("a config fault must be answered before any upstream call")

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe", json=_form_body("cdse"))

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "misconfigured"


def test_tile_proxy_timeout_body_is_not_stamped_by_the_probe(probe_client, monkeypatch):
    """The probe must not change the PUBLIC body of the shared tile-proxy path.

    The probe's timeout answer is derived at the probe boundary; ``_request_upstream`` (the
    shared tile path) must keep emitting exactly ``{code, message}`` on a deadline.
    """
    client, _cfg = probe_client
    put = client.put("/api/settings/providers/cdse", json=_form_body("cdse"))
    assert put.status_code == 200

    async def handler(method, url, **kwargs):
        raise httpx.ReadTimeout("read timed out", request=httpx.Request(method, url))

    _patch_upstream_client(monkeypatch, handler)

    today = datetime.now(timezone.utc).date().isoformat()
    resp = client.get(f"/api/basemap/cdse/tiles/0/0/0?dates={today}")

    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert set(detail) == {"code", "message"}
    assert detail["code"] == "UPSTREAM_ERROR"


def test_probe_without_body_reports_the_origin_of_the_record_it_probed(probe_client, monkeypatch):
    """``credential_origin`` must describe the SAME record the value came from.

    cdse resolves the ref named by ``cdse_credential_ref``; an origin taken for
    the literal provider name describes a different record than the credential probed.
    """
    from app.core import secretstore

    client, cfg = probe_client
    monkeypatch.setitem(
        secretstore.PROVIDER_FIELDS,
        "cdse_alt",
        {
            "kind": "identifier",
            "needs_username": False,
            "env_var": "CDSE_ALT_INSTANCE_ID",
            "category": "basemap",
        },
    )
    monkeypatch.setattr(cfg.maps, "cdse_credential_ref", "cdse_alt")

    put = client.put("/api/settings/providers/cdse_alt", json={"api_key": CDSE_ID})
    assert put.status_code == 200

    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe")

    assert resp.status_code == 200
    assert resp.json()["outcome"] == "ok"
    assert resp.json()["credential_origin"] == "store"
    assert _upstream_credential_seen("cdse", seen) == CDSE_ID


def test_probe_refuses_half_planet_pair_with_static_detail(probe_client, monkeypatch):
    client, _cfg = probe_client

    async def handler(method, url, **kwargs):
        raise AssertionError("a refused body must never reach an upstream")

    _patch_upstream_client(monkeypatch, handler)

    key_only = client.post("/api/settings/providers/planet/probe", json={"api_key": PLANET_KEY})
    user_only = client.post("/api/settings/providers/planet/probe", json={"username": PLANET_USER})

    assert key_only.status_code == 422
    assert user_only.status_code == 422
    # a fixed string naming the rule, echoing neither field, and the same for both halves
    assert key_only.json()["detail"] == user_only.json()["detail"]
    assert isinstance(key_only.json()["detail"], str)
    assert PLANET_KEY not in key_only.text
    assert PLANET_USER not in user_only.text


def test_probe_refuses_unknown_or_non_basemap_provider_with_static_detail(probe_client, monkeypatch):
    client, _cfg = probe_client

    async def handler(method, url, **kwargs):
        raise AssertionError("a refused provider must never reach an upstream")

    _patch_upstream_client(monkeypatch, handler)

    unknown = client.post("/api/settings/providers/not-a-real-provider/probe", json={"api_key": "x"})
    non_basemap = client.post("/api/settings/providers/dataset_source_s3/probe", json={"api_key": "x"})

    assert unknown.status_code == 404
    assert non_basemap.status_code == 404
    assert isinstance(unknown.json()["detail"], str)
    assert isinstance(non_basemap.json()["detail"], str)


def test_planet_probe_asks_for_the_last_published_month_not_the_current_one(probe_client, monkeypatch):
    # The current month's mosaic does not exist until the month ends (404 -> "unreachable" for a good key).
    from datetime import datetime, timezone

    from app.api.routers import basemap

    client, _cfg = probe_client
    seen, handler = _tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/planet/probe", json=_form_body("planet"))

    assert resp.json()["outcome"] == "ok"
    now = datetime.now(timezone.utc)
    assert f"_{now:%Y}_{now:%m}_mosaic" not in str(seen["url"])
    assert basemap._planet_last_published_month(datetime(2026, 10, 18, tzinfo=timezone.utc)) == "2026-09"
    assert basemap._planet_last_published_month(datetime(2027, 1, 1, tzinfo=timezone.utc)) == "2026-12"
