# SPDX-License-Identifier: Apache-2.0
"""Null / malformed List records never 500 the version home, and mixed ISO suffixes sort correctly."""
from __future__ import annotations

from app.core.versions import version_home
from tests.api.test_api_settings_local_data import _seed_lists, local_data_client  # noqa: F401


def test_null_and_malformed_list_records_do_not_500(local_data_client):
    client, cfg_path, _overlay, _loader, _fixture = local_data_client
    _seed_lists(cfg_path.parent, [("l1", "List A", None), ("l2", "List B", "{not json"), ("l3", "List C", "[1]"),
                                  ("l4", "List D", '{"tcl_year": "oops"}')])
    resp = client.get("/api/settings/local-data")
    assert resp.status_code == 200
    body = resp.json()
    assert body["lists_state"] == "ok"
    assert {r["list_id"] for d in body["datasets"] for r in d["lists_unrecorded"]} >= {"l1", "l2", "l3"}


def _row(vid, upd):
    return {"version_id": vid, "origin": "downloaded", "upstream_location": None, "hash": vid, "updatetime": upd,
            "copied_at": None, "local_path": None, "local_fingerprint": None}


def _dates(rows):
    out = version_home("tcl_year", rows=rows, entries=[], records=[], selected_row=None, current_identity=None,
                       snapshot_entry=None, read_at=None)
    return [(v["key"], v["date"]) for v in out["versions"]]


def test_mixed_iso_suffixes_order_chronologically():
    # same second: 10:00:00.500+00:00 is LATER than 10:00:00Z, yet 'Z' > '.' lexicographically
    got = _dates([_row("a", "2026-01-01T10:00:00Z"), _row("b", "2026-01-01T10:00:00.500+00:00")])
    assert [k for k, _d in got] == ["content:b", "content:a"]


def test_min_picks_earliest_instant_across_suffixes():
    row1 = _row("a", "2026-01-01T10:00:00.500+00:00")
    row2 = dict(_row("a2", "2026-01-01T10:00:00Z"), hash="a")
    out = version_home("tcl_year", rows=[row1, row2], entries=[], records=[], selected_row=None,
                       current_identity=None, snapshot_entry=None, read_at=None)
    assert out["versions"][0]["date"] == "2026-01-01T10:00:00Z"


def test_offset_forms_compare_by_instant():
    # 10:00+02:00 is 08:00Z (earlier than 09:00Z) though it sorts later as text
    got = _dates([_row("a", "2026-01-01T09:00:00Z"), _row("b", "2026-01-01T10:00:00+02:00")])
    assert [k for k, _d in got] == ["content:a", "content:b"]
