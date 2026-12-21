# SPDX-License-Identifier: Apache-2.0

"""The clear routes and the live map-size limit.

The Location clear routes beside `viz-tag`/`viz-cancel`/`viz-retry`, the Settings map-data
routes beside the Local data routes (including the List variant and the two earlier-format and damaged-file
clears), and the ONE runtime-overlay key that makes the map limit live for every pass that starts after the save.

The fixtures come from `tests/core/test_vizgrid_clear.py`: the same display DB, the same synthetic sources
injected at `hydrate._open_layer_store`, the same stores under a tmp `cache_dir`. This file adds only the
route plumbing (a TestClient over `deps.get_config`) and the real-overlay fixture the limit PUT needs (an
lru_cache-wrapped `load_config`, the idiom `tests/api/test_api_settings_local_data.py` uses), so the PUT's
`cache_clear` demonstrably re-reads the overlay from disk.

Each test sends its own request, so a missing route fails on that request (FastAPI's plain 404 carries no
`detail.code`), never on a collection error.
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.core import viz_status, vizgrid, vizgrid_coarse_store, vizgrid_publish
from app.results.viz_status_vocab import IDLE_CLEARED
from tests.core.test_vizgrid_clear import L_COLS, L_ROWS, LIST_W, LIST_X, LIST_Y, NAMES, SNAP, TCL_KEY, _ac1_seed, _ac2_seed, _ac7_seed, _band_source, _cfg, _coarse_chunk, _connect, _geom_cells, _geom_native, _inject, _pin, _row, _seed_db, _seed_earlier_format, _seed_status, _seed_tiers, _source_snapshot, _store_snapshot, _tcl_native_chunk

pytestmark = pytest.mark.register

OVERLAY_NAME = "runtime-overlay.yaml"
# The limit tests' fixture geometry, in NATIVE pixels (the drain suite's pair: two footprints, one stored).
WIN1 = _geom_native(0, 64, 0, 64)
WIN2 = _geom_native(0, 64, 128, 192)


@pytest.fixture(autouse=True)
def _clear_module_state():
    """vizgrid's process state (memos, barriers, epochs, J, the executor) must not leak between tests."""
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    vizgrid._epochs.clear()
    vizgrid._barriers.clear()
    yield
    if hasattr(vizgrid, "shutdown_executor"):
        vizgrid.shutdown_executor()
    vizgrid._extents_memo.clear()
    vizgrid._identity_memo.clear()
    vizgrid._damaged_memo.clear()
    getattr(vizgrid, "_jobs", {}).clear()
    getattr(vizgrid, "_job_index", {}).clear()
    vizgrid._epochs.clear()
    vizgrid._barriers.clear()


# ── route plumbing ────────────────────────────────────────────────────────────────────────────────────────


def _client(cfg, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """A TestClient over ONE config, with no lifespan (so no drain loop and no startup sweep runs: these
    tests drive the routes and the passes themselves)."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import render as render_mod

    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[render_mod.get_config] = lambda: cfg
    return TestClient(app)


def _loader_client(loader, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """A TestClient whose config is an lru_cache-wrapped `load_config`, so the PUT's `cache_clear`
    demonstrably re-reads the overlay (the `local_data_client` idiom)."""
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import render as render_mod

    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    monkeypatch.setattr(deps, "get_config", loader)
    app = create_app()
    app.dependency_overrides[render_mod.get_config] = loader
    return TestClient(app)


def _code(response) -> str | None:
    """The route table's refusal token: `detail.code`, or None when the body does not carry one."""
    try:
        detail = response.json().get("detail")
    except ValueError:
        return None
    return detail.get("code") if isinstance(detail, dict) else None


def _is_now(value) -> bool:
    """The row's `updated_at` is the status module's own clock: today, and within the last five minutes.

    `viz_status._now()` is timezone-aware UTC, but duckdb's TIMESTAMP column stores it naive (observed:
    the process's LOCAL wall clock), so the comparison is made in whichever frame the value is written
    in — aware values in UTC, naive ones against the local clock."""
    assert value, "the row must carry its updated_at"
    parsed = datetime.fromisoformat(str(value).replace(" ", "T"))
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
    else:
        now = datetime.now()
    return parsed.date() == now.date() and abs((now - parsed).total_seconds()) < 300


def _tag(db: str, list_id: str, loc_id: int) -> None:
    """Requested through the status module's OWN transition (never a hand-written UPDATE)."""
    con = _connect(db)
    try:
        assert viz_status.tag(con, list_id, loc_id) is True
    finally:
        con.close()


def _await_job(job, timeout: float = 120.0):
    deadline = time.time() + timeout
    while job.state == vizgrid.JOB_COMPUTING and time.time() < deadline:
        time.sleep(0.01)
    assert job.state != vizgrid.JOB_COMPUTING, job.layer_outcomes
    return job


def _insert_bad_geometry(db: str, list_id: str, loc_id: int) -> None:
    """One display-DB Location whose outline does not parse: the usage read raises `ExtentsUnknown`."""
    con = _connect(db)
    try:
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, 0, 'n', 'ok', ?)",
            [list_id, int(loc_id), "not a geometry at all"],
        )
    finally:
        con.close()


def _insert_null_geometry(db: str, list_id: str, loc_id: int) -> None:
    """One display-DB Location with NO outline: `no_geometry`, never `location_not_found`."""
    con = _connect(db)
    try:
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, 0, 'n', 'ok', NULL)",
            [list_id, int(loc_id)],
        )
    finally:
        con.close()


def _rows_snapshot(db: str) -> list[tuple]:
    con = _connect(db)
    try:
        return [
            tuple(row)
            for row in con.execute(
                "SELECT * FROM viz_status ORDER BY list_id, location_id"
            ).fetchall()
        ]
    finally:
        con.close()


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def _earlier_format_store(cfg, *, size_bytes: int = 1000) -> Path:
    """A `v0` store beside the current one: `inventory` lists it `earlier_format`."""
    return _seed_earlier_format(cfg, size_bytes=size_bytes)


def _pin_dated(edition: str, date_text: str) -> str:
    """A pin record whose `data_used` line carries a date (the card's `version_date`)."""
    return json.dumps(
        {
            "__vintage__": {
                "schema": 1,
                "recorded_at": "2026-01-01T00:00:00Z",
                "profile": {"name": "__latest__"},
            },
            "tcl_year": {"source_identity": edition, "upstream_updatetime": date_text},
        }
    )


def _publishable_seed(base: Path, monkeypatch: pytest.MonkeyPatch):
    """One List whose Clear must PUBLISH a chunk, not unlink it.

    L covers native [0, 1024)^2 and N (List Y) only [0, 256)^2, so the removal fills part of native chunk
    (0, 0) and leaves the rest of it stored: the clear republishes that chunk. In the core clear suite the
    footprints are whole f64 cells and their chunks are wholly removed, so a refused publish could never be
    reached there (the chunk is unlinked instead).
    """
    cfg = _cfg(base)
    _inject(monkeypatch, {TCL_KEY: _band_source(1024, 1024)})
    edition = vizgrid.current_edition(cfg, "tcl")
    geom = _geom_native(0, 1024, 0, 1024)
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, geom)],
                "dataset_version": _pin(cfg, tcl=edition),
            },
            {
                "list_id": LIST_Y,
                "name": NAMES[LIST_Y],
                "locations": [(3, _geom_native(0, 256, 0, 256))],
                "dataset_version": _pin(cfg, tcl=edition),
            },
        ],
    )
    _seed_tiers(cfg, "tcl", edition, geom)
    for list_id, loc_id in ((LIST_X, 1), (LIST_Y, 3)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    return cfg, db, edition


# ── Location routes ────────────────────────────────────────────────────────────────────────────────────────


def test_location_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """POST viz-clear answers the clear numbers and leaves the row Idle `cleared`."""
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    source_before = _source_snapshot(cfg)
    store_before = _store_snapshot(cfg)
    client = _client(cfg, monkeypatch)

    resp = client.post(f"/api/lists/{LIST_X}/locations/1/viz-clear", json={})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["outcome"] == "cleared"
    assert body["freed_bytes"] > 0
    assert body["kept_cells"] == 16 * 16 + 16 * 16, "B(L) ∩ (B(M) ∪ B(N)) in f64 cells"
    assert body["kept_lists"] == [
        {"list_id": LIST_X, "name": NAMES[LIST_X]},
        {"list_id": LIST_Y, "name": NAMES[LIST_Y]},
    ]
    assert body["rows_cleared"] == 1

    # the row now reads Idle `failure_reason: cleared` with the status module's own (UTC) clock
    status = client.get(f"/api/lists/{LIST_X}/locations/1/viz-status")
    assert status.status_code == 200, status.text
    payload = status.json()
    assert payload["viz_status"] == viz_status.IDLE
    assert payload["failure_reason"] == IDLE_CLEARED
    assert _is_now(payload["updated_at"])

    assert _store_snapshot(cfg) != store_before, "the clear removed pixels"
    assert _source_snapshot(cfg) == source_before, "K9: the source store is untouched"
    row = _row(db, LIST_X, 1)
    assert row["status"] == viz_status.IDLE and row["failure_reason"] == IDLE_CLEARED


def test_hard_consent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The overlap preview names [Y]; the consent is refused while Y is unacknowledged, and the Hard
    clear proceeds with it."""
    cfg, db, edition, spy = _ac1_seed(tmp_path, monkeypatch)
    store_before = _store_snapshot(cfg)
    client = _client(cfg, monkeypatch)

    overlap = client.get(f"/api/lists/{LIST_X}/locations/1/viz-clear/overlap")
    assert overlap.status_code == 200, overlap.text
    assert overlap.json()["lists"] == [{"list_id": LIST_Y, "name": NAMES[LIST_Y]}]

    refused = client.post(
        f"/api/lists/{LIST_X}/locations/1/viz-clear", json={"hard": True, "acknowledged": []}
    )
    assert refused.status_code == 409, refused.text
    assert _code(refused) == "overlap_changed"
    assert refused.json()["detail"]["lists"] == [{"list_id": LIST_Y, "name": NAMES[LIST_Y]}]
    assert _store_snapshot(cfg) == store_before, "a refused consent removes nothing"
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE

    ok = client.post(
        f"/api/lists/{LIST_X}/locations/1/viz-clear",
        json={"hard": True, "acknowledged": [LIST_Y]},
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["kept_cells"] == 0
    assert body["kept_lists"] == []
    assert _store_snapshot(cfg) != store_before
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3)):
        assert _row(db, list_id, loc_id)["status"] == viz_status.IDLE
    assert _row(db, "synthetic-clear-z", 4)["status"] == viz_status.COMPLETE


def test_location_route_refusals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """One refusal per cause of the Location route table, each from its own request."""
    # location_not_found — on BOTH routes, and never collapsed into no_geometry
    cfg, db, edition, spy = _ac1_seed(tmp_path / "missing", monkeypatch)
    client = _client(cfg, monkeypatch)
    resp = client.post(f"/api/lists/{LIST_X}/locations/99/viz-clear", json={})
    assert resp.status_code == 404 and _code(resp) == "location_not_found", resp.text
    resp = client.get(f"/api/lists/{LIST_X}/locations/99/viz-clear/overlap")
    assert resp.status_code == 404 and _code(resp) == "location_not_found", resp.text

    # no_geometry — a Location whose outline is NULL
    cfg, db, edition, spy = _ac1_seed(tmp_path / "nogeom", monkeypatch)
    _insert_null_geometry(db, LIST_X, 90)
    client = _client(cfg, monkeypatch)
    resp = client.post(f"/api/lists/{LIST_X}/locations/90/viz-clear", json={})
    assert resp.status_code == 409 and _code(resp) == "no_geometry", resp.text
    resp = client.get(f"/api/lists/{LIST_X}/locations/90/viz-clear/overlap")
    assert resp.status_code == 409 and _code(resp) == "no_geometry", resp.text

    # usage_unknown — an unparseable outline ANYWHERE in the display DB removes nothing
    cfg, db, edition, spy = _ac1_seed(tmp_path / "unknown", monkeypatch)
    _insert_bad_geometry(db, LIST_Y, 91)
    store_before = _store_snapshot(cfg)
    client = _client(cfg, monkeypatch)
    resp = client.post(f"/api/lists/{LIST_X}/locations/1/viz-clear", json={})
    assert resp.status_code == 503 and _code(resp) == "usage_unknown", resp.text
    resp = client.get(f"/api/lists/{LIST_X}/locations/1/viz-clear/overlap")
    assert resp.status_code == 503 and _code(resp) == "usage_unknown", resp.text
    assert _store_snapshot(cfg) == store_before, "usage_unknown removes nothing"
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE

    # clear_failed — a refused native publish mid-clear, with the row move it already made reported
    cfg, db, edition = _publishable_seed(tmp_path / "failed", monkeypatch)
    real_publish = vizgrid._publish_chunk_file

    def _refuse_publish(store, R, C, chunk, layer):
        raise OSError("injected: the native chunk publish was refused")

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", _refuse_publish)
    client = _client(cfg, monkeypatch)
    resp = client.post(f"/api/lists/{LIST_X}/locations/1/viz-clear", json={})
    assert resp.status_code == 503 and _code(resp) == "clear_failed", resp.text
    detail = resp.json()["detail"]
    assert detail["rows_cleared"] >= 1, "the row moved before the refused write is reported"
    assert detail["message"]
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", real_publish)


# ── List, app-wide, earlier-format/damaged and card routes ────────────────────────────────────────────────


def _payload_seed(base: Path, monkeypatch: pytest.MonkeyPatch):
    """Two Lists pinned to ONE edition: the ascending-first carries no date, the second one does, so
    `version_date` is the first NON-NULL date over the Lists in ascending `list_id`."""
    cfg = _cfg(base)
    _inject(monkeypatch, {TCL_KEY: _band_source(L_ROWS * SNAP, L_COLS * SNAP)})
    edition = vizgrid.current_edition(cfg, "tcl")
    geom = _geom_cells(0, L_ROWS, 0, L_COLS)
    db = _seed_db(
        base,
        [
            {
                "list_id": LIST_X,
                "name": NAMES[LIST_X],
                "locations": [(1, geom)],
                "dataset_version": _pin(cfg, tcl=edition),
            },
            {
                "list_id": LIST_Y,
                "name": NAMES[LIST_Y],
                "locations": [(2, geom)],
                "dataset_version": _pin_dated(edition, "2025-06-01T00:00:00Z"),
            },
        ],
    )
    _seed_tiers(cfg, "tcl", edition, geom)
    for list_id, loc_id in ((LIST_X, 1), (LIST_Y, 2)):
        _seed_status(db, list_id, loc_id, viz_status.COMPLETE)
    return cfg, db, edition


def test_map_data_payload(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """GET map-data carries the store's own numbers, and GET damaged the decode walk's."""
    cfg, db, edition = _payload_seed(tmp_path, monkeypatch)
    _earlier_format_store(cfg, size_bytes=1000)
    _tcl_native_chunk(cfg, edition).write_bytes(b"not a chunk")
    client = _client(cfg, monkeypatch)

    resp = client.get("/api/settings/map-data")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    inventory = vizgrid.inventory(cfg)
    assert not [row for row in inventory if row["status"] == "unrecognized"]
    current = [row for row in inventory if row["status"] == "current"]
    earlier = [row for row in inventory if row["status"] == "earlier_format"]
    assert body["used_bytes"] == vizgrid._store_usage_bytes(cfg)
    assert body["used_bytes"] == (
        sum(int(row["size_bytes"]) for row in current)
        + sum(int(row["size_bytes"]) for row in earlier)
    ), "used_bytes is ALL inventory rows; earlier_format_bytes is a PART of it, never added twice"
    assert body["max_gb"] == 2.0, "the fixture cfg's viz.grid_store_max_gb"
    assert body["earlier_format_bytes"] == sum(int(row["size_bytes"]) for row in earlier) > 0
    assert body["editions"] == [
        {
            "layer": "tcl",
            "edition": edition,
            "version_date": "2025-06-01T00:00:00Z",
            "size_bytes": sum(int(row["size_bytes"]) for row in current),
        }
    ]

    damaged = vizgrid.damaged_files(cfg)
    assert any(item["kind"] == "native" and item["layer"] == "tcl" for item in damaged)
    dmg = client.get("/api/settings/map-data/damaged")
    assert dmg.status_code == 200, dmg.text
    assert dmg.json() == {
        "count": len(damaged),
        "size_bytes": sum(int(item["size_bytes"]) for item in damaged),
    }


def test_clear_routes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Every List / app-wide / earlier-format / damaged clear is reachable and answers the core's own numbers."""
    # (a) the List Clear: X = {L, M}, with N (List Y) and Q (List W) overlapping it
    cfg, db, edition = _ac2_seed(tmp_path / "lists", monkeypatch)
    client = _client(cfg, monkeypatch)
    overlap = client.get(f"/api/settings/map-data/overlap?list_ids={LIST_X}")
    assert overlap.status_code == 200, overlap.text
    assert overlap.json()["lists"] == [
        {"list_id": LIST_W, "name": NAMES[LIST_W]},
        {"list_id": LIST_Y, "name": NAMES[LIST_Y]},
    ]
    resp = client.post("/api/settings/map-data/clear-lists", json={"list_ids": [LIST_X]})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["outcome"] == "cleared"
    assert body["kept_cells"] == 8 * 8 + 8 * 8, "B(N) 64 cells + B(Q) 64 cells, both inside B(X)"
    assert body["kept_lists"] == [
        {"list_id": LIST_W, "name": NAMES[LIST_W]},
        {"list_id": LIST_Y, "name": NAMES[LIST_Y]},
    ]
    assert body["rows_cleared"] == 2
    assert _row(db, LIST_X, 1)["status"] == viz_status.IDLE
    assert _row(db, LIST_X, 2)["status"] == viz_status.IDLE
    assert _row(db, LIST_Y, 3)["status"] == viz_status.COMPLETE

    # (b) the List HARD clear: refused without the consent, then the whole selected area
    cfg, db, edition = _ac2_seed(tmp_path / "hard", monkeypatch)
    store_before = _store_snapshot(cfg)
    client = _client(cfg, monkeypatch)
    refused = client.post(
        "/api/settings/map-data/clear-lists",
        json={"list_ids": [LIST_X], "hard": True, "acknowledged": []},
    )
    assert refused.status_code == 409 and _code(refused) == "overlap_changed", refused.text
    assert refused.json()["detail"]["lists"] == [
        {"list_id": LIST_W, "name": NAMES[LIST_W]},
        {"list_id": LIST_Y, "name": NAMES[LIST_Y]},
    ]
    assert _store_snapshot(cfg) == store_before
    ok = client.post(
        "/api/settings/map-data/clear-lists",
        json={"list_ids": [LIST_X], "hard": True, "acknowledged": [LIST_Y, LIST_W]},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["kept_cells"] == 0 and ok.json()["kept_lists"] == []
    for list_id, loc_id in ((LIST_X, 1), (LIST_X, 2), (LIST_Y, 3), (LIST_W, 5)):
        assert _row(db, list_id, loc_id)["status"] == viz_status.IDLE

    # (c) the app-wide clear: one rename, then the trash, and the usage reported as freed
    cfg, db, edition, spy = _ac1_seed(tmp_path / "all", monkeypatch)
    usage_before = vizgrid._store_usage_bytes(cfg)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-all")
    assert resp.status_code == 200, resp.text
    assert resp.json()["freed_bytes"] == usage_before
    assert resp.json()["rows_cleared"] >= 1
    assert not vizgrid.root(cfg).exists(), "with no pass live the store is gone"
    assert not list(Path(cfg.datasets.cache_dir).glob("vizgrid.trash-*"))

    # (d) the earlier-format clear: the v0 store goes, the v1 store is byte-identical
    cfg, db, edition, spy = _ac1_seed(tmp_path / "earlier", monkeypatch)
    earlier_store = _earlier_format_store(cfg, size_bytes=1000)
    before = _store_snapshot(cfg)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-earlier-format")
    assert resp.status_code == 200, resp.text
    assert resp.json()["files_removed"] == 1
    assert resp.json()["freed_bytes"] == 1000
    assert not earlier_store.exists()
    after = _store_snapshot(cfg)
    for key, value in after.items():
        assert before[key] == value, f"the current store changed: {key}"

    # (e) the damaged-file clear: the Complete row moves, then the native file goes
    cfg, db, edition, alerts_edition = _ac7_seed(tmp_path / "damaged", monkeypatch)
    _tcl_native_chunk(cfg, edition).write_bytes(b"not a chunk")
    _coarse_chunk(cfg, "alerts", alerts_edition, 8).write_bytes(b"not a chunk")
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-damaged")
    assert resp.status_code == 200, resp.text
    assert resp.json()["rows_cleared"] == 1
    assert resp.json()["files_removed"] >= 1
    assert _row(db, LIST_X, 1)["status"] == viz_status.IDLE
    assert _row(db, LIST_X, 1)["failure_reason"] == IDLE_CLEARED


def test_settings_route_refusals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """One refusal per cause of the Settings route table, plus the partial `clear_failed` that must
    report the bytes it already removed."""
    # list_not_found
    cfg, db, edition = _ac2_seed(tmp_path / "missing", monkeypatch)
    client = _client(cfg, monkeypatch)
    resp = client.get("/api/settings/map-data/overlap?list_ids=synthetic-clear-nope")
    assert resp.status_code == 404 and _code(resp) == "list_not_found", resp.text
    resp = client.post(
        "/api/settings/map-data/clear-lists", json={"list_ids": ["synthetic-clear-nope"]}
    )
    assert resp.status_code == 404 and _code(resp) == "list_not_found", resp.text

    # ids_empty, ids_too_many, ids_duplicate — the handler's three checks, IN THAT ORDER
    resp = client.get("/api/settings/map-data/overlap?list_ids=")
    assert resp.status_code == 422 and _code(resp) == "ids_empty", resp.text
    resp = client.post("/api/settings/map-data/clear-lists", json={"list_ids": []})
    assert resp.status_code == 422 and _code(resp) == "ids_empty", resp.text
    too_many = [f"synthetic-clear-many-{index}" for index in range(501)]
    resp = client.post("/api/settings/map-data/clear-lists", json={"list_ids": too_many})
    assert resp.status_code == 422 and _code(resp) == "ids_too_many", resp.text
    resp = client.post(
        "/api/settings/map-data/clear-lists", json={"list_ids": [LIST_X, LIST_X]}
    )
    assert resp.status_code == 422 and _code(resp) == "ids_duplicate", resp.text
    resp = client.get(f"/api/settings/map-data/overlap?list_ids={LIST_X},{LIST_X}")
    assert resp.status_code == 422 and _code(resp) == "ids_duplicate", resp.text

    # overlap_changed — nothing removed
    store_before = _store_snapshot(cfg)
    resp = client.post(
        "/api/settings/map-data/clear-lists", json={"list_ids": [LIST_X], "hard": True}
    )
    assert resp.status_code == 409 and _code(resp) == "overlap_changed", resp.text
    assert _store_snapshot(cfg) == store_before
    assert _row(db, LIST_X, 1)["status"] == viz_status.COMPLETE

    # usage_unknown — an unparseable outline, on the List routes AND the damaged-file route
    cfg, db, edition = _ac2_seed(tmp_path / "unknown", monkeypatch)
    _insert_bad_geometry(db, LIST_Y, 91)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-lists", json={"list_ids": [LIST_X]})
    assert resp.status_code == 503 and _code(resp) == "usage_unknown", resp.text
    resp = client.get(f"/api/settings/map-data/overlap?list_ids={LIST_X}")
    assert resp.status_code == 503 and _code(resp) == "usage_unknown", resp.text
    cfg, db, edition, alerts_edition = _ac7_seed(tmp_path / "unknown-damaged", monkeypatch)
    _tcl_native_chunk(cfg, edition).write_bytes(b"not a chunk")
    _insert_bad_geometry(db, LIST_X, 92)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-damaged")
    assert resp.status_code == 503 and _code(resp) == "usage_unknown", resp.text

    # clear_failed — a refused native publish, with the row move it already made reported
    cfg, db, edition = _publishable_seed(tmp_path / "failed", monkeypatch)
    real_publish = vizgrid._publish_chunk_file

    def _refuse_publish(store, R, C, chunk, layer):
        raise OSError("injected: the native chunk publish was refused")

    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", _refuse_publish)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-lists", json={"list_ids": [LIST_X]})
    assert resp.status_code == 503 and _code(resp) == "clear_failed", resp.text
    assert resp.json()["detail"]["rows_cleared"] >= 1
    # the next fixture seeds its store through the SAME publish, so the real one goes back first
    monkeypatch.setattr(vizgrid_publish, "_publish_chunk_file", real_publish)

    # clear_damaged removes NATIVE files first and rebuilds the coarse chunks over them, so a
    # refused coarse publish ends `clear_failed` AFTER bytes were removed and rows moved. The refusal
    # must carry those numbers: the card must never read "Nothing was removed" when something was.
    cfg, db, edition, alerts_edition = _ac7_seed(tmp_path / "partial", monkeypatch)
    _tcl_native_chunk(cfg, edition).write_bytes(b"not a chunk")
    _coarse_chunk(cfg, "alerts", alerts_edition, 8).write_bytes(b"not a chunk")

    def _refuse_coarse(store, R, C, tile):
        raise OSError("injected: the coarse chunk publish was refused")

    monkeypatch.setattr(vizgrid_coarse_store, "_publish_coarse_chunk_file", _refuse_coarse)
    client = _client(cfg, monkeypatch)
    resp = client.post("/api/settings/map-data/clear-damaged")
    assert resp.status_code == 503 and _code(resp) == "clear_failed", resp.text
    detail = resp.json()["detail"]
    assert detail["files_removed"] >= 1, "a native file was removed before the refusal"
    assert detail["rows_cleared"] >= 1, "its row moved before the refusal"
    assert detail["freed_bytes"] >= 1
    assert _row(db, LIST_X, 1)["status"] == viz_status.IDLE
    assert not _tcl_native_chunk(cfg, edition).exists()


# ── the limit is live, never evicts ────────────────────────────────────────────────────────────────────────


# ── Sizes of map data are never partial figures ────────────────────────────────────────────────────────────
#
# The map-data route and the clear routes send `null`, never a partial figure: `used_bytes`, each edition's
# `size_bytes`, `earlier_format_bytes` and every clear's `freed_bytes`. A refusal's
# `detail.freed_bytes` is PRESENT and `null` when the freed space could not be measured, and stays omitted
# when it was 0, so the client can tell "freed nothing" from "unknown". Errors are simulated.
