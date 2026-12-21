# SPDX-License-Identifier: Apache-2.0

"""Tag carry-over for a new version of a List.

A new version of a List carries its visualization tags by default, so only changed data is recalculated, and an
in-place update never leaves rows Ready on superseded editions. The carry always runs.

The real pipeline runs for the copy and in-place paths (the real rerun worker, the real bridge, a FAKE engine and a
FAKE datasets opener, as in test_v42/test_v38c). The drain runs the REAL `viz_worker.drain_one` with synthetic
sources injected at the existing source open (`hydrate._open_layer_store`), so the store is the real one under a tmp
`cache_dir`.

Names that may be absent from an older build are reached through the module object
(`viz_status.carried_tags`, `contract._carry_viz_tags`, `preview["viz_tags"]`) so each test fails on ITS OWN
assertion or call, not on a collection error that would red the whole file for one reason.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path

import duckdb
import numpy as np
import pytest
import xarray as xr
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
import app.ingest.contract as contract_mod
from app import tier_contract as tc
from app.api import deps
from app.api.main import create_app
from app.config import (
    AppConfig,
    AsyncUploadConfig,
    DatasetConfig,
    IngestConfig,
    OutputConfig,
    VizConfig,
    VizWorkerConfig,
)
from app.core import hydrate, viz_status, viz_worker, vizgrid, vizgrid_store
from app.core.models import AlertsResult, Post2020Result
from app.results import dbconnect
from app.results import schema as result_schema
from app.results.viz_status_vocab import IDLE_CLEARED, IDLE_LOST

pytestmark = pytest.mark.register

PITCH = tc.LATTICE_PITCH_DEG
FACTORS = (1, 8, 16, 64)
_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")
# The engine fake's measured read for serial n (the rerun tests' own meter; unused here but kept for the harness).
BYTES_PER_RUN = 1000


# ── fixtures and helpers ──────────────────────────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_module_state():
    """vizgrid's process state (memos, epochs, J, the executor) and the worker's registry must not leak."""
    for name in ("_extents_memo", "_identity_memo", "_damaged_memo", "_epochs"):
        getattr(vizgrid, name).clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    for name in ("_INFLIGHT_KEYS", "_INFLIGHT_REFS", "_INFLIGHT_PAIRS", "_INFLIGHT_CLAIMED_AT"):
        getattr(viz_worker, name).clear()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    for name in ("_extents_memo", "_identity_memo", "_damaged_memo", "_epochs"):
        getattr(vizgrid, name).clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    for name in ("_INFLIGHT_KEYS", "_INFLIGHT_REFS", "_INFLIGHT_PAIRS", "_INFLIGHT_CLAIMED_AT"):
        getattr(viz_worker, name).clear()


@pytest.fixture(autouse=True)
def _single_process(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)


# ── the polygon geometry (the real global lattice, near the top-left source corner) ──


def _geom_native(row0: int, row1: int, col0: int, col1: int) -> dict:
    west = -180.0 + col0 * PITCH
    east = -180.0 + col1 * PITCH
    north = 90.0 - row0 * PITCH
    south = 90.0 - row1 * PITCH
    return {
        "type": "Polygon",
        "coordinates": [[
            [west, south], [east, south], [east, north], [west, north], [west, south],
        ]],
    }


def _fc(geoms: list[dict]) -> bytes:
    feats = [
        {"type": "Feature", "properties": {"Location_Name": f"Plot {i + 1}"}, "geometry": geom}
        for i, geom in enumerate(geoms)
    ]
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode("utf-8")


# ── the synthetic sources (the ONE source open, counted per dataset key) ──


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
        "tcl_zarr": _band_source(),
        "int_dist_zarr": _alert_source(),
        "sbtn_area_zarr": _band_source(),
        "jrc_area_zarr": _band_source(),
    }


class _SourceSpy:
    """The ONE source open (`hydrate._open_layer_store`), counted per dataset key."""

    def __init__(self, sources: dict, fail_for=()) -> None:
        self.sources = sources
        self.fail_for = set(fail_for)
        self.calls: list[str] = []

    def __call__(self, cfg, ds_key, *, local_first=False, snapshot_out=None):
        self.calls.append(str(ds_key))
        if ds_key in self.fail_for:
            raise OSError(f"source {ds_key} is unreadable")
        value = self.sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    def opens(self, layer: str | None = None) -> int:
        if layer is None:
            return len(self.calls)
        return sum(1 for call in self.calls if call == vizgrid.LAYER_DS_KEYS[layer])

    def reset(self) -> None:
        self.calls.clear()


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> _SourceSpy:
    spy = _SourceSpy(sources)
    monkeypatch.setattr(hydrate, "_open_layer_store", spy)
    return spy


def _digest(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not root.is_dir():
        return out
    for path in sorted(root.rglob("*")):
        if path.is_file():
            out[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def _seed_stores(cfg, geom) -> None:
    """Build every layer's native + tiers through the PLAIN pass (a pre-existing store)."""
    win = vizgrid.footprint(geom)
    for layer in vizgrid.CORE_LAYERS:
        edition = vizgrid.current_edition(cfg, layer)
        vizgrid.ensure_tiers(cfg, layer, edition, win)


# ── the display-DB readers/writers ──


def _viz_rows(db: str, list_id: str) -> dict[int, tuple]:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        return {
            int(r[0]): (r[1], r[2])
            for r in con.execute(
                "SELECT location_id, status, failure_reason FROM viz_status "
                "WHERE list_id = ? ORDER BY location_id",
                [list_id],
            ).fetchall()
        }
    finally:
        con.close()


def _row_status(db: str, list_id: str, loc_id: int) -> str | None:
    rows = _viz_rows(db, list_id)
    return rows.get(loc_id, (None, None))[0]


def _locations(db: str, list_id: str) -> list[int]:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        return [
            int(r[0])
            for r in con.execute(
                "SELECT location_id FROM post2020_results WHERE list_id = ? ORDER BY location_id",
                [list_id],
            ).fetchall()
        ]
    finally:
        con.close()


def _seed_complete(db: str, list_id: str, loc_id: int, *, contract: int = 1) -> None:
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.claim_processing(con, list_id, loc_id) is True
        assert viz_status.mark_complete(con, list_id, loc_id, viz_contract=contract) is True
    finally:
        con.close()


def _seed_idle(db: str, list_id: str, loc_id: int, reason: str) -> None:
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
        assert viz_status.mark_idle(
            con, list_id, loc_id, reason=reason, sources=(viz_status.REQUESTED,)
        ) is True
    finally:
        con.close()


def _requeue(db: str, list_id: str, loc_id: int, source: str) -> None:
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        assert viz_status.requeue(con, list_id, loc_id, sources=(source,)) is True
    finally:
        con.close()


def _set_annotation(db: str, list_id: str, loc_id: int, text: str) -> None:
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        con.execute(
            "UPDATE post2020_results SET annotation = ? WHERE list_id = ? AND location_id = ?",
            [text, list_id, loc_id],
        )
    finally:
        con.close()


def _annotation(db: str, list_id: str, loc_id: int) -> str | None:
    con = dbconnect.connect(db, read_only=True, retry_s=5.0)
    try:
        row = con.execute(
            "SELECT annotation FROM post2020_results WHERE list_id = ? AND location_id = ?",
            [list_id, loc_id],
        ).fetchone()
        return row[0] if row else None
    finally:
        con.close()


def _set_recorded_identity(db: str, list_id: str, cfg_key: str, identity: str) -> None:
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        raw = con.execute(
            "SELECT dataset_version FROM lists WHERE list_id = ?", [list_id]
        ).fetchone()[0]
        record = json.loads(raw)
        record[cfg_key]["source_identity"] = identity
        con.execute(
            "UPDATE lists SET dataset_version = ? WHERE list_id = ?", [json.dumps(record), list_id]
        )
    finally:
        con.close()


# ── the pipeline harness (a FAKE engine and a FAKE datasets opener; the REAL rerun worker) ──


def _install_engine(monkeypatch, control: dict) -> None:
    """A fake `process_features`: blockable after the k-th location, and it can raise on demand."""
    import app.core.engine as engine_mod
    from app.core import s3meter

    def _fake(feats, datasets, cfg, window, progress_cb=None, should_halt=None):
        serial = control["serial"]
        meter = s3meter.active()
        if meter is not None:
            meter.add("int_dist", "GET", BYTES_PER_RUN * serial)
        if control.get("fail"):
            raise control["fail"]
        post, alerts = [], []
        for i, feat in enumerate(feats, start=1):
            if should_halt is not None and should_halt():
                break
            post.append(Post2020Result(location_id=feat.location_id, name=feat.name, status="ok",
                                       geometry_geojson=feat.geometry, total_area_ha=float(serial)))
            alerts.append(AlertsResult(location_id=feat.location_id, name=feat.name, status="ok"))
            if progress_cb is not None:
                progress_cb(i, len(feats))
            if control.get("block_at") == i:
                control["entered"].set()
                control["release"].wait(timeout=10)
        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake)


@pytest.fixture
def env(tmp_path, monkeypatch):
    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "ds"),
            uris={k: str(tmp_path / "ds" / f"{k}.zarr") for k in _KEYS},
            cache_dir=str(tmp_path / "cache"),
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=True, progress_flush_ms=0, max_concurrent_jobs=1,
                                           max_inflight_jobs=32, job_sweep_interval_s=0),
        ),
        viz=VizConfig(),
        viz_worker=VizWorkerConfig(per_location_timeout_s=600),
    )
    deps.get_config.cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    control = {"serial": 1, "block_at": None, "entered": threading.Event(),
               "release": threading.Event(), "fail": None}
    _install_engine(monkeypatch, control)
    contract_mod.reset_async_state()
    client = TestClient(app)
    yield {"cfg": cfg, "client": client, "control": control, "db": db, "tmp": tmp_path}
    control["release"].set()


def _arm(control: dict, *, serial: int, block_at: int | None) -> None:
    control["serial"] = serial
    control["block_at"] = block_at
    control["fail"] = None
    control["entered"].clear()
    control["release"].clear()


def _make_list(client, geoms: list[dict], name: str = "Carry plots") -> str:
    r = client.post("/api/lists", files={"file": ("p.geojson", _fc(geoms), "application/geo+json")},
                    data={"list_name": name})
    assert r.status_code == 201, r.text
    return r.json()["list_id"]


def _rerun(client, list_id: str, **body):
    return client.post(f"/api/lists/{list_id}/rerun", json=body)


def _job_state(cfg, job_id: str) -> str | None:
    from app.ingest import jobstore
    job = jobstore.get_job(cfg, job_id)
    return job.state if job is not None else None


def _wait_state(cfg, job_id: str, terminal, timeout_s: float = 20.0) -> str:
    t0, last = time.time(), None
    while time.time() - t0 < timeout_s:
        last = _job_state(cfg, job_id)
        if last in terminal:
            return last
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} did not reach {terminal}; last={last}")


def _drain(cfg, list_id: str, loc_id: int):
    return viz_worker.drain_one(cfg, list_id, loc_id)


# ── server carry-over ──────────────────────────────────────────────────────────────────────────────────────


def test_preview_count(env):
    """`rerun/preview` returns `viz_tags` = |carried set|."""
    client, db = env["client"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64), _geom_native(0, 64, 64, 128),
                              _geom_native(0, 64, 128, 192)])
    locs = _locations(db, lid)
    _seed_complete(db, lid, locs[0])                       # carried
    _seed_idle(db, lid, locs[1], IDLE_CLEARED)             # NOT carried (cleared)
    _seed_idle(db, lid, locs[2], IDLE_LOST)                # carried
    r = client.get(f"/api/lists/{lid}/rerun/preview")
    assert r.status_code == 200, r.text
    assert r.json()["viz_tags"] == 2, r.json()


def test_preview_matches_carry_skip_rule(env):
    """An orphaned carried tag is skipped by the carry AND by the preview (one shared selector).

    A carried `viz_status` row whose Location has no `post2020_results` row can never be tagged; the
    dialog count must therefore be the number of rows actually tagged, not `len(carried_tags(origin))`."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64)])
    loc = _locations(db, lid)[0]
    _seed_complete(db, lid, loc)
    con = dbconnect.connect(db, retry_s=5.0)
    try:
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, ?, ?)",
            [lid, 99999, viz_status.COMPLETE],
        )
    finally:
        con.close()

    preview = client.get(f"/api/lists/{lid}/rerun/preview")
    assert preview.status_code == 200, preview.text
    assert preview.json()["viz_tags"] == 1, preview.json()   # the orphan is not counted

    r = _rerun(client, lid, mode="copy", carry_viz_tags=True)
    assert r.status_code == 202, r.text
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    rows = _viz_rows(db, r.json()["list_id"])
    assert list(rows) == [loc], rows
    assert len(rows) == preview.json()["viz_tags"]


def test_copy_carries_at_commit(env):
    """A copy with `carry_viz_tags: true` tags the carried rows at the commit — and nothing before it."""
    cfg, client, control, db = env["cfg"], env["client"], env["control"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64), _geom_native(0, 64, 64, 128),
                              _geom_native(0, 64, 128, 192)])
    locs = _locations(db, lid)
    _seed_complete(db, lid, locs[0])
    _seed_idle(db, lid, locs[1], IDLE_CLEARED)
    _seed_idle(db, lid, locs[2], IDLE_LOST)

    _arm(control, serial=2, block_at=1)
    r = _rerun(client, lid, mode="copy", carry_viz_tags=True)
    assert r.status_code == 202, r.text
    new_id, job_id = r.json()["list_id"], r.json()["job_id"]
    assert new_id != lid
    assert control["entered"].wait(timeout=10)
    # nothing is tagged BEFORE the commit.
    assert _viz_rows(db, new_id) == {}

    control["release"].set()
    assert _wait_state(cfg, job_id, ("done", "error")) == "done"
    rows = _viz_rows(db, new_id)
    assert rows == {
        locs[0]: (viz_status.REQUESTED, None),
        locs[2]: (viz_status.REQUESTED, None),
    }, rows


def test_absent_is_today(env):
    """Absent or false: the new List has no viz_status rows (today's behaviour)."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64), _geom_native(0, 64, 64, 128)])
    locs = _locations(db, lid)
    _seed_complete(db, lid, locs[0])
    for body in ({"mode": "copy"}, {"mode": "copy", "carry_viz_tags": False}):
        r = _rerun(client, lid, **body)
        assert r.status_code == 202, r.text
        assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
        assert _viz_rows(db, r.json()["list_id"]) == {}


def test_failed_run_no_tags(env):
    """Nothing is tagged on a failed run, and the origin's row is untouched."""
    cfg, client, control, db = env["cfg"], env["client"], env["control"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64), _geom_native(0, 64, 64, 128)])
    locs = _locations(db, lid)
    _seed_complete(db, lid, locs[0])
    _arm(control, serial=1, block_at=None)
    control["fail"] = RuntimeError("engine down")
    r = _rerun(client, lid, mode="copy", carry_viz_tags=True)
    assert r.status_code == 202, r.text
    new_id = r.json()["list_id"]
    assert _wait_state(cfg, r.json()["job_id"], ("error", "done")) == "error"
    assert _viz_rows(db, new_id) == {}
    assert _viz_rows(db, lid)[locs[0]] == (viz_status.COMPLETE, None)


def test_carry_failure_leaves_committed_copy(env, monkeypatch):
    """A carry that raises after the COPY's commit must not delete the list or fail the job.

    `_carry_viz_tags` runs after the commit; without its own guard a raise would reach
    run_rerun_job's generic `except Exception`, which calls fail_rerun(remove_placeholder=True) and
    deletes the list that was just committed (and skips _apply_annotations)."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64), _geom_native(0, 64, 64, 128)])
    locs = _locations(db, lid)
    _seed_complete(db, lid, locs[0])
    _set_annotation(db, lid, locs[0], "checked 2026")

    def boom(*_a, **_k):
        raise RuntimeError("carry exploded")

    monkeypatch.setattr(contract_mod, "_carry_viz_tags", boom)
    r = _rerun(client, lid, mode="copy", carry_viz_tags=True)
    assert r.status_code == 202, r.text
    new_id = r.json()["list_id"]
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    # the list just committed still exists, with its locations and the origin's annotation applied
    assert _locations(db, new_id) == locs
    assert _annotation(db, new_id, locs[0]) == "checked 2026"

# ── only changed data recalculates ─────────────────────────────────────────────────────────────────────────


def test_unchanged_editions_no_reads(env, monkeypatch):
    """A carried tag whose edition is unchanged completes with zero source opens; a changed layer alone opens."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    spy = _inject(monkeypatch, _sources())
    geom = _geom_native(0, 64, 0, 64)
    lid = _make_list(client, [geom])
    loc = _locations(db, lid)[0]
    _seed_complete(db, lid, loc)
    _seed_stores(cfg, geom)
    root = vizgrid.root(cfg)
    before = _digest(root)
    assert before

    copy = _rerun(client, lid, mode="copy", carry_viz_tags=True)
    assert copy.status_code == 202, copy.text
    new_id = copy.json()["list_id"]
    assert _wait_state(cfg, copy.json()["job_id"], ("done", "error")) == "done"
    assert _viz_rows(db, new_id) == {loc: (viz_status.REQUESTED, None)}

    spy.reset()
    result = _drain(cfg, new_id, loc)
    assert result.terminal == viz_status.COMPLETE, result
    assert spy.opens() == 0, spy.calls
    assert _digest(root) == before, "an unchanged edition writes no new chunk file"

    # ── one layer's edition changed: only that layer opens its source ──
    real_current = vizgrid.current_edition
    before_editions = {layer: real_current(cfg, layer) for layer in vizgrid.CORE_LAYERS}
    new_edition = "a" * 16

    def fake_current(cfg_, layer):
        return new_edition if layer == "tcl" else before_editions[layer]

    monkeypatch.setattr(vizgrid_store, "current_edition", fake_current)
    _set_recorded_identity(db, new_id, "tcl_year", new_edition)
    _requeue(db, new_id, loc, viz_status.COMPLETE)
    spy.reset()
    result = _drain(cfg, new_id, loc)
    assert result.terminal == viz_status.COMPLETE, result
    assert spy.opens("tcl") == 1, spy.calls
    for layer in ("alerts", "sbtn", "jrc"):
        assert spy.opens(layer) == 0, (layer, spy.calls)


# ── in-place rerun ─────────────────────────────────────────────────────────────────────────────────────────


def test_in_place_requeues(env, monkeypatch):
    """At the swap each carried row becomes Requested; the drain then completes it on the new pins."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    spy = _inject(monkeypatch, _sources())
    geom = _geom_native(0, 64, 0, 64)
    lid = _make_list(client, [geom, _geom_native(0, 64, 64, 128)])
    locs = _locations(db, lid)
    _seed_stores(cfg, geom)
    _seed_complete(db, lid, locs[0])
    _seed_idle(db, lid, locs[1], IDLE_CLEARED)

    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert r.json()["list_id"] == lid
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    rows = _viz_rows(db, lid)
    assert rows[locs[0]] == (viz_status.REQUESTED, None), rows
    assert rows[locs[1]] == (viz_status.IDLE, IDLE_CLEARED), rows

    # the drain then completes the carried row on the new pins, reusing the store
    spy.reset()
    result = _drain(cfg, lid, locs[0])
    assert result.terminal == viz_status.COMPLETE, result
    assert spy.opens() == 0, spy.calls


def test_carry_failure_leaves_swapped_run(env, monkeypatch):
    """A carry that raises after the in-place swap must not mark the job INTERNAL.

    The swap has already landed when the carry runs; without its own guard the raise reaches the
    generic `except Exception`, which marks the job INTERNAL (and skips _prebuild_map_windows)."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    lid = _make_list(client, [_geom_native(0, 64, 0, 64)])
    loc = _locations(db, lid)[0]
    _seed_complete(db, lid, loc)

    def boom(*_a, **_k):
        raise RuntimeError("carry exploded")

    monkeypatch.setattr(contract_mod, "_carry_viz_tags", boom)
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    assert _locations(db, lid) == [loc]                       # the swap landed; the list is intact
    assert _row_status(db, lid, loc) == viz_status.COMPLETE   # the failed carry changed nothing


def test_pins_changed_mid_pass(env, monkeypatch):
    """A drain pass whose pins change before the mark re-queues instead of claiming Complete.

    The row is put in flight by the in-place carry (a real swap through the router and worker),
    not seeded by hand, so the test exercises the carry-over it belongs to."""
    cfg, client, db = env["cfg"], env["client"], env["db"]
    _inject(monkeypatch, _sources())
    geom = _geom_native(0, 64, 0, 64)
    lid = _make_list(client, [geom])
    loc = _locations(db, lid)[0]
    _seed_stores(cfg, geom)
    _seed_complete(db, lid, loc)
    # the in-place carry (contract._carry_viz_tags) re-queues the carried row at the swap
    r = _rerun(client, lid, mode="in_place")
    assert r.status_code == 202, r.text
    assert _wait_state(cfg, r.json()["job_id"], ("done", "error")) == "done"
    assert _row_status(db, lid, loc) == viz_status.REQUESTED

    real = vizgrid.list_pins
    calls: list[str] = []

    def list_pins(conn, cfg_, list_id):
        calls.append(list_id)
        pins = real(conn, cfg_, list_id)
        if len(calls) >= 2:
            # the in-place swap landed mid-pass: the layer's pin is now a different edition
            pins = {layer: dict(entry) for layer, entry in pins.items()}
            pins["tcl"]["edition"] = "b" * 16
            pins["tcl"]["calculable"] = True
        return pins

    monkeypatch.setattr(vizgrid, "list_pins", list_pins)
    result = _drain(cfg, lid, loc)

    assert result.terminal == viz_status.REQUESTED, result
    assert result.reason == viz_worker.REASON_REQUEUED, result
    assert calls == [lid, lid], calls
    assert _row_status(db, lid, loc) == viz_status.REQUESTED
