# SPDX-License-Identifier: Apache-2.0

"""The drain's epoch restarts, cancellation and restart limit, cross-List sharing and the tag timing harness."""

from __future__ import annotations

import ast
from pathlib import Path

import duckdb
import pytest

from app.core import viz_status, viz_worker, vizgrid

from tests.vizgrid_drain_support import (  # noqa: F401
    LIST_A,
    LIST_B,
    _PassSpy,
    _await_job,
    _cfg,
    _clear_module_state,
    _day,
    _digest,
    _drain,
    _geom_native,
    _inject,
    _native_chunk,
    _row,
    _seed_db,
    _single_process,
    _sources,
    _tag,
)

pytestmark = pytest.mark.register


# ── the epoch restart, the drain's own cancellation, and the ONE loop ────────────────────────────────────


def test_restart_once_complete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A clear on the same edition mid-pass restarts the pass ONCE, and the row ends Complete."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    real = vizgrid.ensure_native
    state = {"bumped": False}

    def bump_first(cfg_, layer, edition, win, **kwargs):
        if not state["bumped"]:
            state["bumped"] = True
            # exclusive_clear: the barrier and the epoch bump a Clear performs. The pixel clearing is
            # separate; the epoch is the part a RUNNING pass sees.
            with vizgrid.exclusive_clear(layer, edition):
                pass
        return real(cfg_, layer, edition, win, **kwargs)

    monkeypatch.setattr(vizgrid, "ensure_native", bump_first)
    passes = _PassSpy().install(monkeypatch, spy)
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_A)["viz_contract"] == 1
    sbtn = passes.for_layer("sbtn")
    assert len(sbtn) == 1, "the restart happens INSIDE one run_layer_pass call"
    assert sbtn[0]["restarts"] == 1, "exactly one restart"
    edition = vizgrid.current_edition(cfg, "sbtn")
    assert _native_chunk(cfg, "sbtn", edition).is_file(), "the restarted pass stored its pixels"
    assert vizgrid.read_back(cfg, "sbtn", edition, _geom_native(0, 64, 0, 64)).outcome == "ready"


def test_own_row_left_stops(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A cancel of the row's own claim stops the pass at the next layer boundary: no later write, no mark."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    real = vizgrid.run_layer_pass
    calls: list[str] = []

    def cancel_on_second(cfg_, layer, edition, win, factors, **kwargs):
        calls.append(layer)
        if len(calls) == 2:
            con = duckdb.connect(db)
            try:
                assert viz_status.cancel(con, LIST_A, 1) is True
            finally:
                con.close()
        return real(cfg_, layer, edition, win, factors, **kwargs)

    monkeypatch.setattr(vizgrid, "run_layer_pass", cancel_on_second)
    result = _drain(cfg, LIST_A)

    assert calls == ["sbtn", "jrc"], f"layer k is jrc; nothing after it may run: {calls}"
    assert result.reason == viz_worker.REASON_CANCELLED
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.IDLE, "the row stays where cancel left it"
    assert row["failure_reason"] is None and row["viz_contract"] is None
    for layer in ("tcl", "alerts"):
        assert not (vizgrid.root(cfg) / f"v{vizgrid.VIZGRID_CONTRACT}" / layer).exists(), layer


def test_restart_limit_requeues(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Restarts beyond JOB_RESTART_LIMIT leave the row Requested: never Failed, never Idle bare."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    real = vizgrid.ensure_native

    def always_bump(cfg_, layer, edition, win, **kwargs):
        vizgrid._bump_epoch(layer, edition)
        return real(cfg_, layer, edition, win, **kwargs)

    monkeypatch.setattr(vizgrid, "ensure_native", always_bump)
    passes = _PassSpy().install(monkeypatch)
    _tag(db, LIST_A)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.REQUESTED
    assert result.reason == viz_worker.REASON_REQUEUED
    row = _row(db, LIST_A)
    assert row["status"] == viz_status.REQUESTED
    assert row["failure_reason"] is None and row["viz_contract"] is None
    sbtn = passes.for_layer("sbtn")
    assert len(sbtn) == 1 and sbtn[0]["restarts"] == vizgrid.JOB_RESTART_LIMIT, sbtn


def test_one_restart_loop() -> None:
    """`run_layer_pass` is the ONLY reader of JOB_RESTART_LIMIT, and `_run_job_layer` calls it."""
    repo = Path(__file__).resolve().parents[2]
    source = (repo / "app" / "core" / "vizgrid.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    enclosing: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for child in ast.walk(node):
                if isinstance(child, ast.Name) and child.id == "JOB_RESTART_LIMIT":
                    enclosing[child.id + str(child.lineno)] = node.name
    assert enclosing, "JOB_RESTART_LIMIT must be read somewhere"
    assert set(enclosing.values()) == {"run_layer_pass"}, enclosing.values()

    job_layer = next(
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.FunctionDef) and node.name == "_run_job_layer"
    )
    assert not any(isinstance(node, ast.While) for node in ast.walk(job_layer)), "the loop moved out"
    called = {
        node.func.id
        for node in ast.walk(job_layer)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    }
    assert "run_layer_pass" in called, called

    worker = (repo / "app" / "core" / "viz_worker.py").read_text(encoding="utf-8")
    worker_reads = [
        node
        for node in ast.walk(ast.parse(worker))
        if isinstance(node, ast.Name) and node.id == "JOB_RESTART_LIMIT"
    ]
    assert worker_reads == [], "the drain must not read the job's restart limit"


# ── sharing across Lists ─────────────────────────────────────────────────────────────────────────────────


def test_work_stored_for_one_list_serves_another(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Work stored for List A serves List B: zero source opens and zero new chunk files, both ways."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    spy = _inject(monkeypatch, sources)
    geom = _geom_native(0, 64, 0, 64)
    db = _seed_db(
        tmp_path,
        [
            {"list_id": LIST_A, "locations": [(1, geom)], "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": LIST_B, "locations": [(1, geom)], "alerts_window": ("2026-01-01", "2026-06-30")},
        ],
    )
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    assert _drain(cfg, LIST_A).terminal == viz_status.COMPLETE
    root = vizgrid.root(cfg)
    before = _digest(root)
    assert before
    spy.reset()

    win = vizgrid.footprint(geom)
    con = duckdb.connect(db, read_only=True)
    try:
        editions = vizgrid.calculable_editions(vizgrid.list_pins(con, cfg, LIST_B))
        extents = vizgrid.extents(con, LIST_B)
    finally:
        con.close()
    assert vizgrid.start_executor(cfg)
    job = vizgrid.ensure_job(cfg, LIST_B, 1, win, 16, editions)
    _await_job(job)
    selection = vizgrid.default_selection(2025, _day(2026, 6, 30))
    states = vizgrid.cell_state(
        cfg, "tcl", vizgrid.current_edition(cfg, "tcl"), 16, 0, 0, selection, extents
    )
    assert states.wire is not None
    assert job.persist == "stored" and not job.tiles
    assert spy.opens() == 0, spy.calls
    assert _digest(root) == before, "B's open + cells read writes no new chunk file"

    _tag(db, LIST_B)
    result = _drain(cfg, LIST_B)

    assert result.terminal == viz_status.COMPLETE
    assert _row(db, LIST_B)["viz_contract"] == 1
    assert spy.opens() == 0, "B's tag reuses the store: no source open"
    assert _digest(root) == before, "B's tag writes no new chunk file"
