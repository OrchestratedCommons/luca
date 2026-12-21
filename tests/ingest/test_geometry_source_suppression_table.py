# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

from app.ingest.validators import _GEOMETRY_SOURCE_SUPPRESSES


def test_geometry_source_suppression_table_is_pinned():
    assert _GEOMETRY_SOURCE_SUPPRESSES == {
        'point': ('geometry',),
        'wkt': ('latitude', 'longitude'),
    }
