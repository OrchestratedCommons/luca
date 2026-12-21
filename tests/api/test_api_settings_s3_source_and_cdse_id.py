# SPDX-License-Identifier: Apache-2.0
"""An S3 dataset source survives a probe and a reload, and the CDSE instance id is validated, at the API.

S3 persistence: PUT the dataset source as an S3 bucket, run a successful Test Connection (probe), then
GET /api/settings/sources -> the stored source kind must be s3 with its fields. The API persists and re-reads the
source (source store JSON overlay, origin "store").

CDSE: the credential is an IDENTIFIER (an instance id), not a secret; the PUT validates its SHAPE (letters,
digits, hyphens; 8-64 chars) and never echoes it.
"""

from __future__ import annotations

import pytest

from tests.api.test_api_settings import _probe_s3_source, _source_item, settings_client, settings_client_with_sources  # noqa: F401
from tests.fakekeys import aws_access_key_id

_KEY_ID = aws_access_key_id("direct2")


def test_s3_source_survives_probe_and_reload_at_the_api(settings_client_with_sources, monkeypatch):
    client, cfg = settings_client_with_sources

    # 1. PUT the dataset source as an S3 bucket with a credential
    put_resp = _probe_s3_source(client, "pixel_area", requester_pays=True, username=_KEY_ID, secret="SECRET")
    assert put_resp.status_code == 200
    assert put_resp.json()["source"]["source_kind"] == "s3"

    # 2. a successful Test Connection against the PERSISTED source
    monkeypatch.setattr("xarray.open_zarr", lambda *a, **k: object())
    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", lambda *a, **k: None)
    probe = client.post("/api/settings/sources/pixel_area/probe")
    assert probe.status_code == 200
    assert probe.json()["outcome"] == "ok"
    assert probe.json()["source_kind"] == "s3"

    # 3. GET settings (a fresh read of the store, as a page load performs) -> S3 with its fields
    item = _source_item(client.get("/api/settings/sources").json(), "pixel_area")
    assert item["source_kind"] == "s3"
    assert item["location"] == "s3://example-bucket/pixel_area.zarr"
    assert item["location_origin"] == "store"
    assert item["requester_pays"] is True
    assert item["credential_configured"] is True
    assert item["username_configured"] is True
    # The ACCESS KEY ID (an identifier) rides the item unmasked so the page can show which ID is in use after
    # save and on reload; the SECRET never appears anywhere in the response.
    assert item["username"] == _KEY_ID
    listing_text = client.get("/api/settings/sources").text
    assert _KEY_ID in listing_text
    assert "SECRET" not in listing_text
    assert "SECRET" not in put_resp.text

    # and the store on disk is the same answer (what a backend restart would read)
    from app.core import sourceconfig

    stored = sourceconfig.effective_source(cfg, "pixel_area")
    assert stored.source_kind == "s3"
    assert stored.location == "s3://example-bucket/pixel_area.zarr"


@pytest.mark.parametrize(
    "bad",
    [
        "short",                       # under 8 characters
        "has spaces in it 0001",       # whitespace
        "SYNTH/CDSE/0001",             # path separators
        "x" * 65,                      # over 64 characters
        "SYNTH-CDSE-0001;drop",        # punctuation
    ],
)
def test_cdse_instance_id_shape_is_validated_never_echoed(settings_client, bad):
    resp = settings_client.put("/api/settings/providers/cdse", json={"api_key": bad})
    assert resp.status_code == 422
    # the refused value is not echoed back
    assert bad not in resp.text
    # nothing stored: the provider stays unconfigured
    body = settings_client.get("/api/settings/providers").json()
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["configured"] is False


def test_cdse_instance_id_round_trips_unmasked(settings_client):
    ok = settings_client.put("/api/settings/providers/cdse", json={"api_key": "cdse-instance-fixture-b"})
    assert ok.status_code == 200
    body = settings_client.get("/api/settings/providers").json()
    cdse = next(p for p in body["providers"] if p["provider"] == "cdse")
    assert cdse["credential"]["kind"] == "identifier"
    assert cdse["credential"]["value"] == "cdse-instance-fixture-b"


def test_authenticators_are_not_shape_validated(settings_client):
    # planet / google carry secrets of any shape; the identifier rule must not reach them
    planet = settings_client.put(
        "/api/settings/providers/planet",
        json={"api_key": "a secret with spaces and $ymbols!", "username": "user@org"},
    )
    assert planet.status_code == 200
    google = settings_client.put("/api/settings/providers/google", json={"api_key": "google fixture value with spaces/and+slash=="})
    assert google.status_code == 200
