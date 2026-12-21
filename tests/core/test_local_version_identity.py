# SPDX-License-Identifier: Apache-2.0

"""A configured local dataset store carries a version identity.

Original to LUC Analytics.

A dataset the app reads from its own data root (a shipped or mounted copy it did not download) is registered as a
version of that dataset from the folder itself: the copy date from the `VERSION.txt` beside it, the fingerprint from
the folder's own content. The registry row is then linked to the dataset's WRI manifest entry BY CONTENT — only when
the folder's fingerprint equals the entry's hash — so the run record and the "Data used" statement name a real
version, its date and its hash. A copy whose content matches no manifest entry says exactly that
(`no_manifest_match`), never `current` and never a claimed WRI version; a run whose fingerprint is still being
computed records the version it read and `scan_pending`, and never waits for the scan.

A distribution package carries each store's manifest entry from build time and the hydrate side records it only when
the extracted content's fingerprint equals the entry's hash.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import pytest
import yaml

from app.config import DatasetSourceLocal, load_config
from app.core import distribution, sourceconfig, versions
from app.core.datasets import _DATASET_KEYS, dataset_versions
from app.core import upstream
from app.results import vintage as vintage_read
from tests.core.test_dataset_version_history import reference_fingerprint
from tests.distribution_support import _artifact_from_store, _dist_doc, _write_dist_json

pytestmark = pytest.mark.register

SYNCED_AT = "2026-07-05T01:06:25Z"
# the private-bucket shape a shipped copy's VERSION.txt carries: it must never reach an export
VERSION_TXT = f"synced_at={SYNCED_AT}\nsource=s3://legacy-sync-bucket/example-user\n"


def _cfg(tmp_path: Path, *, root_name: str = "data"):
    payload = {
        "datasets": {
            "root": str(tmp_path / root_name),
            "uris": {k: "{root}/v5/" + k + ".zarr" for k in _DATASET_KEYS},
            "source_store_path": str(tmp_path / "source_config.json"),
            "cache_dir": str(tmp_path / "cache"),
        },
        "output": {"duckdb_path": str(tmp_path / "results.duckdb")},
    }
    path = tmp_path / "cfg.yaml"
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")
    return load_config(str(path))


def _store(folder: Path, *, chunk: bytes = b"x" * 8) -> Path:
    """A tiny zarr-shaped store: the fingerprint reads paths, sizes and the metadata files, nothing else."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "zarr.json").write_text(json.dumps({"zarr_format": 3}), encoding="utf-8")
    (folder / "band_data").mkdir(exist_ok=True)
    (folder / "band_data" / "0.0").write_bytes(chunk)
    return folder


def _shipped_root(cfg, *, version_txt: bool = True) -> Path:
    """The data root as a distribution ships it: every dataset store plus one VERSION.txt above them."""
    root = Path(cfg.datasets.root)
    for cfg_key in _DATASET_KEYS:
        _store(root / "v5" / f"{cfg_key}.zarr", chunk=f"{cfg_key}-chunk".encode())
    if version_txt:
        (root / "VERSION.txt").write_text(VERSION_TXT, encoding="utf-8")
    return root


def _snapshot(cfg, entries: dict[str, dict], *, ok: bool = True) -> None:
    """The stored manifest snapshot (a read the operator already paid for): free to read, never a request."""
    payload = {"version": 5, "read_at": "2026-10-17T00:00:00Z", "zarrs": list(entries.values()),
               "last_attempt": {"ok": ok, "at": "2026-10-17T00:00:00Z", "seq": 1}}
    path = Path(cfg.datasets.source_store_path).parent / upstream.SNAPSHOT_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def _line(recorded: dict, cfg_key: str) -> dict:
    return next(line for line in vintage_read.data_used(recorded)["datasets"] if line["dataset"] == cfg_key)


# ── C1: the identity a configured local store records ────────────────────────────────────────────────────────
def test_a_configured_local_store_records_a_version_id_date_and_fingerprint(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    # The runtime path is what a run reads: asking for the dataset versions registers the copy it reads and starts the
    # free local scan, then the same call names the version, its date and its fingerprint.
    dataset_versions(cfg)
    versions.wait_for_scans(timeout_s=30)
    recorded = dataset_versions(cfg)
    for cfg_key in _DATASET_KEYS:
        rec = recorded[cfg_key]
        assert rec["version_id"], f"{cfg_key} recorded no version id"
        assert rec["version_copied_at"] == SYNCED_AT, cfg_key
        assert rec["local_fingerprint"], f"{cfg_key} recorded no fingerprint"

    statement = vintage_read.data_used(recorded)
    assert statement["recorded"] is True
    assert len(statement["datasets"]) == len(_DATASET_KEYS)
    for line in statement["datasets"]:
        assert line["date"] is not None, f"{line['dataset']} reads 'date not recorded'"
        assert line["version_id"], f"{line['dataset']} reads 'version not recorded'"


def test_the_startup_hook_registers_and_scans_every_configured_local_store(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    assert versions.ensure_configured_local_versions(cfg) == len(_DATASET_KEYS)
    versions.wait_for_scans(timeout_s=30)
    for cfg_key in _DATASET_KEYS:
        assert versions.list_versions(cfg, cfg_key)[0]["state"] == "ready"


def test_a_second_call_registers_nothing_new_and_never_rewrites_the_row(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)
    first = versions.selected_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))

    assert versions.ensure_configured_local_versions(cfg) == 0
    again = versions.selected_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
    assert again["version_id"] == first["version_id"]
    assert len(versions.list_versions(cfg, "pixel_area")) == 1


def test_a_registry_created_by_an_older_build_is_migrated_and_keeps_its_rows(tmp_path, monkeypatch):
    """A registry without the new column must still be READ: a failed query would look like "no rows" and the read path
    would register the copy a second time."""
    from app.ingest import jobstore

    cfg = _cfg(tmp_path)
    root = _shipped_root(cfg)
    versions.init_registry(cfg)
    row = versions._insert(cfg, {"version_id": "ver-old-1", "cfg_key": "pixel_area", "origin": "downloaded",
                                 "state": "ready", "local_path": str(root / "v5" / "pixel_area.zarr"),
                                 "job_id": "job-old-1"})
    with jobstore.rw(cfg) as con:
        con.execute(f"ALTER TABLE {versions.TABLE} DROP COLUMN auto_registered")
    monkeypatch.setattr(versions, "_MIGRATED", set())

    rows = versions.list_versions(cfg, "pixel_area")
    assert [r["version_id"] for r in rows] == [row["version_id"]]
    # and the migration is not repeated per call
    assert versions.list_versions(cfg, "pixel_area")[0]["version_id"] == "ver-old-1"


def test_a_folder_outside_the_data_root_is_never_auto_registered(tmp_path):
    cfg = _cfg(tmp_path)
    outside = _store(tmp_path / "elsewhere" / "pixel_area.zarr")
    source = DatasetSourceLocal(source_kind="local", location=str(outside))
    assert versions.ensure_local_version(cfg, "pixel_area", source) is None
    assert versions.list_versions(cfg, "pixel_area") == []


# ── C2: the link is by CONTENT ───────────────────────────────────────────────────────────────────────────────
def test_a_copy_whose_content_matches_its_manifest_entry_reads_current(tmp_path):
    cfg = _cfg(tmp_path)
    root = _shipped_root(cfg)
    pixel = root / "v5" / "pixel_area.zarr"
    _snapshot(cfg, {
        "pixel_area": {"name": "pixel_area_zarr", "location": "s3://gnw/zarrs/pixel.area.v5.zarr",
                       "hash": reference_fingerprint(pixel), "updatetime": "2026-07-08T00:00:00Z"},
        "sbtn_area": {"name": "sbtn_area_zarr", "location": "s3://gnw/zarrs/sbtn.area.v2.zarr",
                      "hash": "0" * 64, "updatetime": "2026-07-08T00:00:00Z"},
    })
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)

    recorded = dataset_versions(cfg)
    matched = _line(recorded, "pixel_area")
    assert matched["date"] == "2026-07-08T00:00:00Z"
    assert matched["date_kind"] == "manifest_updatetime"
    assert matched["currency_state"] == "current"
    assert matched["hash"] == reference_fingerprint(pixel)

    # the same run's copy whose content matches nothing the manifest names: honest, never CURRENT
    unmatched = _line(recorded, "sbtn_area")
    assert unmatched["currency_state"] == "no_manifest_match"
    assert unmatched["currency_state"] != "current"
    assert unmatched["date"] == SYNCED_AT and unmatched["date_kind"] == "copied"
    assert unmatched["version_id"]


def test_a_manifest_read_after_the_scan_still_links_by_content(tmp_path):
    """The link is made wherever the content comparison becomes possible: at scan end AND at a manifest read."""
    cfg = _cfg(tmp_path)
    root = _shipped_root(cfg)
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)
    # no manifest read yet: the auto-registered copy is NOT an unknown origin, it is simply not yet compared
    assert _line(dataset_versions(cfg), "tcl_year")["currency_state"] == "not_checked"

    entry = {"name": "tcl_zarr", "location": "s3://gnw/zarrs/tcl.v5.zarr",
             "hash": reference_fingerprint(root / "v5" / "tcl_year.zarr"), "updatetime": "2026-07-08T00:00:00Z"}
    _snapshot(cfg, {"tcl_year": entry})
    versions.record_manifest_entries(cfg, upstream.load_snapshot(cfg))

    line = _line(dataset_versions(cfg), "tcl_year")
    assert line["currency_state"] == "current" and line["date_kind"] == "manifest_updatetime"


# ── C3: a run never waits for a pending scan ────────────────────────────────────────────────────────────────
def test_a_run_during_a_pending_scan_records_the_version_and_never_waits(tmp_path, monkeypatch):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    released = threading.Event()
    entered = threading.Event()
    real_scan = versions.scan_folder

    def held_scan(folder):
        entered.set()
        released.wait(timeout=20)
        return real_scan(folder)

    monkeypatch.setattr(versions, "scan_folder", held_scan)
    try:
        versions.ensure_local_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
        assert entered.wait(timeout=20), "the background scan never started"

        started = time.monotonic()
        recorded = dataset_versions(cfg)
        elapsed = time.monotonic() - started
        assert elapsed < 10, f"the run waited {elapsed:.1f}s for a pending scan"

        rec = recorded["pixel_area"]
        assert rec["version_id"], "the run recorded no version id while the scan was pending"
        assert rec["version_copied_at"] == SYNCED_AT
        assert rec["currency_state"] == "scan_pending"
    finally:
        released.set()
        versions.wait_for_scans(timeout_s=30)

    # once the scan finishes the same store is no longer pending
    assert _line(dataset_versions(cfg), "pixel_area")["currency_state"] != "scan_pending"


# ── C4: the release gate — the data-used sidecar names a version for every dataset ──────────────────────────
def test_the_data_used_sidecar_names_a_version_for_every_dataset(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)

    statement = vintage_read.data_used(dataset_versions(cfg))
    sidecar = vintage_read.sidecar_csv(statement).decode("utf-8")
    rows = [row for row in sidecar.splitlines()[1:] if row]
    assert len(rows) == len(_DATASET_KEYS)
    assert "version not recorded" not in sidecar
    assert "date not recorded" not in sidecar
    for row in rows:
        fields = row.split(",")
        assert fields[1], f"empty version_id in the sidecar row: {row}"
        assert fields[2], f"empty date in the sidecar row: {row}"


# ── C5: the private provenance note never reaches an export ────────────────────────────────────────────────
def test_the_version_note_never_reaches_the_run_record_or_the_sidecar(tmp_path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    versions.ensure_configured_local_versions(cfg)
    versions.wait_for_scans(timeout_s=30)

    recorded = dataset_versions(cfg)
    # the note IS recorded on the registry row (it is how the copy date was found) ...
    row = versions.selected_version(cfg, "pixel_area", sourceconfig.effective_source(cfg, "pixel_area"))
    assert row["provenance_note"] and "legacy-sync-bucket" in row["provenance_note"]

    # ... and never in the run record, the statement or the sidecar the export carries
    for text in (json.dumps(recorded), json.dumps(vintage_read.data_used(recorded)),
                 vintage_read.sidecar_csv(vintage_read.data_used(recorded)).decode("utf-8")):
        assert "VERSION.txt" not in text
        assert "source=" not in text
        assert "legacy-sync-bucket" not in text


# ── the distribution package carries the entry, verified by content ────────────────────────────────────────
def _package(tmp_path: Path, *, hash_matches: bool) -> tuple:
    """A minimal one-store distribution package whose entry names the content's fingerprint (or a hash it is not)."""
    entry = _artifact_from_store(tmp_path, logical="tcl_year", target_subpath="v5/tcl_year.zarr")
    content = reference_fingerprint(tmp_path / "src" / "v5" / "tcl_year.zarr")
    entry_hash = content if hash_matches else "1" * 64
    entry["upstream_entry"] = {
        "name": "tcl_zarr",
        "location": "s3://gnw/zarrs/tcl.v5.zarr",
        "hash": entry_hash,
        "updatetime": "2026-07-08T00:00:00Z",
    }
    doc = _dist_doc(entry)
    # a real build records when it was built: the copy date a hydrated store carries when it has no manifest date
    doc["built_at"] = "2026-10-20T12:00:00Z"
    manifest = _write_dist_json(tmp_path / "distribution.json", doc)
    return manifest, content, entry_hash


def test_a_hydrated_store_carries_the_entry_the_build_recorded(tmp_path):
    cfg = _cfg(tmp_path)
    manifest, content, entry_hash = _package(tmp_path, hash_matches=True)
    _snapshot(cfg, {"tcl_year": {"name": "tcl_zarr", "location": "s3://gnw/zarrs/tcl.v5.zarr",
                                 "hash": entry_hash, "updatetime": "2026-07-08T00:00:00Z"}})

    store = distribution.hydrate_from_distribution(cfg, str(manifest))[0]
    row = versions.selected_version(cfg, "tcl_year", sourceconfig.effective_source(cfg, "tcl_year"))
    assert row["origin"] == "adopted"
    assert row["entry_name"] == "tcl_zarr"
    assert row["updatetime"] == "2026-07-08T00:00:00Z"
    assert row["local_fingerprint"] == content, "the entry is recorded only against the extracted content's hash"

    line = _line(dataset_versions(cfg), "tcl_year")
    assert line["version_id"] == row["version_id"]
    assert line["date"] == "2026-07-08T00:00:00Z" and line["date_kind"] == "manifest_updatetime"
    assert line["currency_state"] == "current"
    assert str(store) == row["local_path"]


def test_a_hydrated_store_whose_content_does_not_match_is_never_claimed_as_current(tmp_path):
    cfg = _cfg(tmp_path)
    manifest, content, entry_hash = _package(tmp_path, hash_matches=False)
    # the manifest names a version this content is not (the shape of a local copy that is older than the manifest)
    _snapshot(cfg, {"tcl_year": {"name": "tcl_zarr", "location": "s3://gnw/zarrs/tcl.v5.zarr",
                                 "hash": entry_hash, "updatetime": "2026-07-08T00:00:00Z"}})

    distribution.hydrate_from_distribution(cfg, str(manifest))
    row = versions.selected_version(cfg, "tcl_year", sourceconfig.effective_source(cfg, "tcl_year"))
    assert row["entry_name"] is None and row["hash"] is None and row["updatetime"] is None
    assert row["local_fingerprint"] == content

    line = _line(dataset_versions(cfg), "tcl_year")
    assert line["currency_state"] == "no_manifest_match"
    assert line["currency_state"] != "current"
    # a distributed image never prints "date not recorded": the package's build date stands even without a WRI entry
    assert line["date"] == "2026-10-20T12:00:00Z" and line["date_kind"] == "copied"


# ── the four optional emissions-factor datasets are registry datasets too ─────────────────────────────────────
def _ef_cfg(tmp_path: Path):
    cfg = _cfg(tmp_path)
    _shipped_root(cfg)
    _store(Path(cfg.datasets.root) / "v5" / "emis_co2.zarr", chunk=b"co2-chunk")
    cfg.datasets.uris["emis_co2"] = "{root}/v5/emis_co2.zarr"
    return cfg


def test_a_manifest_entry_of_an_emissions_factor_key_becomes_an_upstream_version_with_its_data(tmp_path):
    cfg = _ef_cfg(tmp_path)
    cfg.datasets.upstream.entries["emis_co2"] = "emis_co2_zarr"
    entry = {"name": "emis_co2_zarr", "location": "s3://gnw/zarrs/emis.co2.v1.zarr", "hash": "ab" * 32,
             "updatetime": "2026-09-01T00:00:00Z"}
    _snapshot(cfg, {"emis_co2": entry})
    versions.record_manifest_entries(cfg, upstream.load_snapshot(cfg))
    row = next(r for r in versions.list_versions(cfg, "emis_co2") if r["origin"] == "upstream")
    assert (row["upstream_location"], row["hash"], row["updatetime"]) == (entry["location"], entry["hash"], entry["updatetime"])
    assert versions.list_versions(cfg, "emis_ch4") == []  # no entry name: nothing recorded


def test_a_configured_local_emissions_factor_store_is_registered_and_an_unconfigured_one_is_skipped(tmp_path):
    cfg = _ef_cfg(tmp_path)
    assert versions.ensure_configured_local_versions(cfg) == len(_DATASET_KEYS) + 1
    versions.wait_for_scans(timeout_s=30)
    assert versions.list_versions(cfg, "emis_co2")[0]["state"] == "ready"
    assert versions.list_versions(cfg, "emis_ch4") == []
