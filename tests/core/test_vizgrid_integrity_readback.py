# SPDX-License-Identifier: Apache-2.0
"""The read-back outcomes and the crash order of publishes."""
from __future__ import annotations

from pathlib import Path

import duckdb
import numpy as np
import pytest

from app import tier_contract as tc
from app.core import vizgrid, vizgrid_coarse_store

from tests.core.test_vizgrid_integrity import (
    FACTORS,
    TCL_FILL,
    TCL_KEY,
    _band_source,
    _cfg,
    _clear_memos,  # noqa: F401 - autouse fixture
    _cp_p_replace,
    _geom_native,
    _inject,
    _native_path,
    _seed_db,
    _selection,
    _sources,
    _state,
    _store,
    _word,
)


def test_read_back_outcome_ready(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "ready"
    assert readback.calculated_px == readback.footprint_px
    con.close()


def test_read_back_ready_when_cov_exceeds_footprint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_path.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp_path, tier_factors=(1, 8, 16, 64, 320))
    _inject(monkeypatch, _sources())
    db = _seed_db(
        tmp_path,
        [
            ("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64)),
            ("synthetic_M_fixture", 1, _geom_native(0, 128, 0, 128)),
        ],
    )
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    edition = vizgrid.current_edition(cfg, "tcl")
    # M's larger tag calculates the pixels around L, so the f320 cell's cov exceeds L's footprint px.
    assert vizgrid.ensure_tiers(cfg, "tcl", edition, tc.NativeWindow(0, 0, 128, 128))[1].outcome == "stored"
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "ready"
    tile = vizgrid.read_coarse(cfg, "tcl", edition, 320, 0, 0)
    assert int(tile.lanes[0, 0, 0]) > 64 * 64
    con.close()


def test_read_back_outcome_native_incomplete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_path.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp_path)
    sources = _sources()
    sources[TCL_KEY]["band_data"].values[0, 0] = 255.0
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    edition = vizgrid.current_edition(cfg, "tcl")
    vizgrid.ensure_tiers(cfg, "tcl", edition, tc.NativeWindow(0, 0, 64, 64))
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "native_incomplete"
    assert readback.calculated_px == readback.footprint_px - 1
    con.close()


def test_read_back_pixels_outside_source_do_not_count(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_path.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp_path)
    sources = _sources()
    sources[TCL_KEY] = _band_source(32, 32)
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    edition = vizgrid.current_edition(cfg, "tcl")
    vizgrid.ensure_tiers(cfg, "tcl", edition, tc.NativeWindow(0, 0, 64, 64))
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    # B ∩ source extent is [0, 32): complete, so the read-back is not native_incomplete.
    assert readback.footprint_px == 32 * 32
    assert readback.calculated_px == 32 * 32
    assert readback.outcome == "ready"
    con.close()


def test_read_back_outcome_coverage_short(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_path.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    edition = vizgrid.current_edition(cfg, "tcl")
    # Native only: no coarse pass ran.
    assert vizgrid.ensure_native(cfg, "tcl", edition, ex.windows[0]).outcome == "stored"
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "coverage_short"
    assert set(readback.short) == {(f, 0, 0) for f in FACTORS}
    assert readback.failed == ()
    sel = _selection()
    for factor in FACTORS:
        decoded = vizgrid.decode_wire(
            np.array([[_word(cfg, "tcl", edition, factor, 0, 0, sel, ex)]], dtype=np.uint16), factor
        )
        assert decoded.state[0, 0] == int(vizgrid.CellState.PARTIAL)
    con.close()


def test_read_back_outcome_provenance_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    sel = _selection()
    path = _native_path(cfg, "tcl", edition)
    old_sha = vizgrid._read_sidecar(
        vizgrid.store_dir(cfg, "tcl", edition, 8), 0, 0
    )[1]["0_0"]
    # replace N's bytes, then poison the in-process hash memo with N's CURRENT stat and the
    # sidecar's sha16, so rehash=False trusts the memo while rehash=True hashes the new bytes.
    _cp_p_replace(cfg, "tcl", edition)
    st = path.stat()
    vizgrid._identity_memo[str(path)] = (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, old_sha)
    # rehash=False trusts the memo: no state 6.
    assert _state(cfg, "tcl", edition, 8, 0, 0, sel, ex, rehash=False) != int(vizgrid.CellState.RECHECKING)
    # The read-back hashes the bytes: mismatch.
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "provenance_failed"
    assert set(readback.failed) == {(f, 0, 0) for f in FACTORS}
    # rehash=True sees it too.
    assert _state(cfg, "tcl", edition, 8, 0, 0, sel, ex, rehash=True) == int(vizgrid.CellState.RECHECKING)
    con.close()


def test_read_back_agrees_with_oracle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    _cp_p_replace(cfg, "tcl", edition)
    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "provenance_failed"
    sel = _selection()
    own = vizgrid.location_extents(_geom_native(0, 64, 0, 64))
    for factor, R, C in readback.failed:
        rows, cols = np.nonzero(own.mask(factor, R, C))
        assert rows.size > 0
        for gr, gc in zip(rows.tolist(), cols.tolist()):
            state = _state(
                cfg, "tcl", edition, factor,
                R * vizgrid.CHUNK + int(gr), C * vizgrid.CHUNK + int(gc), sel, own, rehash=True,
            )
            assert state == int(vizgrid.CellState.RECHECKING), (factor, gr, gc, state)
    con.close()


def test_read_back_judges_per_cell(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A failed native chunk under the SAME coarse chunk but OUTSIDE L's cells is not L's
    failure (the check judges each cell meeting B), and the oracle agrees over every L cell."""
    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    # Native chunk (1, 0) is under coarse chunk (0, 0) at every factor but spans rows [512, 1024),
    # far outside L's [0, 64) cells. It is absent from the sidecar, so the read-back reports it failed.
    neighbour = np.full((vizgrid.CHUNK, vizgrid.CHUNK), 255, dtype=np.uint8)
    neighbour[0, 0] = 21
    vizgrid._publish_chunk_file(vizgrid.store_dir(cfg, "tcl", edition, 1), 1, 0, neighbour, "tcl")

    provenance = vizgrid.check_provenance(cfg, "tcl", edition, 64, 0, 0, rehash=True)
    assert provenance.status == "mismatch"
    assert (1, 0) in provenance.failed_native
    assert not provenance.failed_cells()[0, 0]

    readback = vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64))
    assert readback.outcome == "ready", readback
    assert readback.failed == ()

    # Agreement with the oracle over EVERY cell of L's footprint, not only (0, 0).
    sel = _selection()
    own = vizgrid.location_extents(_geom_native(0, 64, 0, 64))
    for factor in FACTORS:
        rows, cols = np.nonzero(own.mask(factor, 0, 0))
        assert rows.size > 0
        for gr, gc in zip(rows.tolist(), cols.tolist()):
            state = _state(cfg, "tcl", edition, factor, int(gr), int(gc), sel, own, rehash=True)
            assert state == int(vizgrid.CellState.NEUTRAL), (factor, gr, gc, state)
    con.close()


def test_kill_points(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sel = _selection()

    # (i) after a native publish, before its coarse pass.
    tmp = tmp_path / "i"
    tmp.mkdir(parents=True, exist_ok=True)
    cfg = _cfg(tmp)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp, [("synthetic_L_fixture", 1, _geom_native(0, 64, 0, 64))])
    con = duckdb.connect(db)
    vizgrid._extents_memo.clear()
    ex = vizgrid.extents(con, "synthetic_L_fixture")
    edition = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.ensure_native(cfg, "tcl", edition, ex.windows[0]).outcome == "stored"
    for factor in FACTORS:
        state = _state(cfg, "tcl", edition, factor, 0, 0, sel, ex)
        assert state in (int(vizgrid.CellState.PARTIAL), int(vizgrid.CellState.ABSENT))
        assert state != int(vizgrid.CellState.NEUTRAL)
    # A following coarse pass restores brute force.
    for factor in FACTORS:
        vizgrid.ensure_coarse(cfg, "tcl", edition, ex.windows[0], factor)
    for factor in FACTORS:
        assert _state(cfg, "tcl", edition, factor, 0, 0, sel, ex) == int(vizgrid.CellState.NEUTRAL)
    con.close()

    # (ii) after the coarse chunk's os.replace, before its sidecar.
    cfg, con, ex, b, edition = _store(tmp_path / "ii", monkeypatch)
    sel = _selection()
    # Change the native chunk, then run a coarse pass whose sidecar publish fails.
    values = np.full((512, 512), 255, dtype=np.uint8)
    values[:64, :64] = 0
    values[0, 0] = 21
    _native_path(cfg, "tcl", edition).write_bytes(vizgrid._encode_chunk("tcl", values))

    def _fail_sidecar(*args, **kwargs):
        raise OSError("sidecar replace refused")

    monkeypatch.setattr(vizgrid_coarse_store, "_publish_sidecar_file", _fail_sidecar)
    result = vizgrid.ensure_coarse(cfg, "tcl", edition, b, 8)
    monkeypatch.undo()
    assert result.outcome == "not_stored_write_failed"
    for factor in FACTORS:
        state = _state(cfg, "tcl", edition, factor, 0, 0, sel, ex)
        assert state != int(vizgrid.CellState.NEUTRAL), factor
    # A following repair restores brute force (one positive pixel of 64 -> band 1, state 3).
    for factor in FACTORS:
        vizgrid.repair(cfg, con, "tcl", edition, factor, 0, 0)
    for factor in FACTORS:
        assert _state(cfg, "tcl", edition, factor, 0, 0, sel, ex) in (3, 4, 5)
    con.close()

    # (iii) after a clear's native fill, before the coarse rebuild.
    cfg, con, ex, b, edition = _store(tmp_path / "iii", monkeypatch)
    sel = _selection()
    fill = np.full((512, 512), 255, dtype=np.uint8)
    with vizgrid.exclusive_clear("tcl", edition):
        _native_path(cfg, "tcl", edition).write_bytes(vizgrid._encode_chunk("tcl", fill))
    for factor in FACTORS:
        state = _state(cfg, "tcl", edition, factor, 0, 0, sel, ex)
        assert state != int(vizgrid.CellState.NEUTRAL), factor
    for factor in FACTORS:
        vizgrid.repair(cfg, con, "tcl", edition, factor, 0, 0)
    for factor in FACTORS:
        assert _state(cfg, "tcl", edition, factor, 0, 0, sel, ex) == int(vizgrid.CellState.PARTIAL)
    con.close()


def test_interleavings_never_neutral_over_changed_native(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import random

    cfg, con, ex, b, edition = _store(tmp_path, monkeypatch)
    sel = _selection()
    extents = vizgrid.location_extents(_geom_native(0, 64, 0, 64))
    rng = random.Random(20261011)
    factors = (8, 16)
    codes = (0, 0, 0, 21, 25)

    def _current_values() -> np.ndarray:
        values = np.full((512, 512), 255, dtype=np.uint8)
        picks = np.array(rng.choices(codes, k=64 * 64), dtype=np.uint8)
        values[:64, :64] = picks.reshape(64, 64)
        return values

    def _publish(values: np.ndarray) -> None:
        _native_path(cfg, "tcl", edition).write_bytes(vizgrid._encode_chunk("tcl", values))

    def _coarse_pass() -> None:
        for factor in factors:
            vizgrid.ensure_coarse(cfg, "tcl", edition, b, factor)

    def _native_changed(factor: int, R: int, C: int) -> bool:
        store = vizgrid.store_dir(cfg, "tcl", edition, factor)
        status, sidecar = vizgrid._read_sidecar(store, R, C)
        if status != "ok":
            return True
        entry = sidecar.get(f"{R}_{C}")
        if entry is None:
            return True
        if entry == "damaged":
            return True
        return entry != vizgrid.native_identity(cfg, "tcl", edition, R, C, rehash=True)

    def _brute_cell(block: np.ndarray, factor: int, R: int, C: int) -> int:
        if block.size == 0:
            return int(vizgrid.CellState.ABSENT)
        calculated = block != TCL_FILL
        positive = np.isin(block, np.array(sorted(sel.tcl_codes), dtype=np.uint8))
        if positive.any():
            return int(vizgrid.CellState.POSITIVE_1)
        if calculated.all():
            return int(vizgrid.CellState.NEUTRAL)
        if calculated.any():
            return int(vizgrid.CellState.PARTIAL)
        return int(vizgrid.CellState.ABSENT)

    for _sequence in range(200):
        steps = rng.randint(1, 12)
        for _step in range(steps):
            op = rng.randrange(7)
            if op == 0:
                _publish(_current_values())
            elif op == 1:
                _coarse_pass()
            elif op == 2:
                _publish(_current_values())  # (i) native publish, no coarse pass
            elif op == 3:
                values = _current_values()
                _publish(values)

                def _fail_sidecar(*args, **kwargs):
                    raise OSError("injected sidecar failure")

                monkeypatch.setattr(vizgrid_coarse_store, "_publish_sidecar_file", _fail_sidecar)
                try:
                    _coarse_pass()
                finally:
                    monkeypatch.undo()
            elif op == 4:
                fill = np.full((512, 512), 255, dtype=np.uint8)
                with vizgrid.exclusive_clear("tcl", edition):
                    _publish(fill)
            elif op == 5:
                path = _native_path(cfg, "tcl", edition)
                if path.is_file():
                    path.unlink()
            else:
                path = _native_path(cfg, "tcl", edition)
                if path.is_file():
                    try:
                        _cp_p_replace(cfg, "tcl", edition)
                    except AssertionError:
                        pass

            for factor in factors:
                wire = vizgrid.cell_state(
                    cfg, "tcl", edition, factor, 0, 0, sel, extents
                ).wire
                decoded = vizgrid.decode_wire(wire, factor)
                if _native_changed(factor, 0, 0):
                    assert not np.any(decoded.state == int(vizgrid.CellState.NEUTRAL))
                # Brute force over the CURRENT native chunk for every cell that reads neutral.
                neutral_cells = np.argwhere(decoded.state == int(vizgrid.CellState.NEUTRAL))
                if neutral_cells.size:
                    native = vizgrid.read_native(
                        cfg, "tcl", edition, tc.NativeWindow(0, 0, 512, 512)
                    )
                    for gr, gc in neutral_cells:
                        block = native[
                            gr * factor : (gr + 1) * factor, gc * factor : (gc + 1) * factor
                        ]
                        assert _brute_cell(block, factor, 0, 0) == int(vizgrid.CellState.NEUTRAL)
                # No cell in an extent is ever 0.
                mask = extents.mask(factor, 0, 0)
                assert not np.any((decoded.state == int(vizgrid.CellState.ABSENT)) & mask)
    con.close()
