# SPDX-License-Identifier: Apache-2.0

"""The ONE read-through local zarr chunk store shared by every list.

For any given dated version of a zarr there is ONE local directory, keyed by (dataset cfg_key, source
identity); every list processed on that version reads from and adds to it. A chunk read is served from the
directory when present (a `hit`), else fetched from S3 and stored atomically (a `filled`). Chunks absent at
the source are recorded so a re-read is not billed. Zarr metadata is ALWAYS read from the source and compared
with the store's recorded copy; a mismatch (a store rewritten in place) invalidates the local chunks and
bypasses the store loudly rather than serving stale bytes (no metrics or exports from stale data).

The store keeps a SNAPSHOT and has two open modes:

- The sidecar keeps, per (cfg_key, identity), the metadata BYTES the open read, the LISTING answers it needed,
  the absence markers, `validated_at`, and `snapshot_id` — a hash of the recorded metadata digests and absent
  keys. A snapshot is CURRENT when it is complete, its store is not stale, and `validated_at` is younger than
  `datasets.zarr_store.snapshot_max_age_h`.
- REVALIDATE (`local_first=False`, the default: processing and an explicit refresh) reads metadata from the
  source on every open.
- LOCAL-FIRST (`local_first=True`, the map path only) serves metadata, listings and sizes from a CURRENT
  snapshot and makes no S3 request for them; a chunk missing locally (and not recorded absent) is fetched from
  S3 and stored. A local-first open with no current snapshot revalidates first, exactly as REVALIDATE does.

The store is a thin `zarr.storage.WrapperStore` around the source store, backed by a `zarr.storage.LocalStore`
whose `set` already writes a `.partial` temp file and renames it into place — the atomicity this requires.
Nothing here changes a value a job reads: on any failure (a torn write, low disk, a metadata mismatch) the
source bytes are returned unchanged.

Public surface: `open_dataset`, `inventory`, `delete`, `enforce`; plus `snapshot_id` / `first_snapshot_id` /
`snapshot_is_current` / `snapshot_status` for binding a window to the snapshot it was built from.

Paths, sidecar metadata, snapshots and leases live in `zarr_store_meta.py`; the inventory and deletion
functions live in `zarr_store_inventory.py`. Both are re-exported here.
"""

from __future__ import annotations

import hashlib
import logging
import shutil
import threading
from datetime import datetime, timezone
from pathlib import Path

import xarray as xr
from zarr.storage import FsspecStore, LocalStore, WrapperStore

from app.config import AppConfig
from app.core.zarr_store_inventory import (  # noqa: F401  (re-exported)
    _edition_entries,
    _edition_version_id,
    _registry_rows,
    _shared_entries,
    _under_browse_root,
    _under_download_root,
    delete,
    inventory,
)
from app.core.zarr_store_meta import (  # noqa: F401  (re-exported)
    ABSENT_RECORDED,
    ABSENT_SUFFIX,
    ALERT_KEY,
    DEFAULT_MAX_GB,
    DEFAULT_MIN_FREE_GB,
    DEFAULT_SNAPSHOT_MAX_AGE_H,
    FILLED,
    GIB,
    HIT,
    META_SUFFIX,
    META_VERSION,
    METADATA_MISMATCH_BYPASS,
    NOT_STORED_LOW_DISK,
    TIER2_KEYS,
    absent_dir,
    acquire_lease,
    compute_snapshot_id,
    derive_version_date,
    dir_size_complete,
    first_snapshot_id,
    held_leases,
    is_in_use,
    is_metadata_key,
    iso_date,
    lease_files,
    lease_hash,
    lease_lock,
    leases_dir,
    load_meta,
    mark_stale,
    meta_is_current,
    meta_path,
    normalize_meta,
    note_outcome,
    opened_snapshot,
    opened_snapshot_id,
    outcome_lock,
    outcomes,
    pid_alive,
    recent_outcomes,
    register_cfg,
    registered_cfgs,
    release_leases,
    reset_opened_snapshot,
    reset_outcomes,
    snapshot_id,
    snapshot_is_current,
    snapshot_max_age_h,
    snapshot_status,
    store_identity,
    store_path,
    store_root,
    write_meta,
)

logger = logging.getLogger(__name__)

_acquire_lease = acquire_lease  # the name tests and older callers use


def on_metering_exit(meter=None) -> None:
    """The metering-block exit hook: release THIS block's leases, then run one eviction pass per config it saw."""
    if meter is not None:
        leases, meter.zarr_leases = list(getattr(meter, "zarr_leases", [])), []
        for lease in leases:
            try:
                lease.unlink()
            except FileNotFoundError:
                pass
        cfgs, meter.zarr_cfgs = list(getattr(meter, "zarr_cfgs", [])), []
    else:
        release_leases()
        with lease_lock:
            cfgs, registered_cfgs[:] = list(registered_cfgs), []
    seen: set[str] = set()
    for cfg in cfgs:
        key = str(store_root(cfg))
        if key in seen:
            continue
        seen.add(key)
        try:
            enforce(cfg)
        except Exception:  # noqa: BLE001 - a failed pass never fails the finished job
            logger.warning("zarr_store eviction pass failed for %s", key, exc_info=True)


# ── the read-through wrapper ────────────────────────────────────────────────────────────────────────────────

def _low_disk(store_dir: Path, incoming: int, min_free_gb: float) -> bool:
    probe = store_dir if store_dir.exists() else store_dir.parent
    try:
        free = shutil.disk_usage(str(probe if probe.exists() else Path.cwd())).free
    except OSError:
        return False
    return (free - int(incoming)) < (float(min_free_gb) * GIB)


def has_free_space(cfg: AppConfig) -> bool:
    """True when the store's filesystem is at or above `min_free_gb` — the pre-build's own guard."""
    raw = getattr(cfg.datasets.zarr_store, "min_free_gb", DEFAULT_MIN_FREE_GB)
    min_free_gb = float(raw) if raw is not None else DEFAULT_MIN_FREE_GB
    probe = store_root(cfg)
    if not probe.exists():
        probe = probe.parent
    try:
        free = shutil.disk_usage(str(probe if probe.exists() else Path.cwd())).free
    except OSError:
        return True
    return free >= (min_free_gb * GIB)


class _OpenState:
    """The fallback/revalidation state of ONE open, SHARED by the wrapper and every clone zarr makes.

    `with_read_only` -> `_with_store` opens a clone that does the reads, so a fallback the clone takes (a
    metadata key the snapshot lacks, or a mismatch that invalidates the store) must be visible to `finalize`
    on the ORIGINAL wrapper; a per-instance bool copied by value is not.
    """

    __slots__ = ("local_ok",)

    def __init__(self, local_ok: bool) -> None:
        self.local_ok = local_ok


class _CachingStore(WrapperStore):
    """Read-through cache over `source`, backed by `store_dir` (one per dataset + source identity).

    `local_first` selects the map path's LOCAL-FIRST open: when the recorded snapshot is CURRENT, metadata
    bytes, listings and sizes are served from disk and no S3 request is made for them.
    """

    def __init__(self, store, store_dir: Path, *, cfg: AppConfig, cfg_key: str, identity: str,
                 local_first: bool = False) -> None:
        super().__init__(store)
        self._store_dir = Path(store_dir)
        self._cfg = cfg
        self._cfg_key = cfg_key
        self._identity = identity
        self._local = LocalStore(str(self._store_dir))
        self._meta = load_meta(self._store_dir)
        self._bypass = False
        self._meta_dirty = False
        self._lock = threading.Lock()
        self._min_free_gb = float(getattr(cfg.datasets.zarr_store, "min_free_gb", DEFAULT_MIN_FREE_GB))
        raw_age = getattr(cfg.datasets.zarr_store, "snapshot_max_age_h", DEFAULT_SNAPSHOT_MAX_AGE_H)
        self._snapshot_max_age_h = float(raw_age) if raw_age is not None else DEFAULT_SNAPSHOT_MAX_AGE_H
        if self._meta.get("stale"):
            # A clear failed on an earlier open: bypass the store and RETRY the clear before reading anything.
            # Only a clear that fully succeeds removes the flag and lets the store fill again.
            self._bypass = True
            if self._try_clear_local():
                self._meta.pop("stale", None)
                self._meta["metadata"] = {}
                self._meta["metadata_absent"] = []
                self._bypass = False
            self._meta_dirty = True
            self._persist_meta()
        self._local_first = bool(local_first)
        # The snapshot is only trustworthy when it was CURRENT at open time; once a metadata key has to be
        # fetched from the source the rest of this open revalidates too (the snapshot is extended and
        # re-stamped at finalize).
        # The fallback state lives in ONE shared holder: zarr's read-only wrapping opens a clone that does the
        # reads, so a fallback the clone takes must reach `finalize` on the ORIGINAL wrapper.
        self._open_state = _OpenState(
            self._local_first and meta_is_current(self._meta, self._snapshot_max_age_h)
        )

    def _with_store(self, store):  # preserve our fields through zarr's read-only wrapping
        clone = type(self)(store, self._store_dir, cfg=self._cfg, cfg_key=self._cfg_key,
                           identity=self._identity, local_first=self._local_first)
        clone._meta = self._meta
        clone._bypass = self._bypass
        clone._local = self._local
        clone._open_state = self._open_state
        return clone

    def _snapshot_id(self) -> str:
        return compute_snapshot_id(self._meta)

    def opened_snapshot_id(self) -> str | None:
        """The snapshot THIS open ended on, after its own revalidation and finalize."""
        value = self._meta.get("snapshot_id")
        return value if isinstance(value, str) and value else None

    # ── metadata: source in revalidate mode, the CURRENT snapshot in local-first mode ──
    async def _metadata_get(self, key, prototype, byte_range):
        if self._open_state.local_ok:
            if key in self._meta.get("metadata_absent", []):
                return None
            if key in self._meta.get("metadata", {}):
                local = await self._local.get(key, prototype, byte_range)
                if local is not None:
                    return local
            # A key the snapshot does not hold: this open revalidates from here on (and the snapshot is
            # re-stamped at finalize), so a source that gained a metadata key is never served from the old one.
            self._open_state.local_ok = False
        buf = await self._store.get(key, prototype, byte_range)
        if buf is None:
            if key in self._meta.get("metadata", {}):
                # A key the snapshot records is GONE at the source: the store is out of date.
                self._note(METADATA_MISMATCH_BYPASS)
                logger.warning(
                    "zarr store metadata mismatch at %s for %r: bypassing the store, source bytes only",
                    self._store_dir,
                    key,
                )
                self._invalidate_local()
            if not self._meta.get("stale"):
                self._record_metadata_absent(key)
                self._meta_dirty = True
            return None
        digest = hashlib.sha256(buf.to_bytes()).hexdigest()
        recorded = self._meta.get("metadata", {}).get(key)
        absent_recorded = key in self._meta.get("metadata_absent", [])
        if (recorded is not None and recorded != digest) or absent_recorded:
            self._note(METADATA_MISMATCH_BYPASS)
            logger.warning(
                "zarr store metadata mismatch at %s for %r: bypassing the store, source bytes only",
                self._store_dir,
                key,
            )
            self._invalidate_local()
        if self._meta.get("stale"):
            # A failed clear is a PERSISTENT state. The sidecar must never take the new digests; the store
            # stays bypassed and the clear is retried on the next open.
            self._meta_dirty = True
            return buf
        self._meta.setdefault("metadata", {})[key] = digest
        self._meta["metadata_absent"] = [k for k in self._meta.get("metadata_absent", []) if k != key]
        self._meta_dirty = True
        await self._store_metadata_local(key, buf)
        return buf

    def _record_metadata_absent(self, key: str) -> None:
        absent = self._meta.setdefault("metadata_absent", [])
        if key not in absent:
            absent.append(key)

    async def _store_metadata_local(self, key: str, buf) -> None:
        """Keep the metadata BYTES with the chunks, so a later local-first open needs no source read."""
        try:
            await self._local.set(key, buf)
        except Exception:  # noqa: BLE001 - a failed metadata write only costs a later source read
            logger.warning("could not store zarr metadata %r at %s", key, self._store_dir, exc_info=True)

    def _try_clear_local(self) -> bool:
        """Clear the on-disk chunks AND the absent markers together. True only on a FULL clear.

        The absent markers are part of the same local state: clearing the chunks without them leaves a chunk
        that was absent recorded as absent after the source is rewritten, so get() returns None and zarr serves
        the fill value instead of the source bytes. A partial clear is a failure: the caller records the
        store stale and retries.
        """
        for target in (self._store_dir, absent_dir(self._store_dir)):
            try:
                shutil.rmtree(target)
            except FileNotFoundError:
                pass
            except OSError:
                logger.warning("could not clear local zarr state at %s", target, exc_info=True)
                self._local = LocalStore(str(self._store_dir))
                return False
        self._local = LocalStore(str(self._store_dir))
        return True

    def _persist_meta(self) -> None:
        try:
            write_meta(self._store_dir, self._meta)
        except OSError:
            logger.warning("could not persist zarr store meta at %s", self._store_dir, exc_info=True)
        self._meta_dirty = False

    def _invalidate_local(self) -> None:
        """A metadata mismatch invalidates the local chunks. A clear that fails is recorded as `stale`."""
        with self._lock:
            self._bypass = True
            self._open_state.local_ok = False
            if self._try_clear_local():
                self._meta.pop("stale", None)
            else:
                self._meta["stale"] = True
            # The recorded digests describe chunks that no longer exist; drop them either way so the source's
            # current metadata is recorded afresh and a failed clear never carries the NEW digests.
            self._meta["metadata"] = {}
            self._meta["metadata_absent"] = []
            self._meta["listings"] = {}
            self._meta["snapshot_complete"] = False
            self._meta_dirty = True
            self._persist_meta()

    def _note(self, token: str) -> None:
        note_outcome(token)

    def _record_cache_hit(self, buf) -> None:
        from app.core import s3meter

        try:
            s3meter.record_cache_hit(self._cfg_key, len(buf))
        except Exception:  # noqa: BLE001 - measurement never fails the read it observes
            pass

    def _record_absent(self, key: str) -> None:
        marker = absent_dir(self._store_dir) / hashlib.sha1(key.encode("utf-8")).hexdigest()
        try:
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text(key, encoding="utf-8")
        except OSError:
            pass

    def _is_recorded_absent(self, key: str) -> bool:
        marker = absent_dir(self._store_dir) / hashlib.sha1(key.encode("utf-8")).hexdigest()
        return marker.exists()

    async def _fill(self, key, prototype, byte_range):
        buf = await self._store.get(key, prototype, byte_range)
        if buf is None:
            self._record_absent(key)
            self._note(ABSENT_RECORDED)
            return None
        if _low_disk(self._store_dir, len(buf), self._min_free_gb):
            self._note(NOT_STORED_LOW_DISK)
            return buf
        try:
            await self._local.set(key, buf)
            self._note(FILLED)
        except Exception:  # noqa: BLE001 - a failed store still returns the source bytes unchanged
            logger.warning("could not store chunk %r at %s", key, self._store_dir, exc_info=True)
        return buf

    async def get(self, key: str, prototype, byte_range=None):
        if is_metadata_key(key):
            return await self._metadata_get(key, prototype, byte_range)
        if byte_range is not None or self._bypass:
            return await self._store.get(key, prototype, byte_range)
        local = await self._local.get(key, prototype, byte_range)
        if local is not None:
            self._note(HIT)
            self._record_cache_hit(local)
            return local
        if self._is_recorded_absent(key):
            self._note(ABSENT_RECORDED)
            return None
        return await self._fill(key, prototype, byte_range)

    async def get_partial_values(self, prototype, key_ranges):
        return await self._store.get_partial_values(prototype, key_ranges)

    async def exists(self, key: str) -> bool:
        if is_metadata_key(key):
            if self._open_state.local_ok:
                if key in self._meta.get("metadata_absent", []):
                    return False
                if key in self._meta.get("metadata", {}):
                    return await self._local.exists(key)
            return await self._store.exists(key)
        if self._bypass:
            return await self._store.exists(key)
        if await self._local.exists(key):
            return True
        if self._is_recorded_absent(key):
            return False
        present = await self._store.exists(key)
        if not present and not is_metadata_key(key):
            self._record_absent(key)
            self._note(ABSENT_RECORDED)
        return present

    def list(self):
        return self._store.list()

    def list_dir(self, prefix: str):
        """The listing answers the open needed are part of the snapshot: a CURRENT snapshot replays them."""
        if self._open_state.local_ok:
            recorded = self._meta.get("listings", {}).get(prefix)
            if isinstance(recorded, list):
                return _replay_names(recorded)
        return self._list_dir_recorded(prefix)

    async def _list_dir_recorded(self, prefix: str):
        names = [name async for name in self._store.list_dir(prefix)]
        if not self._meta.get("stale"):
            self._meta.setdefault("listings", {})[prefix] = list(names)
            self._meta_dirty = True
        for name in names:
            yield name

    def list_prefix(self, prefix: str):
        return self._store.list_prefix(prefix)

    async def getsize(self, key: str) -> int:
        if self._open_state.local_ok and not is_metadata_key(key):
            try:
                return await self._local.getsize(key)
            except Exception:  # noqa: BLE001 - not stored locally: the source's size is the answer
                pass
        return await self._store.getsize(key)

    # ── lifecycle ──
    def finalize(self) -> None:
        """Persist the store's dates and, unless this open was served whole from a CURRENT snapshot, the
        snapshot: `validated_at`, `snapshot_id` (a hash of the metadata digests and absent keys) and
        `snapshot_complete`. `first_snapshot_id` is recorded ONCE, never rewritten (cache_identity's rule)."""
        source = None
        try:
            from app.core import sourceconfig

            source = sourceconfig.effective_source(self._cfg, self._cfg_key)
        except Exception:  # noqa: BLE001
            source = None
        version_date, date_source = (None, "unknown")
        if source is not None:
            version_date, date_source = derive_version_date(self._cfg, self._cfg_key, source)
        if not self._meta.get("first_cached"):
            self._meta["first_cached"] = datetime.now(timezone.utc).isoformat()
        if version_date is None:
            self._meta["date_source"] = "first_cached"
        else:
            self._meta["version_date"] = version_date
            self._meta["date_source"] = date_source
        self._meta["version"] = META_VERSION
        self._meta["dataset"] = self._cfg_key
        self._meta["identity"] = self._identity
        if self._local_first and self._open_state.local_ok and not self._meta.get("stale"):
            # Served whole from the CURRENT snapshot: nothing about it was revalidated, so nothing about it
            # changes (the snapshot keeps its own `validated_at` and `snapshot_id`).
            if self._meta_dirty:
                self._persist_meta()
            return
        if self._meta.get("stale"):
            self._meta["snapshot_complete"] = False
            self._meta["snapshot_id"] = self._snapshot_id()
            self._meta_dirty = True
            self._persist_meta()
            return
        self._meta["validated_at"] = datetime.now(timezone.utc).isoformat()
        self._meta["snapshot_id"] = self._snapshot_id()
        self._meta["snapshot_complete"] = True
        if not self._meta.get("first_snapshot_id"):
            self._meta["first_snapshot_id"] = self._meta["snapshot_id"]
        self._meta_dirty = True
        self._persist_meta()


async def _replay_names(names) -> None:  # pragma: no cover - trivial replay, exercised by the local-first tests
    for name in names:
        yield name


# ── opening ─────────────────────────────────────────────────────────────────────────────────────────────────

def _is_remote(uri: str) -> bool:
    return "://" in uri


def open_dataset(cfg: AppConfig, cfg_key: str, *, source=None, local_first: bool = False) -> xr.Dataset:
    """THE opener: every S3-sourced zarr open a job makes goes through here.

    A remote source is wrapped in the shared read-through store; a LOCAL source (a full download copy or a
    manual edition) is opened directly, uncached (caching a local file in a second local file buys nothing).

    `local_first=True` is the MAP path's mode (the /grid on-demand build, the tier precompute and the
    post-commit pre-build): with a CURRENT snapshot it serves metadata, listings and sizes from disk and makes
    no S3 request for them. The default (REVALIDATE) is what processing and `hydrate.rehydrate_window` use.
    """
    from app.core import s3meter, sourceconfig

    reset_opened_snapshot()
    uri, kwargs, _credential_origin, src = sourceconfig.open_zarr_call_args(cfg, cfg_key, source=source)
    if not _is_remote(uri):
        # A LOCAL source (a download copy or a manual edition) is read directly, uncached; it still holds the
        # SAME lifecycle lease as a shared store, so delete/eviction refuse an edition a running job opened.
        register_cfg(cfg)
        if s3meter.active() is not None:
            acquire_lease(cfg, Path(uri))
        return xr.open_zarr(uri, **kwargs)

    storage_options = kwargs.get("storage_options") or {}
    metered = s3meter.metered_open_kwargs({"storage_options": storage_options})
    source_store = FsspecStore.from_url(uri, storage_options=metered.get("storage_options") or {})

    identity = store_identity(cfg, cfg_key)
    store_dir = store_path(cfg, cfg_key, identity)
    wrapper = _CachingStore(source_store, store_dir, cfg=cfg, cfg_key=cfg_key, identity=identity,
                            local_first=local_first)
    ds = xr.open_zarr(wrapper, consolidated=False)
    wrapper.finalize()
    # The snapshot THIS open ended on — recorded after the open's own revalidation and finalize, so a build
    # whose open moved the store to a new snapshot publishes against the new one (and a change AFTER it refuses).
    opened_snapshot.value = wrapper.opened_snapshot_id()
    register_cfg(cfg)
    if s3meter.active() is not None:
        acquire_lease(cfg, store_dir)
    return ds


# ── eviction ─────────────────────────────────────────────────────────────────────────────────────────────────

def _overlay_path(cfg: AppConfig) -> Path | None:
    resolved = getattr(cfg, "_load_resolved_paths", None) or {}
    raw = resolved.get("overlay_path") or getattr(cfg.runtime, "overlay_path", None)
    return Path(raw) if raw else None


def max_gb(cfg: AppConfig) -> float:
    """The live cap: the runtime overlay's `datasets.zarr_store.max_gb` first, then config, then the 50 GB default."""
    path = _overlay_path(cfg)
    if path is not None:
        try:
            from app import runtime_settings

            value = runtime_settings.overlay_zarr_max_gb(path)
            if value is not None:
                return float(value)
        except Exception:  # noqa: BLE001 - an unreadable overlay falls back to config
            pass
    raw = getattr(cfg.datasets.zarr_store, "max_gb", DEFAULT_MAX_GB)
    return float(raw if raw is not None else DEFAULT_MAX_GB)


def _effective_date(entry: dict) -> tuple[str, int]:
    """(date, rank) for the oldest-first order. A store with NO version_date falls back to first_cached; a store
    with neither sorts as OLDEST (rank 0, date ""), so undated stores have predictable eviction priority."""
    version_date = entry.get("version_date")
    if version_date:
        return str(version_date), 2
    first_cached = iso_date(entry.get("first_cached"))
    if first_cached:
        return first_cached, 1
    return "", 0


def _evictable(entry: dict) -> bool:
    cfg_key = entry["dataset"]
    if entry.get("in_use"):
        return False
    if cfg_key == "pixel_area":
        return False
    if entry["kind"] != "shared":
        return False
    if entry.get("current") and cfg_key != ALERT_KEY:
        return False  # a current non-alert store is never evicted
    return True


def enforce(cfg: AppConfig) -> None:
    """One eviction pass: delete whole shared stores, oldest first, in two tiers, until the cap is met."""
    cap = max_gb(cfg) * GIB
    shared = _shared_entries(cfg)
    total = sum(e["size_bytes"] for e in shared)
    if total <= cap:
        return

    tier1 = [e for e in shared if e["dataset"] == ALERT_KEY and _evictable(e)]
    tier2 = [e for e in shared if e["dataset"] in TIER2_KEYS and _evictable(e)]
    for tier in (tier1, tier2):
        for entry in sorted(tier, key=_effective_date):
            if total <= cap:
                break
            path = Path(entry["path"])
            try:
                shutil.rmtree(path)
                meta_path(path).unlink(missing_ok=True)
                shutil.rmtree(absent_dir(path), ignore_errors=True)
            except OSError:
                logger.warning("eviction could not remove %s", path, exc_info=True)
                continue
            total -= int(entry["size_bytes"])

    if total > cap:
        logger.warning(
            "zarr store is over its %.1f GB cap: %.1f GB remains after eviction and no eligible store is left "
            "to delete (in use, current non-alert, pixel_area, download and manual stores are never auto-evicted)",
            cap / GIB,
            total / GIB,
        )
