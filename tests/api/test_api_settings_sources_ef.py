# SPDX-License-Identifier: Apache-2.0

"""The emissions-factor dataset sources on the settings page: listed after the six, grouped, optional (no
default uris), configurable and probe-able like the six, and never a 500 while not configured."""

import pytest

from tests.api.test_api_settings import (  # noqa: F401
    _probe_s3_source,
    _source_item,
    settings_client_with_sources,
)

_SIX = ["pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year"]
_EF = ["filtered_tcl_year", "emis_co2", "emis_ch4", "emis_n2o"]


def _list(client) -> list[dict]:
    resp = client.get("/api/settings/sources")
    assert resp.status_code == 200, resp.text
    return resp.json()["sources"]


def test_the_six_come_first_then_the_four_emissions_factor_keys(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    assert [s["cfg_key"] for s in _list(client)] == _SIX + _EF


def test_only_the_emissions_factor_items_carry_the_group(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    items = {s["cfg_key"]: s for s in _list(client)}
    assert all(items[k]["group"] == "emissions" for k in _EF)
    assert all("group" not in items[k] for k in _SIX)


def test_a_key_without_a_uri_lists_as_not_configured_with_no_location(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    items = {s["cfg_key"]: s for s in _list(client)}
    for key in _EF:
        assert items[key]["configured"] is False
        assert "source_kind" not in items[key] and "location" not in items[key]
    for key in _SIX:
        assert items[key]["configured"] is True
        # A missing default folder is a new install's WRI default: no path until the first analysis.
        if not items[key].get("location"):
            assert items[key]["source_kind"] == "s3"
            assert items[key]["location_origin"] == "default"


def test_put_makes_an_emissions_factor_key_configured_then_probe_reads_it(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    resp = _probe_s3_source(client, "emis_co2", requester_pays=False)
    assert resp.status_code == 200, resp.text
    item = _source_item({"sources": _list(client)}, "emis_co2")
    assert item["configured"] is True and item["location"] == "s3://example-bucket/emis_co2.zarr"
    assert item["group"] == "emissions"

    monkeypatch.setattr("xarray.open_zarr", lambda *_a, **_k: object())
    monkeypatch.setattr("app.core.datasets._assert_nonempty_source", lambda *_a, **_k: None)
    probe = client.post("/api/settings/sources/emis_co2/probe")
    assert probe.status_code == 200, probe.text
    assert probe.json()["outcome"] == "ok"


def test_an_unknown_key_is_still_404(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    assert client.put("/api/settings/sources/emis_xx", json={"source_kind": "local", "location": "/x"}).status_code == 404
    assert client.post("/api/settings/sources/emis_xx/probe").status_code == 404


def test_update_check_plan_and_update_all_run_without_emissions_factor_uris(settings_client_with_sources, monkeypatch):
    client, _cfg = settings_client_with_sources
    monkeypatch.setattr("app.core.upstream.fetch_snapshot", lambda *_a, **_k: {}, raising=False)
    assert client.get("/api/settings/sources/updates", params={"check": "true"}).status_code == 200
    plan = client.get("/api/settings/sources/update-plan")
    assert plan.status_code == 200, plan.text
    assert client.post("/api/settings/sources/update-all", json={"cfg_keys": [], "acknowledge_cost": True}).status_code == 200


@pytest.mark.parametrize("key", _EF)
def test_per_key_routes_on_a_not_configured_key_refuse_and_never_500(settings_client_with_sources, key, tmp_path):
    client, cfg = settings_client_with_sources
    cfg.datasets.upstream.published_locations.clear()  # the refusal is for a key WRI publishes nowhere
    base = f"/api/settings/sources/{key}"
    size = client.get(f"{base}/size", params={"listing": "true"})
    assert size.status_code == 422 and size.json()["detail"] == "source_not_configured", size.text
    dl = client.post(f"{base}/download", json={"destination": str(tmp_path), "acknowledge_cost": True})
    assert dl.status_code == 422 and dl.json()["detail"] == "source_not_configured"
    assert client.get(f"{base}/download").status_code == 200
    assert client.get(f"{base}/versions").status_code == 200
    sel = client.post(f"{base}/select", json={"target": "latest_s3", "acknowledge_cost": True})
    assert sel.status_code == 422 and sel.json()["detail"] == "no_upstream_location", sel.text


def _fake_store(root):
    root.mkdir(parents=True)
    (root / "zarr.json").write_text("{}")
    return root


def test_selecting_an_adopted_version_configures_a_not_configured_emissions_factor_key(settings_client_with_sources, tmp_path):
    from app.core import versions as registry

    client, _cfg = settings_client_with_sources
    folder = _fake_store(tmp_path / "ef" / "emis_co2.zarr")
    adopted = client.post("/api/settings/sources/emis_co2/adopt", json={"path": str(folder), "link": False})
    assert adopted.status_code == 200, adopted.text
    registry.wait_for_scans(timeout_s=30)
    sel = client.post("/api/settings/sources/emis_co2/select",
                      json={"target": "version", "version_id": adopted.json()["version_id"]})
    assert sel.status_code == 200, sel.text
    item = _source_item({"sources": _list(client)}, "emis_co2")
    assert item["configured"] is True and item["location"] == str(folder.resolve())


def test_selecting_a_folder_configures_a_not_configured_emissions_factor_key(settings_client_with_sources, tmp_path):
    client, _cfg = settings_client_with_sources
    folder = _fake_store(tmp_path / "ef" / "emis_ch4.zarr")
    sel = client.post("/api/settings/sources/emis_ch4/select", json={"target": "folder", "path": str(folder)})
    assert sel.status_code == 200, sel.text
    item = _source_item({"sources": _list(client)}, "emis_ch4")
    assert item["configured"] is True and item["location"] == str(folder.resolve())


def test_latest_s3_with_no_upstream_location_refuses_by_name_on_a_not_configured_key(settings_client_with_sources):
    client, cfg = settings_client_with_sources
    cfg.datasets.upstream.published_locations.clear()
    sel = client.post("/api/settings/sources/emis_n2o/select", json={"target": "latest_s3", "acknowledge_cost": True})
    assert sel.status_code == 422 and sel.json()["detail"] == "no_upstream_location", sel.text


def test_bulk_check_plan_and_update_all_include_a_configured_emissions_factor_key(settings_client_with_sources, monkeypatch):
    from app.core import source_download

    client, _cfg = settings_client_with_sources
    assert _probe_s3_source(client, "emis_co2", requester_pays=False).status_code == 200
    seen: dict[str, list[str]] = {}

    def spy(name, result):
        def _f(_cfg, cfg_keys, *_a, **_k):
            seen[name] = list(cfg_keys)
            return result
        return _f

    monkeypatch.setattr(source_download, "check_updates", spy("check", {"checked_at": None, "datasets": []}))
    monkeypatch.setattr(source_download, "update_plan", spy("plan", {"checked_at": None, "datasets": []}))
    monkeypatch.setattr(source_download, "update_all", spy("all", {"plan": {"checked_at": None, "datasets": []}, "started": [], "refused": {}}))
    client.get("/api/settings/sources/updates", params={"check": "true"})
    client.get("/api/settings/sources/update-plan")
    client.post("/api/settings/sources/update-all", json={"cfg_keys": [], "acknowledge_cost": True})
    assert set(seen) == {"check", "plan", "all"}
    for name, keys in seen.items():
        assert "emis_co2" in keys, name
        assert "emis_ch4" not in keys, name  # an unconfigured key is never acted on


def test_an_unconfigured_key_carries_cadence_and_the_recommended_sourcing(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    item = {s["cfg_key"]: s for s in _list(client)}["emis_co2"]
    assert item["configured"] is False
    assert item["cadence"] == "annual" and item["recommended_sourcing"] == "download_local"
    assert item["versions"] == []
    assert "location" not in item and "source_kind" not in item


def test_an_unconfigured_key_with_an_entry_name_and_a_snapshot_carries_the_manifest_and_not_checked(
    settings_client_with_sources, monkeypatch
):
    from app.core import upstream

    client, cfg = settings_client_with_sources
    cfg.datasets.upstream.entries["emis_co2"] = "emis_co2_entry"
    monkeypatch.setattr(upstream, "load_snapshot", lambda _c: {
        "read_at": "2026-11-01T00:00:00Z",
        "zarrs": [{"name": "emis_co2_entry", "location": "s3://wri/emis_co2.zarr", "hash": "h", "updatetime": "t"}],
    })
    item = {s["cfg_key"]: s for s in _list(client)}["emis_co2"]
    assert item["configured"] is False
    assert item["manifest_location"] == "s3://wri/emis_co2.zarr"
    assert item["manifest_read_at"] == "2026-11-01T00:00:00Z"
    assert item["upstream"]["state"] == "not_checked"
    assert item["latest_remote_location"] == "s3://wri/emis_co2.zarr"


def test_an_unconfigured_card_after_a_successful_check_reads_not_checked_not_moved(
    settings_client_with_sources, monkeypatch
):
    from app.core import upstream

    client, cfg = settings_client_with_sources
    cfg.datasets.upstream.entries["emis_co2"] = "emis_co2_entry"
    monkeypatch.setattr(upstream, "load_snapshot", lambda _c: {
        "read_at": "2026-11-01T00:00:00Z",
        "last_attempt": {"at": "2026-11-01T00:00:00Z", "ok": True},
        "zarrs": [{"name": "emis_co2_entry", "location": "s3://wri/emis_co2.zarr", "hash": "h", "updatetime": "t"}],
    })
    item = {s["cfg_key"]: s for s in _list(client)}["emis_co2"]
    assert item["upstream"]["state"] == "not_checked"
    assert item["manifest_location"] == "s3://wri/emis_co2.zarr"
    assert item["manifest_entry_name"] == "emis_co2_entry"


# ── WRI's published location for the four stores its manifest does not list ───────────────────────
_PUB = {
    "filtered_tcl_year": "s3://gnw-monitoring-data/zarrs/filtered.tcl.year.v1.zarr",
    "emis_co2": "s3://gnw-monitoring-data/zarrs/emissions.co2.MgCO2e_ha-1.v1.zarr",
    "emis_ch4": "s3://gnw-monitoring-data/zarrs/emissions.ch4.MgCO2e_ha-1.v1.zarr",
    "emis_n2o": "s3://gnw-monitoring-data/zarrs/emissions.n2o.MgCO2e_ha-1.v1.zarr",
}


def test_published_locations_default_is_exactly_the_four_and_the_accessor_reads_it(settings_client_with_sources):
    from app.core import upstream

    _client, cfg = settings_client_with_sources
    assert cfg.datasets.upstream.published_locations == _PUB
    assert upstream.published_location(cfg, "emis_co2") == _PUB["emis_co2"]
    assert upstream.published_location(cfg, "pixel_area") is None


def test_published_locations_validator_refuses_non_s3_and_a_key_also_in_entries():
    from pydantic import ValidationError

    from app.config_datasets import UpstreamConfig

    with pytest.raises(ValidationError):
        UpstreamConfig(published_locations={"emis_co2": "https://x/y.zarr"})
    with pytest.raises(ValidationError):
        UpstreamConfig(published_locations={"tcl_year": "s3://b/k.zarr"})  # tcl_year has a manifest entry


def test_items_carry_published_location_for_the_four_and_null_for_the_six(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    items = {s["cfg_key"]: s for s in _list(client)}
    for key in _EF:
        assert items[key]["configured"] is False
        assert items[key]["published_location"] == _PUB[key]
        assert items[key].get("manifest_location") is None  # one carrier, one meaning
        assert items[key]["latest_remote_location"] == _PUB[key]
    for key in _SIX:
        assert items[key].get("published_location") is None


def test_a_configured_key_still_carries_its_published_location(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    assert _probe_s3_source(client, "emis_co2", requester_pays=False).status_code == 200
    item = _source_item({"sources": _list(client)}, "emis_co2")
    assert item["published_location"] == _PUB["emis_co2"]
    assert item.get("manifest_location") is None


def test_latest_s3_on_an_unconfigured_key_selects_the_published_location(settings_client_with_sources):
    client, _cfg = settings_client_with_sources
    sel = client.post("/api/settings/sources/emis_n2o/select", json={"target": "latest_s3", "acknowledge_cost": True})
    assert sel.status_code == 200, sel.text
    item = _source_item({"sources": _list(client)}, "emis_n2o")
    assert item["location"] == _PUB["emis_n2o"]


def test_size_listing_of_an_unconfigured_key_reads_its_published_location(settings_client_with_sources, monkeypatch):
    from app.core import source_download

    client, _cfg = settings_client_with_sources
    seen = []

    def fake_listing(_cfg, cfg_key, source=None):
        seen.append((cfg_key, source.source_kind, source.location))
        return [{"key": "a", "size": 5, "last_modified": None}, {"key": "b", "size": 7, "last_modified": None}]

    monkeypatch.setattr(source_download, "remote_listing", fake_listing)
    resp = client.get("/api/settings/sources/emis_n2o/size", params={"listing": "true"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["bytes"] == 12 and resp.json()["billed"] is True
    assert seen == [("emis_n2o", "s3", _PUB["emis_n2o"])]


def test_start_after_the_wizard_saves_the_published_source_makes_a_job_at_that_location(
    settings_client_with_sources, tmp_path
):
    from app.core import sourceconfig, source_download
    from app.core.sourceconfig import DatasetSourceS3

    client, cfg = settings_client_with_sources
    root = tmp_path / "dl"
    root.mkdir()
    cfg.datasets.download_roots = [str(root)]
    # what the wizard's pointAtWri does for a key with no manifest entry (the user's own action)
    sourceconfig.persist_source(cfg, "emis_n2o", DatasetSourceS3(source_kind="s3", location=_PUB["emis_n2o"], requester_pays=True))
    resp = client.post("/api/settings/sources/emis_n2o/download", json={"destination": str(root), "acknowledge_cost": True})
    assert resp.status_code == 200, resp.text
    assert resp.json()["source_uri"] == _PUB["emis_n2o"]
