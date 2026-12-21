# SPDX-License-Identifier: Apache-2.0
"""The credential probe on a config seeded before the CDSE endpoints existed.

Two cases live here:

* A config whose four CDSE endpoint fields are `null` (the `:8100` seed) probes OK with a typed instance id and
  a mocked upstream 200. Today the probe answers `misconfigured`, because an empty template is read as a broken
  server rather than as an unset value.
* With `cdse_enabled: false` the probe answers `disabled`, NOT `misconfigured`: the provider is
  turned off in this server's configuration, which is a statement about the config, not a fault. The UI half
  (the message the card renders) is a vitest in web/src/components/Settings.s3AndCdse.test.tsx.

No test makes a network call: the upstream is the `_patch_upstream_client` seam every basemap test uses.

Original to LUC Analytics.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig
from tests.api.test_basemap_proxy import _patch_upstream_client, _resp

CDSE_ID = "synthetic-cdse-instance-fixture"


def _client(tmp_path, maps: MapsConfig) -> TestClient:
    return _client_and_cfg(tmp_path, maps)[0]


def _client_and_cfg(tmp_path, maps: MapsConfig):
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=maps,
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    app = create_app()
    app.dependency_overrides[get_config] = lambda: cfg
    return TestClient(app), cfg


def _ok_tile_handler(status: int = 200):
    seen: dict = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        return _resp(method, url, status, content=b"tile-bytes", headers={"content-type": "image/jpeg"})

    return seen, handler


# ── the old-seed config probes OK ────────────────────────────────────────────────────────────────────────


def test_A2_a_seeded_null_endpoint_config_probes_ok(tmp_path, monkeypatch):
    """The :8100 shape: the four endpoint fields null. Today: outcome `misconfigured`."""
    maps = MapsConfig(
        cdse_enabled=True,
        cdse_credential_ref="cdse",
        cdse_tiles_url_template=None,
        cdse_tiles_attribution=None,
        cdse_layer=None,
        cdse_tile_matrix_set=None,
        google_auth_probe_enabled=False,
    )
    client = _client(tmp_path, maps)
    seen, handler = _ok_tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe", json={"api_key": CDSE_ID})

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "ok", body
    assert body["credential_origin"] == "form"
    # the probe asked the upstream the question the tile proxy asks, with the instance id in it
    assert CDSE_ID in seen["url"]
    assert "LAYER=TRUE_COLOR" in seen["url"]


def test_A2_a_config_built_from_the_old_seed_yaml_probes_ok(tmp_path, monkeypatch):
    """The same, one step earlier: the YAML block the old example shipped, parsed and probed."""
    from app.config_maps import MapsConfig as Maps

    maps = Maps(
        cdse_enabled=False,          # the old seed said false...
        cdse_credential_ref="cdse",
        cdse_tiles_url_template=None,   # ...with every endpoint null
        cdse_tiles_attribution=None,
        cdse_layer=None,
        cdse_tile_matrix_set=None,
        google_auth_probe_enabled=False,
    )
    assert maps.cdse_enabled is True, "the exact old-seed block is never-configured, not off"

    client = _client(tmp_path, maps)
    _seen, handler = _ok_tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe", json={"api_key": CDSE_ID})
    assert resp.json()["outcome"] == "ok"


# ── a turned-off provider answers `disabled`, not `misconfigured` ─────────────────────────


def test_A3_disabled_provider_answers_disabled_not_misconfigured(tmp_path, monkeypatch):
    """Today: `misconfigured`, which sends the user hunting a broken server for a one-line switch."""
    maps = MapsConfig(cdse_enabled=False, google_auth_probe_enabled=False)
    client = _client(tmp_path, maps)

    async def handler(method, url, **kwargs):   # must never be reached
        raise AssertionError("a disabled provider must not be probed upstream")

    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe", json={"api_key": CDSE_ID})

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "disabled", body
    assert set(body) == {"provider", "outcome", "detail_code", "credential_origin"}


def test_A3_disabled_outcome_is_in_the_closed_vocabulary():
    """The response model's Literal is the one vocabulary the UI indexes; `disabled` must be in it."""
    from app.api.schemas_settings import ProviderProbeResult

    outcome = ProviderProbeResult.model_fields["outcome"].annotation
    assert "disabled" in getattr(outcome, "__args__", ())


def test_A3_negative_control_a_genuine_fault_still_reads_misconfigured(tmp_path, monkeypatch):
    """`disabled` must not swallow the real fault class: an ENABLED provider with a broken template is still
    `misconfigured` (the token keeps meaning what it meant)."""
    maps = MapsConfig(
        cdse_enabled=True,
        cdse_tiles_url_template="https://cdse.example/__INSTANCE_ID__/{z}/{y}/{x}",
        cdse_layer="SENTINEL-2-L2A",
        cdse_tile_matrix_set="WebMercatorQuad",
        google_auth_probe_enabled=False,
    )
    client, cfg = _client_and_cfg(tmp_path, maps)
    # Mutated AFTER load (the tile path re-checks its invariants for exactly this reason): an enabled provider whose
    # template is empty is a genuine config fault, and keeps the token that says so.
    cfg.maps.cdse_tiles_url_template = ""
    _seen, handler = _ok_tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    resp = client.post("/api/settings/providers/cdse/probe", json={"api_key": CDSE_ID})
    assert resp.json()["outcome"] == "misconfigured"


def test_A3_capabilities_name_the_disabled_reason(tmp_path):
    """The capabilities row says WHY the provider is dark, so the map's provider list can say it too."""
    maps = MapsConfig(cdse_enabled=False, google_auth_probe_enabled=False)
    client = _client(tmp_path, maps)

    body = client.get("/api/basemap/capabilities").json()
    cdse = next(p for p in body["providers"] if p["id"] == "cdse")
    assert cdse["configured"] is False
    assert cdse["disabled_reason"] == "disabled"


def test_doctor_warns_once_when_cdse_is_off_and_never_names_a_credential(tmp_path, monkeypatch):
    """`luc-analytics doctor` says the provider is off, names the setting, and prints no credential value."""
    from click.testing import CliRunner

    from app.cli import cli

    maps = MapsConfig(cdse_enabled=False, google_auth_probe_enabled=False)
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=maps,
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    monkeypatch.setattr("app.cli.load_config", lambda _path: cfg)
    monkeypatch.setenv("CDSE_INSTANCE_ID", CDSE_ID)

    result = CliRunner().invoke(cli, ["doctor"])

    assert result.exit_code == 0, result.output
    warnings = [line for line in result.output.splitlines() if "maps.cdse_enabled" in line]
    assert len(warnings) == 1, result.output
    assert CDSE_ID not in result.output


def test_doctor_is_silent_when_cdse_is_on(tmp_path, monkeypatch):
    """NEGATIVE CONTROL: an enabled provider produces no warning line."""
    from click.testing import CliRunner

    from app.cli import cli

    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(cdse_enabled=True, google_auth_probe_enabled=False),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    monkeypatch.setattr("app.cli.load_config", lambda _path: cfg)

    result = CliRunner().invoke(cli, ["doctor"])

    assert result.exit_code == 0, result.output
    assert "maps.cdse_enabled" not in result.output


@pytest.mark.parametrize("provider", ["google", "planet"])
def test_A3_the_disabled_rule_is_cdse_only(tmp_path, monkeypatch, provider):
    """Google and Planet have no `enabled` switch; the new outcome must not appear for them."""
    maps = MapsConfig(cdse_enabled=False, google_auth_probe_enabled=False)
    client = _client(tmp_path, maps)
    _seen, handler = _ok_tile_handler(200)
    _patch_upstream_client(monkeypatch, handler)

    body = {"api_key": "synthetic-key-fixture"}
    if provider == "planet":
        body["username"] = "synthetic-user-fixture"
    resp = client.post(f"/api/settings/providers/{provider}/probe", json=body)
    assert resp.json()["outcome"] == "ok"
