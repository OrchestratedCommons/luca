# SPDX-License-Identifier: Apache-2.0

"""The calculation executor, the job table J, the oracle's totality and read order.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`).
Every store lives under a tmp `cache_dir`; no test opens the served state.
"""
from __future__ import annotations

import time
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import hydrate, vizgrid
from app.results import schema

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"

_CHUNK_CACHE: dict = {}


@pytest.fixture(autouse=True)
def _clear_module_state():
    """The module's own process state (the extents memo, J, the executor) must not leak between tests."""
    vizgrid._extents_memo.clear()
    # Tolerant on purpose: an older build has no job table yet, and the
    # failure must be each test's OWN, not a fixture that cannot run there.
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    _CHUNK_CACHE.clear()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    vizgrid._extents_memo.clear()
    # Tolerant on purpose: an older build has no job table yet, and the
    # failure must be each test's OWN, not a fixture that cannot run there.
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    _CHUNK_CACHE.clear()


@pytest.fixture(autouse=True)
def _single_process(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)


def _cfg(
    tmp_path: Path,
    *,
    tier_factors=(1, 8, 16, 64),
    grid_store_max_gb: float = 2.0,
    jit_cache_mb: int = 256,
    jit_workers: int = 2,
) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "src"),
            uris={
                "tcl_year": "tcl.zarr",
                "int_dist": "alerts.zarr",
                "sbtn_area": "sbtn.zarr",
                "jrc_area": "jrc.zarr",
            },
            cache_dir=str(tmp_path / "cache"),
        ),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(
            tier_factors=list(tier_factors),
            grid_store_max_gb=grid_store_max_gb,
            jit_cache_mb=jit_cache_mb,
            jit_workers=jit_workers,
        ),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((nrows, ncols), dtype="float32"))},
        coords={"y": y, "x": x},
    )


def _alert_source(nrows: int = 1024, ncols: int = 1024) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _sources(nrows: int = 1024, ncols: int = 1024) -> dict:
    return {
        TCL_KEY: _band_source(nrows, ncols),
        ALERTS_KEY: _alert_source(nrows, ncols),
        SBTN_KEY: _band_source(nrows, ncols),
        JRC_KEY: _band_source(nrows, ncols),
    }


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> None:
    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)


def _day(year: int, month: int, day: int) -> int:
    return (date(year, month, day) - EPOCH).days


def _geom_native(row0: int, row1: int, col0: int, col1: int) -> str:
    west = -180.0 + col0 * PITCH
    east = -180.0 + col1 * PITCH
    north = 90.0 - row0 * PITCH
    south = 90.0 - row1 * PITCH
    return (
        '{"type":"Polygon","coordinates":[['
        f"[{west},{south}],[{east},{south}],[{east},{north}],[{west},{north}],[{west},{south}]"
        "]]}"
    )


def _seed_db(
    tmp_path: Path,
    *,
    list_id: str = "synthetic-list-fixture",
    locations: list[tuple[int, str | None]] | None = None,
    dataset_version: str | None = None,
    alerts_window: tuple[str, str] | None = None,
) -> str:
    path = str(tmp_path / "results.duckdb")
    Path(tmp_path).mkdir(parents=True, exist_ok=True)
    rows = locations if locations is not None else [(1, _geom_native(0, 64, 0, 64))]
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [list_id, "n", len(rows), ["post2020", "alerts"], "COMPLETE", dataset_version],
        )
        for loc_id, geom in rows:
            con.execute(
                "INSERT INTO post2020_results "
                "(list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [list_id, loc_id, 0, "n", "ok", geom],
            )
        if alerts_window is not None:
            for loc_id, _geom in rows:
                con.execute(
                    "INSERT INTO alerts_results (list_id, location_id, status, window_start, window_end) "
                    "VALUES (?, ?, ?, ?, ?)",
                    [list_id, loc_id, "ok", alerts_window[0], alerts_window[1]],
                )
    finally:
        con.close()
    return path


def _extents(db: str, list_id: str):
    con = duckdb.connect(db)
    try:
        return vizgrid.extents(con, list_id)
    finally:
        con.close()


def _digest(root: Path) -> dict[str, str]:
    import hashlib

    out: dict[str, str] = {}
    if not root.is_dir():
        return out
    for path in sorted(root.rglob("*")):
        if path.is_file():
            out[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


class _Clock:
    """An injectable clock for J's lifetime (`vizgrid._now`)."""

    def __init__(self, start: float = 1_000_000.0) -> None:
        self.now = float(start)

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += float(seconds)


def _await_job(job: vizgrid.Job, timeout: float = 120.0) -> vizgrid.Job:
    deadline = time.time() + timeout
    while job.state == vizgrid.JOB_COMPUTING and time.time() < deadline:
        time.sleep(0.01)
    assert job.state != vizgrid.JOB_COMPUTING, job.layer_outcomes
    return job


def _word(states: vizgrid.CellStates, gr: int, gc: int, factor: int) -> int:
    decoded = vizgrid.decode_wire(
        np.array([[int(states.wire[gr % vizgrid.CHUNK, gc % vizgrid.CHUNK])]], dtype=np.uint16), factor
    )
    return int(decoded.state[0, 0])


# ── the storage limit and J (the pass computes, the write is skipped) ──────────────────────────────────────


def test_job_storage_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    tcl[0:8, 0:8] = 21.0  # a seeded 2021 loss pixel in Location 1's footprint
    tcl[0:8, 128:136] = 21.0  # ... and one in Location 2's footprint (never stored: its publish is refused)
    db = _seed_db(
        tmp_path,
        locations=[(1, _geom_native(0, 64, 0, 64)), (2, _geom_native(0, 64, 128, 192))],
    )
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win1 = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    win2 = vizgrid.footprint(_geom_native(0, 64, 128, 192))

    assert vizgrid.start_executor(cfg)
    job1 = _await_job(
        vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win1, 16, (("tcl", edition),))
    )
    assert job1.state == "ready" and job1.persist == "stored" and not job1.tiles
    root = vizgrid.root(cfg)
    before = _digest(root)
    assert before, "the store must hold at least one chunk file"

    # The limit is set BELOW the store's size: the pass is refused, its tiles go to J, nothing is removed.
    cfg.viz.grid_store_max_gb = 1e-9
    job2 = _await_job(
        vizgrid.ensure_job(cfg, "synthetic-list-fixture", 2, win2, 16, (("tcl", edition),))
    )
    assert job2.state == "ready", job2.layer_outcomes
    assert job2.persist == "session_only"
    assert job2.layer_outcomes["tcl"] == "session_only"
    assert job2.tiles, "a refused publish keeps its computed tiles in J"
    assert any(key[2] == 1 for key in job2.tiles), "the native tiles are held"
    assert any(key[2] == 16 for key in job2.tiles), "the requested tier's tiles are held"
    assert _digest(root) == before, "nothing under vizgrid/ may change on a refused publish"

    # The oracle serves the J tiles to a request carrying the job: the seeded pixel is positive.
    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    with_j = vizgrid.cell_state(
        cfg, "tcl", edition, 16, 0, 0, sel, ex, j_tiles=job2.tiles
    )
    without_j = vizgrid.cell_state(cfg, "tcl", edition, 16, 0, 0, sel, ex)
    assert _word(with_j, 0, 8, 16) in (3, 4, 5), "the seeded 2021 pixel is positive through J"
    assert _word(without_j, 0, 8, 16) != _word(with_j, 0, 8, 16), "the store alone does not have it"

    # ── the disk reserve is the same refusal, by its own cause ──
    cfg.viz.grid_store_max_gb = 2.0
    real_low_disk = vizgrid.zarr_store._low_disk
    monkeypatch.setattr(vizgrid.zarr_store, "_low_disk", lambda *a, **k: True)
    keep: dict = {}
    native = vizgrid.ensure_native(cfg, "tcl", edition, win2, keep=keep)
    assert native.outcome == "not_stored_disk_reserve"
    assert keep, "a reserve refusal keeps the pass's unpublished tiles"
    coarse = vizgrid.ensure_coarse(cfg, "tcl", edition, win2, 16, keep=keep)
    assert coarse.outcome == "not_stored_disk_reserve"
    assert any(key[2] == 16 for key in keep)
    # restore ONLY this patch. `monkeypatch.undo()` would also revert `_inject` and the autouse
    # `WEB_CONCURRENCY` delenv, so later steps would run against the real environment.
    monkeypatch.setattr(vizgrid.zarr_store, "_low_disk", real_low_disk)

    # ── the storage limit names its own repair outcome ──
    store = vizgrid.store_dir(cfg, "tcl", edition, 16)
    chunk = vizgrid._coarse_chunk_path(store, 0, 0)
    if chunk.is_file():
        chunk.unlink()
    cfg.viz.grid_store_max_gb = 1e-9
    repaired = vizgrid.repair(cfg, None, "tcl", edition, 16, 0, 0)
    assert repaired.outcome == "not_repaired_storage_limit"


# ── J's isolation, lifetime, cap, join and edge months ─────────────────────────────────────────────────────


def test_job_isolation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, grid_store_max_gb=1e-9)
    sources = _sources()
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    db = _seed_db(tmp_path)
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    assert vizgrid.start_executor(cfg)
    job = _await_job(vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),)))
    assert job.tiles

    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.default_selection(2025, _day(2026, 6, 30))
    served = vizgrid.cell_state(cfg, "tcl", edition, 16, 0, 0, sel, ex, j_tiles=job.tiles)
    store_only = vizgrid.cell_state(cfg, "tcl", edition, 16, 0, 0, sel, ex)
    assert _word(served, 0, 0, 16) in (3, 4, 5)
    assert _word(store_only, 0, 0, 16) != _word(served, 0, 0, 16)

    # Only the job's own List sees it, and only while the id is held.
    assert vizgrid.job_for("synthetic-list-fixture", job.job_id) is job
    assert vizgrid.job_for("synthetic-other-list-fixture", job.job_id) is None
    assert vizgrid.job_for("synthetic-list-fixture", "synthetic-unknown-job-fixture") is None


def test_job_lifetime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clock = _Clock()
    monkeypatch.setattr(vizgrid, "_now", clock)
    cfg = _cfg(tmp_path, grid_store_max_gb=1e-9)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path)
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    assert vizgrid.start_executor(cfg)

    # 600 s after finishing.
    first = _await_job(vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),)))
    assert vizgrid.job_for("synthetic-list-fixture", first.job_id) is first
    clock.advance(601.0)
    assert vizgrid.job_for("synthetic-list-fixture", first.job_id) is None

    # 120 s after the last read.
    second = _await_job(vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),)))
    assert vizgrid.job_for("synthetic-list-fixture", second.job_id) is second
    clock.advance(121.0)
    assert vizgrid.job_for("synthetic-list-fixture", second.job_id) is None

    # A computing job does not end. Insert it DIRECTLY: a job really submitted to the executor
    # could have its `finished_at` set by the worker's `finally` after this test clears it, making the
    # assertion racy.
    computing = vizgrid.Job(
        job_id="synthetic-computing-job-fixture",
        list_id="synthetic-list-fixture",
        location_id=1,
        factor=16,
        editions=(("tcl", edition),),
        state=vizgrid.JOB_COMPUTING,
        created_at=clock.now,
        last_read_at=clock.now,
    )
    vizgrid._jobs[computing.job_id] = computing
    clock.advance(1_000_000.0)
    assert vizgrid.job_for("synthetic-list-fixture", computing.job_id) is not None


def test_oldest_finished_job_dropped_first_under_cap(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The cap rule itself: the OLDEST FINISHED job's tiles are dropped first, under a 1 MB cap.

    The tiles are set directly (a job's byte footprint is the only thing the cap reads) so the rule is
    tested without paying for two real multi-megabyte stores.
    """
    cfg = _cfg(tmp_path, jit_cache_mb=1)
    clock = _Clock()
    monkeypatch.setattr(vizgrid, "_now", clock)

    def _finished(job_id: str, finished_at: float, payload: bytes) -> vizgrid.Job:
        job = vizgrid.Job(
            job_id=job_id,
            list_id="synthetic-list-fixture",
            location_id=1,
            factor=16,
            editions=(("tcl", "0" * 16),),
            state=vizgrid.JOB_READY,
            finished_at=finished_at,
            last_read_at=finished_at,
            tiles={("tcl", "0" * 16, 16, 0, 0): payload},
        )
        vizgrid._jobs[job_id] = job
        vizgrid._job_index[vizgrid._job_key(job)] = job_id
        return job

    older = _finished("synthetic-older-job-fixture", clock.now - 20.0, b"o" * (700 * 1024))
    newer = _finished("synthetic-newer-job-fixture", clock.now - 10.0, b"n" * (700 * 1024))
    vizgrid._enforce_job_cap(cfg)
    assert not older.tiles, "the oldest finished job's tiles go first"
    assert vizgrid.job_for("synthetic-list-fixture", older.job_id) is None, "its next read is expired"
    assert newer.tiles, "a newer job survives"
    assert vizgrid.job_for("synthetic-list-fixture", newer.job_id) is newer


def test_job_join(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, grid_store_max_gb=1e-9)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path)
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "tcl")
    win = vizgrid.footprint(_geom_native(0, 64, 0, 64))
    assert vizgrid.start_executor(cfg)
    first = vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),))
    second = vizgrid.ensure_job(cfg, "synthetic-list-fixture", 1, win, 16, (("tcl", edition),))
    assert first.job_id == second.job_id, "the same key is joined, never duplicated"
    assert len([job for job in vizgrid._jobs.values() if job.list_id == "synthetic-list-fixture"]) == 1


def test_partial_edge_month_coarse_cell_positive(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A J coarse cell positive only through a partial edge month is positive; a neighbour's stored cell
    in the same coarse chunk still shows through the overlay."""
    cfg = _cfg(tmp_path)
    sources = _sources(ncols=2048)
    _inject(monkeypatch, sources)
    alerts = sources[ALERTS_KEY]
    adates = alerts["alert_date"].values
    aconf = alerts["confidence"].values
    # The neighbour's stored positive: a full selected month (2026-02), 16 coarse cells away at f64.
    adates[0, 1024] = _day(2026, 2, 5)
    aconf[0, 1024] = 3.0  # class "high"
    db = _seed_db(tmp_path, locations=[(1, _geom_native(0, 64, 0, 1088))])
    cfg.output.duckdb_path = db
    edition = vizgrid.current_edition(cfg, "alerts")
    ex = _extents(db, "synthetic-list-fixture")
    sel = vizgrid.selection_from_date_filter(
        _date_filter(_day(2026, 1, 10), _day(2026, 3, 14)),
        default=vizgrid.default_selection(2025, _day(2026, 10, 8)),
    )

    # Phase 1: store the neighbour's cell through a normal pass over its own native chunk.
    neighbour_win = tc.NativeWindow(0, 1024, 64, 1088)
    assert vizgrid.ensure_native(cfg, "alerts", edition, neighbour_win).outcome == "stored"
    assert vizgrid.ensure_coarse(cfg, "alerts", edition, neighbour_win, 64).outcome == "stored"

    # Phase 2: the target pixel (an edge month) exists only in J, and the publish is refused.
    adates[0, 0] = _day(2026, 3, 14)
    aconf[0, 0] = 3.0
    cfg.viz.grid_store_max_gb = 1e-9
    target_win = tc.NativeWindow(0, 0, 64, 64)
    keep: dict = {}
    assert vizgrid.ensure_native(cfg, "alerts", edition, target_win, keep=keep).outcome == (
        "not_stored_storage_limit"
    )
    assert vizgrid.ensure_coarse(cfg, "alerts", edition, target_win, 64, keep=keep).outcome == (
        "not_stored_storage_limit"
    )
    assert (("alerts", edition, 64, 0, 0)) in keep

    with_j = vizgrid.cell_state(cfg, "alerts", edition, 64, 0, 0, sel, ex, j_tiles=keep)
    without_j = vizgrid.cell_state(cfg, "alerts", edition, 64, 0, 0, sel, ex)
    assert _word(with_j, 0, 0, 64) in (3, 4, 5), "the edge-month cell is positive, never neutral"
    assert _word(without_j, 0, 0, 64) != _word(with_j, 0, 0, 64)
    assert _word(with_j, 0, 16, 64) in (3, 4, 5), "the neighbour's stored cell shows through the overlay"


def _date_filter(lo: int, hi: int):
    from app.core import gridcells

    return gridcells.DateFilter(tcl_codes=None, alert_day_lo=int(lo), alert_day_hi=int(hi))


# ── the oracle is total, and reads the tile before the provenance check ────────────────────────────────────


# ── the epoch restart loop ─────────────────────────────────────────────────────────────────────────────────


# ── the executor's lifecycle (the switch and the multi-worker gate) ────────────────────────────────────────


# ── `Job.tiles` is published copy-on-write (a reader's snapshot is never mutated) ──────────────────────────


# ── a refused native pass forces the coarse pass of the same layer to be keep-only ─────────────────────────
