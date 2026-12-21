# SPDX-License-Identifier: Apache-2.0

"""The data attribution block: GET /api/attribution (general) and GET /api/lists/{list_id}/attribution.

The PDF report and the app's "Data sources" panel read these routes; the CSV exports embed the same text
(app/results/export.py). The text itself lives in app/results/attribution.py. The general block needs no
database, so the footer works before any list exists.
"""

from fastapi import APIRouter, Depends, HTTPException, Query

from app import i18n
from app.api.deps import get_db, request_language
from app.results import attribution, queries

router = APIRouter(prefix="/api", tags=["attribution"])


def _checked(analysis: str) -> str:
    if analysis not in attribution.ANALYSIS_DATASETS:
        raise HTTPException(400, f"Unknown analysis '{analysis}' (expected {'|'.join(attribution.ANALYSIS_DATASETS)})")
    return analysis


@router.get("/attribution")
def get_attribution(analysis: str = Query("detail"), lang: str = Depends(request_language)):
    """The general block, dated today, in the request's language (`?lang=`, the luc_lang cookie, Accept-Language)."""
    return attribution.payload(_checked(analysis), attribution.accessed_on(None), lang=lang)


@router.get("/lists/{list_id}/attribution")
def get_list_attribution(
    list_id: str, analysis: str = Query("detail"), conn=Depends(get_db), lang: str = Depends(request_language),
):
    """The block for one list's outputs: its access date (the end of its last run) and the datasets it read."""
    analysis = _checked(analysis)
    meta = queries.get_list_meta(conn, list_id)
    if meta is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    version = queries.get_list_dataset_versions(conn, list_id).get(list_id)
    return attribution.payload(
        analysis, attribution.accessed_on(meta), synthetic=attribution.is_synthetic(version), lang=lang,
    )
