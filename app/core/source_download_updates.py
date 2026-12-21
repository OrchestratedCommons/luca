# SPDX-License-Identifier: Apache-2.0

"""Update checks and the update plan for downloaded local copies.

Compares each local copy with its WRI manifest entry and plans which copies to download again.
`source_download.py` re-exports this module.
"""

from __future__ import annotations

from typing import Iterable
from pathlib import Path

from app.config import AppConfig
from app.core import sourceconfig, upstream
from app.core.source_download_jobs import _iso, _now, active_job, get_job, read_local_manifest
from app.core.source_download_roots import DownloadRefused, resolve_under_root


def check_updates(cfg: AppConfig, cfg_keys: Iterable[str], *, include_s3: bool = False,
                  advance_latest: bool = False) -> dict:
    """For every dataset with a local copy: its currency against the WRI manifest ENTRY it was copied from
    (location + hash + updatetime, never a listing of the old path, which reads "up to
    date" while a new store exists at a new path). Without `include_s3` no list request is made: local-copy
    currency is decided against the saved list only. With `include_s3`, ONE billed manifest GET serves both the
    copies and the datasets read from WRI's storage, and the response says whether it succeeded, when, and why not
    on every return path. Returns each copy's currency state by name; a check that could not look is CHECK FAILED,
    never up to date.

    `include_s3`: also cover datasets whose effective source is WRI's storage. Each S3 dataset carries
    `source_kind` and `moves_on_next_run`, read from the one decision the move uses. `advance_latest` is honoured
    only with `include_s3` and a successful read; the result then lists what moved."""
    checked_at = _iso(_now())
    keys = list(cfg_keys)
    copies = {k: m for k in keys if (m := read_local_manifest(cfg, k)) is not None}
    s3_keys = ([k for k in keys if sourceconfig.effective_source(cfg, k).source_kind == "s3"]
               if include_s3 else [])
    if not copies and not s3_keys and not include_s3:
        return {"checked_at": checked_at, "datasets": []}
    previous = upstream.load_snapshot(cfg)
    list_ok: bool | None = None
    list_failure_cause: str | None = None
    # A requested S3 check always reads the list, even when nothing in this configuration is backed by it: the
    # response must state whether the read succeeded, when, and why not, on every return path. Without s3 there is
    # no list request at all: the saved list is the only thing a local copy's currency can be decided against.
    if include_s3:
        try:
            upstream.read_manifest(cfg)
            list_ok = True
        except upstream.UpstreamReadFailed as exc:
            list_ok = False
            list_failure_cause = exc.cause
        snapshot = upstream.load_snapshot(cfg)
    else:
        snapshot = previous
    datasets: list[dict] = []
    for cfg_key, manifest in copies.items():
        cur = upstream.decide_currency(
            kind="local", location=str(manifest.get("destination") or ""), entry_name=upstream.entry_name(cfg, cfg_key),
            copy=manifest, snapshot=snapshot,
        )
        state = cur["state"]
        datasets.append({
            "cfg_key": cfg_key,
            "local_downloaded_at": manifest.get("downloaded_at"),
            "local_bytes": int(manifest.get("bytes_total") or 0),
            "source_uri": manifest.get("source_uri"),
            "state": state,
            # changed: None = could not look (never rendered as up to date)
            "changed": True if state in ("stale", "moved") else (False if state == "current" else None),
            "entry_location": cur["entry_location"],
            "entry_updatetime": cur["entry_updatetime"],
            "failure_cause": cur["failure_cause"],
            "error_code": "check_failed" if state == "check_failed" else None,
        })
    plan: dict[str, dict] = {}
    moved: list[dict] = []
    if s3_keys and list_ok:
        following = upstream.following_plan(cfg, s3_keys, previous=previous, snapshot=snapshot)
        plan = {item["dataset"]: item for item in following}
        # A plain check MOVES nothing, but it is a read that keeps a following path following: record the state so
        # the next billed run honours exactly the answer this response gives.
        upstream.record_following(cfg, following)
        if include_s3 and advance_latest:
            moved = upstream.advance_latest(cfg)
    for cfg_key in s3_keys:
        source = sourceconfig.effective_source(cfg, cfg_key)
        cur = upstream.decide_currency(
            kind="s3", location=source.location, entry_name=upstream.entry_name(cfg, cfg_key),
            copy=None, snapshot=snapshot,
        )
        state = cur["state"]
        decision = plan.get(cfg_key)
        datasets.append({
            "cfg_key": cfg_key,
            "local_downloaded_at": None,
            "local_bytes": 0,
            "source_uri": source.location,
            "state": state,
            "changed": True if state in ("stale", "moved") else (False if state == "current" else None),
            "entry_location": cur["entry_location"],
            "entry_updatetime": cur["entry_updatetime"],
            "failure_cause": cur["failure_cause"],
            "error_code": "check_failed" if state == "check_failed" else None,
            "source_kind": "s3",
            # A failed read confirms nothing: never up to date, and no move is claimed for it.
            "moves_on_next_run": bool(decision["moves_on_next_run"]) if decision is not None else False,
        })
    result = {"checked_at": checked_at, "datasets": datasets}
    if include_s3:
        result.update({
            "list_ok": list_ok,
            "list_read_at": snapshot.get("read_at") if isinstance(snapshot, dict) else None,
            "list_failure_cause": list_failure_cause,
        })
    if advance_latest:
        result["moved"] = moved
    return result


def _same_version_on_disk(cfg: AppConfig, cfg_key: str, entry: dict | None) -> dict | None:
    """A retained app-downloaded copy on disk with the latest entry's hash or production date (updatetime)."""
    from app.core import versions

    if not entry:
        return None
    for row in versions._select(cfg, "cfg_key = ? AND origin = 'downloaded' AND state = 'ready'", [cfg_key]):
        if not row.get("local_path") or not Path(row["local_path"]).is_dir():
            continue
        if (entry.get("hash") and row.get("hash") == entry.get("hash")) or (
            entry.get("updatetime") and row.get("updatetime") == entry.get("updatetime")
        ):
            return row
    return None


def _update_destination(cfg: AppConfig, row: dict) -> str | None:
    """The download root the copy in use came from (its job's destination), else the copy's parent; under a root."""
    job = get_job(cfg, row["job_id"]) if row.get("job_id") else None
    raw = job["destination"] if job and job.get("destination") else str(Path(row["local_path"]).parent)
    try:
        return str(resolve_under_root(cfg, raw))
    except DownloadRefused:
        return None


def update_plan(cfg: AppConfig, cfg_keys: Iterable[str]) -> dict:
    """Per app-downloaded local copy in use: `download` (stale/moved, into its own root) or `skip` with a reason
    (up_to_date | not_checked | same_version_on_disk | download_active | no_destination). S3 sources and adopted /
    user-designated folders are not local copies the app updates, so they are not listed. No request is made."""
    from app.core import versions

    snapshot = upstream.load_snapshot(cfg)
    attempt = (snapshot or {}).get("last_attempt") or {}
    items: list[dict] = []
    for cfg_key in cfg_keys:
        source = sourceconfig.effective_source(cfg, cfg_key)
        if source.source_kind != "local":
            continue
        row = versions.selected_version(cfg, cfg_key, source)
        if not row or row.get("origin") != "downloaded":
            continue
        cur = versions.decide_row_currency(cfg, row, snapshot)
        item = {
            "cfg_key": cfg_key, "state": cur["state"], "action": "skip", "reason": None, "destination": None,
            "version_id": row["version_id"], "updatetime": row.get("updatetime"), "copied_at": row.get("copied_at"),
            "bytes": int(row.get("size") or 0), "entry_location": cur.get("entry_location"),
            "entry_updatetime": cur.get("entry_updatetime"), "duplicate_version_id": None,
        }
        if cur["state"] == "current":
            item["reason"] = "up_to_date"
        elif cur["state"] not in ("stale", "moved"):
            item["reason"] = "not_checked"  # check_failed / not_checked: never download on an unknown
        else:
            dup = _same_version_on_disk(cfg, cfg_key, upstream.find_entry(snapshot, cur.get("entry_name")))
            if dup is not None:
                item.update(reason="same_version_on_disk", duplicate_version_id=dup["version_id"])
            elif active_job(cfg, cfg_key) is not None:
                item["reason"] = "download_active"
            else:
                dest = _update_destination(cfg, row)
                if dest is None:
                    item["reason"] = "no_destination"
                else:
                    item.update(action="download", destination=dest)
        items.append(item)
    return {"checked_at": attempt.get("at"), "datasets": items}
