# SPDX-License-Identifier: Apache-2.0
"""An item can carry several error codes, in order.

The owner decided that the message conveys every issue an item has, not only the first. This module pins the
three readers that used to reduce a row to one code:

  * the results projection (`queries.classify_error_codes` / `error_codes` on every row);
  * every CSV writer with an explanation cell (the first code leads the machine columns, the explanation
    lists every code as `<number> - <text>`, joined by `; `);
  * the ingest job store (a two-code record survives write/read, and an old NULL row reads as one code).

An old, single-code row still reads exactly as it did: the code list has one entry.

Original to LUC Analytics.
"""
from __future__ import annotations

import csv
import io
import json

import duckdb
import pytest

from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core import engine
from app.core.models import JobRecordRow
from app.ingest import jobstore
from app.results import export, queries
from app.results.integrity import FAILED
from app.results.schema import init_db

pytestmark = pytest.mark.register

LIST_ID = "multi-code-001"
MULTI = "POINT_SIZE_REQUIRED,GEOMETRY_NOT_AREA"
MULTI_MESSAGE = (
    "GeometryProblemError: [POINT_SIZE_REQUIRED,GEOMETRY_NOT_AREA] "
    "Point with no size; Line object"
)


def _mk_conn(tmp_path):
    conn = duckdb.connect(str(tmp_path / "multi.duckdb"))
    init_db(conn)
    conn.execute(
        """
        INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version)
        VALUES (?, 'Several Codes', 0, ['post2020','alerts','ef'], '2026-08-08', 'v1')
        """,
        [LIST_ID],
    )
    return conn


def _insert_post(conn, loc_id: int, *, status: str, error, geometry_geojson=None):
    conn.execute(
        """
        INSERT INTO post2020_results (
            list_id, location_id, load_order, name, status, error, geometry_geojson,
            centroid_lat, centroid_lon, total_area_ha, sbtn_area_ha, jrc_area_ha
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 3.1, -72.2, 100.0, 60.0, 55.0)
        """,
        [LIST_ID, loc_id, loc_id, f"Loc {loc_id}", status, error, geometry_geojson],
    )


def _insert_alert(conn, loc_id: int, *, status: str, error):
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status, error,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES (?, ?, ?, ?, ?, ?, 100.0, 5.0, 2.5, 1.5)
        """,
        [LIST_ID, loc_id, loc_id, f"Loc {loc_id}", status, error],
    )


def _insert_ef(conn, loc_id: int, *, status: str, error):
    conn.execute(
        """
        INSERT INTO ef_results (list_id, location_id, load_order, name, status, error, total_area_ha)
        VALUES (?, ?, ?, ?, ?, ?, 100.0)
        """,
        [LIST_ID, loc_id, loc_id, f"Loc {loc_id}", status, error],
    )


def _parse_csv(text):
    parsed = list(csv.reader(io.StringIO(text)))
    header = parsed[0]
    return [dict(zip(header, row)) for row in parsed[1:]]


def test_a_geometry_problem_message_carries_each_code_in_order():
    problem = engine.GeometryProblemError(["POINT_SIZE_REQUIRED", "GEOMETRY_NOT_AREA"])
    assert str(problem).startswith(f"[{MULTI}] ")
    message = f"GeometryProblemError: {problem}"
    assert queries.classify_error_codes(message) == ["POINT_SIZE_REQUIRED", "GEOMETRY_NOT_AREA"]
    assert queries.classify_error_code(message) == "POINT_SIZE_REQUIRED"


def test_a_two_code_row_projects_both_codes_and_an_export_lists_both(tmp_path, monkeypatch):
    conn = _mk_conn(tmp_path)
    _insert_post(conn, 1, status="error", error=MULTI_MESSAGE)
    try:
        data = queries.get_post2020_results(conn, LIST_ID, gate_display=False)
        row = data["rows"][0]
        assert row["error_code"] == "POINT_SIZE_REQUIRED"
        assert row["error_codes"] == ["POINT_SIZE_REQUIRED", "GEOMETRY_NOT_AREA"]
        assert row["explanation"] == "Point with no size; Line object"

        monkeypatch.setattr(
            export.queries,
            "get_post2020_results",
            lambda *_a, **_k: {**data, "rows": [dict(data["rows"][0])]},
        )
        monkeypatch.setattr(export, "finished_state_map", lambda *_a, **_k: {1: FAILED})
        monkeypatch.setattr(export, "list_completeness", lambda *_a, **_k: ("INCOMPLETE", 0, 1))
        rows = _parse_csv(export.build_post2020_csv(duckdb.connect(":memory:"), LIST_ID, [2021]))
        out = rows[0]
        assert out["error_code"] == "POINT_SIZE_REQUIRED"          # the machine column keeps the first
        assert out["error_number"] == "1002"                        # and so does its standard number
        assert out["explanation"] == "1002 - Point with no size; 1004 - Line object"
    finally:
        conn.close()


OLD_LEGACY_ERROR = "UnsupportedGeometryError: Not a valid polygon"


def _all_tab_rows(conn):
    return {
        "post2020": queries.get_post2020_results(conn, LIST_ID, gate_display=False)["rows"][0],
        "alerts": queries.get_alerts_results(conn, LIST_ID)["rows"][0],
        "ef": queries.get_ef_results(conn, LIST_ID)["rows"][0],
    }


def _stored_errors(conn):
    return tuple(
        conn.execute(
            f"SELECT error FROM {table} WHERE list_id = ? AND location_id = 1", [LIST_ID]
        ).fetchone()[0]
        for table in ("post2020_results", "alerts_results", "ef_results")
    )


@pytest.mark.parametrize(
    "geometry,code,explanation",
    [
        ({"type": "Point", "coordinates": [12.0, 12.0]}, "POINT_SIZE_REQUIRED", "Point with no size"),
        (
            {"type": "LineString", "coordinates": [[10.5, 12.5], [14.5, 12.5]]},
            "GEOMETRY_NOT_AREA",
            "Line object",
        ),
    ],
)
def test_a_stored_legacy_point_or_line_item_gets_its_true_code_on_every_tab(
    tmp_path, geometry, code, explanation
):
    conn = _mk_conn(tmp_path)
    _insert_post(
        conn,
        1,
        status="error",
        error=OLD_LEGACY_ERROR,
        geometry_geojson=json.dumps(geometry),
    )
    _insert_alert(conn, 1, status="error", error=OLD_LEGACY_ERROR)
    _insert_ef(conn, 1, status="error", error=OLD_LEGACY_ERROR)
    try:
        init_db(conn)
        for tab, row in _all_tab_rows(conn).items():
            assert row["error_code"] == code, (tab, row)
            assert row["error_codes"] == [code], (tab, row)
            assert row["explanation"] == explanation, (tab, row)
            assert OLD_LEGACY_ERROR not in row["error"], (tab, row)

        once = _stored_errors(conn)
        init_db(conn)
        assert _stored_errors(conn) == once
    finally:
        conn.close()


def test_the_legacy_rewrite_leaves_success_and_other_error_siblings_alone(tmp_path):
    conn = _mk_conn(tmp_path)
    _insert_post(
        conn,
        1,
        status="error",
        error=OLD_LEGACY_ERROR,
        geometry_geojson=json.dumps({"type": "Point", "coordinates": [12.0, 12.0]}),
    )
    _insert_alert(conn, 1, status="ok", error=None)
    _insert_ef(conn, 1, status="error", error="NoDataInBounds: outside the dataset")
    try:
        init_db(conn)

        alert = conn.execute(
            "SELECT status, error FROM alerts_results WHERE list_id = ? AND location_id = 1",
            [LIST_ID],
        ).fetchone()
        assert alert == ("ok", None)

        ef = conn.execute(
            "SELECT status, error FROM ef_results WHERE list_id = ? AND location_id = 1",
            [LIST_ID],
        ).fetchone()
        assert ef == ("error", "NoDataInBounds: outside the dataset")

        post = queries.get_post2020_results(conn, LIST_ID, gate_display=False)["rows"][0]
        assert post["error_code"] == "POINT_SIZE_REQUIRED"
    finally:
        conn.close()


def test_an_old_unsupported_geometry_row_still_reads_as_one_code(tmp_path):
    conn = _mk_conn(tmp_path)
    _insert_post(conn, 1, status="error", error=OLD_LEGACY_ERROR)
    try:
        row = queries.get_post2020_results(conn, LIST_ID, gate_display=False)["rows"][0]
        assert row["error_code"] == queries.LEGACY_UNCODED
        assert row["error_codes"] == [queries.LEGACY_UNCODED]
        assert row["explanation"] == (
            "This location failed and the reason was not recorded in a form we can classify."
        )
        assert row["error"] == OLD_LEGACY_ERROR
    finally:
        conn.close()


def test_a_legacy_ef_row_without_a_post2020_row_reads_9002_with_its_text_unchanged(tmp_path):
    conn = _mk_conn(tmp_path)
    _insert_ef(conn, 1, status="error", error=OLD_LEGACY_ERROR)
    try:
        init_db(conn)
        row = queries.get_ef_results(conn, LIST_ID)["rows"][0]
        assert row["error_code"] == queries.LEGACY_UNCODED
        assert row["error_codes"] == [queries.LEGACY_UNCODED]
        assert queries.error_number(row["error_code"]) == 9002
        assert row["error"] == OLD_LEGACY_ERROR
    finally:
        conn.close()


def _job_cfg(tmp_path):
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        output=OutputConfig(duckdb_path=str(tmp_path / "jobs.duckdb")),
        ingest=IngestConfig(),
    )


def _create_job(cfg, job_id="multi"):
    jobstore.init_jobstore(cfg)
    jobstore.create_job(
        cfg, job_id=job_id, list_id=LIST_ID, list_name="Several Codes", commodity="cocoa", tmp_path=None
    )


def test_a_two_code_record_survives_the_jobstore_write_and_read(tmp_path):
    cfg = _job_cfg(tmp_path)
    _create_job(cfg)
    jobstore.write_records(cfg, "multi", [
        JobRecordRow(
            load_order=0,
            name="A",
            phase="parse",
            status="error",
            error_code="POINT_SIZE_REQUIRED",
            error_codes=["POINT_SIZE_REQUIRED", "GEOMETRY_NOT_AREA"],
            explanation=MULTI_MESSAGE,
        )
    ])
    out = jobstore.get_records(cfg, "multi")
    assert out[0].error_code == "POINT_SIZE_REQUIRED"
    assert out[0].error_codes == ["POINT_SIZE_REQUIRED", "GEOMETRY_NOT_AREA"]


def test_a_null_error_codes_row_reads_as_its_one_error_code(tmp_path):
    cfg = _job_cfg(tmp_path)
    _create_job(cfg)
    path = jobstore.jobstore_path(cfg)
    con = duckdb.connect(path)
    con.execute(
        """
        INSERT INTO upload_job_records
        (job_id, load_order, name, phase, status, error_code, error_codes, explanation, warnings)
        VALUES ('multi', 0, 'A', 'parse', 'error', 'SIZE_VALUE_INVALID', NULL, 'bad size', NULL)
        """
    )
    con.close()
    out = jobstore.get_records(cfg, "multi")
    assert out[0].error_codes == ["SIZE_VALUE_INVALID"]
