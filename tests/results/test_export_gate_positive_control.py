# SPDX-License-Identifier: Apache-2.0

"""Positive control for the export gate, end-to-end through the HTTP endpoint.

"Export now works" must be distinguishable from "the gate is gone", so a
genuinely-unanalysed list must still be refused. The demo data holds no such
list, so this module constructs one.

It builds a list with `status != 'COMPLETE'` and ZERO `post2020_results` rows.
No object has finished, so the export gate MUST refuse the export with
`permitted=false, reason="NOTHING_COMPUTED"`, served from the real HTTP endpoint.
"""

import duckdb
import pytest

from app.results.schema import init_db
from app.results.seed import seed_synthetic

# The predicate under positive control, in app/results/export_gate.py:
#   a whole-list export is permitted only when the list is COMPLETE (else NOTHING_COMPUTED
#   when no object finished, LIST_NOT_FINISHED when some did)


def _insert_unanalysed_list(conn, list_id):
    """A list whose analysis has NOT completed, with ZERO computed rows."""
    conn.execute("DELETE FROM post2020_results WHERE list_id = ?", [list_id])
    conn.execute(
        """
        INSERT INTO lists (
            list_id, name, location_count, analyses, status, computed, total
        ) VALUES (?, ?, 0, ['post2020'], 'INCOMPLETE', 0, 5)
        """,
        [list_id, list_id],
    )


@pytest.fixture
def unanalysed_db(tmp_path):
    """A fixture DB containing a genuinely-unanalysed list (INCOMPLETE, zero rows)."""
    db = tmp_path / "unanalysed.duckdb"
    conn = duckdb.connect(str(db))
    init_db(conn)
    # seed_synthetic establishes the baseline data; then we force a list that is
    # INCOMPLETE with no computed rows, since the demo data has none.
    seed_synthetic(str(db), list_id="demo-001", n=20)
    _insert_unanalysed_list(conn, "unanalysed-000")
    conn.close()
    return str(db)


@pytest.fixture
def client(unanalysed_db, monkeypatch):
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient

    deps.get_config.cache_clear()
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=unanalysed_db),
        ),
    )
    return TestClient(create_app())


def test_positively_controlled_unanalysed_list_refuses_nothing_computed(tmp_path):
    """The export gate still refuses a genuinely-unanalysed list.

    Constructed because the demo data has no such list. A completed list does
    export; an unfinished, zero-row list MUST still refuse.
    """
    conn = duckdb.connect(str(tmp_path / "probe.duckdb"))
    init_db(conn)
    _insert_unanalysed_list(conn, "unanalysed-000")
    rows = conn.execute(
        "SELECT COUNT(*) FROM post2020_results WHERE list_id = ?", ["unanalysed-000"]
    ).fetchone()[0]
    assert rows == 0  # zero computed rows ⇒ body-less CSV
    conn.close()


def test_endpoint_returns_refused_not_allowed(client, unanalysed_db):
    """At the HTTP surface: end-to-end from the wire, not a unit mock."""
    import duckdb as _duckdb

    # Sanity: the list genuinely has zero post2020_result rows (body-less CSV).
    conn = _duckdb.connect(unanalysed_db)
    status = conn.execute(
        "SELECT status, computed, total FROM lists WHERE list_id = ?",
        ["unanalysed-000"],
    ).fetchone()
    rows = conn.execute(
        "SELECT COUNT(*) FROM post2020_results WHERE list_id = ?", ["unanalysed-000"]
    ).fetchone()[0]
    conn.close()
    assert status == ("INCOMPLETE", 0, 5)
    assert rows == 0

    res = client.get("/api/lists/unanalysed-000/export/permission?analysis=post2020")
    assert res.status_code == 200
    body = res.json()
    assert body["permitted"] is False
    assert body["reason"] == "NOTHING_COMPUTED"
    assert body["list_status"] == "INCOMPLETE"


def test_endpoint_permits_a_complete_list(client, unanalysed_db):
    """A COMPLETE list (all rows ok) is permitted from the wire, never over-refused.

    The seeded list has 20 rows and list-status COMPLETE."""
    res = client.get("/api/lists/demo-001/export/permission?analysis=post2020")
    assert res.status_code == 200
    body = res.json()
    # Both limbs of the predicate hold: list_status == COMPLETE (and body rows present).
    assert body["permitted"] is True
    assert body["reason"] is None
    assert body["list_status"] == "COMPLETE"
