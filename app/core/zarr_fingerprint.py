# SPDX-License-Identifier: Apache-2.0
# Adapted from hash_zarr.py in World Resources Institute's GNW Self-Hosted
# Monitoring scripts (https://github.com/wri/gnw-self-hosted-monitoring),
# licensed under Apache-2.0. Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""The integrity fingerprint WRI publishes for each zarr store in its dataset manifest.

The fingerprint is a SHA-256 over every file of the store, in sorted relative-path order: the relative
path and the size of each file, plus the full bytes of the small zarr metadata files. It catches missing,
extra, truncated or wrong-version files and any metadata change (not a same-size bit flip inside a chunk;
copy tools check that during the copy). A local copy whose fingerprint equals the manifest's `hash` holds
the same store.

The algorithm is the one in WRI's `hash_zarr.py` (a verbatim copy is in
`third_party/gnw-self-hosted-monitoring/`); this version takes the file list and a metadata reader as
arguments, so the caller can leave out files the app itself wrote into a downloaded copy.
`tests/core/test_zarr_fingerprint.py` checks that both give the same value for the same store.
"""

from __future__ import annotations

import hashlib
from typing import Callable, Iterable

# Files whose full contents are part of the fingerprint (small metadata); every other file contributes
# only its relative path and size.
META_NAMES = ("zarr.json", ".zarray", ".zattrs", ".zgroup", ".zmetadata")


def fingerprint(entries: Iterable[tuple[str, int]], read_meta: Callable[[str], bytes]) -> str:
    """Hex SHA-256 over (relative path, size) per file, plus the bytes of each metadata file."""
    h = hashlib.sha256()
    for rel, size in sorted(entries, key=lambda e: e[0]):
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        h.update(str(size).encode("ascii"))
        h.update(b"\0")
        if rel.rsplit("/", 1)[-1] in META_NAMES:
            h.update(read_meta(rel))
            h.update(b"\0")
    return h.hexdigest()
