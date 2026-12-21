# SPDX-License-Identifier: Apache-2.0
"""CSV export endpoints: list and location exports, scoped ranges, and CLI/API byte equality."""
from app.results import dbconnect


def test_export_endpoint_post2020_200(client):
    response = client.get("/api/lists/demo-001/export?analysis=post2020")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert "attachment" in response.headers["Content-Disposition"]
    assert "list-demo-001-post2020.csv" in response.headers["Content-Disposition"]
    assert response.content.startswith(b"\xef\xbb\xbf") # BOM
    assert b"location_id,location_name" in response.content


def test_export_endpoint_alerts_200(client):
    response = client.get("/api/lists/demo-001/export?analysis=alerts")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert "list-demo-001-alerts.csv" in response.headers["Content-Disposition"]
    assert response.content.startswith(b"\xef\xbb\xbf") # BOM
    assert b"location_id,location_name" in response.content


def test_export_endpoint_alerts_no_range_matches_builder_bytes(client, demo_db):
    import duckdb
    from app.results import export

    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        expected = export.unified_csv_bytes(conn, "demo-001", "alerts", [2021, 2022, 2023, 2024, 2025])
    finally:
        conn.close()

    response = client.get("/api/lists/demo-001/export?analysis=alerts")
    assert response.status_code == 200
    assert response.content == expected


def test_export_endpoint_alerts_range_rescopes_bytes(client):
    default_resp = client.get("/api/lists/demo-001/export?analysis=alerts")
    assert default_resp.status_code == 200

    # A strict subrange must not match the full/default bytes.
    sub = client.get("/api/lists/demo-001/export?analysis=alerts&start=2026-02-01&end=2026-05-31")
    assert sub.status_code == 200
    assert sub.content != default_resp.content


def test_export_endpoint_alerts_partial_range_400(client):
    res_start_only = client.get("/api/lists/demo-001/export?analysis=alerts&start=2026-02-01")
    res_end_only = client.get("/api/lists/demo-001/export?analysis=alerts&end=2026-05-31")
    assert res_start_only.status_code == 400
    assert res_end_only.status_code == 400


def test_export_endpoint_alerts_range_out_of_bounds_400(client):
    res = client.get("/api/lists/demo-001/export?analysis=alerts&start=1900-01-01&end=1900-02-01")
    assert res.status_code == 400
    assert "window out of bounds" in res.text


def test_export_endpoint_unknown_analysis_400(client):
    response = client.get("/api/lists/demo-001/export?analysis=bogus")
    assert response.status_code == 400


def test_export_endpoint_missing_list_404(client):
    response = client.get("/api/lists/nonexistent/export?analysis=post2020")
    assert response.status_code == 404


def test_export_endpoint_incomplete_zero_rows_returns_409(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            """
            INSERT INTO lists (list_id, name, location_count, analyses, status, computed, total)
            VALUES ('halted-zero', 'Halted Zero', 5, ['post2020'], 'INCOMPLETE', 0, 5)
            """
        )
    finally:
        conn.close()

    response = client.get("/api/lists/halted-zero/export?analysis=post2020")
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "EXPORT_NOTHING_COMPUTED"
    assert detail["list_status"] == "INCOMPLETE"


def test_export_endpoint_complete_zero_rows_still_200(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            """
            INSERT INTO lists (list_id, name, location_count, analyses, status, computed, total)
            VALUES ('complete-empty', 'Complete Empty', 5, ['post2020'], 'COMPLETE', 5, 5)
            """
        )
    finally:
        conn.close()

    response = client.get("/api/lists/complete-empty/export?analysis=post2020")
    assert response.status_code == 200
    assert response.content.startswith(b"\xef\xbb\xbf")
    assert b"list_status,list_locations_computed,list_locations_total" in response.content


def test_location_export_endpoint_200(client):
    # Get a valid location ID
    resp_p2020 = client.get("/api/lists/demo-001/results/post2020")
    loc_id = resp_p2020.json()["rows"][0]["location_id"]
    response = client.get(f"/api/lists/demo-001/locations/{loc_id}/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert f"location-{loc_id}-detail.csv" in response.headers["Content-Disposition"]
    assert response.content.startswith(b"\xef\xbb\xbf") # BOM
    assert b"location_id,location_name" in response.content


def test_location_export_endpoint_404(client):
    response = client.get("/api/lists/demo-001/locations/99999/export")
    assert response.status_code == 404


def test_location_export_endpoint_missing_list_404(client):
    response = client.get("/api/lists/no-such-list/locations/1/export")
    assert response.status_code == 404


def test_cli_api_byte_parity(demo_db, client):
    import duckdb
    from app.results import export
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        years = [2021, 2022, 2023, 2024, 2025]
        local_bytes = export.unified_csv_bytes(conn, "demo-001", "post2020", years)
        response = client.get("/api/lists/demo-001/export?analysis=post2020")
        assert response.status_code == 200
        assert local_bytes == response.content
    finally:
        conn.close()
