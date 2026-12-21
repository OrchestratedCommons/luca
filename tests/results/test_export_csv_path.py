# SPDX-License-Identifier: Apache-2.0
"""export_csv must accept a csv_dir that contains a single quote."""
import os
from datetime import datetime, timezone

import pytest

from app.results import export, store
from app.core.models import AlertsResult, Post2020Result

pytestmark = pytest.mark.register


def test_export_csv_path_with_single_quote(tmp_path):
    run_id = "01JK87H98G867B665544332211"
    years = [2021, 2022]
    con = store.init_db(str(tmp_path / "run.duckdb"), years)
    started = datetime(2026, 2, 1, 10, 0, 0, tzinfo=timezone.utc)
    store.insert_run(con, run_id, "input.zarr", started, started, 1, 0, {"v": "1"})
    store.insert_post2020(
        con, run_id, [Post2020Result(location_id=1, name="Loc 1", status="ok", total_area_ha=1.0)], years
    )
    store.insert_alerts(
        con, run_id, [AlertsResult(location_id=1, name="Loc 1", status="ok", total_area_ha=1.0)]
    )
    out_dir = str(tmp_path / "O'Brien's out")
    try:
        res = export.export_csv(con, run_id, out_dir)
    finally:
        con.close()
    for key in ("post2020", "alerts"):
        assert os.path.dirname(res[key]) == out_dir
        assert os.path.getsize(res[key]) > 0


def test_sql_string_doubles_single_quotes():
    assert export._sql_string("a'b") == "'a''b'"
    assert export._sql_string("plain") == "'plain'"
