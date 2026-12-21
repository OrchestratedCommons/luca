# SPDX-License-Identifier: Apache-2.0
"""Epoch restart under a real clear, the app-wide clear, and the earlier-format and damaged-file clears."""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

import numpy as np
import pytest

from app.core import viz_status, viz_worker, vizgrid, vizgrid_publish
from app.results.viz_status_vocab import IDLE_CLEARED

from tests.core.test_vizgrid_clear import (
    LIST_X,
    LIST_Y,
    L_COLS,
    L_ROWS,
    NAMES,
    SNAP,
    TCL_KEY,
    _ac7_seed,
    _band_source,
    _cfg,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _coarse_chunk,
    _connect,
    _geom_cells,
    _inject,
    _pin,
    _row,
    _seed_db,
    _seed_status,
    _seed_tiers,
    _snapshot_tree,
    _store_snapshot,
    _tcl_native_chunk,
    _wire,
)

pytestmark = pytest.mark.register


def _ac5_seed(base: Path, monkeypatch: pytest.MonkeyPatch):
    """L (Location 1) and M (Location 2), one List, one edition, disjoint footprints in different native
    chunks (L = f64 [0,8)^2, M = f64 [8,16)x[0,8))."""
    cfg = _cfg(base)
    _inject(monkeypatch, {TCL_KEY: _band_source(2 * L_ROWS * SNAP, L_COLS * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [
                    (1, _geom_cells(0, 8, 0, 8)),
                    (2, _geom_cells(8, 16, 0, 8)),
                ],
                "dataset_version": _pin(cfg, tcl=edition),
            }
        ],
    )
    return cfg, db, edition


def _clear_in_thread(cfg, db: str, targets, **kwargs):
    """Run a clear on its OWN connection from a hook, as a live pass would meet it."""
    con = _connect(db)
    try:
        return vizgrid.clear_locations(cfg, con, targets, **kwargs)
    finally:
        con.close()


def test_drain_restarts_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac5_seed(tmp_path, monkeypatch)
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    _seed_status(db, LIST_X, 2, viz_status.REQUESTED)

    real_ensure = vizgrid.ensure_native
    fired = {"done": False, "result": None}
    calls: list[str] = []

    def hooked_ensure(cfg_, layer, edition_, win, **kwargs):
        calls.append(layer)
        result = real_ensure(cfg_, layer, edition_, win, **kwargs)
        if layer == "tcl" and not fired["done"]:
            fired["done"] = True
            fired["result"] = _clear_in_thread(cfg, db, [(LIST_X, 1)])
        return result

    monkeypatch.setattr(vizgrid, "ensure_native", hooked_ensure)

    passes: list[tuple] = []
    real_pass = vizgrid.run_layer_pass

    def hooked_pass(cfg_, layer, edition_, win, factors, **kwargs):
        result = real_pass(cfg_, layer, edition_, win, factors, **kwargs)
        passes.append((layer, result.restarts, result.outcome))
        return result

    monkeypatch.setattr(vizgrid, "run_layer_pass", hooked_pass)

    drain = viz_worker.drain_one(cfg, LIST_X, 2)

    assert fired["result"].outcome == "cleared"
    assert drain.terminal == viz_status.COMPLETE
    assert ("tcl", 1, "stored") in passes, passes
    assert calls.count("tcl") == 2, "M's pass did not restart exactly once"
    assert _row(db, LIST_X, 2)["status"] == viz_status.COMPLETE
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_cells(8, 16, 0, 8)).outcome == "ready"
    assert _row(db, LIST_X, 1)["status"] == viz_status.IDLE


def test_job_pass_no_pre_clear_write(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac5_seed(tmp_path, monkeypatch)
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    stale = vizgrid.current_epoch("tcl", edition)

    writes: list[tuple] = []
    real_publish = vizgrid._publish_chunk_file

    def publish(store, R, C, chunk, layer):
        writes.append((vizgrid.current_epoch(layer, edition), layer, int(R), int(C)))
        return real_publish(store, R, C, chunk, layer)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)

    real_ensure = vizgrid.ensure_native
    state = {"done": False, "at": None, "result": None}

    def hooked_ensure(cfg_, layer, edition_, win, **kwargs):
        result = real_ensure(cfg_, layer, edition_, win, **kwargs)
        if layer == "tcl" and not state["done"]:
            state["done"] = True
            state["at"] = len(writes)
            state["result"] = _clear_in_thread(cfg, db, [(LIST_X, 1)])
        return result

    monkeypatch.setattr(vizgrid, "ensure_native", hooked_ensure)

    layer_pass = vizgrid.run_layer_pass(
        cfg, "tcl", edition, vizgrid.footprint(_geom_cells(0, 8, 0, 8)), (1, 8, 16, 64), keep={}
    )

    assert state["result"].outcome == "cleared"
    assert layer_pass.restarts == 1
    assert vizgrid.current_epoch("tcl", edition) != stale
    tail = writes[state["at"] :]
    assert tail, "the fresh pass stored nothing"
    assert not any(epoch == stale for epoch, _layer, _r, _c in tail), (
        "a chunk was published between the epoch bump and the restart"
    )
    l_row = _row(db, LIST_X, 1)
    assert l_row["status"] == viz_status.IDLE and l_row["failure_reason"] == IDLE_CLEARED


def test_own_drain_stops(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac5_seed(tmp_path, monkeypatch)
    _seed_status(db, LIST_X, 1, viz_status.REQUESTED)

    real_ensure = vizgrid.ensure_native
    layers: list[str] = []
    fired = {"done": False, "result": None}

    def hooked_ensure(cfg_, layer, edition_, win, **kwargs):
        layers.append(layer)
        result = real_ensure(cfg_, layer, edition_, win, **kwargs)
        if layer == "tcl" and not fired["done"]:
            fired["done"] = True
            fired["result"] = _clear_in_thread(cfg, db, [(LIST_X, 1)])
        return result

    monkeypatch.setattr(vizgrid, "ensure_native", hooked_ensure)

    drain = viz_worker.drain_one(cfg, LIST_X, 1)

    assert fired["result"].outcome == "cleared"
    assert drain.terminal != viz_status.COMPLETE
    assert layers == ["tcl"], "the drain went on to a later layer after its own row was cleared"
    row = _row(db, LIST_X, 1)
    assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_CLEARED


def _ac6_seed(base: Path, monkeypatch: pytest.MonkeyPatch, *, statuses=None, seed_store=True):
    """Two Lists, three Locations, and (unless `seed_store` is False) a store over f64 cells [0,16)^2."""
    cfg = _cfg(base)
    _inject(monkeypatch, {TCL_KEY: _band_source(16 * SNAP, 16 * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [
                    (1, _geom_cells(0, 8, 0, 8)),
                    (2, _geom_cells(8, 16, 0, 8)),
                ],
                "dataset_version": _pin(cfg, tcl=edition),
            },
            {
                "list_id": LIST_Y,
                "name": NAMES[LIST_Y],
                "locations": [(3, _geom_cells(0, 8, 8, 16))],
                "dataset_version": _pin(cfg, tcl=edition),
            },
        ],
    )
    if seed_store:
        _seed_tiers(cfg, "tcl", edition, _geom_cells(0, 16, 0, 16))
    for list_id, loc_id, status in (
        statuses
        or (
            (LIST_X, 1, viz_status.COMPLETE),
            (LIST_Y, 3, viz_status.COMPLETE),
            (LIST_X, 2, viz_status.PROCESSING),
        )
    ):
        _seed_status(db, list_id, loc_id, status)
    return cfg, db, edition


def _clear_all(cfg, db: str):
    con = _connect(db)
    try:
        return vizgrid.clear_all(cfg, con)
    finally:
        con.close()


def test_clear_all(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac6_seed(tmp_path, monkeypatch)
    usage_before = vizgrid._store_usage_bytes(cfg)
    assert usage_before > 0

    events: list[tuple] = []
    real_bump = vizgrid._bump_epoch
    real_idle = viz_status.mark_idle
    real_requeue = viz_status.requeue
    real_rename = os.rename
    real_rmtree = shutil.rmtree

    def bump(layer, ed):
        events.append(("bump", layer, ed))
        return real_bump(layer, ed)

    def idle(con, list_id, location_id, **kwargs):
        events.append(("row_move", str(list_id), int(location_id)))
        return real_idle(con, list_id, location_id, **kwargs)

    def requeue(con, list_id, location_id, **kwargs):
        events.append(("requeue", str(list_id), int(location_id)))
        return real_requeue(con, list_id, location_id, **kwargs)

    def rename(src, dst, *args, **kwargs):
        events.append(("rename", str(src), str(dst)))
        return real_rename(src, dst, *args, **kwargs)

    def rmtree(path, *args, **kwargs):
        events.append(("rmtree", str(path)))
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(vizgrid_publish, "_bump_epoch", bump)
    monkeypatch.setattr(viz_status, "mark_idle", idle)
    monkeypatch.setattr(viz_status, "requeue", requeue)
    monkeypatch.setattr(os, "rename", rename)
    monkeypatch.setattr(shutil, "rmtree", rmtree)

    result = _clear_all(cfg, db)

    assert result.outcome == "cleared"
    assert result.freed_bytes == usage_before
    assert result.rows_cleared == 2
    names = [event[0] for event in events]
    bumps = [i for i, name in enumerate(names) if name == "bump"]
    moves = [i for i, name in enumerate(names) if name == "row_move"]
    requeues = [i for i, name in enumerate(names) if name == "requeue"]
    renames = [i for i, name in enumerate(names) if name == "rename"]
    rmtrees = [i for i, name in enumerate(names) if name == "rmtree"]
    assert bumps and moves and requeues and rmtrees and len(renames) == 1
    # Every Complete row moves Idle `cleared` FIRST; then the epoch bumps; then the in-barrier row move
    # (the Processing row goes back to Requested); then ONE rename; then the delete.
    assert max(moves) < min(bumps), "a row move followed an epoch bump"
    assert max(bumps) < min(requeues), "the in-barrier row move did not follow the epoch bumps"
    assert max(requeues) < min(renames)
    assert min(renames) < min(rmtrees)
    src, dst = events[renames[0]][1], events[renames[0]][2]
    assert Path(src) == vizgrid.root(cfg)
    assert Path(dst).parent == Path(cfg.datasets.cache_dir)
    assert re.fullmatch(r"vizgrid\.trash-[0-9a-f]{32}", Path(dst).name), dst
    assert not vizgrid.root(cfg).exists()
    assert not Path(dst).exists()
    assert not list(Path(cfg.datasets.cache_dir).glob("vizgrid.trash-*"))
    assert _row(db, LIST_X, 2)["status"] == viz_status.REQUESTED
    for list_id, loc_id in ((LIST_X, 1), (LIST_Y, 3)):
        row = _row(db, list_id, loc_id)
        assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_CLEARED


def test_rename_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac6_seed(tmp_path, monkeypatch)
    stores_before = _store_snapshot(cfg)
    real_rename = os.rename

    def rename(src, dst, *args, **kwargs):
        if Path(src) == vizgrid.root(cfg):
            raise OSError("injected: the rename was refused")
        return real_rename(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "rename", rename)

    result = _clear_all(cfg, db)

    assert result.outcome == "clear_failed"
    assert result.freed_bytes == 0
    assert vizgrid.root(cfg).is_dir()
    assert _store_snapshot(cfg) == stores_before, "a refused rename changed the store"
    # The rows already moved stay moved: under-claim only.
    for list_id, loc_id in ((LIST_X, 1), (LIST_Y, 3)):
        row = _row(db, list_id, loc_id)
        assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_CLEARED


def test_trash_swept(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac6_seed(tmp_path, monkeypatch)
    real_rmtree = shutil.rmtree
    state = {"n": 0}

    def rmtree(path, *args, **kwargs):
        state["n"] += 1
        if state["n"] == 1:
            raise OSError("injected: the delete was refused")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(shutil, "rmtree", rmtree)

    result = _clear_all(cfg, db)

    assert result.outcome == "cleared"
    assert not vizgrid.root(cfg).exists()
    trashes = sorted(Path(cfg.datasets.cache_dir).glob("vizgrid.trash-*"))
    assert len(trashes) == 1
    counts = vizgrid.sweep(cfg)
    assert counts["trash_removed"] == 1
    assert not trashes[0].exists()


def _ac6_drain_case(base: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A drain pass held across the app-wide clear: it writes nothing between the bump and its restart,
    makes no mark, and its row (Requested after the clear) ends Complete after the next drain pass."""
    cfg, db, edition = _ac6_seed(
        base,
        monkeypatch,
        statuses=((LIST_X, 1, viz_status.REQUESTED), (LIST_Y, 3, viz_status.COMPLETE)),
    )
    stale = vizgrid.current_epoch("tcl", edition)
    writes: list[tuple] = []
    real_publish = vizgrid._publish_chunk_file

    def publish(store, R, C, chunk, layer):
        writes.append((vizgrid.current_epoch(layer, edition), layer, int(R), int(C)))
        return real_publish(store, R, C, chunk, layer)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)
    trash_seen: list[dict] = []
    real_rmtree = shutil.rmtree

    def rmtree(path, *args, **kwargs):
        if Path(path).name.startswith("vizgrid.trash-"):
            trash_seen.append(_snapshot_tree(Path(path)))
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(shutil, "rmtree", rmtree)

    store_before = _store_snapshot(cfg)
    real_ensure = vizgrid.ensure_native
    state = {"done": False, "at": None, "result": None}

    def hooked_ensure(cfg_, layer, edition_, win, **kwargs):
        result = real_ensure(cfg_, layer, edition_, win, **kwargs)
        if layer == "tcl" and not state["done"]:
            state["done"] = True
            state["at"] = len(writes)
            state["result"] = _clear_all(cfg, db)
        return result

    monkeypatch.setattr(vizgrid, "ensure_native", hooked_ensure)

    drain = viz_worker.drain_one(cfg, LIST_X, 1)

    assert state["result"].outcome == "cleared"
    assert drain.terminal != viz_status.COMPLETE, "the drain marked a row over the renamed store"
    assert _row(db, LIST_X, 1)["status"] == viz_status.REQUESTED
    assert not any(epoch == stale for epoch, _l, _r, _c in writes[state["at"] :]), (
        "a chunk was published between the epoch bump and the restart"
    )
    assert trash_seen == [store_before], "the trash holds a file written after the rename"

    # Its row, Requested after the clear, ends Complete after the next drain pass.
    again = viz_worker.drain_one(cfg, LIST_X, 1)
    assert again.terminal == viz_status.COMPLETE
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_cells(0, 8, 0, 8)).outcome == "ready"


def _ac6_job_case(base: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A job pass held across the app-wide clear: it restarts exactly once, publishes nothing between the
    bump and the restart, and its fresh pass recreates `vizgrid/` and stores its own pixels.

    The hook is on `publish_slot` (the one place a pass is about to write) and fires BEFORE the second
    chunk's slot, so the first chunk was published before the bump and the mid-pass epoch check is what
    catches the clear. It runs on the pass's own thread, OUTSIDE any barrier, so the clear's exclusive
    barrier is free.
    """
    cfg, db, edition = _ac6_seed(base, monkeypatch, seed_store=False)
    stale = vizgrid.current_epoch("tcl", edition)
    writes: list[tuple] = []
    real_publish = vizgrid._publish_chunk_file

    def publish(store, R, C, chunk, layer):
        writes.append((vizgrid.current_epoch(layer, edition), layer, int(R), int(C)))
        return real_publish(store, R, C, chunk, layer)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)
    real_slot = vizgrid.publish_slot
    state = {"done": False, "at": None, "result": None, "slots": 0}

    def hooked_slot(cfg_, layer, edition_, factor, R, C):
        state["slots"] += 1
        if state["slots"] == 2 and not state["done"]:
            state["done"] = True
            state["at"] = len(writes)
            state["result"] = _clear_all(cfg, db)
        return real_slot(cfg_, layer, edition_, factor, R, C)

    monkeypatch.setattr(vizgrid_publish, "publish_slot", hooked_slot)

    layer_pass = vizgrid.run_layer_pass(
        cfg, "tcl", edition, vizgrid.footprint(_geom_cells(0, 16, 0, 16)), (1, 8, 16, 64), keep={}
    )

    assert state["result"].outcome == "cleared"
    assert layer_pass.restarts == 1, layer_pass
    assert state["at"] >= 1, "the pass published nothing before the clear"
    assert not any(epoch == stale for epoch, _l, _r, _c in writes[state["at"] :]), (
        "a chunk was published between the epoch bump and the restart"
    )
    assert vizgrid.root(cfg).is_dir(), "the fresh pass did not recreate the store"
    assert vizgrid.store_exists(cfg, "tcl", edition, 1)
    assert vizgrid.current_epoch("tcl", edition) != stale


def test_live_passes_restart_fresh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _ac6_drain_case(tmp_path / "drain", monkeypatch)
    _ac6_job_case(tmp_path / "job", monkeypatch)


def test_mark_after_rename_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac6_seed(
        tmp_path,
        monkeypatch,
        statuses=((LIST_X, 1, viz_status.REQUESTED), (LIST_Y, 3, viz_status.COMPLETE)),
    )
    real_mark = viz_status.mark_complete
    state = {"done": False, "result": None, "moved": None}

    def hooked_mark(con, list_id, location_id, **kwargs):
        if not state["done"]:
            state["done"] = True
            state["result"] = _clear_all(cfg, db)
        state["moved"] = real_mark(con, list_id, location_id, **kwargs)
        return state["moved"]

    monkeypatch.setattr(viz_status, "mark_complete", hooked_mark)

    drain = viz_worker.drain_one(cfg, LIST_X, 1)

    assert state["result"].outcome == "cleared"
    assert state["moved"] is False, "the Complete CAS succeeded over the renamed store"
    assert drain.terminal != viz_status.COMPLETE
    assert not vizgrid.root(cfg).exists()
    row = _row(db, LIST_X, 1)
    assert row["status"] == viz_status.REQUESTED, "a Complete row survived the rename"


def test_earlier_format(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(8 * SNAP, 8 * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, 8, 0, 8))
    base = vizgrid.root(cfg)
    shutil.copytree(base / "v1", base / "v0")
    v1_before = _snapshot_tree(base / "v1")

    # The sweep keeps it (re-asserted) and the inventory lists it as an earlier format.
    counts = vizgrid.sweep(cfg)
    assert counts == {"tmp_removed": 0, "trash_removed": 0}
    assert (base / "v0").is_dir()
    earlier = [row for row in vizgrid.inventory(cfg) if row["status"] == "earlier_format"]
    assert earlier, "the earlier-format store is not listed"
    assert {row["contract"] for row in earlier} == {0}
    size = sum(int(row["size_bytes"]) for row in earlier)

    result = vizgrid.clear_earlier_format(cfg)

    assert result.outcome == "cleared"
    assert result.files_removed == len(earlier)
    assert result.freed_bytes == size
    for row in earlier:
        assert not (base / str(row["path"])).exists(), row["path"]
    assert _snapshot_tree(base / "v1") == v1_before, "the v1 store changed"
    assert not [row for row in vizgrid.inventory(cfg) if row["status"] == "earlier_format"]


def _coarse_sidecar(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._sidecar_path(vizgrid.store_dir(cfg, layer, edition, factor), R, C)


def _record_writes(monkeypatch: pytest.MonkeyPatch, db: str, watched: Path) -> list[tuple]:
    """Every `os.replace` target and every `Path.unlink`, with the row status at an unlink of `watched`."""
    events: list[tuple] = []
    real_replace = os.replace
    real_unlink = Path.unlink

    def replace(src, dst, *args, **kwargs):
        events.append(("replace", str(dst)))
        return real_replace(src, dst, *args, **kwargs)

    def unlink(self, *args, **kwargs):
        if Path(self) == watched:
            events.append(("unlink", str(self), _row(db, LIST_X, 1)["status"]))
        else:
            events.append(("unlink", str(self)))
        return real_unlink(self, *args, **kwargs)

    monkeypatch.setattr(os, "replace", replace)
    monkeypatch.setattr(Path, "unlink", unlink)
    return events


def _clear_damaged(cfg, db: str):
    con = _connect(db)
    try:
        return vizgrid.clear_damaged(cfg, con)
    finally:
        con.close()


def test_damaged_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, tcl_edition, alerts_edition = _ac7_seed(tmp_path, monkeypatch)
    native = _tcl_native_chunk(cfg, tcl_edition)
    coarse = _coarse_chunk(cfg, "alerts", alerts_edition, 8)
    alerts_wire_before = _wire(cfg, "alerts", alerts_edition, 8)
    native.write_bytes(b"not a chunk")
    coarse.write_bytes(b"not a chunk")
    damaged = vizgrid.damaged_files(cfg)
    kinds = {(item["kind"], item["layer"], int(item["factor"])) for item in damaged}
    assert ("native", "tcl", 1) in kinds
    assert ("coarse", "alerts", 8) in kinds
    events = _record_writes(monkeypatch, db, native)
    stores_before = _store_snapshot(cfg)

    result = _clear_damaged(cfg, db)

    assert result.outcome == "cleared"
    # The native file: the row moved to Idle `cleared` BEFORE the file was removed (the unlink spy reads
    # the row at removal time), and the coarse chunks over it were rebuilt.
    removal = next(event for event in events if event[0] == "unlink" and event[1] == str(native))
    assert removal[2] == viz_status.IDLE
    assert not native.exists()
    assert result.files_removed >= 1
    row = _row(db, LIST_X, 1)
    assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_CLEARED
    # The coarse file is NEVER removed: the chunk rebuilt from its intact native, then its sidecar,
    # replace the damaged file, and its cells read the stored lanes again.
    assert coarse.is_file()
    assert any(event[0] == "replace" and event[1] == str(coarse) for event in events)
    assert not any(event[0] == "unlink" and event[1] == str(coarse) for event in events)
    assert np.array_equal(_wire(cfg, "alerts", alerts_edition, 8), alerts_wire_before)
    # Every other file is byte-identical (only the damaged native, the damaged coarse chunk and its
    # sidecar may differ; the clear's own lock files are new).
    def relative(path: Path) -> str:
        return str(path.relative_to(vizgrid.root(cfg)))

    allowed = {relative(native), relative(coarse), relative(_coarse_sidecar(cfg, "alerts", alerts_edition, 8))}
    after = _store_snapshot(cfg)
    for key, value in stores_before.items():
        if key in allowed:
            continue
        assert after.get(key) == value, f"{key} changed"
    for key in after:
        if key in stores_before or key in allowed or "/.locks/" in key:
            continue
        raise AssertionError(f"clear_damaged created {key}")


def test_damaged_coarse_never_absent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # (a) the native under it is intact: the chunk is REPLACED in place, never absent.
    cfg, db, tcl_edition, alerts_edition = _ac7_seed(tmp_path / "a", monkeypatch)
    coarse = _coarse_chunk(cfg, "alerts", alerts_edition, 8)
    wire_before = _wire(cfg, "alerts", alerts_edition, 8)
    coarse.write_bytes(b"not a chunk")
    events = _record_writes(monkeypatch, db, coarse)
    result = _clear_damaged(cfg, db)
    assert result.outcome == "cleared"
    assert coarse.is_file()
    assert any(event[0] == "replace" and event[1] == str(coarse) for event in events)
    assert not any(event[0] == "unlink" and event[1] == str(coarse) for event in events)
    assert np.array_equal(_wire(cfg, "alerts", alerts_edition, 8), wire_before)

    # (b) nothing is stored under it: the rebuild has zero coverage, so the chunk goes with its sidecar
    # (never publish an empty chunk).
    cfg, db, tcl_edition, alerts_edition = _ac7_seed(tmp_path / "b", monkeypatch)
    alerts_native = vizgrid.store_dir(cfg, "alerts", alerts_edition, 1)
    for chunk in sorted(vizgrid._list_native_chunks(alerts_native).values()):
        chunk.unlink()
    coarse = _coarse_chunk(cfg, "alerts", alerts_edition, 8)
    sidecar = _coarse_sidecar(cfg, "alerts", alerts_edition, 8)
    coarse.write_bytes(b"not a chunk")
    assert [item for item in vizgrid.damaged_files(cfg) if item["layer"] == "alerts"]

    result = _clear_damaged(cfg, db)

    assert result.outcome == "cleared"
    assert not coarse.exists(), "an empty coarse chunk was published instead of removed"
    assert not sidecar.exists()
    decoded = vizgrid.decode_wire(_wire(cfg, "alerts", alerts_edition, 8), 8)
    assert decoded.state[0, 0] == vizgrid.CellState.ABSENT
    # No row moved: a coarse file never claims a row.
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE


def test_never_automatic(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, tcl_edition, alerts_edition = _ac7_seed(tmp_path, monkeypatch)
    native = _tcl_native_chunk(cfg, tcl_edition)
    coarse = _coarse_chunk(cfg, "alerts", alerts_edition, 8)
    native.write_bytes(b"not a chunk")
    coarse.write_bytes(b"not a chunk")
    before = _snapshot_tree(vizgrid.root(cfg))
    invoked: list[str] = []
    # The two clears are USER-INITIATED only: neither the sweep nor a repair reaches them.
    monkeypatch.setattr(
        vizgrid, "clear_damaged", lambda *args, **kwargs: invoked.append("clear_damaged")
    )
    monkeypatch.setattr(
        vizgrid,
        "clear_earlier_format",
        lambda *args, **kwargs: invoked.append("clear_earlier_format"),
    )

    counts = vizgrid.sweep(cfg)

    assert counts == {"tmp_removed": 0, "trash_removed": 0}
    con = _connect(db)
    try:
        repaired_coarse = vizgrid.repair(cfg, con, "alerts", alerts_edition, 8, 0, 0)
        repaired_other = vizgrid.repair(cfg, con, "alerts", alerts_edition, 16, 0, 0)
    finally:
        con.close()
    assert repaired_coarse.outcome == "not_repaired_coarse_unreadable"
    assert repaired_other.outcome == "nothing_to_repair"
    assert invoked == [], f"an automatic pass invoked a user-initiated clear: {invoked}"
    assert native.is_file() and coarse.is_file()
    after = _snapshot_tree(vizgrid.root(cfg))
    for key, value in before.items():
        assert after.get(key) == value, f"a P-4 repair or the startup sweep changed {key}"
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE
