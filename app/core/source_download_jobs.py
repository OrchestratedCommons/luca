# SPDX-License-Identifier: Apache-2.0

"""Durable download job rows and the local-copy manifest.

Owns the `source_download_jobs` table in the jobs DuckDB, its state sets, and the manifest written
beside each completed local copy. `source_download.py` re-exports this module.
"""

from __future__ import annotations

import json
import os
from typing import Iterable
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import duckdb

from app.config import AppConfig
from app.ingest import jobstore

DownloadState = Literal[
    "queued", "running", "pausing", "paused", "cancelling", "cancelled", "interrupted", "failed", "done"
]

ACTIVE_STATES: tuple[str, ...] = ("queued", "running", "pausing", "cancelling")

# Stop (cancel) discards the partial copy, so a cancelled job is not resumable: the next download starts over.
# Pause keeps the landed bytes and stays resumable.
RESUMABLE_STATES: tuple[str, ...] = ("paused", "interrupted", "failed")

TERMINAL_STATES: tuple[str, ...] = ("cancelled", "failed", "done")

MANIFEST_NAME = "luc-analytics-local-copy.json"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if dt else None

_COLUMNS = (
    "job_id", "cfg_key", "source_uri", "destination", "state", "bytes_total", "bytes_done",
    "files_total", "files_done", "lease_owner", "lease_at", "error_code", "error_detail",
    "created_at", "updated_at", "completed_at", "manifest_json", "acknowledged_cost",
)

# Columns added to the table after creation (ALTER ... ADD COLUMN, NULL default): readers that select
# the original columns by name never see these.
_ADDED_COLUMNS = ("copy_dir",)

_SELECT_COLUMNS = _COLUMNS + _ADDED_COLUMNS


def init_download_store(cfg: AppConfig) -> None:
    jobstore.init_jobstore(cfg)
    with jobstore.rw(cfg) as con:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS source_download_jobs (
                job_id            VARCHAR PRIMARY KEY,
                cfg_key           VARCHAR NOT NULL,
                source_uri        VARCHAR NOT NULL,
                destination       VARCHAR NOT NULL,
                state             VARCHAR NOT NULL,
                bytes_total       BIGINT DEFAULT 0,
                bytes_done        BIGINT DEFAULT 0,
                files_total       INTEGER DEFAULT 0,
                files_done        INTEGER DEFAULT 0,
                lease_owner       VARCHAR,
                lease_at          TIMESTAMP,
                error_code        VARCHAR,
                error_detail      VARCHAR,
                created_at        TIMESTAMP,
                updated_at        TIMESTAMP,
                completed_at      TIMESTAMP,
                manifest_json     VARCHAR,
                acknowledged_cost BOOLEAN DEFAULT FALSE
            )
            """
        )
        # the job's own versioned copy directory (a new download never lands in an earlier version's)
        con.execute("ALTER TABLE source_download_jobs ADD COLUMN IF NOT EXISTS copy_dir VARCHAR")


def _row_to_dict(row) -> dict | None:
    if row is None:
        return None
    d = dict(zip(_SELECT_COLUMNS, row))
    for key in ("lease_at", "created_at", "updated_at", "completed_at"):
        if isinstance(d.get(key), datetime):
            d[key] = _iso(d[key].replace(tzinfo=timezone.utc) if d[key].tzinfo is None else d[key])
    d["acknowledged_cost"] = bool(d.get("acknowledged_cost"))
    for key in ("bytes_total", "bytes_done", "files_total", "files_done"):
        d[key] = int(d.get(key) or 0)
    return d


def _select(where: str, params: list, *, order: str = "", limit: str = "") -> list[dict]:
    cfg = params.pop(0)
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return []
    sql = f"SELECT {', '.join(_SELECT_COLUMNS)} FROM source_download_jobs WHERE {where} {order} {limit}"
    with jobstore.ro(cfg) as con:
        try:
            rows = con.execute(sql, params).fetchall()
        except duckdb.CatalogException:
            return []
        except duckdb.BinderException:
            rows = None  # a table created without the added columns: add them, then read again
    if rows is None:
        init_download_store(cfg)
        with jobstore.ro(cfg) as con:
            rows = con.execute(sql, params).fetchall()
    return [d for d in (_row_to_dict(r) for r in rows) if d]


def get_job(cfg: AppConfig, job_id: str) -> dict | None:
    rows = _select("job_id = ?", [cfg, job_id])
    return rows[0] if rows else None


def latest_job(cfg: AppConfig, cfg_key: str) -> dict | None:
    rows = _select("cfg_key = ?", [cfg, cfg_key], order="ORDER BY created_at DESC", limit="LIMIT 1")
    return rows[0] if rows else None


def active_job(cfg: AppConfig, cfg_key: str) -> dict | None:
    placeholders = ",".join("?" * len(ACTIVE_STATES))
    rows = _select(f"cfg_key = ? AND state IN ({placeholders})", [cfg, cfg_key, *ACTIVE_STATES], order="ORDER BY created_at DESC", limit="LIMIT 1")
    return rows[0] if rows else None


def _update(cfg: AppConfig, job_id: str, *, expect: Iterable[str] | None = None, **fields) -> bool:
    sets = [f"{k} = ?" for k in fields] + ["updated_at = ?"]
    vals = list(fields.values()) + [_now(), job_id]
    where = "job_id = ?"
    if expect is not None:
        expect = tuple(expect)
        where += f" AND state IN ({','.join('?' * len(expect))})"
        vals.extend(expect)
    with jobstore.rw(cfg) as con:
        rows = con.execute(
            f"UPDATE source_download_jobs SET {', '.join(sets)} WHERE {where} RETURNING job_id", vals
        ).fetchall()
    return len(rows) == 1


def local_copy_dir(destination: str, source_uri: str) -> Path:
    """The LEGACY layout (jobs created before versioned copy directories): `<destination>/<store name>`."""
    name = source_uri.rstrip("/").rsplit("/", 1)[-1] or "store"
    return Path(destination) / name


def copy_dir_for(job: dict) -> Path:
    """Where THIS job's copy lands: its recorded versioned directory, else the legacy layout (older rows)."""
    return Path(job["copy_dir"]) if job.get("copy_dir") else local_copy_dir(job["destination"], job["source_uri"])


def read_local_manifest(cfg: AppConfig, cfg_key: str) -> dict | None:
    """The manifest written beside the local copy of the LATEST completed download of `cfg_key`."""
    rows = _select("cfg_key = ? AND state = 'done'", [cfg, cfg_key], order="ORDER BY completed_at DESC", limit="LIMIT 1")
    if not rows:
        return None
    job = rows[0]
    path = copy_dir_for(job) / MANIFEST_NAME
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        if job.get("manifest_json"):
            try:
                data = json.loads(job["manifest_json"])
            except ValueError:
                return None
        else:
            return None
    data["job_id"] = job["job_id"]
    return data
