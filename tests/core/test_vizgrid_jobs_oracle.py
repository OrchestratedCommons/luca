# SPDX-License-Identifier: Apache-2.0
"""The oracle is total and reads the tile before the provenance check; the epoch restart; the executor; and native-always-built."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from app import tier_contract as tc
from app.core import vizgrid, vizgrid_coarse_store, vizgrid_native, vizgrid_publish

from tests.core.test_vizgrid_jobs import (
    JRC_KEY,
    TCL_KEY,
    _Clock,
    _await_job,
    _cfg,
    _clear_module_state,  # noqa: F401 - autouse fixture
    _day,
    _extents,
    _geom_native,
    _inject,
    _seed_db,
    _single_process,  # noqa: F401 - autouse fixture
    _sources,
    _word,
)


def test_total_state_for_overcovered_and_zero_coverage_cells(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A tile with `cov > f^2`, and one positive with `cov == 0`, give state 6; other cells keep their word."""
    cfg = _cfg(tmp_path)
    db = _seed_db(tmp_path, locations=[(1, _geom_native(0, 64, 0, 64))])
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    layout = vizgrid.lane_layout("tcl", tcl_last_code=25)
    vizgrid._create_coarse_store(cfg, "tcl", edition, 64, layout)
    lanes = np.zeros((vizgrid.CHUNK, vizgrid.CHUNK, len(layout.names)), dtype=np.uint32)
    lane = layout.names.index
    f2 = 64 * 64
    lanes[0, 0, lane("cov")] = f2 + 1  # cov > f^2, nothing positive
    lanes[0, 1, lane("cov")] = 0  # positive with cov == 0
    lanes[0, 1, lane("ymask")] = np.uint32(1 << (21 - 1))  # loss year 2021
    lanes[0, 2, lane("cov")] = f2  # a correct neutral cell
    tile = vizgrid.CoarseTile(64, 0, 0, lanes, layout)
    assert (
        vizgrid.write_coarse_chunk(
            cfg, "tcl", edition, 64, 0, 0, tile, {}, epoch=vizgrid.current_epoch("tcl", edition)
        )
        == "stored"
    )
    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    states = vizgrid.cell_state(cfg, "tcl", edition, 64, 0, 0, sel, ex)  # must not raise
    decoded = vizgrid.decode_wire(states.wire, 64)
    assert int(decoded.state[0, 0]) == int(vizgrid.CellState.RECHECKING)
    assert int(decoded.coverage[0, 0]) == 0
    assert int(decoded.state[0, 1]) == int(vizgrid.CellState.RECHECKING)
    assert int(decoded.state[0, 2]) == int(vizgrid.CellState.NEUTRAL)
    assert int(decoded.coverage[0, 2]) == 100


def test_read_order(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A native chunk replaced AFTER the tile read and BEFORE the provenance check gives state 6 over it."""
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    db = _seed_db(tmp_path, locations=[(1, _geom_native(0, 64, 0, 64))])
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = tc.NativeWindow(0, 0, 64, 64)
    tiers = vizgrid.ensure_tiers(cfg, "tcl", edition, win)
    assert tiers[64].outcome in ("stored", "already_stored")

    native_chunk = vizgrid.store_dir(cfg, "tcl", edition, 1) / "c" / "0" / "0"
    assert native_chunk.is_file()
    real_read_coarse = vizgrid_coarse_store.read_coarse
    swapped: list[bool] = []

    def _read_then_swap(*args, **kwargs):
        tile = real_read_coarse(*args, **kwargs)
        if not swapped:
            swapped.append(True)
            native_chunk.write_bytes(b"a different native chunk, replaced after the tile read")
        return tile

    monkeypatch.setattr(vizgrid_coarse_store, "read_coarse", _read_then_swap)
    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    states = vizgrid.cell_state(cfg, "tcl", edition, 64, 0, 0, sel, ex)
    assert swapped, "the test must have replaced the native chunk between the two reads"
    decoded = vizgrid.decode_wire(states.wire, 64)
    # Native chunk (0, 0) covers coarse cells [0, 8) x [0, 8) at f64: every one of them is re-checking.
    assert int(decoded.state[0, 0]) == int(vizgrid.CellState.RECHECKING)
    assert int(decoded.state[7, 7]) == int(vizgrid.CellState.RECHECKING)
    assert int(decoded.state[8, 8]) != int(vizgrid.CellState.RECHECKING)


def test_epoch_restart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    db = _seed_db(
        tmp_path,
        locations=[(1, _geom_native(0, 64, 0, 64)), (2, _geom_native(0, 64, 128, 192))],
    )
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    win2 = vizgrid.footprint(_geom_native(0, 64, 128, 192))
    assert vizgrid.start_executor(cfg)

    events: list[str] = []
    real_copy = vizgrid.read_source_copy
    real_publish = vizgrid._publish_chunk_file
    bumped: list[bool] = []

    def _copy_once(layer, ds, extent, w):
        if layer == "tcl":
            events.append("read")
            if not bumped:
                bumped.append(True)
                with vizgrid.exclusive_clear("tcl", edition):
                    pass
        return real_copy(layer, ds, extent, w)

    def _publish(store, R, C, chunk, layer):
        events.append("publish")
        return real_publish(store, R, C, chunk, layer)

    monkeypatch.setattr(vizgrid_native, "read_source_copy", _copy_once)
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", _publish)
    job = _await_job(vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),)))
    assert job.restarts["tcl"] == 1, "one clear mid-pass restarts the pass once"
    assert job.state == "ready" and job.persist == "stored"
    assert not job.tiles, "the restarted pass published its tiles"
    assert (vizgrid.store_dir(cfg, "tcl", edition, 1) / "c" / "0" / "0").is_file(), "M's pixels are stored"
    # (b) no chunk was written between the epoch bump and the restart: the first publish comes after the
    # second source read (the fresh pass), and the bump is the first event of all.
    assert events[0] == "read"
    second_read = events.index("read", 1)
    assert events.index("publish") > second_read, events

    # (c) a clear on four passes in a row leaves the last pass's tiles in J, session_only. The second
    # Location's footprint has no stored chunk, so every attempt really meets the epoch change.
    events.clear()

    def _copy_every(layer, ds, extent, w):
        if layer == "tcl":
            with vizgrid.exclusive_clear("tcl", edition):
                pass
        return real_copy(layer, ds, extent, w)

    monkeypatch.setattr(vizgrid_native, "read_source_copy", _copy_every)
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", real_publish)
    job2 = _await_job(
        vizgrid.ensure_job(cfg, "synthetic-list-fixture", 2, win2, 16, (("tcl", edition),))
    )
    assert job2.restarts["tcl"] == 3
    assert job2.persist == "session_only"
    assert job2.layer_outcomes["tcl"] == "session_only"
    assert job2.tiles, "the last pass's tiles stay in J"


def test_executor_created_and_shut_down_by_lifespan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import render as render_mod

    # The lifespan creates an executor of `jit_workers` threads and shuts it down at exit.
    cfg_on = _cfg(tmp_path / "on", jit_workers=3)
    db = _seed_db(tmp_path / "on")
    cfg_on.output.duckdb_path = db
    monkeypatch.setattr(deps, "get_config", lambda: cfg_on)
    app_on = create_app()
    app_on.dependency_overrides[render_mod.get_config] = lambda: cfg_on
    with TestClient(app_on) as client:
        assert vizgrid.executor_ready()
        assert vizgrid._executor is not None
        # ThreadPoolExecutor spawns threads lazily, so the pool's OWN bound is the assertion.
        assert vizgrid._executor._max_workers == 3
    assert vizgrid._executor is None, "the lifespan shuts the executor down"

    # WEB_CONCURRENCY > 1: no executor (the multi-worker gate), and ensure refuses by name.
    cfg_multi = _cfg(tmp_path / "multi")
    cfg_multi.output.duckdb_path = _seed_db(tmp_path / "multi")
    monkeypatch.setattr(deps, "get_config", lambda: cfg_multi)
    monkeypatch.setenv("WEB_CONCURRENCY", "2")
    app_multi = create_app()
    app_multi.dependency_overrides[render_mod.get_config] = lambda: cfg_multi
    with TestClient(app_multi) as client:
        assert vizgrid._executor is None
        response = client.post("/api/lists/synthetic-list-fixture/locations/1/viz/ensure?factor=16")
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "executor_unavailable"


def test_tiles_published_as_new_snapshots(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A reader holding `job.tiles` never sees it mutated in place.

    The cells route reads `j_tiles = job_obj.tiles` and then iterates it in `cell_state`; J's writers
    (`_run_job_layer`, `_expire_jobs`, `_enforce_job_cap`) run on other threads. If they
    `update()` / `clear()` that very dict, a reader iterating it raises `RuntimeError: dictionary
    changed size during iteration` and the published snapshot is emptied under it. The discipline here
    is copy-on-write: every write SWAPS a new dict under `_jobs_guard`; a published dict is immutable.
    """
    import threading

    cfg = _cfg(tmp_path, jit_cache_mb=1)
    clock = _Clock()
    monkeypatch.setattr(vizgrid, "_now", clock)

    edition = "0" * 16
    job = vizgrid.Job(
        job_id="synthetic-snapshot-job-fixture",
        list_id="synthetic-list-fixture",
        location_id=1,
        factor=16,
        editions=(("tcl", edition),),
        state=vizgrid.JOB_READY,
        finished_at=clock.now,
        last_read_at=clock.now,
        tiles={("tcl", edition, 16, 0, index): b"x" * 8 for index in range(4096)},
    )
    vizgrid._jobs[job.job_id] = job
    vizgrid._job_index[vizgrid._job_key(job)] = job.job_id

    # What the route holds: a reference to the published dict, which it then iterates.
    snapshot = job.tiles
    before = dict(snapshot)

    errors: list[BaseException] = []
    stop = threading.Event()

    def _reader() -> None:
        try:
            while not stop.is_set():
                # The exact reader that would fail: `_keep_native_keys` iterates the dict.
                vizgrid._keep_native_keys(snapshot, "tcl", edition)
                sum(len(payload) for payload in snapshot.values())
        except BaseException as exc:  # noqa: BLE001 — the race under test
            errors.append(exc)

    reader = threading.Thread(target=_reader, daemon=True)
    reader.start()
    try:
        # The two real J writers that run outside the worker thread.
        vizgrid._expire_jobs(clock.now + vizgrid.JOB_FINISHED_TTL_S + 1.0)
        vizgrid._enforce_job_cap(cfg)
    finally:
        stop.set()
        reader.join(timeout=5.0)

    assert not errors, f"a reader saw the published dict change under it: {errors!r}"
    assert job.tiles is not snapshot, "a write must PUBLISH a new dict, never mutate the readable one"
    assert snapshot == before, "the snapshot a reader holds must stay exactly as published"
    assert job.tiles == {}, "the expired job's tiles are the new (empty) published dict"


def test_native_refusal_forces_coarse_keep_only(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """After a refused native pass, the coarse pass never publishes.

    The two passes carry DIFFERENT `incoming` estimates (native: 512x512x1 per native chunk; coarse:
    512x512xlanes x 4 per coarse chunk), so a footprint spanning many native chunks under one coarse
    chunk can have its native publish refused while the coarse pass alone is admitted. `ensure_coarse`
    then reads the J-only native tiles (their store path is None, so `native_identity` is 'absent') and
    would publish a coarse chunk with 'absent' sidecar entries; `check_provenance` compares 'absent'
    against 'absent' and passes it, so the store would serve, to every session, a result built from
    native pixels that were never stored.

    The ratio is real here: at f8 a 1536x1536 window meets 9 native chunks under ONE coarse chunk for
    the 2-lane jrc layer, so native incoming (9 x 512 x 512 x 1 = 2,359,296 B) exceeds a 2,200,000 B
    limit while coarse incoming (1 x 512 x 512 x 2 x 4 = 2,097,152 B) fits it. The coarse chunk
    must stay in J and nothing is written.
    """
    limit_bytes = 2_200_000
    cfg = _cfg(tmp_path, tier_factors=(1, 8), grid_store_max_gb=limit_bytes / 1024 ** 3)
    sources = _sources(nrows=1536, ncols=1536)
    _inject(monkeypatch, sources)
    sources[JRC_KEY]["band_data"].values[0:8, 0:8] = 1.0  # a seeded positive
    db = _seed_db(tmp_path, locations=[(1, _geom_native(0, 1536, 0, 1536))])
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "jrc")
    win = vizgrid.footprint(_geom_native(0, 1536, 0, 1536))
    assert len(vizgrid.chunks_meeting(win)) == 9
    assert len(vizgrid.chunks_meeting(win, 8)) == 1
    assert vizgrid._storage_limit_bytes(cfg) >= 2_097_152, "the coarse pass must be admitted"
    assert vizgrid._storage_limit_bytes(cfg) < 2_359_296, "the native pass must be refused"

    assert vizgrid.start_executor(cfg)
    job = _await_job(
        vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 8, (("jrc", edition),))
    )
    assert job.state == "ready", job.layer_outcomes
    assert job.persist == "session_only"
    assert job.layer_outcomes["jrc"] == "session_only"

    # Nothing was persisted: no coarse store, no chunk file, no sidecar.
    store = vizgrid.store_dir(cfg, "jrc", edition, 8)
    assert not vizgrid.store_exists(cfg, "jrc", edition, 8), "no coarse store may be created"
    assert not vizgrid._coarse_chunk_path(store, 0, 0).is_file()
    assert not vizgrid._sidecar_path(store, 0, 0).is_file()

    assert any(key[2] == 1 for key in job.tiles), "the refused native tiles are held in J"
    assert any(key[2] == 8 for key in job.tiles), "the keep-only coarse tiles are held in J"

    # The J tiles serve the session: the seeded positive is positive through the J coarse tile.
    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    with_j = vizgrid.cell_state(cfg, "jrc", edition, 8, 0, 0, sel, ex, j_tiles=job.tiles)
    without_j = vizgrid.cell_state(cfg, "jrc", edition, 8, 0, 0, sel, ex)
    assert _word(with_j, 0, 0, 8) in (3, 4, 5), "the J coarse tile carries the seeded positive"
    assert _word(without_j, 0, 0, 8) != _word(with_j, 0, 0, 8), "the store alone does not have it"


# ── native is always calculated ────────────────────────────────────────────────────────────────────────────
#
# Every ensure builds native for the Location's footprint before any coarse tier. The
# consequence the PDF depends on: a view that was only ever drawn COARSE (the forced-Auto state) still
# leaves the Location's native cells readable, so the export can print 1x. The case below ensures at 8 (the factor a
# forced-Auto view asks for) and then reads factor 1 from the store.
def test_native_max_native_built_by_a_coarse_ensure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0  # positive, inside B
    # A SECOND positive, in the source but OUTSIDE footprint B (chunk (1, 1) is native rows/cols 512..1023),
    # so the negative control below can tell "B was not computed" from "the read was unconditional": the
    # ensure must not copy it, and if it did the control's assertion would go RED.
    sources[TCL_KEY]["band_data"].values[512:520, 512:520] = 21.0
    db = _seed_db(tmp_path)
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    assert vizgrid.start_executor(cfg)

    # THE COARSE ENSURE ONLY: nothing in this case ever asks for factor 1. `tiles` is NOT asserted here: it holds
    # only the UNSTORED (session-only) bytes, and this case wants the STORE — the persistent native cells the PDF
    # reads. The job's state is what says the pass finished.
    job = _await_job(vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 8, (("tcl", edition),)))
    assert job.state == vizgrid.JOB_READY, (job.state, job.layer_outcomes)

    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))

    # NATIVE (factor 1) cells of footprint B ARE readable: the ensure built native first, so the PDF's 1x figure
    # exists in a state the screen never drew.
    native = _word(vizgrid.cell_state(cfg, "tcl", edition, 1, 0, 0, sel, ex), 0, 0, 1)
    assert native in (3, 4, 5), native

    # NEGATIVE CONTROL in the same invocation: chunk (1, 1) is OUTSIDE the ensured footprint B, and the source
    # holds a positive pixel there, so a native read that had been copied (or were unconditional) WOULD read
    # positive and this control WOULD fail. It reads absent instead, which is what makes the assertion above a
    # claim about B's native cells rather than about `cell_state` answering positively everywhere. (A tree that
    # ensured only the coarse tier would fail the assertion above.)
    far = _word(vizgrid.cell_state(cfg, "tcl", edition, 1, 1, 1, sel, ex), 512, 512, 1)
    assert far not in (3, 4, 5), far
