# SPDX-License-Identifier: Apache-2.0

"""Saved map configurations: one `.mpky` file per configuration, all in ONE folder on the server.

The folder IS the list. Every read lists the folder, so a file copied into it appears and a file removed from it is
gone; there is no second copy that could drift. The folder is `ui.map_configurations_dir` (a POSIX path or a Windows
drive path), else `map-configurations` beside the source store.

The server checks what makes a file safe to keep: a plain `.mpky` file name, a JSON object of the map-configuration
kind, a size cap and a file-count cap. The map settings inside are parsed by the browser's one parser
(`web/src/lib/mapKeyTemplate.ts`), which also drops a file it cannot read from the list.

A sibling of `profiles.py` (the dataset-profile store). That store is one JSON document; this one is a file per
entry because the folder a user opens in a file manager must be the list itself.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path

from app.config import AppConfig
from app.core import hostpath

FOLDER_NAME = "map-configurations"
EXTENSION = ".mpky"
PAYLOAD_KIND = "lucanalytics.mapkey.template"
MAX_FILES = 200
MAX_BYTES = 256 * 1024
# A plain file name: no path separators, no control characters, nothing Windows refuses, not hidden.
_NAME = re.compile(r'^[^\x00-\x1f\x7f/\\:*?"<>|.][^\x00-\x1f\x7f/\\:*?"<>|]{0,119}$')

_LOCK = threading.Lock()


class ConfigRefused(ValueError):
    """A refusal by name: name_invalid, payload_invalid, too_large, name_taken, not_found, too_many, folder_unavailable."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def folder(cfg: AppConfig) -> Path:
    configured = (cfg.ui.map_configurations_dir or "").strip()
    if configured:
        try:
            return Path(hostpath.posix_folder(configured, hostpath.mount_root(cfg))).resolve()
        except hostpath.DriveNotMounted as exc:
            raise ConfigRefused("folder_unavailable") from exc
    return (Path(cfg.datasets.source_store_path).parent / FOLDER_NAME).resolve()


def parse_name(raw: object) -> str:
    name = raw.strip() if isinstance(raw, str) else ""
    if not name.lower().endswith(EXTENSION) or len(name) <= len(EXTENSION) or not _NAME.match(name):
        raise ConfigRefused("name_invalid")
    return name


def _encode(payload: object) -> bytes:
    if not isinstance(payload, dict) or payload.get("kind") != PAYLOAD_KIND:
        raise ConfigRefused("payload_invalid")
    try:
        data = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ConfigRefused("payload_invalid") from exc
    if len(data) > MAX_BYTES:
        raise ConfigRefused("too_large")
    return data


def _files(root: Path) -> list[Path]:
    try:
        return [p for p in root.iterdir() if p.is_file() and p.name.lower().endswith(EXTENSION) and _NAME.match(p.name)]
    except OSError:
        return []


def _read(path: Path) -> dict | None:
    try:
        stat = path.stat()
        if stat.st_size > MAX_BYTES:
            return None
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("kind") != PAYLOAD_KIND:
        return None
    saved_at = datetime.fromtimestamp(stat.st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"name": path.name, "saved_at": saved_at, "payload": payload}


def list_configs(cfg: AppConfig) -> dict:
    """The folder, as shown to the user, and every readable configuration in it, newest first. A file that is not a
    map configuration is left alone and not listed."""
    root = folder(cfg)
    items = [item for item in (_read(p) for p in _files(root)) if item is not None]
    items.sort(key=lambda item: (item["saved_at"], item["name"]), reverse=True)
    return {
        "folder": str(root),
        "folder_windows": hostpath.windows_display(str(root), hostpath.mount_root(cfg)),
        "items": items[:MAX_FILES],
    }


def save(cfg: AppConfig, name: object, payload: object, *, overwrite: bool) -> str:
    """Write one configuration file. An existing name is replaced only when `overwrite` says so (else name_taken)."""
    name = parse_name(name)
    data = _encode(payload)
    with _LOCK:
        root = folder(cfg)
        path = root / name
        exists = path.exists()
        if exists and not overwrite:
            raise ConfigRefused("name_taken")
        if not exists and len(_files(root)) >= MAX_FILES:
            raise ConfigRefused("too_many")
        try:
            root.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=f".{name}.", suffix=".tmp", dir=str(root))
        except OSError as exc:
            raise ConfigRefused("folder_unavailable") from exc
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except OSError as exc:
            Path(tmp).unlink(missing_ok=True)
            raise ConfigRefused("folder_unavailable") from exc
    return name


def rename(cfg: AppConfig, name: object, new_name: object) -> str:
    name, new_name = parse_name(name), parse_name(new_name)
    with _LOCK:
        root = folder(cfg)
        if not (root / name).is_file():
            raise ConfigRefused("not_found")
        # A change of letter case only is the same file on a case-insensitive drive: allowed.
        if name.lower() != new_name.lower() and (root / new_name).exists():
            raise ConfigRefused("name_taken")
        try:
            os.replace(root / name, root / new_name)
        except OSError as exc:
            raise ConfigRefused("folder_unavailable") from exc
    return new_name


def delete(cfg: AppConfig, name: object) -> None:
    """Deletes that one file from the folder. Nothing else is touched."""
    name = parse_name(name)
    with _LOCK:
        path = folder(cfg) / name
        if not path.is_file():
            raise ConfigRefused("not_found")
        try:
            path.unlink()
        except OSError as exc:
            raise ConfigRefused("folder_unavailable") from exc
