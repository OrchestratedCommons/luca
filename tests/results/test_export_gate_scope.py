# SPDX-License-Identifier: Apache-2.0

"""The export gate's scope: a whole-list export needs the LIST complete; a per-location export needs
THAT location finished.

"We show no metrics and permit no exports until analysis for an object has been computed fully to a
finished state." A list with one finished and one unfinished location is not finished, so its list
CSV, its list data-used file and its CLI export are refused; the PDF of its unfinished location is
refused; the PDF of its finished location is permitted. A complete list still exports (positive
control: "export works" is told apart from "the gate refuses everything").
"""

import duckdb
import pytest
from click.testing import CliRunner

from app.cli import cli
from app.results.export_gate import export_permission

# The refusal reasons, spelled out so each test fails on its own where the gate is list-wide.
LIST_NOT_FINISHED = "LIST_NOT_FINISHED"
LOCATION_NOT_FINISHED = "LOCATION_NOT_FINISHED"

_LIST = "demo-001"


def _location_ids(db: str) -> list[int]:
    con = duckdb.connect(db)
    try:
        rows = con.execute(
            "SELECT location_id FROM post2020_results WHERE list_id = ? AND location_id >= 0 ORDER BY location_id",
            [_LIST],
        ).fetchall()
    finally:
        con.close()
    return [int(r[0]) for r in rows]


@pytest.fixture
def mixed(demo_db):
    """The demo list made unfinished: its last location has no finished result for either analysis."""
    ids = _location_ids(demo_db)
    finished, unfinished = ids[0], ids[-1]
    con = duckdb.connect(demo_db)
    try:
        for table in ("post2020_results", "alerts_results"):
            con.execute(f"UPDATE {table} SET status = 'pending' WHERE list_id = ? AND location_id = ?", [_LIST, unfinished])
        con.execute("UPDATE lists SET status = 'INCOMPLETE', computed = ?, total = ? WHERE list_id = ?",
                    [len(ids) - 1, len(ids), _LIST])
    finally:
        con.close()
    return {"db": demo_db, "finished": finished, "unfinished": unfinished}


# --- whole-list exports ---------------------------------------------------------------------------

@pytest.mark.parametrize("analysis", ["post2020", "alerts"])
def test_gate_refuses_a_partial_list(mixed, analysis):
    con = duckdb.connect(mixed["db"])
    try:
        perm = export_permission(con, _LIST, analysis=analysis)
    finally:
        con.close()
    assert perm.permitted is False
    assert perm.reason == LIST_NOT_FINISHED


@pytest.mark.parametrize(
    "path",
    [
        f"/api/lists/{_LIST}/export?analysis=post2020",
        f"/api/lists/{_LIST}/export?analysis=alerts",
        f"/api/lists/{_LIST}/export/data-used?analysis=post2020",
        f"/api/lists/{_LIST}/export/data-used?analysis=alerts",
    ],
)
def test_list_exports_of_a_partial_list_are_refused(client, mixed, path):
    res = client.get(path)
    assert res.status_code == 409, res.text
    detail = res.json()["detail"]
    assert detail["code"] == "EXPORT_LIST_INCOMPLETE"
    assert detail["list_status"] == "INCOMPLETE"
    assert b"location_id" not in res.content


def test_permission_endpoint_refuses_a_partial_list(client, mixed):
    body = client.get(f"/api/lists/{_LIST}/export/permission?analysis=post2020").json()
    assert body["permitted"] is False
    assert body["reason"] == LIST_NOT_FINISHED


@pytest.mark.parametrize("analysis", ["post2020", "alerts"])
def test_cli_list_export_of_a_partial_list_writes_nothing(mixed, analysis, tmp_path):
    out = tmp_path / "out.csv"
    result = CliRunner().invoke(cli, ["export", _LIST, "--db", mixed["db"], "--analysis", analysis, "-o", str(out)])
    assert result.exit_code != 0, result.output
    assert "EXPORT_LIST_INCOMPLETE" in result.output
    assert not out.exists()
    assert b"location_id" not in result.stdout_bytes


# --- per-location exports -------------------------------------------------------------------------

def test_pdf_permission_refuses_an_unfinished_location(client, mixed):
    body = client.get(
        f"/api/lists/{_LIST}/export/permission?analysis=post2020&loc_id={mixed['unfinished']}"
    ).json()
    assert body["permitted"] is False
    assert body["reason"] == LOCATION_NOT_FINISHED


def test_pdf_permission_permits_a_finished_location_of_a_partial_list(client, mixed):
    body = client.get(
        f"/api/lists/{_LIST}/export/permission?analysis=post2020&loc_id={mixed['finished']}"
    ).json()
    assert body["permitted"] is True
    assert body["reason"] is None


def test_location_exports_of_an_unfinished_location_are_refused(client, mixed):
    loc = mixed["unfinished"]
    for path in (f"/api/lists/{_LIST}/locations/{loc}/export",
                 f"/api/lists/{_LIST}/export/data-used?loc_id={loc}"):
        res = client.get(path)
        assert res.status_code == 409, (path, res.text)
        assert res.json()["detail"]["code"] == "EXPORT_NOT_FINISHED"


def test_location_csv_of_a_finished_location_of_a_partial_list_exports(client, mixed):
    res = client.get(f"/api/lists/{_LIST}/locations/{mixed['finished']}/export")
    assert res.status_code == 200, res.text
    assert b"location_id" in res.content


# --- positive control: a complete list still exports ------------------------------------------

@pytest.mark.parametrize(
    "path",
    [
        f"/api/lists/{_LIST}/export?analysis=post2020",
        f"/api/lists/{_LIST}/export?analysis=alerts",
        f"/api/lists/{_LIST}/export/data-used?analysis=post2020",
    ],
)
def test_a_complete_list_still_exports(client, path):
    res = client.get(path)
    assert res.status_code == 200, res.text


def test_a_complete_list_permits_its_locations_pdf(client, demo_db):
    loc = _location_ids(demo_db)[0]
    body = client.get(f"/api/lists/{_LIST}/export/permission?analysis=post2020&loc_id={loc}").json()
    assert body["permitted"] is True


def test_cli_export_of_a_complete_list_writes_the_csv(demo_db, tmp_path):
    out = tmp_path / "out.csv"
    result = CliRunner().invoke(cli, ["export", _LIST, "--db", demo_db, "--analysis", "post2020", "-o", str(out)])
    assert result.exit_code == 0, result.output
    assert b"location_id,location_name" in out.read_bytes()
