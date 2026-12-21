# SPDX-License-Identifier: Apache-2.0
"""Every List's recorded run provenance with its name: the one read the version settings page uses.

Kept beside `queries` rather than inside it because `queries.py` is at its file-size limit."""
from __future__ import annotations


def get_list_records(conn) -> list[tuple[str, str, str | None]]:
    """`(list_id, name, dataset_version)` for every List: the raw stored record, parsed by `vintage.recorded_version`."""
    return [(str(r[0]), str(r[1]), r[2]) for r in conn.execute("SELECT list_id, name, dataset_version FROM lists").fetchall()]
