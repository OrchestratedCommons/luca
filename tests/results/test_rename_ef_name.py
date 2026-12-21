# SPDX-License-Identifier: Apache-2.0
"""Renaming a location also renames it in the emissions-factor results and the EF CSV; a list without EF still renames."""
from __future__ import annotations

import csv
import io
import sys
from pathlib import Path

import pytest

from app.results import attribution, dbconnect, export, queries
from tests.ef_support import YEARS, seed_ef_list

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fixtures"))
import generate_synthetic_web_fixtures as gen  # noqa: E402

LIST = gen.EF_LIST_ID


@pytest.fixture
def conn(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, **gen.ef_seed(), provenance=(gen.EF_DATE, gen.EF_VERSION))
    c = dbconnect.connect(demo_db, retry_s=2.0)
    yield c
    c.close()


def test_rename_reaches_ef_results_and_the_ef_csv(conn):
    assert queries.update_location(conn, LIST, 1, name="Renamed parcel") is True
    rows = {r["location_id"]: r for r in queries.get_ef_results(conn, LIST)["rows"]}
    assert rows[1]["name"] == "Renamed parcel"
    assert all(r["name"] != "Renamed parcel" for i, r in rows.items() if i != 1)
    text = attribution.strip_csv_block(
        export.unified_csv_bytes(conn, LIST, "ef", YEARS).decode("utf-8")).lstrip("﻿")
    names = {r["location_id"]: r["location_name"] for r in csv.DictReader(io.StringIO(text))}
    assert names["1"] == "Renamed parcel"


def test_rename_in_a_list_without_ef_still_renames(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "no-ef", **gen.ef_seed(), analyses=("post2020", "alerts"))
    c = dbconnect.connect(demo_db, retry_s=2.0)
    try:
        assert c.execute("SELECT count(*) FROM ef_results WHERE list_id = 'no-ef'").fetchone()[0] == 0
        assert queries.update_location(c, "no-ef", 1, name="Plain") is True
        assert c.execute("SELECT name FROM post2020_results WHERE list_id = 'no-ef' AND location_id = 1"
                         ).fetchone()[0] == "Plain"
    finally:
        c.close()
