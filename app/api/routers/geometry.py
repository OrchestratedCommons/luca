# SPDX-License-Identifier: Apache-2.0

"""GET /api/geometry/size-readback — the derived-size readback, served by its ONE owner.

This endpoint exists so the frontend never owns the formula. It is pure and
stateless: no file, no DB, no auth surface change. It returns `derive_readback(...)`
verbatim; if this endpoint is unavailable the UI shows an unavailable state and NO
number, because there is nowhere else a number could legitimately come from.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from app.api.deps import get_config
from app.ingest import geometry_build as gb

router = APIRouter(prefix="/api/geometry", tags=["geometry"])


@router.get("/size-readback")
def size_readback(
    size_value: float | None = Query(None),
    size_unit: str | None = Query(None),
    buffer_value: float | None = Query(None),
    buffer_unit: str | None = Query(None),
    cfg=Depends(get_config),
):
    try:
        readback = gb.derive_readback(
            size_value=size_value,
            size_unit=size_unit,
            buffer_value=buffer_value,
            buffer_unit=buffer_unit,
        )
    except gb.SizeUnitError as e:
        # A missing unit is a REFUSAL here too — the readback never guesses a unit.
        return JSONResponse(
            status_code=422,
            content={"code": "SIZE_UNIT_REQUIRED", "message": str(e),
                     "detail": {"size_units": list(cfg.ingest.aoi_size_units),
                                "buffer_units": list(cfg.ingest.aoi_buffer_units)}},
        )
    except gb.SizeValueError as e:
        return JSONResponse(
            status_code=422,
            content={"code": "SIZE_VALUE_INVALID", "message": str(e), "detail": {}},
        )

    readback["size_units"] = list(cfg.ingest.aoi_size_units)
    readback["buffer_units"] = list(cfg.ingest.aoi_buffer_units)
    return readback
