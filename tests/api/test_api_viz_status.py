# SPDX-License-Identifier: Apache-2.0
"""Tests for the viz-status endpoints: read, tag, cancel, retry, the list projection and legacy-schema degradation."""
import json

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.config import AnalysisConfig, AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core import viz_status as vz
from app.results import queries, schema

pytestmark = pytest.mark.register

_ORIG_GET_CONFIG = deps.get_config


def _seed_min_db(tmp_path, *, list_id: str = "demo-001", loc_id: int = 1) -> str:
    path = str(tmp_path / "viz-api.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)

        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, ?, ?)",
            [list_id, "Demo List", 2, ["post2020"]],
        )

        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                list_id,
                loc_id,
                0,
                "AOI-small",
                "ok",
                '{"type":"Polygon","coordinates":[[[0,0],[0,0.01],[0.01,0.01],[0.01,0],[0,0]]]}',
            ],
        )

        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                list_id,
                2,
                1,
                "AOI-large",
                "ok",
                '{"type":"Polygon","coordinates":[[[0,0],[0,10],[10,10],[10,0],[0,0]]]}',
            ],
        )
    finally:
        con.close()
    return path


def _cfg(path: str, *, memory_budget_gb: float = 1.5) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        analysis=AnalysisConfig(memory_budget_gb=memory_budget_gb),
        output=OutputConfig(duckdb_path=path),
        ingest=IngestConfig(),
    )


def _client(cfg: AppConfig, monkeypatch) -> TestClient:
    if hasattr(_ORIG_GET_CONFIG, "cache_clear"):
        _ORIG_GET_CONFIG.cache_clear()

    app = create_app()
    app.dependency_overrides[_ORIG_GET_CONFIG] = lambda: cfg
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    return TestClient(app)


def test_viz_status_read_default_idle(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    resp = client.get("/api/lists/demo-001/locations/1/viz-status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["viz_status"] == "Idle"
    assert body["sort_rank"] == 2
    assert body["footprint_state"] in {"within", "near", "beyond"}


def test_viz_tag_transitions(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    tagged = client.post("/api/lists/demo-001/locations/1/viz-tag")
    assert tagged.status_code == 200
    assert tagged.json()["ok"] is True
    assert tagged.json()["viz_status"] == "Requested"

    check = client.get("/api/lists/demo-001/locations/1/viz-status")
    assert check.status_code == 200
    assert check.json()["viz_status"] == "Requested"


def test_viz_cancel_requested(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    assert client.post("/api/lists/demo-001/locations/1/viz-tag").json()["ok"] is True
    cancelled = client.post("/api/lists/demo-001/locations/1/viz-cancel")
    assert cancelled.status_code == 200
    assert cancelled.json()["ok"] is True
    assert cancelled.json()["viz_status"] == "Idle"


def test_viz_cancel_rejected_when_not_requested(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    resp = client.post("/api/lists/demo-001/locations/1/viz-cancel")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["viz_status"] == "Idle"
    assert body["message"]


def test_viz_retry_only_from_failed(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    resp = client.post("/api/lists/demo-001/locations/1/viz-retry")
    assert resp.status_code == 200
    assert resp.json()["ok"] is False
    assert resp.json()["viz_status"] == "Idle"


def test_viz_retry_one_click_after_watchdog(tmp_path, monkeypatch):
    """Before the watchdog a frozen Processing row is not retryable (ok=false);
    after one fail_dead_processing pass it reaches Failed and is one-click retryable
    (ok=true, -> Requested) through the same retry endpoint."""
    from datetime import timedelta

    from app.core import viz_worker

    db_path = _seed_min_db(tmp_path)
    cfg = _cfg(db_path)
    client = _client(cfg, monkeypatch)

    # put loc 1 into Processing with a frozen updated_at
    con = duckdb.connect(db_path)
    try:
        assert vz.tag(con, "demo-001", 1) is True
        assert vz.claim_processing(con, "demo-001", 1) is True
        old = vz._now() - timedelta(seconds=3600)
        con.execute(
            "UPDATE viz_status SET updated_at=? WHERE list_id=? AND location_id=?",
            [old, "demo-001", 1],
        )
    finally:
        con.close()

    # Before the watchdog: retry is refused for a Processing row.
    before = client.post("/api/lists/demo-001/locations/1/viz-retry")
    assert before.json()["ok"] is False

    # run the watchdog through the production entry point
    moved = viz_worker.fail_dead_processing(cfg, con=None)
    assert ("demo-001", 1) in moved

    # After the watchdog: one-click retryable through the same endpoint.
    after = client.post("/api/lists/demo-001/locations/1/viz-retry")
    assert after.json()["ok"] is True
    body = client.get("/api/lists/demo-001/locations/1/viz-status").json()
    assert body["viz_status"] == "Requested"


def test_viz_status_404_unknown_location(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    msg = "Location 999 not found in list 'demo-001'"

    read = client.get("/api/lists/demo-001/locations/999/viz-status")
    assert read.status_code == 404
    assert read.json()["detail"] == msg

    tag = client.post("/api/lists/demo-001/locations/999/viz-tag")
    assert tag.status_code == 404
    assert tag.json()["detail"] == msg


def test_viz_mutation_negative_loc_id_404(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    resp = client.post("/api/lists/demo-001/locations/-1/viz-tag")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Location -1 not found in list 'demo-001'"


def test_viz_status_empty_list(tmp_path):
    db_path = _seed_min_db(tmp_path)
    con = duckdb.connect(db_path)
    try:
        assert queries.get_viz_status_for_list(con, "no-such-list") == []
    finally:
        con.close()


def test_viz_status_list_returns_all_locations_idle_by_default(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    resp = client.get("/api/lists/demo-001/viz-status")
    assert resp.status_code == 200

    body = resp.json()
    assert body["list_id"] == "demo-001"
    assert {r["location_id"] for r in body["rows"]} == {1, 2}
    assert all(r["viz_status"] == "Idle" for r in body["rows"])
    assert all(r["sort_rank"] == 2 for r in body["rows"])


def test_viz_status_list_action_first_order(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    from app.core import vizgrid

    con = duckdb.connect(db_path)
    try:
        # The store contract is always derived, so a Complete row must carry the current
        # contract to read Complete. A NULL contract is a pyramid-era row and correctly reads
        # Idle `format_changed` (asserted in test_vizgrid_readiness.py).
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, viz_contract) VALUES (?, ?, ?, ?)",
            ["demo-001", 1, "Complete", vizgrid.VIZGRID_CONTRACT],
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, ?, ?)",
            ["demo-001", 2, "Failed"],
        )
    finally:
        con.close()

    client = _client(_cfg(db_path), monkeypatch)
    resp = client.get("/api/lists/demo-001/viz-status")
    assert resp.status_code == 200

    rows = resp.json()["rows"]
    location_ids = [r["location_id"] for r in rows]
    statuses = [r["viz_status"] for r in rows]

    assert location_ids == [2, 1]
    assert statuses == ["Failed", "Complete"]
    # negative control: proves this is not raw location_id ascending
    assert location_ids != sorted(location_ids)


def test_viz_status_list_missing_table_degrades_undetermined(tmp_path, monkeypatch):
    """A missing viz_status table is an undetermined read, never a nothing-is-outstanding
    Idle. The list projection returns `undetermined` with sort rank 1 (this is the
    list-endpoint case; the per-row case is tested separately)."""
    db_path = _seed_min_db(tmp_path)
    con = duckdb.connect(db_path)
    try:
        con.execute("DROP TABLE viz_status")
    finally:
        con.close()

    client = _client(_cfg(db_path), monkeypatch)
    resp = client.get("/api/lists/demo-001/viz-status")
    assert resp.status_code == 200

    rows = resp.json()["rows"]
    assert len(rows) == 2
    assert all(r["viz_status"] == "undetermined" for r in rows)
    assert all(r["sort_rank"] == 1 for r in rows)


def test_viz_status_list_reflects_tag_transition(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    tagged = client.post("/api/lists/demo-001/locations/1/viz-tag")
    assert tagged.status_code == 200
    assert tagged.json()["ok"] is True

    bulk = client.get("/api/lists/demo-001/viz-status")
    assert bulk.status_code == 200

    row = next(r for r in bulk.json()["rows"] if r["location_id"] == 1)
    assert row["viz_status"] == "Requested"
    assert row["sort_rank"] == 3


def test_viz_status_list_excludes_aggregate(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)
    con = duckdb.connect(db_path)
    try:
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                "demo-001",
                -1,
                -1,
                "All locations",
                "ok",
                '{"type":"Polygon","coordinates":[[[0,0],[0,0.01],[0.01,0.01],[0.01,0],[0,0]]]}',
            ],
        )
    finally:
        con.close()

    client = _client(_cfg(db_path), monkeypatch)
    resp = client.get("/api/lists/demo-001/viz-status")
    assert resp.status_code == 200

    rows = resp.json()["rows"]
    location_ids = [r["location_id"] for r in rows]
    assert -1 not in location_ids
    assert all(loc_id >= 0 for loc_id in location_ids)


def test_footprint_state_reflects_budget(tmp_path, monkeypatch):
    db_path = _seed_min_db(tmp_path)

    small_budget = _client(_cfg(db_path, memory_budget_gb=1.5), monkeypatch)
    beyond = small_budget.get("/api/lists/demo-001/locations/2/viz-status")
    assert beyond.status_code == 200
    assert beyond.json()["footprint_state"] == "beyond"

    huge_budget = _client(_cfg(db_path, memory_budget_gb=5000.0), monkeypatch)
    within = huge_budget.get("/api/lists/demo-001/locations/2/viz-status")
    assert within.status_code == 200
    assert within.json()["footprint_state"] == "within"


def test_viz_endpoints_registered():
    app = create_app()
    paths: set[str] = set()
    for route in app.routes:
        if hasattr(route, "path"):
            paths.add(route.path)
        elif hasattr(route, "original_router"):
            for sub in route.original_router.routes:
                if hasattr(sub, "path"):
                    paths.add(sub.path)

    assert "/api/lists/{list_id}/locations/{loc_id}/viz-status" in paths
    assert "/api/lists/{list_id}/viz-status" in paths
    assert "/api/lists/{list_id}/locations/{loc_id}/viz-tag" in paths
    assert "/api/lists/{list_id}/locations/{loc_id}/viz-cancel" in paths
    assert "/api/lists/{list_id}/locations/{loc_id}/viz-retry" in paths


# ============================================================================
# Endpoint tests for the failure_reason column and legacy-database degradation.
# ============================================================================

_LEGACY_VIZ_STATUS_DDL = """
CREATE TABLE IF NOT EXISTS viz_status (
    list_id       TEXT    NOT NULL,
    location_id   INTEGER NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'Idle',
    requested_at  TIMESTAMP,
    processing_at TIMESTAMP,
    completed_at  TIMESTAMP,
    failed_at     TIMESTAMP,
    error_message TEXT,
    updated_at    TIMESTAMP DEFAULT now(),
    PRIMARY KEY (list_id, location_id)
);
"""


def _seed_legacy_min_db(tmp_path, *, list_id: str = "demo-001") -> str:
    """Seed the _seed_min_db shape but with the legacy viz_status table (no
    failure_reason column) -- a database created before that column existed."""
    path = str(tmp_path / "legacy-api.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            if "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
                con.execute(_LEGACY_VIZ_STATUS_DDL)
            else:
                con.execute(ddl)

        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) "
            "VALUES (?, ?, ?, ?)",
            [list_id, "Demo List", 2, ["post2020"]],
        )
        for loc_id, name in [(1, "AOI-small"), (2, "AOI-large")]:
            con.execute(
                "INSERT INTO post2020_results "
                "(list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    list_id,
                    loc_id,
                    loc_id - 1,
                    name,
                    "ok",
                    '{"type":"Polygon","coordinates":[[[0,0],[0,0.01],[0.01,0.01],[0.01,0],[0,0]]]}',
                ],
            )
    finally:
        con.close()
    return path


def _seed_unrelated_binder_min_db(tmp_path, *, list_id: str = "demo-001") -> str:
    """Fixture: viz_status with failure_reason present and updated_at absent -- the
    read paths' own SELECT raises BinderException with the target column present."""
    path = str(tmp_path / "unrelated-binder-api.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            if "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
                con.execute(
                    "CREATE TABLE IF NOT EXISTS viz_status (\n"
                    "    list_id       TEXT    NOT NULL,\n"
                    "    location_id   INTEGER NOT NULL,\n"
                    "    status        TEXT    NOT NULL DEFAULT 'Idle',\n"
                    "    requested_at  TIMESTAMP,\n"
                    "    processing_at TIMESTAMP,\n"
                    "    completed_at  TIMESTAMP,\n"
                    "    failed_at     TIMESTAMP,\n"
                    "    error_message TEXT,\n"
                    "    failure_reason TEXT,\n"
                    "    PRIMARY KEY (list_id, location_id)\n"
                    ");"
                )
            else:
                con.execute(ddl)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) "
            "VALUES (?, ?, ?, ?)",
            [list_id, "Demo List", 2, ["post2020"]],
        )
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [
                list_id,
                1,
                0,
                "AOI-small",
                "ok",
                '{"type":"Polygon","coordinates":[[[0,0],[0,0.01],[0.01,0.01],[0.01,0],[0,0]]]}',
            ],
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, failure_reason) "
            "VALUES (?, ?, ?, ?)",
            [list_id, 1, "Failed", "boom"],
        )
    finally:
        con.close()
    return path


def test_endpoints_200_with_field_on_current_db(tmp_path, monkeypatch):
    """On a database where the column exists the endpoints return 200 with
    `failure_reason: null` present in the body. (A legacy database cannot return 200: the
    endpoints hold a read-only connection, so the legacy outcome is 503 -- see the
    legacy-endpoint test below.)"""
    db_path = _seed_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    read = client.get("/api/lists/demo-001/locations/1/viz-status")
    assert read.status_code == 200
    assert read.json()["failure_reason"] is None

    listing = client.get("/api/lists/demo-001/viz-status")
    assert listing.status_code == 200
    rows = listing.json()["rows"]
    assert all(r["failure_reason"] is None for r in rows)


def test_legacy_endpoints_503_heal_rejected(tmp_path, monkeypatch):
    """The endpoints hold a read-only connection, so on a legacy database the heal is
    unavailable and both endpoints return 503 with the closed HEAL_REJECTED payload
    (compared by equality), and never 200 / Idle."""
    db_path = _seed_legacy_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    read = client.get("/api/lists/demo-001/locations/1/viz-status")
    assert read.status_code == 503
    assert read.status_code != 200
    body = read.json()
    assert body["detail"] == {
        "code": "HEAL_REJECTED",
        "remedy": "run_schema_migration_writable",
    }
    assert "Idle" not in json.dumps(body)

    listing = client.get("/api/lists/demo-001/viz-status")
    assert listing.status_code == 503
    assert listing.json()["detail"] == {
        "code": "HEAL_REJECTED",
        "remedy": "run_schema_migration_writable",
    }


def test_endpoint_unrelated_binder_not_503_migration(tmp_path, monkeypatch):
    """The endpoint does not answer an unrelated defect with a 503 'schema migration
    required': the unrelated BinderException propagates as itself (the raw driver
    exception escapes the read path, as an unhandled defect does), never a confident
    wrong diagnosis."""
    db_path = _seed_unrelated_binder_min_db(tmp_path)
    client = _client(_cfg(db_path), monkeypatch)

    with pytest.raises(duckdb.BinderException):
        client.get("/api/lists/demo-001/locations/1/viz-status")


def _arrange_catalog_unreadable(monkeypatch):
    from app.core import viz_status as _vz

    def _state_fails(conn):
        raise duckdb.ConnectionException("connection closed")

    monkeypatch.setattr(_vz, "failure_reason_column_state", _state_fails)


def _arrange_table_absent(monkeypatch):
    from app.core import viz_status as _vz

    monkeypatch.setattr(_vz, "failure_reason_column_state", lambda conn: "TABLE_ABSENT")


def _arrange_heal_rejected(monkeypatch):
    pass  # production shape: the endpoint's read-only connection makes the ALTER fail


def _arrange_heal_failed(monkeypatch):
    from app.core import viz_status as _vz

    def _heal_raises(conn):
        raise duckdb.CatalogException("Column with name failure_reason already exists!")

    monkeypatch.setattr(_vz, "heal_failure_reason_column", _heal_raises)


def _arrange_heal_ineffective(monkeypatch):
    from app.core import viz_status as _vz

    monkeypatch.setattr(_vz, "heal_failure_reason_column", lambda conn: None)


@pytest.mark.parametrize(
    "case_name,expected_code,arrange,endpoint",
    [
        ("catalog_unreadable", "CATALOG_UNREADABLE", _arrange_catalog_unreadable, True),
        # table_absent is checked at the helper and raise-site unit level, with no
        # endpoint-503 assertion: the real missing-table path (CatalogException ->
        # UNDETERMINED) is covered by the list-endpoint test above and is no longer Idle.
        ("table_absent", "TABLE_ABSENT", _arrange_table_absent, False),
        ("heal_rejected", "HEAL_REJECTED", _arrange_heal_rejected, True),
        ("heal_failed", "HEAL_FAILED", _arrange_heal_failed, True),
        ("heal_ineffective", "HEAL_INEFFECTIVE", _arrange_heal_ineffective, True),
    ],
    ids=lambda v: v if isinstance(v, str) else "",
)
def test_refusal_body_discriminates(
    tmp_path, monkeypatch, case_name, expected_code, arrange, endpoint
):
    """The refusal body discriminates -- parametrized over all five unavailable codes.
    CATALOG_UNREADABLE, HEAL_REJECTED, HEAL_FAILED and HEAL_INEFFECTIVE are asserted
    through the endpoint: 503 with exactly {"code", "remedy"}, and 'schema migration
    required' never appears in the body. TABLE_ABSENT is asserted at the helper and
    raise-site unit level. The totality assertion lives in the same test."""
    import json as _json

    from app.results.viz_status_vocab import (
        VIZ_UNAVAILABLE_CODES,
        VIZ_UNAVAILABLE_REMEDY,
        viz_status_unavailable_payload,
    )

    db_path = _seed_legacy_min_db(tmp_path)
    arrange(monkeypatch)

    if endpoint:
        client = _client(_cfg(db_path), monkeypatch)
        resp = client.get("/api/lists/demo-001/locations/1/viz-status")
        assert resp.status_code == 503
        body = resp.json()
        assert body["detail"] == {
            "code": expected_code,
            "remedy": VIZ_UNAVAILABLE_REMEDY[expected_code],
        }
        assert "schema migration required" not in _json.dumps(body)
        if expected_code == "HEAL_REJECTED":
            # Positive control: the migration remedy is representable at all, proving
            # the absences above are measurements and not a broken assertion.
            assert body["detail"]["remedy"] == "run_schema_migration_writable"
    else:
        # table_absent -- helper + raise-site unit level (no endpoint assertion).
        # helper level: a table-absent DB returns TABLE_ABSENT
        con = duckdb.connect(str(tmp_path / "member2-no-table.duckdb"))
        try:
            assert vz.failure_reason_column_state(con) == "TABLE_ABSENT"
        finally:
            con.close()
        # raise-site unit level via the state-query-race hook (table dropped between
        # the binding SELECT and the state read): REFUSES, does not heal
        con2 = duckdb.connect(db_path)  # RW legacy connection
        try:
            with pytest.raises(vz.VizStatusSchemaUnavailable) as ei:
                vz.get_status_row(con2, "demo-001", 1)
            assert ei.value.code == "TABLE_ABSENT"
            assert viz_status_unavailable_payload(ei.value) == {
                "code": "TABLE_ABSENT",
                "remedy": VIZ_UNAVAILABLE_REMEDY["TABLE_ABSENT"],
            }
        finally:
            con2.close()

    # TOTALITY, in the same test: a sixth code without a remedy, or a code added without
    # a case here, fails this instead of returning None in a response body.
    assert set(VIZ_UNAVAILABLE_REMEDY) == set(VIZ_UNAVAILABLE_CODES)
    assert set(VIZ_UNAVAILABLE_CODES) == {
        "CATALOG_UNREADABLE",
        "TABLE_ABSENT",
        "HEAL_REJECTED",
        "HEAL_FAILED",
        "HEAL_INEFFECTIVE",
    }
