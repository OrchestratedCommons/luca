# SPDX-License-Identifier: Apache-2.0
"""The backend half of the Settings quick fixes.

- The AWS card saves the ONE shared S3 credential by itself: PUT /api/settings/credentials/s3 writes the pair to
  the encrypted store (the same write the S3 source Save does) and answers the credential's status, never the secret.
- The Planet card shows its Username first, pre-filled: GET /api/settings/providers carries the STORED username of a
  username provider (the encrypted store's half only; never an env / credential-manager value, never the key).
- The demo banner is gone from the web app, but its config flag is still read (map components): the
  /api/health parity_state plumbing stays.
"""

from __future__ import annotations

from app.core import secretstore
from tests.api.test_api_settings import settings_client, settings_client_with_sources  # noqa: F401

# built by concatenation so no realistic key shape sits in source (the secret scanner's rule)
KEY_ID = "V37A" + "-SYNTH-" + "KEYID"
SECRET = "v37a" + "-synthetic-" + "secret-value"


def _s3_row(client) -> dict:
    listing = client.get("/api/settings/credentials").json()
    return next(c for c in listing["credentials"] if c["credential"] == "dataset_source_s3")


def test_put_s3_credential_stores_the_pair_and_answers_its_status_without_the_secret(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    assert _s3_row(client)["store_present"] is False

    resp = client.put("/api/settings/credentials/s3", json={"username": KEY_ID, "secret": SECRET})
    assert resp.status_code == 200, resp.text
    assert SECRET not in resp.text
    body = resp.json()
    assert body["credential"] == "dataset_source_s3"
    assert body["store_present"] is True
    assert body["origin"] == "store"
    assert body["stored_identifier"] == KEY_ID

    # the ONE shared credential the chain resolves is the saved pair (what every S3 source and Check credentials use)
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.origin, resolved.username, resolved.secret) == ("store", KEY_ID, SECRET)
    # the listing the page reads re-states it, still without the secret
    listing = client.get("/api/settings/credentials")
    assert SECRET not in listing.text
    assert _s3_row(client)["stored_identifier"] == KEY_ID


def test_put_s3_credential_trims_the_pair(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    resp = client.put("/api/settings/credentials/s3", json={"username": f"  {KEY_ID} ", "secret": f" {SECRET}  "})
    assert resp.status_code == 200, resp.text
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.username, resolved.secret) == (KEY_ID, SECRET)


def test_put_s3_credential_refuses_a_half_or_empty_pair_and_writes_nothing(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    for body in ({"username": KEY_ID}, {"secret": SECRET}, {"username": "", "secret": ""}, {"username": " ", "secret": SECRET}):
        resp = client.put("/api/settings/credentials/s3", json=body)
        assert resp.status_code == 422, (body, resp.text)
        assert SECRET not in resp.text and KEY_ID not in resp.text  # the refusal echoes neither field
    assert secretstore.is_store_present("dataset_source_s3", cfg) is False


def test_put_s3_credential_refuses_unknown_fields(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    resp = client.put("/api/settings/credentials/s3", json={"username": KEY_ID, "secret": SECRET, "token": "x"})
    assert resp.status_code == 422
    assert secretstore.is_store_present("dataset_source_s3", cfg) is False


def test_put_s3_credential_replaces_the_stored_pair(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    assert client.put("/api/settings/credentials/s3", json={"username": KEY_ID, "secret": SECRET}).status_code == 200
    second_id, second_secret = KEY_ID + "-2", SECRET + "-2"
    assert client.put("/api/settings/credentials/s3", json={"username": second_id, "secret": second_secret}).status_code == 200
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    assert (resolved.username, resolved.secret) == (second_id, second_secret)


def test_providers_carry_the_stored_planet_username_and_never_the_key(settings_client):
    user, key = "v37a-planet-user@example.test", "v37a" + "-planet-" + "key"
    assert settings_client.put("/api/settings/providers/planet", json={"api_key": key, "username": user}).status_code == 200

    resp = settings_client.get("/api/settings/providers")
    assert resp.status_code == 200
    assert key not in resp.text
    by = {p["provider"]: p for p in resp.json()["providers"]}
    assert by["planet"]["stored_username"] == user
    # a provider without a username carries none
    assert by["google"].get("stored_username") is None
    assert by["cdse"].get("stored_username") is None


def test_planet_stored_username_is_the_store_tier_only(settings_client, monkeypatch):
    # an env-supplied planet credential ("user:key") is in use, but it is not what Save wrote: nothing to pre-fill
    monkeypatch.setenv("PLANET_API_KEY", "env-user@example.test:" + "env" + "-planet-" + "key")
    resp = settings_client.get("/api/settings/providers")
    planet = next(p for p in resp.json()["providers"] if p["provider"] == "planet")
    assert planet["credential"]["source"] == "env"
    assert "stored_username" in planet and planet["stored_username"] is None
    assert "env-user@example.test" not in resp.text


def test_health_still_carries_the_parity_flag_the_map_reads(client):
    # the banner is gone; the flag the map components read stays (it no longer gates alerts)
    data = client.get("/api/health").json()
    assert data["parity_state"] == "production"  # the flag is "production"
