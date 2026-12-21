# SPDX-License-Identifier: Apache-2.0

"""Approved download roots, the rooted directory browser and the free-space preflight.

The app writes datasets only under configured root directories; anything else is refused by name.
`source_download.py` re-exports this module.
"""

from __future__ import annotations

import ipaddress
import os
from pathlib import Path
from typing import Literal

from app.config import AppConfig
from app.core import hostpath


class DownloadRefused(ValueError):
    """A refusal BY NAME (`code`), never free text from a driver."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(code if not detail else f"{code}: {detail}")
        self.code = code
        self.detail = detail


def _resolved_roots(raw_roots) -> list[Path]:
    out: list[Path] = []
    for raw in raw_roots or []:
        try:
            out.append(Path(str(raw)).expanduser().resolve())
        except (OSError, RuntimeError):
            continue
    return out


def allowed_roots(cfg: AppConfig) -> list[Path]:
    """The configured roots, RESOLVED (symlinks followed). Order preserved; empty when none configured."""
    return _resolved_roots(getattr(cfg.datasets, "download_roots", None))


def browse_only_roots(cfg: AppConfig) -> list[Path]:
    """`datasets.browse_roots`, resolved, minus any that is a download root or lies under one (a folder downloads may
    land in is never labelled read-only). Listed for a folder the app only reads; nothing is ever written under them."""
    download = allowed_roots(cfg)
    return [r for r in _resolved_roots(getattr(cfg.datasets, "browse_roots", None))
            if not any(_is_under(r, d) for d in download)]


def _is_under(candidate: Path, root: Path) -> bool:
    return candidate == root or root in candidate.parents


def _candidate(cfg: AppConfig, raw_path: str, empty_code: str) -> Path:
    """What the user typed, as a resolved path: a Windows drive path reads through its mount, and resolving
    BEFORE any prefix check closes the symlink escape."""
    try:
        text = hostpath.posix_folder(raw_path, hostpath.mount_root(cfg))
    except hostpath.DriveNotMounted as exc:
        raise DownloadRefused(exc.code) from exc
    if not text:
        raise DownloadRefused(empty_code, "empty path")
    try:
        return Path(text).expanduser().resolve()
    except (OSError, RuntimeError) as exc:
        raise DownloadRefused(empty_code) from exc


def resolve_under_root(cfg: AppConfig, raw_path: str) -> Path:
    """The resolved path when it lies under an approved root, else `DownloadRefused('not_under_download_root')`.
    Resolving BEFORE the prefix check closes the symlink escape; an empty root list refuses everything
    (`no_download_roots`). A path under a READ-ONLY browse root is refused as `browse_only_root` (the browser
    may list it, a download never lands there)."""
    roots = allowed_roots(cfg)
    browse = browse_only_roots(cfg)
    if not roots and not browse:
        raise DownloadRefused("no_download_roots")
    candidate = _candidate(cfg, raw_path, "not_under_download_root" if roots else "no_download_roots")
    for root in roots:
        if _is_under(candidate, root):
            return candidate
    if any(_is_under(candidate, root) for root in browse):
        raise DownloadRefused("browse_only_root")
    raise DownloadRefused("not_under_download_root" if roots else "no_download_roots")


# Where `serve` records its listen address (the same variable the access-key guard reads in app/api/access.py).
BIND_HOST_ENV = "LUC_ANALYTICS_BIND_HOST"


def bound_to_network() -> bool:
    """True when the server listens on a non-loopback address, where a typed folder path is reachable by someone
    other than the person at this machine. An unset address is a local launch."""
    host = (os.environ.get(BIND_HOST_ENV) or "127.0.0.1").strip().strip("[]")
    if host.lower() == "localhost":
        return False
    try:
        return not ipaddress.ip_address(host).is_loopback
    except ValueError:
        return True


def _resolve_readable(cfg: AppConfig, raw_path: str) -> Path:
    """The read scope of the browser: under a download root OR a browse-only root."""
    candidate = _candidate(cfg, raw_path, "not_under_browse_root")
    if any(_is_under(candidate, root) for root in allowed_roots(cfg) + browse_only_roots(cfg)):
        return candidate
    raise DownloadRefused("not_under_browse_root")


def list_directories(cfg: AppConfig, raw_path: str | None, scope: Literal["download", "read"] = "download") -> dict:
    """The rooted browser: no path -> the roots; a path -> its child DIRECTORIES only (never files, sizes or
    contents). A path outside every root is refused by name and nothing about it is listed.

    Scope "download" (the default, a download destination) lists the download roots only; scope "read" (a folder
    the app only reads) also lists the browse-only roots, named in `read_only_roots`."""
    read_only = browse_only_roots(cfg) if scope == "read" else []
    roots = allowed_roots(cfg) + read_only
    common = {"roots": [str(r) for r in roots], "read_only_roots": [str(r) for r in read_only],
              # where a typed Windows drive path reads (the client's outside-roots note follows it)
              "drive_mount_root": hostpath.mount_root(cfg) if os.name == "posix" else None}
    if not raw_path:
        return {
            **common,
            "dir": None,
            "parent": None,
            "entries": [{"name": r.name or str(r), "path": str(r)} for r in roots if r.exists()],
        }
    target = _resolve_readable(cfg, raw_path) if scope == "read" else resolve_under_root(cfg, raw_path)
    if not target.exists():
        raise DownloadRefused("directory_missing")
    if not target.is_dir():
        raise DownloadRefused("not_a_directory")
    entries = []
    try:
        for child in sorted(target.iterdir(), key=lambda p: p.name.lower()):
            try:
                if child.is_dir() and not child.name.startswith("."):
                    entries.append({"name": child.name, "path": str(child)})
            except OSError:
                continue
    except OSError as exc:
        raise DownloadRefused("directory_unreadable") from exc
    parent: str | None = None
    for root in roots:
        if _is_under(target, root) and target != root:
            parent = str(target.parent)
            break
    return {**common, "dir": str(target), "parent": parent, "entries": entries}


def preflight(cfg: AppConfig, raw_path: str) -> dict:
    """Free space + writability of a destination under an approved root (statvfs on the nearest existing
    ancestor when the directory does not exist yet)."""
    target = resolve_under_root(cfg, raw_path)
    probe = target
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    try:
        st = os.statvfs(str(probe))
        free_bytes = int(st.f_bavail) * int(st.f_frsize)
    except OSError:
        free_bytes = None
    writable = os.access(str(probe), os.W_OK)
    return {
        "dir": str(target),
        "exists": target.exists(),
        "is_dir": target.is_dir() if target.exists() else None,
        "writable": bool(writable),
        "free_bytes": free_bytes,
    }
