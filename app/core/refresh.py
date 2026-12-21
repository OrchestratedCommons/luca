# SPDX-License-Identifier: Apache-2.0

"""Dataset-refresh recompute: rebuild cached grid windows and list tables, and track refresh status.

Recomputes a list's hydrated windows and result tables against the current dataset version, with resumable state and a
status file for progress.
"""

from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import duckdb
from shapely.geometry import shape

from app.config import AppConfig, loss_years, resolve_alerts_window
from app.core import hydrate as hydrate_core
from app.core import s3meter
from app.core.datasets import RENDER_LAYER_DEFS, dataset_versions, open_datasets, read_dataset_meta
from app.core.engine import process_features
from app.ingest.reader import Feature
from app.results import store
from app.results import dbconnect
from app.results.bridge import bridge_run_to_list

_log = logging.getLogger(__name__)

REFRESH_STATE_NAME = "refresh_state.json"
REFRESH_STATUS_NAME = "refresh_status.json"
REFRESH_STATE_LOCK = ".refresh_state.lock"
_LIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")


@dataclass
class RefreshReport:
    version_id: str
    grids_recomputed: int = 0
    grids_skipped: int = 0
    lists_recomputed: int = 0
    lists_skipped: int = 0
    errors: list[str] = field(default_factory=list)


class DatasetInfraError(RuntimeError):
    """Raised when datasets cannot be opened for recompute."""


def current_dataset_version(cfg: AppConfig) -> str:
    return hydrate_core.current_dataset_version(cfg)


def _state_lock_path(cfg: AppConfig) -> Path:
    return hydrate_core.cache_root(cfg) / REFRESH_STATE_LOCK


def _state_path(cfg: AppConfig) -> Path:
    return hydrate_core.cache_root(cfg) / REFRESH_STATE_NAME


def _status_path(cfg: AppConfig) -> Path:
    return hydrate_core.cache_root(cfg) / REFRESH_STATUS_NAME


def load_refresh_state(cfg: AppConfig, version_id: str) -> dict:
    fresh = {
        "version_id": version_id,
        "done_lists": [],
        "started_at": datetime.now(timezone.utc).isoformat(),
        "status": "running",
    }
    p = _state_path(cfg)
    if not p.exists():
        return fresh

    with hydrate_core._file_lock(_state_lock_path(cfg)):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            return fresh
    return data if data.get("version_id") == version_id else fresh


def _save_state(cfg: AppConfig, state: dict) -> None:
    p = _state_path(cfg)
    p.parent.mkdir(parents=True, exist_ok=True)
    with hydrate_core._file_lock(_state_lock_path(cfg)):
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        tmp.replace(p)


def clear_refresh_state(cfg: AppConfig) -> None:
    _state_path(cfg).unlink(missing_ok=True)


def write_refresh_status(cfg: AppConfig, status: str, version_id: str, **extra) -> None:
    rec = {
        "status": status,
        "version_id": version_id,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        **extra,
    }
    p = _status_path(cfg)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(rec), encoding="utf-8")
    tmp.replace(p)


def read_refresh_status(cfg: AppConfig) -> dict | None:
    p = _status_path(cfg)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


def _grid_ds_keys() -> list[str]:
    return [row[2] for row in RENDER_LAYER_DEFS]


def recompute_grid_geom(cfg: AppConfig, ds_key: str, geom, version_id: str) -> Path:
    return hydrate_core.rehydrate_window(cfg, ds_key, geom, version_id)


def recompute_list(
    cfg: AppConfig,
    list_id: str,
    *,
    list_name: str | None = None,
    commodity: str | None = None,
    version_id: str | None = None,
    grids: bool = True,
    tables: bool = True,
    datasets: dict | None = None,
) -> RefreshReport:
    version_id = version_id or current_dataset_version(cfg)
    report = RefreshReport(version_id=version_id)

    conn = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=cfg.output.connect_retry_s)
    try:
        rows = conn.execute(
            "SELECT location_id, name, geometry_geojson, area_ha_target FROM post2020_results "
            "WHERE list_id = ? AND location_id >= 0 "
            "ORDER BY load_order NULLS LAST, location_id",
            [list_id],
        ).fetchall()
    finally:
        conn.close()

    feats = [
        Feature(
            location_id=row[0],
            name=row[1] or "",
            geometry=json.loads(row[2]) if row[2] else None,
            # Refresh rebuilds Features from STORED geometry, so the ingest-time
            # `_aoi_derived` is gone. Carry the persisted analytic target forward so a
            # dataset refresh cannot silently UN-MARK an unreconciled area.
            attrs=({"_aoi_derived": {"area_ha_target": row[3]}} if row[3] is not None else {}),
        )
        for row in rows
    ]

    if grids:
        for feat in feats:
            if not feat.geometry:
                continue
            geom = shape(feat.geometry)
            for ds_key in _grid_ds_keys():
                if hydrate_core.cached_path_for(cfg, ds_key, geom) is None:
                    report.grids_skipped += 1
                    continue
                recompute_grid_geom(cfg, ds_key, geom, version_id)
                report.grids_recomputed += 1

    if tables:
        _recompute_list_tables(
            cfg,
            list_id,
            feats,
            list_name,
            commodity,
            version_id,
            report,
            datasets=datasets,
        )

    return report


def _bridge_with_retry(
    display_db: str,
    run_db: str,
    run_id: str,
    list_id: str,
    list_name: str,
    window: dict,
    *,
    commodity: str | None,
    years: list[int],
    attempts: int = 2,
    connect_retry_s: float = 0.0,
) -> None:
    for i in range(attempts):
        try:
            bridge_run_to_list(
                display_db,
                run_db,
                run_id,
                list_id,
                list_name,
                window,
                commodity=commodity,
                years=years,
                connect_retry_s=connect_retry_s,
            )
            return
        except duckdb.Error:
            if i == attempts - 1:
                raise
            time.sleep(0.5)


def _recompute_list_tables(
    cfg: AppConfig,
    list_id: str,
    feats: list[Feature],
    list_name: str | None,
    commodity: str | None,
    version_id: str,
    report: RefreshReport,
    *,
    datasets: dict | None,
) -> None:
    if not feats:
        return

    # the recompute's billed reads (opens and analysis): one non-list meter, phase `refresh` (joins an outer meter)
    # the recompute is a LIST read (list_id = the refreshed list). A meter already open at entry owns its rows
    # (the refresh joins it and writes nothing); only a meter this block opened is written here.
    owns_meter = s3meter.active() is None
    meter = None
    try:
        with s3meter.metering(list_id, "refresh") as meter:
            if datasets is None:
                try:
                    datasets = open_datasets(cfg)
                except Exception as exc:  # noqa: BLE001
                    raise DatasetInfraError(f"open_datasets failed during refresh: {exc}") from exc

            meta = read_dataset_meta(datasets, cfg=cfg)
            window = resolve_alerts_window(cfg.analysis, meta["derived_floor"], meta["derived_stamp"])
            post_rows, alert_rows, alert_bins = process_features(feats, datasets, cfg, window)
    finally:
        if owns_meter:
            try:
                s3meter.write_display(cfg.output.duckdb_path, meter, connect_retry_s=cfg.output.connect_retry_s,
                                      cost_model=cfg.datasets.cost_model)
            except Exception:  # noqa: BLE001 - a failed measurement write never fails the refresh
                _log.warning("refresh could not record the S3 reads of %s", list_id, exc_info=True)

    ok_rows = [r for r in post_rows if getattr(r, "status", "ok") == "ok"]
    if not ok_rows:
        report.errors.append(
            f"list {list_id}: recompute produced no OK rows (all {len(post_rows)} features errored) "
            "— list preserved, tables NOT re-bridged"
        )
        return

    if not _LIST_ID_RE.match(list_id):
        raise ValueError(f"unsafe list_id for run-db filename: {list_id!r}")

    display_db = cfg.output.duckdb_path

    ro_conn = dbconnect.connect(display_db, read_only=True, retry_s=cfg.output.connect_retry_s)
    try:
        annos = ro_conn.execute(
            "SELECT location_id, annotation FROM post2020_results "
            "WHERE list_id = ? AND annotation IS NOT NULL",
            [list_id],
        ).fetchall()
    finally:
        ro_conn.close()

    run_id = f"refresh-{list_id}"
    run_db = f"{display_db}.{run_id}.run.duckdb"
    years = loss_years(cfg.analysis)
    now = datetime.now(timezone.utc)
    versions = {"__ss3_version__": version_id, **dataset_versions(cfg)}

    run_conn = None
    try:
        run_conn = store.init_db(run_db, years)
        store.insert_run(
            run_conn,
            run_id,
            f"<recompute:{list_id}>",
            now,
            now,
            len([f for f in feats if f.geometry is not None]),
            0,
            versions,
        )
        store.insert_post2020(run_conn, run_id, post_rows, years)
        store.insert_alerts(run_conn, run_id, alert_rows)
        store.insert_alert_bins(run_conn, run_id, alert_bins)
        run_conn.close()
        run_conn = None

        _bridge_with_retry(
            display_db,
            run_db,
            run_id,
            list_id,
            list_name or list_id,
            window,
            commodity=commodity,
            years=years,
            connect_retry_s=cfg.output.connect_retry_s,
        )
    finally:
        if run_conn is not None:
            run_conn.close()
        Path(run_db).unlink(missing_ok=True)

    rw_conn = dbconnect.connect(display_db, retry_s=cfg.output.connect_retry_s)
    try:
        for loc_id, anno in annos:
            rw_conn.execute(
                "UPDATE post2020_results SET annotation = ? "
                "WHERE list_id = ? AND location_id = ?",
                [anno, list_id, loc_id],
            )
    finally:
        rw_conn.close()

    report.lists_recomputed += 1
