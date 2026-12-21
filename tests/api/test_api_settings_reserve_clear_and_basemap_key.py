# SPDX-License-Identifier: Apache-2.0
"""Memory-reserve clear op, the app-minimum source literal, and the satellite basemap key resolved
through the single credential chain."""

from __future__ import annotations

import logging
import typing

import pytest

from app.api import schemas
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig
import app.runtime_settings as runtime_settings

from tests.api.test_api_settings_memory_model import _client, _detected, _overlay


# ── "clear_os_reserve" removes the stored reserve (the source reads "default" again) ─────────────────────────────

@pytest.fixture
def host16(tmp_path, monkeypatch):
    return _client(tmp_path, monkeypatch, host=_detected(16.0))


def test_clear_os_reserve_removes_the_key_and_the_source_reads_default(host16):
    client, _cfg, overlay_path = host16
    put = client.put("/api/settings/memory", json={"os_reserve_gb": 3.2})
    assert put.status_code == 200 and put.json()["os_reserve_source"] == "overlay"
    assert _overlay(overlay_path)["analysis"]["os_reserve_gb"] == 3.2

    cleared = client.put("/api/settings/memory", json={"clear_os_reserve": True})
    assert cleared.status_code == 200, cleared.text
    body = cleared.json()
    assert body["os_reserve_source"] == "default"
    assert body["os_reserve_gb"] == body["os_reserve_default_gb"] == 3.0  # max(3, 10 % of 16)
    assert "os_reserve_gb" not in _overlay(overlay_path).get("analysis", {})


def test_clear_os_reserve_leaves_every_other_overlay_key(host16):
    client, _cfg, overlay_path = host16
    assert client.put("/api/settings/memory", json={"host_limit_gb": 12.0, "os_reserve_gb": 3.5, "memory_budget_gb": 2.0}).status_code == 200
    assert client.put("/api/settings/memory", json={"clear_os_reserve": True}).status_code == 200
    analysis = _overlay(overlay_path)["analysis"]
    assert analysis == {"host_limit_gb": 12.0, "memory_budget_gb": 2.0}


def test_a_reserve_value_and_its_clear_in_one_body_is_422_and_writes_nothing(host16):
    client, _cfg, overlay_path = host16
    before = overlay_path.read_bytes() if overlay_path.exists() else None
    r = client.put("/api/settings/memory", json={"os_reserve_gb": 3.5, "clear_os_reserve": True})
    assert r.status_code == 422
    assert "clear_os_reserve" in r.text and "os_reserve_gb" in r.text
    assert (overlay_path.read_bytes() if overlay_path.exists() else None) == before


def test_clear_os_reserve_alone_is_an_update(host16):
    """`nothing to update` must not swallow the clear op (it is supplied on its own by the e2e restore)."""
    client, _cfg, _overlay_path = host16
    assert client.put("/api/settings/memory", json={"clear_os_reserve": True}).status_code == 200


# ── The app minimum's source is default | config, never overlay ─────────────────────────────

def test_app_min_source_has_its_own_literal():
    assert typing.get_args(runtime_settings.AppMinSource) == ("default", "config")
    assert typing.get_args(runtime_settings.BoundSource) == ("default", "overlay")
    for model in (runtime_settings.MemoryBoundsResolution, schemas.MemorySettingsResponse):
        assert model.model_fields["app_min_source"].annotation is runtime_settings.AppMinSource, model.__name__
        assert model.model_fields["os_reserve_source"].annotation is runtime_settings.BoundSource, model.__name__


def test_bounds_refuse_overlay_as_the_app_min_source():
    from pydantic import ValidationError

    good = runtime_settings.resolve_bounds(host_limit=_detected(16.0), effective_gb=1.5)
    assert good.app_min_source == "default"
    as_config = {**good.model_dump(), "app_min_source": "config"}
    assert runtime_settings.MemoryBoundsResolution(**as_config).app_min_source == "config"  # the positive arm
    overlay_min = {**good.model_dump(), "app_min_source": "overlay"}
    config_reserve = {**good.model_dump(), "os_reserve_source": "config"}
    with pytest.raises(ValidationError):
        runtime_settings.MemoryBoundsResolution(**overlay_min)
    with pytest.raises(ValidationError):
        runtime_settings.MemoryBoundsResolution(**config_reserve)


# ── maps.satellite_tiles_api_key is no longer a key source; the key resolves through the credential chain ────────

SAT_TEMPLATE = "https://sat.example/{z}/{x}/{y}.png?api_key=__APIKEY__"
SYNTH_SAT = "synthetic-satellite-key-n5-fixture"


def _sat_cfg(tmp_path, *, yaml_key: str | None) -> AppConfig:
    from app.config import SecurityConfig

    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "unused.duckdb")),
        maps=MapsConfig(
            satellite_tiles_url_template=SAT_TEMPLATE,
            satellite_tiles_api_key=yaml_key,
            satellite_tiles_attribution="(c) X",
        ),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )


def test_satellite_is_registered_in_the_one_chain_and_never_a_settings_card():
    from app.core import secretstore

    meta = secretstore.PROVIDER_FIELDS["satellite"]
    assert meta["kind"] == "authenticator" and meta["env_var"] == "SATELLITE_TILES_API_KEY"
    assert meta["category"] != "basemap"  # no Settings card, no Test connection
    assert meta.get("settings_listed") is False


def test_a_plaintext_yaml_key_alone_no_longer_configures_satellite(tmp_path, caplog):
    from app.api.routers import basemap

    basemap._warned_satellite_yaml_ignored = False
    cfg = _sat_cfg(tmp_path, yaml_key=SYNTH_SAT)
    with caplog.at_level(logging.WARNING):
        assert basemap._provider_configured(cfg, "satellite") is False
    assert any("satellite_tiles_api_key is deprecated and ignored" in r.getMessage() for r in caplog.records)
    assert not any(SYNTH_SAT in r.getMessage() for r in caplog.records)  # the value is never logged


def test_a_populated_yaml_key_warns_even_when_the_template_is_incomplete(tmp_path, caplog):
    """The deprecation warning must not depend on the rest of the satellite config being complete."""
    from app.api.routers import basemap

    basemap._warned_satellite_yaml_ignored = False
    cfg = _sat_cfg(tmp_path, yaml_key=SYNTH_SAT)
    cfg.maps.satellite_tiles_url_template = None  # the common misconfiguration: key set, template missing
    with caplog.at_level(logging.WARNING):
        assert basemap._provider_configured(cfg, "satellite") is False
    assert any("satellite_tiles_api_key is deprecated and ignored" in r.getMessage() for r in caplog.records)
    assert not any(SYNTH_SAT in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize("tier", ["env", "docker_secret", "credential_manager", "store"])
def test_every_documented_tier_resolves_the_satellite_key(tier, tmp_path, monkeypatch):
    """The chain has a Docker-secret tier: each tier the README / config.example.yaml name
    resolves the satellite key through the ONE resolver. The Docker secret is the file
    <docker_secrets_dir>/SATELLITE_TILES_API_KEY (secretstore._resolve_external -> _named_lookup(meta, _read_docker_secret))."""
    from app.api.routers import basemap
    from app.core import secretstore

    cfg = _sat_cfg(tmp_path, yaml_key=None)
    if tier == "env":
        monkeypatch.setenv("SATELLITE_TILES_API_KEY", SYNTH_SAT)
    elif tier == "docker_secret":
        secrets_dir = tmp_path / "run-secrets"
        secrets_dir.mkdir()
        (secrets_dir / "SATELLITE_TILES_API_KEY").write_text(SYNTH_SAT + "\n", encoding="utf-8")
        cfg.security.docker_secrets_dir = str(secrets_dir)
    elif tier == "credential_manager":
        cfg.security.credential_manager_names = {"satellite": ["synthetic-satellite-cm-target"]}
        monkeypatch.setattr(
            "app.core.secretstore.credmanager.resolve_named_secret",
            lambda names, **_kw: SYNTH_SAT if list(names) == ["synthetic-satellite-cm-target"] else None,
        )
    else:
        secretstore.store_credential("satellite", SYNTH_SAT, None, cfg)

    assert secretstore.resolve_credential("satellite", cfg).origin == tier
    assert basemap._satellite_api_key(cfg) == SYNTH_SAT
    assert basemap._provider_configured(cfg, "satellite") is True


def test_the_chain_credential_configures_satellite_and_is_injected(tmp_path, monkeypatch):
    from app.api.routers import basemap

    monkeypatch.setenv("SATELLITE_TILES_API_KEY", SYNTH_SAT)
    cfg = _sat_cfg(tmp_path, yaml_key=None)
    assert basemap._provider_configured(cfg, "satellite") is True
    assert basemap._satellite_api_key(cfg) == SYNTH_SAT
