# SPDX-License-Identifier: Apache-2.0

"""Viz-grid routes: ensure a location's viz grid is built and serve the compressed cell tiles for the map.
Request parsing and the response models live here; the grid itself is built by app/core/vizgrid.py.
"""

from __future__ import annotations

import base64
import dataclasses
import math
import threading
from contextlib import contextmanager
from datetime import date, timedelta
from typing import Literal

import numpy as np
import zstandard
from fastapi import APIRouter, Depends, HTTPException, Query
from starlette.concurrency import run_in_threadpool

from app.api import schemas
from app.api.deps import get_config, get_db
from app.config import SUPPORTED_ZOOM_DOMAIN, loss_years
from app.core import datasets, gridcells, vizgrid
from app.results import queries, window
from app.tier_contract import (
    DRAW_FLOOR_CSS_PX,
    SUB_PIXEL_PITCH_DEVICE_PX,
    cell_css_px,
    native_window_for_bounds,
)

router = APIRouter(prefix="/api", tags=["render"])


def _parse_wire_number(raw: str | None, *, integral: bool) -> float | int | None:
    """The one declared query-parameter parser.

    Returns the parsed value, or None when absent. Raises ValueError when a present member
    is not parseable at its declared type. `zoom` parses as a FLOAT (fractional zooms are
    legal, e.g. `?zoom=13.6`); `band`/`agg` parse as INTEGERS
    only (a non-integral value is refused, never truncated).
    """
    if raw is None:
        return None
    s = raw.strip()
    if s == "":
        return None
    try:
        if integral:
            if not s.lstrip("+- ").isdigit():
                raise ValueError(f"not integral: {raw!r}")
            return int(s)
        return float(s)
    except ValueError as exc:
        raise ValueError(f"unparseable wire number {raw!r}") from exc


def grid_max_cells_for_zoom_explained(
    cfg, zoom: int | None, *, explicit: bool = False
) -> tuple[int, Literal["max_cells", "zoom_curve"]]:
    """Map Leaflet zoom to an effective grid-cell budget (a REFUSAL BOUND),
    paired with WHICH limb produced it.

    Demoted from DRIVER: this number no longer selects cell size (the band's `agg` does).
    It is the budget ceiling an over-big grid is refused against.

    TWO REGIMES, ONE FUNCTION (limb table):
    - explicit, `zoom_adaptive` enabled -> `max_cells_ceiling`, term `max_cells`;
    - explicit, absent/disabled -> `grid_max_cells`, term `max_cells`;
    - AUTO, no zoom / no za / disabled -> `grid_max_cells`, term `max_cells`;
    - AUTO, curve wins -> `int(base * mult)`, term `zoom_curve`;
    - AUTO, ceiling wins -> `ceiling`, term `max_cells`.
    The last two rows are ONE `min(ceiling, curve)` statement and TWO DIFFERENT
    propositions — a caller receiving only the integer cannot recover which one it holds,
    so the min is an explicit comparison naming its winner under a fixed tie order (a tie
    reports `max_cells`, which outranks `zoom_curve`).
    """
    base = int(cfg.analysis.grid_max_cells)
    za = getattr(cfg.analysis, "zoom_adaptive", None)
    if explicit:
        if za is not None and getattr(za, "enabled", True):
            return int(getattr(za, "max_cells_ceiling", 200000)), "max_cells"
        return base, "max_cells"
    if zoom is None or za is None or not getattr(za, "enabled", True):
        return base, "max_cells"

    baseline = int(getattr(za, "baseline_zoom", 12))
    native = int(getattr(za, "native_zoom", 19))
    step_mult = float(getattr(za, "step_mult", 2.0))
    refine_cap = float(getattr(za, "refine_cap", 16.0))
    ceiling = int(getattr(za, "max_cells_ceiling", 200000))

    z = max(baseline, min(int(zoom), native))
    mult = min(refine_cap, step_mult ** (z - baseline))
    if int(zoom) >= native:
        mult = refine_cap

    curve = int(base * mult)
    if curve >= ceiling:
        return ceiling, "max_cells"
    return curve, "zoom_curve"


def grid_max_cells_for_zoom(cfg, zoom: int | None, *, explicit: bool = False) -> int:
    """Thin int-returning wrapper over `grid_max_cells_for_zoom_explained`.

    Retained so existing callers get the plain integer; the sibling carries the limb disclosure.
    """
    return grid_max_cells_for_zoom_explained(cfg, zoom, explicit=explicit)[0]


def _year_codes(years: list[int] | None, start: int | None, end: int | None, ds_key: str) -> set[int] | None:
    """THE year -> code clamp: years (list form) or start/end (range form), clamped to 2001..(2000 + the dataset's
    encoding ceiling). None when neither form is given."""
    min_year = 2001
    max_year = datasets._ENCODING_CEILING[(ds_key, "band_data")] + 2000
    if years:
        return {y - 2000 for y in years if min_year <= y <= max_year}
    if start is not None or end is not None:
        lo = max(min_year, start if start is not None else min_year)
        hi = min(max_year, end if end is not None else max_year)
        return set(range(lo - 2000, hi - 2000 + 1)) if lo <= hi else set()
    return None


def _parse_date_filter(
    *,
    tcl_start_year: int | None,
    tcl_end_year: int | None,
    tcl_years: list[int] | None = None,
    alert_start: str | None,
    alert_end: str | None,
) -> gridcells.DateFilter | None:
    alert_day_lo: int | None = None
    alert_day_hi: int | None = None

    tcl_codes = _year_codes(tcl_years, tcl_start_year, tcl_end_year, "tcl_zarr")

    if alert_start is not None:
        try:
            alert_day_lo = (date.fromisoformat(alert_start) - datasets._ALERTS_EPOCH).days
        except ValueError as exc:
            raise ValueError("Invalid alert_start; expected ISO date YYYY-MM-DD") from exc
    if alert_end is not None:
        try:
            alert_day_hi = (date.fromisoformat(alert_end) - datasets._ALERTS_EPOCH).days
        except ValueError as exc:
            raise ValueError("Invalid alert_end; expected ISO date YYYY-MM-DD") from exc

    if tcl_codes is None and alert_day_lo is None and alert_day_hi is None:
        return None
    return gridcells.DateFilter(tcl_codes=tcl_codes, alert_day_lo=alert_day_lo, alert_day_hi=alert_day_hi)


_OPEN_PER_PASS = object()


def _no_request_connection():
    """The map routes' dependency slot for `conn`: the request opens no connection up front; the marker tells
    the handler to open its own (see _pass_connection)."""
    return _OPEN_PER_PASS


@contextmanager
def _pass_connection(conn):
    """The connection a map route reads through. On a request (`conn` is the route's `_OPEN_PER_PASS` marker):
    deps.get_db's own connection - the same database every other handler reads, with the same 503 answers when it
    is absent or busy - opened and closed here, on this worker thread. On a direct call: whatever the caller passed,
    unchanged (a connection, or None), exactly as before."""
    if conn is not _OPEN_PER_PASS:
        yield conn
        return
    request_db = get_db()
    own = next(request_db)
    try:
        yield own
    finally:
        request_db.close()


# The map grid's two routes. These routes ARE the map path, so nothing below is gated on a switch.
# There are no `/grid`, `/render` or `/tier` routes: those paths answer 404 (FastAPI's default).
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════

_VIZ_TILE_ZSTD_LOCAL = threading.local()


def _viz_tile_compress(payload: bytes) -> bytes:
    """The ONE viz-tile compressor: a per-thread `ZstdCompressor`, never shared across threads.

    python-zstandard compressor objects are NOT thread-safe. One compressor shared across
    `run_in_threadpool` threads corrupts the heap under concurrent viz/cells requests (ZstdError, then
    `free(): invalid pointer` -> abort/SIGSEGV). One compressor per thread keeps the wire bytes
    identical (same default level/params) with no shared state.
    """
    cctx = getattr(_VIZ_TILE_ZSTD_LOCAL, "cctx", None)
    if cctx is None:
        cctx = zstandard.ZstdCompressor()
        _VIZ_TILE_ZSTD_LOCAL.cctx = cctx
    return cctx.compress(payload)


def _viz_refusal(status: int, code: str, message: str | None = None) -> HTTPException:
    """The ONE refusal helper: `detail.code` is the contract, `detail.message` the human sentence."""
    detail: dict = {"code": code}
    if message:
        detail["message"] = message
    return HTTPException(status_code=status, detail=detail)


def _viz_location_row(conn, list_id: str, loc_id: int) -> tuple[bool, str | None]:
    """`(the row exists, its geometry text)`: a missing row is `location_not_found`, a NULL geometry is
    `no_geometry`, and the two must never collapse into one answer."""
    row = conn.execute(
        "SELECT geometry_geojson FROM post2020_results WHERE list_id = ? AND location_id = ?",
        [list_id, int(loc_id)],
    ).fetchone()
    if row is None:
        return False, None
    return True, row[0]


def _viz_native_store(cfg, layer: str, edition: str) -> bool:
    """Does a native store exist for this edition? (the `not_captured` discriminator.)"""
    try:
        return vizgrid.store_exists(cfg, layer, edition)
    except ValueError:
        return False


def _parse_viz_bbox(raw: str) -> tuple[float, float, float, float]:
    """`bbox=<w,s,e,n>` in degrees; raises ValueError for anything else (the route maps it to bbox_invalid)."""
    parts = str(raw).split(",")
    if len(parts) != 4:
        raise ValueError(f"bbox needs four comma-separated numbers (w,s,e,n), got {raw!r}")
    try:
        west, south, east, north = (float(part) for part in parts)
    except ValueError as exc:
        raise ValueError(f"bbox is not numeric: {raw!r}") from exc
    if not all(math.isfinite(value) for value in (west, south, east, north)):
        raise ValueError(f"bbox is not finite: {raw!r}")
    if west >= east or south >= north:
        raise ValueError(f"bbox is empty: {raw!r}")
    return west, south, east, north


def _parse_viz_conf(raw: str | None) -> frozenset[str] | None:
    """`conf=<comma list of ALERT_CLASSES>`; None when absent or empty (the default set applies)."""
    if raw is None:
        return None
    names = [part.strip().lower() for part in str(raw).split(",") if part.strip()]
    if not names:
        return None
    for name in names:
        if name not in vizgrid.ALERT_CLASSES:
            raise _viz_refusal(
                400,
                "conf_invalid",
                f"unknown alert class {name!r}; expected one of {list(vizgrid.ALERT_CLASSES)}",
            )
    return frozenset(names)


def _viz_selection(conn, cfg, list_id: str, tcl_years, alert_start, alert_end, classes, ef_tcl_years=None):
    """The request's selection: the defaults, overridden by the request's own members."""
    latest = window.resolve_list_window(conn, cfg, list_id).stamp
    latest_day = (date.fromisoformat(latest) - datasets._ALERTS_EPOCH).days
    default = vizgrid.default_selection(loss_years(cfg.analysis)[-1], latest_day)
    try:
        date_filter = _parse_date_filter(
            tcl_start_year=None,
            tcl_end_year=None,
            tcl_years=tcl_years,
            alert_start=alert_start,
            alert_end=alert_end,
        )
    except ValueError as exc:
        raise _viz_refusal(400, "date_invalid", str(exc)) from exc
    selection = vizgrid.selection_from_date_filter(date_filter, default=default, alert_classes=classes)
    if ef_tcl_years:
        selection = dataclasses.replace(
            selection, ef_tcl_codes=frozenset(_year_codes(ef_tcl_years, None, None, "filtered_tcl_zarr"))
        )
    return selection, latest_day


def _viz_chunk_window(win, factor: int, R: int, C: int) -> tuple[int, int, int, int]:
    """`(row0, col0, h, w)` of one store chunk ∩ the bbox's cell range, in GLOBAL cell indices."""
    r0 = max(win.row0 // factor, R * vizgrid.CHUNK)
    r1 = min((win.row1 - 1) // factor, (R + 1) * vizgrid.CHUNK - 1)
    c0 = max(win.col0 // factor, C * vizgrid.CHUNK)
    c1 = min((win.col1 - 1) // factor, (C + 1) * vizgrid.CHUNK - 1)
    return r0, c0, r1 - r0 + 1, c1 - c0 + 1


def _viz_layer_chunks(cfg, factor: int, win, selection, ex, pins, j_tiles,
                      layers: tuple[str, ...] = vizgrid.CORE_LAYERS) -> dict[str, dict]:
    """Every store chunk meeting the bbox, per layer, as a window of the ONE oracle's u16 wire.

    The raster words are exactly `cell_state(...).wire` over that window; the wire is the
    per-cell truth the renderer, the tooltip and the keyboard readout all read.
    """
    out: dict[str, dict] = {}
    for layer in layers:
        pin = pins[layer]
        edition = pin["edition"]
        chunks: list[dict] = []
        non_absent = 0
        density = bool(vizgrid.density_exact(layer, None, selection))
        if edition is None or (not pin["calculable"] and not _viz_native_store(cfg, layer, edition)):
            # nothing captured (edition null), or a pinned edition with no native store at all —
            # no chunks are served, so no cell of this layer can be mistaken for a calculation.
            out[layer] = {
                "chunks": [],
                "non_absent_cells": 0,
                "density_exact": density,
                "state_1_zero_cov": False,
                "partly_captured": False,
            }
            continue
        state_1_zero_cov = False
        for R, C in vizgrid.chunks_meeting(win, factor):
            states = vizgrid.cell_state(
                cfg, layer, edition, factor, R, C, selection, ex, j_tiles=j_tiles
            )
            if states.provenance_failed and int(factor) > 1:
                # This stored coarse chunk's provenance check failed, so the affected
                # cells are served state 6 (gray) and ONE repair is queued for it. The dedup key
                # (chunk, sidecar identity) lives in vizgrid, so a repeat request queues nothing.
                vizgrid.queue_repair(cfg, layer, edition, int(factor), int(R), int(C))
            density = bool(states.density_exact)
            row0, col0, h, w = _viz_chunk_window(win, factor, R, C)
            local = states.wire[
                row0 - R * vizgrid.CHUNK : row0 - R * vizgrid.CHUNK + h,
                col0 - C * vizgrid.CHUNK : col0 - C * vizgrid.CHUNK + w,
            ]
            words = np.asarray(local, dtype=np.uint16)
            non_absent += int(np.count_nonzero((words.astype(np.int64) & 0x7) != 0))
            if not state_1_zero_cov:
                decoded = vizgrid.decode_wire(words, factor)
                state_1_zero_cov = bool(
                    np.any((decoded.state == int(vizgrid.CellState.PARTIAL)) & (decoded.coverage == 0))
                )
            year_raster = None
            if layer == "eftcl" and states.year_codes is not None:
                ylocal = states.year_codes[
                    row0 - R * vizgrid.CHUNK : row0 - R * vizgrid.CHUNK + h,
                    col0 - C * vizgrid.CHUNK : col0 - C * vizgrid.CHUNK + w,
                ]
                year_raster = base64.b64encode(
                    _viz_tile_compress(np.ascontiguousarray(ylocal, dtype=np.uint8).tobytes())
                ).decode("ascii")
            chunk = (
                {
                    "factor": factor,
                    "R": int(R),
                    "C": int(C),
                    "row0": int(row0),
                    "col0": int(col0),
                    "h": int(h),
                    "w": int(w),
                    "raster": base64.b64encode(
                        _viz_tile_compress(
                            np.ascontiguousarray(words, dtype="<u2").tobytes()
                        )
                    ).decode("ascii"),
                }
            )
            if year_raster is not None:
                chunk["year_raster"] = year_raster
            if states.share is not None:
                slocal = states.share[
                    row0 - R * vizgrid.CHUNK : row0 - R * vizgrid.CHUNK + h,
                    col0 - C * vizgrid.CHUNK : col0 - C * vizgrid.CHUNK + w,
                ]
                chunk["share_raster"] = base64.b64encode(
                    _viz_tile_compress(np.ascontiguousarray(slocal, dtype=np.uint8).tobytes())
                ).decode("ascii")
            if states.year_shares is not None and states.share_years:
                yslocal = states.year_shares[
                    row0 - R * vizgrid.CHUNK : row0 - R * vizgrid.CHUNK + h,
                    col0 - C * vizgrid.CHUNK : col0 - C * vizgrid.CHUNK + w,
                ]
                chunk["share_years"] = [int(y) for y in states.share_years]
                chunk["year_share_raster"] = base64.b64encode(
                    _viz_tile_compress(np.ascontiguousarray(yslocal, dtype=np.uint8).tobytes())
                ).decode("ascii")
            chunks.append(chunk)
        out[layer] = {
            "chunks": chunks,
            "non_absent_cells": non_absent,
            "density_exact": density,
            "state_1_zero_cov": state_1_zero_cov,
            "partly_captured": bool(chunks) and state_1_zero_cov,
        }
    return out


def _viz_disclosure(pin: dict, built: dict) -> str:
    """The layer's pin disclosure, refined from the response actually served."""
    if pin["calculable"]:
        return pin["disclosure"]
    if not built["chunks"]:
        return "not_captured"
    return "partly_captured" if built["state_1_zero_cov"] else "pinned"


def _viz_layer_models(cfg, built: dict, pins: dict, selection, latest_day: int,
                      layer_ids: tuple[str, ...] = vizgrid.CORE_LAYERS) -> list[schemas.VizCellLayer]:
    """The wire models, one per served layer, with its edition, labels, disclosure, D and count."""
    layers: list[schemas.VizCellLayer] = []
    for layer in layer_ids:
        pin = pins[layer]
        last_data = None
        if layer == "alerts":
            # D = min(the selection's alert end, the pinned edition's latest alert date). The
            # edition's latest date is the List's own alerts window end, never today.
            end_day = min(int(selection.alert_day_hi), int(latest_day))
            last_data = (datasets._ALERTS_EPOCH + timedelta(days=end_day)).isoformat()
        layers.append(
            schemas.VizCellLayer(
                id=layer,
                edition=pin["edition"],
                version_date=pin["version_date"],
                date_source=pin["date_source"],
                disclosure=_viz_disclosure(pin, built[layer]),
                density_exact=bool(built[layer]["density_exact"]),
                last_data_included=last_data,
                non_absent_cells=int(built[layer]["non_absent_cells"]),
                chunks=[schemas.VizCellChunk(**chunk) for chunk in built[layer]["chunks"]],
            )
        )
    return layers


@router.post(
    "/lists/{list_id}/locations/{loc_id}/viz/ensure",
    response_model=schemas.VizEnsureResponse,
)
async def location_viz_ensure(
    list_id: str,
    loc_id: int,
    factor: str = Query(..., description="the requested tier factor (a member of viz.tier_factors)"),
    ef_lookback: bool = Query(False, description="also calculate the emissions-factor look-back layer (eftcl)"),
    conn=Depends(_no_request_connection),
    cfg=Depends(get_config),
):
    """Start, or join, the on-demand calculation of the Location's footprint.

    Scope: native + the requested tier. The job runs on `vizgrid._executor`, so it outlives this request,
    and the answer is immediate: `{job_id, job_state}`.
    """
    try:
        requested = _parse_wire_number(factor, integral=True)
    except ValueError as exc:
        raise _viz_refusal(400, "factor_not_enabled", str(exc)) from exc
    if requested is None or int(requested) not in vizgrid.vizgrid_tier_factors(cfg):
        raise _viz_refusal(
            400,
            "factor_not_enabled",
            f"factor {factor!r} is not in viz.tier_factors {list(vizgrid.vizgrid_tier_factors(cfg))}",
        )
    return await run_in_threadpool(
        _location_viz_ensure_blocking, list_id, int(loc_id), int(requested), conn, cfg, ef_lookback
    )


def _location_viz_ensure_blocking(list_id, loc_id, factor, conn, cfg, ef_lookback=False) -> schemas.VizEnsureResponse:
    with _pass_connection(conn) as pass_conn:
        exists, geometry = _viz_location_row(pass_conn, list_id, loc_id)
        if not exists:
            raise _viz_refusal(404, "location_not_found", f"Location {loc_id} not found in list {list_id!r}")
        if geometry is None or not str(geometry).strip():
            raise _viz_refusal(409, "no_geometry", f"Location {loc_id} of list {list_id!r} has no geometry")
        pins = vizgrid.list_pins(pass_conn, cfg, list_id)
    try:
        win = vizgrid.footprint(geometry)
    except Exception as exc:  # noqa: BLE001 — an unparseable outline is a loud unknown, never a crash
        raise _viz_refusal(
            409, "no_geometry", f"Location {loc_id} of list {list_id!r} has an unreadable geometry"
        ) from exc
    if not vizgrid.executor_ready():
        # This process holds no executor (it did not start, for example when WEB_CONCURRENCY>1).
        raise _viz_refusal(
            503, "executor_unavailable", "on-demand calculation is unavailable in this process"
        )
    editions = vizgrid.calculable_editions(pins)
    if not ef_lookback:
        editions = tuple((layer, edition) for layer, edition in editions if layer in vizgrid.CORE_LAYERS)
    job = vizgrid.ensure_job(cfg, list_id, loc_id, win, factor, editions)
    return schemas.VizEnsureResponse(job_id=job.job_id, job_state=job.state)


@router.get("/lists/{list_id}/viz/cells", response_model=schemas.VizCellsResponse)
async def list_viz_cells(
    list_id: str,
    factor: str = Query(..., description="the requested tier factor (a member of viz.tier_factors)"),
    zoom: str = Query(..., description="wire zoom (float), domain = SUPPORTED_ZOOM_DOMAIN"),
    bbox: str = Query(..., description="west,south,east,north in degrees"),
    tcl_years: list[int] | None = Query(default=None),
    ef_tcl_years: list[int] | None = Query(default=None),
    alert_start: str | None = None,
    alert_end: str | None = None,
    conf: str | None = None,
    job: str | None = None,
    pool: str | None = None,
    dpr: str | None = Query(
        default=None,
        description=(
            "the client's device pixel ratio; with it a candidate is admitted when its cell is at "
            "least one DEVICE pixel, without it the 2 CSS px draw floor applies"
        ),
    ),
    conn=Depends(_no_request_connection),
    cfg=Depends(get_config),
):
    """Every store chunk meeting the bbox, as the ONE oracle's u16 wire, per layer."""
    try:
        requested = _parse_wire_number(factor, integral=True)
    except ValueError as exc:
        raise _viz_refusal(400, "factor_not_enabled", str(exc)) from exc
    if requested is None or int(requested) not in vizgrid.vizgrid_tier_factors(cfg):
        raise _viz_refusal(
            400,
            "factor_not_enabled",
            f"factor {factor!r} is not in viz.tier_factors {list(vizgrid.vizgrid_tier_factors(cfg))}",
        )
    try:
        zoom_value = _parse_wire_number(zoom, integral=False)
    except ValueError as exc:
        raise _viz_refusal(400, "zoom_invalid", str(exc)) from exc
    if zoom_value is None or not schemas.zoom_in_wire_domain(float(zoom_value)):
        raise _viz_refusal(
            400,
            "zoom_invalid",
            f"zoom {zoom!r} is outside the supported domain {SUPPORTED_ZOOM_DOMAIN}",
        )
    try:
        west, south, east, north = _parse_viz_bbox(bbox)
    except ValueError as exc:
        raise _viz_refusal(400, "bbox_invalid", str(exc)) from exc
    win = native_window_for_bounds(west, south, east, north)
    if len(vizgrid.chunks_meeting(win, int(requested))) > 16:
        # The 16-chunk bound does not rest on the 2 CSS px floor: with a device ratio (`dpr`, below)
        # the floor can be as fine as ONE device pixel, so a NATIVE request on a large HiDPI view can
        # meet more than 16 factor-1 chunks (a 1280 x 800 CSS view at DPR 2, zoom 13, spans ~2200
        # native cells and meets ~24 at this window's offset). That refusal is INTENDED: the client's
        # retry ladder answers coarser and the view shows forced Auto with the envelope reason.
        # Without a ratio the 2 CSS px floor keeps every legacy request well under the bound. More
        # than 16 is a request the route refuses rather than decodes.
        raise _viz_refusal(
            400,
            "bbox_too_large",
            f"the bbox meets more than 16 store chunks at factor {int(requested)}",
        )
    if pool is not None:
        # Print mode is not implemented; naming the refusal keeps the request honest.
        raise _viz_refusal(400, "pool_not_supported", "print mode is not supported yet")
    # THE OPTIONAL DEVICE PIXEL RATIO.
    #
    # With a ratio the admission floor is ONE DEVICE PIXEL expressed in CSS px (`SUB_PIXEL_PITCH_DEVICE_PX
    # / dpr`); without one the existing 2 CSS px floor stands, so every legacy caller and every existing
    # route test is unaffected. A present-but-invalid ratio (zero, negative, not a number) is REFUSED with
    # its own code rather than silently ignored: a request that names a ratio and gets the old floor would
    # be answered by a rule the caller did not ask for, and the caller could not tell. A BLANK `dpr=` (or
    # whitespace) is ABSENT, not invalid: `_parse_wire_number` reads an empty member as unnamed, exactly as
    # every other query member is read, so it takes the legacy floor rather than `dpr_invalid`.
    try:
        dpr_value = _parse_wire_number(dpr, integral=False)
    except ValueError as exc:
        raise _viz_refusal(400, "dpr_invalid", str(exc)) from exc
    if dpr_value is not None and not (math.isfinite(float(dpr_value)) and float(dpr_value) > 0):
        raise _viz_refusal(
            400,
            "dpr_invalid",
            f"device pixel ratio {dpr!r} must be a finite positive number",
        )
    admission_floor_css_px = (
        DRAW_FLOOR_CSS_PX
        if dpr_value is None
        else SUB_PIXEL_PITCH_DEVICE_PX / float(dpr_value)
    )
    classes = _parse_viz_conf(conf)
    return await run_in_threadpool(
        _list_viz_cells_blocking,
        list_id,
        int(requested),
        float(zoom_value),
        win,
        tcl_years,
        alert_start,
        alert_end,
        classes,
        job,
        conn,
        cfg,
        admission_floor_css_px,
        ef_tcl_years,
    )


def _list_viz_cells_blocking(
    list_id,
    factor,
    zoom,
    win,
    tcl_years,
    alert_start,
    alert_end,
    classes,
    job_id,
    conn,
    cfg,
    admission_floor_css_px=DRAW_FLOOR_CSS_PX,
    ef_tcl_years=None,
) -> schemas.VizCellsResponse:
    ef_on = ef_tcl_years is not None
    served_layers = vizgrid.CORE_LAYERS + (vizgrid.EF_LAYERS if ef_on else ())
    with _pass_connection(conn) as pass_conn:
        if queries.get_list_meta(pass_conn, list_id) is None:
            raise _viz_refusal(404, "list_not_found", f"list {list_id!r} not found")
        selection, latest_day = _viz_selection(
            pass_conn, cfg, list_id, tcl_years, alert_start, alert_end, classes, ef_tcl_years
        )
        try:
            ex = vizgrid.extents(pass_conn, list_id)
        except vizgrid.ExtentsUnknown as exc:
            raise _viz_refusal(
                409,
                "extents_unknown",
                f"Location {exc.location_id} of list {list_id!r} has an unparseable geometry",
            ) from exc
        pins = vizgrid.list_pins(pass_conn, cfg, list_id)
        job_obj = vizgrid.job_for(list_id, job_id) if job_id else None
        j_tiles = job_obj.tiles if job_obj is not None else None
        max_cells = grid_max_cells_for_zoom(cfg, int(zoom))
        projection = cfg.ui.projection_m_per_px_z0
        candidates = [
            candidate
            for candidate in sorted(set(int(f) for f in vizgrid.vizgrid_tier_factors(cfg)))
            if candidate >= factor
            and cell_css_px(candidate, zoom, projection) >= admission_floor_css_px
        ]
        served_factor: int | None = None
        built: dict | None = None
        if candidates:
            for index, candidate in enumerate(candidates):
                candidate_built = _viz_layer_chunks(
                    cfg, candidate, win, selection, ex, pins, j_tiles, served_layers
                )
                largest = max(
                    (entry["non_absent_cells"] for entry in candidate_built.values()), default=0
                )
                # The first candidate whose largest per-layer count fits is served; the LAST
                # (coarsest) candidate is served whatever its count, never refused.
                if largest <= max_cells or index == len(candidates) - 1:
                    served_factor = candidate
                    built = candidate_built
                    break
    if built is None or served_factor is None:
        return schemas.VizCellsResponse(
            state="below_draw_floor",
            requested_factor=factor,
            served_factor=None,
            max_cells=max_cells,
            selection=_viz_selection_model(selection, ef_on),
            job_state=_viz_job_state(job_obj, job_id),
            persist=_viz_job_persist(job_obj, job_id),
            layers=[],
        )
    return schemas.VizCellsResponse(
        state="served" if served_factor == factor else "substituted",
        requested_factor=factor,
        served_factor=served_factor,
        max_cells=max_cells,
        selection=_viz_selection_model(selection, ef_on),
        job_state=_viz_job_state(job_obj, job_id),
        persist=_viz_job_persist(job_obj, job_id),
        layers=_viz_layer_models(cfg, built, pins, selection, latest_day, served_layers),
    )


def _viz_selection_model(selection, ef_on: bool = False) -> schemas.VizSelection:
    """The selection as the wire carries it: `tcl_years` lists EVERY applied year."""
    return schemas.VizSelection(
        tcl_years=sorted(int(code) + 2000 for code in selection.tcl_codes),
        alert_start=(datasets._ALERTS_EPOCH + timedelta(days=int(selection.alert_day_lo))).isoformat(),
        alert_end=(datasets._ALERTS_EPOCH + timedelta(days=int(selection.alert_day_hi))).isoformat(),
        conf=[name for name in vizgrid.ALERT_CLASSES if name in selection.alert_classes],
        ef_tcl_years=sorted(int(code) + 2000 for code in selection.ef_tcl_codes) if ef_on else None,
    )


def _viz_job_state(job_obj, job_id) -> str | None:
    """`null` without a `job`, the job's state with one, `expired` when its id is no longer held."""
    if job_obj is not None:
        return job_obj.state
    return "expired" if job_id else None


def _viz_job_persist(job_obj, job_id) -> str | None:
    if job_obj is not None:
        return job_obj.persist
    return None
