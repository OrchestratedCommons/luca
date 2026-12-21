# SPDX-License-Identifier: Apache-2.0
"""Inventory and delete of local copies, the no-credential check, and complete-or-flagged size measurement."""
from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

import numpy as np
import pytest

from app.core import zarr_store
from tests.zarr_store_support import BUCKET, KEY, make_cfg, make_source, make_store, read_band, s3_options, walk_reporting_a_listing_error, write_zarr

from tests.core.test_zarr_store import (
    GIB,
    _clean_store_state,  # noqa: F401 - autouse fixture
    _shared_dir,
)

pytestmark = pytest.mark.register


def test_inventory_kinds(tmp_path, monkeypatch):
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    shared_dir = make_store(root, KEY, "ident-1", size_bytes=321, version_date="2026-03-01")
    dl_root = tmp_path / "downloads"
    dl_root.mkdir()
    dl_dir = dl_root / "dl1"
    dl_dir.mkdir()
    (dl_dir / "chunk").write_bytes(b"z" * 10)
    manual_dir = tmp_path / "manual1"
    manual_dir.mkdir()
    (manual_dir / "chunk").write_bytes(b"z" * 11)
    rows = [
        {"version_id": "ver-dl", "cfg_key": KEY, "origin": "downloaded", "local_path": str(dl_dir),
         "copied_at": "2026-04-01T00:00:00+00:00", "size": 10},
        {"version_id": "ver-man", "cfg_key": KEY, "origin": "user_designated", "local_path": str(manual_dir),
         "copied_at": "2026-04-02T00:00:00+00:00", "size": 11},
    ]
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: rows)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root,
                   download_roots=[dl_root])

    entries = zarr_store.inventory(cfg)
    kinds = {e["kind"] for e in entries}
    assert kinds == {"shared", "download", "manual"}
    keys = {"id", "dataset", "kind", "version_date", "date_source", "size_bytes", "current", "in_use",
            "deletable", "refusal", "path"}
    for entry in entries:
        assert keys <= set(entry)
    shared = next(e for e in entries if e["kind"] == "shared")
    assert shared["size_bytes"] == 321 and shared["current"] is True
    manual = next(e for e in entries if e["kind"] == "manual")
    assert manual["refusal"] == "outside_app_roots"
    assert str(shared_dir) == shared["path"]


def test_delete_deleted(tmp_path, monkeypatch):
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    make_store(root, KEY, "ident-1")
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root)

    out = zarr_store.delete(cfg, [f"shared:{KEY}:ident-1"])
    assert out == {"deleted": [f"shared:{KEY}:ident-1"], "refused": {}}
    assert not (root / KEY / "ident-1").exists()


def test_delete_in_use(tmp_path, monkeypatch):
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    store_dir = make_store(root, KEY, "ident-1")
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root)
    zarr_store._acquire_lease(cfg, store_dir)

    out = zarr_store.delete(cfg, [f"shared:{KEY}:ident-1"])
    assert out["deleted"] == []
    assert out["refused"] == {f"shared:{KEY}:ident-1": "in_use"}
    assert store_dir.exists()


def test_delete_in_use_edition(tmp_path, monkeypatch):
    """A download copy and a manual edition a running job has opened both refuse deletion with `in_use`
    and are left on disk (the lease is taken by `open_dataset`, not only by the shared-store path)."""
    dl_dir = tmp_path / "dl1"
    write_zarr(dl_dir, np.ones((2, 2), dtype=np.float32))
    man_dir = tmp_path / "manual1"
    write_zarr(man_dir, np.ones((3, 3), dtype=np.float32))
    rows = [
        {"version_id": "ver-dl", "cfg_key": KEY, "origin": "downloaded", "local_path": str(dl_dir),
         "copied_at": "2026-01-01T00:00:00+00:00", "size": 4},
        {"version_id": "ver-man", "cfg_key": KEY, "origin": "user_designated", "local_path": str(man_dir),
         "copied_at": "2026-01-02T00:00:00+00:00", "size": 4},
    ]
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: rows)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), local_sources={KEY: dl_dir}, storage_options={},
                   download_roots=[tmp_path])

    from app.core import s3meter

    dl_id, man_id = f"edition:{KEY}:ver-dl", f"edition:{KEY}:ver-man"
    with s3meter.metering("list-1", "analysis"):
        # The job opens the download copy, then the manual edition, then the user selects another version.
        zarr_store.open_dataset(cfg, KEY)
        cfg.datasets.sources[KEY].location = str(man_dir)
        zarr_store.open_dataset(cfg, KEY)
        cfg.datasets.sources[KEY].location = str(tmp_path / "other-version")
        out = zarr_store.delete(cfg, [dl_id, man_id])

    assert out == {"deleted": [], "refused": {dl_id: "in_use", man_id: "in_use"}}
    assert dl_dir.exists() and man_dir.exists(), "a running job's edition is never removed mid-read"


def test_delete_selected_source(tmp_path, monkeypatch):
    local = tmp_path / "local.zarr"
    write_zarr(local, np.ones((2, 2), dtype=np.float32))
    rows = [{"version_id": "ver-1", "cfg_key": KEY, "origin": "downloaded", "local_path": str(local),
             "copied_at": "2026-01-01T00:00:00+00:00", "size": 4}]
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: rows)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), local_sources={KEY: local}, storage_options={},
                   download_roots=[tmp_path])

    entry_id = f"edition:{KEY}:ver-1"
    out = zarr_store.delete(cfg, [entry_id])
    assert out["refused"] == {entry_id: "selected_source"}
    assert local.exists(), "the copy a dataset currently reads is never removed"


def test_delete_outside_app_roots(tmp_path, monkeypatch):
    manual = tmp_path / "manual1"
    manual.mkdir()
    (manual / "chunk").write_bytes(b"z")
    rows = [{"version_id": "ver-man", "cfg_key": KEY, "origin": "user_designated", "local_path": str(manual),
             "copied_at": "2026-01-01T00:00:00+00:00", "size": 1}]
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: rows)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, download_roots=[tmp_path / "downloads"])

    entry_id = f"edition:{KEY}:ver-man"
    out = zarr_store.delete(cfg, [entry_id])
    assert out["refused"] == {entry_id: "outside_app_roots"}
    assert manual.exists(), "a manual edition outside app roots is never removed from disk"


def test_delete_unknown_id(tmp_path):
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={})
    out = zarr_store.delete(cfg, ["shared:nope:nope"])
    assert out == {"deleted": [], "refused": {"shared:nope:nope": "unknown_id"}}


def test_delete_failed(tmp_path, monkeypatch):
    """An OSError removing an EXISTING id is reported as `delete_failed` (never `unknown_id`), and the
    shared store it could not fully remove is marked stale, so a later read returns source bytes only."""
    srv, _src = make_source(tmp_path)
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    cfg = make_cfg(tmp_path, srv)
    read_band(cfg)  # fill the shared store
    store_dir = _shared_dir(cfg)
    meta_path = store_dir.parent / f"{store_dir.name}.meta.json"
    entry_id = f"shared:{KEY}:ident-1"

    real_rmtree = shutil.rmtree
    fail = {"on": True}

    def _rmtree(path, *args, **kwargs):
        if fail["on"] and Path(path) == store_dir:
            raise OSError("simulated file lock")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(zarr_store.shutil, "rmtree", _rmtree)

    out = zarr_store.delete(cfg, [entry_id])
    assert out["deleted"] == []
    assert out["refused"] == {entry_id: "delete_failed"}, "a failed removal is named for what happened"
    assert store_dir.exists()
    assert json.loads(meta_path.read_text(encoding="utf-8")).get("stale") is True

    # The store that could not be fully removed is never served: the read bypasses it (no HIT) and returns the
    # source bytes.
    zarr_store.reset_outcomes()
    values = read_band(cfg)
    assert zarr_store.HIT not in zarr_store.recent_outcomes(), "a store marked stale is never served"
    np.testing.assert_array_equal(values, np.arange(16, dtype=np.float32).reshape(4, 4))


def test_delete_edition_drops_registry_row(tmp_path, monkeypatch):
    """A successful delete of a download/manual edition also drops its registry row, so the inventory no
    longer lists a path that no longer exists."""
    dl_dir = tmp_path / "downloads" / "dl1"
    write_zarr(dl_dir, np.ones((2, 2), dtype=np.float32))
    rows = [{"version_id": "ver-dl", "cfg_key": KEY, "origin": "downloaded", "local_path": str(dl_dir),
             "copied_at": "2026-01-01T00:00:00+00:00", "size": 4}]
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: list(rows))
    removed: list[str] = []

    def _remove(cfg, version_id):
        removed.append(version_id)
        rows[:] = [r for r in rows if r["version_id"] != version_id]

    monkeypatch.setattr("app.core.versions.remove_version", _remove)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={},
                   download_roots=[tmp_path / "downloads"])

    entry_id = f"edition:{KEY}:ver-dl"
    assert any(e["id"] == entry_id for e in zarr_store.inventory(cfg))

    out = zarr_store.delete(cfg, [entry_id])
    assert out == {"deleted": [entry_id], "refused": {}}
    assert not dl_dir.exists(), "the copy is removed"
    assert removed == ["ver-dl"], "the registry row is dropped with the copy"
    assert not any(e["id"] == entry_id for e in zarr_store.inventory(cfg))


def test_delete_pixel_area(tmp_path, monkeypatch):
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    make_store(root, KEY, "ident-1")
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root)

    out = zarr_store.delete(cfg, [f"shared:{KEY}:ident-1"])
    assert out["deleted"] == [f"shared:{KEY}:ident-1"]
    assert not (root / KEY / "ident-1").exists()


def test_no_credential_on_disk(tmp_path):
    srv, _src = make_source(tmp_path)
    synthetic_key = "synthetic-aws-key-fixture"
    synthetic_secret = "synthetic-aws-secret-fixture"
    cfg = make_cfg(tmp_path, srv, storage_options=s3_options(srv.endpoint_url, key=synthetic_key,
                                                            secret=synthetic_secret))
    read_band(cfg)

    root = Path(cfg.datasets.zarr_store.root)
    files = [p for p in root.rglob("*") if p.is_file()]

    def _contains_credential(paths) -> bool:
        for path in paths:
            blob = path.read_bytes()
            if synthetic_key.encode() in blob or synthetic_secret.encode() in blob:
                return True
        return False

    assert files, "the cold run must have written something to the store"
    assert not _contains_credential(files), "no file under the store root may contain the credential"

    # Positive control: the check must FAIL when the string really is on disk.
    marker = files[0]
    marker.write_bytes(marker.read_bytes() + synthetic_key.encode())
    assert _contains_credential(files)


def test_inventory_unmeasured_when_a_folder_cannot_be_listed(tmp_path, monkeypatch):
    """A walk that cannot list a folder reports the copy as NOT fully measured, for a shared store and
    for a walked edition alike. The failure is simulated through `os.walk`'s own `onerror` contract, so the test
    never depends on host permissions. The bytes the walk did count still ride on the entry."""
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    store = make_store(root, KEY, "ident-1", size_bytes=100, version_date="2026-03-01")
    blocked = store / "unlistable"
    blocked.mkdir()
    (blocked / "chunk.bin").write_bytes(b"x" * 25)

    downloads = tmp_path / "downloads"
    edition_dir = downloads / "copy"
    edition_dir.mkdir(parents=True)
    (edition_dir / "chunk.bin").write_bytes(b"y" * 40)
    edition_blocked = edition_dir / "unlistable"
    edition_blocked.mkdir()
    (edition_blocked / "chunk.bin").write_bytes(b"z" * 7)

    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root,
                   download_roots=[downloads])
    monkeypatch.setattr("app.core.versions.list_versions", lambda cfg, cfg_key: [
        {"version_id": "ver-1", "cfg_key": cfg_key, "origin": "downloaded", "local_path": str(edition_dir),
         "copied_at": "2025-01-15T00:00:00+00:00", "size": 0},
    ])

    # positive control: the SAME folders, walked with no simulated failure, are fully measured
    complete = {e["id"]: e for e in zarr_store.inventory(cfg)}
    assert complete[f"shared:{KEY}:ident-1"]["size_complete"] is True
    assert complete[f"shared:{KEY}:ident-1"]["size_bytes"] == 100 + 25
    assert complete[f"edition:{KEY}:ver-1"]["size_complete"] is True
    assert complete[f"edition:{KEY}:ver-1"]["size_bytes"] == 40 + 7

    with monkeypatch.context() as m:
        m.setattr(os, "walk", walk_reporting_a_listing_error(blocked, edition_blocked))
        entries = {e["id"]: e for e in zarr_store.inventory(cfg)}

    shared = entries[f"shared:{KEY}:ident-1"]
    assert shared["size_complete"] is False
    assert shared["size_bytes"] == 100, "the bytes the walk DID count still ride on the entry"
    edition = entries[f"edition:{KEY}:ver-1"]
    assert edition["size_complete"] is False
    assert edition["size_bytes"] == 40, "the unlistable folder's bytes are not counted"


def test_stat_error_unmeasured_vanished_file_not(tmp_path, monkeypatch):
    """An unreadable file makes the walk incomplete; a file that VANISHED between the listing and the
    `stat` does not (it is gone, not unread)."""
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    store = make_store(root, KEY, "ident-1", size_bytes=100, version_date="2026-03-01")
    (store / "ok.bin").write_bytes(b"a" * 11)
    denied = store / "denied.bin"
    denied.write_bytes(b"b" * 13)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root)
    entry_id = f"shared:{KEY}:ident-1"

    real_stat = Path.stat

    def denied_stat(self, *args, **kwargs):
        if str(self) == str(denied):
            raise PermissionError(13, "simulated unreadable file", str(self))
        return real_stat(self, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(Path, "stat", denied_stat)
        entry = next(e for e in zarr_store.inventory(cfg) if e["id"] == entry_id)
    assert entry["size_complete"] is False
    assert entry["size_bytes"] == 100 + 11, "the unreadable file is not counted"

    # a file that vanished between the listing and the stat: the walk reports it, the disk no longer has it
    vanished = store / "vanished.bin"
    vanished.write_bytes(b"v" * 17)
    vanished.unlink()
    real_walk = os.walk

    def walk_with_a_vanished_file(top, topdown=True, onerror=None, followlinks=False):
        for dirpath, dirs, files in real_walk(top, topdown=topdown, onerror=onerror, followlinks=followlinks):
            yield dirpath, dirs, files + (["vanished.bin"] if Path(dirpath) == store else [])

    with monkeypatch.context() as m:
        m.setattr(os, "walk", walk_with_a_vanished_file)
        entry = next(e for e in zarr_store.inventory(cfg) if e["id"] == entry_id)
    assert entry["size_complete"] is True, "a vanished file is gone, not unread"
    assert entry["size_bytes"] == 100 + 11 + 13, "the vanished file's bytes are excluded"


def test_absent_marker_folder_is_not_a_row(tmp_path, monkeypatch):
    """The `<identity>.absent` marker folder is not a second shared row: its bytes count toward its own
    store, and eviction removes it WITH its store, never alone."""
    monkeypatch.setattr("app.core.cache_identity.source_identity", lambda cfg, key: "ident-1")
    root = tmp_path / "zstore"
    store = make_store(root, "int_dist", "ident-1", size_bytes=1000, version_date="2026-03-01")
    marker = store.parent / "ident-1.absent"
    marker.mkdir()
    (marker / "missing.json").write_bytes(b"m" * 500)
    cfg = make_cfg(tmp_path, srv=None, keys=(KEY,), storage_options={}, root=root, max_gb=2000 / GIB)

    entries = [e for e in zarr_store.inventory(cfg) if e["dataset"] == "int_dist"]
    assert len(entries) == 1, entries
    assert entries[0]["id"] == "shared:int_dist:ident-1"
    assert entries[0]["size_bytes"] == 1500, "the marker's bytes count toward its own store"
    assert entries[0]["size_complete"] is True

    # a cap the store fits: nothing is deleted, the marker folder included
    zarr_store.enforce(cfg)
    assert store.exists() and marker.exists()

    # a cap that marker-plus-store exceeds but ONE eviction of the store satisfies: the store goes, and the
    # marker folder goes WITH it. Were the dateless marker row to sort first it would be evicted by itself,
    # leaving the store behind - which is what this assertion catches.
    cfg.datasets.zarr_store.max_gb = 1000 / GIB
    zarr_store.enforce(cfg)
    assert not store.exists(), "the store is evicted under this cap"
    assert not marker.exists(), "the marker folder is removed WITH its store, never alone"


def test_dates_never_use_created_at(tmp_path):
    """A copy whose registry row has only `created_at` (a designated folder) is never dated by the day the
    row happened to be created — neither in the inventory's edition entry nor in a store sidecar finalized while that
    row is the version the dataset reads."""
    from app.config import DatasetSourceS3
    from app.core import sourceconfig, versions

    srv, _src = make_source(tmp_path)
    dl_root = tmp_path / "downloads"
    dl_dir = dl_root / "k3-copy.zarr"
    write_zarr(dl_dir, np.arange(16, dtype=np.float32).reshape(4, 4))
    cfg = make_cfg(tmp_path, srv, local_sources={KEY: dl_dir.resolve()}, download_roots=[dl_root])
    cfg.output.duckdb_path = str(tmp_path / "results.duckdb")

    row = versions.designate(cfg, KEY, str(dl_dir))  # `copied_at` None, no `updatetime`, only `created_at`
    assert row["updatetime"] is None and row["copied_at"] is None and row["created_at"]

    # (a) the inventory's edition entry for that row carries no date at all
    edition = next(e for e in zarr_store.inventory(cfg) if e["id"] == f"edition:{KEY}:{row['version_id']}")
    assert edition["version_date"] is None and edition["date_source"] == "unknown"

    # (b) a store finalized while that row is the selected version: no `version_date`, `date_source` `first_cached`
    selected = versions.selected_version(cfg, KEY, sourceconfig.effective_source(cfg, KEY))
    assert selected is not None and selected["version_id"] == row["version_id"], "the row must be the selected version"
    remote = sourceconfig.form_source(KEY, DatasetSourceS3(
        source_kind="s3", location=f"s3://{BUCKET}/{KEY}.zarr", requester_pays=True))
    read = zarr_store.open_dataset(cfg, KEY, source=remote)
    np.testing.assert_array_equal(np.asarray(read.band_data.values), np.arange(16, dtype=np.float32).reshape(4, 4))

    store_dir = _shared_dir(cfg)
    sidecar = json.loads((store_dir.parent / f"{store_dir.name}.meta.json").read_text(encoding="utf-8"))
    assert sidecar["date_source"] == "first_cached" and "version_date" not in sidecar
