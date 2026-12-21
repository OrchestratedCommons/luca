# SPDX-License-Identifier: Apache-2.0

"""A rerun placeholder (INCOMPLETE 0/N, identity rows only) is not exportable.

The placeholder's rows are CSV body rows, but no object in it has finished, so the
export gate refuses it with NOTHING_COMPUTED on the CSV route, the data-used
sidecar and the permission endpoint. Once one object finishes, the whole-list export is
still refused (LIST_NOT_FINISHED) while that one location's export is permitted.
"""

import duckdb
import pytest

from app.results.bridge import seed_pending_list
from app.results.export_gate import LIST_NOT_FINISHED, NOTHING_COMPUTED, export_permission
from app.results.schema import init_db

_ROWS = [
    (1, 0, "Plot A", '{"type":"Point","coordinates":[0,0]}', 10.0, None),
    (2, 1, "Plot B", '{"type":"Point","coordinates":[1,1]}', 12.0, None),
]


def _seed_placeholder(db_path: str, list_id: str = "pending-001") -> None:
    conn = duckdb.connect(db_path)
    try:
        init_db(conn)
        seed_pending_list(conn, list_id, "Pending", None, _ROWS)
    finally:
        conn.close()


@pytest.mark.parametrize("analysis", ["post2020", "alerts"])
def test_pending_placeholder_refused_by_the_gate(tmp_path, analysis):
    db = str(tmp_path / "pending.duckdb")
    _seed_placeholder(db)
    conn = duckdb.connect(db)
    try:
        perm = export_permission(conn, "pending-001", analysis=analysis)
    finally:
        conn.close()
    assert perm.permitted is False
    assert perm.reason == NOTHING_COMPUTED
    assert (perm.computed, perm.total) == (0, 2)


def test_one_finished_object_permits_only_that_location(tmp_path):
    db = str(tmp_path / "pending.duckdb")
    _seed_placeholder(db)
    conn = duckdb.connect(db)
    try:
        conn.execute(
            "UPDATE post2020_results SET status = 'ok' WHERE list_id = 'pending-001' AND location_id = 1"
        )
        whole = export_permission(conn, "pending-001", analysis="post2020")
        assert (whole.permitted, whole.reason) == (False, LIST_NOT_FINISHED)
        assert export_permission(conn, "pending-001", analysis="post2020", loc_id=1).permitted is True
        assert export_permission(conn, "pending-001", analysis="post2020", loc_id=2).permitted is False
        # alerts has no finished object yet: still refused for that analysis
        assert export_permission(conn, "pending-001", analysis="alerts").reason == NOTHING_COMPUTED
    finally:
        conn.close()


@pytest.mark.parametrize(
    "path",
    [
        "/api/lists/pending-001/export?analysis=post2020",
        "/api/lists/pending-001/export?analysis=alerts",
        "/api/lists/pending-001/export/data-used?analysis=post2020",
    ],
)
def test_pending_placeholder_export_routes_return_409(client, demo_db, path):
    _seed_placeholder(demo_db)
    res = client.get(path)
    assert res.status_code == 409, res.text
    assert res.json()["detail"]["code"] == "EXPORT_NOTHING_COMPUTED"


def test_pending_placeholder_permission_endpoint_refuses(client, demo_db):
    _seed_placeholder(demo_db)
    res = client.get("/api/lists/pending-001/export/permission?analysis=post2020")
    assert res.status_code == 200
    body = res.json()
    assert body["permitted"] is False
    assert body["reason"] == NOTHING_COMPUTED
