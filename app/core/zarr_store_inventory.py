# SPDX-License-Identifier: Apache-2.0

"""Shared zarr chunk store: inventory of local zarr layers and their deletion.

Split out of `zarr_store.py`, which re-exports these names."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path

from app.config import AppConfig
from app.core.zarr_store_meta import (
    ABSENT_SUFFIX,
    absent_dir,
    dir_size_complete,
    is_in_use,
    iso_date,
    load_meta,
    mark_stale,
    meta_path,
    store_identity,
    store_root,
)

logger = logging.getLogger(__name__)


def _shared_entries(cfg: AppConfig) -> list[dict]:
    root = store_root(cfg)
    out: list[dict] = []
    if not root.exists():
        return out
    for cfg_dir in sorted(root.iterdir()):
        if not cfg_dir.is_dir() or cfg_dir.name.startswith("."):
            continue
        cfg_key = cfg_dir.name
        try:
            current_identity = store_identity(cfg, cfg_key)
        except Exception:  # noqa: BLE001
            current_identity = None
        for store_dir in sorted(cfg_dir.iterdir()):
            if not store_dir.is_dir() or store_dir.name.startswith("."):
                continue
            if store_dir.name.endswith(ABSENT_SUFFIX):
                # The `<identity>.absent` marker folder is NOT a second shared row. Its bytes count
                # toward its own store, and an orphan marker folder with no store beside it forms no row.
                continue
            identity = store_dir.name
            meta = load_meta(store_dir)
            version_date = meta.get("version_date") or None
            date_source = meta.get("date_source") or ("first_cached" if meta.get("first_cached") else "unknown")
            in_use = is_in_use(cfg, store_dir)
            size_bytes, size_complete = dir_size_complete(store_dir)
            marker_bytes, marker_complete = dir_size_complete(absent_dir(store_dir))
            out.append({
                "id": f"shared:{cfg_key}:{identity}",
                "dataset": cfg_key,
                "kind": "shared",
                "version_date": version_date,
                "date_source": date_source,
                "first_cached": meta.get("first_cached"),
                "size_bytes": size_bytes + marker_bytes,
                "size_complete": size_complete and marker_complete,
                "current": (current_identity is not None and identity == current_identity),
                "in_use": in_use,
                "deletable": not in_use,
                "refusal": ("in_use" if in_use else None),
                "path": str(store_dir),
            })
    return out


def _registry_rows(cfg: AppConfig, cfg_key: str) -> list[dict]:
    try:
        from app.core import versions

        return versions.list_versions(cfg, cfg_key)
    except Exception:  # noqa: BLE001 - an unreadable registry simply lists no local editions
        return []


def _edition_entries(cfg: AppConfig) -> list[dict]:
    from app.core import sourceconfig, versions

    out: list[dict] = []
    for cfg_key in cfg.datasets.uris:
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except Exception:  # noqa: BLE001
            source = None
        for row in _registry_rows(cfg, cfg_key):
            local_path = row.get("local_path")
            if not local_path or not Path(local_path).is_dir():
                continue
            origin = row.get("origin") or ""
            kind = "download" if origin == "downloaded" else "manual"
            version_date = iso_date(versions.version_date(row).date)
            current = bool(
                source is not None and source.source_kind == "local"
                and str(source.location).rstrip("/") == str(local_path).rstrip("/")
            )
            path = Path(local_path)
            in_use = is_in_use(cfg, path)
            if in_use:
                refusal = "in_use"
            elif current:
                refusal = "selected_source"
            elif not _under_download_root(cfg, local_path) or _under_browse_root(cfg, local_path):
                refusal = "outside_app_roots"
            else:
                refusal = None
            # A nonzero registry `size` is a DECLARED figure (a download's manifest `bytes_total`,
            # `versions.register_download`), not a walk, so it is taken as recorded and marked complete;
            # only the fallback path walks the folder and reports completeness.
            declared_size = int(row.get("size") or 0)
            if declared_size > 0:
                size_bytes, size_complete = declared_size, True
            else:
                size_bytes, size_complete = dir_size_complete(path)
            out.append({
                "id": f"edition:{cfg_key}:{row.get('version_id')}",
                "dataset": cfg_key,
                "kind": kind,
                "version_date": version_date,
                "date_source": ("registry" if version_date else "unknown"),
                "first_cached": row.get("copied_at"),
                "size_bytes": size_bytes,
                "size_complete": size_complete,
                "current": current,
                "in_use": in_use,
                "deletable": refusal is None,
                "refusal": refusal,
                "path": str(path),
            })
    return out


def _under_download_root(cfg: AppConfig, path: str) -> bool:
    try:
        from app.core import source_download

        source_download.resolve_under_root(cfg, path)
        return True
    except Exception:  # noqa: BLE001 - any refusal (no roots, not under root, browse-only) is not a download root
        return False


def _under_browse_root(cfg: AppConfig, path: str) -> bool:
    try:
        from app.core import source_download

        target = Path(path).resolve()
        for root in source_download.browse_only_roots(cfg):
            if target == root or root in target.parents:
                return True
    except Exception:  # noqa: BLE001
        pass
    return False


def inventory(cfg: AppConfig) -> list[dict]:
    """One entry per local zarr layer: shared stores, app download copies and manual editions."""
    return _shared_entries(cfg) + _edition_entries(cfg)


def _edition_version_id(entry_id: str) -> str | None:
    """The registry `version_id` carried by an `edition:<cfg_key>:<version_id>` entry id, else None."""
    prefix, _, rest = entry_id.partition(":")
    if prefix != "edition":
        return None
    _cfg_key, _, version_id = rest.partition(":")
    return version_id or None


def delete(cfg: AppConfig, ids) -> dict:
    """Delete the named local layers, refusing by token what must not be removed. `pixel_area` is deletable here."""
    wanted = list(ids)
    by_id = {entry["id"]: entry for entry in inventory(cfg)}
    deleted: list[str] = []
    refused: dict[str, str] = {}
    for entry_id in wanted:
        entry = by_id.get(entry_id)
        if entry is None:
            refused[entry_id] = "unknown_id"
            continue
        path = Path(entry["path"])
        if is_in_use(cfg, path):
            refused[entry_id] = "in_use"
            continue
        if entry["kind"] != "shared":
            if entry.get("current"):
                refused[entry_id] = "selected_source"
                continue
            if not _under_download_root(cfg, entry["path"]) or _under_browse_root(cfg, entry["path"]):
                refused[entry_id] = "outside_app_roots"
                continue
        try:
            shutil.rmtree(path)
        except FileNotFoundError:
            pass
        except OSError:
            # A failed removal is reported for what happened (never `unknown_id`), and a shared store that
            # could not be fully removed is marked stale so it is never served (source bytes only).
            logger.warning("could not delete zarr layer %s at %s", entry_id, path, exc_info=True)
            refused[entry_id] = "delete_failed"
            if entry["kind"] == "shared":
                mark_stale(path)
            continue
        if entry["kind"] == "shared":
            meta_path(path).unlink(missing_ok=True)
            shutil.rmtree(absent_dir(path), ignore_errors=True)
        else:
            # A download copy or manual edition is gone: drop its registry row so the inventory no longer
            # lists a path that no longer exists.
            version_id = _edition_version_id(entry_id)
            if version_id:
                try:
                    from app.core import versions

                    versions.remove_version(cfg, version_id)
                except Exception:  # noqa: BLE001 - the copy is gone; a registry write failure is logged
                    logger.warning("could not drop registry row for %s", entry_id, exc_info=True)
        deleted.append(entry_id)
    return {"deleted": deleted, "refused": refused}
