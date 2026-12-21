# SPDX-License-Identifier: Apache-2.0

"""The compact per-row version stamp of the CSV export.

`post2020_dataset_version` and `alerts_dataset_version` used to carry the run's whole `dataset_versions` JSON, about
2.3 KB in every row and every export: unreadable in a spreadsheet, and a second copy of a statement the export
already ships in its `.data-used.csv` sidecar. The cell now carries a short stamp that KEYS INTO that sidecar:

    recorded=<ISO-8601 timestamp or empty> | data-used: <dataset>=<version_id> | <dataset>=<version_id> | ...

Each `<dataset>=<version_id>` pair names exactly one row of the companion sidecar (matched on its `dataset` and
`version_id` columns); the full statement — date, date kind, local or S3, profile, currency at run time, hash,
location — lives ONLY there. That holds for a run recorded BEFORE vintage markers existed too: its per-dataset record
still names the version, date, source kind, location and hash, so the cell carries the same stamp (with an empty
`recorded=`) and those facts are written into the sidecar rows for the datasets it read — the same information,
once, where a reader can join it. A value that is not a JSON record at all (the synthetic demo list's label) is
passed through unchanged: it points at no sidecar row, and replacing it with an empty stamp would hide it.

Original to LUC Analytics.
"""
from __future__ import annotations

from app.results import vintage

STAMP_JOIN_MARKER = "data-used: "


def parse_stamp(stamp: str) -> tuple[str | None, dict[str, str]]:
    """Read a stamp back: the recording timestamp (None when the run recorded none) and the join pairs.

    Raises ValueError on a value that is not a stamp, so a reader never mistakes a legacy passthrough value for one.
    """
    head, marker, rest = str(stamp).partition(" | " + STAMP_JOIN_MARKER)
    if not marker or not head.startswith("recorded="):
        raise ValueError(f"not a dataset version stamp: {stamp!r}")
    recorded_at = head[len("recorded="):] or None
    pairs: dict[str, str] = {}
    for part in rest.split(" | "):
        if not part:
            continue
        key, sep, value = part.partition("=")
        if not sep or not key:
            raise ValueError(f"malformed dataset version stamp pair {part!r}")
        pairs[key] = value
    return recorded_at, pairs


def dataset_version_stamp(dataset_version, *, ef: bool = False) -> str:
    """The CSV cell for a run's `dataset_versions`: the compact stamp that keys into the sidecar, or the stored value
    unchanged when it is not a per-dataset record at all (a marker such as the demo list's `demo-synthetic-v1`, or
    nothing)."""
    # `ef`: the EF CSV names the same subset as its sidecar and the EF PDF block (`vintage.ef_data_used`)
    du = (vintage.ef_data_used if ef else vintage.data_used)(dataset_version, legacy=True)
    if not du["datasets"]:
        # Nothing to point at. A JSON record that names no dataset carries no detail to lose, so it is written as an
        # empty cell rather than as the two characters of its braces.
        if dataset_version is None or vintage.parse_versions(dataset_version) is not None:
            return ""
        return str(dataset_version)
    pairs = " | ".join(f"{d['dataset']}={d.get('version_id') or ''}" for d in du["datasets"])
    return f"recorded={du.get('recorded_at') or ''} | {STAMP_JOIN_MARKER}{pairs}"
