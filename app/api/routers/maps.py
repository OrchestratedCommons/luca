# SPDX-License-Identifier: Apache-2.0

"""Map routes: the loader-config shim, per-Location viz status and the Location clear routes."""

import json

from fastapi import APIRouter, Depends, HTTPException
from shapely.geometry import shape

from app.api import schemas
from app.api.deps import get_config, get_db, get_db_rw
from app.api.routers.basemap import _satellite_descriptor
from app.api.routers.render import _viz_location_row, _viz_refusal
from app.config import AppConfig, loss_years
from app.core import footprint, viz_status, vizgrid
from app.results import queries

router = APIRouter(prefix="/api", tags=["maps"])


def _viz_contract_for(cfg: AppConfig) -> int | None:
    """The store contract every readiness read below is answered against.

    ONE locus for the contract on the readiness read surface: every route below passes this value
    through to the read function, so no route can forget to derive `format_changed`.
    """
    return vizgrid.VIZGRID_CONTRACT


def _budget_bytes(cfg: AppConfig) -> int:
    return int(cfg.analysis.memory_budget_gb * 1024**3)


def _footprint_for_location(cfg: AppConfig, conn, list_id: str, loc_id: int) -> tuple[int, int, str]:
    """Return (est_bytes, budget_bytes, footprint_state) and 404 when location is absent."""
    detail = queries.get_location_detail(conn, list_id, loc_id, loss_years(cfg.analysis), cfg)
    if detail is None:
        raise HTTPException(404, f"Location {loc_id} not found in list '{list_id}'")

    budget = _budget_bytes(cfg)
    geometry = detail.get("geometry_geojson")
    if geometry is None:
        return 0, budget, "within"

    if isinstance(geometry, str):
        try:
            geometry = json.loads(geometry)
        except Exception:  # noqa: BLE001 - malformed geometry should not 500 this endpoint
            return 0, budget, "within"

    try:
        bounds = shape(geometry).bounds
    except Exception:  # noqa: BLE001 - malformed geometry should not 500 this endpoint
        return 0, budget, "within"

    est = footprint.estimate_window_bytes(bounds)
    state = footprint.classify_footprint(est, budget, cfg.analysis.budget_near_fraction)
    return est, budget, state


def _status_response(cfg: AppConfig, conn, list_id: str, loc_id: int) -> schemas.VizStatusResponse:
    row = viz_status.get_status_row(
        conn, list_id, loc_id, viz_contract=_viz_contract_for(cfg)
    )
    est, budget, fstate = _footprint_for_location(cfg, conn, list_id, loc_id)
    return schemas.VizStatusResponse(
        list_id=list_id,
        location_id=loc_id,
        viz_status=row["status"],
        sort_rank=viz_status.sort_rank(row["status"]),
        est_bytes=est,
        budget_bytes=budget,
        footprint_state=fstate,
        error_message=row.get("error_message"),
        failure_reason=row.get("failure_reason"),
        version_date=row.get("version_date"),
        updated_at=str(row["updated_at"]) if row.get("updated_at") else None,
    )


def _mutation_result(
    conn,
    list_id: str,
    loc_id: int,
    cfg: AppConfig,
    *,
    ok: bool,
    fail_msg: str,
) -> schemas.VizStatusMutationResult:
    """Report the row's status AFTER the attempted transition, through the same read
    projection the routes use, so a refused mutation on an old-contract Complete row
    answers Idle `format_changed` rather than the Ready claim the routes deny."""
    row = viz_status.get_status_row(
        conn, list_id, loc_id, viz_contract=_viz_contract_for(cfg)
    )
    return schemas.VizStatusMutationResult(
        ok=ok,
        viz_status=row["status"],
        sort_rank=viz_status.sort_rank(row["status"]),
        failure_reason=row.get("failure_reason"),
        message=None if ok else fail_msg,
    )


@router.get("/maps/loader-config", response_model=schemas.MapsLoaderConfigResponse)
def maps_loader_config(cfg: AppConfig = Depends(get_config)) -> schemas.MapsLoaderConfigResponse:
    configured = bool((cfg.maps.google_maps_js_api_key or "").strip())
    message = None if configured else "Google Maps key not configured; OpenStreetMap is the default."
    return schemas.MapsLoaderConfigResponse(
        configured=configured,
        key=None,
        message=message,
        satellite=_satellite_descriptor(cfg),
    )


@router.get(
    "/lists/{list_id}/locations/{loc_id}/viz-status",
    response_model=schemas.VizStatusResponse,
)
def viz_status_read(
    list_id: str,
    loc_id: int,
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
):
    return _status_response(cfg, conn, list_id, loc_id)


@router.get(
    "/lists/{list_id}/viz-status",
    response_model=schemas.VizStatusListResponse,
)
def viz_status_list(
    list_id: str,
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizStatusListResponse:
    rows = queries.get_viz_status_for_list(
        conn, list_id, viz_contract=_viz_contract_for(cfg)
    )
    return schemas.VizStatusListResponse(
        list_id=list_id,
        rows=[
            schemas.VizStatusRowItem(
                location_id=r["location_id"],
                viz_status=r["viz_status"],
                sort_rank=r["sort_rank"],
                error_message=r.get("error_message"),
                failure_reason=r.get("failure_reason"),
                version_date=r.get("version_date"),
                updated_at=str(r["updated_at"]) if r.get("updated_at") is not None else None,
            )
            for r in rows
        ],
    )


@router.post(
    "/lists/{list_id}/locations/{loc_id}/viz-tag",
    response_model=schemas.VizStatusMutationResult,
)
def viz_tag(
    list_id: str,
    loc_id: int,
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
):
    _footprint_for_location(cfg, conn, list_id, loc_id)
    ok = viz_status.tag(
        conn, list_id, loc_id, retag_contract=_viz_contract_for(cfg)
    )
    return _mutation_result(
        conn,
        list_id,
        loc_id,
        cfg,
        ok=ok,
        fail_msg="Tag not allowed from current state.",
    )


@router.post(
    "/lists/{list_id}/locations/{loc_id}/viz-cancel",
    response_model=schemas.VizStatusMutationResult,
)
def viz_cancel(
    list_id: str,
    loc_id: int,
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
):
    _footprint_for_location(cfg, conn, list_id, loc_id)
    ok = viz_status.cancel(conn, list_id, loc_id)
    return _mutation_result(
        conn,
        list_id,
        loc_id,
        cfg,
        ok=ok,
        fail_msg="Cancel only allowed from Requested or Processing.",
    )


@router.post(
    "/lists/{list_id}/locations/{loc_id}/viz-retry",
    response_model=schemas.VizStatusMutationResult,
)
def viz_retry(
    list_id: str,
    loc_id: int,
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
):
    _footprint_for_location(cfg, conn, list_id, loc_id)
    ok = viz_status.retry(conn, list_id, loc_id)
    return _mutation_result(
        conn,
        list_id,
        loc_id,
        cfg,
        ok=ok,
        fail_msg="Retry only allowed from Failed.",
    )


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
# The Location clear routes
#
# Beside `viz-tag` / `viz-cancel` / `viz-retry`, over the clear core (`vizgrid.clear_overlap` /
# `vizgrid.clear_locations`), through the ONE refusal helper (`render._viz_refusal`).
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════


def _viz_list_refs(refs) -> list[schemas.VizListRef]:
    """`(list_id, name)` pairs as the wire names them (the core already sorted them)."""
    return [schemas.VizListRef(list_id=str(list_id), name=str(name)) for list_id, name in refs]


def _viz_clear_body(result: "vizgrid.ClearResult") -> schemas.VizClearResponse:
    """A COMPLETED clear as the wire body; only the core's `cleared` outcome reaches this.

    `freed_bytes` rides through as `None` when the core could not measure it, so a clear whose
    walk was incomplete states that instead of a partial figure."""
    return schemas.VizClearResponse(
        outcome="cleared",
        freed_bytes=None if result.freed_bytes is None else int(result.freed_bytes),
        kept_cells=int(result.kept_cells),
        kept_lists=_viz_list_refs(result.kept_lists),
        rows_cleared=int(result.rows_cleared),
        files_removed=int(result.files_removed),
    )


def _viz_clear_refusal(result: "vizgrid.ClearResult") -> HTTPException:
    """The refusal for a core result that is not `cleared` (the route table's `detail.code`).

    A `clear_failed` (and a `usage_unknown` reached on the SECOND usage read) may already have moved rows and removed files, so those numbers ride
    BESIDE `code`; the card must never read "Nothing was removed" when something was. This is the ONE
    mapping every clear route uses (the Settings routes import it), so no route can report a partial
    clear as an empty one.

    A freed figure that could not be measured is sent as an explicit `null`, never omitted.
    A zero figure is omitted, so a client can tell "freed 0" from "unknown".
    """
    if result.outcome == "overlap_changed":
        status, code = 409, "overlap_changed"
    elif result.outcome in ("usage_unknown", "clear_failed"):
        status, code = 503, result.outcome
    else:
        # A loud unknown: the four outcomes above ARE the vocabulary (`vizgrid.CLEAR_OUTCOMES`);
        # an outcome the vocabulary does not name is a server-side defect, answered as one.
        status, code = 500, "clear_outcome_unknown"
    detail: dict = {"code": code}
    if result.outcome == "overlap_changed":
        detail["lists"] = [
            {"list_id": str(list_id), "name": str(name)} for list_id, name in result.overlap
        ]
    if result.detail:
        detail["message"] = str(result.detail)
    if result.freed_bytes is None:
        detail["freed_bytes"] = None
    elif int(result.freed_bytes):
        detail["freed_bytes"] = int(result.freed_bytes)
    for key in ("rows_cleared", "files_removed"):
        value = int(getattr(result, key))
        if value:
            detail[key] = value
    return HTTPException(status_code=status, detail=detail)


def _viz_location_guard(conn, list_id: str, loc_id: int) -> None:
    """`location_not_found` and `no_geometry` as their own refusals, never collapsed."""
    exists, geometry = _viz_location_row(conn, list_id, loc_id)
    if not exists:
        raise _viz_refusal(404, "location_not_found", f"Location {loc_id} not found in list {list_id!r}")
    if geometry is None or not str(geometry).strip():
        raise _viz_refusal(409, "no_geometry", f"Location {loc_id} of list {list_id!r} has no geometry")


@router.get(
    "/lists/{list_id}/locations/{loc_id}/viz-clear/overlap",
    response_model=schemas.VizOverlapResponse,
)
def viz_clear_overlap(
    list_id: str,
    loc_id: int,
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizOverlapResponse:
    """The Hard clear's consent preview: the Lists that would also lose pixels."""
    _viz_location_guard(conn, list_id, loc_id)
    try:
        overlap = vizgrid.clear_overlap(cfg, conn, [(list_id, loc_id)])
    except vizgrid.ExtentsUnknown as exc:
        raise _viz_refusal(503, "usage_unknown", str(exc)) from exc
    return schemas.VizOverlapResponse(lists=_viz_list_refs(overlap))


@router.post(
    "/lists/{list_id}/locations/{loc_id}/viz-clear",
    response_model=schemas.VizClearResponse,
)
def viz_clear(
    list_id: str,
    loc_id: int,
    body: schemas.VizClearRequest,
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizClearResponse:
    """Clear (or, with consent, Hard clear) one Location's map data."""
    _viz_location_guard(conn, list_id, loc_id)
    result = vizgrid.clear_locations(
        cfg,
        conn,
        [(list_id, loc_id)],
        hard=bool(body.hard),
        acknowledged=frozenset(str(item) for item in body.acknowledged),
    )
    if result.outcome != "cleared":
        raise _viz_clear_refusal(result)
    return _viz_clear_body(result)
