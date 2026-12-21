# SPDX-License-Identifier: Apache-2.0

"""GET /api/health: the liveness route (exempt from the access key) and the app's health summary.

It answers 200 whenever the process serves, so a container health check can call it. The body says whether
the display DB is readable and whether each background worker is healthy, in closed tokens only: the
exception behind a failure goes to the server log, never into this unauthenticated response.
"""

import logging
import os

from fastapi import APIRouter, Request

from app.api import deps, schemas
from app.config import AppConfig
from app.results import dbconnect, queries

router = APIRouter(prefix="/api", tags=["health"])
log = logging.getLogger(__name__)

# (wire name, app.state flag set by the lifespan worker starts in app/api/main_workers.py)
_WORKER_FLAGS = (
    ("uploads", "async_uploads_ok"),
    ("downloads", "download_worker_ok"),
    ("viz_drain", "viz_worker_ok"),
    ("viz_executor", "viz_executor_ok"),
)


def _probe_db(cfg: AppConfig) -> tuple[str, int]:
    """('ok', list count) or a closed failure token with 0."""
    path = cfg.output.duckdb_path
    if not os.path.exists(path):
        return "db_missing", 0
    try:
        conn = dbconnect.connect(path, read_only=True, retry_s=cfg.output.connect_retry_s)
    except Exception as exc:  # noqa: BLE001 - classified into a closed token; the cause is logged
        if dbconnect.is_config_clash(exc):
            return "db_busy", 0
        log.warning("health: results database could not be opened", exc_info=True)
        return "db_unavailable", 0
    try:
        # a fresh install has no results tables until the first list is created: empty and readable, not a failure
        if not queries.display_tables_exist(conn):
            return "ok", 0
        conn.execute("SELECT 1 FROM v_post2020_display LIMIT 0")   # schema probe
        return "ok", int(conn.execute("SELECT count(*) FROM lists").fetchone()[0])
    except Exception:  # noqa: BLE001 - degrade rather than 500; the cause is logged
        log.warning("health: results database is not queryable", exc_info=True)
        return "db_unavailable", 0
    finally:
        conn.close()


@router.get("/health", response_model=schemas.HealthResponse)
def health(request: Request):
    # The demo parity state is config-sourced (single source: cfg.demo). The banner and this
    # message derive from the same place so a change is one edit. The config is read at call time, like
    # the request DB dependency reads it, so both name the same display DB.
    cfg = deps.get_config()
    workers = {name: bool(getattr(request.app.state, attr, True)) for name, attr in _WORKER_FLAGS}
    db, list_count = _probe_db(cfg)
    return schemas.HealthResponse(
        status="ok" if db == "ok" and all(workers.values()) else "degraded",
        duckdb_present=db != "db_missing",
        list_count=list_count,
        message=cfg.demo.banner_message,
        parity_state=cfg.demo.parity_state,
        async_uploads_ok=workers["uploads"],
        db=db,
        workers=workers,
    )
