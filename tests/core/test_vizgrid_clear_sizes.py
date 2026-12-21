# SPDX-License-Identifier: Apache-2.0
"""Sizes of map data are never partial figures: inventory rows and freed bytes."""
from __future__ import annotations

from pathlib import Path

import pytest

from app.core import vizgrid

from tests.core.test_vizgrid_clear import (
    _cfg,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _refusing_rename,
    _scandir_raises,
    _seed_earlier_format,
    _stat_raises,
)

pytestmark = pytest.mark.register


def _seed_map_file(cfg, layer: str, edition: str, factor: int, name: str, payload: bytes) -> Path:
    """One ordinary file inside a store of the current contract, so a row has bytes to count."""
    store = vizgrid.store_dir(cfg, layer, edition, factor)
    store.mkdir(parents=True, exist_ok=True)
    path = store / name
    path.write_bytes(payload)
    return path


def test_inventory_row_unmeasured(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Every map inventory row states whether its walk measured it, and an unlistable directory is
    reported as its own `unlisted` row (no size is shown as final unless the walk completed).

    - a store row with a file whose `stat` raises PermissionError reads `size_complete` False;
    - a store row with an unlistable subfolder reads `size_complete` False;
    - a file whose `stat` raises FileNotFoundError leaves its row `size_complete` True and is NOT counted;
    - an unlistable directory outside any store yields ONE row, `status="unlisted"`, its `path`, `size_bytes`
      0 and `size_complete` False;
    - every row of an all-readable store reads `size_complete` True with the same `size_bytes` as before.
    """
    cfg = _cfg(tmp_path)
    base = vizgrid.root(cfg)
    readable = "a" * 16
    locked = "b" * 16
    vanished = "c" * 16
    hidden = "d" * 16

    # (a) an all-readable store: the two files it holds, counted, and complete.
    payload = b"chunk-bytes-0123456789"
    _seed_map_file(cfg, "tcl", readable, 1, "zarr.json", b'{"node_type":"array"}')
    _seed_map_file(cfg, "tcl", readable, 1, "0", payload)
    readable_bytes = len(b'{"node_type":"array"}') + len(payload)

    # (b) a store with a file whose stat is refused, (c) a store with a file that vanished, and
    # (d) a store with a subfolder that cannot be listed.
    _seed_map_file(cfg, "tcl", locked, 1, "zarr.json", b"locked-bytes")
    _seed_map_file(cfg, "tcl", locked, 1, "locked.bin", b"never counted")
    _seed_map_file(cfg, "tcl", vanished, 1, "zarr.json", b"kept")
    _seed_map_file(cfg, "tcl", vanished, 1, "gone.bin", b"vanished bytes")
    unlistable = base / f"v{vizgrid.VIZGRID_CONTRACT}" / "tcl" / hidden / "f1" / "unlistable"
    unlistable.mkdir(parents=True)
    _seed_map_file(cfg, "tcl", hidden, 1, "zarr.json", b"hidden")

    # An unrecognized file whose stat failed, and an unlistable directory OUTSIDE any store.
    notes = base / "notes"
    notes.mkdir(parents=True, exist_ok=True)
    (notes / "locked.bin").write_bytes(b"unrecognized and unreadable")
    (notes / "note.txt").write_bytes(b"note")
    (notes / "unlistable").mkdir()

    _stat_raises(monkeypatch, {"locked.bin": PermissionError, "gone.bin": FileNotFoundError})
    _scandir_raises(monkeypatch, "unlistable")

    rows = {str(row["path"]): row for row in vizgrid.inventory(cfg)}

    # (a) readable rows are unchanged AND complete.
    good = rows[f"v{vizgrid.VIZGRID_CONTRACT}/tcl/{readable}/f1"]
    assert good["status"] == "current"
    assert good["size_complete"] is True
    assert good["size_bytes"] == readable_bytes

    # (b) a refused `stat` makes the row incomplete; the bytes it could not read are not counted.
    bad = rows[f"v{vizgrid.VIZGRID_CONTRACT}/tcl/{locked}/f1"]
    assert bad["size_complete"] is False
    assert bad["size_bytes"] == len(b"locked-bytes")

    # (c) a vanished file leaves the row COMPLETE and is not counted.
    gone = rows[f"v{vizgrid.VIZGRID_CONTRACT}/tcl/{vanished}/f1"]
    assert gone["size_complete"] is True
    assert gone["size_bytes"] == len(b"kept")

    # (d) an unlistable subfolder makes the STORE row incomplete.
    hidden_row = rows[f"v{vizgrid.VIZGRID_CONTRACT}/tcl/{hidden}/f1"]
    assert hidden_row["size_complete"] is False

    # The unlistable directory outside any store is its OWN row, named, with the store's nulls.
    unlisted = [row for row in rows.values() if row["status"] == "unlisted"]
    assert len(unlisted) == 1, unlisted
    assert unlisted[0]["path"] == "notes/unlistable"
    assert unlisted[0]["size_bytes"] == 0
    assert unlisted[0]["size_complete"] is False
    assert unlisted[0]["contract"] is None and unlisted[0]["layer"] is None
    assert unlisted[0]["edition"] is None and unlisted[0]["factor"] is None
    assert unlisted[0]["chunk_files"] == 0

    # An unrecognized file whose `stat` failed is incomplete too; its readable neighbour is not.
    assert rows["notes/locked.bin"]["status"] == "unrecognized"
    assert rows["notes/locked.bin"]["size_complete"] is False
    assert rows["notes/locked.bin"]["size_bytes"] == 0
    assert rows["notes/note.txt"]["size_complete"] is True
    assert rows["notes/note.txt"]["size_bytes"] == len(b"note")

    # The counted int keeps its name and type; completeness rides BESIDE it.
    counted, complete = vizgrid._store_usage(cfg)
    assert counted == vizgrid._store_usage_bytes(cfg)
    assert isinstance(vizgrid._store_usage_bytes(cfg), int)
    assert complete is False
    assert counted == sum(int(row["size_bytes"]) for row in rows.values())


def test_freed_null_when_a_walk_is_incomplete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A freed figure is never the difference of two partial measurements.

    - `cleared` carries `freed_bytes` None when a measurement was incomplete;
    - the same clear with the rename refused (`clear_failed`) carries None and its `files_removed`;
    - with every file readable, both give the number exactly as before.
    """
    edition = "e" * 16

    # (a) an unreadable file in the CURRENT store, which this clear does not remove: the before AND the
    # after walk are incomplete, so neither a cleared nor a failed answer may state a figure.
    cfg = _cfg(tmp_path / "incomplete")
    _seed_map_file(cfg, "tcl", edition, 1, "locked.bin", b"unreadable")
    _seed_earlier_format(cfg)
    _stat_raises(monkeypatch, {"locked.bin": PermissionError})

    cleared_result = vizgrid.clear_earlier_format(cfg)
    assert cleared_result.outcome == "cleared"
    assert cleared_result.files_removed == 1
    assert cleared_result.freed_bytes is None, "a partial measurement was reported as a figure"

    # The SAME clear, with the rename refused: `clear_failed`, its files_removed, and still no figure.
    cfg_refused = _cfg(tmp_path / "incomplete-refused")
    _seed_map_file(cfg_refused, "tcl", edition, 1, "locked.bin", b"unreadable")
    earlier_refused = _seed_earlier_format(cfg_refused)
    _stat_raises(monkeypatch, {"locked.bin": PermissionError})
    with _refusing_rename(monkeypatch):
        failed_result = vizgrid.clear_earlier_format(cfg_refused)
    assert failed_result.outcome == "clear_failed"
    assert failed_result.freed_bytes is None
    assert failed_result.files_removed == 0
    assert earlier_refused.exists(), "a refused rename must leave the store intact"

    # (b) every file readable: both answers give the number exactly as before the change.
    cfg_ok = _cfg(tmp_path / "readable")
    _seed_map_file(cfg_ok, "tcl", edition, 1, "zarr.json", b"current")
    _seed_earlier_format(cfg_ok)
    before = vizgrid._store_usage_bytes(cfg_ok)
    earlier_size = sum(
        int(row["size_bytes"])
        for row in vizgrid.inventory(cfg_ok)
        if row["status"] == "earlier_format"
    )
    assert earlier_size == 1000

    ok_result = vizgrid.clear_earlier_format(cfg_ok)
    assert ok_result.outcome == "cleared"
    assert ok_result.freed_bytes == earlier_size
    assert before == vizgrid._store_usage_bytes(cfg_ok) + earlier_size

    cfg_ok_refused = _cfg(tmp_path / "readable-refused")
    _seed_map_file(cfg_ok_refused, "tcl", edition, 1, "zarr.json", b"current")
    _seed_earlier_format(cfg_ok_refused)
    with _refusing_rename(monkeypatch):
        refused_ok = vizgrid.clear_earlier_format(cfg_ok_refused)
    assert refused_ok.outcome == "clear_failed"
    assert refused_ok.freed_bytes == 0, "a readable refusal still states its number (0), never None"
    assert refused_ok.files_removed == 0
