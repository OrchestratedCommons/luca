# SPDX-License-Identifier: Apache-2.0
"""List Clear, Hard clear and consent, the order of operations and crash safety."""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import pytest

from app.core import viz_status, vizgrid, vizgrid_clear, vizgrid_coarse_store, vizgrid_publish
from app.results import integrity
from app.results.viz_status_vocab import IDLE_CLEARED

from tests.core.test_vizgrid_clear import (
    COARSE_FACTORS,
    HALF,
    LIST_V,
    LIST_W,
    LIST_X,
    LIST_Y,
    LIST_Z,
    L_COLS,
    L_ROWS,
    NAMES,
    OTHER_EDITION,
    SNAP,
    TCL_KEY,
    _ac1_seed,
    _ac1_specs,
    _ac2_seed,
    _alerts_state,
    _band_source,
    _cfg,
    _clear,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _connect,
    _geom_cells,
    _inject,
    _pin,
    _row,
    _seed_db,
    _seed_status,
    _seed_status_conn,
    _seed_tiers,
    _store_snapshot,
    _wire,
)

pytestmark = pytest.mark.register


def _ac2_masks():
    """(union, B(N), B(Q)) as bool masks over B(L) ∪ B(M) = f64 cells [0,24) x [0,16)."""
    shape = (24 * SNAP, 16 * SNAP)
    union = np.zeros(shape, dtype=bool)
    union[0 : 16 * SNAP, :] = True
    union[8 * SNAP :, :] = True
    n_mask = np.zeros(shape, dtype=bool)
    n_mask[12 * SNAP : 20 * SNAP, 4 * SNAP : 12 * SNAP] = True
    q_mask = np.zeros(shape, dtype=bool)
    q_mask[0 : 8 * SNAP, 8 * SNAP : 16 * SNAP] = True
    return union, n_mask, q_mask


def test_list_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac2_seed(tmp_path, monkeypatch)
    win = vizgrid.footprint(_geom_cells(0, 24, 0, 16))
    before = vizgrid.read_native(cfg, "tcl", edition, win).copy()

    result = _clear(cfg, db, [(LIST_X, 1), (LIST_X, 2)])

    assert result.outcome == "cleared"
    after = vizgrid.read_native(cfg, "tcl", edition, win)
    union, n_mask, q_mask = _ac2_masks()
    removed = union & ~n_mask & ~q_mask
    kept = union & (n_mask | q_mask)
    assert (after[removed] == vizgrid.NATIVE_FILL["tcl"]).all()
    assert np.array_equal(after[kept], before[kept])
    # The pixels L and M share are REMOVED: both are targets, so neither keeps the other.
    # N's part of that shared band is still kept, because N is not a target.
    shared = np.zeros(union.shape, dtype=bool)
    shared[8 * SNAP : 16 * SNAP, :] = True
    shared_removed = shared & ~n_mask
    assert shared_removed.any()
    assert (after[shared_removed] == vizgrid.NATIVE_FILL["tcl"]).all()
    # Rows: both targets move, N and Q stay Complete.
    assert _row(db, LIST_X, 1)["status"] == viz_status.IDLE
    assert _row(db, LIST_X, 2)["status"] == viz_status.IDLE
    assert _row(db, LIST_Y, 3)["status"] == viz_status.COMPLETE
    assert _row(db, LIST_W, 5)["status"] == viz_status.COMPLETE
    assert result.kept_lists == ((LIST_W, NAMES[LIST_W]), (LIST_Y, NAMES[LIST_Y]))


def test_selected_lists_joint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac2_seed(tmp_path, monkeypatch)
    win = vizgrid.footprint(_geom_cells(0, 24, 0, 16))
    before = vizgrid.read_native(cfg, "tcl", edition, win).copy()

    result = _clear(cfg, db, [(LIST_X, 1), (LIST_X, 2), (LIST_Y, 3)])

    assert result.outcome == "cleared"
    after = vizgrid.read_native(cfg, "tcl", edition, win)
    union, n_mask, q_mask = _ac2_masks()
    # One target set: the X/Y-shared pixels go, the W-shared ones stay.
    removed = union & ~q_mask
    kept = union & q_mask
    assert (after[removed] == vizgrid.NATIVE_FILL["tcl"]).all()
    assert np.array_equal(after[kept], before[kept])
    assert _row(db, LIST_Y, 3)["status"] == viz_status.IDLE
    assert _row(db, LIST_W, 5)["status"] == viz_status.COMPLETE
    assert result.kept_lists == ((LIST_W, NAMES[LIST_W]),)
    assert result.kept_cells == 8 * 8


def test_overlap_preview(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    con = _connect(db)
    try:
        overlap = vizgrid.clear_overlap(cfg, con, [(LIST_X, 1)])
    finally:
        con.close()
    # Never X (the target's own List), never Z (pinned to another edition).
    assert overlap == ((LIST_Y, NAMES[LIST_Y]),)
    # The preview removes nothing.
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE
    assert vizgrid.read_native(
        cfg, "tcl", edition, vizgrid.footprint(_geom_cells(0, HALF, 0, HALF))
    ).min() != vizgrid.NATIVE_FILL["tcl"]


def test_hard_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    win = vizgrid.footprint(_geom_cells(0, L_ROWS, 0, L_COLS))

    result = _clear(
        cfg, db, [(LIST_X, 1)], hard=True, acknowledged=frozenset({LIST_Y})
    )

    assert result.outcome == "cleared"
    after = vizgrid.read_native(cfg, "tcl", edition, win)
    assert (after == vizgrid.NATIVE_FILL["tcl"]).all(), "a Hard clear must remove the whole area"
    assert result.kept_cells == 0
    assert result.kept_lists == ()
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3)):
        row = _row(db, list_id, loc_id)
        assert row is not None and row["status"] == viz_status.IDLE, (list_id, loc_id)
        assert row["failure_reason"] == IDLE_CLEARED
    assert result.rows_cleared == 3
    # P's row is on another edition and is untouched.
    assert _row(db, LIST_Z, 4)["status"] == viz_status.COMPLETE


def test_overlap_changed_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    con = _connect(db)
    try:
        assert vizgrid.clear_overlap(cfg, con, [(LIST_X, 1)]) == ((LIST_Y, NAMES[LIST_Y]),)
    finally:
        con.close()
    # A List V gains a Location overlapping L AFTER the warning.
    con = _connect(db)
    try:
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [LIST_V, NAMES[LIST_V], 1, ["post2020", "alerts"], "COMPLETE", _pin(cfg, tcl=edition)],
        )
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [LIST_V, 7, 0, "n", "ok", _geom_cells(0, HALF, 0, HALF)],
        )
    finally:
        con.close()
    _seed_status(db, LIST_V, 7, viz_status.COMPLETE)

    stores_before = _store_snapshot(cfg)
    result = _clear(cfg, db, [(LIST_X, 1)], hard=True, acknowledged=frozenset({LIST_Y}))

    assert result.outcome == "overlap_changed"
    assert result.overlap == ((LIST_V, NAMES[LIST_V]), (LIST_Y, NAMES[LIST_Y]))
    assert result.rows_cleared == 0
    assert _store_snapshot(cfg) == stores_before, "a refused Hard clear changed a store byte"
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_V, 7)):
        assert _row(db, list_id, loc_id)["status"] == viz_status.COMPLETE


def test_alerts_state_unchanged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    before = {
        (list_id, loc_id): _alerts_state(db, list_id, loc_id)
        for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3))
    }
    assert set(before.values()) == {integrity.COMPLETE}

    result = _clear(cfg, db, [(LIST_X, 1)], hard=True, acknowledged=frozenset({LIST_Y}))
    assert result.outcome == "cleared"

    for key, state in before.items():
        assert _alerts_state(db, *key) == state, f"a clear flipped the alerts state of {key}"
    # Every moved row is Idle `cleared`, never Stale and never Failed.
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3)):
        row = _row(db, list_id, loc_id)
        assert row["status"] == viz_status.IDLE
        assert row["status"] not in (viz_status.FAILED, viz_status.STALE)


class _Kill(BaseException):
    """A crash injected mid-clear. `BaseException`, so no `except Exception` in the clear swallows it."""


class _OrderSpy:
    """The clear's call order, seen from outside: row moves, epoch bumps, usage reads and byte writes."""

    def __init__(self) -> None:
        self.events: list[tuple] = []

    def install(self, monkeypatch: pytest.MonkeyPatch) -> "_OrderSpy":
        real_bump = vizgrid._bump_epoch
        real_usage = vizgrid._read_usage
        real_native = vizgrid._publish_chunk_file
        real_coarse = vizgrid._publish_coarse_chunk_file
        real_sidecar = vizgrid._publish_sidecar_file
        real_idle = viz_status.mark_idle
        spy = self

        def bump(layer, edition):
            spy.events.append(("bump", layer, edition))
            return real_bump(layer, edition)

        def usage(cfg, conn):
            spy.events.append(("usage_read",))
            return real_usage(cfg, conn)

        def native(store, R, C, chunk, layer):
            spy.events.append(("native_write", layer, int(R), int(C)))
            return real_native(store, R, C, chunk, layer)

        def coarse(store, R, C, tile):
            spy.events.append(("coarse_chunk_write", int(R), int(C)))
            return real_coarse(store, R, C, tile)

        def sidecar(store, R, C, document):
            spy.events.append(("coarse_sidecar_write", int(R), int(C)))
            return real_sidecar(store, R, C, document)

        def idle(con, list_id, location_id, **kwargs):
            spy.events.append(("row_move", str(list_id), int(location_id)))
            return real_idle(con, list_id, location_id, **kwargs)

        monkeypatch.setattr(vizgrid_publish, "_bump_epoch", bump)
        monkeypatch.setattr(vizgrid_clear, "_read_usage", usage)
        monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", native)
        monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", coarse)
        monkeypatch.setattr(vizgrid_coarse_store, "_publish_sidecar_file", sidecar)
        monkeypatch.setattr(viz_status, "mark_idle", idle)
        return self

    def names(self) -> list[str]:
        return [event[0] for event in self.events]

    def index_of(self, *match) -> int:
        return next(
            index
            for index, event in enumerate(self.events)
            if all(event[i] == value for i, value in enumerate(match))
        )


def _add_late_comer(
    conn, cfg, edition: str, *, geom: str | None = None, list_id: str = LIST_V, loc_id: int = 7
) -> None:
    """A List V gains a Location overlapping L AFTER the first usage read (the second-read case)."""
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [list_id, NAMES[list_id], 1, ["post2020", "alerts"], "COMPLETE", _pin(cfg, tcl=edition)],
    )
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, geometry_geojson) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [list_id, loc_id, 0, "n", "ok", geom or _geom_cells(0, HALF, 0, HALF)],
    )
    _seed_status_conn(conn, list_id, loc_id, viz_status.COMPLETE)


def _ac4_order_seed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """A Hard clear whose footprint leaves a PARTIAL native chunk.

    Q (List Y) holds pixels OUTSIDE B(L) inside the same native chunk (B(L) = f64 [0,20)^2, Q =
    f64 [18,24)^2), so after the fill that chunk is neither all fill nor unchanged: the clear really
    publishes a native chunk and then a coarse chunk with its sidecar, which is what the order spy reads.
    """
    cfg = _cfg(tmp_path)
    spy = _inject(monkeypatch, {TCL_KEY: _band_source(24 * SNAP, 24 * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, _geom_cells(0, 20, 0, 20))],
                "dataset_version": _pin(cfg, tcl=edition),
            },
            {
                "list_id": LIST_Y,
                "name": NAMES[LIST_Y],
                "locations": [(3, _geom_cells(18, 24, 18, 24))],
                "dataset_version": _pin(cfg, tcl=edition),
            },
            {
                "list_id": LIST_Z,
                "name": NAMES[LIST_Z],
                "locations": [(4, _geom_cells(0, 10, 0, 10))],
                "dataset_version": _pin(cfg, tcl=OTHER_EDITION),
            },
        ],
    )
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, 24, 0, 24))
    for list_id, loc_id in ((LIST_X, 1), (LIST_Y, 3), (LIST_Z, 4)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    return cfg, db, edition, spy


def test_clear_order(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac4_order_seed(tmp_path, monkeypatch)
    order = _OrderSpy().install(monkeypatch)
    spy_usage = vizgrid_clear._read_usage  # the order spy's own wrapper, so both reads are recorded
    fired = {"done": False}

    def hooked(cfg_, conn):
        usage = spy_usage(cfg_, conn)
        if not fired["done"]:
            fired["done"] = True
            _add_late_comer(conn, cfg, edition, geom=_geom_cells(0, 10, 0, 10))
        return usage

    monkeypatch.setattr(vizgrid_clear, "_read_usage", hooked)

    started = time.monotonic()
    result = _clear(
        cfg, db, [(LIST_X, 1)], hard=True, acknowledged=frozenset({LIST_V, LIST_Y})
    )
    elapsed = time.monotonic() - started

    assert result.outcome == "cleared"
    assert elapsed < 10.0, "the clear deadlocked on the barrier it holds"
    names = order.names()
    assert names.count("usage_read") == 2, names
    first_bump = names.index("bump")
    second_read = max(i for i, name in enumerate(names) if name == "usage_read")
    row_moves = [i for i, name in enumerate(names) if name == "row_move"]
    writes = [i for i, name in enumerate(names) if name.endswith("_write")]
    assert row_moves and writes
    # The first plan's row move, then the bump, then the second usage read and its row move.
    l_move = order.index_of("row_move", LIST_X, 1)
    q_move = order.index_of("row_move", LIST_Y, 3)
    v_move = order.index_of("row_move", LIST_V, 7)
    assert l_move < first_bump and q_move < first_bump, (
        "a first-plan row move did not precede the epoch bump"
    )
    assert first_bump < second_read < v_move, "the second plan's row move did not follow its own read"
    # No byte write precedes ANY row move, and every write follows the second plan's moves.
    assert max(row_moves) < min(writes), "a byte write preceded a row move"
    native = [i for i, name in enumerate(names) if name == "native_write"]
    coarse = [i for i, name in enumerate(names) if name == "coarse_chunk_write"]
    sidecar = [i for i, name in enumerate(names) if name == "coarse_sidecar_write"]
    assert native and min(native) > second_read
    assert min(native) < min(coarse) < min(sidecar)
    coarse_events = [
        name for name in names if name in ("coarse_chunk_write", "coarse_sidecar_write")
    ]
    assert coarse_events == ["coarse_chunk_write", "coarse_sidecar_write"] * (
        len(coarse_events) // 2
    ), "a coarse chunk was not followed by its own sidecar"


def _late_comer_case(base: Path, monkeypatch: pytest.MonkeyPatch):
    cfg = _cfg(base)
    _inject(monkeypatch, {TCL_KEY: _band_source(2 * L_ROWS * SNAP, L_COLS * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(base, _ac1_specs(cfg, edition))
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, L_ROWS, 0, L_COLS))
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_Z, 4)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    real = vizgrid._read_usage
    fired = {"done": False}

    def hooked(cfg_, conn):
        usage = real(cfg_, conn)
        if not fired["done"]:
            fired["done"] = True
            # V sits at f64 [16,32)x[0,16) - INSIDE B(L) but outside B(M) and B(N), which already
            # keep their pixels in the FIRST plan. So ONLY the second usage read can keep V's pixels:
            # the first plan would remove that whole quadrant.
            _add_late_comer(conn, cfg, edition, geom=_geom_cells(HALF, L_ROWS, 0, HALF))
        return usage

    monkeypatch.setattr(vizgrid_clear, "_read_usage", hooked)
    return cfg, db, edition


def test_clear_second_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A Clear: the late-comer's pixels are KEPT and its row stays Complete (the first plan would have
    # removed them; only the second plan's bytes are removed).
    cfg, db, edition = _late_comer_case(tmp_path / "clear", monkeypatch)
    win = vizgrid.footprint(_geom_cells(0, L_ROWS, 0, L_COLS))
    before = vizgrid.read_native(cfg, "tcl", edition, win).copy()
    result = _clear(cfg, db, [(LIST_X, 1)])
    assert result.outcome == "cleared"
    after = vizgrid.read_native(cfg, "tcl", edition, win)
    # V's quadrant f64 [16,32)x[0,16): kept ONLY by the second plan's usage read.
    late = np.zeros(before.shape, dtype=bool)
    late[HALF * SNAP : L_ROWS * SNAP, : HALF * SNAP] = True
    assert np.array_equal(after[late], before[late]), "the late-comer's pixels were removed"
    # The second plan's own removals: the other anti-diagonal quadrant, which no other Location keeps.
    removed = np.zeros(before.shape, dtype=bool)
    removed[: HALF * SNAP, HALF * SNAP :] = True
    assert not (before[removed] == vizgrid.NATIVE_FILL["tcl"]).all(), "the removed quadrant was fill"
    assert (after[removed] == vizgrid.NATIVE_FILL["tcl"]).all(), (
        "the second plan's own removals were not applied"
    )
    late_row = _row(db, LIST_V, 7)
    assert late_row is not None and late_row["status"] == viz_status.COMPLETE

    # A Hard clear acknowledged [Y]: the grown overlap refuses with every store byte unchanged, and
    # L's row stays Idle `cleared` (the first plan's move: under-claim only).
    cfg2, db2, edition2 = _late_comer_case(tmp_path / "hard", monkeypatch)
    stores_before = _store_snapshot(cfg2)
    result2 = _clear(cfg2, db2, [(LIST_X, 1)], hard=True, acknowledged=frozenset({LIST_Y}))
    assert result2.outcome == "overlap_changed"
    assert result2.overlap == ((LIST_V, NAMES[LIST_V]), (LIST_Y, NAMES[LIST_Y]))
    assert result2.rows_cleared == 3, "the first plan moved L, M and N (A-4's Hard-clear rows)"
    assert _store_snapshot(cfg2) == stores_before, "a refused Hard clear changed a store byte"
    l_row = _row(db2, LIST_X, 1)
    assert l_row["status"] == viz_status.IDLE and l_row["failure_reason"] == IDLE_CLEARED


def test_usage_unknown_removes_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    con = _connect(db)
    try:
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [LIST_W, 9, 0, "n", "ok", "not json"],
        )
    finally:
        con.close()
    stores_before = _store_snapshot(cfg)
    epochs_before = dict(vizgrid._epochs)

    result = _clear(cfg, db, [(LIST_X, 1)])

    assert result.outcome == "usage_unknown"
    assert result.rows_cleared == 0 and result.freed_bytes == 0
    assert _store_snapshot(cfg) == stores_before, "an unknown usage removed a byte"
    assert dict(vizgrid._epochs) == epochs_before, "an unknown usage moved an epoch"
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_Z, 4)):
        assert _row(db, list_id, loc_id)["status"] == viz_status.COMPLETE


def test_kill_after_native_fill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    real = vizgrid._clear_native_cells

    def killed(cfg_, layer, edition_, cells):
        real(cfg_, layer, edition_, cells)
        raise _Kill("killed right after the native fill")

    monkeypatch.setattr(vizgrid_clear, "_clear_native_cells", killed)
    with pytest.raises(_Kill):
        _clear(cfg, db, [(LIST_X, 1)])

    l_row = _row(db, LIST_X, 1)
    assert l_row["status"] == viz_status.IDLE and l_row["failure_reason"] == IDLE_CLEARED
    # No Complete row's footprint holds a removed pixel: M's and N's are kept.
    for geom in (_geom_cells(0, HALF, 0, HALF), _geom_cells(HALF, L_ROWS, HALF, L_COLS)):
        assert (
            vizgrid.read_native(cfg, "tcl", edition, vizgrid.footprint(geom))
            != vizgrid.NATIVE_FILL["tcl"]
        ).all()

    removed_cell = {8: (0, 128), 16: (0, 64), 64: (0, HALF)}
    for factor in COARSE_FACTORS:
        assert vizgrid.check_provenance(cfg, "tcl", edition, factor, 0, 0).status == "mismatch"
        decoded = vizgrid.decode_wire(_wire(cfg, "tcl", edition, factor, expect_ok=False), factor)
        cell = removed_cell[factor]
        assert decoded.state[cell] == vizgrid.CellState.RECHECKING, (factor, cell)
        assert decoded.state[cell] != vizgrid.CellState.NEUTRAL

    # After the next ensure_coarse over that area the cells are consistent (state 0 where removed).
    win = vizgrid.footprint(_geom_cells(0, L_ROWS, 0, L_COLS))
    for factor in COARSE_FACTORS:
        vizgrid.ensure_coarse(cfg, "tcl", edition, win, factor)
    for factor in COARSE_FACTORS:
        assert vizgrid.check_provenance(cfg, "tcl", edition, factor, 0, 0).status == "ok"
        decoded = vizgrid.decode_wire(_wire(cfg, "tcl", edition, factor), factor)
        assert decoded.state[removed_cell[factor]] == vizgrid.CellState.ABSENT


def test_clear_write_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition = _ac2_seed(tmp_path, monkeypatch)
    real = vizgrid._publish_chunk_file
    calls = {"n": 0}

    def publish(store, R, C, chunk, layer):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("injected: the native chunk publish was refused")
        return real(store, R, C, chunk, layer)

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)

    result = _clear(cfg, db, [(LIST_X, 1), (LIST_X, 2)])

    assert result.outcome == "clear_failed"
    assert result.rows_cleared == 2
    assert result.files_removed >= 1, "the all-fill chunks the fill already removed were not reported"
    # The cells over the chunk whose fill WAS persisted read state 6 (gray), never neutral.
    # `_clear_native_cells` walks the chunks in (R, C) order, so the FIRST publish is chunk (1, 0) and
    # the SECOND (refused) is chunk (1, 1). The cells over (1, 0) are the ones whose fill persisted.
    filled_cell = {8: (64, 0), 16: (32, 0), 64: (8, 0)}
    refused_cell = {8: (64, 64), 16: (32, 32), 64: (8, 8)}
    for factor in COARSE_FACTORS:
        decoded = vizgrid.decode_wire(
            _wire(cfg, "tcl", edition, factor, expect_ok=False), factor
        )
        cell = filled_cell[factor]
        assert decoded.state[cell] == vizgrid.CellState.RECHECKING, (factor, cell)
        assert decoded.state[cell] != vizgrid.CellState.NEUTRAL
        # The refused chunk's own cells are unchanged: nothing was claimed about them.
        assert decoded.state[refused_cell[factor]] != vizgrid.CellState.RECHECKING
    for list_id, loc_id in ((LIST_Y, 3), (LIST_W, 5)):
        assert _row(db, list_id, loc_id)["status"] == viz_status.COMPLETE


def test_over_limit_still_clears(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    tiny = cfg.model_copy(
        update={"viz": cfg.viz.model_copy(update={"grid_store_max_gb": 1e-9})}
    )
    assert vizgrid._storage_limit_bytes(tiny) == 1
    assert vizgrid._store_usage_bytes(tiny) > vizgrid._storage_limit_bytes(tiny)

    result = _clear(tiny, db, [(LIST_X, 1)])

    assert result.outcome == "cleared"
    removed_cell = {8: (0, 128), 16: (0, 64), 64: (0, HALF)}
    for factor in COARSE_FACTORS:
        assert vizgrid.check_provenance(tiny, "tcl", edition, factor, 0, 0).status == "ok"
        decoded = vizgrid.decode_wire(_wire(tiny, "tcl", edition, factor), factor)
        assert decoded.state[removed_cell[factor]] == vizgrid.CellState.ABSENT
