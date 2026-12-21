# SPDX-License-Identifier: Apache-2.0

"""Dataset config profiles: save, load, rename and delete named per-dataset source choices.

Includes a built-in "Latest (manifest)" profile to return to current in one action, and profiles fixed "as of
<date>" so an earlier analysis can be repeated.

The store follows the same design as the saved map-layers configs (web/src/lib/savedMapKeyTemplates.ts): a registry
of named entries {name, payload} (upsert by name, newest first, capped, every entry validated through ONE parser)
plus a separate ACTIVE pointer. The store is server-side (`dataset_profiles.json`, beside source_config.json)
because applying a profile writes what analyses read, and the run vintage must name the profile at run time for runs
the browser never sees (CLI, refresh).

What analyses read is held in one place only: applying a profile writes the source store through
`sourceconfig.persist_sources` (one atomic write: all datasets or none), using the same per-version checks as the
version select. The profile store never becomes a second source of truth; the active pointer records what was
applied so a later hand edit reads as "modified", never as the profile.
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
import threading
from datetime import date, datetime, timezone
from pathlib import Path

from app.config import AppConfig, DatasetSourceConfig, DatasetSourceS3
from app.core import hostpath
from app.results.vintage import (
    LATEST_PROFILE as LATEST,
    LATEST_PROFILE_LABEL as LATEST_LABEL,
    edition_date_of,
)

logger = logging.getLogger(__name__)

STORE_NAME = "dataset_profiles.json"
PAYLOAD_KIND = "lucanalytics.dataset_profile"
PAYLOAD_VERSION = 1
RESERVED_NAMES = {LATEST, LATEST_LABEL.casefold()}
MAX_PROFILES = 50
MAX_NAME = 80
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_LOCK = threading.Lock()


class ProfileRefused(ValueError):
    """A refusal BY NAME (`code`), optionally naming the datasets it concerns."""

    def __init__(self, code: str, datasets: dict[str, str] | None = None):
        super().__init__(code)
        self.code = code
        self.datasets = datasets or {}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _dataset_keys() -> list[str]:
    from app.core.datasets import dataset_keys

    return list(dataset_keys(ef=True))


# ── the one parser (nothing unvalidated sits in the registry) ─────────────────────────────────────────────────────
def parse_name(raw: object) -> str:
    name = raw.strip() if isinstance(raw, str) else ""
    if not name:
        raise ProfileRefused("name_missing")
    if len(name) > MAX_NAME or _CONTROL.search(name):
        raise ProfileRefused("name_invalid")
    if name == LATEST or name.casefold() in RESERVED_NAMES:
        raise ProfileRefused("name_reserved")
    return name


def parse_as_of(raw: object) -> str | None:
    if raw in (None, ""):
        return None
    try:
        return date.fromisoformat(str(raw)).isoformat()
    except ValueError as exc:
        raise ProfileRefused("as_of_invalid") from exc


def parse_payload(raw: object) -> dict:
    if not isinstance(raw, dict) or raw.get("kind") != PAYLOAD_KIND or raw.get("version") != PAYLOAD_VERSION:
        raise ProfileRefused("payload_invalid")
    datasets_in = raw.get("datasets")
    if not isinstance(datasets_in, dict) or not datasets_in:
        raise ProfileRefused("payload_invalid")
    known = set(_dataset_keys())
    datasets: dict[str, dict] = {}
    for cfg_key, entry in datasets_in.items():
        if cfg_key not in known or not isinstance(entry, dict):
            raise ProfileRefused("payload_invalid", {str(cfg_key): "unknown_dataset"})
        kind = entry.get("source_kind")
        version = entry.get("version")
        location = entry.get("location")
        if kind not in ("local", "s3"):
            raise ProfileRefused("payload_invalid", {cfg_key: "source_kind_invalid"})
        if version is not None and not (isinstance(version, str) and version):
            raise ProfileRefused("payload_invalid", {cfg_key: "version_invalid"})
        if version is None and not (isinstance(location, str) and location.strip()):
            raise ProfileRefused("payload_invalid", {cfg_key: "location_missing"})
        region = entry.get("region")
        datasets[cfg_key] = {
            "source_kind": kind,
            "version": version,
            "location": location.strip() if isinstance(location, str) and location.strip() else None,
            "region": region if isinstance(region, str) and region else None,
        }
    return {"kind": PAYLOAD_KIND, "version": PAYLOAD_VERSION, "as_of": parse_as_of(raw.get("as_of")),
            "datasets": datasets}


# ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────
def store_path(cfg: AppConfig) -> Path:
    return Path(cfg.datasets.source_store_path).with_name(STORE_NAME)


def _load(cfg: AppConfig) -> dict:
    try:
        data = json.loads(store_path(cfg).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"profiles": [], "active": None}
    if not isinstance(data, dict):
        return {"profiles": [], "active": None}
    profiles = []
    for item in data.get("profiles") or []:
        try:
            profiles.append({"name": parse_name(item.get("name")), "payload": parse_payload(item.get("payload")),
                             "saved_at": item.get("saved_at")})
        except (ProfileRefused, AttributeError):
            continue  # corrupt entry: skipped, never served (the prefs idiom)
    active = data.get("active") if isinstance(data.get("active"), dict) else None
    return {"profiles": profiles, "active": active}


def _write(cfg: AppConfig, data: dict) -> None:
    path = store_path(cfg)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2, sort_keys=True)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except OSError:
        Path(tmp).unlink(missing_ok=True)
        raise


def list_profiles(cfg: AppConfig) -> dict:
    data = _load(cfg)
    return {"profiles": data["profiles"], "active": data["active"], "builtin": builtin_latest(cfg),
            "state": active_state(cfg, data["active"])}


def get_payload(cfg: AppConfig, name: str) -> dict:
    if name == LATEST:
        return builtin_latest(cfg)["payload"]
    for item in _load(cfg)["profiles"]:
        if item["name"] == name:
            return item["payload"]
    raise ProfileRefused("profile_not_found")


def save(cfg: AppConfig, name: str, payload: dict) -> dict:
    name = parse_name(name)
    payload = parse_payload(payload)
    with _LOCK:
        data = _load(cfg)
        entry = {"name": name, "payload": payload, "saved_at": _now()}
        data["profiles"] = [entry, *[p for p in data["profiles"] if p["name"] != name]][:MAX_PROFILES]
        _write(cfg, data)
    return entry


def rename(cfg: AppConfig, name: str, new_name: str) -> dict:
    new_name = parse_name(new_name)
    with _LOCK:
        data = _load(cfg)
        if not any(p["name"] == name for p in data["profiles"]):
            raise ProfileRefused("profile_not_found")
        if new_name != name and any(p["name"] == new_name for p in data["profiles"]):
            raise ProfileRefused("name_taken")
        for p in data["profiles"]:
            if p["name"] == name:
                p["name"] = new_name
                renamed = p
        if data["active"] and data["active"].get("name") == name:
            data["active"]["name"] = new_name
        _write(cfg, data)
    return renamed


def delete(cfg: AppConfig, name: str) -> None:
    """Removes the NAMED PROFILE from the profile list only. Lists, runs and results are never touched, and the
    sources it loaded stay as they are. Deleting the ACTIVE profile detaches the pointer: no later run records a
    profile name that can no longer be loaded; it records "none", with every dataset's version as read."""
    with _LOCK:
        data = _load(cfg)
        if not any(p["name"] == name for p in data["profiles"]):
            raise ProfileRefused("profile_not_found")
        data["profiles"] = [p for p in data["profiles"] if p["name"] != name]
        if data["active"] and data["active"].get("name") == name:
            data["active"] = None
        _write(cfg, data)


# ── capture + the built-in ───────────────────────────────────────────────────────────────────────────────────────
def _region(cfg: AppConfig, cfg_key: str) -> str:
    from app.config import resolved_storage_options
    from app.core import sourceconfig

    return sourceconfig.region_for(cfg, cfg_key, resolved_storage_options(cfg.datasets))


def capture_current(cfg: AppConfig, *, follow_latest: bool = False, as_of: str | None = None) -> dict:
    """A profile of what every dataset reads NOW: the retained registry version when one matches (reproducible), else
    the location itself. `follow_latest` stores "latest" for every dataset instead (source kind kept)."""
    from app.core import sourceconfig, versions

    datasets: dict[str, dict] = {}
    for cfg_key in _dataset_keys():
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except KeyError:
            continue
        kind = source.source_kind if source.source_kind in ("local", "s3") else None
        if kind is None:
            continue
        if follow_latest:
            row = None
        else:
            try:
                row = versions.selected_version(cfg, cfg_key, source)
            except Exception:  # noqa: BLE001 - a registry that cannot be read or written (a read-only volume)
                # records this dataset as "the location itself"; it must never abort saving the profile.
                logger.warning("could not read the selected version of %s for a profile", cfg_key, exc_info=True)
                row = None
        datasets[cfg_key] = {
            "source_kind": kind,
            "version": "latest" if follow_latest else (row["version_id"] if row else None),
            "location": None if follow_latest else source.location,
            "region": _region(cfg, cfg_key),
        }
    return parse_payload({"kind": PAYLOAD_KIND, "version": PAYLOAD_VERSION, "as_of": as_of, "datasets": datasets})


def builtin_latest(cfg: AppConfig) -> dict:
    """Every dataset on its LATEST manifest entry, hybrid by cadence: static/annual datasets read a local
    copy of that entry when one is retained, monthly/quarterly ones read S3 (requester pays)."""
    from app.core import versions

    datasets = {}
    for cfg_key in _dataset_keys():
        rec = versions.recommended_sourcing(cfg, cfg_key)
        datasets[cfg_key] = {"source_kind": "local" if rec == "download_local" else "s3", "version": "latest",
                             "location": None, "region": _region(cfg, cfg_key)}
    payload = parse_payload({"kind": PAYLOAD_KIND, "version": PAYLOAD_VERSION, "as_of": None, "datasets": datasets})
    return {"name": LATEST, "payload": payload}


# ── resolution (a dry run: no write, no request) ──────────────────────────────────────────────────────────────────
def _usable_local(row: dict) -> bool:
    return (row.get("origin") in ("downloaded", "adopted", "user_designated") and bool(row.get("local_path"))
            and row.get("state") != "scan_failed" and Path(row["local_path"]).is_dir())


def _is_copy_of(row: dict, entry: dict) -> bool:
    if entry.get("hash") and (row.get("hash") == entry["hash"] or row.get("local_fingerprint") == entry["hash"]):
        return True
    return row.get("origin") == "downloaded" and bool(entry.get("location")) and \
        (row.get("upstream_location") or "").rstrip("/") == entry["location"].rstrip("/")


def _plan_local(row: dict, note: str | None = None) -> dict:
    updatetime = row.get("updatetime")
    location = row["local_path"]
    return {"target": "local", "location": location, "version_id": row["version_id"],
            "updatetime": updatetime, "edition_date": edition_date_of(updatetime, location),
            "billed": False, "note": note}


def _plan_s3(location: str, row: dict | None, note: str | None = None) -> dict:
    updatetime = row.get("updatetime") if row else None
    location = location.rstrip("/")
    return {"target": "s3", "location": location, "version_id": row["version_id"] if row else None,
            "updatetime": updatetime, "edition_date": edition_date_of(updatetime, location),
            "billed": True, "note": note}


def _upstream_row_at(cfg: AppConfig, cfg_key: str, location: str) -> dict | None:
    rows = [r for r in _rows(cfg, cfg_key) if r["origin"] == "upstream"
            and (r.get("upstream_location") or "").rstrip("/") == location.rstrip("/")]
    return rows[-1] if rows else None


def _rows(cfg: AppConfig, cfg_key: str) -> list[dict]:
    from app.core import versions

    return versions.list_versions(cfg, cfg_key)  # oldest first


def _resolve_latest(cfg: AppConfig, cfg_key: str, kind: str) -> dict:
    from app.core import upstream, versions

    snapshot = upstream.load_snapshot(cfg)
    entry = upstream.find_entry(snapshot, upstream.entry_name(cfg, cfg_key)) if snapshot and snapshot.get("read_at") else None
    if entry is None:
        raise ProfileRefused("manifest_entry_unknown")
    if kind == "local":
        copies = [r for r in _rows(cfg, cfg_key) if _usable_local(r) and _is_copy_of(r, entry)]
        if copies:
            return _plan_local(copies[-1])
    location = versions.latest_remote_location(cfg, cfg_key)
    if not location:
        raise ProfileRefused("no_upstream_location")
    note = "no_local_copy_of_latest" if kind == "local" else None
    return _plan_s3(location, _upstream_row_at(cfg, cfg_key, location), note)


def _resolve_as_of(cfg: AppConfig, cfg_key: str, as_of: str) -> dict:
    """The newest RETAINED version whose manifest updatetime is on or before the date; a local copy wins a tie (free).
    A version with no recorded updatetime (an unlinked adopted folder) is never guessed into the window."""
    cutoff = f"{as_of}T23:59:59Z"
    eligible = []
    for r in _rows(cfg, cfg_key):
        t = r.get("updatetime")
        if not isinstance(t, str) or not t or t > cutoff:
            continue
        if _usable_local(r):
            eligible.append((t, 1, r))
        elif r["origin"] == "upstream" and r.get("upstream_location"):
            eligible.append((t, 0, r))
    if not eligible:
        raise ProfileRefused("no_version_as_of")
    _t, local, row = max(eligible, key=lambda e: (e[0], e[1]))
    return _plan_local(row) if local else _plan_s3(row["upstream_location"], row, "reads_s3_older_path")


def _resolve_version(cfg: AppConfig, cfg_key: str, version_id: str) -> dict:
    from app.core import versions

    row = versions.get_version(cfg, version_id)
    if row is None or row["cfg_key"] != cfg_key:
        raise ProfileRefused("version_not_found")
    if row["origin"] == "upstream":
        return _plan_s3(row["upstream_location"], row, "reads_s3_older_path")
    versions.local_source_for(cfg, cfg_key, version_id)  # the same refusals the version select names
    return _plan_local(row)


def resolve(cfg: AppConfig, payload: dict) -> dict:
    """What applying `payload` would make every dataset read — per dataset a plan or a refusal BY NAME.

    On the Latest path (version "latest" with no as-of date), an emissions-factor dataset WRI's list does not
    name or gives no location to is skipped instead of refusing: its current source is left as it is, the rest of
    the setup is used, and the skip is named with its reason. Every other dataset that cannot be resolved refuses
    the whole load, as does any other refusal of an emissions-factor dataset."""
    from app.core import datasets, versions

    payload = parse_payload(payload)
    plans: dict[str, dict] = {}
    refused: dict[str, str] = {}
    skipped: dict[str, str] = {}
    for cfg_key, entry in payload["datasets"].items():
        latest_path = entry["version"] == "latest" and not payload["as_of"]
        try:
            if entry["version"] == "latest" and payload["as_of"]:
                plans[cfg_key] = _resolve_as_of(cfg, cfg_key, payload["as_of"])
            elif entry["version"] == "latest":
                plans[cfg_key] = _resolve_latest(cfg, cfg_key, entry["source_kind"])
            elif entry["version"] is not None:
                plans[cfg_key] = _resolve_version(cfg, cfg_key, entry["version"])
            elif entry["source_kind"] == "s3":
                plans[cfg_key] = _plan_s3(entry["location"], _upstream_row_at(cfg, cfg_key, entry["location"]))
            else:
                versions.validate_read_folder(entry["location"], cfg)
                # The plan carries the folder as the server reads it (a drive path through its mount),
                # never the raw typed form.
                location = hostpath.posix_folder(entry["location"], hostpath.mount_root(cfg))
                plans[cfg_key] = {"target": "folder", "location": location, "version_id": None,
                                  "updatetime": None, "edition_date": edition_date_of(None, location),
                                  "billed": False, "note": None}
        except ProfileRefused as exc:
            if (latest_path and cfg_key in datasets._EF_DATASET_KEYS
                    and exc.code in ("manifest_entry_unknown", "no_upstream_location")):
                skipped[cfg_key] = exc.code
            else:
                refused[cfg_key] = exc.code
        except versions.VersionRefused as exc:
            refused[cfg_key] = exc.code
        if cfg_key in plans and entry.get("region") and entry["region"] != _region(cfg, cfg_key):
            plans[cfg_key]["note"] = plans[cfg_key]["note"] or "region_differs_from_configured"
    return {"as_of": payload["as_of"], "datasets": plans, "refused": refused, "skipped": skipped,
            "billed": sorted(k for k, p in plans.items() if p["billed"])}


def apply(cfg: AppConfig, name: str, *, acknowledge_cost: bool = False) -> dict:
    """Load a profile: resolve every dataset, then write ALL their sources in one atomic write — or nothing. Lists,
    runs and results are never touched; switching back is loading the other profile.

    A dataset the plan skipped (an emissions-factor dataset Latest cannot resolve) is not written: it keeps its
    current source byte for byte, is absent from the active profile's resolved datasets, and only the planned keys
    are written. Any refusal still refuses the whole load before anything is written."""
    from app.config import DatasetSourceLocal
    from app.core import sourceconfig, versions

    payload = get_payload(cfg, name)
    plan = resolve(cfg, payload)
    if plan["refused"]:
        raise ProfileRefused("profile_unresolved", plan["refused"])
    if plan["billed"] and not acknowledge_cost:
        raise ProfileRefused("cost_not_acknowledged", {k: "billed" for k in plan["billed"]})
    sources: dict[str, DatasetSourceConfig] = {}
    for cfg_key, p in plan["datasets"].items():
        if p["target"] == "s3":
            sources[cfg_key] = DatasetSourceS3(source_kind="s3", location=p["location"], requester_pays=True)
        elif p["target"] == "folder":
            row = versions.designate(cfg, cfg_key, p["location"])
            sources[cfg_key] = DatasetSourceLocal(source_kind="local", location=row["local_path"])
            p["version_id"], p["location"] = row["version_id"], row["local_path"]
        else:
            sources[cfg_key] = DatasetSourceLocal(source_kind="local", location=p["location"])
    with _LOCK:
        sourceconfig.persist_sources(cfg, sources)
        data = _load(cfg)
        data["active"] = {
            "name": name, "applied_at": _now(), "as_of": plan["as_of"],
            "resolved": {k: {"source_kind": "s3" if p["target"] == "s3" else "local", "location": p["location"],
                             "version_id": p["version_id"], "updatetime": p["updatetime"]}
                         for k, p in plan["datasets"].items()},
        }
        _write(cfg, data)
    return {"plan": plan, "active": data["active"]}


def active_record(cfg: AppConfig) -> dict | None:
    """The active pointer as stored (the name, applied_at, as_of and resolved map), or None."""
    return _load(cfg)["active"]


def record_latest_moves(cfg: AppConfig, updates: dict[str, dict]) -> bool:
    """Write each moved dataset's S3 location and its active resolved entry in one locked atomic update.
    Refuses unless the active pointer is still the built-in Latest; updates only keys already resolved."""
    from app.config import DatasetSourceS3
    from app.core import sourceconfig

    with _LOCK:
        data = _load(cfg)
        active = data.get("active")
        if not isinstance(active, dict) or active.get("name") != LATEST:
            return False
        resolved = active.get("resolved")
        if not isinstance(resolved, dict):
            return False
        valid = {k: u for k, u in updates.items() if k in resolved}
        if not valid:
            return False
        sources: dict[str, DatasetSourceS3] = {}
        for cfg_key, update in valid.items():
            try:
                old = sourceconfig.effective_source(cfg, cfg_key)
            except KeyError:
                continue
            sources[cfg_key] = DatasetSourceS3(
                source_kind="s3", location=update["location"], requester_pays=bool(old.requester_pays))
        if not sources:
            return False
        sourceconfig.persist_sources(cfg, sources)
        for cfg_key, update in valid.items():
            if cfg_key in sources:
                resolved[cfg_key].update({
                    "source_kind": "s3", "location": update["location"],
                    "version_id": update.get("version_id"), "updatetime": update.get("updatetime"),
                })
        _write(cfg, data)
        return True


# ── the active profile, as a run records it ───────────────────────────────────────────────────────────────────────
def active_state(cfg: AppConfig, active: dict | None = None) -> str:
    """`applied` while every dataset the active profile resolved still reads exactly that; `modified` after any hand
    edit; `none` when no profile was ever applied."""
    from app.core import sourceconfig

    active = active if active is not None else _load(cfg)["active"]
    if not active or not isinstance(active.get("resolved"), dict):
        return "none"
    for cfg_key, rec in active["resolved"].items():
        try:
            source = sourceconfig.effective_source(cfg, cfg_key)
        except KeyError:
            return "modified"
        if source.source_kind != rec.get("source_kind") or source.location.rstrip("/") != (rec.get("location") or "").rstrip("/"):
            return "modified"
    return "applied"


def follow_latest_datasets(cfg: AppConfig) -> set[str]:
    """The datasets an APPLIED follow-latest profile keeps on WRI's newest edition. Empty when no profile is applied,
    when it is as-of or pins a version, or when the pointer is missing a datum. A follow-latest entry has no location
    of its own, so a newer edition is still the profile the user chose. Only datasets the active profile actually
    resolved are returned: a skipped dataset is not following WRI through this setup."""
    active = _load(cfg)["active"]
    if active_state(cfg, active) != "applied" or active.get("as_of"):
        return set()
    name = active.get("name")
    if not name:
        return set()
    try:
        payload = get_payload(cfg, name)
    except ProfileRefused:
        return set()
    if payload.get("as_of"):
        return set()
    resolved = active.get("resolved") if isinstance(active.get("resolved"), dict) else {}
    return {key for key, entry in payload.get("datasets", {}).items()
            if entry.get("version") == "latest" and key in resolved}


def active_resolved(cfg: AppConfig) -> set[str]:
    """The dataset keys the active profile actually resolved and wrote (a skipped key is not among them)."""
    active = _load(cfg)["active"]
    if not isinstance(active, dict) or not isinstance(active.get("resolved"), dict):
        return set()
    return set(active["resolved"])


def run_profile(cfg: AppConfig) -> dict:
    """The profile fields a run records: name (None = none applied), state, as-of date."""
    active = _load(cfg)["active"]
    state = active_state(cfg, active)
    return {"name": active.get("name") if active else None, "state": state, "as_of": active.get("as_of") if active else None}
