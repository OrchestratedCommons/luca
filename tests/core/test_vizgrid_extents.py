# SPDX-License-Identifier: Apache-2.0

"""The per-Location footprint (native pixel window) and the fingerprint memo."""
from __future__ import annotations

from pathlib import Path

import duckdb
import pytest

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import vizgrid, vizgrid_wire
from app.results import schema

PITCH = tc.LATTICE_PITCH_DEG


def _cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root=str(tmp_path / "src"), uris={}, cache_dir=str(tmp_path / "cache")),
        output=OutputConfig(duckdb_path=str(tmp_path / "results.duckdb")),
        viz=VizConfig(),
    )


def _geom_native(row0: int, row1: int, col0: int, col1: int) -> str:
    """A GeoJSON polygon whose bbox is exactly native px [row0, row1) x [col0, col1)."""
    west = -180.0 + col0 * PITCH
    east = -180.0 + col1 * PITCH
    north = 90.0 - row0 * PITCH
    south = 90.0 - row1 * PITCH
    return (
        '{"type":"Polygon","coordinates":[['
        f"[{west},{south}],[{east},{south}],[{east},{north}],[{west},{north}],[{west},{south}]"
        "]]}"
    )


def _seed_db(tmp_path: Path, rows: list[tuple[str, int, str | None]]) -> str:
    path = str(tmp_path / "results.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            con.execute(ddl)
        for list_id, loc_id, geom in rows:
            con.execute(
                "INSERT INTO post2020_results "
                "(list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [list_id, loc_id, 0, "n", "ok", geom],
            )
    finally:
        con.close()
    return path


def test_extents_fingerprint_memo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _cfg(tmp_path)
    db = _seed_db(
        tmp_path,
        [
            ("synthetic_L_fixture", 1, _geom_native(0, 128, 0, 128)),
            ("synthetic_L_fixture", 2, _geom_native(0, 64, 128, 192)),
            ("synthetic_L_fixture", -1, _geom_native(0, 10, 0, 10)),  # the aggregate row is excluded
            ("synthetic_L_fixture", 3, None),  # NULL geometry -> skipped
            ("synthetic_other_fixture", 1, _geom_native(0, 32, 0, 32)),
        ],
    )
    vizgrid._extents_memo.clear()
    con = duckdb.connect(db)

    reads: list[str] = []
    real = vizgrid._read_extents

    def _spy(conn, list_id):
        reads.append(list_id)
        return real(conn, list_id)

    monkeypatch.setattr(vizgrid_wire, "_read_extents", _spy)

    first = vizgrid.extents(con, "synthetic_L_fixture")
    assert len(reads) == 1
    # Only the List's own rows: the aggregate row (-1) is excluded, the NULL geometry is skipped.
    assert first.location_ids == (1, 2)
    assert first.skipped == 1
    assert first.windows == (
        tc.NativeWindow(0, 0, 128, 128),
        tc.NativeWindow(0, 128, 64, 192),
    )
    assert vizgrid.footprint(_geom_native(0, 128, 0, 128)) == tc.NativeWindow(0, 0, 128, 128)

    # A second call runs the fingerprint query and NOT the geometry read.
    second = vizgrid.extents(con, "synthetic_L_fixture")
    assert len(reads) == 1
    assert second == first

    # A Location added is seen on the next call.
    con.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, geometry_geojson) VALUES (?, ?, ?, ?, ?, ?)",
        ["synthetic_L_fixture", 4, 0, "n", "ok", _geom_native(0, 16, 0, 16)],
    )
    added = vizgrid.extents(con, "synthetic_L_fixture")
    assert len(reads) == 2
    assert added.location_ids == (1, 2, 4)

    # One removed is seen on the next call.
    con.execute(
        "DELETE FROM post2020_results WHERE list_id = ? AND location_id = ?",
        ["synthetic_L_fixture", 4],
    )
    removed = vizgrid.extents(con, "synthetic_L_fixture")
    assert len(reads) == 3
    assert removed.location_ids == (1, 2)

    # One re-shaped with the count unchanged is seen on the next call.
    con.execute(
        "UPDATE post2020_results SET geometry_geojson = ? WHERE list_id = ? AND location_id = ?",
        [_geom_native(0, 256, 0, 256), "synthetic_L_fixture", 1],
    )
    reshaped = vizgrid.extents(con, "synthetic_L_fixture")
    assert len(reads) == 4
    assert reshaped.windows[0] == tc.NativeWindow(0, 0, 256, 256)

    # An empty List gives no windows.
    empty = vizgrid.extents(con, "synthetic_empty_fixture")
    assert empty.windows == ()
    assert empty.location_ids == ()
    assert empty.skipped == 0

    # An unparseable geometry raises ExtentsUnknown naming (list_id, location_id) and memoizes nothing.
    con.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, geometry_geojson) VALUES (?, ?, ?, ?, ?, ?)",
        ["synthetic_bad_fixture", 7, 0, "n", "ok", "{not json"],
    )
    before = len(reads)
    with pytest.raises(vizgrid.ExtentsUnknown) as excinfo:
        vizgrid.extents(con, "synthetic_bad_fixture")
    assert excinfo.value.list_id == "synthetic_bad_fixture"
    assert excinfo.value.location_id == 7
    # Nothing was memoized: the next call reads the geometry again.
    with pytest.raises(vizgrid.ExtentsUnknown):
        vizgrid.extents(con, "synthetic_bad_fixture")
    assert len(reads) == before + 2

    con.close()
