# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor stores are located by WRI's second (GHG) manifest, read with the main one."""

from __future__ import annotations

import json

import pytest

from app.config import load_config
from app.config_datasets import ExtraManifestConfig, UpstreamConfig
from app.core import upstream, versions
from tests.conftest import SHIPPED_EXTRA_MANIFESTS

H1, H2, H3 = "a" * 64, "b" * 64, "c" * 64
CO2 = "s3://gnw-monitoring-data/zarrs/emissions.co2.MgCO2e_ha-1.v1.zarr"


def _manifest(path, version, zarrs):
    path.write_text(json.dumps({"version": version, "zarrs": [
        {"name": n, "location": loc, "updatetime": t, "hash": h} for n, loc, t, h in zarrs]}))
    return str(path)


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    cfg = load_config("config.example.yaml")
    up = cfg.datasets.upstream
    up.snapshot_path = str(tmp_path / "snapshot.json")
    up.manifest_uri = _manifest(tmp_path / "post2020.json", 6, [
        ("pixel_area_zarr", "s3://b/pixel.area.v1.zarr", "2026-07-08T00:00:00Z", H1),
        ("tcl_zarr", "s3://b/tcl.year.v1.zarr", "2026-07-08T00:00:00Z", H2)])
    up.extra_manifests = [ExtraManifestConfig(**m) for m in SHIPPED_EXTRA_MANIFESTS]
    up.extra_manifests[0].uri = _manifest(tmp_path / "ghg.json", 1, [
        ("pixel_area_zarr", "s3://b/pixel.area.v1.zarr", "2026-07-08T00:00:00Z", H1),
        ("forest_gross_emissions_co2", CO2, "2026-08-11T00:00:00Z", H3)])
    monkeypatch.setattr(versions, "record_manifest_entries", lambda _cfg, _snap: None)
    return cfg


def test_the_shipped_default_names_the_ghg_manifest_and_the_four_stores():
    (ghg,) = SHIPPED_EXTRA_MANIFESTS
    assert ghg["uri"] == "s3://gnw-monitoring-data/ghg-manifest.json"
    assert set(ghg["entries"]) == {"filtered_tcl_year", "emis_co2", "emis_ch4", "emis_n2o"}


def test_one_check_reads_both_manifests_into_one_snapshot(cfg):
    snap = upstream.read_manifest(cfg)
    assert snap["version"] == 6  # the main manifest's
    assert [(m["version"], m["entries"]) for m in snap["manifests"]] == [(6, 2), (1, 2)]
    # a name both manifests list is kept once
    assert sorted(z["name"] for z in snap["zarrs"]) == ["forest_gross_emissions_co2", "pixel_area_zarr", "tcl_zarr"]
    assert upstream.entry_name(cfg, "emis_co2") == "forest_gross_emissions_co2"
    assert upstream.entry_name(cfg, "tcl_year") == "tcl_zarr"
    entry = upstream.find_entry(upstream.load_snapshot(cfg), upstream.entry_name(cfg, "emis_co2"))
    assert (entry["location"], entry["updatetime"], entry["hash"]) == (CO2, "2026-08-11T00:00:00Z", H3)
    decided = upstream.decide_currency(kind="s3", location=CO2, entry_name="forest_gross_emissions_co2", copy=None,
                                       snapshot=upstream.load_snapshot(cfg))
    assert (decided["state"], decided["entry_updatetime"]) == ("current", "2026-08-11T00:00:00Z")


def test_a_second_manifest_that_cannot_be_read_fails_the_check_and_keeps_the_last_entries(cfg, tmp_path):
    upstream.read_manifest(cfg)
    cfg.datasets.upstream.extra_manifests[0].uri = str(tmp_path / "absent.json")
    with pytest.raises(upstream.UpstreamReadFailed):
        upstream.read_manifest(cfg)
    snap = upstream.load_snapshot(cfg)
    assert snap["last_attempt"]["ok"] is False
    assert upstream.find_entry(snap, "forest_gross_emissions_co2")["hash"] == H3  # kept, and never CURRENT:
    decided = upstream.decide_currency(kind="s3", location=CO2, entry_name="forest_gross_emissions_co2", copy=None,
                                       snapshot=snap)
    assert decided["state"] == "check_failed"


def test_control_with_no_second_manifest_the_store_has_no_entry(cfg):
    cfg.datasets.upstream.extra_manifests = []
    snap = upstream.read_manifest(cfg)
    assert upstream.entry_name(cfg, "emis_co2") is None
    assert upstream.find_entry(snap, "forest_gross_emissions_co2") is None
    assert [m["entries"] for m in snap["manifests"]] == [2]


def test_a_dataset_located_by_two_manifests_is_refused():
    with pytest.raises(ValueError, match="more than one manifest"):
        UpstreamConfig(extra_manifests=[{"uri": "s3://b/m.json", "entries": {"tcl_year": "tcl_zarr"}}])
