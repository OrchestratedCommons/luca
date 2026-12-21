# SPDX-License-Identifier: Apache-2.0

"""The clear core: Location Clear, List Clear, Hard clear, app-wide clear, and the two user-initiated clears.

The four clear operations of `app/core/vizgrid.py` over whole f64 cells of `footprint(L)`: Location and
List Clear (the keep-set is every OTHER display-DB Location's footprint on the same edition), Hard clear
behind the `overlap_changed` consent, the app-wide rename, and the two user-initiated clears of earlier-format
and damaged files. Clear never touches the source store, the `post2020_results` / `alerts_results` rows or the
hydrated windows directory; the tests that snapshot them assert it (`test_location_keeps_shared`).

Synthetic sources are injected at the existing source open (`hydrate._open_layer_store`), as in the other vizgrid
suites. Every store lives under a tmp `cache_dir`; no test opens the served state.

Names that may be absent from an older build (`vizgrid.clear_locations`, `vizgrid.clear_overlap`,
`vizgrid.clear_all`, `vizgrid.clear_earlier_format`, `vizgrid.clear_damaged`, `vizgrid.ClearResult`) are reached
through the module object, so each test fails on ITS OWN call or assertion and never on a collection error.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig, VizWorkerConfig
from app.core import hydrate, viz_status, vizgrid
from app.results import dbconnect, integrity, schema
from app.results.viz_status_vocab import IDLE_CLEARED, IDLE_LOST

pytestmark = pytest.mark.register

PITCH = tc.LATTICE_PITCH_DEG
EPOCH = date(2014, 12, 31)
FACTORS = (1, 8, 16, 64)
COARSE_FACTORS = (8, 16, 64)
SNAP = tc.FOOTPRINT_SNAP_FACTOR
TCL_KEY = "tcl_zarr"

LIST_X = "synthetic-clear-x"
LIST_Y = "synthetic-clear-y"
LIST_Z = "synthetic-clear-z"
LIST_V = "synthetic-clear-v"
LIST_W = "synthetic-clear-w"
NAMES = {
    LIST_X: "synthetic-clear-x-name",
    LIST_Y: "synthetic-clear-y-name",
    LIST_Z: "synthetic-clear-z-name",
    LIST_V: "synthetic-clear-v-name",
    LIST_W: "synthetic-clear-w-name",
}
# A List pinned to an edition that is NOT the one the store holds (its overlap keeps nothing).
OTHER_EDITION = "deadbeefdeadbeef"

# The Location/List Clear geometry, in whole f64 cells: L covers [0,32)^2, M [0,16)^2 (List X), N [16,32)^2
# (List Y) and P [0,16)^2 on ANOTHER edition (List Z). Every tier in {8, 16, 64} then has a coarse cell
# wholly over kept pixels and one wholly over removed pixels.
L_ROWS, L_COLS = 32, 32
HALF = 16


@pytest.fixture(autouse=True)
def _clear_module_state():
    """vizgrid's process state (memos, barriers, epochs) must not leak between tests."""
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    vizgrid._epochs.clear()
    vizgrid._barriers.clear()
    yield
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    vizgrid._epochs.clear()
    vizgrid._barriers.clear()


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


def _pattern(nrows: int, ncols: int) -> np.ndarray:
    """A per-pixel distinct value in the TCL code range the COARSE tier can represent (codes 1..25, the
    encoding ceiling), so a byte-identity check is not trivial and the aggregation counts every pixel."""
    rows = np.arange(nrows)[:, None]
    cols = np.arange(ncols)[None, :]
    return (((rows * 7 + cols * 13) % 25) + 1).astype("float32")


def _band_source(nrows: int = 4096, ncols: int = 4096, *, value: float | None = None) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    data = (
        np.full((nrows, ncols), float(value), dtype="float32")
        if value is not None
        else _pattern(nrows, ncols)
    )
    return xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})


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


def _geom_cells(row0: int, row1: int, col0: int, col1: int) -> str:
    """The same rectangle, in whole f64 cells (so `footprint` snaps to exactly these cells)."""
    return _geom_native(row0 * SNAP, row1 * SNAP, col0 * SNAP, col1 * SNAP)


def _pin(cfg, *, tcl: str | None = None, alerts: str | None = None) -> str:
    """A `lists.dataset_version` record. Only the named layers are pinned; every other layer reads
    `not_captured` (edition null) and is skipped by the plan."""
    payload: dict = {
        "__vintage__": {
            "schema": 1,
            "recorded_at": "2026-01-01T00:00:00Z",
            "profile": {"name": "__latest__"},
        }
    }
    if tcl is not None:
        payload["tcl_year"] = {"source_identity": tcl}
    if alerts is not None:
        payload["int_dist"] = {"source_identity": alerts}
    return json.dumps(payload)


def _seed_db(tmp_path: Path, specs: list[dict], *, name: str = "results.duckdb") -> str:
    """A display DB with one `lists` row per spec and its `post2020_results` / `alerts_results` rows."""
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
                    spec.get("name") or spec["list_id"],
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
                con.execute(
                    "INSERT INTO alerts_results "
                    "(list_id, location_id, status, window_start, window_end) "
                    "VALUES (?, ?, ?, ?, ?)",
                    [spec["list_id"], loc_id, "ok", date(2021, 1, 1), date(2026, 1, 1)],
                )
    finally:
        con.close()
    return path


def _connect(db: str) -> duckdb.DuckDBPyConnection:
    return duckdb.connect(db)


def _day(year: int, month: int, day: int) -> int:
    return (date(year, month, day) - EPOCH).days


def _seed_status(db: str, list_id: str, loc_id: int, status: str) -> None:
    con = _connect(db)
    try:
        _seed_status_conn(con, list_id, loc_id, status)
    finally:
        con.close()


def _seed_status_conn(con, list_id: str, loc_id: int, status: str) -> None:
    """Seed a row in `status` through the status module's OWN transitions, on an OPEN connection."""
    if status == viz_status.COMPLETE:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.claim_processing(con, list_id, loc_id) is True
        assert viz_status.mark_complete(
            con, list_id, loc_id, viz_contract=vizgrid.VIZGRID_CONTRACT
        ) is True
    elif status == viz_status.REQUESTED:
        assert viz_status.tag(con, list_id, loc_id) is True
    elif status == viz_status.PROCESSING:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.claim_processing(con, list_id, loc_id) is True
    elif status == viz_status.FAILED:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.claim_processing(con, list_id, loc_id) is True
        assert viz_status.mark_failed(
            con, list_id, loc_id, error_message="seeded", failure_reason="total_fail"
        ) is True
    elif status == viz_status.IDLE:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.mark_idle(
            con, list_id, loc_id, reason=IDLE_LOST, sources=(viz_status.REQUESTED,)
        ) is True
    else:
        raise AssertionError(f"unhandled seeded status {status!r}")


def _row(db: str, list_id: str, loc_id: int) -> dict | None:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        cur = con.execute(
            "SELECT status, failure_reason, error_message, viz_contract FROM viz_status "
            "WHERE list_id = ? AND location_id = ?",
            [list_id, loc_id],
        )
        cols = [d[0] for d in cur.description]
        fetched = cur.fetchone()
        return dict(zip(cols, fetched)) if fetched else None
    finally:
        con.close()


def _alerts_state(db: str, list_id: str, loc_id: int) -> str:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        return integrity.resolve_object_state(con, list_id, loc_id, analysis="alerts")
    finally:
        con.close()


def _source_snapshot(cfg) -> dict:
    """The source root and the hydrated windows directory: the byte-identity check."""
    out: dict[str, tuple[int, str]] = {}
    for base in (Path(cfg.datasets.root), Path(cfg.datasets.cache_dir) / "windows"):
        if not base.exists():
            continue
        for path in sorted(base.rglob("*")):
            if path.is_file():
                out[str(path)] = (path.stat().st_size, hashlib.sha256(path.read_bytes()).hexdigest())
    return out


def _results_snapshot(db: str) -> dict[str, list[tuple]]:
    """The row check: every `post2020_results` / `alerts_results` row, value-for-value."""
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        return {
            table: [tuple(row) for row in con.execute(f"SELECT * FROM {table} ORDER BY ALL").fetchall()]
            for table in ("post2020_results", "alerts_results")
        }
    finally:
        con.close()


def _snapshot_tree(base: Path) -> dict:
    """Every file under `base`, keyed by its relative path, with size and sha256."""
    out: dict[str, tuple[int, str]] = {}
    if not base.is_dir():
        return out
    for path in sorted(base.rglob("*")):
        if path.is_file():
            out[str(path.relative_to(base))] = (
                path.stat().st_size,
                hashlib.sha256(path.read_bytes()).hexdigest(),
            )
    return out


def _store_snapshot(cfg) -> dict:
    return _snapshot_tree(vizgrid.root(cfg))


def _seed_tiers(cfg, layer: str, edition: str, geom: str):
    """Build the layer's native + every coarse tier over one geometry through the PLAIN pass."""
    win = vizgrid.footprint(geom)
    result = vizgrid.ensure_tiers(cfg, layer, edition, win)
    return win, result


def _empty_extents() -> "vizgrid.Extents":
    """No Location's extents: an absent coarse cell then reads state 0, not the in-extent partial."""
    return vizgrid.Extents((), (), 0)


def _selection() -> "vizgrid.Selection":
    return vizgrid.default_selection(2025, _day(2026, 10, 8))


def _wire(cfg, layer: str, edition: str, factor: int, *, expect_ok: bool = True) -> np.ndarray:
    states = vizgrid.cell_state(
        cfg, layer, edition, factor, 0, 0, _selection(), _empty_extents()
    )
    assert states.provenance_failed is (not expect_ok)
    return states.wire


def _ac1_specs(cfg, edition: str) -> list[dict]:
    """The Location Clear display DB: L and M in List X, N in List Y, P in List Z on ANOTHER edition."""
    return [
        {
            "list_id": LIST_X,
            "name": NAMES[LIST_X],
            "locations": [
                (1, _geom_cells(0, L_ROWS, 0, L_COLS)),
                (2, _geom_cells(0, HALF, 0, HALF)),
            ],
            "dataset_version": _pin(cfg, tcl=edition),
        },
        {
            "list_id": LIST_Y,
            "name": NAMES[LIST_Y],
            "locations": [(3, _geom_cells(HALF, L_ROWS, HALF, L_COLS))],
            "dataset_version": _pin(cfg, tcl=edition),
        },
        {
            "list_id": LIST_Z,
            "name": NAMES[LIST_Z],
            "locations": [(4, _geom_cells(0, HALF, 0, HALF))],
            "dataset_version": _pin(cfg, tcl=OTHER_EDITION),
        },
    ]


def _ac1_seed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Seed the Location Clear store and DB. Returns (cfg, db, edition, spy)."""
    cfg = _cfg(tmp_path)
    spy = _inject(monkeypatch, {TCL_KEY: _band_source(2 * L_ROWS * SNAP, L_COLS * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    db = _seed_db(tmp_path, _ac1_specs(cfg, edition))
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, L_ROWS, 0, L_COLS))
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_Z, 4)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    return cfg, db, edition, spy


def _clear(cfg, db: str, targets, **kwargs) -> "vizgrid.ClearResult":
    con = _connect(db)
    try:
        return vizgrid.clear_locations(cfg, con, targets, **kwargs)
    finally:
        con.close()


# ── Location Clear keeps shared pixels ─────────────────────────────────────────────────────────────────────


def test_location_keeps_shared(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    source_before = _source_snapshot(cfg)
    results_before = _results_snapshot(db)
    win = vizgrid.footprint(_geom_cells(0, L_ROWS, 0, L_COLS))
    before = vizgrid.read_native(cfg, "tcl", edition, win).copy()

    result = _clear(cfg, db, [(LIST_X, 1)])

    assert result.outcome == "cleared"
    after = vizgrid.read_native(cfg, "tcl", edition, win)
    keep = np.zeros(before.shape, dtype=bool)
    keep[: HALF * SNAP, : HALF * SNAP] = True  # B(M), List X
    keep[HALF * SNAP :, HALF * SNAP :] = True  # B(N), List Y
    assert np.array_equal(after[keep], before[keep]), "a shared pixel was removed"
    assert (after[~keep] == vizgrid.NATIVE_FILL["tcl"]).all(), "an unshared pixel was kept"

    assert result.kept_cells == HALF * HALF + HALF * HALF
    assert result.kept_lists == ((LIST_X, NAMES[LIST_X]), (LIST_Y, NAMES[LIST_Y]))
    assert result.rows_cleared == 1
    assert result.freed_bytes > 0

    row = _row(db, LIST_X, 1)
    assert row is not None and row["status"] == viz_status.IDLE
    assert row["failure_reason"] == IDLE_CLEARED
    assert row["viz_contract"] is None
    # No Ready row loses a pixel: M's and N's rows stay Complete and both read back ready.
    for list_id, loc_id in ((LIST_X, 2), (LIST_Y, 3)):
        other = _row(db, list_id, loc_id)
        assert other is not None and other["status"] == viz_status.COMPLETE
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_cells(0, HALF, 0, HALF)).outcome == "ready"
    assert vizgrid.read_back(cfg, "tcl", edition, _geom_cells(HALF, L_ROWS, HALF, L_COLS)).outcome == "ready"
    # P is pinned to ANOTHER edition: it gives no keep and its row is untouched.
    p_row = _row(db, LIST_Z, 4)
    assert p_row is not None and p_row["status"] == viz_status.COMPLETE
    # The source store, the hydrated windows and the results rows are byte-identical.
    assert _source_snapshot(cfg) == source_before
    assert _results_snapshot(db) == results_before


def test_coarse_after_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    pre = {factor: _wire(cfg, "tcl", edition, factor).copy() for factor in COARSE_FACTORS}

    result = _clear(cfg, db, [(LIST_X, 1)])
    assert result.outcome == "cleared"

    # A coarse cell at factor f covers f NATIVE pixels (f64 covers exactly one f64 cell), so a pure
    # cell is one whose whole native span lies in the kept region ([0,16)^2 ∪ [16,32)^2 f64 cells).
    pure = {
        8: ({(0, 0), (255, 255)}, {(0, 128), (128, 0)}),
        16: ({(0, 0), (127, 127)}, {(0, 64), (64, 0)}),
        64: ({(0, 0), (L_ROWS - 1, L_COLS - 1)}, {(0, HALF), (HALF, 0)}),
    }
    for factor in COARSE_FACTORS:
        wire = _wire(cfg, "tcl", edition, factor)
        decoded = vizgrid.decode_wire(wire, factor)
        assert not (decoded.state == vizgrid.CellState.RECHECKING).any(), (
            "a cell read state 6: a sidecar is inconsistent after the clear"
        )
        kept_cells, removed_cells = pure[factor]
        for cell in removed_cells:
            assert decoded.state[cell] == vizgrid.CellState.ABSENT, cell
            assert decoded.coverage[cell] == 0, cell
        for cell in kept_cells:
            assert wire[cell] == pre[factor][cell], f"a kept cell's lanes changed: {cell}"


def test_coarse_chunk_beyond_zero(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A removal that reaches coarse chunk (1, *) at f8 and f16 is rebuilt THERE.

    The Location Clear fixture's footprint is 32 f64 cells, so every removal lands in coarse chunk (0, 0) at
    every factor and the f64 -> coarse chunk mapping is never exercised past index 0. A coarse cell at
    factor f covers f native pixels, so an f64 cell r falls in coarse chunk
    (r*FOOTPRINT_SNAP_FACTOR)//(f*CHUNK) - r//64 at f8, r//128 at f16 - NOT r//CHUNK. This footprint is
    129 f64 cells tall, so the removal reaches chunk row 1 at f8 and at f16, and a chunk left stale
    would keep the removed pixels' lanes and read state 6 after a `cleared` answer.
    """
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(130 * SNAP, 4 * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    geom = _geom_cells(0, 129, 0, 2)
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, geom)],
                "dataset_version": _pin(cfg, tcl=edition),
            }
        ],
    )
    _seed_tiers(cfg, "tcl", edition, geom)
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    win = vizgrid.footprint(geom)
    assert (1, 0) in vizgrid.chunks_meeting(win, 8), "the f8 removal does not reach chunk row 1"
    assert (1, 0) in vizgrid.chunks_meeting(win, 16), "the f16 removal does not reach chunk row 1"

    result = _clear(cfg, db, [(LIST_X, 1)])
    assert result.outcome == "cleared"

    # Every native pixel was removed, so every cell of every coarse chunk over the store reads not
    # calculated (state 0), and no cell reads state 6 (a stale sidecar) anywhere.
    chunks = {8: ((0, 0), (1, 0), (2, 0)), 16: ((0, 0), (1, 0)), 64: ((0, 0),)}
    for factor, keys in chunks.items():
        for R, C in keys:
            states = vizgrid.cell_state(
                cfg, "tcl", edition, factor, R, C, _selection(), _empty_extents()
            )
            decoded = vizgrid.decode_wire(states.wire, factor)
            assert not states.provenance_failed, (factor, R, C)
            assert not (decoded.state == vizgrid.CellState.RECHECKING).any(), (factor, R, C)
            assert (decoded.state == vizgrid.CellState.ABSENT).all(), (factor, R, C)


def test_clear_rows(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(6 * SNAP, SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    locations = [(index + 1, _geom_cells(index, index + 1, 0, 1)) for index in range(6)]
    db = _seed_db(
        tmp_path,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": locations,
                "dataset_version": _pin(cfg, tcl=edition),
            }
        ],
    )
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, 6, 0, 1))
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    _seed_status(db, LIST_X, 2, viz_status.REQUESTED)
    _seed_status(db, LIST_X, 3, viz_status.PROCESSING)
    _seed_status(db, LIST_X, 4, viz_status.IDLE)
    _seed_status(db, LIST_X, 5, viz_status.FAILED)

    for loc_id in (1, 2, 3):
        result = _clear(cfg, db, [(LIST_X, loc_id)])
        assert result.outcome == "cleared"
        assert result.rows_cleared == 1
        row = _row(db, LIST_X, loc_id)
        assert row is not None and row["status"] == viz_status.IDLE
        assert row["failure_reason"] == IDLE_CLEARED

    # An Idle row and a Failed row are not moved (mark_idle refuses both).
    for loc_id, status in ((4, viz_status.IDLE), (5, viz_status.FAILED)):
        result = _clear(cfg, db, [(LIST_X, loc_id)])
        assert result.outcome == "cleared"
        assert result.rows_cleared == 0
        row = _row(db, LIST_X, loc_id)
        assert row is not None and row["status"] == status
    assert _row(db, LIST_X, 4)["failure_reason"] == IDLE_LOST

    # With no row, none is created.
    assert _row(db, LIST_X, 6) is None
    result = _clear(cfg, db, [(LIST_X, 6)])
    assert result.outcome == "cleared"
    assert result.rows_cleared == 0
    assert _row(db, LIST_X, 6) is None


# ── List Clear ─────────────────────────────────────────────────────────────────────────────────────────────


def _ac2_seed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Lists X = {L, M}, Y = {N}, W = {Q}, with N and Q overlapping X."""
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, {TCL_KEY: _band_source(24 * SNAP, 16 * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    specs = [
        {
            "list_id": LIST_X,
            "name": NAMES[LIST_X],
            "locations": [
                (1, _geom_cells(0, 16, 0, 16)),
                (2, _geom_cells(8, 24, 0, 16)),
            ],
            "dataset_version": _pin(cfg, tcl=edition),
        },
        {
            "list_id": LIST_Y,
            "name": NAMES[LIST_Y],
            "locations": [(3, _geom_cells(12, 20, 4, 12))],
            "dataset_version": _pin(cfg, tcl=edition),
        },
        {
            "list_id": LIST_W,
            "name": NAMES[LIST_W],
            "locations": [(5, _geom_cells(0, 8, 8, 16))],
            "dataset_version": _pin(cfg, tcl=edition),
        },
    ]
    db = _seed_db(tmp_path, specs)
    _seed_tiers(cfg, "tcl", edition, _geom_cells(0, 24, 0, 16))
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_W, 5)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    return cfg, db, edition


# ── Hard clear and consent ─────────────────────────────────────────────────────────────────────────────────


# ── Order of operations, fail-safe and crash ───────────────────────────────────────────────────────────────


# ── Epoch restart under a real clear ─────────────────────────────────────────────────────────────────────


# ── App-wide clear ───────────────────────────────────────────────────────────────────────────────────────


# ── Earlier-format and damaged files, user-initiated only ──────────────────────────────────────────────────

ALERTS_KEY = "int_dist_zarr"


def _alert_source(nrows: int, ncols: int) -> xr.Dataset:
    y, x = _coords(nrows, ncols)
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), np.zeros((nrows, ncols), dtype="int32")),
            "confidence": (("y", "x"), np.zeros((nrows, ncols), dtype="float32")),
        },
        coords={"y": y, "x": x},
    )


def _ac7_seed(base: Path, monkeypatch: pytest.MonkeyPatch):
    """One Location, two pinned layers: tcl holds NATIVE only (no coarse store), alerts holds native and
    every tier. So a damaged tcl native chunk has no coarse chunk to rebuild, and the damaged alerts
    coarse chunk is repaired from its own intact native."""
    cfg = _cfg(base)
    band = _band_source(L_ROWS * SNAP, L_COLS * SNAP)
    alerts = _alert_source(L_ROWS * SNAP, L_COLS * SNAP)
    _inject(monkeypatch, {TCL_KEY: band, ALERTS_KEY: alerts})
    tcl_edition = vizgrid.current_edition(cfg, "tcl")
    alerts_edition = vizgrid.current_edition(cfg, "alerts")
    geom = _geom_cells(0, L_ROWS, 0, L_COLS)
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, geom)],
                "dataset_version": _pin(cfg, tcl=tcl_edition, alerts=alerts_edition),
            }
        ],
    )
    vizgrid.ensure_native(cfg, "tcl", tcl_edition, vizgrid.footprint(geom))
    _seed_tiers(cfg, "alerts", alerts_edition, geom)
    _seed_status(db, LIST_X, 1, viz_status.COMPLETE)
    return cfg, db, tcl_edition, alerts_edition


def _tcl_native_chunk(cfg, edition: str, R: int = 0, C: int = 0) -> Path:
    return vizgrid.store_dir(cfg, "tcl", edition, 1) / "c" / str(R) / str(C)


def _coarse_chunk(cfg, layer: str, edition: str, factor: int, R: int = 0, C: int = 0) -> Path:
    return vizgrid._coarse_chunk_path(vizgrid.store_dir(cfg, layer, edition, factor), R, C)


# ── Sizes of map data are never partial figures ────────────────────────────────────────────────────────────
#
# The map walk reports whether it measured completely, exactly as the local-copy walk does, and
# a directory the walk could not list becomes its own `unlisted` inventory row. Errors are SIMULATED:
# no test depends on host permissions, and every store lives under a tmp `cache_dir`.


def _stat_raises(monkeypatch: pytest.MonkeyPatch, names: dict[str, type[OSError]]) -> None:
    """Make `Path.stat` raise `names[name]` for a file with that NAME, and delegate otherwise.

    `PermissionError` is the "unreadable file" case and `FileNotFoundError` the "vanished between the listing
    and the stat" one; every other path keeps the real `stat`, so nothing else in the test is affected.
    """
    real = Path.stat

    def _stat(self, *args, **kwargs):
        kind = names.get(self.name)
        if kind is not None:
            raise kind(13, "simulated", str(self))
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", _stat)


def _scandir_raises(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """Make directory listing fail for the directory with this NAME (`os.walk`'s onerror path)."""
    real = os.scandir

    def _scandir(path=".", *args, **kwargs):
        if Path(path).name == name:
            raise PermissionError(13, "simulated", str(path))
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "scandir", _scandir)


def _seed_earlier_format(cfg, *, size_bytes: int = 1000) -> Path:
    """One `v0` store beside the current contract: `inventory` lists it `earlier_format`."""
    chunk = vizgrid.root(cfg) / "v0" / "tcl" / ("f" * 16) / "f1" / "c" / "0"
    chunk.mkdir(parents=True, exist_ok=True)
    (chunk / "0").write_bytes(b"e" * size_bytes)
    return chunk


def _rename_refused(*_args, **_kwargs) -> None:
    """`os.rename` refused: `_remove_store` reports it and the store stays byte-identical."""
    raise OSError("simulated rename refusal")


@contextlib.contextmanager
def _refusing_rename(monkeypatch: pytest.MonkeyPatch):
    """`os.rename` refused for the duration of the block, then restored."""
    real = os.rename
    monkeypatch.setattr(os, "rename", _rename_refused)
    try:
        yield
    finally:
        monkeypatch.setattr(os, "rename", real)
