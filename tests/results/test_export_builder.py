# SPDX-License-Identifier: Apache-2.0
"""Tests for the CSV export builders and their golden outputs.

Covers header layouts, null handling in detail rows, the hash-locked alerts CSV
and date-scoped alert exports.
"""
from app.results import dbconnect  # in-process opens share the app's configuration
import pytest
import math
import hashlib
import duckdb
from app.results import export
from app.results.alerts_dates import alert_day_number_from_iso, iso_from_alert_day_number
from app.results.drivers import DRIVER_KEYS
from app.results.seed import seed_synthetic
from app.results import attribution

pytestmark = pytest.mark.register

YEARS_DEFAULT = [2021, 2022, 2023, 2024, 2025]

LIST_COMPLETENESS_COLUMNS = ["list_status", "list_locations_computed", "list_locations_total"]

CANONICAL_POST2020_HEADER = (
    ["location_id", "location_name", "load_order", "status",
     "centroid_lat", "centroid_lon",
     "post2020_analysis_date", "post2020_dataset_version",
     "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
     "sbtn_flag", "jrc_flag",
     "sbtn_loss_ha_post2020"] + [f"sbtn_loss_ha_{y}" for y in YEARS_DEFAULT] +
    ["jrc_loss_ha_post2020"]  + [f"jrc_loss_ha_{y}"  for y in YEARS_DEFAULT] +
    [f"driver_{k}_ha" for k in DRIVER_KEYS] +
    ["dominant_driver", "dominant_share", "dominant_is_mixed", "dominant_is_none",
     "error_code", "error_number", "explanation", "finished_state"] + LIST_COMPLETENESS_COLUMNS
)

CANONICAL_ALERTS_HEADER = [
    "location_id", "location_name", "load_order", "status",
    "centroid_lat", "centroid_lon",
    "alerts_analysis_date", "alerts_dataset_version",
    "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
    "sbtn_flag", "jrc_flag",
    "alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha",
    "window_start", "window_end",
    "error_code", "error_number", "explanation", "finished_state",
    *LIST_COMPLETENESS_COLUMNS,
]

CANONICAL_DETAIL_HEADER = (
    ["location_id", "location_name", "load_order", "status",
     "centroid_lat", "centroid_lon",
     "post2020_analysis_date", "post2020_dataset_version",
     "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
     "sbtn_flag", "jrc_flag",
     "sbtn_loss_ha_post2020"] + [f"sbtn_loss_ha_{y}" for y in YEARS_DEFAULT] +
    ["jrc_loss_ha_post2020"]  + [f"jrc_loss_ha_{y}"  for y in YEARS_DEFAULT] +
    [f"driver_{k}_ha" for k in DRIVER_KEYS] +
    ["dominant_driver", "dominant_share", "dominant_is_mixed", "dominant_is_none",
     "alerts_analysis_date", "alerts_dataset_version",
     "alert_area_ha", "alert_sbtn_area_ha", "alert_jrc_area_ha",
     "window_start", "window_end", "annotation"] + LIST_COMPLETENESS_COLUMNS
)


def test_post2020_header_exact_order(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        header = csv_str.split("\r\n")[0].split(",")
        assert header == CANONICAL_POST2020_HEADER
    finally:
        conn.close()


def test_alerts_header_exact_order(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_alerts_csv(conn, "demo-001", YEARS_DEFAULT)
        header = csv_str.split("\r\n")[0].split(",")
        assert header == CANONICAL_ALERTS_HEADER
    finally:
        conn.close()


def test_detail_header_exact_order_ends_with_annotation(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_location_detail_csv(conn, "demo-001", 1, YEARS_DEFAULT)
        header = csv_str.split("\r\n")[0].split(",")
        assert header == CANONICAL_DETAIL_HEADER
        assert header[-4] == "annotation"
        assert header[-3:] == LIST_COMPLETENESS_COLUMNS
    finally:
        conn.close()


def test_csv_ha_rounds_4dp():
    assert export.csv_ha(1.23456789) == 1.2346
    assert export.csv_cell(export.csv_ha(0.00025)) == "0.0003"
    assert export.csv_cell(export.csv_ha(0.00015)) == "0.0002"


def test_num_string_semantics():
    assert export.csv_cell(export.csv_ha(1.2)) == "1.2"
    assert export.csv_cell(export.csv_ha(5)) == "5"
    assert export.csv_cell(export.csv_ha(5.0)) == "5"


def test_centroid_raw_precision(tmp_path):
    # Centroids should never go through rounding (stay raw)
    db_path = str(tmp_path / "centroid.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " centroid_lat, centroid_lon, total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('demo-001', 1, 1, 'Loc1', 'ok', 1.23456789, 2.34567890, 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, "
        " processed_date, dataset_version) "
        "VALUES ('demo-001', 'Demo List', 1, ['post2020'], '2026-07-06', 'v1')"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        lat_idx = header.index("centroid_lat")
        lon_idx = header.index("centroid_lon")
        assert row[lat_idx] == "1.23456789"
        assert row[lon_idx] == "2.3456789"
    finally:
        conn.close()


def test_sbtn_jrc_flag_from_area_gt_zero(tmp_path):
    db_path = str(tmp_path / "flags.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('flag-test', 1, 1, 'flag_loc', 'ok', 100, 15.5, 0.0, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, "
        " processed_date, dataset_version) "
        "VALUES ('flag-test', 'Flags List', 1, ['post2020'], '2026-07-06', 'v1')"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "flag-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        sbtn_flag_idx = header.index("sbtn_flag")
        jrc_flag_idx = header.index("jrc_flag")
        assert row[sbtn_flag_idx] == "true"
        assert row[jrc_flag_idx] == "false"
    finally:
        conn.close()


def test_provenance_columns_from_db(tmp_path):
    db_path = str(tmp_path / "prov.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('prov-test', 1, 1, 'prov_loc', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, "
        " processed_date, dataset_version) "
        "VALUES ('prov-test', 'Prov List', 1, ['post2020'], '2026-07-06', 'v1.2.3')"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "prov-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        pd_idx = header.index("post2020_analysis_date")
        dv_idx = header.index("post2020_dataset_version")
        assert row[pd_idx] == "2026-07-06"
        assert row[dv_idx] == "v1.2.3"
    finally:
        conn.close()


def test_empty_provenance_when_absent(tmp_path):
    db_path = str(tmp_path / "no-prov.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('noprov-test', 1, 1, 'noprov_loc', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, "
        " processed_date, dataset_version) "
        "VALUES ('noprov-test', 'NoProv List', 1, ['post2020'], NULL, NULL)"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "noprov-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        pd_idx = header.index("post2020_analysis_date")
        dv_idx = header.index("post2020_dataset_version")
        assert row[pd_idx] == ""
        assert row[dv_idx] == ""
    finally:
        conn.close()


def test_null_dominant_share_empty_cell(tmp_path):
    db_path = str(tmp_path / "null-share.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('nullshare-test', 1, 1, 'nullshare_loc', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('nullshare-test', 'Null Share List', 1, ['post2020'])"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "nullshare-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        share_idx = header.index("dominant_share")
        assert row[share_idx] == ""
    finally:
        conn.close()


def test_rfc4180_quoting(tmp_path):
    db_path = str(tmp_path / "quote.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('quote-test', 1, 1, 'Acme, Inc.', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('quote-test', 'Quote List', 1, ['post2020'])"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "quote-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        row = lines[1]
        assert '"Acme, Inc."' in row
    finally:
        conn.close()


def test_crlf_line_endings_no_trailing(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        assert "\r\n" in csv_str
        assert not csv_str.endswith("\r\n")
    finally:
        conn.close()


def test_empty_list_header_only(tmp_path):
    db_path = str(tmp_path / "empty-list.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('empty-list', 'Empty List', 0, ['post2020'])"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "empty-list", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        assert len(lines) == 1
        assert lines[0].startswith("location_id")
    finally:
        conn.close()


def test_year_columns_grouped_baseline_first(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        header = csv_str.split("\r\n")[0].split(",")
        assert "sbtn_loss_ha_post2020" in header
        post2020_idx = header.index("sbtn_loss_ha_post2020")
        year_idx = header.index("sbtn_loss_ha_2021")
        assert post2020_idx < year_idx
    finally:
        conn.close()


def test_detail_no_alerts_empty_alert_cells(tmp_path):
    db_path = str(tmp_path / "detail-no-alerts.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('detail-no-alerts', 1, 1, 'detail_loc', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('detail-no-alerts', 'Detail No Alerts List', 1, ['post2020'])"
    )
    try:
        csv_str = export.build_location_detail_csv(conn, "detail-no-alerts", 1, YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        alert_idx = header.index("alert_area_ha")
        sbtn_idx = header.index("alert_sbtn_area_ha")
        jrc_idx = header.index("alert_jrc_area_ha")
        w_start_idx = header.index("window_start")
        w_end_idx = header.index("window_end")
        assert row[alert_idx] == ""
        assert row[sbtn_idx] == ""
        assert row[jrc_idx] == ""
        assert row[w_start_idx] == ""
        assert row[w_end_idx] == ""
    finally:
        conn.close()


def test_detail_dominant_bools_null_preserving(tmp_path):
    db_path = str(tmp_path / "detail-bools.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    # is_mixed and is_none are None
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('detail-bools', 1, 1, 'detail_loc', 'ok', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('detail-bools', 'Detail Bools List', 1, ['post2020'])"
    )
    try:
        # queries.get_location_detail uses _attach_dominant, which sets is_mixed and is_none
        # because total_area_ha=100 is > 0 but all drivers are 0 -> total < floor_ha (0.01) -> is_none = True.
        # A None is_mixed/is_none would export as empty; csv_cell(None) is checked directly below.
        csv_str = export.build_location_detail_csv(conn, "detail-bools", 1, YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        mixed_idx = header.index("dominant_is_mixed")
        none_idx = header.index("dominant_is_none")
        # Since drivers are empty, dominant_driver is "None detected", is_mixed=False, is_none=True
        assert row[mixed_idx] == "false"
        assert row[none_idx] == "true"
        
        # Test the null-preserving behavior directly using csv_cell
        assert export.csv_cell(None) == ""
    finally:
        conn.close()


def test_error_status_row_empty_metrics(tmp_path):
    db_path = str(tmp_path / "error-status.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status) "
        "VALUES ('error-status', 1, 1, 'error_loc', 'error')"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('error-status', 'Error Status List', 1, ['post2020'])"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "error-status", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")
        status_idx = header.index("status")
        total_idx = header.index("total_area_ha")
        assert row[status_idx] == "error"
        assert row[total_idx] == ""
    finally:
        conn.close()


def test_NEG_column_order_regression(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        csv_str = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        header = csv_str.split("\r\n")[0].split(",")
        assert header == CANONICAL_POST2020_HEADER
        
        # Mutate a copy to ensure any change is detected
        mutated = list(CANONICAL_POST2020_HEADER)
        mutated[0], mutated[1] = mutated[1], mutated[0]
        assert header != mutated
    finally:
        conn.close()


def test_NEG_formula_injection_guard_fires(tmp_path):
    db_path = str(tmp_path / "formula.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    init_db(conn)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, annotation, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha) "
        "VALUES ('formula-test', 1, 1, '=SUM(A1:A2)', 'ok', '=1+2', 100, 50, 50, 0, 0)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, "
        " processed_date, dataset_version) "
        "VALUES ('formula-test', 'Formula List', 1, ['post2020'], '2026-07-06', '=EVIL()')"
    )
    try:
        csv_str = export.build_post2020_csv(conn, "formula-test", YEARS_DEFAULT)
        lines = csv_str.split("\r\n")
        row = lines[1].split(",")
        header = lines[0].split(",")
        name_idx = header.index("location_name")
        version_idx = header.index("post2020_dataset_version")
        assert row[name_idx] == "'=SUM(A1:A2)"
        assert row[version_idx] == "'=EVIL()"
        
        detail_csv_str = export.build_location_detail_csv(conn, "formula-test", 1, YEARS_DEFAULT)
        d_lines = detail_csv_str.split("\r\n")
        d_row = d_lines[1].split(",")
        d_header = d_lines[0].split(",")
        d_anno_idx = d_header.index("annotation")
        assert d_row[d_anno_idx] == "'=1+2"
    finally:
        conn.close()


def test_unified_headers_byte_exact_for_list_with_alerts_and_post2020(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        post_csv = export.build_post2020_csv(conn, "demo-001", YEARS_DEFAULT)
        alerts_csv = export.build_alerts_csv(conn, "demo-001", YEARS_DEFAULT)
        assert post_csv.split("\r\n")[0].split(",") == CANONICAL_POST2020_HEADER
        assert alerts_csv.split("\r\n")[0].split(",") == CANONICAL_ALERTS_HEADER
    finally:
        conn.close()


# The alerts CSV carries `alerts_analysis_date`, which the shared `demo_db` fixture stamps
# with the seed-time wall clock, so a byte-exact golden over that DB would go stale every
# calendar day. The golden gets its own DB with the provenance date pinned, which is the
# only volatile field; everything else in the seed is deterministic (random.Random(42),
# config-derived alerts window). The lock is byte-exact and not time-dependent.
GOLDEN_PROCESSED_DATE = "2026-01-15"
# Re-pinned 2026-10-27 by the operator ruling that adds the standard `error_number` column beside
# `error_code` (and leads the explanation with that number): the table under the attribution block changed
# by those two cells per row. The lock is still byte-exact over the whole table, and its negative control
# below still perturbs a byte to prove the digest is live.
# Re-pinned when the alerts window began to end at the declared coverage date: the seed now takes that
# date (manifest max_alert_day 4306 = 2026-10-15) instead of processed_date as window_end, so only that cell
# per row moved.
EXPORT_V4_ALERTS_NO_RANGE_SHA256 = "d6af581b722564a5d15d6a9cbb28e8bc1686d71d5a0bdd8558ba521074d99540"


@pytest.fixture
def golden_db(tmp_path, monkeypatch):
    """demo_db with the wall clock and the coverage chain pinned — see GOLDEN_PROCESSED_DATE."""
    from app.config import AppConfig, DatasetConfig

    cfg = AppConfig(datasets=DatasetConfig(
        uris={}, declared_constants={"max_alert_day": 4306}))   # 2026-10-15, a fixed coverage date
    monkeypatch.setattr("app.results.seed.load_config", lambda *_a, **_k: cfg)
    db = tmp_path / "golden.duckdb"
    seed_synthetic(str(db), list_id="demo-001", n=20,
                   processed_date=GOLDEN_PROCESSED_DATE)
    return str(db)


def test_alerts_export_v4_golden_db_provenance_is_pinned(golden_db):
    """Guards the golden's determinism precondition: if the pin ever stops taking effect
    the hash lock below would go time-dependent again, and this names why."""
    conn = dbconnect.connect(golden_db, read_only=True, retry_s=2.0)
    try:
        row = conn.execute(
            "SELECT processed_date FROM lists WHERE list_id = ?", ["demo-001"]
        ).fetchone()
        assert str(row[0]) == GOLDEN_PROCESSED_DATE
        body = export.unified_csv_bytes(
            conn, "demo-001", "alerts", YEARS_DEFAULT).decode("utf-8-sig")
        assert GOLDEN_PROCESSED_DATE in body
    finally:
        conn.close()


def test_seed_processed_date_pins_the_analysis_date(golden_db, demo_db):
    """Negative control for the lock's premise: the pinned seed really does control
    the analysis-date byte, and the unpinned default really does move with the clock."""
    import datetime
    for db, expected in ((golden_db, GOLDEN_PROCESSED_DATE),
                         (demo_db, str(datetime.datetime.now(datetime.timezone.utc).date()))):
        conn = dbconnect.connect(db, read_only=True, retry_s=2.0)
        try:
            csv = attribution.strip_csv_block(export.unified_csv_bytes(conn, "demo-001", "alerts", YEARS_DEFAULT).decode())
            header = csv.split("\r\n")[0].split(",")
            row = csv.split("\r\n")[1].split(",")
            assert row[header.index("alerts_analysis_date")] == expected
        finally:
            conn.close()


def test_alerts_export_v4_no_range_golden_hash_locked(golden_db):
    conn = dbconnect.connect(golden_db, read_only=True, retry_s=2.0)
    try:
        payload = export.unified_csv_bytes(conn, "demo-001", "alerts", YEARS_DEFAULT)
        # The machine header and the attribution block lead the file; the golden digest covers the table under them.
        assert payload.startswith("\ufeff\"# luc-analytics-csv ".encode("utf-8"))
        no_range = attribution.strip_csv_block(payload.decode("utf-8")).encode("utf-8")
        # Guard the guard: if the pin ever stops taking, the digest below is meaningless.
        assert f",{GOLDEN_PROCESSED_DATE},".encode() in no_range
        digest = hashlib.sha256(no_range).hexdigest()
        assert digest == EXPORT_V4_ALERTS_NO_RANGE_SHA256

        # Negative control: any byte perturbation changes the digest.
        mutated = no_range[:-1] + (b"0" if no_range[-1:] != b"0" else b"1")
        assert hashlib.sha256(mutated).hexdigest() != EXPORT_V4_ALERTS_NO_RANGE_SHA256
    finally:
        conn.close()


def test_alerts_export_subrange_differs_from_no_range(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        no_range = export.unified_csv_bytes(conn, "demo-001", "alerts", YEARS_DEFAULT)
        sub_range = export.unified_csv_bytes(
            conn,
            "demo-001",
            "alerts",
            YEARS_DEFAULT,
            start_day=alert_day_number_from_iso("2026-02-01"),
            end_day=alert_day_number_from_iso("2026-05-31"),
        )
        assert sub_range != no_range
    finally:
        conn.close()



def test_add_2026_year_flows_to_export(tmp_path):
    db_path = str(tmp_path / "add2026.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db
    years_extended = [2021, 2022, 2023, 2024, 2025, 2026]
    init_db(conn, years_extended)
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, "
        " sbtn_loss_ha, jrc_loss_ha, sbtn_loss_2026, jrc_loss_2026) "
        "VALUES ('add2026-test', 1, 1, 'add2026_loc', 'ok', 100, 50, 50, 10, 10, 5.5, 6.5)"
    )
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses) "
        "VALUES ('add2026-test', 'Add 2026 List', 1, ['post2020'])"
    )
    try:
        years_extended = [2021, 2022, 2023, 2024, 2025, 2026]
        csv_str = export.build_post2020_csv(conn, "add2026-test", years_extended)
        lines = csv_str.split("\r\n")
        header = lines[0].split(",")
        row = lines[1].split(",")

        assert "sbtn_loss_ha_2026" in header
        assert "jrc_loss_ha_2026" in header

        sbtn_2026_idx = header.index("sbtn_loss_ha_2026")
        jrc_2026_idx = header.index("jrc_loss_ha_2026")

        assert row[sbtn_2026_idx] == "5.5"
        assert row[jrc_2026_idx] == "6.5"
    finally:
        conn.close()


def test_detail_export_scoped_window_mutates_only_alert_cells(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        loc_id = int(
            conn.execute(
                "SELECT location_id FROM alerts_results WHERE list_id = ? ORDER BY location_id LIMIT 1",
                ["demo-001"],
            ).fetchone()[0]
        )
        day_rows = conn.execute(
            """
            SELECT DISTINCT day_number
            FROM alert_day_bins
            WHERE list_id = ? AND location_id = ?
            ORDER BY day_number
            LIMIT 2
            """,
            ["demo-001", loc_id],
        ).fetchall()
        assert len(day_rows) == 2
        day_a = int(day_rows[0][0])
        day_b = int(day_rows[1][0])

        unscoped = export.build_location_detail_csv(conn, "demo-001", loc_id, YEARS_DEFAULT)
        scoped_a = export.build_location_detail_csv(
            conn,
            "demo-001",
            loc_id,
            YEARS_DEFAULT,
            start_day=day_a,
            end_day=day_a,
        )
        scoped_b = export.build_location_detail_csv(
            conn,
            "demo-001",
            loc_id,
            YEARS_DEFAULT,
            start_day=day_a,
            end_day=day_b,
        )

        header = unscoped.split("\r\n")[0].split(",")
        row_unscoped = unscoped.split("\r\n")[1].split(",")
        row_scoped_a = scoped_a.split("\r\n")[1].split(",")
        row_scoped_b = scoped_b.split("\r\n")[1].split(",")

        assert header == CANONICAL_DETAIL_HEADER

        mutable = {
            "alert_area_ha",
            "alert_sbtn_area_ha",
            "alert_jrc_area_ha",
            "window_start",
            "window_end",
        }
        for i, col in enumerate(header):
            if col in mutable:
                continue
            assert row_unscoped[i] == row_scoped_a[i]

        assert row_scoped_a[header.index("window_start")] == iso_from_alert_day_number(day_a)
        assert row_scoped_a[header.index("window_end")] == iso_from_alert_day_number(day_a)
        assert row_scoped_b[header.index("window_start")] == iso_from_alert_day_number(day_a)
        assert row_scoped_b[header.index("window_end")] == iso_from_alert_day_number(day_b)

        assert any(
            row_scoped_a[header.index(col)] != row_unscoped[header.index(col)]
            for col in mutable
        )
        # Negative control: changing the window must change scoped alert payload.
        assert any(
            row_scoped_a[header.index(col)] != row_scoped_b[header.index(col)]
            for col in mutable
        )
    finally:
        conn.close()


def test_csv_bytes_have_body_truth_table():
    header = ["h1", "h2"]
    row = ["a", "b"]
    p_hdr = (export._BOM + export.to_csv([header])).encode("utf-8")
    p_row = (export._BOM + export.to_csv([header, row])).encode("utf-8")
    assert export.csv_bytes_have_body(p_hdr) is False
    assert export.csv_bytes_have_body(p_row) is True
    assert export.csv_bytes_have_body(None) is False


def test_csv_bytes_have_body_matches_real_payload(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        payload = export.unified_csv_bytes(conn, "demo-001", "post2020", YEARS_DEFAULT)
        assert export.csv_bytes_have_body(payload) is True
    finally:
        conn.close()


def test_contradictory_incomplete_counts_emit_empty_list_count_cells(tmp_path):
    db_path = str(tmp_path / "contradiction.duckdb")
    conn = duckdb.connect(db_path)
    from app.results.schema import init_db

    init_db(conn)
    conn.execute(
        """
        INSERT INTO lists (
            list_id, name, location_count, analyses, processed_date, dataset_version,
            status, computed, total
        ) VALUES ('contradiction', 'Contradiction', 1, ['post2020','alerts'],
                  '2026-01-15', 'v1', 'INCOMPLETE', 1, 1)
        """
    )
    conn.execute(
        """
        INSERT INTO post2020_results (
            list_id, location_id, load_order, name, status,
            total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha
        ) VALUES ('contradiction', 1, 1, 'Loc 1', 'ok', 100, 40, 60, 5, 4)
        """
    )
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_end
        ) VALUES ('contradiction', 1, 1, 'Loc 1', 'ok',
                  100, 2.0, 1.0, 1.0, '2026-02-01', '2026-02-01')
        """
    )
    conn.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES ('contradiction', 1, 'Complete')"
    )
    day = alert_day_number_from_iso("2026-02-01")
    conn.execute(
        """
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES ('contradiction', 1, ?, 2.0, 1.0, 1.0)
        """,
        [day],
    )

    try:
        post = export.build_post2020_csv(conn, "contradiction", YEARS_DEFAULT)
        alerts = export.build_alerts_csv(conn, "contradiction", YEARS_DEFAULT)
        alerts_windowed = export.build_alerts_csv(
            conn,
            "contradiction",
            YEARS_DEFAULT,
            start_day=day,
            end_day=day,
        )
        detail = export.build_location_detail_csv(conn, "contradiction", 1, YEARS_DEFAULT)

        for csv_text in (post, alerts, alerts_windowed, detail):
            header = csv_text.split("\r\n")[0].split(",")
            row = csv_text.split("\r\n")[1].split(",")
            assert row[header.index("list_status")] == "INCOMPLETE"
            assert row[header.index("list_locations_computed")] == ""
            assert row[header.index("list_locations_total")] == ""
            assert "INCOMPLETE,1,1" not in csv_text
    finally:
        conn.close()
