# SPDX-License-Identifier: Apache-2.0

"""The ensure and cells routes: refusal vocabulary, job states, device pixel ratio admission and concurrency."""

from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest

from app import tier_contract as tc
from app.core import vizgrid

from tests.vizgrid_routes_support import (  # noqa: F401
    LIST_ID,
    PITCH,
    TCL_KEY,
    _all_editions,
    _await_job,
    _bbox,
    _cells,
    _cfg,
    _clear_module_state,
    _client,
    _db,
    _ensure,
    _fill_cell,
    _geom_native,
    _inject,
    _seed_tiers,
    _single_process,
    _sources,
    _word,
)


# ── the refusal vocabulary ────────────────────────────────────────────────────────────────────────────────


def test_ensure_refusals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _db(
        tmp_path,
        [
            {
                "list_id": LIST_ID,
                "locations": [(1, _geom_native(0, 64, 0, 64)), (2, None)],
            }
        ],
    )
    cfg.output.duckdb_path = db
    with _client(cfg, monkeypatch) as client:
        status, payload = _ensure(client, LIST_ID, 1, factor=32)
        assert status == 400 and payload["detail"]["code"] == "factor_not_enabled"
        status, payload = _ensure(client, LIST_ID, 99)
        assert status == 404 and payload["detail"]["code"] == "location_not_found"
        status, payload = _ensure(client, LIST_ID, 2)
        assert status == 409 and payload["detail"]["code"] == "no_geometry"
        status, payload = _ensure(client, LIST_ID, 1)
        assert status == 200 and payload["job_state"] in ("computing", "ready")

    # The multi-worker gate is the other refusal (its own cause).
    cfg_multi = _cfg(tmp_path / "multi")
    cfg_multi.output.duckdb_path = db
    with _client(cfg_multi, monkeypatch, web_concurrency="2") as client:
        status, payload = _ensure(client, LIST_ID, 1)
        assert status == 503 and payload["detail"]["code"] == "executor_unavailable"


def test_cells_refusals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    _inject(monkeypatch, _sources())
    db = _db(
        tmp_path,
        [
            {
                "list_id": LIST_ID,
                "locations": [(1, _geom_native(0, 64, 0, 64)), (2, "not a geometry at all")],
            }
        ],
    )
    cfg.output.duckdb_path = db
    bbox = _bbox(_geom_native(0, 64, 0, 64))
    with _client(cfg, monkeypatch) as client:
        status, payload = _cells(client, LIST_ID, bbox, factor=32)
        assert status == 400 and payload["detail"]["code"] == "factor_not_enabled"
        status, payload = _cells(client, LIST_ID, bbox, zoom=99)
        assert status == 400 and payload["detail"]["code"] == "zoom_invalid"
        status, payload = _cells(client, LIST_ID, bbox, zoom="abc")
        assert status == 400 and payload["detail"]["code"] == "zoom_invalid"
        status, payload = _cells(client, LIST_ID, "1,2,3")
        assert status == 400 and payload["detail"]["code"] == "bbox_invalid"
        west = -180.0
        east = -180.0 + 140_000 * PITCH
        south = 90.0 - 140_000 * PITCH
        status, payload = _cells(client, LIST_ID, f"{west},{south},{east},90.0")
        assert status == 400 and payload["detail"]["code"] == "bbox_too_large"
        status, payload = _cells(client, LIST_ID, bbox, alert_start="not-a-date")
        assert status == 400 and payload["detail"]["code"] == "date_invalid"
        status, payload = _cells(client, LIST_ID, bbox, conf="bogus")
        assert status == 400 and payload["detail"]["code"] == "conf_invalid"
        status, payload = _cells(client, LIST_ID, bbox, pool=4)
        assert status == 400 and payload["detail"]["code"] == "pool_not_supported"
        status, payload = _cells(client, "synthetic-missing-list-fixture", bbox)
        assert status == 404 and payload["detail"]["code"] == "list_not_found"
        status, payload = _cells(client, LIST_ID, bbox)
        assert status == 409 and payload["detail"]["code"] == "extents_unknown"
        assert "2" in payload["detail"].get("message", ""), "the refusal names the Location"


# ── the job's state and persist on the cells response ─────────────────────────────────────────────────────


def test_cells_job_states(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[0:8, 0:8] = 21.0
    editions = _all_editions(cfg)
    geom = _geom_native(0, 64, 0, 64)
    db = _db(tmp_path, [{"list_id": LIST_ID}])
    cfg.output.duckdb_path = db
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, vizgrid.footprint(geom), editions)
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        # `computing`: a job still in the table answers with its own state.
        computing = vizgrid.Job(
            job_id="synthetic-computing-job-fixture",
            list_id=LIST_ID,
            location_id=1,
            factor=16,
            editions=(("tcl", editions["tcl"]),),
        )
        vizgrid._jobs[computing.job_id] = computing
        status, payload = _cells(client, LIST_ID, bbox, job=computing.job_id)
        assert status == 200
        assert payload["job_state"] == "computing" and payload["persist"] == "stored"

        # `expired`: an id the table does not hold, with no overlay.
        status, payload = _cells(client, LIST_ID, bbox, job="synthetic-unknown-job-fixture")
        assert status == 200
        assert payload["job_state"] == "expired" and payload["persist"] is None

        # `ready` + `stored`: a real job that published.
        status, ensure = _ensure(client, LIST_ID, 1)
        assert status == 200
        job = _await_job(ensure["job_id"])
        assert job.state == "ready" and job.persist == "stored"
        status, payload = _cells(client, LIST_ID, bbox, job=ensure["job_id"])
        assert status == 200
        assert payload["job_state"] == "ready" and payload["persist"] == "stored"
        assert _word(payload, "tcl", 0, 0, 16) in (3, 4, 5)

        # `failed`: a store whose identity no longer matches is a failure, by name. A DIFFERENT key
        # (factor 8) is used so the request does not join the ready job above.
        attrs_path = vizgrid.store_dir(cfg, "tcl", editions["tcl"], 1) / "zarr.json"
        document = json.loads(attrs_path.read_text(encoding="utf-8"))
        document["attributes"]["layer"] = "sbtn"
        attrs_path.write_text(json.dumps(document), encoding="utf-8")
        status, ensure = _ensure(client, LIST_ID, 1, factor=8)
        assert status == 200
        job = _await_job(ensure["job_id"])
        assert job.state == "failed"
        assert job.layer_outcomes["tcl"] == "store_mismatch"
        status, payload = _cells(client, LIST_ID, bbox, factor=8, job=ensure["job_id"])
        assert status == 200
        assert payload["job_state"] == "failed"


# ── the OPTIONAL device pixel ratio on `viz/cells` ────────────────────────────────────────────────────────
#
# The route's admission floor is ONE DEVICE PIXEL when the client sends its ratio (`SUB_PIXEL_PITCH_DEVICE_PX /
# dpr` CSS px) and the 2 CSS px floor when it does not. The arithmetic is asserted where it is used: at
# zoom 14 a factor-1 cell is 1.165 CSS px, so it is admitted at DPR 1 and refused (substituted) without a ratio; at
# zoom 13 it is 0.583 CSS px, admitted at DPR 2 (1.165 device px) and not at DPR 1. At zoom 7 a factor-64 cell is
# 0.583 CSS px — under one device pixel — and 64 is the coarsest tier, so the honest answer is `below_draw_floor`.
def test_native_max_admission_by_device_pixel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path, tier_factors=(1, 8, 16, 32, 64))
    sources = _sources(nrows=256, ncols=256)
    _inject(monkeypatch, sources)
    sources[TCL_KEY]["band_data"].values[:, :] = 21.0  # a dense, fully calculated area
    editions = _all_editions(cfg)
    geom = _geom_native(0, 256, 0, 256)
    db = _db(tmp_path, [{"list_id": LIST_ID, "locations": [(1, geom)]}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts", "sbtn", "jrc"):
        _seed_tiers(cfg, layer, win, editions)
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        # (a) SERVED at the native factor, because the client sent the ratio that makes it a screen pixel.
        status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=14, dpr=1)
        assert status == 200
        assert payload["state"] == "served" and payload["served_factor"] == 1

        # The SAME scene WITHOUT a ratio keeps the 2 CSS px floor and substitutes to 8 — the answer for a caller
        # that sends no ratio (the route test that pins it is test_admission_steps_coarser_never_refuses_coarsest; this is the same-scene contrast).
        status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=14)
        assert status == 200
        assert payload["state"] == "substituted" and payload["served_factor"] == 8

        # (b) the same at a lower zoom needs a HIGHER ratio: 0.583 CSS px is one device pixel at DPR 2.
        status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=13, dpr=2)
        assert status == 200
        assert payload["state"] == "served" and payload["served_factor"] == 1
        # ...and at DPR 1 the same request is substituted, because 0.583 device px is not a screen pixel.
        status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=13, dpr=1)
        assert status == 200
        assert payload["state"] == "substituted" and payload["served_factor"] == 8

        # (c) SUBSTITUTED over the budget. With a 10-cell cap NO coarser candidate fits (8x is 1024 cells,
        # 16x is 256, 32x is 64, 64x is 16), so the COARSEST candidate (64) is served whatever its count,
        # and its cell still clears one device pixel (37.28 CSS px at zoom 14).
        cfg.analysis.grid_max_cells = 10
        cfg.analysis.zoom_adaptive.enabled = False
        status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=14, dpr=1)
        assert status == 200
        assert payload["state"] == "substituted" and payload["served_factor"] == 64
        cfg.analysis.grid_max_cells = 40_000
        cfg.analysis.zoom_adaptive.enabled = True

        # (d) BELOW_DRAW_FLOOR: factor 64 at zoom 7 with a ratio (0.583 device px) and no coarser tier exists.
        status, payload = _cells(client, LIST_ID, bbox, factor=64, zoom=7, dpr=1)
        assert status == 200
        assert payload["state"] == "below_draw_floor" and payload["served_factor"] is None
        # The contrast that keeps it honest: the SAME factor and zoom without a ratio is also below the floor, and at
        # zoom 8 with a ratio the 64x cell (1.165 device px) IS admitted — so the outcome is the floor's, not a stub.
        status, payload = _cells(client, LIST_ID, bbox, factor=64, zoom=7)
        assert status == 200 and payload["state"] == "below_draw_floor"
        status, payload = _cells(client, LIST_ID, bbox, factor=64, zoom=8, dpr=1)
        assert status == 200 and payload["state"] == "served" and payload["served_factor"] == 64

        # (e) A ratio that is not a finite positive number is REFUSED by name, never silently ignored.
        for bad in (0, -1, "abc"):
            status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=14, dpr=bad)
            assert status == 400 and payload["detail"]["code"] == "dpr_invalid", bad

        # (f) The unchanged refusals, in the same invocation: a factor outside the ladder, and a bbox over the
        # 16-chunk envelope.
        status, payload = _cells(client, LIST_ID, bbox, factor=4, zoom=14, dpr=1)
        assert status == 400 and payload["detail"]["code"] == "factor_not_enabled"
        west = -180.0
        east = -180.0 + 140_000 * PITCH
        south = 90.0 - 140_000 * PITCH
        status, payload = _cells(client, LIST_ID, f"{west},{south},{east},90.0", factor=1, zoom=14, dpr=1)
        assert status == 400 and payload["detail"]["code"] == "bbox_too_large"

        # (g) THE THRESHOLD ZOOM AT DPR 2, BOTH SIDES. The 16-chunk envelope is unchanged, and this
        # pins what that means for the native-at-one-device-pixel case a ratio enables: a 1280 x 800 CSS
        # viewport at zoom 13, plus the client's one-cell rim, spans ~2200 x ~1375 native cells, which at
        # this window's offset meets 24 factor-1 store chunks — so the route refuses with `bbox_too_large`
        # (intended: the client's retry ladder answers 8 and the view shows forced Auto with the envelope
        # reason). The SAME VIEWPORT at zoom 14 spans ~1100 x ~689 native cells, meets 9, and IS admitted as
        # native factor 1.
        projection = cfg.ui.projection_m_per_px_z0
        offset = 384  # native cells into the chunk, so the window straddles the 512-cell store chunk grid
        west = -180.0 + offset * PITCH
        north = 90.0 - offset * PITCH

        def viewport_bbox(zoom: float) -> str:
            cell_css = tc.cell_css_px(1, zoom, projection)
            span_w = (1280 / cell_css + 2) * PITCH  # 1280 CSS px + one native-cell rim each side
            span_h = (800 / cell_css + 2) * PITCH
            return f"{west},{north - span_h},{west + span_w},{north}"

        status, payload = _cells(client, LIST_ID, viewport_bbox(13), factor=1, zoom=13, dpr=2)
        assert status == 400 and payload["detail"]["code"] == "bbox_too_large"
        status, payload = _cells(client, LIST_ID, viewport_bbox(14), factor=1, zoom=14, dpr=2)
        assert status == 200 and payload["state"] == "served" and payload["served_factor"] == 1
        # The same viewport WITHOUT a ratio keeps the 2 CSS px floor and substitutes to 8, so the `served`
        # factor 1 above is the RATIO's doing, not a change to the envelope.
        status, payload = _cells(client, LIST_ID, viewport_bbox(14), factor=1, zoom=14)
        assert status == 200 and payload["state"] == "substituted" and payload["served_factor"] == 8

        # (h) A BLANK `dpr=` is ABSENT, not invalid: it takes the legacy 2 CSS px floor, exactly like the
        # no-ratio request above, and is never refused with `dpr_invalid`.
        for blank in ("", "   "):
            status, payload = _cells(client, LIST_ID, bbox, factor=1, zoom=14, dpr=blank)
            assert status == 200 and payload["state"] == "substituted" and payload["served_factor"] == 8, blank


# ── concurrent viz/cells requests never 500 (never crash the worker) ──────────────────────────────────────


def test_concurrent_viz_cells_never_500(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The viz tile compressor is not shared across the route's `run_in_threadpool` threads.

    A single module-level `ZstdCompressor` shared by concurrent `viz/cells` requests corrupted the heap:
    `ZstdError` 500s, then `free(): invalid pointer` -> abort/SIGSEGV. 8 threads issue the route at once;
    every answer is the route's clean response, never a 500.
    """
    cfg = _cfg(tmp_path)
    sources = _sources()
    _inject(monkeypatch, sources)
    tcl = sources[TCL_KEY]["band_data"].values
    _fill_cell(tcl, 1, 0, 0, 1)
    editions = _all_editions(cfg)
    geom = _geom_native(0, 512, 0, 512)
    db = _db(tmp_path, [{"list_id": LIST_ID, "locations": [(1, geom)]}])
    cfg.output.duckdb_path = db
    win = vizgrid.footprint(geom)
    for layer in ("tcl", "alerts"):
        _seed_tiers(cfg, layer, win, editions)
    bbox = _bbox(geom)

    with _client(cfg, monkeypatch) as client:
        statuses: list[int] = []
        lock = threading.Lock()

        def work() -> None:
            for _ in range(8):
                status, _payload = _cells(client, LIST_ID, bbox, factor=1, zoom=16)
                with lock:
                    statuses.append(status)

        workers = [threading.Thread(target=work) for _ in range(8)]
        for thread in workers:
            thread.start()
        for thread in workers:
            thread.join()

    assert len(statuses) == 64
    assert statuses.count(200) >= 1, statuses
    assert all(200 <= s < 400 or s in (404, 409) for s in statuses), statuses
    assert 500 not in statuses, statuses
