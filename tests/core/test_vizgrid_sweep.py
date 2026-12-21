# SPDX-License-Identifier: Apache-2.0

"""The sweep never removes data, and the inventory lists every store.

A store under another contract version, an unrecognized entry and a lock file must all survive the
sweep byte-identically; only unpublished writes (`*.tmp`) and Clear-made trash are removed.
"""
from __future__ import annotations

import hashlib
from pathlib import Path

from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import vizgrid

EDITION_A = "a" * 16
EDITION_B = "b" * 16


def _cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}, cache_dir=str(tmp_path / "cache")),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(),
    )


def _seed_store(root: Path, layer: str, edition: str, factor: int, *, contract: int) -> Path:
    store = root / f"v{contract}" / layer / edition / f"f{factor}"
    (store / "c" / "0").mkdir(parents=True, exist_ok=True)
    (store / "zarr.json").write_bytes(b'{"node_type":"array"}')
    (store / "c" / "0" / "0").write_bytes(b"chunk-bytes-0123456789")
    return store


def _digest(root: Path) -> dict[str, str]:
    """Every file under `root` except unpublished writes (`*.tmp`), by relative path."""
    out: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.name.endswith(".tmp"):
            continue
        out[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def test_sweep_keeps_stores(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    cache = tmp_path / "cache"
    root = cache / "vizgrid"

    current = _seed_store(root, "tcl", EDITION_A, 1, contract=1)
    older = _seed_store(root, "jrc", EDITION_B, 8, contract=0)
    notes = root / "notes" / "x"
    notes.parent.mkdir(parents=True, exist_ok=True)
    notes.write_bytes(b"unrecognized note")
    locks = root / "v1" / "tcl" / EDITION_A / ".locks" / "f1"
    locks.mkdir(parents=True, exist_ok=True)
    (locks / "195_0.lock").write_bytes(b"")
    tmp_one = current / "c" / "0" / "0.tmp"
    tmp_one.write_bytes(b"half a write")
    tmp_two = older / "zarr.json.tmp"
    tmp_two.write_bytes(b"half a write")
    trash = cache / "vizgrid.trash-8f2a"
    trash.mkdir(parents=True)
    (trash / "dead").write_bytes(b"cleared data")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep").write_bytes(b"must survive")
    link = cache / "vizgrid.trash-link"
    link.symlink_to(outside)

    before = _digest(root)
    counts = vizgrid.sweep(cfg)
    assert counts == {"tmp_removed": 2, "trash_removed": 2}

    assert not tmp_one.exists() and not tmp_two.exists()
    assert not trash.exists()
    assert not link.exists()
    assert (outside / "keep").read_bytes() == b"must survive"
    assert _digest(root) == before

    rows = vizgrid.inventory(cfg)
    by_path = {row["path"]: row for row in rows}
    cur = by_path[str(current.relative_to(root))]
    assert cur["contract"] == 1
    assert cur["layer"] == "tcl"
    assert cur["edition"] == EDITION_A
    assert cur["factor"] == 1
    assert cur["status"] == "current"
    assert cur["chunk_files"] == 1
    assert cur["size_bytes"] == len(b'{"node_type":"array"}') + len(b"chunk-bytes-0123456789")

    old = by_path[str(older.relative_to(root))]
    assert old["contract"] == 0
    assert old["status"] == "earlier_format"
    assert old["layer"] == "jrc" and old["factor"] == 8

    note = by_path["notes/x"]
    assert note["status"] == "unrecognized"
    assert note["contract"] is None and note["layer"] is None
    assert note["edition"] is None and note["factor"] is None
    assert note["chunk_files"] == 0
    assert note["size_bytes"] == len(b"unrecognized note")

    # The inventory lists no lock or tmp file as a store, and creates nothing.
    assert all(not row["path"].endswith(".lock") for row in rows)
    assert all(not row["path"].endswith(".tmp") for row in rows)

    # With no `vizgrid/` the inventory returns [] and creates nothing.
    empty = _cfg(tmp_path / "other")
    assert vizgrid.inventory(empty) == []
    assert not (tmp_path / "other" / "cache" / "vizgrid").exists()

    # The sweep with no root is a no-op and creates nothing.
    assert vizgrid.sweep(empty) == {"tmp_removed": 0, "trash_removed": 0}
    assert not (tmp_path / "other" / "cache" / "vizgrid").exists()
