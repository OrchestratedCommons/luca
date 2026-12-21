# SPDX-License-Identifier: Apache-2.0

"""Native chunk identity and the damage memo.

Bounded in-process memos keyed by a file's stat signature give a cheap `sha16` identity for native chunks
and remember chunk files that could not be decoded. Also lists the native chunk files of a store.
"""
from __future__ import annotations

import hashlib
import os
import threading
from pathlib import Path

from app.core.vizgrid_store import CHUNK, store_dir, _validate_identity


# ── native identity and the damage memo ──────────────────────────────────────────────────────────────────

_identity_memo: dict[str, tuple[int, int, int, int, str]] = {}


_damaged_memo: dict[str, tuple[int, int, int, int]] = {}
_memo_guard = threading.Lock()
_MEMO_MAX = 65536


def _memo_store(memo: dict, key: str, value) -> None:
    """The memos stay bounded; a full one is dropped and rebuilt on demand (correct, slower)."""
    with _memo_guard:
        if len(memo) >= _MEMO_MAX:
            memo.clear()
        memo[key] = value


def _mark_damaged(path: Path) -> None:
    """Remember the stat signature of a chunk that could not be decoded, so a later pass can tell
    "the same damaged bytes" from "the bytes changed" without re-publishing the tile every pass."""
    try:
        st = path.stat()
    except OSError:
        return
    _memo_store(_damaged_memo, str(path), (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns))


def _still_damaged(path: Path) -> bool:
    """True when the chunk is the very bytes that could not be decoded last time."""
    try:
        st = path.stat()
    except OSError:
        return False
    with _memo_guard:
        record = _damaged_memo.get(str(path))
    return record == (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def _seed_identity(path: Path, payload: bytes) -> None:
    """The writer already holds the bytes, so the memo is filled at publish with no extra read."""
    try:
        st = path.stat()
    except OSError:
        return
    sha = hashlib.sha256(payload).hexdigest()[:16]
    _memo_store(
        _identity_memo, str(path), (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, sha)
    )


def native_identity(cfg, layer: str, edition: str, r: int, c: int, *, rehash: bool = False) -> str:
    """`sha16` of a native chunk file, `"absent"` or `"unreadable"`.

    The memo is keyed by the four stat fields (inode, size, mtime_ns, ctime_ns); any change re-hashes.
    `rehash=True` always reads the bytes, so a poisoned memo entry is caught.
    """
    _validate_identity(layer, edition)
    path = store_dir(cfg, layer, edition, 1) / "c" / str(int(r)) / str(int(c))
    if not path.is_file():
        return "absent"
    try:
        st = path.stat()
    except OSError:
        return "unreadable"
    key = str(path)
    if not rehash:
        with _memo_guard:
            record = _identity_memo.get(key)
        if record is not None and record[:4] == (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns):
            return record[4]
    try:
        payload = path.read_bytes()
    except OSError:
        return "unreadable"
    sha = hashlib.sha256(payload).hexdigest()[:16]
    _memo_store(_identity_memo, key, (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, sha))
    return sha


def _list_native_chunks(store: Path) -> dict[tuple[int, int], Path]:
    """Every present native chunk file, keyed by (R, C). Cost is proportional to files, never area."""
    base = store / "c"
    out: dict[tuple[int, int], Path] = {}
    if not base.is_dir():
        return out
    for dirpath, _dirnames, filenames in os.walk(base):
        for name in filenames:
            if name.endswith(".tmp"):
                continue
            path = Path(dirpath) / name
            parts = path.relative_to(base).parts
            if len(parts) != 2:
                continue
            try:
                out[(int(parts[0]), int(parts[1]))] = path
            except ValueError:
                continue
    return out


def _native_chunks_under(native_files, R: int, C: int, factor: int) -> dict:
    """The native chunks under coarse chunk (R, C): native chunk rows/cols [R*f, (R+1)*f)."""
    r0, r1 = int(R) * factor, (int(R) + 1) * factor - 1
    c0, c1 = int(C) * factor, (int(C) + 1) * factor - 1
    return {key: path for key, path in native_files.items() if r0 <= key[0] <= r1 and c0 <= key[1] <= c1}


def _native_chunks_under_cell(present, cell, factor: int) -> list[tuple[int, int]]:
    """The PRESENT native chunks a single coarse cell spans (opt-in factors can span several).

    The cell's native chunk keys are computed from its own span and probed against `present`
    (the present chunks under THIS coarse chunk); the cost is the cell's span, never the size of
    the native store, so a first pass is not `cells x all native files`.
    """
    r0, r1 = cell[0] * factor, (cell[0] + 1) * factor - 1
    c0, c1 = cell[1] * factor, (cell[1] + 1) * factor - 1
    nr0, nr1 = r0 // CHUNK, r1 // CHUNK
    nc0, nc1 = c0 // CHUNK, c1 // CHUNK
    return [
        (rr, cc)
        for rr in range(nr0, nr1 + 1)
        for cc in range(nc0, nc1 + 1)
        if (rr, cc) in present
    ]


def _cells_over_native(r: int, c: int, factor: int, R: int, C: int) -> set[tuple[int, int]]:
    """The coarse cells of chunk (R, C) that a native chunk (r, c) touches."""
    r0 = (int(r) * CHUNK) // factor
    r1 = ((int(r) + 1) * CHUNK - 1) // factor
    c0 = (int(c) * CHUNK) // factor
    c1 = ((int(c) + 1) * CHUNK - 1) // factor
    return {(rr, cc) for rr in range(r0, r1 + 1) for cc in range(c0, c1 + 1)}
