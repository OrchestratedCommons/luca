# SPDX-License-Identifier: Apache-2.0

"""Shared zarr chunk store: paths, sidecar metadata, snapshots, outcomes and leases.

Split out of `zarr_store.py`, which re-exports these names."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import tempfile
import threading
import uuid
from datetime import date, datetime, timezone
from pathlib import Path

from app.config import AppConfig

logger = logging.getLogger(__name__)

GIB = 1024 ** 3

DEFAULT_MAX_GB = 50.0

DEFAULT_MIN_FREE_GB = 10.0

DEFAULT_SNAPSHOT_MAX_AGE_H = 24.0

# The outcome tokens a store read can produce (the read outcome). `hit` and `filled` are the normal paths; the
# others are the failure/refusal paths a caller (or test) can observe.
HIT = "hit"

FILLED = "filled"

ABSENT_RECORDED = "absent_recorded"

NOT_STORED_LOW_DISK = "not_stored_low_disk"

METADATA_MISMATCH_BYPASS = "metadata_mismatch_bypass"

# `pixel_area` is never auto-evicted (only deleted manually); alerts are evicted before the other layers.
ALERT_KEY = "int_dist"
_ALERT_KEY = ALERT_KEY

TIER2_KEYS = ("sbtn_area", "jrc_area", "tcl_drivers", "tcl_year")
_TIER2_KEYS = TIER2_KEYS

META_SUFFIX = ".meta.json"
_META_SUFFIX = META_SUFFIX

ABSENT_SUFFIX = ".absent"
_ABSENT_SUFFIX = ABSENT_SUFFIX

META_VERSION = 2
_META_VERSION = META_VERSION

outcome_lock = threading.Lock()
_outcome_lock = outcome_lock

outcomes: list[str] = []
_outcomes = outcomes

registered_cfgs: list[AppConfig] = []
_registered_cfgs = registered_cfgs

lease_lock = threading.Lock()
_lease_lock = lease_lock


def note_outcome(token: str) -> None:
    with outcome_lock:
        outcomes.append(token)


def recent_outcomes() -> list[str]:
    with outcome_lock:
        return list(outcomes)


def reset_outcomes() -> None:
    with outcome_lock:
        outcomes.clear()


def store_root(cfg: AppConfig) -> Path:
    """The shared-store root: `datasets.zarr_store.root`, defaulting to `<cache_dir>/.zarr-store`."""
    raw = getattr(cfg.datasets.zarr_store, "root", None) if getattr(cfg.datasets, "zarr_store", None) else None
    if not raw:
        return Path(cfg.datasets.cache_dir) / ".zarr-store"
    return Path(raw)


def store_identity(cfg: AppConfig, cfg_key: str) -> str:
    from app.core import cache_identity

    return cache_identity.source_identity(cfg, cfg_key)


_identity = store_identity


def store_path(cfg: AppConfig, cfg_key: str, identity: str) -> Path:
    return store_root(cfg) / cfg_key / identity


_store_dir = store_path


def meta_path(store_dir: Path) -> Path:
    return store_dir.parent / f"{store_dir.name}{META_SUFFIX}"


_meta_path = meta_path


def absent_dir(store_dir: Path) -> Path:
    return store_dir.parent / f"{store_dir.name}{ABSENT_SUFFIX}"


_absent_dir = absent_dir


def leases_dir(cfg: AppConfig) -> Path:
    return store_root(cfg) / ".leases"


_leases_dir = leases_dir


def is_metadata_key(key: str) -> bool:
    """Zarr metadata keys (never cached): v3 `zarr.json`, v2 `.zgroup`/`.zarray`/`.zattrs`/`.zmetadata`."""
    name = key.rsplit("/", 1)[-1]
    return name in ("zarr.json", ".zgroup", ".zarray", ".zattrs", ".zmetadata")


_is_metadata_key = is_metadata_key


# ── the snapshot an open ended on ──────────────────────────────────────────
# A window build must compare its bytes against the snapshot ITS OWN open ended on — after that open's
# revalidation and finalize — never against a sidecar read taken before the build. The open records it here.
opened_snapshot = threading.local()
_opened_snapshot = opened_snapshot


def reset_opened_snapshot() -> None:
    opened_snapshot.value = None


_reset_opened_snapshot = reset_opened_snapshot


def opened_snapshot_id() -> str | None:
    """The snapshot the MOST RECENT `open_dataset` in THIS thread ENDED ON (after its own revalidation and
    finalize), or None for a local source / when no open has happened. This is the value a build reports so the
    publish check measures a change AFTER the build's own open."""
    return getattr(opened_snapshot, "value", None)


def dir_size_complete(path: Path) -> tuple[int, bool]:
    """(bytes counted, complete) for one local copy.

    `complete` is False when any directory listing or any file `stat` failed: the walk still carries the bytes
    it did count, and the caller marks the entry not fully measured. A file that VANISHED between the listing
    and the `stat` (FileNotFoundError) is gone, not unread: it is not counted and it does not make the walk
    incomplete.
    """
    total = 0
    complete = True
    if not path.exists():
        return 0, True

    def _on_listing_error(_exc: OSError) -> None:
        nonlocal complete
        complete = False

    for dirpath, _dirs, files in os.walk(path, onerror=_on_listing_error):
        for name in files:
            try:
                total += (Path(dirpath) / name).stat().st_size
            except FileNotFoundError:
                continue
            except OSError:
                complete = False
                continue
    return total, complete


_dir_size_complete = dir_size_complete


def load_meta(store_dir: Path) -> dict:
    path = meta_path(store_dir)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return normalize_meta(data)
    except (OSError, ValueError):
        pass
    return normalize_meta({"version": META_VERSION})


_load_meta = load_meta


def normalize_meta(data: dict) -> dict:
    """Every sidecar read goes through here: the snapshot fields always exist and always have the right type."""
    data.setdefault("metadata", {})
    if not isinstance(data.get("metadata"), dict):
        data["metadata"] = {}
    absent = data.get("metadata_absent")
    data["metadata_absent"] = [str(k) for k in absent] if isinstance(absent, list) else []
    listings = data.get("listings")
    data["listings"] = listings if isinstance(listings, dict) else {}
    return data


_normalize_meta = normalize_meta


def write_meta(store_dir: Path, meta: dict) -> None:
    store_dir.parent.mkdir(parents=True, exist_ok=True)
    target = meta_path(store_dir)
    fd, tmp_name = tempfile.mkstemp(prefix=".zarr-meta-", suffix=".tmp", dir=store_dir.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(meta, handle, indent=2, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


_write_meta = write_meta


def mark_stale(store_dir: Path) -> None:
    """Record a failed clear as a PERSISTENT state: the store is bypassed and re-cleared on next open."""
    meta = load_meta(store_dir)
    meta["stale"] = True
    meta["metadata"] = {}
    meta["metadata_absent"] = []
    meta["snapshot_complete"] = False
    meta.pop("snapshot_id", None)
    meta["version"] = META_VERSION
    try:
        write_meta(store_dir, meta)
    except OSError:
        logger.warning("could not mark zarr store stale at %s", store_dir, exc_info=True)


_mark_stale = mark_stale


def iso_date(raw: object) -> str | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return date.fromisoformat(raw[:10]).isoformat()
    except ValueError:
        return None


_iso_date = iso_date


def derive_version_date(cfg: AppConfig, cfg_key: str, source) -> tuple[str | None, str]:
    """(version_date ISO, date_source) from the registry, then the upstream manifest; else (None, "unknown").

    The registry step is the ONE date rule (`versions.version_date`), which never falls back to `created_at` —
    a row with neither `updatetime` nor `copied_at` leaves the date to the snapshot entry below."""
    try:
        from app.core import upstream, versions

        row = versions.selected_version(cfg, cfg_key, source)
        if row:
            parsed = iso_date(versions.version_date(row).date)
            if parsed:
                return parsed, "registry"
        entry = upstream.find_entry(upstream.load_snapshot(cfg), upstream.entry_name(cfg, cfg_key))
        if entry:
            parsed = iso_date(entry.get("updatetime"))
            if parsed:
                return parsed, "upstream"
    except Exception:  # noqa: BLE001 - a missing registry/manifest leaves the date unknown, never guessed
        pass
    return None, "unknown"


_derive_version_date = derive_version_date


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


_pid_alive = pid_alive


def lease_hash(target: Path) -> str:
    return hashlib.sha1(str(target).encode("utf-8")).hexdigest()[:16]


_lease_hash = lease_hash


def lease_files(cfg: AppConfig) -> list[Path]:
    directory = leases_dir(cfg)
    try:
        return [p for p in directory.iterdir() if p.is_file()]
    except OSError:
        return []


_lease_files = lease_files


def is_in_use(cfg: AppConfig, target: Path) -> bool:
    """True when a LIVE process holds a lease on `target`; a lease left by a dead process does not count."""
    digest = lease_hash(target)
    for lease in lease_files(cfg):
        if not lease.name.startswith(f"lease-{digest}-"):
            continue
        parts = lease.name.split("-")
        try:
            pid = int(parts[2])
        except (IndexError, ValueError):
            continue
        if pid_alive(pid):
            return True
    return False


def acquire_lease(cfg: AppConfig, target: Path) -> Path:
    directory = leases_dir(cfg)
    directory.mkdir(parents=True, exist_ok=True)
    lease = directory / f"lease-{lease_hash(target)}-{os.getpid()}-{uuid.uuid4().hex[:8]}"
    lease.write_text(str(target), encoding="utf-8")
    with lease_lock:
        held_leases.append((cfg, lease))
    try:
        from app.core import s3meter

        meter = s3meter.active()
        if meter is not None:
            meter.zarr_leases.append(lease)
    except Exception:  # noqa: BLE001
        pass
    return lease


_acquire_lease = acquire_lease

held_leases: list[tuple[AppConfig, Path]] = []
_held_leases = held_leases


def release_leases() -> None:
    with lease_lock:
        held, held_leases[:] = list(held_leases), []
    for _cfg, lease in held:
        try:
            lease.unlink()
        except FileNotFoundError:
            pass


def register_cfg(cfg: AppConfig) -> None:
    try:
        from app.core import s3meter

        meter = s3meter.active()
        if meter is not None:
            meter.zarr_cfgs.append(cfg)
            return
    except Exception:  # noqa: BLE001
        pass
    with lease_lock:
        if not any(c is cfg for c in registered_cfgs):
            registered_cfgs.append(cfg)


_register_cfg = register_cfg


def compute_snapshot_id(meta: dict) -> str:
    """A hash of the recorded metadata digests AND the keys recorded absent (absence is a metadata fact)."""
    payload = {
        "metadata": sorted((meta.get("metadata") or {}).items()),
        "absent": sorted(meta.get("metadata_absent") or []),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[:32]


_compute_snapshot_id = compute_snapshot_id


def meta_is_current(meta: dict, max_age_h: float) -> bool:
    """CURRENT = complete, not stale, and `validated_at` younger than `max_age_h` hours."""
    if not meta or meta.get("stale"):
        return False
    if not meta.get("snapshot_complete") or not meta.get("snapshot_id"):
        return False
    validated = meta.get("validated_at")
    if not isinstance(validated, str) or not validated:
        return False
    try:
        when = datetime.fromisoformat(validated)
    except ValueError:
        return False
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    age_h = (datetime.now(timezone.utc) - when).total_seconds() / 3600.0
    return age_h < float(max_age_h)


_snapshot_is_current = meta_is_current


def snapshot_max_age_h(cfg: AppConfig) -> float:
    raw = getattr(cfg.datasets.zarr_store, "snapshot_max_age_h", DEFAULT_SNAPSHOT_MAX_AGE_H)
    return float(raw) if raw is not None else DEFAULT_SNAPSHOT_MAX_AGE_H


_snapshot_max_age_h = snapshot_max_age_h


def snapshot_status(cfg: AppConfig, cfg_key: str) -> dict | None:
    """The sidecar of the CURRENT identity's store for `cfg_key`, or None when there is no store."""
    store_dir = store_path(cfg, cfg_key, store_identity(cfg, cfg_key))
    if not meta_path(store_dir).exists():
        return None
    return load_meta(store_dir)


def snapshot_id(cfg: AppConfig, cfg_key: str) -> str | None:
    """The snapshot a window read from this store NOW was built from; None when the store has no snapshot."""
    meta = snapshot_status(cfg, cfg_key)
    if not meta or not meta.get("snapshot_complete"):
        return None
    value = meta.get("snapshot_id")
    return value if isinstance(value, str) and value else None


def first_snapshot_id(cfg: AppConfig, cfg_key: str) -> str | None:
    """The identity's FIRST recorded snapshot: what a window built before this change counts as built from."""
    meta = snapshot_status(cfg, cfg_key)
    value = (meta or {}).get("first_snapshot_id")
    return value if isinstance(value, str) and value else None


def snapshot_is_current(cfg: AppConfig, cfg_key: str) -> bool:
    """True when a LOCAL-FIRST open of this store would serve metadata and listings from disk."""
    return meta_is_current(snapshot_status(cfg, cfg_key) or {}, snapshot_max_age_h(cfg))
