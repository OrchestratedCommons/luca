# SPDX-License-Identifier: Apache-2.0

"""GET /api/s3-reads/history: every billed S3 read LUCA made, kept permanently with the price it was billed at."""

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.api.deps import get_config, get_db
from app.results import s3history

router = APIRouter(prefix="/api", tags=["s3-reads"])


class S3HistoryRow(BaseModel):
    day: str
    list_id: str | None = None          # null: a read that belongs to no list (manifest / probe / size check / download)
    list_name: str | None = None
    deleted: bool = False               # the list no longer exists (its reads and their cost are still here)
    phase: str
    dataset: str
    requests_by_op: dict[str, int] = {}
    cache_requests: int = 0             # served from the shared local store: never billed
    bytes: int
    cost_usd: float
    estimated: bool = False             # a row stored without a price, priced at the current model
    price_label: str | None = None      # the sole label the row was billed under; null when mixed
    price_labels: list[str] = []        # every label of the rows summed


class S3HistoryTotals(BaseModel):
    requests: int
    bytes: int
    cost_usd: float
    estimated: bool = False
    price_label: str | None = None
    price_labels: list[str] = []


class S3History(BaseModel):
    rows: list[S3HistoryRow] = []
    totals: S3HistoryTotals


@router.get("/s3-reads/history", response_model=S3History)
def get_s3_history(conn=Depends(get_db), cfg=Depends(get_config)):
    return s3history.history(conn, cfg.datasets.cost_model)
