# SPDX-License-Identifier: Apache-2.0

"""Dataset source downloads for local use.

This module runs the download executor and the user-facing download actions. The approved download
roots, the rooted directory browser and the free-space preflight live in `source_download_roots.py`;
the durable job rows and the local-copy manifest live in `source_download_jobs.py`; the update check
and update plan live in `source_download_updates.py`. All three are re-exported here.

The app writes datasets only under configured root directories; anything else is refused by name. The
dataset size comes from the local copy's manifest first; a billed remote listing happens only when the
caller asks for it. Download jobs are durable rows in the existing jobs DuckDB
(`<duckdb_path>.jobs.duckdb`, beside `upload_jobs`), run by a leased, supervised executor. The user is
notified when a download did not complete and resumes it by choice; there is no silent auto-resume.
Analyses keep using the S3 source until every file of the dataset has landed, then the source is
switched to the local copy for that dataset only. The update check names which datasets changed
upstream; it runs on page open and on an explicit press, and nothing downloads by itself.

Credentials: the executor resolves the S3 credential through `sourceconfig.effective_storage_options`
(the encrypted store / config / ambient ladder); nothing is written to a job row, a manifest or a log.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import socket
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

import fsspec

from app.config import AppConfig, DatasetSourceLocal
from app.core import s3meter, secretstore, sourceconfig, upstream
from app.ingest import jobstore
from app.core.source_download_jobs import (  # noqa: F401  (re-exported)
    _ADDED_COLUMNS,
    _COLUMNS,
    _SELECT_COLUMNS,
    ACTIVE_STATES,
    MANIFEST_NAME,
    RESUMABLE_STATES,
    TERMINAL_STATES,
    DownloadState,
    _iso,
    _now,
    _row_to_dict,
    _select,
    _update,
    active_job,
    copy_dir_for,
    get_job,
    init_download_store,
    latest_job,
    local_copy_dir,
    read_local_manifest,
)
from app.core.source_download_roots import (  # noqa: F401  (re-exported)
    DownloadRefused,
    _candidate,
    _is_under,
    _resolve_readable,
    _resolved_roots,
    allowed_roots,
    browse_only_roots,
    list_directories,
    preflight,
    resolve_under_root,
)
from app.core.source_download_updates import (  # noqa: F401  (re-exported)
    _same_version_on_disk,
    _update_destination,
    check_updates,
    update_plan,
)

logger = logging.getLogger(__name__)


# process identity for the lease (WEB_CONCURRENCY is 1; the lease still names its owner)
_WORKER_ID = f"{socket.gethostname()}:{os.getpid()}:{int(time.time())}"
_RUN_LOCK = threading.Lock()


# ── download job actions ──────────────────────────────────────────────────────────────────────


def create_job(cfg: AppConfig, *, cfg_key: str, destination: str, acknowledged_cost: bool) -> dict:
    """Queue a download for `cfg_key` into `destination` (under an approved root). Refusals by name:
    `cost_not_acknowledged` (the requester-pays warning must be acknowledged), `source_not_s3`
    (only a remote S3 source is downloaded), `download_active` (one job per dataset at a time),
    `not_under_download_root` / `no_download_roots` (the destination must lie under an approved root)."""
    if not acknowledged_cost:
        raise DownloadRefused("cost_not_acknowledged")
    source = sourceconfig.effective_source(cfg, cfg_key)
    if source.source_kind != "s3":
        raise DownloadRefused("source_not_s3")
    dest = resolve_under_root(cfg, destination)
    if active_job(cfg, cfg_key) is not None:
        raise DownloadRefused("download_active")
    init_download_store(cfg)
    job_id = f"dl-{cfg_key}-{_now().strftime('%Y%m%dT%H%M%S%fZ')}"
    now = _now()
    with jobstore.rw(cfg) as con:
        # The versioned directory is chosen and claimed (row inserted) under one lock, so two
        # downloads created at once can never pick the same directory.
        copy_dir = versioned_copy_dir(cfg, cfg_key, dest, source.location)
        con.execute(
            """
            INSERT INTO source_download_jobs (job_id, cfg_key, source_uri, destination, state, created_at,
                                              updated_at, acknowledged_cost, copy_dir)
            VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)
            """,
            [job_id, cfg_key, source.location, str(dest), now, now, True, str(copy_dir)],
        )
    return get_job(cfg, job_id)  # type: ignore[return-value]


def request_pause(cfg: AppConfig, job_id: str) -> dict:
    job = get_job(cfg, job_id)
    if job is None:
        raise DownloadRefused("job_not_found")
    if job["state"] == "queued":
        _update(cfg, job_id, expect=("queued",), state="paused")
    elif job["state"] == "running":
        _update(cfg, job_id, expect=("running",), state="pausing")
    else:
        raise DownloadRefused("not_pausable", job["state"])
    return get_job(cfg, job_id)  # type: ignore[return-value]


def request_cancel(cfg: AppConfig, job_id: str) -> dict:
    job = get_job(cfg, job_id)
    if job is None:
        raise DownloadRefused("job_not_found")
    if job["state"] in ("queued", "paused", "interrupted", "failed"):
        if _update(cfg, job_id, expect=("queued", "paused", "interrupted", "failed"), state="cancelled"):
            remove_partial(cfg, get_job(cfg, job_id) or job)  # Stop discards the partial copy
    elif job["state"] in ("running", "pausing"):
        _update(cfg, job_id, expect=("running", "pausing"), state="cancelling")
    else:
        raise DownloadRefused("not_cancellable", job["state"])
    return get_job(cfg, job_id)  # type: ignore[return-value]


def request_resume(cfg: AppConfig, job_id: str) -> dict:
    """Elective resume: only the user re-queues an incomplete download; the bytes already
    landed are kept (files present with the right size are skipped by the executor)."""
    job = get_job(cfg, job_id)
    if job is None:
        raise DownloadRefused("job_not_found")
    if job["state"] not in RESUMABLE_STATES:
        raise DownloadRefused("not_resumable", job["state"])
    if active_job(cfg, job["cfg_key"]) is not None:
        raise DownloadRefused("download_active")
    _update(cfg, job_id, expect=RESUMABLE_STATES, state="queued", error_code=None, error_detail=None, lease_owner=None)
    return get_job(cfg, job_id)  # type: ignore[return-value]


def recover_on_startup(cfg: AppConfig) -> int:
    """Rows a previous process left mid-flight become `interrupted` — NOTIFIED to the user, never
    auto-resumed. Returns how many."""
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return 0
    init_download_store(cfg)
    with jobstore.rw(cfg) as con:
        rows = con.execute(
            """
            UPDATE source_download_jobs SET state = 'interrupted', error_code = 'process_restarted',
                   updated_at = ?
            WHERE state IN ('running', 'pausing', 'cancelling') RETURNING job_id
            """,
            [_now()],
        ).fetchall()
    return len(rows)


# ── the remote store: listing, size, copy ─────────────────────────────────────────────────────


def _remote_fs(cfg: AppConfig, cfg_key: str, source: sourceconfig.EffectiveSource):
    storage_options, _origin = sourceconfig.effective_storage_options(cfg, cfg_key, source=source)
    try:
        # a fresh s3fs instance while a meter is active, so the instance counts into THIS job's meter only
        storage_options = s3meter.metered_open_kwargs({"storage_options": storage_options})["storage_options"]
        fs, root = fsspec.core.url_to_fs(source.location, **storage_options)
    except Exception as exc:  # noqa: BLE001 - classified by the ONE helper, never rendered
        # Building the filesystem with the chain credential is the first remote fs call of every listing /
        # size / download. An AWS credential refusal must drop the cached credential-manager read so the
        # next attempt re-reads a rotated key. The exception is re-raised unchanged.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        raise
    return fs, root.rstrip("/")


def remote_listing(cfg: AppConfig, cfg_key: str, source: sourceconfig.EffectiveSource | None = None) -> list[dict]:
    """Every object under the source root with size + last-modified — a BILLED operation on a
    requester-pays bucket; callers must gate it."""
    src = source or sourceconfig.effective_source(cfg, cfg_key)
    with s3meter.non_list_read(cfg, "size_check", cfg_key):   # a size / update listing; inside a download it joins that meter
        return _remote_listing(cfg, cfg_key, src)


def _remote_listing(cfg: AppConfig, cfg_key: str, src: sourceconfig.EffectiveSource) -> list[dict]:
    fs, root = _remote_fs(cfg, cfg_key, src)
    # fsspec caches filesystem instances AND directory listings per instance: a size / update check must
    # see the store as it is NOW, so the listing cache is dropped before every find.
    invalidate = getattr(fs, "invalidate_cache", None)
    if callable(invalidate):
        invalidate()
    try:
        found = fs.find(root, detail=True)
    except Exception as exc:  # noqa: BLE001 - classified by the ONE helper, never rendered
        # A listing refused for a credential reason (the source size / update check) drops the cached
        # credential-manager read; the exception is re-raised unchanged.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        raise
    out: list[dict] = []
    for path, info in sorted(found.items()):
        if info.get("type") == "directory":
            continue
        rel = path[len(root):].lstrip("/") if path.startswith(root) else path.split("/", 1)[-1]
        lm = info.get("LastModified") or info.get("last_modified") or info.get("mtime")
        if isinstance(lm, (int, float)):
            lm = datetime.fromtimestamp(lm, tz=timezone.utc)
        out.append({"key": rel, "size": int(info.get("size") or 0), "last_modified": _iso(lm) if isinstance(lm, datetime) else (str(lm) if lm else None)})
    return out


def versioned_copy_dir(cfg: AppConfig, cfg_key: str, destination: Path, source_uri: str) -> Path:
    """A new directory per download, `<destination>/<stem>.<UTC stamp>[-<hash8>].zarr`,
    never an existing directory and never one another job has claimed, so a newer upstream version lands BESIDE the
    older copy and the older one is never overwritten."""
    name = source_uri.rstrip("/").rsplit("/", 1)[-1] or "store"
    stem, ext = (name[: -len(".zarr")], ".zarr") if name.endswith(".zarr") else (name, "")
    tag = _now().strftime("%Y%m%dT%H%M%SZ")
    entry = upstream.find_entry(upstream.load_snapshot(cfg), upstream.entry_name(cfg, cfg_key))
    if entry and entry.get("location") == source_uri.rstrip("/") and entry.get("hash"):
        tag += "-" + "".join(ch for ch in str(entry["hash"])[:8] if ch.isalnum() or ch == "-")
    candidate, n = destination / f"{stem}.{tag}{ext}", 2
    while candidate.exists() or _select("copy_dir = ?", [cfg, str(candidate)], limit="LIMIT 1"):
        candidate, n = destination / f"{stem}.{tag}-{n}{ext}", n + 1
    return candidate


def dataset_size(cfg: AppConfig, cfg_key: str, *, allow_listing: bool) -> dict:
    """The local manifest's size when a copy exists (free); a billed listing only when
    `allow_listing` (an explicit press); otherwise `unknown` — never a blank, never a zero."""
    manifest = read_local_manifest(cfg, cfg_key)
    if manifest is not None:
        return {"cfg_key": cfg_key, "method": "manifest", "bytes": int(manifest.get("bytes_total") or 0), "files": int(manifest.get("files_total") or 0), "billed": False}
    if not allow_listing:
        return {"cfg_key": cfg_key, "method": "unknown", "bytes": None, "files": None, "billed": False}
    published = upstream.published_location(cfg, cfg_key)
    if published and not sourceconfig.is_configured(cfg, cfg_key):
        # WRI's published copy of a dataset its manifest does not list: size it before the user has saved a source
        source = sourceconfig.EffectiveSource(cfg_key=cfg_key, source_kind="s3", location=published,
                                              location_origin="config", requester_pays=True)
    else:
        source = sourceconfig.effective_source(cfg, cfg_key)
    if source.source_kind != "s3":
        raise DownloadRefused("source_not_s3")
    listing = remote_listing(cfg, cfg_key, source)
    return {"cfg_key": cfg_key, "method": "listing", "bytes": sum(f["size"] for f in listing), "files": len(listing), "billed": True}


def unsafe_remote_key(key: str) -> bool:
    """True for a remote key that would land outside the download folder: empty, absolute, a backslash, a NUL or a
    `..` segment. The copy loop joins each key onto the job's directory, so one such key would write elsewhere."""
    if not key or key.startswith("/") or "\\" in key or "\x00" in key:
        return True
    return any(part == ".." for part in key.split("/"))


def _copy_one(fs, remote_path: str, local_path: Path) -> None:
    local_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = local_path.with_name(local_path.name + ".part")
    try:
        fs.get_file(remote_path, str(tmp))
    except Exception as exc:  # noqa: BLE001 - classified by the ONE helper, never rendered
        # A copy refused for a credential reason drops the cached credential-manager read; the
        # exception is re-raised unchanged and the job's own except still records the failure.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        raise
    os.replace(tmp, local_path)


def _run_job(cfg: AppConfig, job: dict) -> None:
    with s3meter.non_list_read(cfg, "download", job["cfg_key"]):   # the whole job (listing + every file) is one meter
        _run_job_metered(cfg, job)


def _run_job_metered(cfg: AppConfig, job: dict) -> None:
    job_id = job["job_id"]
    cfg_key = job["cfg_key"]
    try:
        source = sourceconfig.effective_source(cfg, cfg_key)
        # the row's source_uri is what the user agreed to pay for; a source re-pointed since is refused
        if source.source_kind != "s3" or source.location != job["source_uri"]:
            _update(cfg, job_id, expect=("running",), state="failed", error_code="source_changed")
            return
        fs, root = _remote_fs(cfg, cfg_key, source)
        listing = remote_listing(cfg, cfg_key, source)
    except Exception as exc:  # noqa: BLE001 - classified, never rendered
        logger.warning("download %s: listing failed exc_type=%s", job_id, type(exc).__name__)
        _update(cfg, job_id, expect=("running",), state="failed", error_code="source_unreachable", error_detail=type(exc).__name__)
        return
    if any(unsafe_remote_key(str(f["key"])) for f in listing):
        logger.warning("download %s: refused, the remote listing holds a key outside the destination", job_id)
        _update(cfg, job_id, expect=("running",), state="failed", error_code="unsafe_remote_key")
        return
    target_dir = copy_dir_for(job)
    bytes_total = sum(f["size"] for f in listing)
    _update(cfg, job_id, expect=("running", "pausing", "cancelling"), bytes_total=bytes_total, files_total=len(listing))
    bytes_done = 0
    files_done = 0
    for entry in listing:
        local = target_dir / entry["key"]
        try:
            if local.exists() and local.stat().st_size == entry["size"]:
                pass  # already landed: the resume offset is file-granular
            else:
                _copy_one(fs, f"{root}/{entry['key']}", local)
        except Exception as exc:  # noqa: BLE001
            logger.warning("download %s: copy failed key=%s exc_type=%s", job_id, entry["key"], type(exc).__name__)
            _update(cfg, job_id, expect=("running", "pausing", "cancelling"), state="failed", error_code="copy_failed", error_detail=type(exc).__name__, bytes_done=bytes_done, files_done=files_done)
            return
        bytes_done += entry["size"]
        files_done += 1
        _update(cfg, job_id, bytes_done=bytes_done, files_done=files_done)
        current = get_job(cfg, job_id)
        state = current["state"] if current else "cancelled"
        if state == "pausing":
            _update(cfg, job_id, expect=("pausing",), state="paused")
            return
        if state == "cancelling":
            if _update(cfg, job_id, expect=("cancelling",), state="cancelled", error_code="cancelled_by_user"):
                remove_partial(cfg, get_job(cfg, job_id) or job)  # Stop discards the partial copy
            return
        if state != "running":
            return
    # every file landed: the manifest, then the per-dataset switch
    manifest = {
        "cfg_key": cfg_key,
        "source_uri": job["source_uri"],
        "destination": str(target_dir),
        "downloaded_at": _iso(_now()),
        "bytes_total": bytes_total,
        "files_total": len(listing),
        "files": listing,
        # the upstream entry this copy is: a newer key, ignored by older readers
        "upstream_entry": upstream.copy_upstream_entry(cfg, cfg_key, job["source_uri"]),
    }
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / MANIFEST_NAME).write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
        sourceconfig.persist_source(cfg, cfg_key, DatasetSourceLocal(source_kind="local", location=str(target_dir)))
    except Exception as exc:  # noqa: BLE001
        logger.warning("download %s: finalize failed exc_type=%s", job_id, type(exc).__name__)
        _update(cfg, job_id, expect=("running",), state="failed", error_code="finalize_failed", error_detail=type(exc).__name__)
        return
    _update(cfg, job_id, expect=("running",), state="done", completed_at=_now(), manifest_json=json.dumps({k: v for k, v in manifest.items() if k != "files"}), bytes_done=bytes_total, files_done=len(listing))
    # the completed copy is a new retained version; a failed registration is backfilled from the job row
    try:
        from app.core import versions

        versions.register_download(cfg, cfg_key=cfg_key, job_id=job_id, local_path=str(target_dir), manifest=manifest)
    except Exception as exc:  # noqa: BLE001
        logger.warning("download %s: version registration deferred exc_type=%s", job_id, type(exc).__name__)


def run_download_pass(cfg: AppConfig) -> str | None:
    """Claim ONE queued job under a lease and run it to a terminal or paused state. Returns its id, or None
    when nothing was queued. Supervised by the app lifespan's download loop; safe to call repeatedly."""
    if not os.path.exists(jobstore.jobstore_path(cfg)):
        return None
    with _RUN_LOCK:
        rows = _select("state = 'queued'", [cfg], order="ORDER BY created_at", limit="LIMIT 1")
        if not rows:
            return None
        job = rows[0]
        if not _update(cfg, job["job_id"], expect=("queued",), state="running", lease_owner=_WORKER_ID, lease_at=_now()):
            return None
        job = get_job(cfg, job["job_id"]) or job
        _run_job(cfg, job)
        return job["job_id"]


# ── "Update all to latest": local copies only, never a duplicate ──────────────────────────────
# Applies to local copies only; datasets that have the same production date are not downloaded twice.
# The plan is the single source for both the confirm list and the action: it reads the recorded manifest
# snapshot only (no request); the action recomputes it and downloads only what the user confirmed.


def update_all(cfg: AppConfig, cfg_keys: Iterable[str], *, confirmed: Iterable[str], acknowledged_cost: bool) -> dict:
    """Download the latest version of every CONFIRMED local copy the plan marks `download`: switch it to Latest (S3,
    billed per analysis until the copy lands, as today's download) and queue the job into the copy's own root. A
    dataset whose download cannot be queued is switched back to the copy it read. Returns the plan, the jobs started and
    each confirmed dataset that was not started, by reason."""
    from app.core import versions

    if not acknowledged_cost:
        raise DownloadRefused("cost_not_acknowledged")
    wanted = set(confirmed)
    plan = update_plan(cfg, cfg_keys)
    started: list[dict] = []
    refused: dict[str, str] = {}
    for item in plan["datasets"]:
        key = item["cfg_key"]
        if key not in wanted:
            continue
        if item["action"] != "download":
            refused[key] = item["reason"] or "not_planned"
            continue
        previous = sourceconfig.effective_source(cfg, key)
        try:
            versions.select(cfg, key, target="latest_s3", acknowledge_cost=True)
            started.append(create_job(cfg, cfg_key=key, destination=item["destination"], acknowledged_cost=True))
        except (DownloadRefused, versions.VersionRefused) as exc:
            refused[key] = exc.code
            if previous.source_kind == "local":  # switched back to the copy it read (never left on billed S3)
                sourceconfig.persist_source(cfg, key, sourceconfig.parse_source_config({"source_kind": "local", "location": previous.location}))
    for key in wanted - {i["cfg_key"] for i in plan["datasets"]}:
        refused[key] = "not_a_local_copy"
    return {"plan": plan, "started": started, "refused": refused}


def local_copy_summary(cfg: AppConfig, cfg_key: str) -> dict | None:
    """What the card shows when a dataset reads from its local copy."""
    manifest = read_local_manifest(cfg, cfg_key)
    if manifest is None:
        return None
    return {
        "destination": manifest.get("destination"),
        "source_uri": manifest.get("source_uri"),
        "downloaded_at": manifest.get("downloaded_at"),
        "bytes_total": int(manifest.get("bytes_total") or 0),
        "files_total": int(manifest.get("files_total") or 0),
    }


def remove_partial(cfg: AppConfig, job: dict) -> int:
    """Remove the files a cancelled/failed job landed (explicit, never automatic). Returns bytes removed."""
    target = copy_dir_for(job)
    try:
        resolve_under_root(cfg, str(target))
    except DownloadRefused:
        return 0
    # never a retained version's directory (a completed job's own copy included), nor the one a dataset reads
    # now (a legacy row's computed dir can coincide with an earlier completed copy of the same store name)
    from app.core import versions

    kept = {r.get("local_path") for r in versions._select(cfg, "origin IN ('downloaded', 'adopted', 'user_designated')", [])}
    if job.get("state") == "done" or str(target) in kept or str(target) == sourceconfig.effective_source(cfg, job["cfg_key"]).location:
        return 0
    if not target.exists():
        return 0
    total = sum(p.stat().st_size for p in target.rglob("*") if p.is_file())
    shutil.rmtree(target, ignore_errors=True)
    return total
