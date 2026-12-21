# SPDX-License-Identifier: Apache-2.0

"""Hydrated-window cache: build, publish, and look up per-window zarr stores.

A window is the clipped slice of a dataset for one geometry. Each window lives in its own directory, with versioned
stores behind a CURRENT pointer. A manifest records the entries, and file locks plus an atomic publish keep concurrent
builders from corrupting each other. A window is served only for the source and store snapshot it was built from.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import stat
import tempfile
from collections.abc import Callable
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

import xarray as xr
from shapely.geometry import box

from app.config import AppConfig
from app.core import cache_identity, engine, secretstore, sourceconfig
from app.core.datasets import _DATASET_KEYS, RENDER_LAYER_DEFS, dataset_keys

logger = logging.getLogger(__name__)

try:
    import fcntl
except ImportError:  # pragma: no cover - linux/posix in CI
    fcntl = None

MANIFEST_NAME = "manifest.json"
MANIFEST_VERSION = 1
CURRENT_POINTER_NAME = "CURRENT"
LEASES_DIR_NAME = ".leases"
_PUBLISH_SENTINEL_NAME = ".atomic-publish-complete"


def cache_root(cfg: AppConfig) -> Path:
    return Path(cfg.datasets.cache_dir)


def _bbox_hash(bbox: tuple[float, float, float, float]) -> str:
    canon = "|".join(f"{c:.6f}" for c in bbox)
    return hashlib.sha1(canon.encode("utf-8")).hexdigest()[:16]


def _geom_hash(geom) -> str:
    return hashlib.sha1(geom.wkb).hexdigest()[:16]


def _window_hash(geom) -> str:
    bbox = tuple(geom.bounds)
    token = f"{_bbox_hash(bbox)}|{_geom_hash(geom)}"
    return hashlib.sha1(token.encode("utf-8")).hexdigest()[:16]


def window_key_for_geom(geom) -> str:
    """Public, cross-module-safe accessor for the canonical hydrated-window key."""
    return _window_hash(geom)


def cache_key(cfg: AppConfig, ds_key: str, geom) -> Path:
    # Legacy flat cache path (before versioned window directories).
    return cache_root(cfg) / ds_key / f"{window_key_for_geom(geom)}.zarr"


def _legacy_flat_store(cfg: AppConfig, ds_key: str, geom) -> Path:
    return cache_key(cfg, ds_key, geom)


def _window_dir(cfg: AppConfig, ds_key: str, geom) -> Path:
    # Versioned window dir (distinct from the legacy *.zarr path).
    # Keyed by the SOURCE too: a dataset reading anything but its baseline source gets its own key space
    # (`<window>--<identity>`), so a window hydrated from another version is never served (see cache_identity).
    suffix = cache_identity.key_suffix(cfg, ds_key)
    name = _window_hash(geom) if suffix is None else f"{_window_hash(geom)}{cache_identity.WINDOW_SEP}{suffix}"
    return cache_root(cfg) / ds_key / name


def _manifest_path(cfg: AppConfig) -> Path:
    return cache_root(cfg) / MANIFEST_NAME


def _manifest_lock_path(cfg: AppConfig) -> Path:
    return cache_root(cfg) / f".{MANIFEST_NAME}.lock"


def _publish_lock_path(final: Path) -> Path:
    # Kept for legacy callers.
    return final.parent / f".{final.stem}.publish.lock"


def _publish_lock_path_for_window(window_dir: Path) -> Path:
    return window_dir.parent / f".{window_dir.name}.publish.lock"


def _fsync_dir(path: Path) -> None:
    flags = os.O_RDONLY
    if hasattr(os, "O_DIRECTORY"):
        flags |= os.O_DIRECTORY
    fd = os.open(str(path), flags)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _atomic_publish_store(
    final: Path,
    staged: Path,
    *,
    lock_path: Path,
    content_fingerprint: str,
) -> bool:
    """Atomically publish `staged` -> `final` under an exclusive lock.

    Returns True when this call publishes, False when a fingerprint-matched publish
    already exists. Raises RuntimeError for foreign/unmanaged or conflicting content.

    Durability notes:
    - sentinel file is fsync'd before publish,
    - staged directory is fsync'd before publish,
    - parent directory is fsync'd around the rename.
    """
    final.parent.mkdir(parents=True, exist_ok=True)
    with _file_lock(lock_path):
        if final.exists():
            sentinel = final / _PUBLISH_SENTINEL_NAME
            if not sentinel.exists():
                raise RuntimeError(
                    f"refusing to publish over unmanaged content at {final}: "
                    f"missing {_PUBLISH_SENTINEL_NAME!r}"
                )
            recorded = sentinel.read_text(encoding="utf-8").strip()
            if recorded != content_fingerprint:
                raise RuntimeError(
                    f"content conflict at {final}: published fingerprint {recorded!r} "
                    f"!= expected {content_fingerprint!r}"
                )
            return False

        sentinel = staged / _PUBLISH_SENTINEL_NAME
        try:
            with open(sentinel, "w", encoding="utf-8") as handle:
                handle.write(content_fingerprint)
                handle.flush()
                os.fsync(handle.fileno())
            _fsync_dir(staged)
            _fsync_dir(final.parent)
            os.replace(staged, final)
            _fsync_dir(final.parent)
        except OSError as exc:
            raise RuntimeError(f"atomic publish durability fsync/rename failed: {exc}") from exc
        return True


def _cfg_key_for_ds(ds_key: str) -> str:
    for cfg_key, mapped_ds_key in dataset_keys(ef=True).items():
        if mapped_ds_key == ds_key:
            return cfg_key
    raise KeyError(f"Unknown dataset key: {ds_key}")


# The four render layers /grid resolves, in the one order datasets.RENDER_LAYER_DEFS declares.
RENDER_LAYER_DS_KEYS: tuple[str, ...] = tuple(ds_key for _lid, _lbl, ds_key, _hue in RENDER_LAYER_DEFS)


@contextmanager
def _file_lock(lock_path: Path):
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_path, "a+", encoding="utf-8") as handle:
        if fcntl is None:  # pragma: no cover - non-posix fallback
            raise RuntimeError("Real file-locking (fcntl.flock) is required on this platform")
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _load_manifest_unlocked(cfg: AppConfig) -> dict:
    p = _manifest_path(cfg)
    if not p.exists():
        return {"version": MANIFEST_VERSION, "entries": []}
    return json.loads(p.read_text(encoding="utf-8"))


def load_manifest(cfg: AppConfig) -> dict:
    return _load_manifest_unlocked(cfg)


def _save_manifest_unlocked(cfg: AppConfig, manifest: dict) -> None:
    root = cache_root(cfg)
    root.mkdir(parents=True, exist_ok=True)
    target = _manifest_path(cfg)
    fd, tmp_name = tempfile.mkstemp(prefix=".manifest-", suffix=".tmp", dir=root)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as tmp_file:
            json.dump(manifest, tmp_file, indent=2)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def save_manifest(cfg: AppConfig, manifest: dict) -> None:
    with _file_lock(_manifest_lock_path(cfg)):
        _save_manifest_unlocked(cfg, manifest)


def _open_layer_store(cfg: AppConfig, ds_key: str, *, local_first: bool = False,
                      snapshot_out: list | None = None) -> xr.Dataset:
    from app.core import s3meter, zarr_store

    cfg_key = _cfg_key_for_ds(ds_key)
    _uri, _kwargs, _credential_origin, source = sourceconfig.open_zarr_call_args(cfg, cfg_key)
    try:
        # a metered precompute / hydrate counts this store's requests; an open outside any meter (an on-demand
        # window, an extent check) is its own non-list meter, phase `hydrate` (it joins an outer meter)
        with s3meter.non_list_read(cfg, "hydrate", cfg_key):
            ds = zarr_store.open_dataset(cfg, cfg_key, local_first=local_first)
        if snapshot_out is not None:
            # The snapshot this open ENDED ON, captured by the open itself after its own revalidation and
            # finalize. The window build reports it so the publish check measures a change AFTER this open.
            snapshot_out.append(zarr_store.opened_snapshot_id())
    except Exception as exc:  # noqa: BLE001
        # The on-demand hydrate/precompute read opens the SAME S3 store with the SAME cached
        # credential-manager key, so an AWS credential error must drop that cache here too, or a rotated key keeps
        # being served for the whole success TTL.
        secretstore.invalidate_credential_cache_on_auth_error(exc)
        sourceconfig.maybe_raise_requester_pays_refusal(exc, source)
        raise
    from app.core.datasets import _assert_nonempty_source

    _assert_nonempty_source(ds, ds_key, _uri)
    return ds


def current_dataset_version(cfg: AppConfig) -> str:
    return cfg.datasets.version_id


def _current_pointer_path(window_dir: Path) -> Path:
    return window_dir / CURRENT_POINTER_NAME


def _read_current_pointer(window_dir: Path) -> dict | None:
    p = _current_pointer_path(window_dir)
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError, OSError):
        return None
    if not isinstance(raw, dict):
        return None
    version = raw.get("version")
    if not isinstance(version, str) or not version:
        return None
    return raw


def _write_current_pointer(window_dir: Path, token: str, version_id: str, snapshot_id: str | None = None) -> None:
    rec = {"version": token, "dataset_version": version_id}
    if snapshot_id:
        rec["snapshot_id"] = snapshot_id
    fd, tmp_name = tempfile.mkstemp(prefix=".CURRENT-", suffix=".tmp", dir=window_dir)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as tmp_file:
            json.dump(rec, tmp_file)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_name, _current_pointer_path(window_dir))
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def _store_for_token(window_dir: Path, token: str) -> Path:
    return window_dir / token / "store.zarr"


def current_version_store(cfg: AppConfig, ds_key: str, geom) -> Path | None:
    window_dir = _window_dir(cfg, ds_key, geom)
    ptr = _read_current_pointer(window_dir)
    if ptr is not None:
        if not window_snapshot_ok(cfg, ds_key, ptr):
            # The store's snapshot changed since this window was built; the window is a MISS.
            return None
        store = _store_for_token(window_dir, ptr["version"])
        if store.exists():
            return store
    if cache_identity.key_suffix(cfg, ds_key) is not None:
        return None  # the identity-less legacy flat store belongs to the baseline source only
    legacy = _legacy_flat_store(cfg, ds_key, geom)
    return legacy if legacy.exists() else None


def _store_snapshot_id(cfg: AppConfig, ds_key: str) -> str | None:
    """The shared store's CURRENT snapshot for this dataset, or None when it has none (no store / local source)."""
    from app.core import zarr_store

    try:
        return zarr_store.snapshot_id(cfg, _cfg_key_for_ds(ds_key))
    except Exception:  # noqa: BLE001 - an unreadable sidecar leaves the window without a snapshot to compare
        return None


def window_snapshot_ok(cfg: AppConfig, ds_key: str, ptr: dict) -> bool:
    """A window is served only for the store snapshot it was built from.

    A window with NO recorded `snapshot_id` (an older window) counts as built from the identity's FIRST recorded
    snapshot. Known residual: an in-place rewrite before that first snapshot, or while the store is deleted, cannot
    be seen by such a window. A window built now always carries its `snapshot_id`, so a later mismatch makes it a
    miss.
    """
    from app.core import zarr_store

    recorded = ptr.get("snapshot_id")
    current = _store_snapshot_id(cfg, ds_key)
    if not isinstance(recorded, str) or not recorded:
        try:
            recorded = zarr_store.first_snapshot_id(cfg, _cfg_key_for_ds(ds_key))
        except Exception:  # noqa: BLE001
            recorded = None
        if not recorded:
            return True  # the known residual: there is no snapshot this window could be measured against
    return recorded == current


def _leases_dir(version_dir: Path) -> Path:
    return version_dir / LEASES_DIR_NAME


def _acquire_version_lease(version_dir: Path) -> Path:
    ld = _leases_dir(version_dir)
    ld.mkdir(parents=True, exist_ok=True)
    fd, lease = tempfile.mkstemp(prefix="lease-", dir=ld)
    os.close(fd)
    return Path(lease)


def _release_version_lease(lease_path: Path | None) -> None:
    if lease_path is None:
        return
    try:
        lease_path.unlink()
    except FileNotFoundError:
        pass


def _record_entry(cfg: AppConfig, ds_key: str, geom, token: str, version_id: str,
                  snapshot_id: str | None = None) -> None:
    bbox = tuple(geom.bounds)
    # The entry names the keyed window dir (what reconcile_cache sees on disk) and the source actually read.
    window_dir = _window_dir(cfg, ds_key, geom)
    window_hash = window_dir.name
    rel = str((window_dir / token).relative_to(cache_root(cfg)))
    cfg_key = _cfg_key_for_ds(ds_key)
    source_uri = sourceconfig.effective_source(cfg, cfg_key).location

    with _file_lock(_manifest_lock_path(cfg)):
        manifest = _load_manifest_unlocked(cfg)
        entries = manifest.get("entries", [])
        manifest["entries"] = [
            e
            for e in entries
            if not (
                e.get("ds_key") == ds_key
                and e.get("window_hash") == window_hash
                and e.get("version") == token
            )
        ]
        entry = {
            "ds_key": ds_key,
            "window_hash": window_hash,
            "bbox": [float(v) for v in bbox],
            "version": token,
            "version_dir": rel,
            "dataset_version": version_id,
            "source_uri": source_uri,
            "source_identity": cache_identity.source_identity(cfg, cfg_key),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        if snapshot_id:
            # The store snapshot this window was read from.
            entry["snapshot_id"] = snapshot_id
        manifest["entries"].append(entry)
        manifest["version"] = MANIFEST_VERSION
        _save_manifest_unlocked(cfg, manifest)


def _record_entry_by_hash(
    cfg: AppConfig,
    ds_key: str,
    window_hash: str,
    window_dir: Path,
    token: str,
    version_id: str,
    snapshot_id: str | None = None,
) -> None:
    cfg_key = _cfg_key_for_ds(ds_key)
    # The source actually read (store > config > default), never the config.yaml URI alone.
    source_uri = sourceconfig.effective_source(cfg, cfg_key).location
    rel = str((window_dir / token).relative_to(cache_root(cfg)))

    with _file_lock(_manifest_lock_path(cfg)):
        manifest = _load_manifest_unlocked(cfg)
        entries = manifest.get("entries", [])
        manifest["entries"] = [
            e
            for e in entries
            if not (
                e.get("ds_key") == ds_key
                and e.get("window_hash") == window_hash
                and e.get("version") == token
            )
        ]
        entry = {
            "ds_key": ds_key,
            "window_hash": window_hash,
            "version": token,
            "version_dir": rel,
            "dataset_version": version_id,
            "source_uri": source_uri,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        if snapshot_id:
            entry["snapshot_id"] = snapshot_id
        manifest["entries"].append(entry)
        manifest["version"] = MANIFEST_VERSION
        _save_manifest_unlocked(cfg, manifest)


def _prune_manifest_tokens(cfg: AppConfig, ds_key: str, window_hash: str, dead_tokens: set[str]) -> None:
    if not dead_tokens:
        return
    with _file_lock(_manifest_lock_path(cfg)):
        manifest = _load_manifest_unlocked(cfg)
        entries = manifest.get("entries", [])
        manifest["entries"] = [
            e
            for e in entries
            if not (
                e.get("ds_key") == ds_key
                and e.get("window_hash") == window_hash
                and e.get("version") in dead_tokens
            )
        ]
        manifest["version"] = MANIFEST_VERSION
        _save_manifest_unlocked(cfg, manifest)


def _manifest_has_token(cfg: AppConfig, ds_key: str, window_hash: str, token: str) -> bool:
    entries = _load_manifest_unlocked(cfg).get("entries", [])
    return any(
        e.get("ds_key") == ds_key and e.get("window_hash") == window_hash and e.get("version") == token
        for e in entries
    )


def _manifest_tokens_for_window(cfg: AppConfig, ds_key: str, window_hash: str) -> set[str]:
    entries = _load_manifest_unlocked(cfg).get("entries", [])
    out: set[str] = set()
    for e in entries:
        if e.get("ds_key") != ds_key or e.get("window_hash") != window_hash:
            continue
        tok = e.get("version")
        if isinstance(tok, str) and tok:
            out.add(tok)
    return out


def _remove_current_pointer(window_dir: Path) -> None:
    try:
        _current_pointer_path(window_dir).unlink()
    except FileNotFoundError:
        pass


def _rmtree_readonly(path: Path) -> None:
    if not path.exists():
        return

    def _onerror(func, p, exc_info):
        _ = exc_info
        try:
            path_obj = Path(p)
            try:
                parent_mode = path_obj.parent.stat().st_mode
                os.chmod(path_obj.parent, parent_mode | stat.S_IWUSR | stat.S_IXUSR)
            except OSError:
                pass
            mode = os.stat(path_obj).st_mode
            os.chmod(path_obj, mode | stat.S_IWUSR)
            func(p)
            return
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"failed to remove read-only path during cleanup: {p}") from exc

    shutil.rmtree(path, onerror=_onerror)
    if path.exists():
        raise RuntimeError(f"temporary hydrate directory cleanup failed: {path}")


def _publish_version(
    cfg: AppConfig,
    ds_key: str,
    geom,
    version_id: str,
    build_store: Callable[[Path], "str | None"],
    *,
    replace: bool,
) -> Path:
    window_dir = _window_dir(cfg, ds_key, geom)
    window_dir.mkdir(parents=True, exist_ok=True)

    version_dir = Path(tempfile.mkdtemp(dir=window_dir, prefix="v-"))
    token = version_dir.name
    store = _store_for_token(window_dir, token)
    published = False
    try:
        # The build's OWN open revalidates and finalizes. When that open sees an in-place rewrite it moves
        # the store to a NEW snapshot, and the bytes this window holds belong to that new snapshot because this
        # open produced them. So `build_store` reports the snapshot its open ENDED ON (captured by the open
        # itself after its own revalidation and finalize, never a sidecar read taken before the build), and only
        # a change AFTER that open refuses the publish: a concurrent rewrite must still not be published.
        # A build that read no shared store (a local source) reports None and has no snapshot to measure against.
        opened_snapshot = build_store(store)
        if _window_dir(cfg, ds_key, geom) != window_dir:
            # The source changed while this window was being read. The bytes cannot be attributed to either
            # identity, so nothing is published (the next request is a miss and reads the new source).
            raise RuntimeError(f"source of {ds_key} changed during hydrate; window not published")
        snapshot_after = _store_snapshot_id(cfg, ds_key)
        if opened_snapshot is not None and snapshot_after != opened_snapshot:
            # The store's metadata changed AFTER this build's open. The bytes cannot be attributed to the
            # snapshot they were read from, so nothing is published.
            raise RuntimeError(f"snapshot of {ds_key} changed during hydrate; window not published")
        with _file_lock(_publish_lock_path_for_window(window_dir)):
            existing = _read_current_pointer(window_dir)
            if existing is not None and not replace:
                existing_store = _store_for_token(window_dir, existing["version"])
                if existing_store.exists() and window_snapshot_ok(cfg, ds_key, existing):
                    # Only authoritative when the store exists AND its snapshot is still the store's.
                    _record_entry(
                        cfg,
                        ds_key,
                        geom,
                        existing["version"],
                        str(existing.get("dataset_version") or version_id),
                        existing.get("snapshot_id"),
                    )
                    return existing_store
                # stale CURRENT pointer (absent store, or a superseded snapshot): rebuild.
                _remove_current_pointer(window_dir)

            _write_current_pointer(window_dir, token, version_id, snapshot_after)
            published = True  # mark published immediately after the pointer flip
            _record_entry(cfg, ds_key, geom, token, version_id, snapshot_after)
            return store
    finally:
        if not published:
            _rmtree_readonly(version_dir)


def _reconcile_window(cfg: AppConfig, ds_key: str, window_dir: Path) -> None:
    window_hash = window_dir.name

    with _file_lock(_publish_lock_path_for_window(window_dir)):
        ptr = _read_current_pointer(window_dir)
        live = ptr["version"] if ptr is not None else None

        if live is not None:
            live_store = _store_for_token(window_dir, live)
            if live_store.exists():
                if not _manifest_has_token(cfg, ds_key, window_hash, live):
                    _record_entry_by_hash(
                        cfg,
                        ds_key,
                        window_hash,
                        window_dir,
                        live,
                        str(ptr.get("dataset_version") or current_dataset_version(cfg)),
                        ptr.get("snapshot_id"),
                    )
            else:
                # CURRENT points to an absent dir/store: corruption; surface it by removing the pointer.
                _remove_current_pointer(window_dir)

        dead_tokens: set[str] = set()
        for tok in _manifest_tokens_for_window(cfg, ds_key, window_hash):
            # Includes tok == live (do not exempt it).
            if not _store_for_token(window_dir, tok).exists():
                dead_tokens.add(tok)
        _prune_manifest_tokens(cfg, ds_key, window_hash, dead_tokens)


def reconcile_cache(cfg: AppConfig) -> None:
    root = cache_root(cfg)
    if not root.exists():
        return

    for ds_dir in root.iterdir():
        if not ds_dir.is_dir() or ds_dir.name.startswith("."):
            continue
        for window_dir in ds_dir.iterdir():
            if not window_dir.is_dir() or window_dir.name.endswith(".zarr"):
                continue
            if _current_pointer_path(window_dir).exists() or any(window_dir.glob("v-*")):
                try:
                    _reconcile_window(cfg, ds_key=ds_dir.name, window_dir=window_dir)
                except Exception:  # noqa: BLE001
                    continue


def rehydrate_window(cfg: AppConfig, ds_key: str, geom, version_id: str | None = None) -> Path:
    """The explicit refresh path: REVALIDATE (the default open mode), never local-first."""
    version_id = version_id or current_dataset_version(cfg)

    def _build(store_path: Path) -> str | None:
        from app.core import s3meter
        from app.core.datasets import _label_source_crs

        opened: list[str | None] = []
        uri = sourceconfig.effective_source(cfg, _cfg_key_for_ds(ds_key)).location
        # the meter spans the open AND the lazy chunk reads of the clip and the write (billed after the open)
        with s3meter.non_list_read(cfg, "hydrate", _cfg_key_for_ds(ds_key)):
            src_with_crs = _label_source_crs(
                _open_layer_store(cfg, ds_key, snapshot_out=opened), ds_key, uri, inplace=False
            )
            # The snapshot the open ENDED ON. The open's own revalidation may have moved the store to a new
            # snapshot (an in-place rewrite); that new snapshot IS this build's, so the window is publishable on
            # the FIRST attempt, while a change AFTER this open still refuses it.
            clipped = engine._clip(src_with_crs, geom)
            ds_out = (
                clipped.to_dataset(name=clipped.name or "band_data")
                if isinstance(clipped, xr.DataArray)
                else clipped
            )
            ds_out.to_zarr(store_path, mode="w", consolidated=False)
        return opened[0] if opened else None

    return _publish_version(cfg, ds_key, geom, version_id, _build, replace=True)


def hydrate_window(cfg: AppConfig, ds_key: str, geom, *, local_first: bool = False) -> Path:
    """The map path's window build. `local_first=True` (the /grid on-demand build, the tier precompute and the
    post-commit pre-build) opens the shared store in LOCAL-FIRST mode; the default revalidates."""
    version_id = current_dataset_version(cfg)
    existing = current_version_store(cfg, ds_key, geom)
    if existing is not None:
        ptr = _read_current_pointer(_window_dir(cfg, ds_key, geom))
        if ptr is not None:
            _record_entry(
                cfg,
                ds_key,
                geom,
                ptr["version"],
                str(ptr.get("dataset_version") or version_id),
                ptr.get("snapshot_id"),
            )
        return existing

    def _build(store_path: Path) -> str | None:
        from app.core import s3meter
        from app.core.datasets import _label_source_crs

        opened: list[str | None] = []
        uri = sourceconfig.effective_source(cfg, _cfg_key_for_ds(ds_key)).location
        # the meter spans the open AND the lazy chunk reads of the clip and the write (billed after the open)
        with s3meter.non_list_read(cfg, "hydrate", _cfg_key_for_ds(ds_key)):
            src_with_crs = _label_source_crs(
                _open_layer_store(cfg, ds_key, local_first=local_first, snapshot_out=opened),
                ds_key,
                uri,
                inplace=False,
            )
            # The snapshot the open ENDED ON. A local-first open whose snapshot expired revalidates, and an
            # in-place rewrite moves it to a new snapshot; that new snapshot IS this build's, so the window is
            # publishable on the FIRST attempt (no 'computing' loop), while a change AFTER this open still refuses.
            clipped = engine._clip(src_with_crs, geom)
            ds_out = (
                clipped.to_dataset(name=clipped.name or "band_data")
                if isinstance(clipped, xr.DataArray)
                else clipped
            )
            ds_out.to_zarr(store_path, mode="w", consolidated=False)
        return opened[0] if opened else None

    return _publish_version(cfg, ds_key, geom, version_id, _build, replace=False)


def hydrate_manifest(cfg: AppConfig, requests: list[dict]) -> list[Path]:
    out: list[Path] = []
    for req in requests:
        geom = req.get("geom") if req.get("geom") is not None else box(*req["bbox"])
        out.append(hydrate_window(cfg, req["ds_key"], geom))
    return out


def cached_path_for(cfg: AppConfig, ds_key: str, geom) -> Path | None:
    return current_version_store(cfg, ds_key, geom)


def resolve_current_leased(cfg: AppConfig, ds_key: str, geom) -> tuple[Path, Path | None] | None:
    window_dir = _window_dir(cfg, ds_key, geom)
    # Ensure the publish-lock parent exists for never-cached windows.
    window_dir.parent.mkdir(parents=True, exist_ok=True)

    with _file_lock(_publish_lock_path_for_window(window_dir)):
        ptr = _read_current_pointer(window_dir)
        if ptr is not None and window_snapshot_ok(cfg, ds_key, ptr):
            version_dir = window_dir / ptr["version"]
            store = version_dir / "store.zarr"
            if store.exists():
                lease = _acquire_version_lease(version_dir)
                return store, lease

    if window_dir.name != _window_hash(geom):
        return None  # the identity-less legacy flat store belongs to the baseline source only
    legacy = _legacy_flat_store(cfg, ds_key, geom)
    if legacy.exists():
        return legacy, None
    return None
