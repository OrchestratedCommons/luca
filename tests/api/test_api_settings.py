# SPDX-License-Identifier: Apache-2.0
import logging
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.api import deps
from app.api.routers import settings as settings_router
from app.config import AppConfig, DatasetConfig, OutputConfig, SecurityConfig, resolved_uri
from tests.fakekeys import aws_access_key_id


_KEY_ID = aws_access_key_id("settings")


def _test_dataset_uris() -> dict[str, str]:
    from app.core.datasets import _DATASET_KEYS

    return {cfg_key: f"{{root}}/{cfg_key}.zarr" for cfg_key in _DATASET_KEYS}


@pytest.fixture
def settings_client(client, tmp_path, demo_db):
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=demo_db),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )

    def override_config() -> AppConfig:
        return cfg

    client.app.dependency_overrides[settings_router.get_config] = override_config
    client.app.dependency_overrides[deps.get_config] = override_config
    try:
        yield client
    finally:
        client.app.dependency_overrides.clear()


@pytest.fixture
def settings_client_with_sources(client, tmp_path, demo_db):
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "current"),
            uris=_test_dataset_uris(),
            source_store_path=str(tmp_path / "source_config.json"),
        ),
        output=OutputConfig(duckdb_path=demo_db),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )

    Path(resolved_uri(cfg.datasets, "pixel_area")).mkdir(parents=True)

    def override_config() -> AppConfig:
        return cfg

    client.app.dependency_overrides[settings_router.get_config] = override_config
    client.app.dependency_overrides[deps.get_config] = override_config
    try:
        yield client, cfg
    finally:
        client.app.dependency_overrides.clear()


def _source_item(payload: dict, cfg_key: str) -> dict:
    return next(item for item in payload["sources"] if item["cfg_key"] == cfg_key)


def _probe_s3_source(client, cfg_key: str, *, requester_pays: bool, username: str | None = None, secret: str | None = None):
    """Persist an s3 source (optionally with a credential) and return the PUT response."""
    body: dict[str, object] = {
        "source_kind": "s3",
        "location": f"s3://example-bucket/{cfg_key}.zarr",
        "requester_pays": requester_pays,
    }
    if username and secret:
        body["username"] = username
        body["secret"] = secret
    return client.put(f"/api/settings/sources/{cfg_key}", json=body)


def test_put_then_get_shows_configured_without_secret(settings_client):
    put_resp = settings_client.put(
        "/api/settings/providers/planet",
        json={"api_key": "APIKEY123", "username": "user@org"},
    )
    assert put_resp.status_code == 200
    assert "APIKEY123" not in put_resp.text

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    assert {p["provider"] for p in body["providers"]} == {"planet", "google", "cdse"}
    planet = next(p for p in body["providers"] if p["provider"] == "planet")
    assert planet["configured"] is True
    assert planet["username_configured"] is True
    assert "APIKEY123" not in get_resp.text


def test_providers_each_carry_one_credential_descriptor(settings_client):
    # Every item from GET /api/settings/providers carries `credential` with kind, source and
    # disabled_reason; the four base fields keep their names and meanings; there is NO flat status
    # field. `stored_username` is the encrypted store's username for the Planet pre-fill: an
    # identifier, not a status.
    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    assert {p["provider"] for p in body["providers"]} == {"planet", "google", "cdse"}
    for item in body["providers"]:
        assert set(item) == {
            "provider",
            "needs_username",
            "configured",
            "username_configured",
            "credential",
            "stored_username",
        }
        cred = item["credential"]
        assert cred["kind"] in ("identifier", "authenticator")
        assert cred["source"] in ("none", "env", "credential_manager", "store")
        assert "disabled_reason" in cred
        # no flat status enum collapsed from the three orthogonal facts
        assert "status" not in item
    # identifier descriptor also carries value (null when nothing configured)
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["source"] == "none"
    assert cdse["credential"]["value"] is None


def test_cdse_identifier_visible_from_store(settings_client):
    # After PUT with a synthetic ID, the GET returns kind=identifier, source=store and value==<id>.
    put_resp = settings_client.put(
        "/api/settings/providers/cdse",
        json={"api_key": "cdse-instance-fixture-a"},
    )
    assert put_resp.status_code == 200
    # The PUT response does not echo the value.
    assert "cdse-instance-fixture-a" not in put_resp.text

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["source"] == "store"
    assert cdse["credential"]["value"] == "cdse-instance-fixture-a"
    assert cdse["credential"]["disabled_reason"] is None
    assert cdse["configured"] is True


def test_cdse_identifier_env_value_wins_over_store(settings_client, monkeypatch):
    # With CDSE_INSTANCE_ID set and a different value in the store, the GET returns source=env and
    # the env value: the value in use, not merely a stored one.
    settings_client.put(
        "/api/settings/providers/cdse",
        json={"api_key": "SYNTH-CDSE-STORE-0001"},
    )
    monkeypatch.setenv("CDSE_INSTANCE_ID", "SYNTH-CDSE-ENV-0001")

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["source"] == "env"
    assert cdse["credential"]["value"] == "SYNTH-CDSE-ENV-0001"
    assert "SYNTH-CDSE-STORE-0001" not in get_resp.text


def test_authenticator_values_never_returned_negative_control(settings_client):
    # BOTH halves in ONE test on ONE response: the cdse identifier value IS present, neither the
    # planet nor the google value appears anywhere in resp.text, and those two credential objects
    # have no `value` key.
    put = settings_client.put(
        "/api/settings/providers/planet",
        json={"api_key": "SYNTH-PLANET-VALUE-0001", "username": "SYNTH-PLANET-USER-0001"},
    )
    assert put.status_code == 200
    put = settings_client.put("/api/settings/providers/google", json={"api_key": "SYNTH-GOOGLE-VALUE-0001"})
    assert put.status_code == 200
    put = settings_client.put(
        "/api/settings/providers/cdse",
        json={"api_key": "cdse-instance-fixture-a"},
    )
    assert put.status_code == 200

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    planet = next(p for p in body["providers"] if p["provider"] == "planet")
    google = next(p for p in body["providers"] if p["provider"] == "google")

    # positive half
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["value"] == "cdse-instance-fixture-a"
    # negative half — neither authenticator value anywhere in the whole response
    assert "SYNTH-PLANET-VALUE-0001" not in get_resp.text
    assert "SYNTH-GOOGLE-VALUE-0001" not in get_resp.text
    assert "value" not in planet["credential"]
    assert "value" not in google["credential"]
    assert planet["credential"]["kind"] == "authenticator"
    assert google["credential"]["kind"] == "authenticator"


def test_configured_but_dark_identifier(settings_client, tmp_path):
    # kind=identifier, source=store, disabled_reason="key_unreadable", value null, configured true:
    # three independent facts on one field at once.
    put_resp = settings_client.put(
        "/api/settings/providers/cdse",
        json={"api_key": "cdse-instance-fixture-a"},
    )
    assert put_resp.status_code == 200
    # Rotate the key file to a fresh valid Fernet key (the rotation pattern).
    from cryptography.fernet import Fernet

    Path(tmp_path / "secret.key").write_bytes(Fernet.generate_key())

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    cdse = next(p for p in get_resp.json()["providers"] if p["provider"] == "cdse")
    cred = cdse["credential"]
    assert cred["kind"] == "identifier"
    assert cred["source"] == "store"
    assert cred["disabled_reason"] == "key_unreadable"
    assert cred["value"] is None
    assert cdse["configured"] is True


def test_listing_survives_secret_store_write_error(settings_client, monkeypatch):
    # A server-level store fault (e.g. an unreadable master key) on ONE provider must degrade that
    # provider's row to a CONFIGURED-BUT-DARK descriptor the UI can render, never 500 the whole
    # listing. A SecretStoreWriteError must not escape describe_credential and abort
    # GET /api/settings/providers.
    from app.core.secretstore import SecretStoreWriteError

    put_resp = settings_client.put(
        "/api/settings/providers/cdse",
        json={"api_key": "cdse-instance-fixture-a"},
    )
    assert put_resp.status_code == 200

    def boom(*_a, **_k):
        raise SecretStoreWriteError("master key unavailable")

    monkeypatch.setattr("app.core.secretstore._fernet", boom)

    get_resp = settings_client.get("/api/settings/providers")
    assert get_resp.status_code == 200
    body = get_resp.json()
    # Every provider row survives — one bad key does not take out every row.
    assert {p["provider"] for p in body["providers"]} == {"planet", "google", "cdse"}
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["source"] == "store"
    assert cdse["credential"]["disabled_reason"] == "key_unreadable"
    assert cdse["credential"]["value"] is None
    assert cdse["configured"] is True
    # The unconfigured authenticator rows are untouched (source="none"): the fault
    # degrades the provider that read the store, never its neighbours. (Authenticators never
    # decrypt at all, so they cannot even reach the fault.)
    for p in body["providers"]:
        if p["provider"] == "cdse":
            continue
        assert p["credential"]["kind"] == "authenticator"
        assert p["credential"]["source"] == "none"
        assert p["credential"]["disabled_reason"] is None


def test_cdse_value_never_logged_nor_on_stdio(settings_client, caplog, capsys):
    # With cdse configured, a GET under caplog at DEBUG plus capsys leaves the synthetic ID absent
    # from every log record, stdout and stderr. Positive control:
    # a DEBUG canary through an app.* logger IS captured, proving capture reached DEBUG.
    import logging

    secret = "cdse-instance-fixture-a"
    put_resp = settings_client.put("/api/settings/providers/cdse", json={"api_key": secret})
    assert put_resp.status_code == 200
    assert secret not in put_resp.text

    with caplog.at_level(logging.DEBUG):
        get_resp = settings_client.get("/api/settings/providers")
        logging.getLogger("app.core.secretstore").debug("SYNTH-DEBUG-CANARY-0001")
    assert get_resp.status_code == 200
    # The identifier IS visible on the API surface, so the search is real.
    assert secret in get_resp.text
    # ...but never in logs, stdout or stderr.
    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert "SYNTH-DEBUG-CANARY-0001" in logged
    assert secret not in logged
    captured = capsys.readouterr()
    assert secret not in captured.out
    assert secret not in captured.err


def test_authenticator_descriptor_has_no_value_field():
    from app.api.schemas import AuthenticatorFieldDescriptor, IdentifierFieldDescriptor

    assert "value" not in AuthenticatorFieldDescriptor.model_fields
    assert "value" in IdentifierFieldDescriptor.model_fields


def test_identifier_descriptor_repr_excludes_value():
    from app.api.schemas import IdentifierFieldDescriptor

    desc = IdentifierFieldDescriptor(
        kind="identifier",
        source="store",
        disabled_reason=None,
        value="cdse-instance-fixture-a",
    )
    assert "cdse-instance-fixture-a" not in repr(desc)


def test_secret_never_logged(settings_client, caplog, capsys):
    secret = "APIKEY123"
    with caplog.at_level(logging.DEBUG):
        resp = settings_client.put(
            "/api/settings/providers/planet",
            json={"api_key": secret, "username": "user@org"},
        )
    assert resp.status_code == 200

    assert secret not in "\n".join(r.getMessage() for r in caplog.records)
    captured = capsys.readouterr()
    assert secret not in captured.out
    assert secret not in captured.err


def test_put_dataset_source_provider_is_not_exposed_through_basemap_endpoint(settings_client):
    resp = settings_client.put(
        "/api/settings/providers/dataset_source_s3",
        json={"api_key": "SECRET", "username": _KEY_ID},
    )
    assert resp.status_code == 404


def test_put_planet_requires_username(settings_client):
    resp = settings_client.put("/api/settings/providers/planet", json={"api_key": "APIKEY123"})
    assert resp.status_code == 422

    ok = settings_client.put("/api/settings/providers/google", json={"api_key": "GKEY"})
    assert ok.status_code == 200


def test_422_no_echo_all_credential_paths(settings_client):
    secret = "SEKRET422"

    missing_username = settings_client.put(
        "/api/settings/providers/planet",
        json={"api_key": secret},
    )
    assert missing_username.status_code == 422
    assert secret not in missing_username.text

    wrong_shape = settings_client.put(
        "/api/settings/providers/planet",
        json={"api_key": {"value": secret}, "username": "user@org"},
    )
    assert wrong_shape.status_code == 422
    assert secret not in wrong_shape.text

    malformed_json = settings_client.put(
        "/api/settings/providers/planet",
        data='{"api_key":"SEKRET422",',
        headers={"Content-Type": "application/json"},
    )
    assert malformed_json.status_code == 422
    assert secret not in malformed_json.text


def test_sources_get_echoes_the_access_key_id_but_never_the_secret(settings_client_with_sources, monkeypatch):
    # The ACCESS KEY ID is echoed; the SECRET never is.
    client, _cfg = settings_client_with_sources

    # Built at run time: this control needs a credential-shaped value, and a literal one in source is what a
    # secret scanner must not see.
    access_key_id = aws_access_key_id("unit")
    secret_access_key = "SUPER" + "-SECRET-" + "VALUE"

    put_resp = client.put(
        "/api/settings/sources/pixel_area",
        json={
            "source_kind": "s3",
            "location": "s3://example-bucket/pixel_area.zarr",
            "requester_pays": False,
            "username": access_key_id,
            "secret": secret_access_key,
        },
    )
    assert put_resp.status_code == 200
    # The ACCESS KEY ID is an identifier and IS echoed (unmasked on the page so the user knows which
    # ID is in use); the SECRET is never echoed by any response.
    assert access_key_id in put_resp.text
    assert secret_access_key not in put_resp.text

    # The gate-2 probe response must likewise carry no secret (probe goes through the
    # persisted source; drive it with an AccessDenied so it classifies rather than opens).
    def _denied_open(*_args, **_kwargs):
        raise RuntimeError("AccessDenied: Request has failed with status code 403")

    monkeypatch.setattr("xarray.open_zarr", _denied_open)
    probe_resp = client.post("/api/settings/sources/pixel_area/probe")
    assert probe_resp.status_code == 200
    probe = probe_resp.json()
    assert probe["outcome"] == "gate2_requester_pays_disabled"
    assert probe["gate"] == "2"
    assert probe["credential_configured"] is True
    assert probe["credential_origin"] == "stored"
    assert access_key_id not in probe_resp.text
    assert secret_access_key not in probe_resp.text

    get_resp = client.get("/api/settings/sources")
    assert get_resp.status_code == 200
    item = _source_item(get_resp.json(), "pixel_area")

    assert item["source_kind"] == "s3"
    assert item["credential_origin"] == "stored"
    assert item["credential_configured"] is True
    assert item["username_configured"] is True
    # The access key ID rides the GET as `username` (the page shows it unmasked); the secret never does
    assert item["username"] == access_key_id
    assert access_key_id in get_resp.text
    assert secret_access_key not in get_resp.text


def test_requester_pays_round_trip_and_s3_to_local_clears(settings_client_with_sources):
    client, _cfg = settings_client_with_sources

    # Save an s3 entry with requester-pays ON plus a credential; it must persist and come
    # back on GET /sources (round-trip).
    put_resp = _probe_s3_source(
        client, "pixel_area", requester_pays=True, username=_KEY_ID, secret="SECRET"
    )
    assert put_resp.status_code == 200
    item = _source_item(client.get("/api/settings/sources").json(), "pixel_area")
    assert item["source_kind"] == "s3"
    assert item["requester_pays"] is True
    assert item["credential_configured"] is True

    # Switching the entry s3 -> local clears the flag and the credential surface.
    switch = client.put(
        "/api/settings/sources/pixel_area",
        json={"source_kind": "local", "location": "./data/local/pixel_area.zarr"},
    )
    assert switch.status_code == 200
    switched = _source_item(client.get("/api/settings/sources").json(), "pixel_area")
    assert switched["source_kind"] == "local"
    # requester_pays is None for a local source; response_model_exclude_none drops it,
    # so assert it is NOT true (absent or null) rather than requiring a literal null.
    assert switched.get("requester_pays") is None
    assert switched["credential_configured"] is False


def test_sources_location_origin_reports_store_then_config(settings_client_with_sources):
    client, cfg = settings_client_with_sources

    config_location = resolved_uri(cfg.datasets, "pixel_area")

    baseline = client.get("/api/settings/sources")
    assert baseline.status_code == 200
    baseline_item = _source_item(baseline.json(), "pixel_area")
    assert baseline_item["location"] == config_location
    assert baseline_item["location_origin"] == "config"

    put_resp = client.put(
        "/api/settings/sources/pixel_area",
        json={
            "source_kind": "s3",
            "location": "s3://override-bucket/pixel_area.zarr",
            "requester_pays": False,
        },
    )
    assert put_resp.status_code == 200

    stored = client.get("/api/settings/sources")
    assert stored.status_code == 200
    stored_item = _source_item(stored.json(), "pixel_area")
    assert stored_item["location"] == "s3://override-bucket/pixel_area.zarr"
    assert stored_item["location_origin"] == "store"

    Path(cfg.datasets.source_store_path).unlink()

    fallback = client.get("/api/settings/sources")
    assert fallback.status_code == 200
    fallback_item = _source_item(fallback.json(), "pixel_area")
    assert fallback_item["location"] == config_location
    assert fallback_item["location_origin"] == "config"


def test_google_put_wires_cache_reset_live_path(settings_client, monkeypatch):
    from app.api.routers import basemap

    basemap._GOOGLE_AUTH_CACHE[("abc", "https://tile.googleapis.com/v1")] = basemap._GoogleAuthProbe(
        authorized=False,
        expiry=datetime.now(timezone.utc),
    )

    called = {"n": 0}

    def _reset() -> None:
        called["n"] += 1
        basemap._GOOGLE_AUTH_CACHE.clear()

    monkeypatch.setattr(basemap, "reset_google_auth_cache", _reset)

    resp = settings_client.put("/api/settings/providers/google", json={"api_key": "NEW-GKEY"})
    assert resp.status_code == 200
    assert called["n"] == 1
    assert basemap._GOOGLE_AUTH_CACHE == {}


def test_probe_refuses_https_source(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    put_resp = client.put(
        "/api/settings/sources/pixel_area",
        json={"source_kind": "https", "location": "https://example.com/pixel_area.zarr"},
    )
    assert put_resp.status_code == 200

    probe_resp = client.post("/api/settings/sources/pixel_area/probe")
    assert probe_resp.status_code == 400
    assert "HTTPS dataset sources are not supported yet" in probe_resp.text
