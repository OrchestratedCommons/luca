# SPDX-License-Identifier: Apache-2.0

"""Publishing native chunks: the barrier, the epoch, the locks and the chunk codec.

The clear barrier, epoch and per-chunk locks that make a chunk publish atomic against a clear, the codec
that encodes and decodes a chunk, the atomic chunk-file publish, and creation of a native store.
"""
from __future__ import annotations

import os
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Mapping

import numpy as np
import zarr

from app import tier_contract
from app.core import hydrate
from app.core.vizgrid_coarse import COARSE_DTYPE, COARSE_FILL, LaneLayout
from app.core.vizgrid_identity import _seed_identity
from app.core.vizgrid_native import _is_store, _read_store_attrs
from app.core.vizgrid_store import (
    CHUNK, _create_lock_path, LAYER_CFG_KEYS, lock_path, NATIVE_DTYPE, NATIVE_ENCODING, NATIVE_FILL,
    SourceExtent, store_dir, _StoreMismatch, _validate_identity, VIZGRID_CONTRACT,
)


# ── the barrier, the epoch, the locks ────────────────────────────────────────────────────────────────────


class _Barrier:
    """A writer-preferring reader-writer lock (one per (layer, edition)).

    Writer preference is what keeps a Clear from being starved by a stream of publishes: a new reader waits
    while a writer is waiting.
    """

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._readers = 0
        self._writer = False
        self._waiting_writers = 0

    @contextmanager
    def shared(self) -> Iterator[None]:
        with self._cond:
            while self._writer or self._waiting_writers:
                self._cond.wait()
            self._readers += 1
        try:
            yield
        finally:
            with self._cond:
                self._readers -= 1
                if self._readers == 0:
                    self._cond.notify_all()

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        with self._cond:
            self._waiting_writers += 1
            while self._writer or self._readers:
                self._cond.wait()
            self._waiting_writers -= 1
            self._writer = True
        try:
            yield
        finally:
            with self._cond:
                self._writer = False
                self._cond.notify_all()


_registry_guard = threading.Lock()
_barriers: dict[tuple[str, str], _Barrier] = {}
_chunk_locks: dict[tuple[str, str, int, int, int], list] = {}  # key -> [lock, holders and waiters]
_epochs: dict[tuple[str, str], int] = {}


def _barrier_for(layer: str, edition: str) -> _Barrier:
    with _registry_guard:
        barrier = _barriers.get((layer, edition))
        if barrier is None:
            barrier = _Barrier()
            _barriers[(layer, edition)] = barrier
        return barrier


class _ChunkSlot:
    """A chunk's in-process lock, held through a reference count so the registry keeps an entry only while a
    publish or clear holds or awaits it. Chunk keys are many and never repeat after a clear, so a lock kept for
    life would grow the map without bound."""

    __slots__ = ("_key",)

    def __init__(self, key: tuple[str, str, int, int, int]) -> None:
        self._key = key

    def __enter__(self) -> "_ChunkSlot":
        with _registry_guard:
            entry = _chunk_locks.get(self._key)
            if entry is None:
                entry = _chunk_locks[self._key] = [threading.Lock(), 0]
            entry[1] += 1
        entry[0].acquire()
        return self

    def __exit__(self, *exc_info) -> None:
        with _registry_guard:
            entry = _chunk_locks[self._key]
            entry[0].release()
            entry[1] -= 1
            if entry[1] == 0:
                del _chunk_locks[self._key]


def _chunk_lock_for(layer: str, edition: str, factor: int, R: int, C: int) -> _ChunkSlot:
    return _ChunkSlot((layer, edition, int(factor), int(R), int(C)))


def current_epoch(layer: str, edition: str) -> int:
    """The clear epoch of (layer, edition). In-process state: it starts at 0 for a fresh process."""
    _validate_identity(layer, edition)
    with _registry_guard:
        return _epochs.get((layer, edition), 0)


def _bump_epoch(layer: str, edition: str) -> int:
    with _registry_guard:
        value = _epochs.get((layer, edition), 0) + 1
        _epochs[(layer, edition)] = value
        return value


@contextmanager
def publish_slot(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> Iterator[None]:
    """One chunk publish's slot: barrier shared + in-process chunk lock + `hydrate._file_lock`."""
    _validate_identity(layer, edition)
    with _barrier_for(layer, edition).shared():
        with _chunk_lock_for(layer, edition, factor, R, C):
            with hydrate._file_lock(lock_path(cfg, layer, edition, factor, R, C)):
                yield


@contextmanager
def exclusive_clear(layer: str, edition: str) -> Iterator[None]:
    """The clear barrier, exclusive; bumps the epoch on entry so a running pass publishes nothing more.

    In-process state only; it touches no disk.
    """
    _validate_identity(layer, edition)
    with _barrier_for(layer, edition).exclusive():
        _bump_epoch(layer, edition)
        yield


# ── publishing ───────────────────────────────────────────────────────────────────────────────────────────


_PIPELINE = None


_pipeline_guard = threading.Lock()


def _codec_pipeline():
    """The ONE codec pipeline the store declares: bytes + zstd level 3 with checksum on.

    `zarr.core` is zarr's own internal surface; `requirements.lock` pins zarr==3.2.1, and the pipeline is
    built from the SAME codec objects the array metadata declares, so a chunk written here is byte-identical
    to one zarr itself would write.
    """
    global _PIPELINE
    if _PIPELINE is None:
        from zarr.core.codec_pipeline import BatchedCodecPipeline

        _PIPELINE = BatchedCodecPipeline.from_codecs(
            [zarr.codecs.BytesCodec(), zarr.codecs.ZstdCodec(level=3, checksum=True)]
        )
    return _PIPELINE


def _encode_chunk(layer: str, chunk: np.ndarray) -> bytes:
    """The native chunk's bytes: the one dtype/fill pair of the native table."""
    return _encode_chunk_dtype(NATIVE_DTYPE[layer], NATIVE_FILL[layer], chunk)


def _encode_chunk_dtype(dtype_name: str, fill_value, chunk: np.ndarray) -> bytes:
    """Encode one chunk with the store's one codec pipeline (bytes + zstd level 3, checksum on).

    Shared by the native (u8/u16) and coarse (u32) tiers so both declare the SAME pipeline the
    array metadata carries. `zarr.core` is zarr's own internal surface (see `_codec_pipeline`).
    """
    from zarr.core.array_spec import ArraySpec
    from zarr.core.buffer import cpu
    from zarr.core.config import config as zarr_config
    from zarr.core.dtype import parse_dtype
    from zarr.core.sync import sync

    with _pipeline_guard:
        pipeline = _codec_pipeline()
    dtype = parse_dtype(np.dtype(dtype_name), zarr_format=3)
    spec = ArraySpec(
        shape=chunk.shape,
        dtype=dtype,
        fill_value=np.dtype(dtype_name).type(fill_value),
        config=zarr_config,
        prototype=cpu.buffer_prototype,
    )
    buffer = cpu.buffer_prototype.nd_buffer.from_ndarray_like(np.ascontiguousarray(chunk))
    encoded = sync(pipeline.encode([(buffer, spec)]))
    return encoded[0].to_bytes()


def _decode_chunk_dtype(dtype_name: str, fill_value, payload: bytes, shape) -> np.ndarray:
    """Decode one chunk-file payload with the store's ONE codec pipeline, the exact inverse of
    `_encode_chunk_dtype`, so a job tile (the chunk file's bytes) reads back as the chunk file would."""
    from zarr.core.array_spec import ArraySpec
    from zarr.core.buffer import cpu
    from zarr.core.config import config as zarr_config
    from zarr.core.dtype import parse_dtype
    from zarr.core.sync import sync

    with _pipeline_guard:
        pipeline = _codec_pipeline()
    dtype = parse_dtype(np.dtype(dtype_name), zarr_format=3)
    spec = ArraySpec(
        shape=shape,
        dtype=dtype,
        fill_value=np.dtype(dtype_name).type(fill_value),
        config=zarr_config,
        prototype=cpu.buffer_prototype,
    )
    buffer = cpu.buffer_prototype.buffer.from_bytes(bytes(payload))
    decoded = sync(pipeline.decode([(buffer, spec)]))
    return np.asarray(decoded[0].as_ndarray_like())


def _decode_native_chunk(layer: str, payload: bytes) -> np.ndarray:
    """One job native tile's pixels."""
    return _decode_chunk_dtype(NATIVE_DTYPE[layer], NATIVE_FILL[layer], payload, (CHUNK, CHUNK))


def _decode_coarse_chunk(payload: bytes, layout: LaneLayout) -> np.ndarray:
    """One job coarse tile's lanes."""
    return _decode_chunk_dtype(
        COARSE_DTYPE, COARSE_FILL, payload, (CHUNK, CHUNK, len(layout.names))
    )


def _publish_chunk_file(store: Path, R: int, C: int, chunk: np.ndarray, layer: str) -> None:
    """One chunk publish: tmp + fsync + EXACTLY ONE `os.replace` onto the chunk path."""
    target = store / "c" / str(int(R)) / str(int(C))
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = _encode_chunk(layer, chunk)
    tmp = target.with_name(f"{target.name}.tmp")
    with open(tmp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, target)
    hydrate._fsync_dir(target.parent)
    _seed_identity(target, payload)


def _identity_mismatch(attrs: Mapping, layer: str, edition: str) -> str | None:
    """The mismatch compares the IDENTITY attrs only: never `created_at`, never `snapshot_id`
    (which has its own outcome token)."""
    expected = {
        "vizgrid_contract": VIZGRID_CONTRACT,
        "layer": layer,
        "edition": edition,
        "factor": 1,
        "cfg_key": LAYER_CFG_KEYS[layer],
        "encoding": NATIVE_ENCODING[layer],
    }
    for key, value in expected.items():
        if attrs.get(key) != value:
            return f"store attr {key}={attrs.get(key)!r} != {value!r}"
    return None


def _extent_mismatch(attrs: Mapping, extent: SourceExtent) -> str | None:
    expected = {
        "row_offset": extent.row_offset,
        "col_offset": extent.col_offset,
        "src_rows": extent.src_rows,
        "src_cols": extent.src_cols,
    }
    for key, value in expected.items():
        if attrs.get(key) != value:
            return f"store attr {key}={attrs.get(key)!r} != {value!r}"
    return None


def _create_store(cfg, layer: str, edition: str, extent: SourceExtent, snapshot_id: str | None) -> None:
    """Create the native store once, serialized under a store-level file lock.

    A second creator finds the store and VERIFIES its attrs instead of writing a second zarr.json.
    """
    store = store_dir(cfg, layer, edition, 1)
    with hydrate._file_lock(_create_lock_path(cfg, layer, edition, 1)):
        if _is_store(store):
            attrs = _read_store_attrs(store)
            if attrs is None:
                raise _StoreMismatch(f"existing store at {store} has no readable attrs")
            mismatch = _identity_mismatch(attrs, layer, edition) or _extent_mismatch(attrs, extent)
            if mismatch:
                raise _StoreMismatch(mismatch)
            return
        zarr.create_array(
            store=str(store),
            shape=(tier_contract.LATTICE_ROWS, tier_contract.LATTICE_COLS),
            chunks=(CHUNK, CHUNK),
            dtype=np.dtype(NATIVE_DTYPE[layer]),
            fill_value=NATIVE_FILL[layer],
            zarr_format=3,
            compressors=zarr.codecs.ZstdCodec(level=3, checksum=True),
            attributes={
                "vizgrid_contract": VIZGRID_CONTRACT,
                "layer": layer,
                "edition": edition,
                "factor": 1,
                "cfg_key": LAYER_CFG_KEYS[layer],
                "row_offset": extent.row_offset,
                "col_offset": extent.col_offset,
                "src_rows": extent.src_rows,
                "src_cols": extent.src_cols,
                "snapshot_id": snapshot_id,
                "encoding": NATIVE_ENCODING[layer],
                "created_at": datetime.now(timezone.utc).isoformat(),
            },
            overwrite=False,
        )
