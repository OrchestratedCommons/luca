# SPDX-License-Identifier: Apache-2.0

"""The coarse store: paths, creation, reading and publishing of coarse chunks and their sidecars, and the
provenance check that compares a coarse tile with the native chunks it was derived from.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Mapping

import numpy as np
import zarr

from app import tier_contract
from app.core import hydrate
from app.core import vizgrid_identity, vizgrid_publish
from app.core.vizgrid_coarse import (
    COARSE_DTYPE, COARSE_FILL, CoarseTile, CoarseUnreadable, LaneLayout, layout_from_attrs,
)
from app.core.vizgrid_identity import _native_chunks_under
from app.core.vizgrid_native import _is_store, _read_store_attrs
from app.core.vizgrid_publish import current_epoch, _encode_chunk_dtype
from app.core.vizgrid_store import (
    CHUNK, _create_lock_path, store_dir, _StoreMismatch, _validate_identity, VIZGRID_CONTRACT,
)


# ── the coarse store ─────────────────────────────────────────────────────────────────────────────────────


def _coarse_chunk_path(store: Path, R: int, C: int) -> Path:
    """The zarr v3 chunk key of the (R, C) coarse chunk: `c/<R>/<C>/0` (3-D array, last dim one chunk)."""
    return store / "c" / str(int(R)) / str(int(C)) / "0"


def _sidecar_path(store: Path, R: int, C: int) -> Path:
    return store / ".prov" / f"{int(R)}_{int(C)}.json"


def _sidecar_key(r: int, c: int) -> str:
    return f"{int(r)}_{int(c)}"


def _parse_sidecar_key(key) -> tuple[int | None, int | None]:
    if not isinstance(key, str) or "_" not in key:
        return None, None
    head, tail = key.split("_", 1)
    try:
        return int(head), int(tail)
    except ValueError:
        return None, None


def _coarse_identity_mismatch(attrs: Mapping, layer: str, edition: str, factor: int) -> str | None:
    """`store_mismatch` compares only the four identity attrs."""
    expected = {
        "vizgrid_contract": VIZGRID_CONTRACT,
        "layer": layer,
        "edition": edition,
        "factor": int(factor),
    }
    for key, value in expected.items():
        if attrs.get(key) != value:
            return f"coarse store attr {key}={attrs.get(key)!r} != {value!r}"
    return None


def _create_coarse_store(cfg, layer: str, edition: str, factor: int, layout: LaneLayout) -> None:
    """Create one coarse store, serialized under the store-level file lock."""
    store = store_dir(cfg, layer, edition, factor)
    with hydrate._file_lock(_create_lock_path(cfg, layer, edition, factor)):
        if _is_store(store):
            attrs = _read_store_attrs(store)
            if attrs is None:
                raise _StoreMismatch(f"existing coarse store at {store} has no readable attrs")
            mismatch = _coarse_identity_mismatch(attrs, layer, edition, factor)
            if mismatch:
                raise _StoreMismatch(mismatch)
            return
        rows = tier_contract.LATTICE_ROWS // factor
        cols = tier_contract.LATTICE_COLS // factor
        zarr.create_array(
            store=str(store),
            shape=(rows, cols, len(layout.names)),
            chunks=(CHUNK, CHUNK, len(layout.names)),
            dtype=np.dtype(COARSE_DTYPE),
            fill_value=COARSE_FILL,
            zarr_format=3,
            compressors=zarr.codecs.ZstdCodec(level=3, checksum=True),
            attributes={
                "vizgrid_contract": VIZGRID_CONTRACT,
                "layer": layer,
                "edition": edition,
                "factor": int(factor),
                "lanes": list(layout.names),
                "tcl_last_code": layout.tcl_last_code,
                "horizon": list(layout.horizon) if layout.horizon is not None else None,
                "created_at": datetime.now(timezone.utc).isoformat(),
            },
            overwrite=False,
        )


def read_coarse(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> CoarseTile | None:
    """Read one coarse chunk; `None` = no chunk file. Raises `CoarseUnreadable` for an undecodable one."""
    factor = int(factor)
    if factor <= 1:
        raise ValueError("read_coarse needs a coarse factor > 1 (f = 1 reads native)")
    _validate_identity(layer, edition)
    store = store_dir(cfg, layer, edition, factor)
    if not _is_store(store) or not _coarse_chunk_path(store, R, C).is_file():
        return None
    try:
        layout = layout_from_attrs(_read_store_attrs(store))
        array = zarr.open_array(str(store), mode="r")
        block = np.asarray(
            array[int(R) * CHUNK : (int(R) + 1) * CHUNK, int(C) * CHUNK : (int(C) + 1) * CHUNK, :]
        )
    except Exception as exc:  # noqa: BLE001 — an undecodable chunk is reported, never repaired here
        raise CoarseUnreadable(
            f"coarse chunk {R}_{C} of {layer}/{edition}/f{factor}: {exc}"
        ) from exc
    lanes = np.zeros((CHUNK, CHUNK, len(layout.names)), dtype=np.uint32)
    lanes[: block.shape[0], : block.shape[1], :] = block.astype(np.uint32)
    return CoarseTile(factor, int(R), int(C), lanes, layout)


def _publish_coarse_chunk_file(store: Path, R: int, C: int, tile: CoarseTile) -> None:
    """One coarse chunk publish: tmp + fsync + EXACTLY ONE `os.replace` onto the chunk path."""
    target = _coarse_chunk_path(store, R, C)
    target.parent.mkdir(parents=True, exist_ok=True)
    lanes = np.asarray(tile.lanes, dtype=np.uint32)
    full = np.zeros((CHUNK, CHUNK, len(tile.layout.names)), dtype=np.uint32)
    h = min(lanes.shape[0], CHUNK)
    w = min(lanes.shape[1], CHUNK)
    full[:h, :w, :] = lanes[:h, :w, :]
    payload = _encode_chunk_dtype(COARSE_DTYPE, COARSE_FILL, full)
    tmp = target.with_name(f"{target.name}.tmp")
    with open(tmp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, target)
    hydrate._fsync_dir(target.parent)


def _publish_sidecar_file(store: Path, R: int, C: int, sidecar: Mapping) -> None:
    """One sidecar publish, same tmp + fsync + `os.replace` idiom."""
    target = _sidecar_path(store, R, C)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(dict(sidecar), sort_keys=True).encode("utf-8")
    tmp = target.with_name(f"{target.name}.tmp")
    with open(tmp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, target)
    hydrate._fsync_dir(target.parent)


def _read_sidecar(store: Path, R: int, C: int) -> tuple[str, dict | None]:
    path = _sidecar_path(store, R, C)
    if not path.is_file():
        return "missing", None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "unreadable", None
    if not isinstance(data, dict):
        return "unreadable", None
    return "ok", data


def write_coarse_chunk(
    cfg,
    layer: str,
    edition: str,
    factor: int,
    R: int,
    C: int,
    tile: CoarseTile,
    sidecar: dict,
    *,
    epoch: int,
) -> str:
    """Publish a coarse chunk and then its sidecar, each one `os.replace`, under `publish_slot`.

    A chunk-replace failure leaves BOTH files unchanged. A sidecar-replace failure leaves the NEW
    chunk with the STALE sidecar: the next pass sees the old entries, re-aggregates the cells over the
    native chunks whose identity differs, and publishes again; `check_provenance` reports the stale sidecar
    as a mismatch until then. Both return `not_stored_write_failed`.
    """
    factor = int(factor)
    if factor <= 1:
        raise ValueError("write_coarse_chunk needs a coarse factor > 1")
    _validate_identity(layer, edition)
    with vizgrid_publish.publish_slot(cfg, layer, edition, factor, R, C):
        if current_epoch(layer, edition) != int(epoch):
            return "not_stored_epoch_changed"
        store = store_dir(cfg, layer, edition, factor)
        try:
            _publish_coarse_chunk_file(store, R, C, tile)
        except OSError:
            return "not_stored_write_failed"
        try:
            _publish_sidecar_file(store, R, C, sidecar)
        except OSError:
            return "not_stored_write_failed"
    return "stored"


@dataclass
class Provenance:
    """The provenance answer for one coarse chunk. `failed_cells()` marks the cells over a failed native
    chunk; every cell is marked for the two sidecar statuses."""

    status: str
    failed_native: frozenset[tuple[int, int]]
    factor: int = 1
    R: int = 0
    C: int = 0
    all_failed: bool = False

    def failed_cells(self) -> np.ndarray:
        out = np.zeros((CHUNK, CHUNK), dtype=bool)
        if self.all_failed:
            out[:] = True
            return out
        for r, c in self.failed_native:
            r0 = (int(r) * CHUNK) // self.factor - self.R * CHUNK
            r1 = ((int(r) + 1) * CHUNK - 1) // self.factor - self.R * CHUNK
            c0 = (int(c) * CHUNK) // self.factor - self.C * CHUNK
            c1 = ((int(c) + 1) * CHUNK - 1) // self.factor - self.C * CHUNK
            r0, c0 = max(r0, 0), max(c0, 0)
            r1, c1 = min(r1, CHUNK - 1), min(c1, CHUNK - 1)
            if r1 >= r0 and c1 >= c0:
                out[r0 : r1 + 1, c0 : c1 + 1] = True
        return out


def check_provenance(
    cfg,
    layer: str,
    edition: str,
    factor: int,
    R: int,
    C: int,
    *,
    rehash: bool = False,
) -> Provenance:
    """Compare every native chunk under the coarse chunk with its sidecar entry.

    Statuses: `no_tile` (no coarse chunk file), `ok`, `mismatch`,
    `sidecar_missing`, `sidecar_unreadable`.
    """
    factor = int(factor)
    if factor <= 1:
        raise ValueError("check_provenance needs a coarse factor > 1")
    _validate_identity(layer, edition)
    store = store_dir(cfg, layer, edition, factor)
    if not _is_store(store) or not _coarse_chunk_path(store, R, C).is_file():
        return Provenance("no_tile", frozenset(), factor, int(R), int(C))
    status, sidecar = _read_sidecar(store, R, C)
    if status == "missing":
        return Provenance("sidecar_missing", frozenset(), factor, int(R), int(C), all_failed=True)
    if status == "unreadable":
        return Provenance("sidecar_unreadable", frozenset(), factor, int(R), int(C), all_failed=True)
    under = _native_chunks_under(vizgrid_identity._list_native_chunks(store_dir(cfg, layer, edition, 1)), R, C, factor)
    failed: set[tuple[int, int]] = set()
    for key, ident in sidecar.items():
        r, c = _parse_sidecar_key(key)
        if r is None:
            continue
        if ident == "damaged":
            failed.add((r, c))
            continue
        if (r, c) not in under:
            failed.add((r, c))
            continue
        if vizgrid_identity.native_identity(cfg, layer, edition, r, c, rehash=rehash) != ident:
            failed.add((r, c))
    for key in under:
        if _sidecar_key(*key) not in sidecar:
            failed.add(key)
    return Provenance("ok" if not failed else "mismatch", frozenset(failed), factor, int(R), int(C))
