# SPDX-License-Identifier: Apache-2.0
"""Capture the CSV data rows (the table under the comment block) as a byte baseline.

Run from a checkout of the commit whose output is being pinned; writes one JSON file of the three unified exports of
a deterministically seeded list. `tests/results/test_csv_comment_cells.py` compares the current writer's default
(comma) output against it, so a change to the data rows — as opposed to the comment lines — cannot pass unnoticed.

    python scripts/capture_csv_body_baseline.py <output.json>
"""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from app.results import attribution, dbconnect, export
from app.results.seed import seed_synthetic

YEARS = [2021, 2022, 2023, 2024, 2025]
# The only volatile field of the table is the analysis date, which the seed stamps with the wall clock.
PROCESSED_DATE = "2026-01-15"


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory() as tmp:
        db = str(Path(tmp) / "baseline.duckdb")
        seed_synthetic(db, list_id="demo-001", n=20, processed_date=PROCESSED_DATE)
        conn = dbconnect.connect(db, read_only=True, retry_s=2.0)
        try:
            out = {}
            for name, kwargs in (
                ("post2020", {"analysis": "post2020"}),
                ("alerts", {"analysis": "alerts"}),
                ("detail", {"analysis": "detail", "loc_id": 1}),
            ):
                payload = export.unified_csv_bytes(conn, "demo-001", years=YEARS, **kwargs)
                out[name] = attribution.strip_csv_block(payload.decode("utf-8"))
        finally:
            conn.close()
    Path(argv[1]).write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {argv[1]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
