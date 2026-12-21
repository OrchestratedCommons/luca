# SPDX-License-Identifier: Apache-2.0
"""A repair turns affected rows Idle `lost`, a Tag recovers them, and the read-back's no-store path."""
from __future__ import annotations

from pathlib import Path

import pytest

from app import tier_contract as tc
from app.core import viz_status, vizgrid, vizgrid_store
from app.results import integrity
from app.results.viz_status_vocab import IDLE_LOST
from tests.core.test_vizgrid_integrity import _cp_p_replace

from tests.core.test_vizgrid_repair_queue import (
    COARSE_FACTORS,
    LIST_A,
    LIST_B,
    LIST_C,
    _PublishSpy,
    _alerts_state,
    _await,
    _cfg,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _complete_via_drain,
    _connect,
    _drain,
    _force_status,
    _geom_native,
    _inject,
    _native_chunk,
    _pin_record,
    _row,
    _seed_db,
    _seed_stores,
    _single_process,  # noqa: F401 - autouse fixture
    _sources,
    _tag,
)

pytestmark = pytest.mark.register


def _repair_with_consumer(cfg, db: str, layer: str, edition: str, factor: int = 8):
    con = _connect(db)
    try:
        return vizgrid.repair(
            cfg,
            con,
            layer,
            edition,
            factor,
            0,
            0,
            on_lost=vizgrid._lost_consumer(cfg, con, layer, edition),
        )
    finally:
        con.close()


def test_lost_when_native_deleted_or_corrupted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Cases (a) deleted and (b) corrupted native: the row is Idle `lost` BEFORE the coarse publish."""
    for case in ("a", "b"):
        root = tmp_path / case
        cfg = _cfg(root)
        _inject(monkeypatch, _sources())
        db = _seed_db(root, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
        cfg.output.duckdb_path = db
        _seed_stores(cfg)
        _complete_via_drain(cfg, db, LIST_A)
        edition = vizgrid.current_edition(cfg, "tcl")
        native = _native_chunk(cfg, "tcl", edition)
        if case == "a":
            native.unlink()
        else:
            native.write_bytes(b"garbage bytes that cannot decode")
        publish = _PublishSpy(db).install(monkeypatch)

        result = _repair_with_consumer(cfg, db, "tcl", edition)

        assert result.outcome == "repaired", (case, result.outcome)
        assert result.lost_native == ((0, 0),), (case, result.lost_native)
        row = _row(db, LIST_A)
        assert row["status"] == viz_status.IDLE, (case, row)
        assert row["failure_reason"] == IDLE_LOST, (case, row)
        assert row["viz_contract"] is None, (case, "an Idle row claims no contract")
        assert publish.events, (case, "the repair published")
        assert publish.events[0] == ("publish", viz_status.IDLE), (case, publish.events)
        if case == "b":
            assert native.read_bytes() == b"garbage bytes that cannot decode", "left in place (D :860)"
        assert _alerts_state(db, LIST_A) == integrity.COMPLETE, (case, "K9: Idle never flips alerts")


def test_retag_recovers_deleted_or_corrupted_native(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """After the repair left the row Idle lost, a Tag ends Complete and the chunk decodes."""
    for case in ("a", "b"):
        root = tmp_path / case
        cfg = _cfg(root)
        spy = _inject(monkeypatch, _sources())
        db = _seed_db(root, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
        cfg.output.duckdb_path = db
        _seed_stores(cfg)
        _complete_via_drain(cfg, db, LIST_A)
        edition = vizgrid.current_edition(cfg, "tcl")
        native = _native_chunk(cfg, "tcl", edition)
        if case == "a":
            native.unlink()
        else:
            native.write_bytes(b"garbage bytes that cannot decode")
        _repair_with_consumer(cfg, db, "tcl", edition)
        assert _row(db, LIST_A)["failure_reason"] == IDLE_LOST, case

        spy.reset()
        _tag(db, LIST_A)
        result = _drain(cfg, LIST_A)

        assert result.terminal == viz_status.COMPLETE, (case, result)
        assert _row(db, LIST_A)["viz_contract"] == vizgrid.VIZGRID_CONTRACT, case
        assert spy.opens("tcl") >= 1, (case, "the tag re-derives from the source")
        block = vizgrid.read_native(cfg, "tcl", edition, tc.NativeWindow(0, 0, 8, 8))
        assert int(block[0, 0]) != vizgrid.NATIVE_FILL["tcl"], (case, "the chunk is calculated again")
        assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"


def test_other_rows_untouched(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Only a Complete row that meets the lost chunk AND is pinned to the repaired edition moves."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    old = "b" * 16
    record = _pin_record(cfg, overrides={"tcl_year": {"source_identity": old}})
    db = _seed_db(
        tmp_path,
        [
            {"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")},
            {
                "list_id": LIST_B,
                "locations": [(1, _geom_native(0, 64, 512, 576))],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            },
            {"list_id": LIST_C, "dataset_version": record, "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": "p4-requested", "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": "p4-processing", "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": "p4-failed", "alerts_window": ("2026-01-01", "2026-06-30")},
        ],
    )
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    _complete_via_drain(cfg, db, LIST_A)
    _force_status(db, LIST_B, 1, viz_status.COMPLETE)
    _force_status(db, LIST_C, 1, viz_status.COMPLETE)
    _force_status(db, "p4-requested", 1, viz_status.REQUESTED)
    _force_status(db, "p4-processing", 1, viz_status.PROCESSING)
    _force_status(db, "p4-failed", 1, viz_status.FAILED)

    edition = vizgrid.current_edition(cfg, "tcl")
    _native_chunk(cfg, "tcl", edition).unlink()
    result = _repair_with_consumer(cfg, db, "tcl", edition)

    assert result.lost_native == ((0, 0),)
    assert (LIST_A, 1) in result.lost_footprints
    assert (LIST_B, 1) not in result.lost_footprints, "its footprint does not meet the lost chunk"
    assert _row(db, LIST_A)["failure_reason"] == IDLE_LOST
    assert _row(db, LIST_B)["status"] == viz_status.COMPLETE, "a non-meeting footprint"
    assert _row(db, LIST_C)["status"] == viz_status.COMPLETE, "a different pinned edition"
    assert _row(db, "p4-requested")["status"] == viz_status.REQUESTED
    assert _row(db, "p4-processing")["status"] == viz_status.PROCESSING
    assert _row(db, "p4-failed")["status"] == viz_status.FAILED
    assert _alerts_state(db, LIST_A) == integrity.COMPLETE


def test_untagged_location_skipped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A (List, Location) in `lost_footprints` whose row cannot be read is SKIPPED, never aborting
    the repair before it publishes."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(
        tmp_path,
        [
            {"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": "p4-untagged", "alerts_window": ("2026-01-01", "2026-06-30")},
        ],
    )
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    _complete_via_drain(cfg, db, LIST_A)
    edition = vizgrid.current_edition(cfg, "tcl")
    _native_chunk(cfg, "tcl", edition).unlink()

    real = viz_status.get_status_row

    def _raise_for_untagged(con, list_id, location_id, **kwargs):
        if str(list_id) == "p4-untagged":
            raise RuntimeError("row read failed")
        return real(con, list_id, location_id, **kwargs)

    monkeypatch.setattr(viz_status, "get_status_row", _raise_for_untagged)

    result = _repair_with_consumer(cfg, db, "tcl", edition)

    assert result.outcome == "repaired", result.outcome
    assert (LIST_A, 1) in result.lost_footprints
    assert ("p4-untagged", 1) in result.lost_footprints
    assert _row(db, LIST_A)["failure_reason"] == IDLE_LOST
    assert _row(db, "p4-untagged") is None, "no row is acquired for an untagged Location"


def test_cp_p_replacement_stays_complete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A `cp -p` replacement is re-aggregated; nothing was lost, so the row stays Complete."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    _complete_via_drain(cfg, db, LIST_A)
    edition = vizgrid.current_edition(cfg, "tcl")
    _cp_p_replace(cfg, "tcl", edition)

    # Every enabled coarse tier has a stale sidecar after the replacement; the repair re-aggregates each.
    con = _connect(db)
    try:
        for factor in COARSE_FACTORS:
            result = vizgrid.repair(
                cfg,
                con,
                "tcl",
                edition,
                factor,
                0,
                0,
                on_lost=vizgrid._lost_consumer(cfg, con, "tcl", edition),
            )
            assert result.lost_native == (), (factor, result.lost_native)
            assert result.outcome == "repaired", (factor, result.outcome)
    finally:
        con.close()

    assert _row(db, LIST_A)["status"] == viz_status.COMPLETE, "a cp -p replacement is not a loss"
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"
    assert _alerts_state(db, LIST_A) == integrity.COMPLETE


def test_old_edition_no_store_never_opens_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An old pinned edition with no store is read back only; only the CURRENT edition consults the source."""
    cfg = _cfg(tmp_path)
    spy = _inject(monkeypatch, _sources())
    old = "b" * 16
    outside = _geom_native(2000, 2048, 0, 64)  # wholly outside the current source's extent

    readback = vizgrid.read_back(cfg, "tcl", old, outside)
    assert readback.outcome == "native_incomplete", readback.outcome
    assert spy.opens("tcl") == 0, "an old pinned edition is read back only (never the current source)"

    # the CURRENT edition with no store and no overlap still reads ready
    current = vizgrid.current_edition(cfg, "tcl")
    assert vizgrid.read_back(cfg, "tcl", current, outside).outcome == "ready"

    # a source that cannot answer "the current edition" is a could-not-look, never a raise out of
    # the read-back; it falls through to `native_incomplete`.
    def _boom(*_args, **_kwargs):
        raise OSError("source unreadable")

    monkeypatch.setattr(vizgrid_store, "current_edition", _boom)
    assert vizgrid.read_back(cfg, "tcl", current, outside).outcome == "native_incomplete"


def test_queued_repair_marks_lost(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real queue: `queue_repair` -> `_run_repair` -> the `on_lost` consumer turns the row Idle lost."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    _complete_via_drain(cfg, db, LIST_A)
    edition = vizgrid.current_edition(cfg, "tcl")
    _native_chunk(cfg, "tcl", edition).unlink()

    assert vizgrid.start_executor(cfg) is True
    assert vizgrid.queue_repair(cfg, "tcl", edition, 8, 0, 0) is True
    assert _await(lambda: (_row(db, LIST_A) or {}).get("failure_reason") == IDLE_LOST), "the queued repair ran"

    row = _row(db, LIST_A)
    assert row["status"] == viz_status.IDLE, row
    assert row["failure_reason"] == IDLE_LOST, row
    assert row["viz_contract"] is None, row
