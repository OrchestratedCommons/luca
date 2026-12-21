# SPDX-License-Identifier: Apache-2.0

"""Per-location routes: the detail read for a window, location edits, and the single-location export."""

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
import io
from app import i18n
from app.api.deps import get_db, get_db_rw, get_config, request_csv_dialect, request_language
from app.api import schemas
from app.results import alerts_dates, export, queries, vintage, window
from app.results.csv_format import CsvDialect
from app.config import loss_years

router = APIRouter(prefix="/api", tags=["detail"])


def _data_used_ef(conn, list_id: str) -> dict | None:
    """The EF analysis' "Data used" statement: the same `vintage.data_used` over the EF view of the list's merged
    provenance (`ef_wins`, as the EF CSV sidecar reads it), limited to the datasets the EF pass alone reads
    (`datasets.ef_only_keys`), so the year-2020-baseline datasets (sbtn, jrc) are never named. `None` unless the list
    has the ef analysis (`export._list_has_ef`)."""
    if not export._list_has_ef(conn, list_id):
        return None
    return vintage.ef_data_used(queries.get_list_dataset_versions(conn, list_id, ef_wins=True)[list_id])

@router.get("/lists/{list_id}/locations/{loc_id}/detail",
            response_model=schemas.LocationDetail)
def location_detail(
    list_id: str,
    loc_id: int,
    start: str | None = None,
    end: str | None = None,
    conn=Depends(get_db),
    cfg=Depends(get_config),
    lang: str = Depends(request_language),
):
    start_day: int | None = None
    end_day: int | None = None
    if (start is None) != (end is None):
        raise HTTPException(400, "start/end must be provided together")
    if start is not None and end is not None:
        # The ONE resolved window: a stored list keeps its own bounds; a list with none resolves the
        # publisher's content date for the version in use, then the run date. No results -> unavailable.
        w = window.resolve_window(conn, cfg, list_id)
        if w.source == "config_default":
            raise HTTPException(400, i18n.t(lang, "errors.alertsWindowUnavailable"))
        s, e = window.validate_custom_window(start, end, w.floor, w.stamp)
        start_day = alerts_dates.alert_day_number_from_date(s)
        end_day = alerts_dates.alert_day_number_from_date(e)

    d = queries.get_location_detail(
        conn,
        list_id,
        loc_id,
        loss_years(cfg.analysis),
        cfg,
        start_day=start_day,
        end_day=end_day,
    )
    if d is None:
        raise HTTPException(404, i18n.t(lang, "errors.locationNotFound", loc_id=loc_id, list_id=list_id))
    # The one "Data used" statement the PDF block renders (from the list's recorded run provenance)
    win = window.resolve_window(conn, cfg, list_id)
    return schemas.LocationDetail(
        **d,
        data_used=vintage.data_used(d.get("post2020_dataset_version")),
        data_used_ef=_data_used_ef(conn, list_id),
        alerts_stamp_source=win.stamp_source,
        alerts_window_start=win.start,
        alerts_window_end=win.end,
    )


@router.patch("/lists/{list_id}/locations/{loc_id}",
              response_model=schemas.LocationDetail)
def update_location_endpoint(list_id: str, loc_id: int,
                             body: schemas.UpdateLocationRequest,
                             conn=Depends(get_db_rw),
                             cfg=Depends(get_config),
                             lang: str = Depends(request_language)):
    name = body.name
    if name is not None:
        name = name.strip()
        if not name:
            raise HTTPException(400, i18n.t(lang, "errors.locationNameEmpty"))
        if len(name) > 200:
            raise HTTPException(400, i18n.t(lang, "errors.locationNameTooLong", max=200))
    if body.annotation is not None and len(body.annotation) > 2000:
        raise HTTPException(400, i18n.t(lang, "errors.annotationTooLong", max=2000))
    if not queries.update_location(conn, list_id, loc_id,
                                   name=name, annotation=body.annotation):
        raise HTTPException(404, i18n.t(lang, "errors.locationNotFound", loc_id=loc_id, list_id=list_id))
    return schemas.LocationDetail(**queries.get_location_detail(conn, list_id, loc_id, loss_years(cfg.analysis), cfg))


@router.get("/lists/{list_id}/locations/{loc_id}/export")
def export_location(
    list_id: str,
    loc_id: int,
    start: str | None = None,
    end: str | None = None,
    conn=Depends(get_db),
    cfg=Depends(get_config),
    lang: str = Depends(request_language),
    dialect: CsvDialect = Depends(request_csv_dialect),
):
    start_day: int | None = None
    end_day: int | None = None
    if (start is None) != (end is None):
        raise HTTPException(400, "start/end must be provided together")
    if start is not None and end is not None:
        # The ONE resolved window: a stored list keeps its own bounds; a list with none resolves the
        # publisher's content date for the version in use, then the run date. No results -> unavailable.
        w = window.resolve_window(conn, cfg, list_id)
        if w.source == "config_default":
            raise HTTPException(400, i18n.t(lang, "errors.alertsWindowUnavailable"))
        s, e = window.validate_custom_window(start, end, w.floor, w.stamp)
        start_day = alerts_dates.alert_day_number_from_date(s)
        end_day = alerts_dates.alert_day_number_from_date(e)

    years = loss_years(cfg.analysis)
    payload = export.unified_csv_bytes(
        conn,
        list_id,
        "detail",
        years,
        loc_id=loc_id,
        start_day=start_day,
        end_day=end_day,
        lang=lang,
        dialect=dialect,
    )
    if payload is None:
        raise HTTPException(404, i18n.t(lang, "errors.locationNotFound", loc_id=loc_id, list_id=list_id))
    filename = f"location-{loc_id}-detail.csv"
    return StreamingResponse(io.BytesIO(payload), media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'})
