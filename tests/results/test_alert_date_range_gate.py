# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations
import os
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

import duckdb
import pytest

from app.results import dbconnect

# The gate needs a processed display DB, its source polygon file and a config; all three come
# from the environment so the test skips cleanly when they are not available:
#   LUC_ANALYTICS_GATE_DB       display DuckDB that already holds the list
#   LUC_ANALYTICS_GATE_SOURCE   the polygon file that list was built from
#   LUC_ANALYTICS_GATE_CONFIG   config.yaml pointing at the datasets
#   LUC_ANALYTICS_GATE_LIST_ID  list id inside the display DB
#   LUC_ANALYTICS_GATE_LIST_NAME  name given to the list when it is rebuilt (default "Gate list")
LIVE_DB = Path(os.environ.get('LUC_ANALYTICS_GATE_DB', ''))
SOURCE_ZIP = Path(os.environ.get('LUC_ANALYTICS_GATE_SOURCE', ''))
REAL_CONFIG = Path(os.environ.get('LUC_ANALYTICS_GATE_CONFIG', ''))
LIST_ID = os.environ.get('LUC_ANALYTICS_GATE_LIST_ID', 'gate-list')
LIST_NAME = os.environ.get('LUC_ANALYTICS_GATE_LIST_NAME', 'Gate list')
EPOCH = date(2014, 12, 31)


def _configured() -> bool:
    return all(
        os.environ.get(name) and Path(os.environ[name]).exists()
        for name in ('LUC_ANALYTICS_GATE_DB', 'LUC_ANALYTICS_GATE_SOURCE', 'LUC_ANALYTICS_GATE_CONFIG')
    )


@pytest.mark.skipif(
    not _configured(),
    reason='set LUC_ANALYTICS_GATE_DB, LUC_ANALYTICS_GATE_SOURCE and LUC_ANALYTICS_GATE_CONFIG to run',
)
def test_real_engine_backfill_fail_then_pass_isolated_copy(tmp_path):
    work_db = tmp_path / 'demo-real-polygons.build.duckdb'
    shutil.copy2(LIVE_DB, work_db)

    conn = duckdb.connect(str(work_db))
    try:
        list_row = conn.execute(
            'SELECT location_count FROM lists WHERE list_id = ?', [LIST_ID]
        ).fetchone()
        assert list_row is not None
        assert list_row[0] >= 1

        L = conn.execute(
            "SELECT COUNT(*) FROM alerts_results WHERE list_id = ? AND alert_area_ha > 0",
            [LIST_ID],
        ).fetchone()[0]
        assert L >= 1

        floor_str, stamp_str = conn.execute(
            'SELECT MIN(window_start), MAX(window_end) FROM alerts_results WHERE list_id = ?',
            [LIST_ID],
        ).fetchone()
        assert floor_str is not None and stamp_str is not None
        floor_day = (date.fromisoformat(str(floor_str)) - EPOCH).days
        stamp_day = (date.fromisoformat(str(stamp_str)) - EPOCH).days

        # Deterministic neg-control setup: source LIVE_DB may already have bins from prior runs.
        # This isolated copy intentionally starts with no day-bins so the backfill path is real.
        conn.execute('DELETE FROM alert_day_bins WHERE list_id = ?', [LIST_ID])

        pre_count, pre_distinct = conn.execute(
            'SELECT COUNT(*), COUNT(DISTINCT location_id) FROM alert_day_bins WHERE list_id = ?',
            [LIST_ID],
        ).fetchone()
        assert pre_count < L
    finally:
        conn.close()

    subprocess.run(
        [
            sys.executable,
            '-m',
            'app.cli',
            'run',
            str(SOURCE_ZIP),
            '--config',
            str(REAL_CONFIG),
            '--output',
            str(work_db),
            '--list-id',
            LIST_ID,
            '--list-name',
            LIST_NAME,
        ],
        check=True,
    )

    conn = dbconnect.connect(str(work_db), read_only=True, retry_s=2.0)
    try:
        post_count, post_distinct, min_day, max_day = conn.execute(
            '''
            SELECT COUNT(*), COUNT(DISTINCT location_id), MIN(day_number), MAX(day_number)
            FROM alert_day_bins
            WHERE list_id = ?
            ''',
            [LIST_ID],
        ).fetchone()

        assert post_count >= L
        assert post_distinct == L
        assert min_day is not None and max_day is not None
        assert floor_day <= int(min_day) <= int(max_day) <= stamp_day
    finally:
        conn.close()
