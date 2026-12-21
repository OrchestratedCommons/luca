# SPDX-License-Identifier: Apache-2.0
"""The ONE alerts-window resolver, for every surface.

Idea source: the operator's report that the alerts tab showed "1/1/2026 -> 10/4/2026" while the Location
Map's date period showed "1/1/2026 -> 6/30/2026" for the same list (LUC Analytics, 2026-10-28). ALERTWIN2
(`app/core/publisher_dates.py`) made a RUN end at the publisher's content date; the list-level window a map,
the all-locations surface, the vizgrid edition end and the CSV/PDF captions read had no such tier, so it
fell back to the shipped `analysis.alerts_stamp_date` (2026-06-30). These tests pin that every caller of
`app/results/window.py` resolves through the same chain a run does, and that a list with a stored window keeps
it (a list run before the fix shows its stored end, and says so).
"""
from __future__ import annotations

from datetime import date

import duckdb
import pytest

from app.config import AnalysisConfig, AppConfig, DatasetConfig, resolve_alerts_window
from app.core.datasets import _derive_floor_stamp
from app.results import window
from app.results.alerts_dates import alert_day_number_from_date, iso_from_alert_day_number


def _cfg(**kwargs) -> AppConfig:
    return AppConfig(datasets=DatasetConfig(uris={}, **kwargs), analysis=AnalysisConfig())


def _insert_list_without_alerts(db: str, list_id: str) -> None:
    conn = duckdb.connect(db)
    try:
        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, 1, ['post2020'])",
            [list_id, list_id],
        )
        conn.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
            "VALUES (?, 1, 1, 'Loc 1', 'ok')",
            [list_id],
        )
    finally:
        conn.close()


def _insert_list_ending(db: str, list_id: str, end: str) -> None:
    conn = duckdb.connect(db)
    try:
        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, 1, ['alerts','post2020'])",
            [list_id, list_id],
        )
        conn.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
            "VALUES (?, 1, 1, 'Loc 1', 'ok')",
            [list_id],
        )
        conn.execute(
            """
            INSERT INTO alerts_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
                window_start, window_start_mode, window_end, window_end_mode
            ) VALUES (?, 1, 1, 'Loc 1', 'ok', 1.0, 1.0, 1.0, 1.0,
                      DATE '2026-01-01', 'auto', CAST(? AS DATE), 'auto')
            """,
            [list_id, end],
        )
    finally:
        conn.close()




def test_coverage_date_caps_a_custom_range_not_the_last_alert():
    """F1: last alert 2026-02-10, max_alert_day 4306 -> coverage 2026-10-15 caps the custom end."""
    coverage = _derive_floor_stamp(None, 4306)["derived_stamp"]
    assert coverage == "2026-10-15"
    last_alert = iso_from_alert_day_number(alert_day_number_from_date(date(2026, 2, 10)))
    assert last_alert == "2026-02-10" and last_alert < coverage

    ok = resolve_alerts_window(
        AnalysisConfig(alerts_start_date="2026-03-01", alerts_end_date=coverage),
        derived_stamp=coverage,
    )
    assert (ok["start_date"], ok["end_date"], ok["end_mode"]) == (
        "2026-03-01", coverage, "custom")

    too_late = AnalysisConfig(alerts_start_date="2026-03-01", alerts_end_date="2026-10-16")
    with pytest.raises(ValueError, match="floor=2026-01-01 start=2026-03-01 "
                                         "end=2026-10-16 stamp=2026-10-15"):
        resolve_alerts_window(too_late, derived_stamp=coverage)


def test_publisher_stamp_asks_the_version_of_the_int_dist_store(monkeypatch):
    """The tier reads the publisher's content date for the int_dist URI the config opens (no bare config)."""
    from app.core import publisher_dates

    seen: list[str] = []

    def fake_declared_end_date(cfg, uri, **_kwargs):
        seen.append(uri)
        return "2026-10-04"

    monkeypatch.setattr(publisher_dates, "declared_end_date", fake_declared_end_date)
    monkeypatch.setattr(
        "app.core.sourceconfig.effective_source",
        lambda cfg, key: type("S", (), {"location": "s3://b/zarrs/intdist_date_conf.v20261004.zarr"})(),
    )

    assert window.publisher_stamp(_cfg()) == "2026-10-04"
    assert seen == ["s3://b/zarrs/intdist_date_conf.v20261004.zarr"]


def test_publisher_stamp_is_total_and_returns_none_on_any_failure(monkeypatch):
    """A list window must never fail because the publisher tier could not run."""
    monkeypatch.setattr(
        "app.core.sourceconfig.effective_source",
        lambda cfg, key: (_ for _ in ()).throw(RuntimeError("no source")),
    )
    assert window.publisher_stamp(_cfg()) is None
    assert window.publisher_stamp(None) is None


def test_a_list_with_no_stored_window_ends_at_the_publisher_date(demo_db, monkeypatch):
    """The defect: a list-level window fell back to the shipped 6/30 even when the publisher declared 10/04."""
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: "2026-10-04")
    _insert_list_without_alerts(demo_db, "cfgdef-pub")
    cfg = _cfg()
    conn = duckdb.connect(demo_db)
    try:
        lw = window.resolve_list_window(conn, cfg, "cfgdef-pub")
        resolved = window.resolve_window(conn, cfg, "cfgdef-pub")
    finally:
        conn.close()

    assert (lw.floor, lw.stamp) == ("2026-01-01", "2026-10-04")
    assert lw.source == "config_default"
    assert (resolved.start, resolved.end) == ("2026-01-01", "2026-10-04")
    assert resolved.stamp_source == "config"


def test_a_list_with_a_stored_window_keeps_it_and_says_where_it_came_from(demo_db):
    """A list run before the open window keeps its stored end and is captioned as stored."""
    _insert_list_ending(demo_db, "stored-0630", "2026-06-30")
    _insert_list_ending(demo_db, "stored-1004", "2026-10-04")
    cfg = _cfg()
    conn = duckdb.connect(demo_db)
    try:
        old = window.resolve_window(conn, cfg, "stored-0630")
        new = window.resolve_window(conn, cfg, "stored-1004")
    finally:
        conn.close()

    assert (old.start, old.end, old.stamp) == ("2026-01-01", "2026-06-30", "2026-06-30")
    assert old.stamp_source == "config"
    assert (new.start, new.end, new.stamp) == ("2026-01-01", "2026-10-04", "2026-10-04")
    assert new.stamp_source == "config"


def test_the_alerts_endpoint_window_ends_at_the_publisher_date(client, demo_db, monkeypatch):
    """The alerts tab's window (the surface every other one is compared with) uses the same tier."""
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: "2026-10-04")
    _insert_list_without_alerts(demo_db, "cfgdef-endpoint")

    body = client.get("/api/lists/cfgdef-endpoint/results/alerts").json()

    assert body["window"]["end_date"] == "2026-10-04"
    assert body["window"]["stamp"] == "2026-10-04"
    assert body["window"]["stamp_source"] == "config"


def test_the_detail_endpoint_carries_the_list_window_and_its_source(client, demo_db):
    """The Location Map's fallback window is the LIST's window, with the end's source for an honest caption."""
    _insert_list_ending(demo_db, "detail-0630", "2026-06-30")

    body = client.get("/api/lists/detail-0630/locations/1/detail").json()

    assert body["alerts_window_start"] == "2026-01-01"
    assert body["alerts_window_end"] == "2026-06-30"
    assert body["alerts_stamp_source"] == "config"
    # The location's own stored row window is unchanged.
    assert (body["window_start"], body["window_end"]) == ("2026-01-01", "2026-06-30")


def test_the_vizgrid_edition_end_is_the_resolved_window_end(demo_db, monkeypatch):
    """The server-side edition pin the `alert_end` request is judged against is the same window's end."""
    from app.api.routers import render

    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: "2026-10-04")
    _insert_list_without_alerts(demo_db, "viz-cfgdef")
    cfg = _cfg()
    conn = duckdb.connect(demo_db)
    try:
        _sel, latest_day = render._viz_selection(conn, cfg, "viz-cfgdef", None, None, None, None)
    finally:
        conn.close()

    epoch = date(2014, 12, 31)
    assert date.fromordinal(epoch.toordinal() + latest_day) == date(2026, 10, 4)


def test_no_list_window_is_resolved_from_a_bare_analysis_config():
    """Every list-window caller resolves through `window`; a bare `AnalysisConfig()` drops the publisher tier.

    `app/results/seed.py` did exactly that for the demo seed (two sites), storing the shipped 6/30 while the
    rest of the app resolved the publisher's date. This is a source pin, so a new bare call fails here.
    """
    import pathlib

    offenders = []
    for path in sorted(pathlib.Path("app").rglob("*.py")):
        text = path.read_text(encoding="utf-8")
        if "resolve_alerts_window(AnalysisConfig())" in text:
            offenders.append(str(path))
        if "resolve_alerts_window(AnalysisConfig(" in text and str(path) not in offenders:
            offenders.append(str(path))
    assert offenders == [], f"a list window is resolved without the publisher tier: {offenders}"

    seed = pathlib.Path("app/results/seed.py").read_text(encoding="utf-8")
    assert "_seed_window()" in seed
    assert "read_dataset_meta" in seed
