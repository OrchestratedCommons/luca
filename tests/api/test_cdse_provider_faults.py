# SPDX-License-Identifier: Apache-2.0
"""Tests for CDSE provider request faults and credential handling.

Covers malformed or oversized date requests, upstream failures, redaction of the
instance id in client responses and logs, and selecting the credential by ref. The
shared helpers and fixtures live in `tests.api.test_cdse_provider`.
"""
import logging

import httpx
import pytest

from app.api.deps import get_config
from tests.api.test_cdse_provider import (  # noqa: F401
    BACKUP_ENV,
    BACKUP_KEY,
    BACKUP_VALUE,
    CDSE_ATTRIBUTION,
    CDSE_INSTANCE,
    CDSE_LAYER,
    CDSE_TEMPLATE,
    CDSE_TMS,
    _base_cfg,
    _clear_caches,
    _enable_cdse,
    _patch_upstream_client,
    _resp,
    _seed_cdse_env,
    client,
)
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig

# ─────────────────────────── wire faults never put the credential in the response body ───────────────────────────


@pytest.mark.parametrize("dates", [
    "", "2025", "2025-01", "2025-01-15/", "/2025-01-15", "2025-01-15/2025-01-16/2025-01-17",
    "2025-01-15T10:00:00Z", "2025-13-01", "2025-01-32", "2025-02-30", "2025-01-01/2024-12-31",
])
def test_malformed_dates_400_sentinel_absent(client, monkeypatch, dates):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"x")

    _patch_upstream_client(monkeypatch, handler)
    query = f"?dates={dates}" if dates else ""
    resp = client.get(f"/api/basemap/cdse/tiles/5/4/3{query}")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_DATES"
    assert CDSE_INSTANCE not in resp.text
    assert calls["count"] == 0   # refused at our boundary before any upstream request


def test_missing_dates_refused(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"x")

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_DATES"   # absent date is an explicit refusal
    assert calls["count"] == 0


def test_span_bound_refused_before_upstream(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    _enable_cdse(cfg)
    cfg.maps.cdse_max_date_span_days = 3
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"x")

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-01/2025-01-10")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "DATE_SPAN_TOO_LARGE"
    assert CDSE_INSTANCE not in resp.text
    assert calls["count"] == 0   # refused at our boundary, costs nothing upstream


def test_upstream_error_sanitized_body(client, monkeypatch, caplog):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())

    async def handler(method, url, **kwargs):
        # upstream echoes the instance id verbatim in its own error body
        return _resp(method, url, 400, content=f"<ows>Invalid instance id: {CDSE_INSTANCE}</ows>".encode())

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "UPSTREAM_ERROR"
    # the client body never carries the secret, even though upstream echoed it
    assert CDSE_INSTANCE not in resp.text


def test_upstream_non_image_502(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())

    async def handler(method, url, **kwargs):
        return _resp(method, url, 200, content=b"<!doctype html>", headers={"content-type": "text/html"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "TILE_UNAVAILABLE"
    assert CDSE_INSTANCE not in resp.text


def test_upstream_timeout_502(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())

    async def handler(method, url, **kwargs):
        raise httpx.ConnectTimeout("boom", request=httpx.Request("GET", url))

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "UPSTREAM_ERROR"
    assert CDSE_INSTANCE not in resp.text


def test_forced_timeout_log_masks_instance_id(client, monkeypatch, caplog):
    """A forced ConnectTimeout, whose httpx exception repr embeds the fully substituted
    request URL, must reach a log with the instance id masked.

    The shared `_request_upstream` helper must redact on the raising path, or a log there
    could carry the substituted URL (the instance id) unredacted. This test asserts the
    raising path emits a redacted log entry that masks the planted id;
    `test_upstream_timeout_502` only checks the response.
    """
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())

    async def handler(method, url, **kwargs):
        raise httpx.ConnectTimeout("boom", request=httpx.Request("GET", url))

    _patch_upstream_client(monkeypatch, handler)
    with caplog.at_level(logging.ERROR, logger="app.api.routers.basemap"):
        resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")

    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "UPSTREAM_ERROR"

    # The raising path must have emitted a redacted log entry, which shows the exception
    # path is covered at all.
    redacted_records = [
        r for r in caplog.records if "cdse tile upstream request raised" in r.message
    ]
    assert redacted_records, "no log entry from the raising path (F-CS-2 not covered)"
    assert any("<redacted>" in r.message for r in redacted_records)

    # The planted instance id must never appear in any log record on this path.
    for record in caplog.records:
        assert CDSE_INSTANCE not in record.message


def test_negative_control_raised_repr_carries_url():
    """Negative control: a naive handler that logs the httpx exception, or its `.request`,
    on the raising path leaks the instance id. The exception carries the fully substituted
    URL on `.request.url`, so logging `str(exc)` or `exc.request` is the exact leak the
    redaction in `_request_upstream` prevents."""
    from app.api.routers import basemap

    url = basemap._cdse_tile_url(
        _make_maps_cfg(),
        CDSE_INSTANCE,
        5, 4, 3,
        "2025-01-15", "2025-01-15",
    )
    exc = httpx.ConnectTimeout("boom", request=httpx.Request("GET", url))
    assert CDSE_INSTANCE in str(exc.request.url)  # the raising path exposes the URL
    naive_log = f"cdse tile upstream request raised {type(exc).__name__}: {exc.request.url}"
    assert CDSE_INSTANCE in naive_log             # a naive log of the exception leaks
    assert CDSE_INSTANCE not in basemap._redact_secret_values(url, [CDSE_INSTANCE])


def _make_maps_cfg() -> AppConfig:
    """A MapsConfig with a valid enabled CDSE provider for direct unit-level calls."""
    from pathlib import Path
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        return AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path="unused.duckdb"),
            maps=MapsConfig(
                cdse_enabled=True,
                cdse_tiles_url_template=CDSE_TEMPLATE,
                cdse_tiles_attribution=CDSE_ATTRIBUTION,
                cdse_layer=CDSE_LAYER,
                cdse_tile_matrix_set=CDSE_TMS,
                google_maps_js_api_key=None,
                google_auth_probe_enabled=False,
            ),
            security=SecurityConfig(
                secret_key_file=str(Path(td) / "secret.key"),
                secret_store_dir=str(Path(td) / "secrets.d"),
            ),
        )


def test_negative_control_sentinel_appears_if_body_forwarded():
    """Negative control: an un-sanitized builder that forwards or quotes the upstream body leaks the id."""
    body_text = f"<ows:ExceptionText>Invalid instance id: {CDSE_INSTANCE}</ows:ExceptionText>"
    naive_client_message = f"cdse tile upstream failed with status 400: {body_text}"
    assert CDSE_INSTANCE in naive_client_message  # the leak the sanitized path prevents


# ─────────────────────────── upstream bodies are redacted before they are logged ───────────────────────────


def test_upstream_body_redacted_before_log_write(client, monkeypatch, caplog):
    """A forced upstream 400 yields a log entry where the id is masked and the diagnostic
    content is otherwise intact (both halves matter)."""
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    marker = "SERVICE-UNAVAILABLE-MARKER-xyz"

    async def handler(method, url, **kwargs):
        return _resp(
            method, url, 400,
            content=f"<ows>Invalid instance id: {CDSE_INSTANCE} {marker}</ows>".encode(),
        )

    _patch_upstream_client(monkeypatch, handler)
    with caplog.at_level(logging.ERROR):
        resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 502

    records = [r for r in caplog.records if "cdse tile upstream failed" in r.message]
    assert records
    log_line = records[0].message
    assert CDSE_INSTANCE not in log_line            # the id is provably masked
    assert "<redacted>" in log_line                 # masking happened by value
    assert marker in log_line                       # diagnostic content survives intact


def test_negative_control_unredacted_path_leaks(client, monkeypatch, caplog):
    """Negative control: the same check against an un-redacted path finds the planted id,
    which shows the redactor prevents a real leak."""
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    from app.api.routers import basemap

    # un-sanitized builder: redaction is the identity
    monkeypatch.setattr(basemap, "_redact_secret_values", lambda text, secrets: text)

    async def handler(method, url, **kwargs):
        return _resp(method, url, 400, content=f"<ows>Invalid instance id: {CDSE_INSTANCE}</ows>".encode())

    _patch_upstream_client(monkeypatch, handler)
    with caplog.at_level(logging.ERROR):
        client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")

    records = [r for r in caplog.records if "cdse tile upstream failed" in r.message]
    assert records
    assert CDSE_INSTANCE in records[0].message   # without redaction the id leaks to the log


def test_redact_secret_values_matches_by_value_not_field_name():
    from app.api.routers import basemap

    body = '{"message": "Invalid instance id: 11111111-2222-3333-4444-555555555555 please retry"}'
    redacted = basemap._redact_secret_values(body, ["11111111-2222-3333-4444-555555555555"])
    assert "11111111-2222-3333-4444-555555555555" not in redacted
    assert "please retry" in redacted  # free-text context survives
    assert "<redacted>" in redacted


# ─────────────────────────── the store key is selected by ref, with a fixed default ───────────────────────────


def _register_backup_key(monkeypatch):
    from app.core import secretstore

    # monkeypatch.setitem restores PROVIDER_FIELDS after the test, so the second
    # registered key never leaks into the shared store for other tests.
    monkeypatch.setitem(secretstore.PROVIDER_FIELDS, BACKUP_KEY, {
        "needs_username": False,
        "env_var": BACKUP_ENV,
        "category": "basemap",
    })


def test_default_path_resolves_literal_cdse(client, monkeypatch):
    """With the ref left unset (default 'cdse') and CDSE_INSTANCE_ID exported, a CDSE
    tile request resolves the credential and serves; the observed resolution argument is 'cdse'."""
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    from app.api.routers import basemap
    import app.core.secretstore as ss

    observed = []
    original = ss.resolve_provider_credential

    def wrapped(provider, cfg):
        observed.append(provider)
        return original(provider, cfg)

    monkeypatch.setattr("app.api.routers.basemap.secretstore.resolve_provider_credential", wrapped)

    async def handler(method, url, **kwargs):
        return _resp(method, url, 200, content=b"img", headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 200
    assert observed == ["cdse"]  # the default, arriving through the ref


def test_ref_actually_selects(client, monkeypatch):
    """A re-pointed ref resolves that key's value, not the cdse value."""
    _register_backup_key(monkeypatch)
    _seed_cdse_env(monkeypatch, value=CDSE_INSTANCE)          # the cdse value
    monkeypatch.setenv(BACKUP_ENV, BACKUP_VALUE)              # the second key's value
    cfg = client.app.dependency_overrides[get_config]()
    _enable_cdse(cfg, ref=BACKUP_KEY)
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        return _resp(method, url, 200, content=b"img", headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 200
    assert BACKUP_VALUE in str(seen["url"])       # the second key's value was used
    assert CDSE_INSTANCE not in str(seen["url"])  # not the cdse value


def test_negative_control_fixed_literal_build_fails(client, monkeypatch, tmp_path):
    """Negative control: a build that resolves the fixed literal 'cdse' instead of the ref
    serves the cdse value, never the re-pointed ref's value."""
    from app.core import secretstore

    _register_backup_key(monkeypatch)
    _seed_cdse_env(monkeypatch, value=CDSE_INSTANCE)
    monkeypatch.setenv(BACKUP_ENV, BACKUP_VALUE)
    cfg = _base_cfg(tmp_path)  # a throwaway cfg for pure resolution
    # A build that ignores the ref resolves the fixed literal "cdse":
    fixed = secretstore.resolve_provider_credential("cdse", cfg)[0]
    assert fixed == CDSE_INSTANCE
    # The test above asserts the re-pointed ref's value is used:
    assert BACKUP_VALUE != fixed
    assert BACKUP_VALUE not in (fixed or "")   # the fixed-literal build never yields the ref's value
