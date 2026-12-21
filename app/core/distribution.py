# SPDX-License-Identifier: Apache-2.0

"""Distribution manifest build and dataset hydration.

This module builds a distribution manifest with packed dataset archives, and
hydrates dataset stores from a manifest. The manifest loading, archive
extraction and build helpers live in ``distribution_manifest``,
``distribution_archive`` and ``distribution_build``; this module re-exports them.

Untrusted-manifest hardening
----------------------------
A distribution manifest and its artifacts are UNTRUSTED input. The build side
must never write outside the staging root; the hydrate side must never write
outside the target store dir, exceed declared or bounded sizes, or follow
symlinks and special members. Every violation fails loudly before any partial
or committed state, and well-formed manifests hydrate normally.

UMH-001  Manifest source payload must be byte-capped (`manifest_max_bytes`).
UMH-002  Manifest fetch must reject redirect scheme downgrades/escapes.
UMH-003  Manifest datasets[] cardinality must be bounded (`manifest_max_datasets`).
UMH-004  Manifest subset[] cardinality/type/uniqueness must be bounded and validated.
UMH-005  Artifact URL must satisfy scheme allowlist + length cap.
UMH-006  target_subpath must satisfy length and safe-relative constraints.
UMH-007  Manifest-declared `size_bytes` must be typed and bounded (`artifact_max_bytes`).
UMH-008  Manifest-declared `extracted_size_bytes` must be typed and bounded (`extracted_max_bytes`).
UMH-009  Artifact fetch must enforce redirect policy equivalent to manifest fetch.
UMH-010  Artifact stream must enforce byte cap before integrity post-check.
UMH-011  Archive members must reject unsafe path/type forms (traversal, links, device nodes).
UMH-012  Archive member count must be bounded (`archive_member_max_count`).
UMH-013  Archive member size must be bounded (`archive_member_max_bytes`).
UMH-014  Cumulative extracted payload must be bounded (`extracted_max_bytes` and declared size+tolerance).
UMH-015  Duplicate archive member paths are rejected fail-loud.
UMH-016  Build artifact output paths must stay contained under staging root.
UMH-017  Hydrate target store paths must stay contained under datasets.root.
UMH-018  Extracted archive must yield exactly one top-level store directory (no extras).
UMH-019  Declared extracted/download expansion ratio must be bounded.

Every hardening guard and its negative-control test refers to one or more UMH-*
rule IDs.
"""

from __future__ import annotations

import logging
import os
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

import xarray as xr
import zstandard

from app.config import AppConfig
from app.core import hydrate as hydrate_core
from app.core import versions
from app.core.datasets import _DATASET_KEYS, _assert_nonempty_source
from app.core.distribution_archive import (  # noqa: F401  (re-exported)
    _assert_extracted_nonempty,
    _check_disk_space,
    _download_to_temp,
    _extract_member_checked,
    _resolve_extract_output_path,
    _rmtree_readonly,
    _safe_extract_member,
    _sole_store_dir,
    _tree_size,
    _verify_sha256_and_size,
)
from app.core.distribution_build import (  # noqa: F401  (re-exported)
    _assert_on_disk_subset_of_manifest,
    _atomic_write_json,
    _join_url,
    _pack_store,
    _prepare_clean_stage_root,
    _sha256_of,
    _target_subpath_for,
    _validate_build_base_url,
    extent_to_geom,
)
from app.core.distribution_manifest import (  # noqa: F401  (re-exported)
    _ALLOWED_ARTIFACT_SCHEMES,
    _ALLOWED_COMPRESSION,
    _DEFAULT_DISTRIBUTION_CFG,
    _MARKER_SUFFIX,
    _UNTRUSTED_MANIFEST_RULES,
    DISTRIBUTION_SCHEMA_VERSION,
    _artifact_url_scheme,
    _contract_msg,
    _contract_runtime_error,
    _contract_value_error,
    _enforce_redirect_policy,
    _load_json_from_source,
    _read_bytes_with_cap,
    _read_local_json_with_cap,
    _validate_artifact_url,
    _validate_manifest,
    _validate_target_subpath,
    load_distribution,
)

logger = logging.getLogger(__name__)

DISTRIBUTION_NAME = "distribution.json"
_TEMP_PREFIX = "dist-"


def _extractall_checked(
    tf: tarfile.TarFile,
    extract_dir: Path,
    *,
    name: str,
    expected_extracted_size_bytes: int,
    extracted_max_bytes: int,
    extracted_size_tolerance_bytes: int,
    archive_member_max_count: int,
    archive_member_max_bytes: int,
) -> None:
    declared_cap = expected_extracted_size_bytes + extracted_size_tolerance_bytes
    hard_cap = extracted_max_bytes
    extracted_cap = min(declared_cap, hard_cap)
    member_count = 0
    extracted_total = 0
    seen_paths: set[str] = set()

    for member in tf:
        _safe_extract_member(member)

        normalized = PurePosixPath(member.name).as_posix()
        if normalized in seen_paths:
            raise _contract_runtime_error(
                "UMH-015",
                f"duplicate tar member path rejected for {name}: {member.name!r}",
            )
        seen_paths.add(normalized)

        member_count += 1
        if member_count > archive_member_max_count:
            raise _contract_runtime_error(
                "UMH-012",
                "archive member count exceeds configured archive_member_max_count for "
                f"{name}: {member_count} > {archive_member_max_count}",
            )

        if member.isfile():
            if member.size < 0:
                raise _contract_runtime_error(
                    "UMH-013",
                    f"invalid tar member size rejected for {name}: {member.name!r}",
                )
            if member.size > archive_member_max_bytes:
                raise _contract_runtime_error(
                    "UMH-013",
                    "archive member exceeds configured archive_member_max_bytes for "
                    f"{name}: {member.size} > {archive_member_max_bytes}",
                )
            extracted_total += member.size
            if extracted_total > extracted_cap:
                raise _contract_runtime_error(
                    "UMH-014",
                    "extracted payload exceeds configured cap for "
                    f"{name}: {extracted_total} > {extracted_cap} "
                    f"(declared={expected_extracted_size_bytes}, "
                    f"tolerance={extracted_size_tolerance_bytes}, "
                    f"hard_cap={extracted_max_bytes})",
                )

        _extract_member_checked(tf, member, extract_dir, name=name)


def _assert_realized_extracted_size_cap(
    extract_dir: Path,
    *,
    name: str,
    expected_extracted_size_bytes: int,
    extracted_max_bytes: int,
    extracted_size_tolerance_bytes: int,
) -> None:
    declared_cap = expected_extracted_size_bytes + extracted_size_tolerance_bytes
    hard_cap = extracted_max_bytes
    extracted_cap = min(declared_cap, hard_cap)
    realized_bytes = _tree_size(extract_dir)
    if realized_bytes > extracted_cap:
        raise _contract_runtime_error(
            "UMH-014",
            "extracted payload exceeds configured cap for "
            f"{name}: {realized_bytes} > {extracted_cap} "
            f"(declared={expected_extracted_size_bytes}, "
            f"tolerance={extracted_size_tolerance_bytes}, "
            f"hard_cap={extracted_max_bytes})",
        )

    min_expected = max(0, expected_extracted_size_bytes - extracted_size_tolerance_bytes)
    if realized_bytes < min_expected:
        raise _contract_runtime_error(
            "UMH-014",
            "extracted payload is smaller than declared beyond configured tolerance for "
            f"{name}: {realized_bytes} < {min_expected} "
            f"(declared={expected_extracted_size_bytes}, "
            f"tolerance={extracted_size_tolerance_bytes})",
        )


def _extract_archive(
    archive: Path,
    compression: str,
    extract_dir: Path,
    *,
    name: str,
    zstd_max_window_size: int,
    expected_extracted_size_bytes: int,
    extracted_max_bytes: int,
    extracted_size_tolerance_bytes: int,
    archive_member_max_count: int,
    archive_member_max_bytes: int,
) -> None:
    extract_dir.mkdir(parents=True, exist_ok=True)

    try:
        if compression == "tar":
            with tarfile.open(archive, "r:") as tf:
                _extractall_checked(
                    tf,
                    extract_dir,
                    name=name,
                    expected_extracted_size_bytes=expected_extracted_size_bytes,
                    extracted_max_bytes=extracted_max_bytes,
                    extracted_size_tolerance_bytes=extracted_size_tolerance_bytes,
                    archive_member_max_count=archive_member_max_count,
                    archive_member_max_bytes=archive_member_max_bytes,
                )
            _assert_realized_extracted_size_cap(
                extract_dir,
                name=name,
                expected_extracted_size_bytes=expected_extracted_size_bytes,
                extracted_max_bytes=extracted_max_bytes,
                extracted_size_tolerance_bytes=extracted_size_tolerance_bytes,
            )
            return

        if compression == "tar.zst":
            dctx = zstandard.ZstdDecompressor(max_window_size=zstd_max_window_size)
            try:
                with open(archive, "rb") as raw, dctx.stream_reader(raw) as reader:
                    with tarfile.open(fileobj=reader, mode="r|*") as tf:
                        _extractall_checked(
                            tf,
                            extract_dir,
                            name=name,
                            expected_extracted_size_bytes=expected_extracted_size_bytes,
                            extracted_max_bytes=extracted_max_bytes,
                            extracted_size_tolerance_bytes=extracted_size_tolerance_bytes,
                            archive_member_max_count=archive_member_max_count,
                            archive_member_max_bytes=archive_member_max_bytes,
                        )
            except zstandard.ZstdError as exc:
                raise RuntimeError(f"zstd decompress failed for {name}: {exc}") from exc
            _assert_realized_extracted_size_cap(
                extract_dir,
                name=name,
                expected_extracted_size_bytes=expected_extracted_size_bytes,
                extracted_max_bytes=extracted_max_bytes,
                extracted_size_tolerance_bytes=extracted_size_tolerance_bytes,
            )
            return

        raise ValueError(f"unsupported compression: {compression!r}")
    except Exception:  # noqa: BLE001
        _rmtree_readonly(extract_dir)
        raise


def _sha_marker_path(final_store: Path) -> Path:
    return final_store.with_name(final_store.name + _MARKER_SUFFIX)


def _write_sha_marker(final_store: Path, sha256_hex: str) -> None:
    marker = _sha_marker_path(final_store)
    marker.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{marker.name}.", suffix=".tmp", dir=str(marker.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(sha256_hex)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, marker)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def _already_hydrated(final_store: Path, expected_sha: str) -> bool:
    if not final_store.exists():
        return False

    sentinel = final_store / hydrate_core._PUBLISH_SENTINEL_NAME
    if not sentinel.exists():
        raise RuntimeError(
            f"refusing to certify unmanaged content at {final_store}: missing "
            f"{hydrate_core._PUBLISH_SENTINEL_NAME!r}"
        )
    sentinel_sha = sentinel.read_text(encoding="utf-8").strip()
    if sentinel_sha != expected_sha:
        raise RuntimeError(
            f"content conflict at {final_store}: published fingerprint {sentinel_sha!r} "
            f"!= expected {expected_sha!r}"
        )

    marker = _sha_marker_path(final_store)
    if marker.exists() and marker.read_text(encoding="utf-8").strip() == expected_sha:
        return True
    return False


def _sweep_stale_temp(root: Path, download_timeout_s: int, timeout_factor: float) -> None:
    if not root.exists():
        return
    threshold = time.time() - (timeout_factor * download_timeout_s)
    for path in root.rglob(f"{_TEMP_PREFIX}*"):
        try:
            if path.is_dir() and path.stat().st_mtime < threshold:
                _rmtree_readonly(path)
        except Exception:  # noqa: BLE001
            continue


def _resolve_target_store(cfg: AppConfig, target_subpath: str) -> Path:
    root = Path(cfg.datasets.root).resolve()
    candidate = (root / target_subpath).resolve()
    if candidate == root or root not in candidate.parents:
        raise _contract_runtime_error(
            "UMH-017",
            f"target_subpath escapes datasets.root: root={cfg.datasets.root!r} subpath={target_subpath!r}",
        )
    return candidate


def _open_zarr(path: Path) -> xr.Dataset:
    return xr.open_zarr(str(path), consolidated=False)


def _open_subset_stores(cfg: AppConfig, doc: dict, subset: list[str]) -> None:
    by_logical = {entry["logical_name"]: entry["target_subpath"] for entry in doc["datasets"]}
    for logical in subset:
        subpath = by_logical[logical]
        ds_key = _DATASET_KEYS[logical]
        store = _resolve_target_store(cfg, subpath)
        ds = _open_zarr(store)
        _assert_nonempty_source(ds, ds_key, str(store))


def _check_declared_constants(cfg: AppConfig, doc: dict) -> None:
    cfg_declared = dict(cfg.datasets.declared_constants)
    if not cfg_declared:
        return
    manifest_declared = dict(doc.get("declared_constants") or {})
    if cfg_declared != manifest_declared:
        warnings.warn(
            "distribution declared_constants drift: manifest values differ from config pin; "
            "config remains authoritative",
            RuntimeWarning,
            stacklevel=2,
        )


def _hydrate_one_artifact(
    cfg: AppConfig,
    entry: dict,
    *,
    allow_file_urls: bool,
    allow_insecure_http_urls: bool,
) -> Path:
    final_store = _resolve_target_store(cfg, entry["target_subpath"])
    dest_parent = final_store.parent

    if _already_hydrated(final_store, entry["sha256"]):
        return final_store

    dest_parent.mkdir(parents=True, exist_ok=True)
    temp_dir = Path(tempfile.mkdtemp(dir=dest_parent, prefix=_TEMP_PREFIX))
    try:
        _check_disk_space(
            dest_parent,
            entry["size_bytes"],
            entry["extracted_size_bytes"],
            cfg.datasets.distribution.disk_margin_fraction,
            name=entry["target_subpath"],
        )
        archive, got_sha, got_size = _download_to_temp(
            entry["url"],
            temp_dir,
            timeout=cfg.datasets.distribution.download_timeout_s,
            allow_file=allow_file_urls,
            allow_insecure_http=allow_insecure_http_urls,
            chunk_bytes=cfg.datasets.distribution.download_chunk_bytes,
            expected_size=entry["size_bytes"],
            max_bytes=cfg.datasets.distribution.artifact_max_bytes,
        )
        _verify_sha256_and_size(
            got_sha,
            got_size,
            entry["sha256"],
            entry["size_bytes"],
            entry["target_subpath"],
        )

        staged = temp_dir / "extracted"
        _extract_archive(
            archive,
            entry["compression"],
            staged,
            name=entry["target_subpath"],
            zstd_max_window_size=cfg.datasets.distribution.zstd_max_window_size,
            expected_extracted_size_bytes=entry["extracted_size_bytes"],
            extracted_max_bytes=cfg.datasets.distribution.extracted_max_bytes,
            extracted_size_tolerance_bytes=cfg.datasets.distribution.extracted_size_tolerance_bytes,
            archive_member_max_count=cfg.datasets.distribution.archive_member_max_count,
            archive_member_max_bytes=cfg.datasets.distribution.archive_member_max_bytes,
        )
        store_dir = _sole_store_dir(staged, name=entry["target_subpath"])
        _assert_extracted_nonempty(store_dir, name=entry["target_subpath"])

        lock_path = dest_parent / (final_store.name + ".publish.lock")
        hydrate_core._atomic_publish_store(
            final_store,
            store_dir,
            lock_path=lock_path,
            content_fingerprint=entry["sha256"],
        )
        _write_sha_marker(final_store, entry["sha256"])
        return final_store
    finally:
        _rmtree_readonly(temp_dir)


def hydrate_from_distribution(cfg: AppConfig, source: str | Path) -> list[Path]:
    """Hydrate every artifact declared in the distribution document.

    Returns all hydrated store paths (one per entry in ``doc['datasets']``).
    Post-pull validation opens only the manifest ``subset`` stores.
    """
    if "://" in cfg.datasets.root:
        raise RuntimeError(
            "hydrate --distribution requires datasets.root to be a local writable path"
        )

    dcfg = cfg.datasets.distribution
    doc = load_distribution(
        source,
        timeout_s=dcfg.manifest_load_timeout_s,
        max_bytes=dcfg.manifest_max_bytes,
        max_datasets=dcfg.manifest_max_datasets,
        max_subset_entries=dcfg.manifest_max_subset_entries,
        max_url_length=dcfg.max_url_length,
        max_target_subpath_length=dcfg.max_target_subpath_length,
        max_artifact_bytes=dcfg.artifact_max_bytes,
        max_extracted_bytes=dcfg.extracted_max_bytes,
        max_compression_ratio=dcfg.max_compression_ratio,
    )
    src = str(source)
    source_scheme = urllib.parse.urlsplit(src).scheme
    allow_file_urls = source_scheme not in ("http", "https")
    allow_insecure_http_urls = source_scheme not in ("http", "https")

    root = Path(cfg.datasets.root)
    _sweep_stale_temp(
        root,
        dcfg.download_timeout_s,
        dcfg.stale_temp_timeout_factor,
    )

    published: list[Path] = []
    for entry in doc["datasets"]:
        store = _hydrate_one_artifact(
            cfg,
            entry,
            allow_file_urls=allow_file_urls,
            allow_insecure_http_urls=allow_insecure_http_urls,
        )
        published.append(store)
        # The version identity the build recorded, verified against the content just extracted. A registry that
        # cannot be written never fails a hydration whose stores are already published (the run then reads
        # "version not recorded", which the release gate catches, rather than a half-hydrated tree).
        try:
            versions.register_hydrated(cfg, entry["logical_name"], str(store),
                                       entry.get("upstream_entry"),
                                       distribution_built_at=doc.get("built_at"))
        except Exception:  # noqa: BLE001
            logger.warning("could not register the hydrated version of %s", entry.get("logical_name"), exc_info=True)

    _check_declared_constants(cfg, doc)
    _open_subset_stores(cfg, doc, list(doc["subset"]))
    return published


def _upstream_entry_for(cfg: AppConfig, ds_key: str) -> dict | None:
    """The dataset's WRI manifest entry as last read (free: the stored snapshot), in the shape a version row records:
    `{name, location, hash, updatetime}`. `None` when no manifest has been read: a distribution built without one
    carries no WRI version identity; the hydrate side then records the copy's own date and `no_manifest_match`,
    never a guess."""
    from app.core import upstream

    name = upstream.entry_name(cfg, ds_key)
    entry = upstream.find_entry(upstream.load_snapshot(cfg), name)
    if not entry or not entry.get("hash"):
        return None
    return {"name": entry.get("name") or name, "location": entry.get("location"),
            "hash": entry.get("hash"), "updatetime": entry.get("updatetime")}


def build_manifest(
    cfg: AppConfig,
    *,
    extent,
    out_path: str | Path,
    base_url: str,
    compression: str = "tar.zst",
) -> dict:
    if compression not in _ALLOWED_COMPRESSION:
        raise ValueError(
            f"unsupported compression {compression!r} (allowed: {sorted(_ALLOWED_COMPRESSION)})"
        )

    stage_root = Path(cfg.datasets.cache_dir).parent / ".dist-build"
    _prepare_clean_stage_root(stage_root)

    base_url = _validate_build_base_url(base_url)

    datasets_out: list[dict] = []
    built_archive_relpaths: list[str] = []

    for logical, ds_key in _DATASET_KEYS.items():
        try:
            subpath = _target_subpath_for(cfg, logical)
        except KeyError as exc:
            raise RuntimeError(
                f"build-distribution: config.datasets.uris is missing entry {logical!r}; "
                "all datasets must be configured"
            ) from exc

        _validate_target_subpath(
            subpath,
            context_rule="UMH-016",
            max_len=cfg.datasets.distribution.max_target_subpath_length,
        )

        store_path = hydrate_core.hydrate_window(cfg, ds_key, extent)
        _assert_nonempty_source(_open_zarr(store_path), ds_key, str(store_path))
        archive = _pack_store(store_path, stage_root, subpath, compression)
        built_archive_relpaths.append(archive.relative_to(stage_root).as_posix())
        datasets_out.append(
            {
                "logical_name": logical,
                "url": _join_url(base_url, subpath + "." + compression),
                "compression": compression,
                "sha256": _sha256_of(archive),
                "size_bytes": archive.stat().st_size,
                "extracted_size_bytes": _tree_size(store_path),
                "target_subpath": subpath,
                "declared_constants": dict(cfg.datasets.declared_constants),
                # The dataset's WRI manifest entry as last READ (free: the stored snapshot, never a billed request),
                # so a distributed image carries each store's version identity without a manifest read of its own.
                # The hydrate side records it only when the extracted content's fingerprint equals its hash.
                "upstream_entry": _upstream_entry_for(cfg, ds_key),
            }
        )

    doc = {
        "schema_version": DISTRIBUTION_SCHEMA_VERSION,
        "collection": cfg.datasets.version_id,
        "scope": "extent-window",
        "subset": list(_DATASET_KEYS.keys()),
        "datasets": datasets_out,
        "declared_constants": dict(cfg.datasets.declared_constants),
        # The day this package was built: the copy date a hydrated store records when it carries no manifest
        # updatetime. A distributed image must never print "date not recorded" for a dataset it shipped.
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    missing = [d["logical_name"] for d in datasets_out if not d.get("upstream_entry")]
    if missing:
        # LOUD: the image will still show a version id and the package's build date, but not a WRI version. Read the
        # manifest once before building when the distribution must name WRI versions.
        message = (
            "build-distribution: no WRI manifest entry for " + ", ".join(missing)
            + "; this package carries their build date but no WRI version (read the manifest once before building)"
        )
        logger.warning(message)
        warnings.warn(message, RuntimeWarning, stacklevel=2)

    dcfg = cfg.datasets.distribution
    _validate_manifest(
        doc,
        max_datasets=dcfg.manifest_max_datasets,
        max_subset_entries=dcfg.manifest_max_subset_entries,
        max_url_length=dcfg.max_url_length,
        max_target_subpath_length=dcfg.max_target_subpath_length,
        max_artifact_bytes=dcfg.artifact_max_bytes,
        max_extracted_bytes=dcfg.extracted_max_bytes,
        max_compression_ratio=dcfg.max_compression_ratio,
    )
    _assert_on_disk_subset_of_manifest(doc, stage_root, built_archive_relpaths)
    _atomic_write_json(Path(out_path), doc)
    return doc
