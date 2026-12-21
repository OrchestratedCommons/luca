# SPDX-License-Identifier: Apache-2.0

"""Migrate the configured display DB once at API startup.

The list read path selects `lists.run_started_at` / `lists.run_finished_at`
(`app/results/queries.py`), but the only other migration points are the commit/seed paths
(`app/results/bridge.py`, `app/results/seed.py`). Without a startup migration, an
existing display DB would answer `GET /api/lists` with a BinderException 500
until some run committed. This runs the existing migration (`schema.init_db`)
once, before the first request.

There is one migration mechanism: `schema.init_db` (never a copy). This module only
owns the startup orchestration and the outcome classification.

Outcomes (one line per attempt, token carried as `outcome=<token>`):
  migrated        the DB exists and `init_db` ran
  skipped_absent  no DB file; startup creates none
  skipped_busy    a holder clash on the DB (`dbconnect.is_config_clash`)
  failed          any other exception, logged with its type; startup continues
"""

from __future__ import annotations

import logging
import os

from app.results import dbconnect, schema

log = logging.getLogger(__name__)


def migrate_display_db(db_path: str, *, retry_s: float, years: list[int]) -> str:
    """Migrate the configured display DB at startup. Returns the outcome token; never raises."""
    if not os.path.exists(db_path):
        log.info("display DB migration outcome=skipped_absent path=%s", db_path)
        return "skipped_absent"
    try:
        conn = dbconnect.connect(db_path, retry_s=retry_s)
        try:
            schema.init_db(conn, years)
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001 — startup must never fail because of the migration
        if dbconnect.is_config_clash(exc):
            log.info("display DB migration outcome=skipped_busy path=%s", db_path)
            return "skipped_busy"
        log.warning("display DB migration outcome=failed path=%s exc_type=%s",
                    db_path, type(exc).__name__, exc_info=True)
        return "failed"
    log.info("display DB migration outcome=migrated path=%s", db_path)
    return "migrated"
