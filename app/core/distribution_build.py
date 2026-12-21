# SPDX-License-Identifier: Apache-2.0

"""Distribution build side: packing stores into archives and staging them.

Owns extent parsing, archive packing, staging-root preparation and the
on-disk check against the manifest. ``distribution.py`` re-exports these names.
"""

from __future__ import annotations

import hashlib
import json
import os
import tarfile
import tempfile
from pathlib import Path

import zstandard
from shapely.geometry import box, shape
from shapely.ops import unary_union

from app.config import AppConfig, resolved_uri
from app.core.distribution_archive import _rmtree_readonly
from app.core.distribution_manifest import contract_runtime_error, validate_artifact_url, validate_target_subpath


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def _validate_build_base_url(base_url: str) -> str:
    if not isinstance(base_url, str) or not base_url.strip():
        raise ValueError(
            "build-distribution requires a non-empty base_url; "
            "relative artifact URLs are not supported"
        )
    normalized = base_url.strip()
    validate_artifact_url(normalized + "/__probe__")
    return normalized


def _join_url(base_url: str, rel: str) -> str:
    normalized = _validate_build_base_url(base_url)
    return normalized.rstrip("/") + "/" + rel.lstrip("/")


def _target_subpath_for(cfg: AppConfig, logical: str) -> str:
    if logical not in cfg.datasets.uris:
        raise KeyError(logical)

    raw = cfg.datasets.uris[logical]
    if raw.startswith("{root}/"):
        return raw[len("{root}/") :]

    full = resolved_uri(cfg.datasets, logical)
    root = cfg.datasets.root.rstrip("/")
    if full.startswith(root + "/"):
        return full[len(root) + 1 :]

    if "://" in full:
        raise ValueError(
            f"cannot derive target_subpath for {logical!r} from URI {full!r}; expected {{root}}-relative path"
        )

    root_path = Path(cfg.datasets.root).resolve()
    full_path = Path(full).resolve()
    if root_path in full_path.parents:
        return full_path.relative_to(root_path).as_posix()

    raise ValueError(
        f"cannot derive target_subpath for {logical!r} from URI {full!r}; expected within datasets.root"
    )


def _sha256_of(path: Path) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _pack_store(store_path: Path, stage_root: Path, target_subpath: str, compression: str) -> Path:
    validate_target_subpath(target_subpath, context_rule="UMH-016", runtime=True)

    base_name = Path(target_subpath).name
    rel = Path(target_subpath + "." + compression)
    out = stage_root / rel
    out_resolved = out.resolve()
    stage_root_resolved = stage_root.resolve()
    if out_resolved == stage_root_resolved or stage_root_resolved not in out_resolved.parents:
        raise contract_runtime_error(
            "UMH-016",
            f"archive output escapes stage_root: stage_root={stage_root} out={out}",
        )

    # Pre-write validation complete; filesystem writes start only after this point.
    stage_root.mkdir(parents=True, exist_ok=True)
    out.parent.mkdir(parents=True, exist_ok=True)

    if compression == "tar":
        with tarfile.open(out, "w") as tf:
            tf.add(store_path, arcname=base_name)
        return out

    if compression == "tar.zst":
        fd, tar_tmp_name = tempfile.mkstemp(prefix=".pack-", suffix=".tar.tmp", dir=str(out.parent))
        os.close(fd)
        tar_tmp = Path(tar_tmp_name)
        try:
            with tarfile.open(tar_tmp, "w") as tf:
                tf.add(store_path, arcname=base_name)
            cctx = zstandard.ZstdCompressor()
            with open(tar_tmp, "rb") as src, open(out, "wb") as dst:
                cctx.copy_stream(src, dst)
        finally:
            tar_tmp.unlink(missing_ok=True)
        return out

    raise ValueError(f"unsupported compression {compression!r}")


def _assert_on_disk_subset_of_manifest(
    doc: dict,
    stage_root: Path,
    built_archive_relpaths: list[str],
) -> None:
    """Assert manifest declarations match tracked outputs and stage_root files exactly.

    `built_archive_relpaths` come from `_pack_store(...)` return values relative to
    `stage_root`. This assertion is fail-closed: missing declared archives OR extra
    undeclared archives under stage_root are both hard errors.
    """
    built = set(built_archive_relpaths)
    declared = {
        f"{entry['target_subpath']}.{entry['compression']}"
        for entry in doc["datasets"]
    }
    if built != declared:
        raise RuntimeError(
            "on-disk archive subset mismatch with manifest declarations: "
            f"built={sorted(built)} declared={sorted(declared)}"
        )

    scanned = {
        p.relative_to(stage_root).as_posix()
        for p in stage_root.rglob("*")
        if p.is_file()
    }
    missing = sorted(declared - scanned)
    if missing:
        raise RuntimeError(
            "declared archive path(s) missing on disk under stage_root: "
            f"missing={missing} stage_root={stage_root}"
        )

    extra = sorted(scanned - declared)
    if extra:
        raise RuntimeError(
            "unexpected undeclared archive path(s) present on disk under stage_root: "
            f"extra={extra} stage_root={stage_root}"
        )


def extent_to_geom(extent) -> object:
    if hasattr(extent, "geom_type") and hasattr(extent, "bounds"):
        return extent

    if isinstance(extent, (tuple, list)) and len(extent) == 4:
        w, s, e, n = [float(v) for v in extent]
        return box(w, s, e, n)

    if isinstance(extent, str):
        if extent.endswith((".geojson", ".json")):
            payload = json.loads(Path(extent).read_text(encoding="utf-8"))
            features = payload.get("features")
            if isinstance(features, list) and features:
                geoms = [shape(f["geometry"]) for f in features if isinstance(f, dict) and f.get("geometry")]
                if not geoms:
                    raise ValueError(f"extent geojson has no usable geometry: {extent}")
                return unary_union(geoms)
            if "geometry" in payload:
                return shape(payload["geometry"])
            raise ValueError(f"extent geojson has no geometry: {extent}")

        parts = [p.strip() for p in extent.split(",")]
        if len(parts) == 4:
            w, s, e, n = [float(v) for v in parts]
            return box(w, s, e, n)

    raise ValueError("invalid extent; expected shapely geometry, [W,S,E,N], 'W,S,E,N', or geojson path")


def _prepare_clean_stage_root(stage_root: Path) -> None:
    if stage_root.exists():
        if stage_root.is_dir():
            _rmtree_readonly(stage_root)
        else:
            stage_root.unlink()
    stage_root.mkdir(parents=True, exist_ok=True)
