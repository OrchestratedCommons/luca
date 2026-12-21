# SPDX-License-Identifier: Apache-2.0

"""The WRI manifest as the source of every dataset's upstream location, and the currency state machine.

The manifest (`datasets.upstream.manifest_uri`, default s3://gnw-monitoring-data/post2020-manifest.json) is read
ONLY on an explicit billed user action (Use manifest path / Check upstream) or the update check: one GET on the
requester-pays bucket. Each read (and each failed attempt, with its named cause) is kept in a snapshot file beside
the source store, so the card status lines survive a reload and listing the cards never issues a request.
Each manifest of `datasets.upstream.extra_manifests` (the emissions-factor manifest, which lists the emissions-factor stores) is
read in the same action, one more GET each, and its entries join the same snapshot: a read is whole or it failed.

Currency is decided by ORDERED rules; the first that matches wins:
  0 UNKNOWN ORIGIN  a local folder with no upstream link (the app did not download it)
  1 NOT CHECKED     linked, but no manifest read has been attempted
  2 CHECK FAILED    the latest attempt could not complete / the entry is absent / the copy's version is unrecorded
  3 MOVED           the manifest entry's location differs from the one this card reads / the copy came from
  4 STALE           same location, but hash or updatetime differs (local copies only)
  5 CURRENT         otherwise
  NO MANIFEST MATCH  a copy the app registered itself whose content matches no manifest entry (honest, not unknown)
  SCAN PENDING     the copy's fingerprint is still being computed, so no comparison has been made yet
"Could not look" (CHECK FAILED) never renders as CURRENT; MOVED is decided before STALE (a moved store also differs
in hash, so the precedence is what keeps one fixture from rendering either).
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from app.config import AppConfig
from app.core import awscheck, s3meter, secretstore, sourceconfig

logger = logging.getLogger(__name__)

State = Literal["current", "stale", "moved", "not_checked", "unknown_origin", "check_failed",
                 "no_manifest_match", "scan_pending"]
SNAPSHOT_NAME = "upstream-manifest-snapshot.json"
FOLLOWING_NAME = "wri-following.json"
# One reader/modifier/writer at a time: a check and a run can both touch the following mark.
_FOLLOWING_LOCK = threading.Lock()


class UpstreamReadFailed(RuntimeError):
    """A manifest read that could not complete, by named cause (never driver text)."""

    def __init__(self, cause: str, aws_error_code: str | None = None):
        super().__init__(cause)
        self.cause = cause
        self.aws_error_code = aws_error_code


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def snapshot_path(cfg: AppConfig) -> Path:
    configured = cfg.datasets.upstream.snapshot_path
    if configured:
        return Path(configured)
    return Path(cfg.datasets.source_store_path).parent / SNAPSHOT_NAME


def load_snapshot(cfg: AppConfig) -> dict | None:
    try:
        data = json.loads(snapshot_path(cfg).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        logger.warning("upstream snapshot at %s is unreadable", snapshot_path(cfg))
        return None
    return data if isinstance(data, dict) else None


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, path)
    except OSError:
        Path(tmp).unlink(missing_ok=True)
        raise


def _write_snapshot(cfg: AppConfig, payload: dict) -> None:
    _write_json(snapshot_path(cfg), payload)


def following_path(cfg: AppConfig) -> Path:
    """The small state file that records which stored S3 paths follow WRI's newest edition."""
    return Path(cfg.datasets.source_store_path).with_name(FOLLOWING_NAME)


def load_following(cfg: AppConfig) -> dict[str, dict]:
    """{cfg_key: {location: <the stored path that follows>}}. A missing or unreadable file means nothing follows."""
    try:
        data = json.loads(following_path(cfg).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    entries = data.get("datasets") if isinstance(data, dict) else None
    if not isinstance(entries, dict):
        return {}
    return {k: v for k, v in entries.items()
            if isinstance(k, str) and isinstance(v, dict) and isinstance(v.get("location"), str)}


def _write_following(cfg: AppConfig, entries: dict[str, dict]) -> None:
    _write_json(following_path(cfg), {"datasets": entries})


def forget_following(cfg: AppConfig, cfg_keys: list[str]) -> None:
    """A user's explicit source choice ends following for those datasets (a read never calls this)."""
    with _FOLLOWING_LOCK:
        entries = load_following(cfg)
        changed = False
        for cfg_key in cfg_keys:
            if cfg_key in entries:
                entries.pop(cfg_key, None)
                changed = True
        if changed:
            _write_following(cfg, entries)


def entry_name(cfg: AppConfig, cfg_key: str) -> str | None:
    """The dataset's manifest entry name: the main manifest's, else the extra manifest's that locates it."""
    name = cfg.datasets.upstream.entries.get(cfg_key)
    if name:
        return name
    for extra in cfg.datasets.upstream.extra_manifests:
        if extra.entries.get(cfg_key):
            return extra.entries[cfg_key]
    return None


def manifest_uris(cfg: AppConfig) -> list[str]:
    """Every manifest a check reads, the main one first."""
    up = cfg.datasets.upstream
    return [up.manifest_uri] + [e.uri for e in up.extra_manifests if e.uri != up.manifest_uri]


def published_location(cfg: AppConfig, cfg_key: str) -> str | None:
    """WRI's published S3 location for a dataset its manifest does not list (config), else None."""
    return cfg.datasets.upstream.published_locations.get(cfg_key)


def find_entry(snapshot: dict | None, name: str | None) -> dict | None:
    if not snapshot or not name:
        return None
    for z in snapshot.get("zarrs") or []:
        if isinstance(z, dict) and z.get("name") == name:
            return z
    return None


def edition_named(snapshot: dict | None, cfg: AppConfig, cfg_key: str) -> str | None:
    """The S3 edition a list read names for this dataset (no trailing slash), else None."""
    entry = find_entry(snapshot, entry_name(cfg, cfg_key))
    location = entry.get("location") if entry else None
    return location.rstrip("/") if isinstance(location, str) and location else None


def following_plan(cfg: AppConfig, billed: list[str], *, previous: dict | None,
                   snapshot: dict | None) -> list[dict]:
    """The ONE following decision, shared by the update check and the preview. It decides, never moves.

    A stored S3 path follows WRI when an applied follow-latest profile keeps it on WRI's newest edition, or when no
    setup is active and either the path was already recorded as following (a read that did not move it keeps that
    true) or it is exactly the edition the previous list read named (the 5a rule). The returned `moves_on_next_run`
    keeps its name and now means only that the fresh `snapshot` names a newer edition for a following path; no run
    moves a stored path."""
    from app.core import profiles, sourceconfig

    state = load_following(cfg)
    active = profiles.active_state(cfg)
    follow = profiles.follow_latest_datasets(cfg) if active == "applied" else set()
    no_profile = active == "none"
    plan: list[dict] = []
    for cfg_key in billed:
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except KeyError:
            continue
        old = source.location.rstrip("/") if isinstance(source.location, str) else ""
        if source.source_kind != "s3" or source.location_origin != "store":
            plan.append({"dataset": cfg_key, "old_location": old, "new_location": None,
                         "follows": False, "profile_follow": False, "moves_on_next_run": False})
            continue
        target = edition_named(snapshot, cfg, cfg_key)
        profile_follow = cfg_key in follow
        follows = profile_follow
        if not follows and no_profile:
            recorded = state.get(cfg_key)
            if isinstance(recorded, dict) and (recorded.get("location") or "").rstrip("/") == old:
                follows = True
            elif old and old == edition_named(previous, cfg, cfg_key):
                follows = True
        plan.append({"dataset": cfg_key, "old_location": old, "new_location": target,
                     "follows": follows, "profile_follow": profile_follow,
                     "moves_on_next_run": bool(follows and target and target != old)})
    return plan


def advance_latest(cfg: AppConfig) -> list[dict]:
    """Move the following S3 datasets of an applied built-in Latest (manifest) setup to the edition the saved list
    names, updating the active pointer in the same write. A modified setup, a saved setup, a local copy and a key
    the setup did not resolve are never touched; no source kind changes. Returns the moved keys with old and new
    locations."""
    from app.core import profiles, sourceconfig, versions

    if profiles.active_state(cfg) != "applied":
        return []
    active = profiles.active_record(cfg)
    if not isinstance(active, dict) or active.get("name") != profiles.LATEST:
        return []
    snapshot = load_snapshot(cfg)
    keys = sorted(sourceconfig.stored_source_keys(cfg))
    plan = following_plan(cfg, keys, previous=snapshot, snapshot=snapshot)
    eligible = [item for item in plan
                if item["profile_follow"] and item["moves_on_next_run"] and item.get("new_location")]
    if not eligible:
        return []
    updates: dict[str, dict] = {}
    moves: list[dict] = []
    for item in eligible:
        cfg_key, location = item["dataset"], item["new_location"]
        entry = find_entry(snapshot, entry_name(cfg, cfg_key))
        rows = [r for r in versions.list_versions(cfg, cfg_key)
                if r.get("origin") == "upstream"
                and (r.get("upstream_location") or "").rstrip("/") == location]
        wanted = (entry or {}).get("hash"), (entry or {}).get("updatetime")
        rows = [r for r in rows if (r.get("hash"), r.get("updatetime")) == wanted] or rows
        row = rows[-1] if rows else None
        updates[cfg_key] = {
            "location": location,
            "version_id": row.get("version_id") if row else None,
            "updatetime": row.get("updatetime") if row else (entry or {}).get("updatetime"),
        }
        moves.append({"dataset": cfg_key, "old_location": item["old_location"], "new_location": location})
    if not profiles.record_latest_moves(cfg, updates):
        return []
    return moves


def record_following(cfg: AppConfig, plan: list[dict], *, moved: dict[str, str] | None = None) -> None:
    """Record the state the decision read: a no-profile path that follows keeps following across reads that do not
    move it. `moved` gives the new stored location after an actual move; a check that only looked keeps the old one."""
    from app.core import sourceconfig

    moved = moved or {}
    decided = {item["dataset"]: item for item in plan}
    with _FOLLOWING_LOCK:
        entries = load_following(cfg)
        for cfg_key, item in decided.items():
            if item["follows"] and not item["profile_follow"]:
                location = moved.get(cfg_key, item["old_location"])
                entries[cfg_key] = {"location": (location or "").rstrip("/")}
            else:
                entries.pop(cfg_key, None)
        # A folder or a downloaded copy, or a user's different path, ends following even when it was not billed here.
        for cfg_key in list(entries):
            if cfg_key in decided:
                continue
            try:
                source = sourceconfig.effective_source(cfg, cfg_key)
            except KeyError:
                entries.pop(cfg_key, None)
                continue
            recorded = (entries[cfg_key].get("location") or "").rstrip("/")
            same_path = source.location.rstrip("/") == recorded
            if source.source_kind != "s3" or source.location_origin != "store" or not same_path:
                entries.pop(cfg_key, None)
        if entries != load_following(cfg):
            _write_following(cfg, entries)


def note_read_following(cfg: AppConfig, previous: dict | None) -> None:
    """Keep a following stored path following across ANY read of WRI's list that does not move it (C3a).

    `read_manifest` calls this with the snapshot it is about to replace, so a plain update check, the credential
    test's manifest read and the missing-store retry cannot silently stop a path from following: the next billed
    run then moves it exactly as this read's `moves_on_next_run` said. Only a no-profile path follows this way;
    an applied follow-latest profile needs no mark, and a user's explicit write clears it (`forget_following`)."""
    try:
        from app.core import profiles, sourceconfig

        if profiles.active_state(cfg) != "none":
            return
        with _FOLLOWING_LOCK:
            entries = load_following(cfg)
            changed = False
            for cfg_key in set(sourceconfig.stored_source_keys(cfg)) | set(entries):
                try:
                    source = sourceconfig.effective_source(cfg, cfg_key)
                except KeyError:
                    if cfg_key in entries:
                        entries.pop(cfg_key, None)
                        changed = True
                    continue
                old = source.location.rstrip("/") if isinstance(source.location, str) else ""
                recorded = entries.get(cfg_key)
                still = (isinstance(recorded, dict)
                         and (recorded.get("location") or "").rstrip("/") == old)
                follows = source.source_kind == "s3" and source.location_origin == "store" and bool(old) and (
                    still or old == edition_named(previous, cfg, cfg_key))
                if follows and not still:
                    entries[cfg_key] = {"location": old}
                    changed = True
                elif not follows and cfg_key in entries:
                    entries.pop(cfg_key, None)
                    changed = True
            if changed:
                _write_following(cfg, entries)
    except Exception:  # noqa: BLE001 - a best-effort mark must never make a list read fail
        logger.warning("could not keep the WRI-following mark across a list read", exc_info=True)


def _parse_manifest(raw: bytes) -> dict:
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise UpstreamReadFailed("manifest_unreadable") from exc
    zarrs = data.get("zarrs") if isinstance(data, dict) else None
    if not isinstance(zarrs, list):
        raise UpstreamReadFailed("manifest_unreadable")
    entries = []
    for z in zarrs:
        if not isinstance(z, dict):
            continue
        name, location = z.get("name"), z.get("location")
        if isinstance(name, str) and isinstance(location, str) and location.startswith("s3://"):
            entries.append({
                "name": name,
                "location": location.rstrip("/"),
                "updatetime": z.get("updatetime") if isinstance(z.get("updatetime"), str) else None,
                "hash": z.get("hash") if isinstance(z.get("hash"), str) else None,
            })
    return {"version": data.get("version"), "zarrs": entries}


def _manifest_options(cfg: AppConfig, form_credential: tuple[str, str] | None) -> dict:
    """The S3 options for the manifest GET: the configured storage options + requester-pays + the region, with the
    TYPED pair when the card carries one, else the credential chain (one shared credential)."""
    source = sourceconfig.EffectiveSource(
        cfg_key="__manifest__", source_kind="s3", location=cfg.datasets.upstream.manifest_uri,
        location_origin="config", requester_pays=True,
    )
    if form_credential is not None:
        return sourceconfig.explicit_s3_storage_options(cfg, source, *form_credential)
    options, _origin = sourceconfig.effective_storage_options(cfg, "__manifest__", source=source)
    return options  # "ambient" is left to AWS: an instance role is legitimate; no credential at all -> no_credential


def _merge_manifests(parsed: list[tuple[str, dict]]) -> list[dict]:
    """The entries of every manifest read, the main manifest's first. A name two manifests share (both list
    pixel_area_zarr) is kept once, from the earlier manifest; a later one that disagrees is logged, never merged."""
    merged: dict[str, dict] = {}
    for uri, doc in parsed:
        for z in doc["zarrs"]:
            first = merged.setdefault(z["name"], z)
            if first is not z and (first["location"], first["hash"]) != (z["location"], z["hash"]):
                logger.warning("manifest %s lists %s differently from an earlier manifest; the earlier one is kept",
                               uri, z["name"])
    return list(merged.values())


def _fetch_manifest_snapshot(cfg: AppConfig, *, form_credential: tuple[str, str] | None,
                             attempt_at: str) -> dict:
    """Read every manifest and build its snapshot dict WITHOUT writing any file."""
    import fsspec

    uri = cfg.datasets.upstream.manifest_uri
    try:
        # A local path or file:// URI (a pinned copy of the manifest) needs no credential and is not billed.
        uris = manifest_uris(cfg)
        options = _manifest_options(cfg, form_credential) if any(u.startswith("s3://") for u in uris) else {}
        cap = int(cfg.datasets.upstream.manifest_max_bytes)

        def _get(uri: str) -> bytes:
            # ONE ranged GetObject (no HEAD first: a file handle would add a billed HeadObject, and a HEAD error
            # carries no body, so its AWS error code would be lost)
            # the leg runs in its own thread: the meter is opened HERE so the s3fs instance it builds is bound to it
            with s3meter.non_list_read(cfg, "manifest", "manifest"):
                opts = (s3meter.metered_open_kwargs({"storage_options": options})["storage_options"]
                        if uri.startswith("s3://") else {})
                fs, path = fsspec.core.url_to_fs(uri, **opts)
                return fs.cat_file(path, start=0, end=cap + 1)

        docs: list[tuple[str, dict]] = []
        for one in uris:
            raw = sourceconfig.run_probe_leg(lambda one=one: _get(one),
                                             timeout_s=max(float(cfg.security.probe_timeout_s), 0.05))
            if len(raw) > cap:
                raise UpstreamReadFailed("manifest_unreadable")
            docs.append((one, _parse_manifest(raw)))
        parsed = {"version": docs[0][1]["version"], "zarrs": _merge_manifests(docs)}
    except UpstreamReadFailed:
        raise
    except secretstore.SecretStoreDecryptError as exc:
        # the stored credential cannot be read with the active key: its own cause, never an AWS error
        raise UpstreamReadFailed("decrypt_failed") from exc
    except Exception as exc:  # noqa: BLE001 - classified, never rendered
        # The manifest GET is an S3 credential consumer too (its options come from the shared credential
        # chain). A credential refusal here must drop the cached credential-manager read, exactly as the
        # store-open sites do; the exception is classified and re-raised as UpstreamReadFailed.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        cause, code, _h, _e = awscheck.classify(exc)
        if cause == "location":
            cause = "manifest_unreadable"
        logger.warning("manifest read classified cause=%s code=%s exc_type=%s", cause, code, type(exc).__name__)
        raise UpstreamReadFailed(cause, code) from exc
    return {
        "manifest_uri": uri,
        "read_at": attempt_at,
        "version": parsed["version"],
        "manifests": [{"uri": u, "version": d["version"], "entries": len(d["zarrs"])} for u, d in docs],
        "zarrs": parsed["zarrs"],
        "last_attempt": {"at": attempt_at, "ok": True, "cause": None, "aws_error_code": None, "seq": _seq()},
    }


def read_manifest(cfg: AppConfig, *, form_credential: tuple[str, str] | None = None) -> dict:
    """ONE billed GET per manifest (each bounded by security.probe_timeout_s). Records the outcome in the snapshot:
    a success replaces the entries; a failure of ANY manifest keeps the previous entries and records the cause."""
    uri = cfg.datasets.upstream.manifest_uri
    attempt_at = _now()
    try:
        snapshot = _fetch_manifest_snapshot(cfg, form_credential=form_credential, attempt_at=attempt_at)
    except UpstreamReadFailed as exc:
        _record_failure(cfg, uri, attempt_at, exc.cause, exc.aws_error_code)
        raise
    # This successful read is about to replace the snapshot: keep every stored path that follows WRI following
    # across it, so the next billed run honours the same decision this read makes (C3a).
    note_read_following(cfg, load_snapshot(cfg))
    _write_snapshot(cfg, snapshot)
    # Every entry seen is recorded as a version known to the app
    try:
        from app.core import versions

        versions.record_manifest_entries(cfg, snapshot)
    except Exception as exc:  # noqa: BLE001 - the read itself succeeded; the history row is best-effort
        logger.warning("recording manifest entries failed exc_type=%s", type(exc).__name__)
    return snapshot


def read_manifest_for_run(cfg: AppConfig) -> dict:
    """Read WRI's list once for one run and return its snapshot in memory only: no snapshot file, no following
    mark, no version-registry write. A failed read writes nothing either."""
    return _fetch_manifest_snapshot(cfg, form_credential=None, attempt_at=_now())


def _seq() -> str:
    """A unique marker per attempt (`at` has one-second resolution, so two presses in the same second
    must still be told apart when an adopted copy asks "has anything been compared since my link?")."""
    import time

    return str(time.time_ns())


def _record_failure(cfg: AppConfig, uri: str, at: str, cause: str, code: str | None) -> None:
    previous = load_snapshot(cfg) or {"manifest_uri": uri, "read_at": None, "version": None, "zarrs": []}
    previous["last_attempt"] = {"at": at, "ok": False, "cause": cause, "aws_error_code": code, "seq": _seq()}
    try:
        _write_snapshot(cfg, previous)
    except OSError:
        logger.warning("could not record the failed manifest read at %s", snapshot_path(cfg))


def copy_upstream_entry(cfg: AppConfig, cfg_key: str, source_uri: str) -> dict:
    """What a completed download records about its upstream: the dataset's entry name, the location it
    copied, and — when the latest manifest read names that same location — the entry's hash + updatetime (WRI paths
    are never overwritten, so the same location is the same content)."""
    name = entry_name(cfg, cfg_key)
    record: dict = {"name": name, "location": source_uri.rstrip("/")}
    snap = load_snapshot(cfg)
    entry = find_entry(snap, name)
    if entry and entry.get("location") == record["location"]:
        record.update(hash=entry.get("hash"), updatetime=entry.get("updatetime"), manifest_read_at=snap.get("read_at"))
    return record


def decide_currency(*, kind: str, location: str, entry_name: str | None, copy: dict | None, snapshot: dict | None) -> dict:
    """The currency decision, in order. `copy` is the local-copy manifest a LOCAL card reads (None = the app did not
    download it); an S3 card reads the upstream path itself, so only its location is compared."""
    out: dict = {"state": None, "entry_name": entry_name, "entry_location": None, "entry_updatetime": None,
                 "recorded_location": None, "checked_at": None, "failure_cause": None}
    if kind == "local":
        if copy is None:
            out["state"] = "unknown_origin"
            return out
        recorded = copy.get("upstream_entry") if isinstance(copy.get("upstream_entry"), dict) else {}
        name = recorded.get("name") or entry_name
        recorded_location = (recorded.get("location") or copy.get("source_uri") or "").rstrip("/")
    else:
        recorded, name, recorded_location = {}, entry_name, location.rstrip("/")
    out["entry_name"], out["recorded_location"] = name, recorded_location
    if not name:  # rule 0: no upstream link at all
        out["state"] = "unknown_origin"
        return out
    attempt = (snapshot or {}).get("last_attempt") or {}
    if not snapshot or not attempt:  # rule 1
        out["state"] = "not_checked"
        return out
    out["checked_at"] = attempt.get("at")
    if not attempt.get("ok"):  # rule 2: the latest attempt could not look
        out.update(state="check_failed", failure_cause=attempt.get("cause") or "unknown")
        return out
    entry = find_entry(snapshot, name)
    if entry is None:
        out.update(state="check_failed", failure_cause="entry_absent")
        return out
    out.update(entry_location=entry.get("location"), entry_updatetime=entry.get("updatetime"))
    if entry.get("location") != recorded_location:  # rule 3 — location first
        out["state"] = "moved"
        return out
    if kind != "local":
        out["state"] = "current"
        return out
    if not recorded.get("hash") and not recorded.get("updatetime"):
        out.update(state="check_failed", failure_cause="copy_version_unrecorded")
        return out
    if recorded.get("hash") != entry.get("hash") or recorded.get("updatetime") != entry.get("updatetime"):  # rule 4
        out["state"] = "stale"
        return out
    out["state"] = "current"  # rule 5
    return out
