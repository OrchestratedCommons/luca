# SPDX-License-Identifier: Apache-2.0

"""A re-run copy's name is dateless.

A re-run list's name carries no locale date: the date is already shown by "Last processed" /
"Analysis updated" in the user's own locale, and names are not unique. A collision suffix
("<name> (2)", "<name> (3)" ...) keeps a copy distinguishable from the list it copies, and the name
stays dateless. There is one naming function (`rerun.new_name`). The `date_label` request field is
accepted and ignored.

The series continues: one trailing " (n)" is the base's generated suffix, so a copy of a copy
continues the series ("X (2)" -> "X (3)"), and every list name is compared trimmed and case-folded.

These tests exercise the real preview and start paths against a real display DB, with the ONE remote-ish dependency
(`current_sources`) stubbed to "nothing configured" and the rerun worker thread stubbed to a no-op (naming happens
before the worker starts, which is the property under test). No dataset, no S3, no network.
"""

from __future__ import annotations

import duckdb
import pytest

from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest import rerun
from app.results import schema as result_schema

pytestmark = pytest.mark.register

SOURCE_NAME = "Synthetic 278 plots"


def _cfg(db: str) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=False, job_sweep_interval_s=0),
        ),
    )


def _seed(db: str, *, list_id: str, name: str, n: int = 2) -> None:
    con = duckdb.connect(db)
    try:
        result_schema.init_db(con, [2021, 2022])
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, status, computed, total) VALUES (?, ?, ?, 'COMPLETE', ?, ?)",
            [list_id, name, n, n, n],
        )
        for i in range(n):
            con.execute(
                "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, 'ok', NULL)",
                [list_id, i + 1, i, f"Plot {i + 1}"],
            )
    finally:
        con.close()


def _taken(db: str) -> list[str]:
    con = duckdb.connect(db, read_only=True)
    try:
        return sorted(r[0] for r in con.execute("SELECT name FROM lists").fetchall())
    finally:
        con.close()


def test_new_name_is_dateless_and_takes_the_first_free_suffix(tmp_path):
    """The naming oracle itself: no date, and the first "<name> (n)" no list has (the source name itself is taken)."""
    db = str(tmp_path / "display.duckdb")
    _seed(db, list_id="L1", name=SOURCE_NAME)
    con = duckdb.connect(db)
    try:
        assert rerun.new_name(con, SOURCE_NAME) == "Synthetic 278 plots (2)"
        # a long name is clipped to the storage limit and still carries the suffix, never a date
        long_name = rerun.new_name(con, "x" * 300)
        assert long_name.endswith(" (2)") and len(long_name) <= rerun.MAX_NAME
        assert "2026" not in long_name and "/" not in long_name
    finally:
        con.close()


def test_preview_new_name_is_dateless_even_when_taken(tmp_path, monkeypatch):
    """A collision with existing identical names never changes the preview's `new_name`; it is still dateless."""
    db = str(tmp_path / "display.duckdb")
    _seed(db, list_id="L1", name=SOURCE_NAME)
    _seed(db, list_id="L2", name=SOURCE_NAME)  # production already holds three of these
    _seed(db, list_id="L3", name=SOURCE_NAME)

    monkeypatch.setattr(rerun, "current_sources", lambda cfg, with_versions=True: {})

    con = duckdb.connect(db)
    try:
        body = rerun.preview(_cfg(db), con, "L1")
    finally:
        con.close()

    assert body is not None
    assert body["name"] == SOURCE_NAME
    assert body["new_name"] == "Synthetic 278 plots (2)"     # dateless, first free suffix
    # the other lists' names are untouched
    assert _taken(db) == [SOURCE_NAME, SOURCE_NAME, SOURCE_NAME]


def test_start_names_the_new_list_dateless_and_leaves_existing_names(tmp_path, monkeypatch):
    """The started copy's name is dateless with the first free suffix; the source lists' names are unchanged."""
    db = str(tmp_path / "display.duckdb")
    _seed(db, list_id="L1", name=SOURCE_NAME)
    _seed(db, list_id="L2", name=SOURCE_NAME)

    monkeypatch.setattr(rerun, "current_sources", lambda cfg, with_versions=True: {})
    # the worker runs the analysis after the name is committed; the name is what this AC owns
    import app.ingest.contract as contract_mod

    monkeypatch.setattr(contract_mod, "run_rerun_job", lambda *a, **k: None)

    cfg = _cfg(db)
    started = rerun.start(cfg, "L1", acknowledge_cost=False)
    assert started is not None
    assert started["name"] == "Synthetic 278 plots (2)"

    con = duckdb.connect(db, read_only=True)
    try:
        rows = {r[0]: r[1] for r in con.execute("SELECT list_id, name FROM lists").fetchall()}
    finally:
        con.close()
    assert rows[started["list_id"]] == "Synthetic 278 plots (2)"
    assert rows["L1"] == SOURCE_NAME
    assert rows["L2"] == SOURCE_NAME
    assert len(rows) == 3


def _fresh_db(tmp_path, names: list[str], tag: str = "a") -> str:
    db = str(tmp_path / f"{tag}.duckdb")
    con = duckdb.connect(db)
    try:
        result_schema.init_db(con, [2021, 2022])   # an empty list set still has the lists table
    finally:
        con.close()
    for i, name in enumerate(names):
        _seed(db, list_id=f"{tag}-L{i + 1}", name=name, n=1)
    return db


def _name(db: str, original: str) -> str:
    con = duckdb.connect(db)
    try:
        return rerun.new_name(con, original)
    finally:
        con.close()


def test_new_name_series_and_copy_of_a_copy(tmp_path):
    """The copy series: a fresh source gets " (2)"; taken copies push to the next free " (n)"; and a copy
    of a copy (the source already ends " (2)") continues the series, never "X (2) (2)"."""
    assert _name(_fresh_db(tmp_path, ["X"]), "X") == "X (2)"
    assert _name(_fresh_db(tmp_path, ["X", "X (2)"], tag="b"), "X") == "X (3)"
    assert _name(_fresh_db(tmp_path, ["X", "X (2)", "X (3)"], tag="c"), "X") == "X (4)"
    # the copy-of-copy case: "X (2)" is the BASE's copy, so it continues to "X (3)"
    assert _name(_fresh_db(tmp_path, ["X", "X (2)"], tag="d"), "X (2)") == "X (3)"


def test_new_name_reuses_a_deleted_number(tmp_path):
    """The first free n from 2 wins, so a gap left by a deleted number is reused."""
    db = _fresh_db(tmp_path, ["X", "X (3)"])
    assert _name(db, "X (3)") == "X (2)"
    assert _name(db, "X") == "X (2)"


def test_new_name_collision_is_case_and_whitespace_insensitive(tmp_path):
    """A taken name compares trimmed and case-folded: "x (2)" and " X (2) " both occupy "X (2)"."""
    assert _name(_fresh_db(tmp_path, ["X", "x (2)"]), "X") == "X (3)"
    assert _name(_fresh_db(tmp_path, ["X", " X (2) "], tag="b"), "X") == "X (3)"


def test_new_name_strips_exactly_one_suffix_and_keeps_the_clip(tmp_path):
    """Exactly one trailing " (n)" is stripped; "(2)" without a leading space is not a suffix; the
    MAX_NAME clip still holds."""
    assert _name(_fresh_db(tmp_path, ["X (2) (3)"]), "X (2) (3)") == "X (2) (2)"
    assert _name(_fresh_db(tmp_path, ["Site(2)"], tag="b"), "Site(2)") == "Site(2) (2)"
    long_name = _name(_fresh_db(tmp_path, [], tag="c"), "y" * 300)
    assert long_name.endswith(" (2)") and len(long_name) <= rerun.MAX_NAME
    assert "2026" not in long_name and "/" not in long_name


def test_new_name_strips_one_trailing_suffix_and_continues_the_series(tmp_path):
    """The rule in one place: a name ending in exactly one " (n)" is treated as the BASE's copy,
    so copying it continues the series ("Site A (2)" -> "Site A (3)" when " (2)" is taken, then "Site A (4)")
    and is never double-suffixed."""
    db = str(tmp_path / "display.duckdb")
    _seed(db, list_id="L1", name="Site A (2)")
    con = duckdb.connect(db)
    try:
        assert rerun.new_name(con, "Site A (2)") == "Site A (3)"    # " (2)" is taken by L1
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, status, computed, total) "
            "VALUES ('L2', 'Site A (3)', 1, 'COMPLETE', 1, 1)",
        )
        assert rerun.new_name(con, "Site A (2)") == "Site A (4)"
    finally:
        con.close()
