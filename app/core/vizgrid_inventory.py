# SPDX-License-Identifier: Apache-2.0

"""The startup sweep and the store inventory.

`sweep` removes leftovers of an interrupted run at start-up; `inventory` lists the stores under the
cache root with their size and status.
"""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from typing import Sequence

from app.core.vizgrid_store import _EDITION_RE, LAYERS, root, VIZGRID_CONTRACT


# ── the sweep and the inventory ──────────────────────────────────────────────────────────────────────────


def sweep(cfg) -> dict:
    """Remove unpublished writes (`*.tmp`) and Clear-made trash (`vizgrid.trash-*`). NEVER a store.

    Safe only for ONE API process: the sweep runs at lifespan start, before this process's writers exist,
    but a second worker's start-up sweep could unlink the first worker's in-flight chunk `.tmp`. `serve`
    always runs one worker (workers=1, WEB_CONCURRENCY=1) and holds a data-directory lock
    (app/serve_lock.py), and the lifespan skips this call when `WEB_CONCURRENCY > 1`
    (`sweep_vizgrid` in `app/api/main_workers.py`). A launch that passes `--workers N` without setting that
    variable is not detectable from inside a worker, so keeping to one process is the launcher's job.
    A `vizgrid.trash-*` symlink is removed WITHOUT touching its target.
    """
    counts = {"tmp_removed": 0, "trash_removed": 0}
    base = root(cfg)
    if base.is_dir():
        for dirpath, _dirnames, filenames in os.walk(base):
            for name in filenames:
                if not name.endswith(".tmp"):
                    continue
                try:
                    (Path(dirpath) / name).unlink()
                    counts["tmp_removed"] += 1
                except OSError:
                    continue
    cache = Path(cfg.datasets.cache_dir)
    if cache.is_dir():
        for entry in sorted(cache.iterdir()):
            if not entry.name.startswith("vizgrid.trash-"):
                continue
            try:
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()
                counts["trash_removed"] += 1
            except OSError:
                continue
    return counts


_STORE_RE = re.compile(r"^v(\d+)$")
_FACTOR_RE = re.compile(r"^f(\d+)$")


def _parse_store(parts: Sequence[str]) -> tuple[int, str, str, int] | None:
    if len(parts) != 4:
        return None
    contract_match = _STORE_RE.match(parts[0])
    factor_match = _FACTOR_RE.match(parts[3])
    if contract_match is None or factor_match is None:
        return None
    layer, edition, factor = parts[1], parts[2], int(factor_match.group(1))
    if layer not in LAYERS or factor < 1 or not _EDITION_RE.match(edition):
        return None
    return int(contract_match.group(1)), layer, edition, factor


def _store_row(base: Path, store: Path, parsed: tuple[int, str, str, int]) -> dict:
    """One store as an inventory row, with the walk's COMPLETENESS.

    `size_complete` is False when a directory listing failed or a `stat` raised anything other than
    FileNotFoundError. A file that vanished between the listing and the `stat` is gone, not unread: it is
    not counted and it does not make the walk incomplete.
    """
    contract, layer, edition, factor = parsed
    size_bytes = 0
    chunk_files = 0
    complete = True

    def _on_listing_error(_exc: OSError) -> None:
        nonlocal complete
        complete = False

    for dirpath, _dirnames, filenames in os.walk(store, onerror=_on_listing_error):
        parts = Path(dirpath).relative_to(store).parts
        for name in filenames:
            if name.endswith(".tmp"):
                continue
            path = Path(dirpath) / name
            try:
                size_bytes += path.stat().st_size
            except FileNotFoundError:
                continue
            except OSError:
                complete = False
                continue
            if parts and parts[0] == "c":
                chunk_files += 1
    return {
        "contract": contract,
        "layer": layer,
        "edition": edition,
        "factor": factor,
        "size_bytes": size_bytes,
        "chunk_files": chunk_files,
        "status": "current" if contract == VIZGRID_CONTRACT else "earlier_format",
        "size_complete": complete,
        "path": str(store.relative_to(base)),
    }


def _unlisted_path(base: Path, path: Path) -> str:
    """A directory the walk could not list, named relative to the map-store root (the root itself is `"."`)."""
    try:
        return str(path.relative_to(base))
    except ValueError:  # pragma: no cover — a listing error outside the root cannot happen
        return str(path)


def unlisted_in_edition(path: str, layer: str, edition: str) -> bool:
    """Whether an `unlisted` directory could hold THIS edition's bytes: it is the edition's own
    folder (`v<current contract>/<layer>/<edition>/`), or a folder inside it."""
    folder = f"v{VIZGRID_CONTRACT}/{layer}/{edition}"
    return path == folder or path.startswith(f"{folder}/")


def unlisted_outside_current_contract(path: str) -> bool:
    """Whether an `unlisted` directory could hold EARLIER-FORMAT bytes: everything outside the
    current contract's folder, and the map-store root itself (whose relative name is `"."`)."""
    return path.split("/", 1)[0] != f"v{VIZGRID_CONTRACT}"


def inventory(cfg) -> list[dict]:
    """Every store under `<cache_dir>/vizgrid`, plus every unrecognized entry and every unlistable folder.

    A store row carries `{contract, layer, edition, factor, size_bytes, chunk_files, status, size_complete,
    path}`; `size_bytes` excludes lock and `*.tmp` files, and `size_complete` is False when the walk hit a
    directory listing or a `stat` error other than a vanished file. An unrecognized row carries
    `status="unrecognized"`, `path`, its own `size_bytes` and `size_complete`, and nulls for everything a
    store would name. A directory THIS walk could not list is its own row, `status="unlisted"`, with
    `path`, `size_bytes` 0, `size_complete` False and the same nulls, so no caller can state a figure that
    silently left the bytes behind that directory out. Never creates a directory.
    """
    base = root(cfg)
    if not base.is_dir():
        return []
    rows: list[dict] = []
    unlisted: list[Path] = []

    def _on_listing_error(exc: OSError) -> None:
        name = getattr(exc, "filename", None)
        unlisted.append(Path(name) if name else base)

    for dirpath, dirnames, filenames in os.walk(base, onerror=_on_listing_error):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        current = Path(dirpath)
        parsed = _parse_store(current.relative_to(base).parts)
        if parsed is not None:
            rows.append(_store_row(base, current, parsed))
            dirnames[:] = []
            continue
        for name in sorted(filenames):
            path = current / name
            complete = True
            try:
                size_bytes = path.stat().st_size
            except FileNotFoundError:
                size_bytes = 0
            except OSError:
                size_bytes = 0
                complete = False
            rows.append(
                {
                    "contract": None,
                    "layer": None,
                    "edition": None,
                    "factor": None,
                    "size_bytes": size_bytes,
                    "chunk_files": 0,
                    "status": "unrecognized",
                    "size_complete": complete,
                    "path": str(path.relative_to(base)),
                }
            )
    for path in sorted(set(unlisted), key=str):
        rows.append(
            {
                "contract": None,
                "layer": None,
                "edition": None,
                "factor": None,
                "size_bytes": 0,
                "chunk_files": 0,
                "status": "unlisted",
                "size_complete": False,
                "path": _unlisted_path(base, path),
            }
        )
    return rows
