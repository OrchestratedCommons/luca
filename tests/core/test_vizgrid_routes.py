# SPDX-License-Identifier: Apache-2.0

"""The ensure and cells routes, pin resolution, admission and the wire.

Synthetic sources are injected at the source open (`hydrate._open_layer_store`).
Every store lives under a tmp `cache_dir`; no test opens the served state.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from app.core import vizgrid

from tests.vizgrid_routes_support import (  # noqa: F401
    ALERTS_KEY,
    LIST_ID,
    TCL_KEY,
    _all_editions,
    _await_job,
    _bbox,
    _cells,
    _cfg,
    _clear_module_state,
    _client,
    _cover,
    _db,
    _decode_chunk,
    _ensure,
    _extents,
    _geom_native,
    _inject,
    _layer,
    _seed_tiers,
    _single_process,
    _sources,
    _word,
)


# ── the meta block carries no switch (the routes ARE the map path) ─────────────────────────────────────────


def test_meta_block(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path / "on")
    cfg.output.duckdb_path = _db(tmp_path / "on", [{"list_id": LIST_ID}])
    with _client(cfg, monkeypatch) as client:
        meta = client.get("/api/meta").json()
        assert meta["viz"] == {
            "tier_factors": [1, 8, 16, 64],
            "draw_floor_css_px": 2.0,
        }
        assert client.get("/api/lists").status_code == 200


# ── pins, labels and defaults ─────────────────────────────────────────────────────────────────────────────


def test_pins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    tcl[0:8, 0:8] = 21.0  # a 2021 loss pixel in the first Location's footprint
    editions = _all_editions(cfg)
    old_alerts = "a" * 16
    old_with_store = "b" * 16
    old_without_store = "c" * 16

    def _record(**overrides) -> str:
        payload = {
            "tcl_year": {"source_identity": editions["tcl"], "upstream_updatetime": "2025-06-01T00:00:00Z"},
            "int_dist": {"source_identity": old_alerts, "upstream_updatetime": "2025-05-01T00:00:00Z"},
            "sbtn_area": {"source_identity": editions["sbtn"]},
            "jrc_area": {"source_identity": editions["jrc"]},
            "__vintage__": {"schema": 1, "recorded_at": "2026-01-01T00:00:00Z", "profile": {"name": "__latest__"}},
        }
        payload.update(overrides)
        return json.dumps(payload)

    geom = _geom_native(0, 64, 0, 64)
    db = _db(
        tmp_path,
        [
            {"list_id": LIST_ID, "dataset_version": _record(), "alerts_window": ("2026-01-01", "2026-06-30")},
            {"list_id": "synthetic-empty-fixture"},
            {"list_id": "synthetic-no-jrc-fixture", "dataset_version": _record(jrc_area=None)},
            {
                "list_id": "synthetic-old-store-fixture",
                "dataset_version": _record(
                    int_dist={"source_identity": old_with_store, "upstream_updatetime": "2025-01-01T00:00:00Z"}
                ),
            },
            {
                "list_id": "synthetic-old-no-store-fixture",
                "dataset_version": _record(
                    int_dist={
                        "source_identity": old_without_store,
                        "upstream_updatetime": "2025-01-01T00:00:00Z",
                    }
                ),
            },
        ],
    )
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, win, editions)

    # Seed the OLD alerts edition: its native store, plus a coarse tier whose in-window cells are all
    # calculated (so the disclosure is `pinned`) with one positive cell at f16.
    extent = vizgrid.source_extent(sources[ALERTS_KEY])
    vizgrid._create_store(cfg, "alerts", old_alerts, extent, None)
    layout = vizgrid.lane_layout("alerts", alerts_last_year=2026)
    vizgrid._create_coarse_store(cfg, "alerts", old_alerts, 16, layout)
    lanes = np.zeros((vizgrid.CHUNK, vizgrid.CHUNK, len(layout.names)), dtype=np.uint32)
    lane = layout.names.index
    lanes[0:4, 0:4, lane("cov")] = 16 * 16
    k = 12 * (2026 - 2015) + (6 - 1)
    lanes[0, 0, lane(f"m_high_{k // 32}")] = np.uint32(1 << (k % 32))
    assert (
        vizgrid.write_coarse_chunk(
            cfg,
            "alerts",
            old_alerts,
            16,
            0,
            0,
            vizgrid.CoarseTile(16, 0, 0, lanes, layout),
            {},
            epoch=vizgrid.current_epoch("alerts", old_alerts),
        )
        == "stored"
    )
    # ... and a native store for the other old edition, with NOTHING calculated in it (partly_captured).
    vizgrid._create_store(cfg, "alerts", old_with_store, extent, None)

    bbox = _bbox(geom)
    with _client(cfg, monkeypatch) as client:
        # (a) an older pinned edition: the layer carries it, its recorded label, and its stored cells.
        status, payload = _cells(client, LIST_ID, bbox)
        assert status == 200
        alerts = _layer(payload, "alerts")
        assert alerts["edition"] == old_alerts
        assert alerts["version_date"] == "2025-05-01T00:00:00Z"
        assert alerts["date_source"] == "manifest_updatetime"
        assert alerts["chunks"], "the pinned edition's stored cells are served"
        assert _word(payload, "alerts", 0, 0, 16) in (3, 4, 5)
        assert alerts["disclosure"] == "pinned"
        # ... and ensure computes no Alerts pixel for it (the layer is not calculable).
        status, ensure = _ensure(client, LIST_ID, 1)
        assert status == 200
        job = _await_job(ensure["job_id"])
        assert job.layer_outcomes["alerts"] == "edition_not_current"
        assert job.layer_outcomes["tcl"] in ("stored", "already_stored")

        # (b) an empty pin: every layer is latest_unrecorded at the CURRENT edition.
        status, payload = _cells(client, "synthetic-empty-fixture", bbox)
        assert status == 200
        for layer_id, edition in editions.items():
            entry = _layer(payload, layer_id)
            assert entry["disclosure"] == "latest_unrecorded", layer_id
            assert entry["edition"] == edition, layer_id
            assert entry["version_date"] is None and entry["date_source"] is None

        # (c) a record with no entry for one layer: that layer captured nothing, the rest are served.
        status, payload = _cells(client, "synthetic-no-jrc-fixture", bbox)
        assert status == 200
        jrc = _layer(payload, "jrc")
        assert jrc["disclosure"] == "not_captured" and jrc["edition"] is None and jrc["chunks"] == []
        assert _layer(payload, "tcl")["chunks"], "the other layers are still served"

        # (d) an older edition with a stored native store and an uncalculated in-extent cell: partly
        # captured. With no store at all: not captured, and no chunks.
        status, payload = _cells(client, "synthetic-old-store-fixture", bbox)
        assert status == 200
        partly = _layer(payload, "alerts")
        assert partly["edition"] == old_with_store and partly["disclosure"] == "partly_captured"
        assert partly["chunks"], "the cells of an uncalculated edition are still served as partial"
        assert _word(payload, "alerts", 0, 0, 16) == int(vizgrid.CellState.PARTIAL)
        assert _cover(payload, "alerts", 0, 0) == 0
        status, payload = _cells(client, "synthetic-old-no-store-fixture", bbox)
        assert status == 200
        missing = _layer(payload, "alerts")
        assert missing["edition"] == old_without_store and missing["disclosure"] == "not_captured"
        assert missing["chunks"] == []


def test_defaults(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    tcl[0, 0] = 5.0  # loss year 2005, inside f16 cell (0, 0)
    tcl[0, 16] = 20.0  # loss year 2020, inside f16 cell (0, 1)
    editions = _all_editions(cfg)
    geom = _geom_native(0, 64, 0, 64)
    db = _db(tmp_path, [{"list_id": LIST_ID, "alerts_window": ("2026-01-01", "2026-06-30")}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, win, editions)

    bbox = _bbox(geom)
    with _client(cfg, monkeypatch) as client:
        # (e) no selection params: the law's defaults, with the alert end at the List's own window end.
        status, payload = _cells(client, LIST_ID, bbox)
        assert status == 200
        assert payload["selection"] == {
            "tcl_years": [2021, 2022, 2023, 2024, 2025],
            "alert_start": "2026-01-01",
            "alert_end": "2026-06-30",
            "conf": ["high", "highest"],
            "ef_tcl_years": None,
        }
        # (f) 2005 and 2020 are positive only when `tcl_years` names them.
        assert _word(payload, "tcl", 0, 0, 16) == int(vizgrid.CellState.NEUTRAL)
        assert _word(payload, "tcl", 0, 1, 16) == int(vizgrid.CellState.NEUTRAL)
        status, chosen = _cells(client, LIST_ID, bbox, tcl_years=[2005, 2020])
        assert status == 200
        assert chosen["selection"]["tcl_years"] == [2005, 2020]
        assert _word(chosen, "tcl", 0, 0, 16) in (3, 4, 5)
        assert _word(chosen, "tcl", 0, 1, 16) in (3, 4, 5)


# ── storage full, served from J ───────────────────────────────────────────────────────────────────────────


def test_session_only_route(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    tcl[0:8, 0:8] = 21.0
    tcl[0:8, 128:136] = 21.0  # the second Location's own positive
    editions = _all_editions(cfg)
    geom1 = _geom_native(0, 64, 0, 64)
    geom2 = _geom_native(0, 64, 128, 192)
    db = _db(tmp_path, [{"list_id": LIST_ID, "locations": [(1, geom1), (2, geom2)]}])
    cfg.output.duckdb_path = db
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, vizgrid.footprint(geom1), editions)
    root = vizgrid.root(cfg)
    before = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert before

    cfg.viz.grid_store_max_gb = 1e-9
    bbox = _bbox(geom2)
    ex = _extents(db)
    with _client(cfg, monkeypatch) as client:
        status, ensure = _ensure(client, LIST_ID, 2)
        assert status == 200
        job = _await_job(ensure["job_id"])
        assert job.state == "ready" and job.persist == "session_only"
        status, payload = _cells(client, LIST_ID, bbox, job=ensure["job_id"])
        assert status == 200
        assert payload["job_state"] == "ready" and payload["persist"] == "session_only"
        assert _word(payload, "tcl", 0, 8, 16) in (3, 4, 5), "the seeded positive is served from J"
        # Every in-extent cell of the served response decodes != 0 (never blank inside B).
        chunk = _layer(payload, "tcl")["chunks"][0]
        decoded = _decode_chunk(chunk)
        mask = ex.mask(16, chunk["R"], chunk["C"])[
            chunk["row0"] - chunk["R"] * vizgrid.CHUNK : chunk["row0"] - chunk["R"] * vizgrid.CHUNK + chunk["h"],
            chunk["col0"] - chunk["C"] * vizgrid.CHUNK : chunk["col0"] - chunk["C"] * vizgrid.CHUNK + chunk["w"],
        ]
        assert bool(mask.any())
        assert np.all(decoded.state[mask] != 0)

        # Without the job id the same cells are the store's: state 1 at coverage 0.
        status, plain = _cells(client, LIST_ID, bbox)
        assert status == 200
        assert plain["job_state"] is None and plain["persist"] is None
        assert _word(plain, "tcl", 0, 8, 16) == int(vizgrid.CellState.PARTIAL)
        assert _cover(plain, "tcl", 0, 8) == 0

    after = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert after == before, "nothing under vizgrid/ may be removed or rewritten"
