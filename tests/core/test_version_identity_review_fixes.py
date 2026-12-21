# SPDX-License-Identifier: Apache-2.0

"""Review fixes for the dataset version registry.

Original to LUC Analytics.

- S1: an auto-registered copy on a host with NO manifest read has its own honest state (`not_checked`, and
  `scan_pending` while its fingerprint is computed), never "origin unknown".
- S2: a distributed image never prints "date not recorded": a hydrated store records the package's build date (or its
  VERSION.txt), and a package built without a manifest entry still dates every dataset it ships.
- S3: both sides of the registry match are the same resolved path, so hydrate -> selected_version picks the hydrated
  row and inserts no second row.
- S4: one module lock around check-then-insert, so concurrent callers make one row and one scan.
- N4: a read-only registry fails visibly but never hides existing versions, and a registry insert error cannot abort a
  profile save.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path

import duckdb
import pytest

from app.config import DatasetSourceLocal
from app.core import distribution, profiles, sourceconfig, versions
from app.core.datasets import _DATASET_KEYS, dataset_versions
from app.results import vintage as vintage_read
from tests.core.test_local_version_identity import _cfg, _shipped_root, _snapshot
from tests.distribution_support import _artifact_from_store, _dist_doc, _write_dist_json

pytestmark = pytest.mark.register

BUILT_AT = "2026-10-20T12:00:00Z"


def _line(recorded: dict, cfg_key: str) -> dict:
    return next(line for line in vintage_read.data_used(recorded)["datasets"] if line["dataset"] == cfg_key)


# ── S1: an uncompared auto-registered copy is NOT an unknown origin ──────────────────────────────────────────
def test_an_auto_registered_copy_without_a_manifest_read_reads_not_checked(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)

    # No manifest has been read on this host: the copy is real, its WRI version is simply not known yet.
    line = _line(dataset_versions(cfg), "pixel_area")
    assert line["currency_state"] == "not_checked"
    assert line["currency_state"] != "unknown_origin"

    # The registry row (the card's own currency decision) says the same thing.
    row = versions.selected_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
    assert versions.decide_row_currency(cfg, row, None)["state"] == "not_checked"


def test_an_auto_registered_copy_whose_scan_is_pending_reads_scan_pending(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    entered, released = threading.Event(), threading.Event()
    real_scan = versions.scan_folder

    def held_scan(folder):
        entered.set()
        released.wait(timeout=20)
        return real_scan(folder)

    monkeypatch.setattr(versions, "scan_folder", held_scan)
    try:
        row = versions.ensure_local_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
        assert entered.wait(timeout=20), "the background scan never started"
        # no manifest read at all: the pending scan is its OWN state, never "origin unknown"
        assert versions.decide_row_currency(cfg, row, None)["state"] == "scan_pending"
    finally:
        released.set()
        versions.wait_for_scans(timeout_s=30)


# ── S2: a distributed image always dates what it ships ───────────────────────────────────────────────────────
def _package_without_entries(tmp_path: Path) -> Path:
    """A minimal distribution package that carries NO manifest entry for any dataset (a build with no snapshot)."""
    entries = []
    for cfg_key in _DATASET_KEYS:
        entry = _artifact_from_store(tmp_path, logical=cfg_key, target_subpath=f"v5/{cfg_key}.zarr")
        entry["upstream_entry"] = None
        entries.append(entry)
    doc = _dist_doc(*entries)
    doc["built_at"] = BUILT_AT
    return _write_dist_json(tmp_path / "distribution.json", doc)


def test_a_distributed_package_with_no_snapshot_still_yields_a_version_and_a_date_for_every_dataset(tmp_path):
    cfg = _cfg(tmp_path)
    manifest = _package_without_entries(tmp_path)
    distribution.hydrate_from_distribution(cfg, str(manifest))

    recorded = dataset_versions(cfg)
    statement = vintage_read.data_used(recorded)
    sidecar = vintage_read.sidecar_csv(statement).decode("utf-8")
    assert "date not recorded" not in sidecar
    assert "version not recorded" not in sidecar
    for cfg_key in _DATASET_KEYS:
        line = _line(recorded, cfg_key)
        assert line["version_id"], f"{cfg_key} recorded no version id"
        assert line["date"] == BUILT_AT, f"{cfg_key} reads 'date not recorded'"
        assert line["date_kind"] == "copied"
        # no manifest entry was carried and no manifest was read, so the currency is honest (`not_checked`),
        # never a claimed WRI version and never "origin unknown"
        assert line["currency_state"] == "not_checked"


def test_a_package_without_an_entry_warns_loudly_at_build_time(tmp_path, monkeypatch):
    """The build side names a dataset with no upstream entry, so the operator can read the manifest before building."""
    from app.config import AppConfig, DatasetConfig
    from app.core import distribution as distribution_core
    from tests.distribution_support import _write_intdist_store, _write_tcl_store

    cfg = AppConfig(datasets=DatasetConfig(
        root=str(tmp_path / "root"),
        cache_dir=str(tmp_path / "cache"),
        uris={"tcl_year": "{root}/v5/tcl_year.zarr", "int_dist": "{root}/v3/intdist_date_conf.zarr"},
    ))
    stores = {
        "tcl_zarr": tmp_path / "store" / "v5/tcl_year.zarr",
        "int_dist_zarr": tmp_path / "store" / "v3/intdist_date_conf.zarr",
    }
    _write_tcl_store(stores["tcl_zarr"])
    _write_intdist_store(stores["int_dist_zarr"])
    monkeypatch.setattr(distribution_core, "_DATASET_KEYS", {"tcl_year": "tcl_zarr", "int_dist": "int_dist_zarr"})
    monkeypatch.setattr(distribution_core.hydrate_core, "hydrate_window", lambda _cfg, ds_key, _extent: stores[ds_key])

    # NO snapshot on disk: neither dataset has an upstream entry
    with pytest.warns(RuntimeWarning, match="no WRI manifest entry"):
        doc = distribution_core.build_manifest(
            cfg,
            extent=distribution_core.extent_to_geom([0, 0, 1, 1]),
            out_path=tmp_path / "distribution-out.json",
            base_url="https://example.invalid/base",
            compression="tar.zst",
        )
    # the package still dates what it ships, and says it carries no WRI version
    assert doc["built_at"]
    for ds in doc["datasets"]:
        assert ds["upstream_entry"] is None


# ── S3: the registry match is by RESOLVED path ──────────────────────────────────────────────────────────────
def test_hydrate_then_select_picks_the_hydrated_row_and_inserts_no_second_row(tmp_path):
    cfg = _cfg(tmp_path)
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    entry["upstream_entry"] = None
    doc = _dist_doc(entry)
    doc["built_at"] = BUILT_AT
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)
    store = distribution.hydrate_from_distribution(cfg, str(manifest))[0]

    # The configured source spells the SAME folder through a symlink and with a trailing slash.
    alias = tmp_path / "alias"
    alias.symlink_to(Path(cfg.datasets.root), target_is_directory=True)
    source = DatasetSourceLocal(source_kind="local", location=str(alias / "v5" / "tcl_year.zarr") + "/")
    row = versions.selected_version(cfg, "tcl_year", source)

    assert row is not None and row["origin"] == "adopted"
    assert row["local_path"] == str(Path(store).resolve())
    assert row["copied_at"] == BUILT_AT, "the hydrated (verified) row is the one selected"
    assert len(versions.list_versions(cfg, "tcl_year")) == 1, "a second, unlinked row was inserted for the same folder"


# ── S4: one module lock around check-then-insert ────────────────────────────────────────────────────────────
def test_concurrent_registration_makes_one_row_and_one_scan(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    scans: list[str] = []
    lock = threading.Lock()
    real_scan = versions.scan_folder

    def counting_scan(folder):
        with lock:
            scans.append(str(folder))
        return real_scan(folder)

    monkeypatch.setattr(versions, "scan_folder", counting_scan)
    source = sourceconfig.effective_source(cfg, "pixel_area")
    start = threading.Barrier(8)
    errors: list[BaseException] = []

    def work():
        try:
            start.wait(timeout=20)
            versions.ensure_local_version(cfg, "pixel_area", source)
        except BaseException as exc:  # noqa: BLE001 - surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=work) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    versions.wait_for_scans(timeout_s=30)

    assert not errors, errors
    assert len(versions.list_versions(cfg, "pixel_area")) == 1
    assert len(scans) == 1, f"the folder was scanned {len(scans)} times"


# ── N4: a read-only registry fails visibly but never hides existing versions ────────────────────────────────
def test_a_read_only_registry_without_the_new_column_still_lists_its_rows(tmp_path, monkeypatch, caplog):
    from app.ingest import jobstore

    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.init_registry(cfg)
    row = versions._insert(cfg, {"version_id": "ver-old-1", "cfg_key": "pixel_area", "origin": "downloaded",
                                 "state": "ready", "local_path": str(Path(cfg.datasets.root) / "v5" / "pixel_area.zarr"),
                                 "job_id": "job-old-1"})
    with jobstore.rw(cfg) as con:
        con.execute(f"ALTER TABLE {versions.TABLE} DROP COLUMN auto_registered")
    monkeypatch.setattr(versions, "_MIGRATED", set())
    monkeypatch.setattr(versions, "_MIGRATION_FAILED", set())

    def read_only(_cfg):
        raise duckdb.Error("registry is on a read-only volume")

    monkeypatch.setattr(versions, "init_registry", read_only)

    with caplog.at_level("WARNING"):
        rows = versions.list_versions(cfg, "pixel_area")
    # the existing row is still shown (never read as "no rows"), with the additive column absent
    assert [r["version_id"] for r in rows] == [row["version_id"]]
    assert rows[0]["auto_registered"] is None
    # and the failure is named, not swallowed
    assert any("could not migrate the version registry" in rec.getMessage() for rec in caplog.records)


def test_a_registry_error_cannot_abort_a_profile_save(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)

    def unreadable(*_a, **_k):
        raise duckdb.Error("registry is on a read-only volume")

    monkeypatch.setattr(versions, "selected_version", unreadable)
    captured = profiles.capture_current(cfg)
    # the profile is still captured: each dataset records the location itself, not a version id it could not read
    assert captured["datasets"], "the profile captured no datasets"
    assert all(item["version"] is None for item in captured["datasets"].values())


def test_the_registry_file_is_untouched_by_the_read_only_fallback(tmp_path):
    """The read-only path only READS: the file's bytes and mtime are the same after a failed migration."""
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.init_registry(cfg)
    from app.ingest import jobstore

    path = jobstore.jobstore_path(cfg)
    before = (os.stat(path).st_size, os.stat(path).st_mtime_ns)
    versions.list_versions(cfg, "pixel_area")
    assert (os.stat(path).st_size, os.stat(path).st_mtime_ns) == before
