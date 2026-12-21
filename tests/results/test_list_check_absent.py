# SPDX-License-Identifier: Apache-2.0

"""A run recorded before the WRI list check existed keeps its Data used statement exactly: no list_check key."""

from __future__ import annotations

from app.results import vintage

VINTAGE = {"schema": 1, "recorded_at": "2026-09-24T00:00:00Z",
           "profile": {"name": None, "state": "none", "as_of": None}}
MARKER = {"__vintage__": VINTAGE,
          "pixel_area": {"source_identity": "local:abc", "source_kind": "local", "uri": "/data/pixel_area.zarr"}}


def test_an_older_run_has_no_list_check_key():
    used = vintage.data_used(MARKER)
    assert used["recorded"] is True
    assert "list_check" not in used


def test_a_recorded_check_is_shown():
    check = {"checked_at": "2026-12-03T00:00:00Z", "ok": True, "cause": None,
             "used_list_from": "2026-12-03T00:00:00Z",
             "moved": [{"dataset": "int_dist", "old_location": "s3://b/old.zarr", "new_location": "s3://b/new.zarr"}]}
    marker = {**MARKER, "__vintage__": {**VINTAGE, "list_check": check}}
    assert vintage.data_used(marker)["list_check"] == check
