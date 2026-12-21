# SPDX-License-Identifier: Apache-2.0

"""Preflight routes: estimate a location's or a list's analysis size against the memory budget before any
work is queued.
"""

import json

from fastapi import APIRouter, Depends, HTTPException
from shapely.geometry import shape

from app.api import schemas
from app.api.deps import get_config, get_db
from app.core.footprint import N_DATASETS, _cell_counts, classify_footprint, estimate_window_bytes
from app.config import loss_years
from app.results import queries

router = APIRouter(prefix="/api", tags=["preflight"])


def _budget_bytes(cfg) -> int:
    return int(cfg.analysis.memory_budget_gb * 1024**3)


def _response_for_bounds(bounds, cfg) -> schemas.PreflightResponse:
    est_bytes = estimate_window_bytes(bounds)
    x_cells, y_cells = _cell_counts(bounds)
    budget_bytes = _budget_bytes(cfg)
    return schemas.PreflightResponse(
        est_bytes=est_bytes,
        budget_bytes=budget_bytes,
        state=classify_footprint(est_bytes, budget_bytes, cfg.analysis.budget_near_fraction),
        cell_count=x_cells * y_cells,
        n_datasets=N_DATASETS,
    )


@router.get(
    "/lists/{list_id}/locations/{loc_id}/preflight",
    response_model=schemas.PreflightResponse,
)
def location_preflight(list_id: str, loc_id: int, conn=Depends(get_db), cfg=Depends(get_config)):
    detail = queries.get_location_detail(conn, list_id, loc_id, loss_years(cfg.analysis), cfg)
    if detail is None:
        raise HTTPException(404, f"Location {loc_id} not found in list '{list_id}'")

    geometry = detail.get("geometry_geojson")
    if geometry is None:
        return schemas.PreflightResponse(
            est_bytes=0,
            budget_bytes=_budget_bytes(cfg),
            state="within",
            cell_count=0,
            n_datasets=N_DATASETS,
        )

    return _response_for_bounds(shape(geometry).bounds, cfg)


@router.get("/lists/{list_id}/preflight", response_model=schemas.PreflightResponse)
def list_preflight(list_id: str, conn=Depends(get_db), cfg=Depends(get_config)):
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, f"List '{list_id}' not found")

    rows = queries.get_polygons_overlay(conn, list_id)
    minx = miny = maxx = maxy = None
    for row in rows:
        raw = row.get("geometry_geojson")
        if not raw:
            continue
        try:
            bounds = shape(json.loads(raw)).bounds
        except Exception:  # noqa: BLE001 - skip malformed geometry
            continue
        if minx is None:
            minx, miny, maxx, maxy = bounds
        else:
            minx = min(minx, bounds[0])
            miny = min(miny, bounds[1])
            maxx = max(maxx, bounds[2])
            maxy = max(maxy, bounds[3])

    if minx is None:
        return schemas.PreflightResponse(
            est_bytes=0,
            budget_bytes=_budget_bytes(cfg),
            state="within",
            cell_count=0,
            n_datasets=N_DATASETS,
        )

    return _response_for_bounds((minx, miny, maxx, maxy), cfg)
