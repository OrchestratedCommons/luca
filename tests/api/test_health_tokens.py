# SPDX-License-Identifier: Apache-2.0

"""/api/health speaks in closed tokens and reports every background worker.

It is reachable without the access key, so it must never echo exception text; a missing or unreadable
display DB is a 200 "degraded" body (a container health check reads it), not a 503.
"""

import duckdb


def test_unqueryable_db_is_a_closed_token_not_exception_text(client, demo_db):
    conn = duckdb.connect(demo_db)
    try:
        conn.execute("DROP VIEW IF EXISTS v_post2020_display")
    finally:
        conn.close()
    r = client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "degraded"
    assert data["db"] == "db_unavailable"
    assert "v_post2020_display" not in r.text
    assert "Catalog" not in r.text and "Error" not in r.text
    assert data["message"] == "Results computed using methods adapted from WRI's published scripts"


def test_missing_db_is_a_degraded_200(empty_db_client):
    r = empty_db_client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "degraded"
    assert data["db"] == "db_missing"
    assert data["duckdb_present"] is False


def test_worker_flags_are_reported_and_degrade_the_status(client):
    ok = client.get("/api/health").json()
    assert ok["status"] == "ok"
    assert ok["workers"] == {"uploads": True, "downloads": True, "viz_drain": True, "viz_executor": True}

    client.app.state.viz_worker_ok = False
    data = client.get("/api/health").json()
    assert data["status"] == "degraded"
    assert data["db"] == "ok"
    assert data["workers"]["viz_drain"] is False
