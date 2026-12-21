# SPDX-License-Identifier: Apache-2.0

"""The viz-tile compressor is safe under concurrent threads.

python-zstandard compressor objects are NOT thread-safe. The viz/cells route (`GET
/api/lists/{id}/viz/cells`) compresses each tile on a `run_in_threadpool` thread; a single
module-level `ZstdCompressor` shared across those threads corrupts the heap (`ZstdError: cannot
compress: Src size is incorrect` 500s, then `free(): invalid pointer` and a SIGSEGV abort).
`render._viz_tile_compress` hands each thread its own compressor, and
`test_viz_tile_compress_round_trips_under_threads` aborts the interpreter if that is undone.
"""
from __future__ import annotations

import threading

import numpy as np
import zstandard

from app.api.routers import render

WORKERS = 8
PER_WORKER = 120


def _payloads() -> list[bytes]:
    """Many varied-size payloads, the same shape the route compresses (u16 wire words)."""
    rng = np.random.default_rng(20261014)
    out: list[bytes] = []
    for _ in range(WORKERS * PER_WORKER):
        n = int(rng.integers(1, 200_000))
        out.append(rng.integers(0, 4, n, dtype=np.uint16).tobytes())
    return out


def test_viz_tile_compress_matches_a_fresh_compressor() -> None:
    """The wire bytes are unchanged: same default level/params as a fresh `ZstdCompressor`."""
    payload = np.arange(0, 4096, dtype="<u2").tobytes()
    assert render._viz_tile_compress(payload) == zstandard.ZstdCompressor().compress(payload)


def test_viz_tile_compress_round_trips_under_threads() -> None:
    """8 threads, varied sizes: every output decompresses to its input, no exception."""
    payloads = _payloads()
    errors: list[str] = []
    lock = threading.Lock()

    def work(mine: list[bytes]) -> None:
        # A decompressor per thread too: python-zstandard objects are never shared across threads.
        dctx = zstandard.ZstdDecompressor()
        try:
            for raw in mine:
                out = render._viz_tile_compress(raw)
                assert dctx.decompress(out) == raw
        except BaseException as exc:  # noqa: BLE001 — report, never hide
            with lock:
                errors.append(repr(exc))

    workers = [
        threading.Thread(target=work, args=(payloads[i::WORKERS],)) for i in range(WORKERS)
    ]
    for thread in workers:
        thread.start()
    for thread in workers:
        thread.join()

    assert errors == []
