# SPDX-License-Identifier: Apache-2.0
"""The Local data payload's version section: wire models and how they are composed.

Kept beside `schemas.py` and `routers/settings.py` rather than in them so those files stay small. The models extend
the base Local data models, so the section's existing fields are unchanged."""
from __future__ import annotations

import logging
import os
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.api import deps, schemas
from app.config import AppConfig
from app.core import cache_identity, sourceconfig, upstream, versions
from app.core.datasets import _DATASET_KEYS
from app.results import list_records, queries, vintage

logger = logging.getLogger(__name__)

DateKind = Literal["manifest_updatetime", "copied", "first_cached"]


class VersionWri(BaseModel):
    model_config = ConfigDict(extra="forbid")
    latest: bool
    listed_at: str | None


class VersionRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str
    date: str | None
    date_kind: DateKind | None
    current: bool
    wri: VersionWri | None
    lists: list[schemas.VizListRef]
    copies: list[str]


class DatasetVersions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cfg_key: str
    map_layer: str | None
    configured: bool | None
    current_listed: bool
    versions: list[VersionRow]
    lists_unrecorded: list[schemas.VizListRef]


class LocalDataEntry(schemas.LocalDataEntry):
    identity: str
    version_key: str
    users: list[schemas.VizListRef]


class LocalDataResponse(schemas.LocalDataResponse):
    entries: list[LocalDataEntry]  # type: ignore[assignment]
    lists_state: Literal["ok", "unknown"]
    datasets: list[DatasetVersions]


def read_list_records(cfg: AppConfig) -> list[tuple[str, str, str | None]] | None:
    """Every List's `(list_id, name, dataset_version)`, or `None` when they cannot be read (never `[]` for a failure).
    A results database that does not exist yet holds no Lists, which is a determination, not a failure."""
    if not os.path.exists(cfg.output.duckdb_path):
        return []
    try:
        conn = deps.connect_for_request(cfg, read_only=True)
        try:
            # the file can exist before the first list (a background worker creates it): no Lists yet, not "unknown"
            if not queries.display_tables_exist(conn):
                return []
            return list_records.get_list_records(conn)
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - tolerant: an unreadable Lists table is reported as unknown
        logger.warning("local data: the Lists could not be read; the version home reports them as unknown", exc_info=True)
        return None


def _inputs(cfg: AppConfig, cfg_key: str, snapshot: dict | None) -> dict:
    """The per-dataset inputs the registry, the source and the snapshot give, each read tolerantly."""
    try:
        rows = versions.list_versions(cfg, cfg_key)
    except Exception:  # noqa: BLE001
        rows = []
    try:
        selected = versions.selected_version(cfg, cfg_key, sourceconfig.effective_source(cfg, cfg_key))
    except Exception:  # noqa: BLE001 - no row, KeyError or a registry error: the card reads no registry row
        selected = None
    try:
        identity = cache_identity.source_identity(cfg, cfg_key)
    except Exception:  # noqa: BLE001
        identity = None
    try:
        snap_entry = upstream.find_entry(snapshot, upstream.entry_name(cfg, cfg_key)) if snapshot else None
    except Exception:  # noqa: BLE001
        snap_entry = None
    return {"rows": rows, "selected_row": selected, "current_identity": identity, "snapshot_entry": snap_entry,
            "read_at": (snapshot or {}).get("read_at")}


def _configured(cfg: AppConfig, cfg_key: str) -> bool | None:
    """True when the dataset reads from a source; False when none is set (no `uris` entry or an empty location);
    `None` (unknown) when the source could not be read, never False for a failure."""
    try:
        return bool(sourceconfig.effective_source(cfg, cfg_key).location)
    except KeyError:
        return False
    except Exception:  # noqa: BLE001 - a registry or config read failure is unknown, not unset
        logger.warning("local data: the source of %s could not be read; reporting configured as unknown", cfg_key, exc_info=True)
        return None


def compose(cfg: AppConfig, wire_entries: list[dict], layer_cfg_keys: dict[str, str]) -> tuple[list[dict], str, list[dict]]:
    """`(entries, lists_state, datasets)`: the wire entries gain `identity`, `version_key`, `users` and their
    version's date; `datasets` is one group per configured dataset in card order, then any other folder's group.
    `layer_cfg_keys` is the map-layer to dataset mapping, passed by the route."""
    records = read_list_records(cfg)
    state = "ok" if records is not None else "unknown"
    try:
        snapshot = upstream.load_snapshot(cfg)
    except Exception:  # noqa: BLE001
        snapshot = None
    layer_of = {cfg_key: layer for layer, cfg_key in layer_cfg_keys.items()}
    keys = list(_DATASET_KEYS) + sorted({e["dataset"] for e in wire_entries} - set(_DATASET_KEYS))
    out_entries: dict[str, dict] = {}
    datasets: list[dict] = []
    for cfg_key in keys:
        mine = [{**e, "identity": versions.entry_identity(e)} for e in wire_entries if e["dataset"] == cfg_key]
        recs = [(lid, name, vintage.recorded_version(dv, cfg_key)) for lid, name, dv in (records or [])]
        home = versions.version_home(cfg_key, entries=mine, records=recs, **_inputs(cfg, cfg_key, snapshot))
        by_copy = {copy: v for v in home["versions"] for copy in v["copies"]}
        for e in mine:
            v = by_copy[e["id"]]
            out_entries[e["id"]] = {**e, "version_key": v["key"], "users": home["users"][e["id"]],
                                    "version_date": v["date"], "date_source": v["date_kind"] or "unknown"}
        datasets.append({"cfg_key": cfg_key, "map_layer": layer_of.get(cfg_key),
                         "configured": _configured(cfg, cfg_key), "current_listed": home["current_listed"], "versions": home["versions"],
                         "lists_unrecorded": home["lists_unrecorded"]})
    return [out_entries[e["id"]] for e in wire_entries], state, datasets
