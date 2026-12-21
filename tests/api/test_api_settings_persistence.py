# SPDX-License-Identifier: Apache-2.0
"""Settings persistence as a served build exercises it.

Memory: on a deployed host config.yaml may set no runtime.overlay_path, so the default
./data/runtime-overlay.yaml resolves into a checkout whose data/ directory does not exist.
load_config allows the missing parent for the DEFAULT path, and the PUT's re-assertion must too, so
Apply persists instead of answering 500.

Dataset source probe: "Test connection" probes the FORM values and never saves; "Save source" is the
only writer. The probe therefore accepts an optional body and, when given one, opens exactly those
values with exactly that credential without touching the source store or the secret store, and
reports credential_origin "form".
"""

from __future__ import annotations

from functools import lru_cache

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
from app.core import secretstore
from tests.api.test_api_settings import (  # noqa: F401
    _source_item,
    settings_client_with_sources as _base_settings_client_with_sources,
)
from tests.fakekeys import aws_access_key_id
from tests.api.test_api_settings_memory import _config_payload, _write_yaml

_FORM_KEY = aws_access_key_id("n1-form")
_ONLY_KEY = aws_access_key_id("n1-only")


@pytest.fixture
def settings_client_with_sources(_base_settings_client_with_sources):
    """The probe-persistence subject names the runtime root without creating folders and expects the shipped local
    mapping; seed that mapping so each test observes the probe's form values, not the source origin."""
    client, cfg = _base_settings_client_with_sources
    from app.config import resolved_uri
    from app.core import sourceconfig
    from app.core.datasets import _DATASET_KEYS

    sourceconfig.persist_sources(
        cfg,
        {
            key: sourceconfig.parse_source_config(
                {"source_kind": "local", "location": resolved_uri(cfg.datasets, key)}
            )
            for key in _DATASET_KEYS
        },
    )
    return client, cfg


@pytest.fixture
def memory_client_default_overlay(tmp_path, monkeypatch):
    """A config WITHOUT runtime.overlay_path (the deployed shape): the overlay defaults to
    ./data/runtime-overlay.yaml beside the config file, and that data/ directory does not exist."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    payload = _config_payload(tmp_path)
    payload.pop("runtime")
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, payload)
    assert not (tmp_path / "data").exists()

    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return client, tmp_path / "data" / "runtime-overlay.yaml"


def test_memory_put_persists_with_the_default_overlay_path_and_a_missing_data_dir(memory_client_default_overlay):
    client, overlay = memory_client_default_overlay
    before = client.get("/api/settings/memory").json()
    assert before["memory_budget_gb"] == 1.5 and before["max_cells_native"] == 200000

    resp = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0, "max_cells_native": 300000})
    assert resp.status_code == 200, resp.text
    assert resp.json()["memory_budget_gb"] == 2.0
    assert resp.json()["max_cells_native"] == 300000

    # the overlay was created under the default path (its parent directory made on demand) ...
    assert overlay.exists()
    doc = yaml.safe_load(overlay.read_text(encoding="utf-8"))
    assert doc["analysis"]["memory_budget_gb"] == 2.0
    assert doc["analysis"]["zoom_adaptive"]["max_cells_ceiling"] == 300000
    # ... and a fresh GET (what the page reads on its next mount) returns the persisted values
    after = client.get("/api/settings/memory").json()
    assert after["memory_budget_gb"] == 2.0
    assert after["max_cells_native"] == 300000
    assert after["effective_source"] == "runtime_overlay"


def _capture_open(monkeypatch):
    seen: dict = {}

    def _open(uri, **kwargs):
        seen["uri"] = uri
        seen["kwargs"] = kwargs
        return object()

    monkeypatch.setattr("xarray.open_zarr", _open)
    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", lambda *a, **k: None)
    return seen


def test_probe_with_a_body_opens_the_form_values_and_persists_nothing(settings_client_with_sources, monkeypatch):
    client, cfg = settings_client_with_sources
    seen = _capture_open(monkeypatch)

    resp = client.post(
        "/api/settings/sources/pixel_area/probe",
        json={
            "source_kind": "s3",
            "location": "s3://form-bucket/pixel_area.zarr",
            "requester_pays": True,
            "username": _FORM_KEY,
            "secret": "form-secret-value",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["outcome"] == "ok"
    assert body["source_kind"] == "s3"
    assert body["requester_pays"] is True
    assert body["credential_origin"] == "form"
    # the probe opened the FORM location with the FORM credential
    assert seen["uri"] == "s3://form-bucket/pixel_area.zarr"
    opts = seen["kwargs"]["storage_options"]
    assert opts["key"] == _FORM_KEY
    assert opts["secret"] == "form-secret-value"
    assert opts["requester_pays"] is True
    # and NOTHING was persisted: the source store still holds the local source, the secret store is untouched
    item = _source_item(client.get("/api/settings/sources").json(), "pixel_area")
    assert item["source_kind"] == "local"
    assert item["credential_configured"] is False
    assert secretstore.is_configured("dataset_source_s3", cfg) == (False, False)
    # neither the secret nor the key is echoed anywhere in the response
    assert "form-secret-value" not in resp.text
    assert _FORM_KEY not in resp.text


def test_probe_with_a_body_without_a_credential_resolves_the_stored_one(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    seen = _capture_open(monkeypatch)
    resp = client.post(
        "/api/settings/sources/pixel_area/probe",
        json={"source_kind": "s3", "location": "s3://form-bucket/pixel_area.zarr", "requester_pays": False},
    )
    assert resp.status_code == 200, resp.text
    # no stored / env / config credential in this harness -> ambient, exactly as the persisted-source probe reports
    assert resp.json()["credential_origin"] == "ambient"
    assert seen["uri"] == "s3://form-bucket/pixel_area.zarr"
    assert "key" not in seen["kwargs"].get("storage_options", {})


def test_probe_body_refusals_are_static_and_never_echo(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    half = client.post(
        "/api/settings/sources/pixel_area/probe",
        json={"source_kind": "s3", "location": "s3://b/x.zarr", "username": _ONLY_KEY},
    )
    assert half.status_code == 422
    assert _ONLY_KEY not in half.text
    https = client.post(
        "/api/settings/sources/pixel_area/probe",
        json={"source_kind": "https", "location": "https://example.com/x.zarr"},
    )
    assert https.status_code == 400
    empty = client.post("/api/settings/sources/pixel_area/probe", json={"source_kind": "s3", "location": "   "})
    assert empty.status_code == 422
    local_cred = client.post(
        "/api/settings/sources/pixel_area/probe",
        json={"source_kind": "local", "location": "./data/x.zarr", "username": "u", "secret": "s"},
    )
    assert local_cred.status_code == 422


def test_probe_without_a_body_still_probes_the_persisted_source(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    seen = _capture_open(monkeypatch)
    resp = client.post("/api/settings/sources/pixel_area/probe")
    assert resp.status_code == 200, resp.text
    assert resp.json()["source_kind"] == "local"
    assert seen["uri"].endswith("pixel_area.zarr")
