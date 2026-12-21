# SPDX-License-Identifier: Apache-2.0
"""Dataset version item schema."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class DatasetVersionItem(BaseModel):
    """One dataset version known to the app (the registry row). `managed` is true only for a copy
    the app downloaded; an adopted or user-designated folder is read only and never written."""
    version_id: str
    cfg_key: str
    origin: Literal["downloaded", "adopted", "user_designated", "upstream"]
    state: Literal["ready", "scanning", "scan_failed", "remote"]
    entry_name: str | None = None
    upstream_location: str | None = None
    hash: str | None = None
    updatetime: str | None = None
    local_path: str | None = None
    copied_at: str | None = None
    size: int | None = None
    files: int | None = None
    local_fingerprint: str | None = None
    mtime_min: str | None = None
    mtime_max: str | None = None
    provenance_note: str | None = None
    job_id: str | None = None
    error_code: str | None = None
    created_at: str | None = None
    version_date: str | None = None
    date_kind: Literal["manifest_updatetime", "copied"] | None = None
    managed: bool = False
    under_root: bool = False
