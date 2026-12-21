# SPDX-License-Identifier: Apache-2.0

"""The drain's outcome mapping: one terminal state per cause (storage full, unavailable versions, failures, timeout, no-overlap footprints)."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core import viz_status, viz_worker, vizgrid, vizgrid_store
from app.results import integrity
from app.results.viz_status_vocab import IDLE_STORAGE_FULL

from tests.vizgrid_drain_support import (  # noqa: F401
    ALERTS_KEY,
    LIST_A,
    TCL_KEY,
    _LostWriter,
    _alerts_state,
    _cfg,
    _clear_module_state,
    _digest,
    _drain,
    _geom_native,
    _inject,
    _mismatch_store,
    _pin_record,
    _row,
    _seed_db,
    _single_process,
    _sources,
    _tag,
)

pytestmark = pytest.mark.register


# ── the outcome mapping, one terminal per cause ──────────────────────────────────────────────────────────


def test_storage_full(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The limit below usage: Idle storage_full, nothing evicted or written, the alerts state unchanged."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_A,
                "locations": [(1, _geom_native(0, 64, 0, 64)), (2, _geom_native(0, 64, 128, 192))],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            }
        ],
    )
    cfg.output.duckdb_path = db
    _tag(db, LIST_A, 1)
    assert _drain(cfg, LIST_A, 1).terminal == viz_status.COMPLETE
    root = vizgrid.root(cfg)
    before = _digest(root)
    assert before, "the first tag must have written something"
    alerts_before = _alerts_state(db, LIST_A, 2)

    cfg.viz.grid_store_max_gb = 1e-9
    _tag(db, LIST_A, 2)
    result = _drain(cfg, LIST_A, 2)

    assert result.terminal == viz_status.IDLE
    assert result.reason == IDLE_STORAGE_FULL
    row = _row(db, LIST_A, 2)
    assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_STORAGE_FULL
    assert _digest(root) == before, "a refusal evicts nothing and writes nothing"
    assert _alerts_state(db, LIST_A, 2) == alerts_before


def test_version_unavailable_edition(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A pinned OLD edition whose store is not ready: Idle version_unavailable:edition_not_current."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    old = "b" * 16
    record = _pin_record(
        cfg,
        overrides={"int_dist": {"source_identity": old, "upstream_updatetime": "2025-05-01T00:00:00Z"}},
    )
    db = _seed_db(
        tmp_path,
        [{"list_id": LIST_A, "dataset_version": record, "alerts_window": ("2026-01-01", "2026-06-30")}],
    )
    cfg.output.duckdb_path = db
    vizgrid._create_store(cfg, "alerts", old, vizgrid.source_extent(sources[ALERTS_KEY]), None)
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.IDLE
    assert result.reason == "version_unavailable:edition_not_current"
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.IDLE
    assert row["failure_reason"] == "version_unavailable:edition_not_current"
    assert row["version_date"] == "2025-05-01T00:00:00Z", "A-7: the pin's date"
    assert spy.opens("alerts") == 0, "an edition that is no longer current is read back only"


def test_old_edition_stored_complete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The same pinned old edition, FULLY stored: Complete, with zero source opens."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    old = "b" * 16
    record = _pin_record(
        cfg,
        overrides={"int_dist": {"source_identity": old, "upstream_updatetime": "2025-05-01T00:00:00Z"}},
    )
    db = _seed_db(
        tmp_path,
        [{"list_id": LIST_A, "dataset_version": record, "alerts_window": ("2026-01-01", "2026-06-30")}],
    )
    cfg.output.duckdb_path = db
    # Build the old edition's store LEGITIMATELY: for its own pass it WAS the current edition.
    real_current = vizgrid.current_edition
    monkeypatch.setattr(
        vizgrid_store,
        "current_edition",
        lambda cfg_, layer: old if layer == "alerts" else real_current(cfg_, layer),
    )
    vizgrid.ensure_tiers(cfg, "alerts", old, vizgrid.footprint(_geom_native(0, 64, 0, 64)))
    monkeypatch.setattr(vizgrid_store, "current_edition", real_current)
    opens_after_seed = spy.opens("alerts")

    _tag(db, LIST_A)
    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_A)["viz_contract"] == 1
    assert spy.opens("alerts") == opens_after_seed, "a stored old edition needs no source open"


def test_version_unavailable_source(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A source that cannot be opened: Idle version_unavailable:source_unreadable."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources, fail_for={TCL_KEY})
    db = _seed_db(
        tmp_path,
        [{"list_id": LIST_A, "dataset_version": _pin_record(cfg), "alerts_window": ("2026-01-01", "2026-06-30")}],
    )
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.IDLE
    assert result.reason == "version_unavailable:source_unreadable"
    row = _row(db, LIST_A)
    assert row["failure_reason"] == "version_unavailable:source_unreadable"
    assert row["version_date"] is None, "no pin date for a latest_unrecorded layer"


def test_outcome_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A genuine calculation error: Failed partial_fail naming the layer; every layer -> total_fail."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_A,
                "locations": [(1, _geom_native(0, 64, 0, 64)), (2, _geom_native(0, 64, 128, 192))],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            }
        ],
    )
    cfg.output.duckdb_path = db
    _mismatch_store(cfg, "tcl", vizgrid.current_edition(cfg, "tcl"))

    _tag(db, LIST_A, 1)
    partial = _drain(cfg, LIST_A, 1)

    assert partial.terminal == viz_status.FAILED
    assert partial.reason == viz_worker.REASON_PARTIAL_FAIL
    row = _row(db, LIST_A, 1)
    assert row["failure_reason"] == "partial_fail"
    assert "tcl" in (row["error_message"] or ""), row["error_message"]

    for layer in ("sbtn", "jrc", "alerts"):
        _mismatch_store(cfg, layer, vizgrid.current_edition(cfg, layer))
    _tag(db, LIST_A, 2)
    total = _drain(cfg, LIST_A, 2)

    assert total.terminal == viz_status.FAILED
    assert total.reason == viz_worker.REASON_TOTAL_FAIL
    assert _row(db, LIST_A, 2)["failure_reason"] == "total_fail"


def test_unpinned_layer_skipped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A layer with no pin entry (`not_captured`, edition null) is skipped, and nothing is written for it."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    record = _pin_record(cfg, overrides={"jrc_area": None})
    db = _seed_db(
        tmp_path,
        [{"list_id": LIST_A, "dataset_version": record, "alerts_window": ("2026-01-01", "2026-06-30")}],
    )
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert spy.opens("jrc") == 0, "a skipped layer never opens its source"
    assert not (vizgrid.root(cfg) / f"v{vizgrid.VIZGRID_CONTRACT}" / "jrc").exists()
    for layer in ("sbtn", "tcl", "alerts"):
        assert (vizgrid.root(cfg) / f"v{vizgrid.VIZGRID_CONTRACT}" / layer).is_dir(), layer


def test_outcome_precedence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The precedence over mixed layer results: requeue > storage_full, and failed > lost."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_A,
                "locations": [(1, _geom_native(0, 64, 0, 64)), (2, _geom_native(0, 64, 128, 192))],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            }
        ],
    )
    cfg.output.duckdb_path = db

    # (1) a layer that keeps meeting a clear epoch (requeue) beside layers refused by the storage limit
    # (storage_full): the row goes back to Requested, not Idle storage_full.
    real_native = vizgrid.ensure_native

    def bump_sbtn(cfg_, layer, edition, win, **kwargs):
        if layer == "sbtn":
            vizgrid._bump_epoch(layer, edition)
        return real_native(cfg_, layer, edition, win, **kwargs)

    monkeypatch.setattr(vizgrid, "ensure_native", bump_sbtn)
    cfg.viz.grid_store_max_gb = 1e-9
    _tag(db, LIST_A, 2)
    requeued = _drain(cfg, LIST_A, 2)

    assert requeued.terminal == viz_status.REQUESTED
    assert requeued.reason == viz_worker.REASON_REQUEUED
    assert _row(db, LIST_A, 2)["status"] == viz_status.REQUESTED

    # (2) a FAILED layer beside a LOST one: Failed partial_fail wins.
    monkeypatch.setattr(vizgrid, "ensure_native", real_native)
    cfg.viz.grid_store_max_gb = 2.0
    _mismatch_store(cfg, "sbtn", vizgrid.current_edition(cfg, "sbtn"))
    _LostWriter(layers={"tcl"}, times=None).install(monkeypatch)
    _tag(db, LIST_A, 1)
    failed = _drain(cfg, LIST_A, 1)

    assert failed.terminal == viz_status.FAILED
    assert failed.reason == viz_worker.REASON_PARTIAL_FAIL
    row = _row(db, LIST_A, 1)
    assert row["failure_reason"] == "partial_fail"
    assert "sbtn" in (row["error_message"] or ""), row["error_message"]


def test_outcome_timeout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The per-Location deadline ends Failed timeout."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)

    # Patch the WORKER's own clock (`viz_worker._now`), never `time.monotonic` process-wide. A
    # process-wide patch also moves `_try_claim_inflight`'s claim stamp, so the tick the deadline is
    # computed from would not be the tick this test hands it. Two ticks suffice: the deadline, then the
    # check past it.
    ticks = [1000.0, 5000.0]
    state = {"index": 0}

    def clock() -> float:
        value = ticks[min(state["index"], len(ticks) - 1)]
        state["index"] += 1
        return value

    monkeypatch.setattr(viz_worker, "_now", clock)
    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.FAILED
    assert result.reason == viz_worker.REASON_TIMEOUT
    assert _row(db, LIST_A)["failure_reason"] == "timeout"


def test_no_overlap_footprint_no_store_complete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A footprint wholly OUTSIDE the source extent, with NO store yet, reads ready and ends Complete.

    The layer's pass answers `stored` without creating a store (nothing to copy); the read-back must not
    treat a missing store as `native_incomplete` with an EMPTY `native_not_ready`, or the row would end
    Idle `lost` while the same Location ends Complete once any other Location has created that store (the
    terminal would depend on tag order).
    """
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    outside = _geom_native(2000, 2048, 0, 64)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_A,
                "locations": [(1, outside)],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            }
        ],
    )
    cfg.output.duckdb_path = db

    # no store exists for ANY layer before the tag
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        assert not (vizgrid.store_dir(cfg, layer, edition, 1) / "zarr.json").is_file(), layer

    _tag(db, LIST_A)
    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.COMPLETE
    assert row["viz_contract"] == vizgrid.VIZGRID_CONTRACT
    assert row["failure_reason"] is None
    assert _alerts_state(db, LIST_A) == integrity.COMPLETE

    # the read-back rule itself, still with no store: nothing to calculate there, nothing to store
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        assert vizgrid.read_back(cfg, layer, edition, outside).outcome == "ready", layer
        assert not (vizgrid.store_dir(cfg, layer, edition, 1) / "zarr.json").is_file(), layer


def test_no_overlap_footprint_store_present_complete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The SAME outside footprint after another Location created the store ends Complete — one rule.

    Tag order must not decide the terminal: Location 2 (inside the extent) tags first and creates every
    layer's store, then Location 1 (wholly outside) tags and must reach the same Complete terminal the
    no-store case reaches.
    """
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    outside = _geom_native(2000, 2048, 0, 64)
    inside = _geom_native(0, 64, 0, 64)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_A,
                "locations": [(1, outside), (2, inside)],
                "alerts_window": ("2026-01-01", "2026-06-30"),
            }
        ],
    )
    cfg.output.duckdb_path = db

    _tag(db, LIST_A, 2)
    assert _drain(cfg, LIST_A, 2).terminal == viz_status.COMPLETE
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        assert (vizgrid.store_dir(cfg, layer, edition, 1) / "zarr.json").is_file(), layer
        assert vizgrid.read_back(cfg, layer, edition, outside).outcome == "ready", layer

    # the store now exists for every layer, so the outside Location needs NO source open and creates
    # no store file of its own.
    root = vizgrid.root(cfg)
    before = _digest(root)
    spy.reset()
    _tag(db, LIST_A, 1)
    result = _drain(cfg, LIST_A, 1)

    assert result.terminal == viz_status.COMPLETE
    row = _row(db, LIST_A, 1)
    assert row["status"] == viz_status.COMPLETE
    assert row["viz_contract"] == vizgrid.VIZGRID_CONTRACT
    assert row["failure_reason"] is None
    assert spy.opens() == 0, f"a stored no-overlap layer opens no source: {spy.calls}"
    assert _digest(root) == before, "a no-overlap layer creates no store file"


def test_source_crs_outcomes_are_failure_class() -> None:
    """The source CRS refusal tokens are named in the drain and job failure vocabularies."""
    for name in ("source_crs_unreadable", "source_area_crs"):
        assert name in vizgrid.PASS_FAILURE_OUTCOMES
        assert name in vizgrid.JOB_FAILED_OUTCOMES
    assert set(vizgrid.PASS_FAILURE_OUTCOMES) <= set(vizgrid.JOB_FAILED_OUTCOMES)
