# SPDX-License-Identifier: Apache-2.0

"""The dataset version registry: retained versions, the per-dataset selection of what analyses read, the cadence
recommendation, adopted copies and user-designated read locations.

One row per dataset version known to the app, in the table `dataset_version_registry` of the jobs DuckDB:
- `downloaded`       a completed download (the job's own versioned directory under an approved root; never reused)
- `adopted`          a folder already on disk that the app did not download; may be LINKED to the dataset's
                     manifest entry. Metadata lives HERE only: nothing is ever written into the folder
- `user_designated`  a power-user read location: read only, "not managed", never the default
- `upstream`         a manifest entry seen on a read (location + hash + updatetime), with or without a local copy

What analyses read stays held by ONE thing: the source store (`sourceconfig.effective_source`). Selecting a version
writes it through the existing `persist_source` (the same write Save source makes), so the registry never becomes a
second record of "what is read".

Fingerprint: the same sha256 the WRI manifest's `hash` carries, from wri/gnw-self-hosted-monitoring `hash_zarr.py`
(Apache-2.0, WRI): over every file's relative path and size in sorted order, plus the full bytes of the small zarr
metadata files. Computed locally from the folder (free: no request), so an adopted copy can be compared with a manifest
entry by content.

The per-dataset "version home" join lives in `versions_home.py` and is re-exported here.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import duckdb

from app.config import DEFAULT_CADENCE, AppConfig, DatasetSourceLocal, DatasetSourceS3
from app.core.versions_home import _instant, entry_identity, version_home  # re-export
from app.core.zarr_fingerprint import META_NAMES, fingerprint  # re-exported: versions.fingerprint
from app.ingest import jobstore
from app.results.vintage import VersionDate, version_date_of

logger = logging.getLogger(__name__)

TABLE = "dataset_version_registry"
Origin = Literal["downloaded", "adopted", "user_designated", "upstream"]
LOCAL_ORIGINS: tuple[str, ...] = ("downloaded", "adopted", "user_designated")
# files the app itself writes into a DOWNLOADED copy; never part of the store's fingerprint
_OWN_FILES = ("luc-analytics-local-copy.json",)

_COLUMNS = (
    "version_id", "cfg_key", "origin", "state", "entry_name", "upstream_location", "hash", "updatetime",
    "local_path", "copied_at", "size", "files", "local_fingerprint", "mtime_min", "mtime_max", "provenance_note",
    "linked_attempt", "job_id", "error_code", "created_at", "updated_at", "auto_registered",
)
# The internal fields the API never shows: bookkeeping, not version facts.
_PRIVATE_COLUMNS = ("linked_attempt", "updated_at", "auto_registered")

_SCANS: dict[str, threading.Thread] = {}
_SCANS_LOCK = threading.Lock()
# The errors a SELECT naming a column an older registry does not have raises (DuckDB says catalog or binder).
_COLUMN_ERRORS: tuple[type[Exception], ...] = tuple(
    exc for exc in (getattr(duckdb, "CatalogException", None), getattr(duckdb, "BinderException", None)) if exc
)
# ONE lock around every "does a row for this path exist?" check followed by its insert: a startup hook and a
# request-path read (or two requests) that both see "no row" would otherwise register the same folder twice and
# start two full fingerprint scans of it.
_REGISTER_LOCK = threading.Lock()
# registries already migrated to the current column set in this process
_MIGRATED: set[str] = set()
# registries whose migration failed (a read-only volume): remembered so the ALTER is not retried on every read
_MIGRATION_FAILED: set[str] = set()


class VersionRefused(ValueError):
    """A refusal BY NAME (`code`)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _iso_ts(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────
def init_registry(cfg: AppConfig) -> None:
    jobstore.init_jobstore(cfg)
    with jobstore.rw(cfg) as con:
        con.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {TABLE} (
                version_id        VARCHAR PRIMARY KEY,
                cfg_key           VARCHAR NOT NULL,
                origin            VARCHAR NOT NULL,
                state             VARCHAR NOT NULL,
                entry_name        VARCHAR,
                upstream_location VARCHAR,
                hash              VARCHAR,
                updatetime        VARCHAR,
                local_path        VARCHAR,
                copied_at         VARCHAR,
                size              BIGINT,
                files             BIGINT,
                local_fingerprint VARCHAR,
                mtime_min         VARCHAR,
                mtime_max         VARCHAR,
                provenance_note   VARCHAR,
                linked_attempt    VARCHAR,
                job_id            VARCHAR,
                error_code        VARCHAR,
                created_at        VARCHAR,
                updated_at        VARCHAR,
                auto_registered   BOOLEAN
            )
            """
        )
        # A registry created before auto-registration existed gains the column (the same additive ALTER pattern
        # `source_download_jobs` and `viz_status` use): an older row reads as not auto-registered.
        con.execute(f"ALTER TABLE {TABLE} ADD COLUMN IF NOT EXISTS auto_registered BOOLEAN")


def _ensure_columns(cfg: AppConfig) -> bool:
    """Add the registry's additive columns BEFORE any SELECT names them. A registry created by an older build would
    otherwise fail every query with a catalog error. Runs once per database file per process; returns whether the
    column set is current (False on a read-only registry, which is then read WITHOUT the additive column rather than
    hiding every row)."""
    path = jobstore.jobstore_path(cfg)
    if path in _MIGRATED:
        return True
    if path in _MIGRATION_FAILED:
        return False
    try:
        init_registry(cfg)
    except duckdb.Error:
        # A read-only volume cannot gain the column. The failure is named in the log; the read path below still shows
        # every row that exists instead of reading the failed query as "no rows".
        _MIGRATION_FAILED.add(path)
        logger.warning("could not migrate the version registry at %s (read-only?); existing rows are still read", path,
                       exc_info=True)
        return False
    _MIGRATED.add(path)
    return True


def _select(cfg: AppConfig, where: str, params: list, order: str = "ORDER BY created_at") -> list[dict]:
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return []
    migrated = _ensure_columns(cfg)
    columns = _COLUMNS
    with jobstore.ro(cfg, locked=True) as con:
        try:
            rows = con.execute(f"SELECT {', '.join(columns)} FROM {TABLE} WHERE {where} {order}", params).fetchall()
        except _COLUMN_ERRORS:
            if migrated:
                return []
            # The registry predates `auto_registered` AND cannot be migrated: read the existing rows with the additive
            # column absent (NULL), so a read-only volume never makes retained versions vanish.
            columns = tuple("NULL AS auto_registered" if c == "auto_registered" else c for c in _COLUMNS)
            try:
                rows = con.execute(f"SELECT {', '.join(columns)} FROM {TABLE} WHERE {where} {order}", params).fetchall()
            except _COLUMN_ERRORS:
                return []
    return [dict(zip(_COLUMNS, r)) for r in rows]


def _insert(cfg: AppConfig, row: dict) -> dict:
    init_registry(cfg)
    now = _iso_now()
    full = {c: None for c in _COLUMNS} | row | {"created_at": now, "updated_at": now}
    with jobstore.rw(cfg) as con:
        con.execute(
            f"INSERT INTO {TABLE} ({', '.join(_COLUMNS)}) VALUES ({', '.join('?' * len(_COLUMNS))})",
            [full[c] for c in _COLUMNS],
        )
    return full


def _update(cfg: AppConfig, version_id: str, **fields) -> None:
    sets = ", ".join(f"{k} = ?" for k in fields) + ", updated_at = ?"
    with jobstore.rw(cfg) as con:
        con.execute(f"UPDATE {TABLE} SET {sets} WHERE version_id = ?", [*fields.values(), _iso_now(), version_id])


def _new_id(cfg_key: str, origin: str) -> str:
    return f"ver-{cfg_key}-{origin}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')}"


def get_version(cfg: AppConfig, version_id: str) -> dict | None:
    rows = _select(cfg, "version_id = ?", [version_id])
    return rows[0] if rows else None


def list_versions(cfg: AppConfig, cfg_key: str) -> list[dict]:
    _register_legacy_downloads(cfg, cfg_key)
    return _select(cfg, "cfg_key = ?", [cfg_key])


def remove_version(cfg: AppConfig, version_id: str) -> None:
    """Drop a version's registry row (its local copy has been deleted from disk). No-op when the row is absent."""
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return
    with jobstore.rw(cfg) as con:
        try:
            con.execute(f"DELETE FROM {TABLE} WHERE version_id = ?", [version_id])
        except duckdb.CatalogException:
            return


def _resolved_local_path(path: str) -> str:
    """The ONE spelling of a local store path: absolute and symlink-free. `{root}` expansion, a trailing slash or a
    symlinked mount otherwise produce two strings for one folder, and the registry lookup then misses its own row."""
    try:
        return str(Path(path).resolve())
    except (OSError, RuntimeError):
        return str(path)


def _row_for_local_path(cfg: AppConfig, cfg_key: str, path: str, origin: str | None = None) -> dict | None:
    raw = str(path)
    where, params = "cfg_key = ? AND local_path IN (?, ?)", [cfg_key, raw, _resolved_local_path(raw)]
    if origin:
        where, params = where + " AND origin = ?", params + [origin]
    rows = _select(cfg, where, params, order="ORDER BY created_at DESC")
    return rows[0] if rows else None


def _raise_listing_error(exc: OSError) -> None:
    """`os.walk`'s onerror for a scan: a directory that cannot be listed is an OSError, so `_scan` ends the row
    `scan_failed` / `folder_unreadable` instead of recording a partial size and fingerprint as if it were whole
    (no partial result is recorded as if it were whole)."""
    raise exc


def scan_folder(folder: Path, own_files: tuple[str, ...] = _OWN_FILES) -> dict:
    """What the app can see of a local store file count, bytes, mtime span and the fingerprint. READ ONLY.

    `own_files` names the files the app itself wrote into the folder (a hydrate's publish sentinel): they are not part
    of the store's content, so they are never folded into the fingerprint a WRI manifest hash is compared with."""
    entries: list[tuple[str, int]] = []
    mtimes: list[float] = []
    for dirpath, _dirs, files in os.walk(folder, onerror=_raise_listing_error):
        for name in files:
            full = Path(dirpath) / name
            rel = full.relative_to(folder).as_posix()
            if rel in own_files or name.endswith(".part"):
                continue
            st = full.stat()
            entries.append((rel, int(st.st_size)))
            mtimes.append(st.st_mtime)
    return {
        "files": len(entries),
        "size": sum(s for _r, s in entries),
        "mtime_min": _iso_ts(min(mtimes)) if mtimes else None,
        "mtime_max": _iso_ts(max(mtimes)) if mtimes else None,
        "local_fingerprint": fingerprint(entries, lambda rel: (folder / rel).read_bytes()) if entries else None,
    }


# ── the manifest entries seen ─────────────────────────────────────────────────────────────────────────────────────
def record_manifest_entries(cfg: AppConfig, snapshot: dict) -> None:
    """Every configured dataset's entry in a SUCCESSFUL manifest read becomes an `upstream` version once, recorded
    with its location, hash and updatetime."""
    from app.core import upstream
    from app.core import datasets

    # every dataset card, resolved through the SAME entry_name() the cards and the currency decision use
    for cfg_key in datasets.dataset_keys(ef=True):
        name = upstream.entry_name(cfg, cfg_key)
        entry = upstream.find_entry(snapshot, name) if name else None
        if not entry:
            continue
        seen = _select(
            cfg, "cfg_key = ? AND origin = 'upstream' AND upstream_location = ? AND coalesce(hash, '') = ? AND coalesce(updatetime, '') = ?",
            [cfg_key, entry.get("location"), entry.get("hash") or "", entry.get("updatetime") or ""],
        )
        if seen:
            continue
        _insert(cfg, {
            "version_id": _new_id(cfg_key, "upstream"), "cfg_key": cfg_key, "origin": "upstream", "state": "remote",
            "entry_name": name, "upstream_location": entry.get("location"), "hash": entry.get("hash"),
            "updatetime": entry.get("updatetime"), "copied_at": snapshot.get("read_at"),
        })
    # A copy already scanned can now be linked BY CONTENT against the entry just recorded (never by name).
    for row in _select(cfg, "origin = 'adopted' AND state = 'ready' AND local_fingerprint IS NOT NULL", []):
        _link_by_content(cfg, row["version_id"])


# ── auto-registration of the configured local store ───────────────────────────────────────────────
def _under_datasets_root(cfg: AppConfig, path: str) -> bool:
    """Is `path` inside the data root the app ships or mounts (`datasets.root`)? Resolved before the check, so a
    symlink out of the root is never treated as part of it."""
    root = cfg.datasets.root
    if not root or "://" in str(root):
        return False
    try:
        return Path(path).resolve().is_relative_to(Path(root).resolve())
    except OSError:
        return False


def ensure_local_version(cfg: AppConfig, cfg_key: str, source) -> dict | None:
    """THE version identity of a configured local source the app did not download itself (a shipped or mounted data
    root). When no registry row describes the folder the source reads, one `adopted` row is registered from the same
    field logic `adopt` uses (a `VERSION.txt` beside or above the folder supplies `copied_at`) and its fingerprint scan
    starts in the BACKGROUND — never inline in an analysis run. Idempotent: an existing row for that path is returned
    unchanged, and a folder outside `datasets.root` registers nothing."""
    if source is None or getattr(source, "source_kind", None) != "local" or not source.location:
        return None
    path = _resolved_local_path(str(source.location))
    if not _under_datasets_root(cfg, path):
        return None
    # Check-then-insert under ONE module lock: two callers that both see "no row" would register two rows and start
    # two scans of the same folder.
    with _REGISTER_LOCK:
        row = _row_for_local_path(cfg, cfg_key, path)
        if row is not None:
            return row
        folder = Path(path)
        # Nothing to describe when there is no store there: a configured path whose copy is absent registers nothing
        # (a row for a folder that does not exist would read as a failed scan on every run).
        if not folder.is_dir() or not any((folder / name).is_file() for name in META_NAMES):
            return None
        note, synced = _version_note(folder)
        try:
            row = _insert(cfg, {"version_id": _new_id(cfg_key, "adopted"), "cfg_key": cfg_key, "origin": "adopted",
                                "state": "scanning", "local_path": path, "provenance_note": note,
                                "copied_at": synced, "auto_registered": True})
        except duckdb.Error:
            # A read-only registry cannot record the copy: name the failure, never abort the caller's read/run.
            logger.warning("could not register the configured local store of %s (registry not writable)", cfg_key,
                           exc_info=True)
            return None
        start_scan(cfg, row["version_id"])
        return row


def register_hydrated(cfg: AppConfig, cfg_key: str, local_path: str, upstream_entry: dict | None,
                      *, distribution_built_at: str | None = None) -> dict | None:
    """A store hydrated from a distribution manifest carries the entry the BUILD recorded, VERIFIED against the
    extracted content: the fingerprint is recomputed here, and the entry is recorded only when it equals the
    manifest's `hash`. On a mismatch the copy is recorded with no link — its currency then reads
    `no_manifest_match`, never a claimed WRI version. Idempotent on the store's path.

    A distributed image must never print "date not recorded": the copy date is the distribution's `built_at`, else
    the `VERSION.txt` shipped beside the store. That date stands whether or not the content matches a manifest entry."""
    from app.core.hydrate import _PUBLISH_SENTINEL_NAME

    path = _resolved_local_path(str(local_path))
    folder = Path(path)
    # The publish sentinel is the app's own file, written after the archive was extracted: never part of the content.
    found = scan_folder(folder, own_files=(*_OWN_FILES, _PUBLISH_SENTINEL_NAME))
    entry = upstream_entry if isinstance(upstream_entry, dict) else {}
    matched = bool(entry.get("hash")) and entry.get("hash") == found.get("local_fingerprint")
    fields = {
        "entry_name": entry.get("name") if matched else None,
        "upstream_location": entry.get("location") if matched else None,
        "hash": entry.get("hash") if matched else None,
        "updatetime": entry.get("updatetime") if matched else None,
    }
    note, synced = _version_note(folder)
    copied_at = distribution_built_at or synced
    with _REGISTER_LOCK:
        row = _row_for_local_path(cfg, cfg_key, path)
        try:
            if row is None:
                return _insert(cfg, {"version_id": _new_id(cfg_key, "adopted"), "cfg_key": cfg_key,
                                     "origin": "adopted", "state": "ready", "local_path": path,
                                     "copied_at": copied_at, "provenance_note": note, "auto_registered": True,
                                     **fields, **found})
            _update(cfg, row["version_id"], state="ready", error_code=None, auto_registered=True,
                    copied_at=copied_at or row.get("copied_at"), provenance_note=note or row.get("provenance_note"),
                    **fields, **found)
            return get_version(cfg, row["version_id"]) or row
        except duckdb.Error:
            # The stores are already published; a registry that cannot be written names the failure and never aborts
            # the hydration (the run then reads "version not recorded", which the release gate catches).
            logger.warning("could not register the hydrated version of %s (registry not writable)", cfg_key,
                           exc_info=True)
            return row


def ensure_configured_local_versions(cfg: AppConfig) -> int:
    """Startup: register (and scan) every configured LOCAL source that has no row yet, so the scans finish before the
    first analysis run instead of the first run reading `scan_pending`. Free and read only; a failure on one dataset
    never stops the others."""
    from app.core import sourceconfig
    from app.core import datasets

    registered = 0
    for cfg_key in datasets.dataset_keys(ef=True):
        if not sourceconfig.is_configured(cfg, cfg_key):  # an optional EF key with no source has nothing to register
            continue
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
            before = _row_for_local_path(cfg, cfg_key, str(source.location)) if source.location else None
            if ensure_local_version(cfg, cfg_key, source) is not None and before is None:
                registered += 1
        except Exception:  # noqa: BLE001 - one unreadable dataset never stops the others
            logger.warning("could not register the configured local store of %s", cfg_key, exc_info=True)
    return registered


def _configured_entry(cfg: AppConfig, cfg_key: str) -> dict | None:
    """The dataset's entry in the last manifest read (free: the stored snapshot), or None."""
    from app.core import upstream

    name = upstream.entry_name(cfg, cfg_key)
    return upstream.find_entry(upstream.load_snapshot(cfg), name) if name else None


def _link_by_content(cfg: AppConfig, version_id: str) -> None:
    """Link an adopted row to the dataset's configured manifest entry BY CONTENT: only when the folder's fingerprint
    equals the entry's `hash`. Never by name or position. A copy that does not match is left unlinked, and its
    currency then reads `no_manifest_match` — honest and distinct from `unknown_origin`, never `current`."""
    from app.core import upstream

    row = get_version(cfg, version_id)
    if row is None or row.get("origin") != "adopted" or not row.get("local_fingerprint"):
        return
    if row.get("entry_name") and row.get("hash"):
        return  # already linked (the user's assertion, or an earlier match): a rescan never rewrites it
    entry = _configured_entry(cfg, row["cfg_key"])
    if not entry or not entry.get("hash") or entry.get("hash") != row["local_fingerprint"]:
        return
    _update(cfg, version_id, entry_name=entry.get("name") or upstream.entry_name(cfg, row["cfg_key"]),
            upstream_location=entry.get("location"), hash=entry.get("hash"), updatetime=entry.get("updatetime"))


# ── downloads ─────────────────────────────────────────────────────────────────────────────────────────────────────
def register_download(cfg: AppConfig, *, cfg_key: str, job_id: str, local_path: str, manifest: dict) -> dict:
    """A completed download is a NEW version (its own directory; nothing earlier is touched). The fingerprint comes
    from the copied listing plus the local metadata files — no second walk of the copy."""
    existing = _select(cfg, "job_id = ?", [job_id])
    if existing:
        return existing[0]
    entry = manifest.get("upstream_entry") if isinstance(manifest.get("upstream_entry"), dict) else {}
    folder = Path(local_path)
    listing = [(f["key"], int(f["size"])) for f in manifest.get("files") or [] if f.get("key") not in _OWN_FILES]
    fp = fingerprint(listing, lambda rel: (folder / rel).read_bytes()) if listing else None
    return _insert(cfg, {
        "version_id": _new_id(cfg_key, "downloaded"), "cfg_key": cfg_key, "origin": "downloaded", "state": "ready",
        "entry_name": entry.get("name"), "upstream_location": entry.get("location") or manifest.get("source_uri"),
        "hash": entry.get("hash"), "updatetime": entry.get("updatetime"), "local_path": local_path,
        "copied_at": manifest.get("downloaded_at"), "size": int(manifest.get("bytes_total") or 0),
        "files": int(manifest.get("files_total") or 0), "local_fingerprint": fp, "job_id": job_id,
    })


def _register_legacy_downloads(cfg: AppConfig, cfg_key: str) -> None:
    """Done downloads that predate the registry (or whose registration failed) become versions from their job row."""
    import json

    from app.core import source_download

    for job in source_download._select("cfg_key = ? AND state = 'done'", [cfg, cfg_key]):
        if _select(cfg, "job_id = ?", [job["job_id"]]):
            continue
        try:
            manifest = json.loads(job.get("manifest_json") or "{}")
        except ValueError:
            continue
        local_path = manifest.get("destination") or str(source_download.copy_dir_for(job))
        try:
            register_download(cfg, cfg_key=cfg_key, job_id=job["job_id"], local_path=str(local_path), manifest=manifest)
        except (OSError, duckdb.Error):
            logger.warning("could not register legacy download %s", job["job_id"])


# ── adoption + user-designated folders (READ ONLY) ────────────────────────────────────────────────────────────────
def _confine_when_networked(cfg: AppConfig | None, text: str) -> None:
    """On a server bound to a network address a typed folder must lie under a download or browse root. Every miss
    gives the one code `folder_not_allowed`, decided before the disk is touched, so the answer never says whether a
    path outside the roots exists. A local launch is unchanged."""
    from app.core import source_download_roots as roots

    if not roots.bound_to_network():
        return
    if cfg is None:
        raise VersionRefused("folder_not_allowed")
    try:
        roots._resolve_readable(cfg, text)
    except roots.DownloadRefused as exc:
        raise VersionRefused("folder_not_allowed") from exc


confine_when_networked = _confine_when_networked  # the public name other modules call


def validate_read_folder(raw: str, cfg: AppConfig | None = None) -> Path:
    from app.core import hostpath

    # a pasted Windows drive path reads through its mount, else it is refused by name
    try:
        text = hostpath.posix_folder(raw, hostpath.mount_root(cfg))
    except hostpath.DriveNotMounted as exc:
        raise VersionRefused(exc.code) from exc
    if not text or not Path(text).expanduser().is_absolute():
        raise VersionRefused("path_not_absolute")
    folder = Path(text).expanduser()
    _confine_when_networked(cfg, text)
    try:
        if not folder.exists():
            raise VersionRefused("folder_missing")
        if not folder.is_dir():
            raise VersionRefused("not_a_directory")
        if not os.access(folder, os.R_OK | os.X_OK):
            raise VersionRefused("folder_unreadable")
        if not any((folder / name).is_file() for name in META_NAMES):
            raise VersionRefused("not_a_zarr_store")
        return folder.resolve()
    except OSError as exc:
        raise VersionRefused("folder_unreadable") from exc


def _version_note(folder: Path) -> tuple[str | None, str | None]:
    """A VERSION.txt beside or above the folder (the shipped sourcefiles copies carry one): its `source` and
    `synced_at`, read only. Returns (note, synced_at)."""
    for parent in (folder.parent, folder.parent.parent):
        path = parent / "VERSION.txt"
        try:
            text = path.read_text(encoding="utf-8", errors="replace")[:4096]
        except OSError:
            continue
        fields = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
        source, synced = fields.get("source", "").strip(), fields.get("synced_at", "").strip()
        note = f"VERSION.txt: source={source}" if source else "VERSION.txt present"
        if synced:
            note += f" synced_at={synced}"
        return note, synced or None
    return None, None


def _attempt_marker(snapshot: dict | None) -> str | None:
    attempt = (snapshot or {}).get("last_attempt") or {}
    marker = attempt.get("seq") or attempt.get("at")
    return str(marker) if marker else None


def adopt(cfg: AppConfig, cfg_key: str, raw_path: str, *, link: bool) -> dict:
    """Record a folder already on disk as a version of `cfg_key`. `link` names the dataset's manifest entry
    (the user's assertion — never a claimed match); the entry's location as last read is recorded with it. Issues no
    request, bills nothing, writes nothing into the folder; the scan (size, files, fingerprint) runs in the background."""
    from app.core import upstream

    folder = validate_read_folder(raw_path, cfg)
    snapshot = upstream.load_snapshot(cfg)
    name = upstream.entry_name(cfg, cfg_key) if link else None
    entry = upstream.find_entry(snapshot, name) if name else None
    note, synced = _version_note(folder)
    fields = {
        "entry_name": name,
        "upstream_location": entry.get("location") if entry else None,
        "linked_attempt": _attempt_marker(snapshot) if name else None,
        "provenance_note": note,
        "copied_at": synced,
    }
    row = _row_for_local_path(cfg, cfg_key, str(folder), "adopted")
    if row is None:
        row = _insert(cfg, {"version_id": _new_id(cfg_key, "adopted"), "cfg_key": cfg_key, "origin": "adopted",
                            "state": "scanning", "local_path": str(folder), **fields})
    else:
        _update(cfg, row["version_id"], **fields, **({"state": "scanning"} if row["state"] != "ready" else {}))
        row = get_version(cfg, row["version_id"]) or row
    if row["state"] == "scanning":
        start_scan(cfg, row["version_id"])
    return row


def designate(cfg: AppConfig, cfg_key: str, raw_path: str) -> dict:
    """A power-user read location — read only, not managed, never linked, no scan."""
    folder = validate_read_folder(raw_path, cfg)
    row = _row_for_local_path(cfg, cfg_key, str(folder), "user_designated")
    if row is not None:
        return row
    return _insert(cfg, {"version_id": _new_id(cfg_key, "user_designated"), "cfg_key": cfg_key,
                         "origin": "user_designated", "state": "ready", "local_path": str(folder),
                         "copied_at": None})


def _scan(cfg: AppConfig, version_id: str) -> None:
    row = get_version(cfg, version_id)
    if row is None or not row.get("local_path"):
        return
    try:
        found = scan_folder(Path(row["local_path"]))
    except OSError as exc:
        logger.warning("scan of version %s failed exc_type=%s", version_id, type(exc).__name__)
        _update(cfg, version_id, state="scan_failed", error_code="folder_unreadable")
        return
    _update(cfg, version_id, state="ready", error_code=None, **found)
    # The fingerprint is what the entry is compared WITH, so the link happens here, after the scan wrote it.
    _link_by_content(cfg, version_id)


def start_scan(cfg: AppConfig, version_id: str) -> None:
    with _SCANS_LOCK:
        running = _SCANS.get(version_id)
        if running is not None and running.is_alive():
            return
        thread = threading.Thread(target=_scan, args=(cfg, version_id), daemon=True, name=f"version-scan-{version_id}")
        _SCANS[version_id] = thread
        thread.start()


def wait_for_scans(timeout_s: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_s
    with _SCANS_LOCK:
        threads = list(_SCANS.values())
    for t in threads:
        t.join(timeout=max(0.0, deadline - time.monotonic()))


def resume_scans_on_startup(cfg: AppConfig) -> int:
    """A scan a previous process left unfinished restarts (it is free: local, read only)."""
    rows = _select(cfg, "state = 'scanning'", [])
    for row in rows:
        start_scan(cfg, row["version_id"])
    return len(rows)


# ── selection: what analyses read ─────────────────────────────────────────────────────────────────────────────────
def wri_location(cfg: AppConfig, cfg_key: str) -> str | None:
    """WRI's known location for a dataset: its entry in the latest manifest read; else WRI's published location
    for a dataset its manifest does not list; else the newest upstream location the registry knows."""
    from app.core import upstream

    entry = upstream.find_entry(upstream.load_snapshot(cfg), upstream.entry_name(cfg, cfg_key))
    if entry and entry.get("location"):
        return entry["location"]
    published = upstream.published_location(cfg, cfg_key)
    if published:
        return published
    rows = _select(cfg, "cfg_key = ? AND upstream_location IS NOT NULL AND origin IN ('upstream', 'downloaded')",
                   [cfg_key], order="ORDER BY created_at DESC")
    if rows:
        return rows[0]["upstream_location"]
    return None


def latest_remote_location(cfg: AppConfig, cfg_key: str) -> str | None:
    """What "Latest (remote S3)" reads: WRI's known location, else the persisted source when it is S3."""
    from app.core import sourceconfig

    location = wri_location(cfg, cfg_key)
    if location is not None:
        return location
    if not sourceconfig.is_configured(cfg, cfg_key):
        return None
    source = sourceconfig.effective_source(cfg, cfg_key)
    return source.location if source.source_kind == "s3" else None


def local_source_for(cfg: AppConfig, cfg_key: str, version_id: str) -> DatasetSourceLocal:
    """The source a retained LOCAL version is read through, or a refusal by name (select and profile apply share it)."""
    row = get_version(cfg, version_id)
    if row is None or row["cfg_key"] != cfg_key:
        raise VersionRefused("version_not_found")
    if row["origin"] not in LOCAL_ORIGINS or not row.get("local_path"):
        raise VersionRefused("version_has_no_local_copy")
    if row.get("state") == "scan_failed":  # a row still scanning stays selectable: adopt validated a readable zarr
        raise VersionRefused("version_scan_failed")
    if not Path(row["local_path"]).is_dir():
        raise VersionRefused("version_missing_on_disk")
    return DatasetSourceLocal(source_kind="local", location=row["local_path"])


def select(cfg: AppConfig, cfg_key: str, *, target: str, version_id: str | None = None, path: str | None = None,
           acknowledge_cost: bool = False) -> None:
    from app.core import sourceconfig

    if target == "latest_s3":
        if not acknowledge_cost:
            raise VersionRefused("cost_not_acknowledged")
        location = latest_remote_location(cfg, cfg_key)
        if not location:
            raise VersionRefused("no_upstream_location")
        sourceconfig.persist_source(cfg, cfg_key, DatasetSourceS3(source_kind="s3", location=location, requester_pays=True))
        return
    if target == "version":
        sourceconfig.persist_source(cfg, cfg_key, local_source_for(cfg, cfg_key, version_id or ""))
        return
    if target == "folder":
        row = designate(cfg, cfg_key, path or "")
        sourceconfig.persist_source(cfg, cfg_key, DatasetSourceLocal(source_kind="local", location=row["local_path"]))
        return
    raise VersionRefused("unknown_target")


def selected_version(cfg: AppConfig, cfg_key: str, source) -> dict | None:
    """The registry row the card reads now: the local version at the source's location, or for S3 the newest upstream
    version seen at that location (its vintage)."""
    if source.source_kind == "local":
        # BOTH sides of the match are the same spelling of the folder (absolute, symlink-free): a hydrated or adopted
        # row recorded under a symlinked / trailing-slash path must still be the row this source selects.
        path, resolved = str(source.location), _resolved_local_path(str(source.location))
        rows = _select(cfg, "cfg_key = ? AND local_path IN (?, ?) AND origin IN ('downloaded', 'adopted', 'user_designated')",
                       [cfg_key, path, resolved], order="ORDER BY created_at DESC")
        if not rows:
            _register_legacy_downloads(cfg, cfg_key)
            rows = _select(cfg, "cfg_key = ? AND local_path IN (?, ?) AND origin = 'downloaded'",
                           [cfg_key, path, resolved], order="ORDER BY created_at DESC")
        if not rows:
            # A configured local store under `datasets.root` the app did not download (a shipped or mounted data
            # root) registers itself here, exactly as `_register_legacy_downloads` does for older downloads.
            row = ensure_local_version(cfg, cfg_key, source)
            return row
        return rows[0] if rows else None
    if source.source_kind == "s3":
        rows = _select(cfg, "cfg_key = ? AND origin = 'upstream' AND upstream_location = ?",
                       [cfg_key, source.location.rstrip("/")], order="ORDER BY created_at DESC")
        return rows[0] if rows else None
    return None


def under_root(cfg: AppConfig, path: str | None) -> bool:
    from app.core import source_download

    if not path:
        return False
    try:
        source_download.resolve_under_root(cfg, path)
    except source_download.DownloadRefused:
        return False
    return True


def version_date(row: dict) -> VersionDate:
    """THE date of a version : `updatetime` gives kind `manifest_updatetime`, else `copied_at` gives kind
    `copied`, else none. The one rule is written once in `app.results.vintage.version_date_of` and applied here to the
    registry row. Never `created_at`: the day a row happened to be created is not a version date."""
    return version_date_of(row.get("updatetime"), row.get("copied_at"))


def public(cfg: AppConfig, row: dict) -> dict:
    """The row as the API shows it (no credential is ever in a row)."""
    date, date_kind = version_date(row)
    return {**{c: row.get(c) for c in _COLUMNS if c not in _PRIVATE_COLUMNS},
            "version_date": date, "date_kind": date_kind,
            "managed": row.get("origin") == "downloaded", "under_root": under_root(cfg, row.get("local_path"))}


# ── currency of a local version ──────────────────────────────────────────────────────────────
def _unmatched_auto_copy(cfg: AppConfig, row: dict, snapshot: dict | None) -> bool:
    """True when a copy the app registered ITSELF (a configured local store: `auto_registered`) has a fingerprint that
    matches NO entry in a manifest read that succeeded. The copy is real; its upstream version is simply not one the
    manifest names. That is a finding (`no_manifest_match`), not an unknown origin."""
    if not row.get("auto_registered") or row.get("state") != "ready" or not row.get("local_fingerprint"):
        return False
    attempt = (snapshot or {}).get("last_attempt") or {}
    if not attempt or not attempt.get("ok"):
        return False
    entries = [z for z in (snapshot or {}).get("zarrs") or [] if isinstance(z, dict)]
    return bool(entries) and all(z.get("hash") != row["local_fingerprint"] for z in entries)


def decide_row_currency(cfg: AppConfig, row: dict, snapshot: dict | None) -> dict:
    from app.core import upstream

    if row["origin"] == "downloaded":
        # an older download recorded no entry name: the dataset's configured entry applies
        name = row.get("entry_name") or upstream.entry_name(cfg, row["cfg_key"])
        copy = {"upstream_entry": {"name": name, "location": row.get("upstream_location"),
                                   "hash": row.get("hash"), "updatetime": row.get("updatetime")},
                "source_uri": row.get("upstream_location")}
        return upstream.decide_currency(kind="local", location=row.get("local_path") or "", entry_name=name,
                                        copy=copy, snapshot=snapshot)
    out: dict = {"state": None, "entry_name": row.get("entry_name"), "entry_location": None, "entry_updatetime": None,
                 "recorded_location": row.get("upstream_location"), "checked_at": None, "failure_cause": None}
    name = row.get("entry_name") if row["origin"] == "adopted" else None
    if not name:  # not linked (a user-designated folder is never linked: not managed)
        if row.get("auto_registered"):
            # A copy the app registered ITSELF (a configured local store) is not an unknown origin: either its
            # fingerprint is still being computed (`scan_pending`) or it has not been compared with a WRI manifest yet
            # (`not_checked`), or it was compared and matched no entry (`no_manifest_match`).
            if row.get("state") == "scanning":
                out["state"] = "scan_pending"
            else:
                out["state"] = "no_manifest_match" if _unmatched_auto_copy(cfg, row, snapshot) else "not_checked"
        else:
            out["state"] = "unknown_origin"
        return out
    attempt = (snapshot or {}).get("last_attempt") or {}
    if not attempt or _attempt_marker(snapshot) == row.get("linked_attempt"):  # nothing compared since the link
        out["state"] = "not_checked"
        return out
    out["checked_at"] = attempt.get("at")
    if not attempt.get("ok"):  # the last comparison failed
        out.update(state="check_failed", failure_cause=attempt.get("cause") or "unknown")
        return out
    entry = upstream.find_entry(snapshot, name)
    if entry is None:
        out.update(state="check_failed", failure_cause="entry_absent")
        return out
    out.update(entry_location=entry.get("location"), entry_updatetime=entry.get("updatetime"))
    if row.get("upstream_location") and entry.get("location") != row.get("upstream_location"):  # location first
        out["state"] = "moved"
        return out
    if row.get("state") != "ready" or not row.get("local_fingerprint"):
        out.update(state="check_failed", failure_cause="scan_pending" if row.get("state") == "scanning" else "copy_version_unrecorded")
        return out
    out["state"] = "stale" if row["local_fingerprint"] != entry.get("hash") else "current"  # stale when the content hash differs
    return out


def currency_for(cfg: AppConfig, cfg_key: str, source, selected: dict | None, snapshot: dict | None) -> dict | None:
    """THE currency decision for what `cfg_key` reads now : the card's status line and the run vintage
    both read it, so an export states exactly the state the card showed. From the stored snapshot only."""
    from app.core import source_download, upstream

    if source.source_kind == "local" and selected is not None:
        return decide_row_currency(cfg, selected, snapshot)
    if source.source_kind not in ("local", "s3"):
        return None
    copy = None
    if source.source_kind == "local":
        summary = source_download.local_copy_summary(cfg, cfg_key)
        # the summary describes THIS location (a source re-pointed elsewhere by hand is not "the copy")
        if summary and summary.get("destination") and str(summary["destination"]) == source.location:
            copy = source_download.read_local_manifest(cfg, cfg_key)
    return upstream.decide_currency(kind=source.source_kind, location=source.location,
                                    entry_name=upstream.entry_name(cfg, cfg_key), copy=copy, snapshot=snapshot)


# ── cadence ────────────────────────────────────────────────────────────────────────────────────────────
def cadence_for(cfg: AppConfig, cfg_key: str) -> str | None:
    return cfg.datasets.upstream.cadence.get(cfg_key) or DEFAULT_CADENCE.get(cfg_key)


def recommended_sourcing(cfg: AppConfig, cfg_key: str) -> str | None:
    cadence = cadence_for(cfg, cfg_key)
    if cadence is None:
        return None
    return "download_local" if cadence in ("static", "annual") else "read_s3"


# ── the run record ────────────────────────────────────────────────────────────────────────────────────────────────
def provenance_for(cfg: AppConfig, cfg_key: str, source) -> dict:
    """Additive keys for runs.dataset_versions: which retained version the analysis read."""
    try:
        row = selected_version(cfg, cfg_key, source)
    except duckdb.Error:
        logger.warning("version registry unreadable for %s", cfg_key)
        return {}
    if row is None:
        return {"version_id": None, "version_origin": None}
    return {
        "version_id": row["version_id"],
        "version_origin": row["origin"],
        "version_copied_at": row.get("copied_at"),
        "upstream_entry": row.get("entry_name"),
        "upstream_location": row.get("upstream_location"),
        "upstream_hash": row.get("hash"),
        "upstream_updatetime": row.get("updatetime"),
        "local_fingerprint": row.get("local_fingerprint"),
    }

