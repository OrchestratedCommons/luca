# SPDX-License-Identifier: Apache-2.0

"""The repair queue and the `lost` consumer.

The ONE queue for provenance-check failures and the `on_lost` consumer: a cells request that serves a
stored coarse chunk whose provenance check fails queues exactly one repair per (chunk, sidecar identity);
the repair turns every affected Complete row Idle `lost` BEFORE it publishes; a Tag re-derives the damaged
native from the source and the row reaches Complete again.

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`), as in the other
vizgrid suites. Every store lives under a tmp `cache_dir`; no test opens the served state.

Names that may be absent from an older build (`vizgrid.queue_repair`,
`vizgrid._repair_memo`, `CellStates.provenance_failed`, the `not_repaired_store_mismatch` token) are reached
through the module object so each test fails on ITS OWN assertion or call, not on a collection error.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig, VizWorkerConfig
from app.core import hydrate, viz_status, viz_worker, vizgrid, vizgrid_coarse_store, vizgrid_publish, vizgrid_repair
from app.results import dbconnect, integrity, schema
from app.results.viz_status_vocab import IDLE_LOST

pytestmark = pytest.mark.register

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
FACTORS = (1, 8, 16, 64)
COARSE_FACTORS = (8, 16, 64)
LIST_A = "synthetic-p4-a"
LIST_B = "synthetic-p4-b"
LIST_C = "synthetic-p4-c"
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
SBTN_KEY = "sbtn_area_zarr"
JRC_KEY = "jrc_area_zarr"


@pytest.fixture(autouse=True)
def _clear_module_state():
    """vizgrid's process state (memos, epochs, the executor) must not leak between tests."""
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_repair_memo", set()).clear()
    vizgrid._epochs.clear()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_repair_memo", set()).clear()
    vizgrid._epochs.clear()


@pytest.fixture(autouse=True)
def _single_process(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)


# ── fixtures and helpers ──────────────────────────────────────────────────────────────────────────────────


def _cfg(
    tmp_path: Path,
    *,
    tier_factors=FACTORS,
    grid_store_max_gb: float = 2.0,
    timeout: int = 600,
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
        ),
        viz_worker=VizWorkerConfig(per_location_timeout_s=timeout),
    )


def _coords(nrows: int, ncols: int) -> tuple[np.ndarray, np.ndarray]:
    y = 90.0 - (np.arange(nrows) + 0.5) * PITCH
    x = -180.0 + (np.arange(ncols) + 0.5) * PITCH
    return y, x


def _band_source(nrows: int = 1024, ncols: int = 1024, *, value: float = 0.0) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.full((nrows, ncols), value, dtype="float32"))},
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


def _sources() -> dict:
    return {
        TCL_KEY: _band_source(),
        ALERTS_KEY: _alert_source(),
        SBTN_KEY: _band_source(),
        JRC_KEY: _band_source(),
    }


class _SourceSpy:
    """The ONE source open (`hydrate._open_layer_store`), counted per dataset key."""

    def __init__(self, sources: dict) -> None:
        self.sources = sources
        self.calls: list[str] = []

    def __call__(self, cfg, ds_key, *, local_first=False, snapshot_out=None):
        self.calls.append(str(ds_key))
        value = self.sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    def opens(self, layer: str | None = None) -> int:
        if layer is None:
            return len(self.calls)
        key = vizgrid.LAYER_DS_KEYS[layer]
        return sum(1 for call in self.calls if call == key)

    def reset(self) -> None:
        self.calls.clear()


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> _SourceSpy:
    spy = _SourceSpy(sources)
    monkeypatch.setattr(hydrate, "_open_layer_store", spy)
    return spy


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


def _pin_record(cfg, *, overrides: dict | None = None) -> str:
    """A `lists.dataset_version` record pinning every layer to the CURRENT edition."""
    payload = {
        "tcl_year": {"source_identity": vizgrid.current_edition(cfg, "tcl")},
        "int_dist": {"source_identity": vizgrid.current_edition(cfg, "alerts")},
        "sbtn_area": {"source_identity": vizgrid.current_edition(cfg, "sbtn")},
        "jrc_area": {"source_identity": vizgrid.current_edition(cfg, "jrc")},
        "__vintage__": {
            "schema": 1,
            "recorded_at": "2026-01-01T00:00:00Z",
            "profile": {"name": "__latest__"},
        },
    }
    for key, value in (overrides or {}).items():
        if value is None:
            payload.pop(key, None)
        else:
            payload[key] = value
    return json.dumps(payload)


def _seed_db(tmp_path: Path, specs: list[dict], *, name: str = "results.duckdb") -> str:
    """A display DB with one `lists` row per spec, its post2020_results rows and its alerts rows."""
    path = str(tmp_path / name)
    Path(tmp_path).mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        for spec in specs:
            rows = spec.get("locations") or [(1, _geom_native(0, 64, 0, 64))]
            con.execute(
                "INSERT INTO lists (list_id, name, location_count, analyses, status, dataset_version) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    spec["list_id"],
                    "n",
                    len(rows),
                    spec.get("analyses", ["post2020", "alerts"]),
                    "COMPLETE",
                    spec.get("dataset_version"),
                ],
            )
            for loc_id, geom in rows:
                con.execute(
                    "INSERT INTO post2020_results "
                    "(list_id, location_id, load_order, name, status, geometry_geojson) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    [spec["list_id"], loc_id, 0, "n", "ok", geom],
                )
                if spec.get("alerts_window"):
                    con.execute(
                        "INSERT INTO alerts_results "
                        "(list_id, location_id, status, window_start, window_end) "
                        "VALUES (?, ?, ?, ?, ?)",
                        [spec["list_id"], loc_id, "ok", spec["alerts_window"][0], spec["alerts_window"][1]],
                    )
    finally:
        con.close()
    return path


def _connect(db: str) -> duckdb.DuckDBPyConnection:
    return duckdb.connect(db)


def _tag(db: str, list_id: str, loc_id: int = 1) -> None:
    """Requested through the status module's OWN transition (never a hand-written UPDATE)."""
    con = _connect(db)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
    finally:
        con.close()


def _force_status(db: str, list_id: str, loc_id: int, status: str) -> None:
    """Seed a row in `status` through the status module's own transitions."""
    con = _connect(db)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
        if status == viz_status.REQUESTED:
            return
        assert viz_status.claim_processing(con, list_id, loc_id) is True
        if status == viz_status.PROCESSING:
            return
        if status == viz_status.COMPLETE:
            assert viz_status.mark_complete(
                con, list_id, loc_id, viz_contract=vizgrid.VIZGRID_CONTRACT
            )
            return
        if status == viz_status.FAILED:
            assert viz_status.mark_failed(
                con, list_id, loc_id, error_message="seeded", failure_reason="total_fail"
            )
            return
        raise AssertionError(f"unhandled seeded status {status!r}")
    finally:
        con.close()


def _row(db: str, list_id: str, loc_id: int = 1) -> dict | None:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        cur = con.execute(
            "SELECT status, failure_reason, error_message, viz_contract, version_date "
            "FROM viz_status WHERE list_id = ? AND location_id = ?",
            [list_id, loc_id],
        )
        cols = [d[0] for d in cur.description]
        fetched = cur.fetchone()
        return dict(zip(cols, fetched)) if fetched else None
    finally:
        con.close()


def _alerts_state(db: str, list_id: str, loc_id: int = 1) -> str:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        return integrity.resolve_object_state(con, list_id, loc_id, analysis="alerts")
    finally:
        con.close()


def _native_chunk(cfg, layer: str, edition: str, R: int = 0, C: int = 0) -> Path:
    return vizgrid.store_dir(cfg, layer, edition, 1) / "c" / str(int(R)) / str(int(C))


def _sidecar(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._sidecar_path(vizgrid.store_dir(cfg, layer, edition, int(factor)), R, C)


def _seed_stores(cfg, geom: str | None = None) -> None:
    """Build every covered layer's native + tiers through the PLAIN pass (a pre-existing store)."""
    win = vizgrid.footprint(geom or _geom_native(0, 64, 0, 64))
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        vizgrid.ensure_tiers(cfg, layer, edition, win)


def _drain(cfg, list_id: str, loc_id: int = 1):
    return viz_worker.drain_one(cfg, list_id, loc_id)


def _complete_via_drain(cfg, db: str, list_id: str, loc_id: int = 1) -> None:
    _tag(db, list_id, loc_id)
    result = _drain(cfg, list_id, loc_id)
    assert result.terminal == viz_status.COMPLETE, result


def _selection() -> vizgrid.Selection:
    return vizgrid.default_selection(2025, _day(2026, 10, 8))


class _FakeExecutor:
    """A submit-only executor: `queue_repair`'s dedup memo is exercised with no repair actually run."""

    def __init__(self) -> None:
        self.submitted: list[tuple] = []

    def submit(self, fn, *args, **kwargs):
        self.submitted.append((fn, args, kwargs))
        return None

    def shutdown(self, *args, **kwargs):  # the fixture's teardown calls this
        return None


class _LostWriter:
    """A chunk publish that REPORTS success and persists nothing."""

    def __init__(self, *, layers=None, times: int | None = 1) -> None:
        self.layers = set(layers) if layers else None
        self.times = times
        self.calls: list[tuple[str, int, int]] = []
        self.swallowed = 0

    def install(self, monkeypatch: pytest.MonkeyPatch):
        real = vizgrid._publish_chunk_file

        def publish(store, R, C, chunk, layer):
            self.calls.append((layer, int(R), int(C)))
            if (self.layers is None or layer in self.layers) and (
                self.times is None or self.swallowed < self.times
            ):
                self.swallowed += 1
                return
            return real(store, R, C, chunk, layer)

        monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", publish)
        return self


class _PublishSpy:
    """`_publish_coarse_chunk_file` seen from outside, with the row status it observed at publish."""

    def __init__(self, db: str) -> None:
        self.db = db
        self.events: list[tuple[str, str | None]] = []

    def install(self, monkeypatch: pytest.MonkeyPatch):
        real = vizgrid._publish_coarse_chunk_file
        spy = self

        def publish(store, R, C, tile):
            # The repair's own RW connection is open on this thread, so this read uses the process-wide
            # connection helper (never a second plain `duckdb.connect`).
            con = dbconnect.connect(spy.db, read_only=True, retry_s=2.0)
            try:
                fetched = con.execute(
                    "SELECT status FROM viz_status WHERE list_id=? AND location_id=?",
                    [LIST_A, 1],
                ).fetchone()
            finally:
                con.close()
            spy.events.append(("publish", fetched[0] if fetched else None))
            return real(store, R, C, tile)

        monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", publish)
        return self


def _cells_build(cfg, db: str, list_id: str, factor: int, geom: str) -> dict:
    """The cells route's own chunk builder for one factor (the site that queues a repair)."""
    from app.api.routers import render as render_mod

    con = duckdb.connect(db)
    try:
        ex = vizgrid.extents(con, list_id)
        pins = vizgrid.list_pins(con, cfg, list_id)
    finally:
        con.close()
    win = vizgrid.footprint(geom)
    return render_mod._viz_layer_chunks(cfg, int(factor), win, _selection(), ex, pins, None)


def _corrupt_native(cfg, layer: str, edition: str, R: int = 0, C: int = 0) -> Path:
    path = _native_chunk(cfg, layer, edition, R, C)
    assert path.is_file(), f"expected a native chunk at {path}"
    path.write_bytes(b"garbage bytes that cannot decode")
    return path


# ── the repair advisories ────────────────────────────────────────────────────────────────────────────────


def test_no_sidecar_reports_lost(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """With the sidecar missing and a native chunk deleted, repair reports the lost footprint."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _native_chunk(cfg, "tcl", edition).unlink()
    _sidecar(cfg, "tcl", edition, 8).unlink()
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "sidecar_missing"

    seen: list[tuple] = []
    con = _connect(db)
    try:
        result = vizgrid.repair(
            cfg, con, "tcl", edition, 8, 0, 0, on_lost=lambda lost: seen.append(tuple(lost))
        )
    finally:
        con.close()

    assert result.outcome == "repaired", result.outcome
    assert result.lost_native == ((0, 0),)
    assert (LIST_A, 1) in result.lost_footprints
    assert seen == [((LIST_A, 1),)]
    assert vizgrid.check_provenance(cfg, "tcl", edition, 8, 0, 0).status == "ok"


def test_store_mismatch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A coarse `store_mismatch` answers its OWN token with `detail` set."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    store = vizgrid.store_dir(cfg, "tcl", edition, 8)
    # The sidecar is removed so `repair` does not short-circuit to `nothing_to_repair` (which needs a
    # usable sidecar and a present tile); native stays intact, so nothing is lost.
    _sidecar(cfg, "tcl", edition, 8).unlink()
    path = store / "zarr.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["attributes"]["vizgrid_contract"] = 99  # a coarse-store identity mismatch
    path.write_text(json.dumps(document), encoding="utf-8")

    con = _connect(db)
    try:
        result = vizgrid.repair(cfg, con, "tcl", edition, 8, 0, 0)
    finally:
        con.close()

    assert result.outcome == "not_repaired_store_mismatch", result.outcome
    assert result.detail, "F6: the coarse result's detail is carried through"


# ── the queue, its dedup key, and the drain's lost-layer repairs ───────────────────────────────────────────


def test_cells_queue_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A cells request over a stored coarse chunk with a provenance failure queues exactly one repair."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _corrupt_native(cfg, "tcl", edition)

    fake = _FakeExecutor()
    monkeypatch.setattr(vizgrid, "_executor", fake)
    vizgrid._repair_memo.clear()

    _cells_build(cfg, db, LIST_A, 64, _geom_native(0, 64, 0, 64))
    keys = {(k[0], k[2], k[3], k[4]) for k in vizgrid._repair_memo}
    assert keys == {("tcl", 64, 0, 0)}, vizgrid._repair_memo
    assert len(fake.submitted) == 1

    # a repeat request with the SAME sidecar identity queues none
    _cells_build(cfg, db, LIST_A, 64, _geom_native(0, 64, 0, 64))
    assert len(vizgrid._repair_memo) == 1
    assert len(fake.submitted) == 1


def test_finished_not_requeued(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A key that finished with `nothing_to_repair` or a `not_repaired_*` answer is not queued again."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")

    fake = _FakeExecutor()
    monkeypatch.setattr(vizgrid, "_executor", fake)
    vizgrid._repair_memo.clear()

    # (i) nothing_to_repair: a healthy chunk
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    con = _connect(db)
    try:
        result = vizgrid.repair(cfg, con, "tcl", edition, 64, 0, 0)
    finally:
        con.close()
    assert result.outcome == "nothing_to_repair", result.outcome
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is False

    # (ii) a not_repaired_* answer that publishes nothing leaves the identity too
    _sidecar(cfg, "tcl", edition, 16).unlink()
    assert vizgrid.queue_repair(cfg, "tcl", edition, 16, 0, 0) is True

    def _fail(*args, **kwargs):
        raise OSError("replace refused")

    monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", _fail)
    con = _connect(db)
    try:
        result2 = vizgrid.repair(cfg, con, "tcl", edition, 16, 0, 0)
    finally:
        con.close()
    assert result2.outcome == "not_repaired_write_failed", result2.outcome
    assert vizgrid.queue_repair(cfg, "tcl", edition, 16, 0, 0) is False


def test_new_identity_queues(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A repair that PUBLISHES writes a new sidecar, so a later failure on that chunk queues again."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _corrupt_native(cfg, "tcl", edition)

    fake = _FakeExecutor()
    monkeypatch.setattr(vizgrid, "_executor", fake)
    vizgrid._repair_memo.clear()

    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    con = _connect(db)
    try:
        result = vizgrid.repair(cfg, con, "tcl", edition, 64, 0, 0)
    finally:
        con.close()
    assert result.outcome == "repaired", result.outcome
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    assert len(vizgrid._repair_memo) == 2


def test_no_executor(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """With no executor nothing is queued, and the cells still arrive as wire state 6 (gray)."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _corrupt_native(cfg, "tcl", edition)

    assert vizgrid._executor is None
    vizgrid._repair_memo.clear()
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is False
    assert vizgrid._repair_memo == set()

    _cells_build(cfg, db, LIST_A, 64, _geom_native(0, 64, 0, 64))
    assert vizgrid._repair_memo == set()

    con = _connect(db)
    try:
        ex = vizgrid.extents(con, LIST_A)
    finally:
        con.close()
    states = vizgrid.cell_state(cfg, "tcl", edition, 64, 0, 0, _selection(), ex)
    assert states.provenance_failed is True
    decoded = vizgrid.decode_wire(np.array([[int(states.wire[0, 0])]], dtype=np.uint16), 64)
    assert decoded.state[0, 0] == int(vizgrid.CellState.RECHECKING)


def test_drain_queues(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A drain layer that ends `lost` queues one repair per enabled factor for the covering coarse chunk;
    a second such drain with the same identities queues none."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    _LostWriter(layers={"tcl"}, times=None).install(monkeypatch)

    fake = _FakeExecutor()
    monkeypatch.setattr(vizgrid, "_executor", fake)
    vizgrid._repair_memo.clear()

    result = _drain(cfg, LIST_A)
    assert result.terminal == viz_status.IDLE
    assert result.reason == IDLE_LOST
    edition = vizgrid.current_edition(cfg, "tcl")
    keys = {(k[0], k[1], k[2], k[3], k[4]) for k in vizgrid._repair_memo}
    assert keys == {("tcl", edition, factor, 0, 0) for factor in COARSE_FACTORS}, keys
    assert len(fake.submitted) == len(COARSE_FACTORS)

    _tag(db, LIST_A)
    result2 = _drain(cfg, LIST_A)
    assert result2.reason == IDLE_LOST
    assert len(vizgrid._repair_memo) == len(COARSE_FACTORS)
    assert len(fake.submitted) == len(COARSE_FACTORS)


def test_queue_error_still_lost(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A `queue_repair` error in the drain's lost branch never turns the layer into Failed."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _tag(db, LIST_A)
    _LostWriter(layers={"tcl"}, times=None).install(monkeypatch)

    def _boom(*args, **kwargs):
        raise ValueError("factor is not in viz.tier_factors")

    monkeypatch.setattr(vizgrid, "queue_repair", _boom)

    result = _drain(cfg, LIST_A)

    assert result.terminal == viz_status.IDLE, result
    assert result.reason == IDLE_LOST, result
    assert _row(db, LIST_A)["failure_reason"] == IDLE_LOST
    assert _alerts_state(db, LIST_A) == integrity.COMPLETE, "K9: a queue error is not a failure"


def test_failed_job_requeues(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A job whose repair RAISES has not answered, so its key is discarded and the next request
    with the same sidecar identity queues one repair again (queue_repair -> executor -> _run_repair)."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _corrupt_native(cfg, "tcl", edition)

    def _raise(*args, **kwargs):
        raise OSError("transient failure: dbconnect.connect timed out")

    monkeypatch.setattr(vizgrid_repair, "repair", _raise)
    vizgrid._repair_memo.clear()
    assert vizgrid.start_executor(cfg) is True
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    # the queued job raises in the executor body: its key must NOT stay deduped (a job that raised has
    # not answered). The real executor runs it; the memo empties when `_run_repair` discards the key.
    assert _await(lambda: not vizgrid._repair_memo, timeout=15.0), (
        "F1: a raised job's key is discarded"
    )
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True


def test_answered_job_not_requeued(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A job that ANSWERS keeps its key - checked through the real queue path, not a direct
    `repair()` call (a healthy chunk answers `nothing_to_repair`)."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")

    done = threading.Event()
    real_repair = vizgrid.repair

    def _answer(*args, **kwargs):
        try:
            return real_repair(*args, **kwargs)
        finally:
            done.set()

    monkeypatch.setattr(vizgrid_repair, "repair", _answer)
    vizgrid._repair_memo.clear()
    assert vizgrid.start_executor(cfg) is True
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    assert _await(done.is_set, timeout=30.0), "the queued job answered"
    # the job answered `nothing_to_repair`: the same sidecar identity is not queued again
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is False


def test_relost_after_publish_requeues(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """After a repair PUBLISHES (a new sidecar), the queued `missing` key is stale; a second loss
    of the sidecar queues again instead of colliding with the fixed fallback identity."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _seed_db(tmp_path, [{"list_id": LIST_A, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    _seed_stores(cfg)
    edition = vizgrid.current_edition(cfg, "tcl")
    _corrupt_native(cfg, "tcl", edition)
    sidecar = _sidecar(cfg, "tcl", edition, 64)
    sidecar.unlink()
    assert vizgrid._sidecar_identity(vizgrid.store_dir(cfg, "tcl", edition, 64), 0, 0) == "missing"

    vizgrid._repair_memo.clear()
    assert vizgrid.start_executor(cfg) is True
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True
    # the job published a new sidecar: the queued 'missing' key is stale and is dropped
    assert _await(lambda: not vizgrid._repair_memo, timeout=30.0), "F2: the stale key is dropped"
    assert sidecar.is_file(), "the job published a new sidecar (the identity changed)"

    # delete the rebuilt sidecar: the 'missing' identity must not collide with the first loss
    sidecar.unlink()
    assert vizgrid.queue_repair(cfg, "tcl", edition, 64, 0, 0) is True


# ── repair makes rows Idle `lost`, and a Tag recovers them ─────────────────────────────────────────────────


# ── the read-back's no-store path ─────────────────────────────────────────────────────────────────────────


def _await(cond, timeout: float = 30.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if cond():
            return True
        time.sleep(0.02)
    return False
