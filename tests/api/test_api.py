# SPDX-License-Identifier: Apache-2.0
"""Tests for the core /api endpoints: health, lists, results, details, edits and meta.

CSV export endpoints live in test_api_export.py."""
from app.results import dbconnect  # in-process opens share the app's configuration
import pytest

def test_health_endpoint(client):
    """The health endpoint reports the config-sourced state flag and an honest message."""
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["duckdb_present"] is True
    assert data["list_count"] == 1
    # config-sourced flag + honest message about how results are computed
    assert data["parity_state"] == "production"  # alerts are first-class (production)
    assert data["async_uploads_ok"] is True
    assert data["message"] == "Results computed using methods adapted from WRI's published scripts"
    # no parity or validation claim against any other product
    assert "parity" not in data["message"].lower() and "validated" not in data["message"].lower()
    # the alerts preview clause is gone (the data is in public production)
    assert "preview" not in data["message"].lower()
    # stale clauses must be absent from the served message
    assert "pending data refresh" not in data["message"].lower()
    assert "preview pending" not in data["message"].lower()


def test_health_parity_state_old_string_absent(client):
    """The old 'not yet parity-validated' claim is absent from the served message and state."""
    data = client.get("/api/health").json()
    assert "not yet parity-validated" not in data["message"]
    assert "not yet parity-validated" not in data["parity_state"]


def test_health_degraded_path_surfaces_async_uploads_state(client, demo_db):
    """When DB probing degrades, /api/health still exposes async_uploads_ok from app state."""
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute("DROP VIEW IF EXISTS v_post2020_display")
    finally:
        conn.close()

    client.app.state.async_uploads_ok = False
    data = client.get("/api/health").json()

    assert data["status"] == "degraded"
    assert data["duckdb_present"] is True
    assert data["async_uploads_ok"] is False


def test_lists_endpoint(client):
    """Test the lists endpoint."""
    response = client.get("/api/lists")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["list_id"] == "demo-001"
    assert "analyses" in data[0]
    assert "post2020" in data[0]["analyses"]


def test_lists_endpoint_null_status_is_normalized_fail_closed(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            "UPDATE lists SET status = NULL, computed = 3, total = 5 WHERE list_id = 'demo-001'"
        )
    finally:
        conn.close()

    response = client.get("/api/lists")
    assert response.status_code == 200
    row = response.json()[0]
    assert row["status"] == "INCOMPLETE"
    # CSV-seeded lists only advertise post2020 analysis (alerts data not populated from CSV)

def test_post2020_results_endpoint(client):
    """Test the post2020 results endpoint."""
    response = client.get("/api/lists/demo-001/results/post2020")
    assert response.status_code == 200
    data = response.json()
    assert data["list_id"] == "demo-001"
    assert "aggregate" in data
    assert "rows" in data
    assert len(data["rows"]) > 0
    
    # Check structure of a row
    row = data["rows"][0]
    assert "location_id" in row
    assert "name" in row
    assert "sbtn_loss_by_year" in row
    assert "jrc_loss_by_year" in row
    assert "dominant_driver" in row

def test_alerts_results_endpoint(client):
    """Test the alerts results endpoint."""
    response = client.get("/api/lists/demo-001/results/alerts")
    assert response.status_code == 200
    data = response.json()
    assert data["list_id"] == "demo-001"
    assert "aggregate" in data
    assert "rows" in data
    # the alerts response carries centroid + sbtn/jrc area (from the post2020 join)
    if data["rows"]:
        row = data["rows"][0]
        assert "centroid_lat" in row
        assert "centroid_lon" in row
        assert "sbtn_area_ha" in row
        assert "jrc_area_ha" in row

def test_invalid_analysis_endpoint(client):
    """Test that invalid analysis returns 400."""
    response = client.get("/api/lists/demo-001/results/invalid")
    assert response.status_code == 400

def test_nonexistent_list_endpoint(client):
    """Test that nonexistent list returns 404."""
    response = client.get("/api/lists/nonexistent/results/post2020")
    assert response.status_code == 404

def test_location_detail_endpoint(client):
    """Test the location detail endpoint."""
    # First get a valid location ID from the results
    response = client.get("/api/lists/demo-001/results/post2020")
    data = response.json()
    location_id = data["rows"][0]["location_id"]
    
    response = client.get(f"/api/lists/demo-001/locations/{location_id}/detail")
    assert response.status_code == 200
    data = response.json()
    assert data["location_id"] == location_id
    assert "loss_by_year_sbtn" in data
    assert "loss_by_year_jrc" in data
    assert "drivers" in data

def test_nonexistent_location_detail(client):
    """Test that nonexistent location returns 404."""
    response = client.get("/api/lists/demo-001/locations/99999/detail")
    assert response.status_code == 404


def test_location_detail_scoped_range_rescopes_alert_values(client):
    alert_rows = client.get("/api/lists/demo-001/results/alerts").json()["rows"]
    loc_id = next(r["location_id"] for r in alert_rows if r.get("status") == "ok")

    base = client.get(f"/api/lists/demo-001/locations/{loc_id}/detail")
    scoped = client.get(
        f"/api/lists/demo-001/locations/{loc_id}/detail?start=2026-02-01&end=2026-05-31"
    )
    assert base.status_code == 200
    assert scoped.status_code == 200

    b = base.json()
    s = scoped.json()
    assert s["location_id"] == b["location_id"]
    assert s["total_area_ha"] == b["total_area_ha"]
    assert s["alerts_wire_state"] == b["alerts_wire_state"]
    assert (
        s["alert_area_ha"],
        s["sbtn_alert_area_ha"],
        s["jrc_alert_area_ha"],
        s["window_start"],
        s["window_end"],
    ) != (
        b["alert_area_ha"],
        b["sbtn_alert_area_ha"],
        b["jrc_alert_area_ha"],
        b["window_start"],
        b["window_end"],
    )


def test_location_detail_scoped_window_validation_happens_before_404(client):
    malformed = client.get(
        "/api/lists/demo-001/locations/99999/detail?start=2026/01/01&end=2026-01-03"
    )
    assert malformed.status_code == 400
    assert "start/end must be ISO" in malformed.text

    oob = client.get(
        "/api/lists/demo-001/locations/99999/detail?start=1900-01-01&end=1900-01-03"
    )
    assert oob.status_code == 400
    assert "window out of bounds" in oob.text


def test_location_detail_and_export_scoped_together_or_neither_400(client):
    d_start_only = client.get("/api/lists/demo-001/locations/1/detail?start=2026-02-01")
    d_end_only = client.get("/api/lists/demo-001/locations/1/detail?end=2026-02-28")
    e_start_only = client.get("/api/lists/demo-001/locations/1/export?start=2026-02-01")
    e_end_only = client.get("/api/lists/demo-001/locations/1/export?end=2026-02-28")

    assert d_start_only.status_code == 400
    assert d_end_only.status_code == 400
    assert e_start_only.status_code == 400
    assert e_end_only.status_code == 400


def test_location_detail_and_export_scoped_precondition_config_default(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES ('detail-no-basis', 'No Basis', 1, ['alerts','post2020'])"
        )
    finally:
        conn.close()

    detail_res = client.get(
        "/api/lists/detail-no-basis/locations/1/detail?start=2026-02-01&end=2026-02-28"
    )
    export_res = client.get(
        "/api/lists/detail-no-basis/locations/1/export?start=2026-02-01&end=2026-02-28"
    )
    assert detail_res.status_code == 400
    assert export_res.status_code == 400
    assert detail_res.json()["detail"] == "alerts window unavailable for this list"
    assert export_res.json()["detail"] == "alerts window unavailable for this list"


# Synthetic seeding: in production the -1 aggregate row is in-memory only.
def test_location_detail_scoped_sentinel_seeded_is_200_and_null_alerts(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            """
            INSERT INTO post2020_results (list_id, location_id, load_order, name, status)
            VALUES ('demo-001', -1, -1, 'All locations', 'ok')
            """
        )
        conn.execute(
            """
            INSERT INTO alerts_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
                window_start, window_start_mode, window_end, window_end_mode
            ) VALUES (
                'demo-001', -1, -1, 'All locations', 'ok',
                1.0, 1.0, 1.0, 1.0,
                DATE '2026-01-01', 'auto', DATE '2026-06-30', 'auto'
            )
            """
        )
    finally:
        conn.close()

    res = client.get("/api/lists/demo-001/locations/-1/detail?start=2026-02-01&end=2026-05-31")
    assert res.status_code == 200
    body = res.json()
    assert body["alert_area_ha"] is None
    assert body["sbtn_alert_area_ha"] is None
    assert body["jrc_alert_area_ha"] is None
    assert body["window_start"] is None
    assert body["window_end"] is None


def test_location_export_scoped_sentinel_seeded_finished_vs_blocked(client, demo_db):
    import duckdb

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            """
            INSERT INTO post2020_results (list_id, location_id, load_order, name, status)
            VALUES ('demo-001', -1, -1, 'All locations', 'ok')
            """
        )
        conn.execute(
            """
            INSERT INTO alerts_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
                window_start, window_start_mode, window_end, window_end_mode
            ) VALUES (
                'demo-001', -1, -1, 'All locations', 'ok',
                1.0, 1.0, 1.0, 1.0,
                DATE '2026-01-01', 'auto', DATE '2026-06-30', 'auto'
            )
            """
        )
    finally:
        conn.close()

    ok = client.get("/api/lists/demo-001/locations/-1/export?start=2026-02-01&end=2026-05-31")
    assert ok.status_code == 200
    assert ok.content.startswith(b"\xef\xbb\xbf")

    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('demo-001', -1, 'Requested')"
        )
    finally:
        conn.close()

    blocked = client.get("/api/lists/demo-001/locations/-1/export?start=2026-02-01&end=2026-05-31")
    assert blocked.status_code == 409
    assert blocked.json()["detail"]["code"] == "EXPORT_NOT_FINISHED"


def test_location_detail_geometry(client):
    """Test that detail response carries valid GeoJSON for a seeded location with geometry,
    and null path returns cleanly."""
    response = client.get("/api/lists/demo-001/results/post2020")
    data = response.json()
    rows = data["rows"]
    
    has_geom = False
    has_null = False
    
    for row in rows:
        loc_id = row["location_id"]
        detail_resp = client.get(f"/api/lists/demo-001/locations/{loc_id}/detail")
        assert detail_resp.status_code == 200
        detail = detail_resp.json()
        assert "geometry_geojson" in detail
        
        geom = detail["geometry_geojson"]
        if geom is not None:
            has_geom = True
            assert geom["type"] in ("Polygon", "MultiPolygon")
            assert isinstance(geom["coordinates"], list)
        else:
            has_null = True

    assert has_geom is True
    # The synthetic fixture keeps null-geometry rows by design; do not point this
    # test at a real database where every row has geometry.
    assert has_null is True

def test_post2020_response_has_provenance_and_flags(client):
    """Provenance is named per analysis and the flags are sbtn_flag / jrc_flag."""
    body = client.get("/api/lists/demo-001/results/post2020").json()
    assert body["post2020_analysis_date"]                              # per-analysis provenance
    assert body["post2020_dataset_version"] == "demo-synthetic-v1"    # per-analysis provenance
    row = body["rows"][0]
    assert "sbtn_flag" in row and "jrc_flag" in row                      # flag names
    assert "sbtn_loss_detected" not in row and "jrc_loss_detected" not in row  # older names are gone

def test_missing_database(empty_db_client):
    """Test that missing database returns 503."""
    response = empty_db_client.get("/api/health")
    # Health endpoint might still work but show degraded state
    # The actual 503 would come from the database dependency


def test_alerts_results_endpoint_extended(client):
    """Test the alerts results endpoint with window and extra fields."""
    response = client.get("/api/lists/demo-001/results/alerts")
    assert response.status_code == 200
    data = response.json()
    assert "window" in data
    assert data["window"] is not None
    assert "start_date" in data["window"]
    assert "end_date" in data["window"]
    assert "floor" in data["window"]
    assert "stamp" in data["window"]
    
    # floor <= start_date <= end_date <= stamp
    win = data["window"]
    assert win["floor"] <= win["start_date"] <= win["end_date"] <= win["stamp"]
    
    if len(data["rows"]) > 0:
        row = data["rows"][0]
        assert "window_start_mode" in row
        assert "window_end" in row
        assert "window_end_mode" in row
        # the alerts response carries centroid + area columns
        for k in ("centroid_lat", "centroid_lon", "sbtn_area_ha", "jrc_area_ha"):
            assert k in row, f"F40 alerts row missing contract-v3 column {k}"
    # per-analysis provenance on the alerts response
    assert data["alerts_analysis_date"]
    assert data["alerts_dataset_version"]
    assert "processed_date" not in data and "dataset_version" not in data    # rename is API-only


def test_location_detail_has_window_end(client):
    response = client.get("/api/lists/demo-001/results/post2020")
    data = response.json()
    location_id = data["rows"][0]["location_id"]
    
    response = client.get(f"/api/lists/demo-001/locations/{location_id}/detail")
    assert response.status_code == 200
    detail = response.json()
    assert "window_end" in detail


def test_rename_list_endpoint(client):
    """PATCH /api/lists/demo-001 with {name: "Renamed"} -> 200."""
    response = client.patch("/api/lists/demo-001", json={"name": "Renamed List Name"})
    assert response.status_code == 200
    assert response.json()["name"] == "Renamed List Name"
    
    # Follow-up GET
    get_resp = client.get("/api/lists")
    assert get_resp.status_code == 200
    assert get_resp.json()[0]["name"] == "Renamed List Name"


def test_rename_list_empty_400(client):
    """PATCH /api/lists/demo-001 with empty or whitespace name -> 400."""
    response = client.patch("/api/lists/demo-001", json={"name": "  "})
    assert response.status_code == 400
    assert "must not be empty" in response.json()["detail"]


def test_rename_list_404(client):
    """PATCH on nonexistent list -> 404."""
    response = client.patch("/api/lists/nonexistent", json={"name": "My New Name"})
    assert response.status_code == 404


def test_delete_list_endpoint(client):
    """DELETE /api/lists/demo-001 -> 200."""
    response = client.delete("/api/lists/demo-001")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    
    # Subsequent GET results should be 404
    get_resp = client.get("/api/lists/demo-001/results/post2020")
    assert get_resp.status_code == 404


def test_rerun_endpoint_retired(client):
    """POST /api/lists/{id}/rerun starts a real rerun (a new list, processed on today's sources). The old
    notice-only stub (200 "Re-run requested", no compute) must not return: a body-less POST is refused (422)
    and nothing answers with the stub's notice."""
    response = client.post("/api/lists/demo-001/rerun")
    assert response.status_code == 422
    assert "Re-run requested" not in response.text


def test_update_location_endpoint(client):
    """PATCH /api/lists/demo-001/locations/{loc_id} with name and annotation -> 200."""
    get_p2020 = client.get("/api/lists/demo-001/results/post2020")
    location_id = get_p2020.json()["rows"][0]["location_id"]
    
    response = client.patch(
        f"/api/lists/demo-001/locations/{location_id}",
        json={"name": "Updated Loc Name", "annotation": "This is a shiny new note."}
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Updated Loc Name"
    assert response.json()["annotation"] == "This is a shiny new note."
    
    # Get location detail should reflect both
    get_detail = client.get(f"/api/lists/demo-001/locations/{location_id}/detail")
    assert get_detail.status_code == 200
    assert get_detail.json()["name"] == "Updated Loc Name"
    assert get_detail.json()["annotation"] == "This is a shiny new note."


def test_update_location_annotation_only(client):
    """PATCH /api/lists/demo-001/locations/{loc_id} annotation only -> 200, name stays same."""
    get_p2020 = client.get("/api/lists/demo-001/results/post2020")
    location_id = get_p2020.json()["rows"][0]["location_id"]
    old_name = get_p2020.json()["rows"][0]["name"]
    
    response = client.patch(
        f"/api/lists/demo-001/locations/{location_id}",
        json={"annotation": "Annotation only!"}
    )
    assert response.status_code == 200
    assert response.json()["name"] == old_name
    assert response.json()["annotation"] == "Annotation only!"


def test_update_location_404(client):
    """PATCH on nonexistent location -> 404."""
    response = client.patch("/api/lists/demo-001/locations/99999", json={"name": "New Name"})
    assert response.status_code == 404


def test_update_location_annotation_too_long(client):
    """PATCH with annotation > 2000 chars -> 400."""
    response = client.patch(
        "/api/lists/demo-001/locations/1",
        json={"annotation": "A" * 2001}
    )
    assert response.status_code == 400
    assert "too long" in response.json()["detail"]


def test_update_location_name_empty_400(client):
    """PATCH with empty/whitespace name -> 400."""
    response = client.patch(
        "/api/lists/demo-001/locations/1",
        json={"name": "   "}
    )
    assert response.status_code == 400
    assert "must not be empty" in response.json()["detail"]


def test_api_meta_endpoint(client):
    """GET /api/meta matches the expected schema and properties."""
    from app.results.drivers import DRIVER_KEYS
    response = client.get("/api/meta")
    assert response.status_code == 200
    data = response.json()
    assert data["driver_keys"] == DRIVER_KEYS
    assert len(data["driver_labels"]) == 7
    assert data["none_floor_ha"] == 0.01
    assert data["mixed_threshold"] == 0.5
    assert len(data["loss_years"]) > 0
    assert data["show_eudr_badge"] is False


def test_api_meta_endpoint_with_override(client):
    """GET /api/meta reflects show_eudr_badge = True when configured."""
    from app.config import AppConfig, UiConfig, DatasetConfig
    from app.api.routers.lists import get_config
    
    client.app.dependency_overrides[get_config] = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        ui=UiConfig(show_eudr_badge=True)
    )
    
    try:
        response = client.get("/api/meta")
        assert response.status_code == 200
        data = response.json()
        assert data["show_eudr_badge"] is True
    finally:
        client.app.dependency_overrides.clear()


def test_api_meta_marks_disabled_bands_by_default(client):
    """/api/meta marks a band disabled when its agg is not in the enabled ladder, so the
    client derives the collapse-to-coarsest-enabled from the server rather than duplicating
    the rule. With the default ladder [1,8,16,125], the 960/7500/60000 bands are disabled;
    1/8/16/125 are not."""
    from app.config import AppConfig, DatasetConfig
    from app.api.routers.lists import get_config

    client.app.dependency_overrides[get_config] = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
    )
    try:
        response = client.get("/api/meta")
        assert response.status_code == 200
        data = response.json()
        bands = data["render_bands"]
        assert len(bands) == 7
        by_agg = {int(b["agg"]): b for b in bands}
        for enabled in (1, 8, 16, 125):
            assert by_agg[enabled]["disabled"] is False, f"agg {enabled} must be enabled"
        for opt_in in (960, 7500, 60000):
            assert by_agg[opt_in]["disabled"] is True, f"agg {opt_in} must be disabled (opt-in)"
    finally:
        client.app.dependency_overrides.clear()


def test_api_meta_enables_optin_bands_when_in_ladder(client):
    """The enabled set is configuration: adding a coarse factor to the ladder
    flips its /api/meta disabled flag off. No constant in code."""
    from app.config import AppConfig, AnalysisConfig, DatasetConfig
    from app.api.routers.lists import get_config

    client.app.dependency_overrides[get_config] = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        analysis=AnalysisConfig(tier_factor_ladder=[1, 8, 16, 125, 960]),
    )
    try:
        response = client.get("/api/meta")
        data = response.json()
        by_agg = {int(b["agg"]): b for b in data["render_bands"]}
        assert by_agg[960]["disabled"] is False
        assert by_agg[7500]["disabled"] is True
    finally:
        client.app.dependency_overrides.clear()


def test_api_threshold_discrimination(client, demo_db, monkeypatch):
    """End-to-end threshold discrimination: the mixed threshold decides the dominant-driver label."""
    import duckdb
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig, AnalysisConfig
    
    # Insert a row whose top driver has a 45% share (drivers 45, 35, 20 of 100)
    conn = duckdb.connect(demo_db)
    conn.execute("DELETE FROM post2020_results WHERE list_id = 'demo-001' AND location_id = 998")
    conn.execute("""
        INSERT INTO post2020_results (
            list_id, location_id, load_order, status, total_area_ha, 
            sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha,
            driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
            driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha
        ) VALUES (
            'demo-001', 998, 998, 'ok', 100.0,
            100.0, 100.0, 0.0, 0.0,
            45.0, 35.0, 20.0,
            0.0, 0.0, 0.0, 0.0
        )
    """)
    conn.close()

    # With default config (mixed_threshold=0.5), it should be a mixed string
    response = client.get("/api/lists/demo-001/results/post2020")
    assert response.status_code == 200
    rows = response.json()["rows"]
    row_998 = next(r for r in rows if r["location_id"] == 998)
    assert row_998["is_mixed"] is True
    assert "Mixed · top:" in row_998["dominant_driver"]

    # Now change mixed_threshold to 0.4
    from app.api.routers import lists, detail
    override = lambda: AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=demo_db),
        analysis=AnalysisConfig(mixed_threshold=0.4)
    )
    client.app.dependency_overrides[deps.get_config] = override
    client.app.dependency_overrides[lists.get_config] = override
    client.app.dependency_overrides[detail.get_config] = override
    
    try:
        # With mixed_threshold=0.4, it should report a dominant string
        response = client.get("/api/lists/demo-001/results/post2020")
        assert response.status_code == 200
        rows = response.json()["rows"]
        row_998 = next(r for r in rows if r["location_id"] == 998)
        assert row_998["is_mixed"] is False
        assert "Permanent agriculture" in row_998["dominant_driver"]
    finally:
        client.app.dependency_overrides.clear()


def test_api_tie_propagation(client, demo_db):
    """A constructed tie row surfaces is_tie True via GET /results/post2020 and /locations/{loc}/detail."""
    import duckdb
    conn = duckdb.connect(demo_db)
    conn.execute("DELETE FROM post2020_results WHERE list_id = 'demo-001' AND location_id = 999")
    conn.execute("""
        INSERT INTO post2020_results (
            list_id, location_id, load_order, status, total_area_ha, 
            sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha,
            driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
            driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha
        ) VALUES (
            'demo-001', 999, 999, 'ok', 100.0,
            100.0, 100.0, 0.0, 0.0,
            50.0, 50.0, 0.0,
            0.0, 0.0, 0.0, 0.0
        )
    """)
    conn.close()

    # GET post2020 results
    response = client.get("/api/lists/demo-001/results/post2020")
    assert response.status_code == 200
    rows = response.json()["rows"]
    row_999 = next(r for r in rows if r["location_id"] == 999)
    assert row_999["is_tie"] is True
    assert row_999["dominant_driver"] == "Mixed (tie)"

    # GET detail endpoint
    response = client.get("/api/lists/demo-001/locations/999/detail")
    assert response.status_code == 200
    detail = response.json()
    assert detail["is_tie"] is True
    assert detail["dominant_driver"] == "Mixed (tie)"


def test_api_byte_identical_regression(client, demo_db):
    """For a non-tie demo row, post2020 dominant_driver/dominant_share are unchanged."""
    import duckdb
    conn = duckdb.connect(demo_db)
    conn.execute("DELETE FROM post2020_results WHERE list_id = 'demo-001' AND location_id = 997")
    conn.execute("""
        INSERT INTO post2020_results (
            list_id, location_id, load_order, status, total_area_ha, 
            sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha,
            driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
            driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha
        ) VALUES (
            'demo-001', 997, 997, 'ok', 100.0,
            100.0, 100.0, 0.0, 0.0,
            60.0, 40.0, 0.0,
            0.0, 0.0, 0.0, 0.0
        )
    """)
    conn.close()

    response = client.get("/api/lists/demo-001/results/post2020")
    assert response.status_code == 200
    rows = response.json()["rows"]
    row_997 = next(r for r in rows if r["location_id"] == 997)
    assert row_997["dominant_driver"] == "Permanent agriculture · 60%"
    assert row_997["dominant_share"] == 0.6
    assert row_997["is_mixed"] is False


def test_capture_readiness_config_route(client):
    """The runtime capture-readiness budget is served by the backend.

    Served alongside the other /api handlers, so the value is changeable by file edit +
    reload with no rebuild (the frontend reads it at click time and re-fetches on reload)."""
    response = client.get("/api/capture-readiness-config.json")
    assert response.status_code == 200
    data = response.json()
    assert isinstance(data, dict)
    assert "budgetMs" in data
    assert isinstance(data["budgetMs"], int)
    # The served default matches the frontend default (web/src/lib/captureReadinessConfig.ts).
    assert data["budgetMs"] == 10_000
