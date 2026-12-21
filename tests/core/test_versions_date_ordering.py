# SPDX-License-Identifier: Apache-2.0
"""Unparsable dates are listed last, and only a trailing Z is normalised."""
from __future__ import annotations

from app.core.versions import _instant
from tests.api.test_local_data_versions_malformed_records import _dates, _row


def test_unparsable_date_listed_last_parsable_newest_first():
    got = _dates([_row("a", "2026-01-01T10:00:00Z"), _row("b", "garbage"), _row("c", "2026-03-01T10:00:00Z"),
                  _row("d", "2025-01-01T10:00:00Z")])
    assert [k for k, _d in got] == ["content:c", "content:a", "content:d", "content:b"]


def test_only_trailing_z_is_normalised():
    assert _instant("2026-01-01T10:00:00Z")[0] == 0
    assert _instant("2026-01-01T10:00:00Z") [:2] == _instant("2026-01-01T10:00:00+00:00")[:2]
    assert _instant("2026-01-01T10:00:00ZZ")[0] == 1
