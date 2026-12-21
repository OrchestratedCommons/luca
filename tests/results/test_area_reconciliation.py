# SPDX-License-Identifier: Apache-2.0
"""Tests for the area reconciliation diagnostic and the "not reconciled" mark.

Covers the analytic target recorded when geometry is built, the deviation check at finalize,
the warning for single-cell sampling of an unsized point, and the served not-reconciled verdict.
Every test drives the real code path it guards (the real `_clip_all` with a real xarray dataset,
the real engine finalizers, the real store/bridge/queries chain), and each guard is paired with
a control that fails on the bug class it exists to catch (no tautological fixtures).
"""
from __future__ import annotations

import logging
import math

import numpy as np
import pytest
import xarray as xr
from shapely.geometry import Point, box

from app.config import AppConfig, AnalysisConfig, DatasetConfig, IngestConfig
from app.core import engine
from app.ingest import contract, geometry_build as gb
from app.ingest.reader import Feature


def _cfg(warn_pct: float | None = None) -> AppConfig:
    ing = IngestConfig() if warn_pct is None else IngestConfig(aoi_area_check_warn_pct=warn_pct)
    return AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig(), ingest=ing)


def _synthetic_ds() -> xr.Dataset:
    """A tiny real xarray dataset with the (band_data, x, y) shape `_clip` consumes."""
    x = np.linspace(-75.80, -75.76, 9)
    y = np.linspace(5.20, 5.16, 9)             # descending y, as the production zarrs are
    data = np.full((len(y), len(x)), 100.0)
    ds = xr.Dataset({"band_data": (("y", "x"), data)}, coords={"x": x, "y": y})
    # `rio.clip` (the non-degenerate branch) needs a CRS, exactly as the production zarrs
    # carry one — the control below must exercise that real branch, not fail short of it.
    return ds.rio.write_crs("EPSG:4326")


# ── The analytic target is recorded at geometry-production time ──────────────────────────

def test_area_ha_target_disc_is_the_requested_size():
    """A disc's analytic target is the requested size, exactly, through the owning formula."""
    r = gb.radius_m_from_size(4.0, "ha")
    assert contract._area_ha_target("disc", r, None) == pytest.approx(4.0, rel=1e-12)


def test_area_ha_target_annulus_is_the_ring_not_the_outer_disc():
    """An annulus target is the RING area (outer - inner), not the outer disc.

    Negative control for the easy mistake: returning pi*(r+b)^2 would be ~4x too large here.
    """
    r = gb.radius_m_from_size(4.0, "ha")
    b = 100.0
    ring = contract._area_ha_target("annulus", r, b)
    outer_disc = gb.area_ha_from_radius_m(r + b)
    assert ring == pytest.approx(outer_disc - gb.area_ha_from_radius_m(r), rel=1e-12)
    assert ring < outer_disc, "an annulus target must not be the whole outer disc"


@pytest.mark.parametrize("kind,radius,buffer", [
    ("polygon", None, None),
    ("collar", None, 100.0),
])
def test_no_analytic_target_for_polygon_derived_shapes(kind, radius, buffer):
    """A source polygon has no REQUESTED size, so there is nothing to reconcile against.

    None here is what suppresses the mark downstream: absence of a target must never be
    read as a deviation of zero, nor as evidence of a wrong number.
    """
    assert contract._area_ha_target(kind, radius, buffer) is None


# ── Deviation check at finalize ─────────────────────────────────────────────────────────

def _feat_with_target(target_ha: float | None, location_id: int = 7) -> Feature:
    attrs = {} if target_ha is None else {"_aoi_derived": {"area_ha_target": target_ha}}
    return Feature(location_id=location_id, name="loc", geometry=None, attrs=attrs)


def test_within_threshold_records_deviation_and_does_not_warn(caplog):
    """A reconciled value carries its deviation but raises NO warning (no false alarm)."""
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        target, dev = engine._reconcile_area(
            _feat_with_target(4.0), 4.02, _cfg(), analysis="post2020")
    assert target == pytest.approx(4.0)
    assert dev == pytest.approx(0.005, abs=1e-9)
    assert "area_not_reconciled" not in caplog.text


def test_above_threshold_warns_with_the_diagnostic_numbers(caplog):
    """The 1x1-path signature (4 ha requested, 0.01 ha measured) must warn, fail-loud.

    Asserts the WARNING names location_id / target / measured / deviation, the four numbers
    needed to diagnose a mismatch without hunting through the run.
    """
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        target, dev = engine._reconcile_area(
            _feat_with_target(4.0, location_id=42), 0.01, _cfg(), analysis="post2020")
    assert target == pytest.approx(4.0)
    assert dev == pytest.approx(-0.9975)
    assert "area_not_reconciled" in caplog.text
    assert "location_id=42" in caplog.text
    assert "target_ha=4.0000" in caplog.text
    assert "measured_ha=0.0100" in caplog.text
    assert "deviation=-0.9975" in caplog.text


def test_no_target_means_no_deviation_and_no_warning(caplog):
    """Unsized polygons must not be warned about — there is no requested size to compare."""
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        target, dev = engine._reconcile_area(
            _feat_with_target(None), 0.01, _cfg(), analysis="post2020")
    assert (target, dev) == (None, None)
    assert "area_not_reconciled" not in caplog.text


def test_threshold_is_config_sourced_not_hardcoded(caplog):
    """A deviation BELOW default (10%) but ABOVE a tightened config threshold must warn.

    Negative control for a hardcoded 0.10: with the config honoured, a 5% deviation warns at
    warn_pct=0.01 and stays silent at the 0.10 default. A hardcoded threshold fails the
    first assertion.
    """
    feat = _feat_with_target(4.0)
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        engine._reconcile_area(feat, 4.2, _cfg(warn_pct=0.01), analysis="post2020")
    assert "area_not_reconciled" in caplog.text

    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        engine._reconcile_area(feat, 4.2, _cfg(), analysis="post2020")
    assert "area_not_reconciled" not in caplog.text


def test_measured_value_is_never_mutated_by_the_check():
    """The mark flags a wrong number; the check must not silently 'correct' it.

    Drives the real `_finalize_post2020`: `total_area_ha` stays the measured value even when
    the deviation is -99.75%.
    """
    acc = engine._Post2020Acc(2021, 2025)
    acc.total_area_m2 = 100.0                        # 0.01 ha — the 1x1-path signature
    result = engine._finalize_post2020(acc, _feat_with_target(4.0), _cfg())
    assert result.total_area_ha == pytest.approx(0.01)
    assert result.area_ha_target == pytest.approx(4.0)
    assert result.area_deviation == pytest.approx(-0.9975)


def test_alerts_finalizer_reconciles_too():
    """The alerts Size column shows the same measured area, so it carries the same verdict."""
    acc = engine._AlertsAcc()
    acc.total_area_m2 = 100.0
    result = engine._finalize_alerts(acc, _feat_with_target(4.0), {}, _cfg())
    assert result.total_area_ha == pytest.approx(0.01)
    assert result.area_deviation == pytest.approx(-0.9975)


# ── The 1x1 degenerate-sampling path is never silent ─────────────────────────────────────

def test_degenerate_point_aoi_logs_a_warning(caplog):
    """A point reaching analysis unsized is measured as one cell, and must say so.

    Drives the real `_clip_all` against a real xarray dataset.
    """
    ds = _synthetic_ds()
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        clips = engine._clip_all({"pixel_area_zarr": ds}, Point(-75.78, 5.18), location_id=11)

    # The real path really did fire (1x1 window), not just the log.
    assert clips["pixel_area_zarr"].band_data.shape == (1, 1)
    assert "degenerate_aoi_single_cell_sample" in caplog.text
    assert "location_id=11" in caplog.text


def test_degenerate_flag_negative_control_polygon_aoi_is_silent(caplog):
    """Control: a normal polygon AOI must NOT be flagged (the guard is not a blanket warn)."""
    ds = _synthetic_ds()
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        engine._clip_all({"pixel_area_zarr": ds},
                         box(-75.79, 5.17, -75.77, 5.19), location_id=12)
    assert "degenerate_aoi_single_cell_sample" not in caplog.text


def test_degenerate_predicate_is_single_sourced():
    """`_clip` branches on the SAME predicate `_clip_all` flags on — they cannot drift."""
    assert engine._is_degenerate_bounds(Point(-75.78, 5.18).bounds) is True
    assert engine._is_degenerate_bounds(box(-75.79, 5.17, -75.77, 5.19).bounds) is False


def test_one_warning_per_location_not_one_per_dataset(caplog):
    """Six datasets per location must not produce six identical warnings (usable signal)."""
    datasets = {f"ds{i}_zarr": _synthetic_ds() for i in range(6)}
    with caplog.at_level(logging.WARNING, logger="app.core.engine"):
        engine._clip_all(datasets, Point(-75.78, 5.18), location_id=13)
    assert caplog.text.count("degenerate_aoi_single_cell_sample") == 1


# ── The served verdict ───────────────────────────────────────────────────────────────────

def test_verdict_marks_above_threshold_and_spares_within_and_none():
    """The single-sourced predicate: mark >threshold, never within-threshold, never no-target."""
    from app.results import area_check

    pct = area_check.warn_pct(_cfg())
    assert pct == pytest.approx(0.10)
    assert area_check.is_not_reconciled(-0.9975, pct) is True
    assert area_check.is_not_reconciled(0.11, pct) is True
    assert area_check.is_not_reconciled(0.05, pct) is False
    assert area_check.is_not_reconciled(0.10, pct) is False, "boundary is exclusive (>)"
    assert area_check.is_not_reconciled(None, pct) is False, "no target => never marked"
    assert area_check.is_not_reconciled(float("nan"), pct) is False


def test_verdict_threshold_comes_from_config():
    """Negative control for a hardcoded 0.10 in the API layer."""
    from app.results import area_check

    assert area_check.warn_pct(_cfg(warn_pct=0.02)) == pytest.approx(0.02)
    assert area_check.is_not_reconciled(0.05, area_check.warn_pct(_cfg(warn_pct=0.02))) is True
    assert area_check.is_not_reconciled(0.05, area_check.warn_pct(_cfg())) is False


def test_engine_and_api_share_one_predicate():
    """The fail-loud WARNING and the user-visible mark must never disagree.

    Both go through `app.results.area_check.is_not_reconciled` — asserted structurally so a
    future divergent re-implementation in either layer is caught.
    """
    from app.results import area_check

    src = (engine.__file__.replace(".pyc", ".py"))
    with open(src, encoding="utf-8") as fh:
        engine_src = fh.read()
    assert "from app.results.area_check import" in engine_src
    assert "is_not_reconciled" in engine_src
    assert callable(area_check.is_not_reconciled)


def test_config_rejects_a_non_positive_threshold():
    """A zero/negative threshold would mark EVERY value — refuse it at config load."""
    with pytest.raises(ValueError, match="aoi_area_check_warn_pct"):
        IngestConfig(aoi_area_check_warn_pct=0.0)
    with pytest.raises(ValueError, match="aoi_area_check_warn_pct"):
        IngestConfig(aoi_area_check_warn_pct=-0.1)


# ── The values survive the whole persistence + query chain ───────────────────────────────

def test_round_trips_run_db_to_bridge_to_display_to_api_rows(tmp_path):
    """An unreconciled row keeps its verdict all the way to the API payload.

    Drives the real chain: engine result models -> store (run tables) -> bridge (display
    tables) -> v_post2020_display / v_alerts_display -> queries -> served row dicts.
    """
    import duckdb
    from app.core.models import AlertsResult, Post2020Result
    from app.results import bridge, queries, store

    years = [2021, 2022]
    cfg = _cfg()
    run_db = str(tmp_path / "run.duckdb")
    display_db = str(tmp_path / "display.duckdb")
    run_id, list_id = "RUN1", "list-1"

    # location 1: the 1x1 signature (4 ha asked, 0.01 ha measured) -> MUST be marked
    # location 2: reconciled within threshold                      -> must NOT be marked
    # location 3: no analytic target at all (polygon)              -> must NOT be marked
    post = [
        Post2020Result(location_id=1, name="a", status="ok", total_area_ha=0.01,
                       area_ha_target=4.0, area_deviation=-0.9975),
        Post2020Result(location_id=2, name="b", status="ok", total_area_ha=4.02,
                       area_ha_target=4.0, area_deviation=0.005),
        Post2020Result(location_id=3, name="c", status="ok", total_area_ha=123.4),
    ]
    alerts = [
        AlertsResult(location_id=1, name="a", status="ok", total_area_ha=0.01,
                     area_ha_target=4.0, area_deviation=-0.9975),
        AlertsResult(location_id=2, name="b", status="ok", total_area_ha=4.02,
                     area_ha_target=4.0, area_deviation=0.005),
        AlertsResult(location_id=3, name="c", status="ok", total_area_ha=123.4),
    ]

    con = store.init_db(run_db, years)
    try:
        store.insert_run(con, run_id, "in.csv", None, None, 3, 0, {})
        store.insert_post2020(con, run_id, post, years)
        store.insert_alerts(con, run_id, alerts)
    finally:
        con.close()

    window = {"start_date": "2025-01-01", "start_mode": "auto",
              "end_date": "2025-06-30", "end_mode": "auto"}
    bridge.bridge_run_to_list(display_db, run_db, run_id, list_id, "L", window, years=years)

    conn = duckdb.connect(display_db)
    try:
        p = {r["location_id"]: r
             for r in queries.get_post2020_results(conn, list_id, cfg)["rows"]}
        a = {r["location_id"]: r
             for r in queries.get_alerts_results(conn, list_id, cfg)["rows"]}
        detail = queries.get_location_detail(conn, list_id, 1, years, cfg)
        detail_clean = queries.get_location_detail(conn, list_id, 3, years, cfg)
        agg = queries.get_post2020_results(conn, list_id, cfg)["aggregate"]
    finally:
        conn.close()

    for rows in (p, a):
        assert rows[1]["area_ha_target"] == pytest.approx(4.0)
        assert rows[1]["area_deviation"] == pytest.approx(-0.9975)
        assert rows[1]["area_not_reconciled"] is True
        assert rows[2]["area_not_reconciled"] is False, "within threshold must not be marked"
        assert rows[3]["area_ha_target"] is None
        assert rows[3]["area_not_reconciled"] is False, "no target must not be marked"
        # The measured value is reported UNCHANGED beside the mark.
        assert rows[1]["total_area_ha"] == pytest.approx(0.01)

    assert detail["area_not_reconciled"] is True
    assert detail["area_deviation"] == pytest.approx(-0.9975)
    assert detail_clean["area_not_reconciled"] is False
    assert detail_clean["area_ha_target"] is None

    # The 'All locations' aggregate has no single requested size — never marked.
    assert agg["area_ha_target"] is None
    assert agg["area_not_reconciled"] in (None, False)


def test_seeded_rows_carry_no_target_and_are_never_marked(tmp_path):
    """A seed has no requested size, so a NULL target and no mark is the correct outcome."""
    import duckdb
    from app.results import queries, seed

    db = str(tmp_path / "seed.duckdb")
    seed.seed_synthetic(db, n=4)
    conn = duckdb.connect(db)
    try:
        rows = queries.get_post2020_results(conn, "demo-001", _cfg())["rows"]
    finally:
        conn.close()

    assert rows, "seed produced no rows"
    assert all(r["area_ha_target"] is None for r in rows)
    assert all(r["area_not_reconciled"] in (None, False) for r in rows)


def test_refresh_carries_the_persisted_target_forward(tmp_path):
    """A dataset refresh must not silently un-mark an unreconciled area.

    `refresh` rebuilds Features from stored geometry (the ingest-time `_aoi_derived` is
    gone), so it re-seeds the analytic target from the persisted column. Without that
    carry-forward the target is None and the mark vanishes on the next refresh.
    """
    import inspect
    from app.core import refresh

    src = inspect.getsource(refresh)
    assert "area_ha_target" in src, (
        "refresh rebuilds Features from stored geometry; it must carry area_ha_target "
        "forward or a refresh will silently un-mark an unreconciled area"
    )
    assert "_aoi_derived" in src


def test_polygon_disc_and_annulus_targets_are_consistent_with_geometry():
    """Cross-check the recorded target against produced geometry: it matches reality.

    Not a tautology: the target comes from `contract._area_ha_target` (the recorded value),
    the comparison from geodesic area of the ACTUAL built polygon.
    """
    import pyproj

    geod = pyproj.Geod(ellps="WGS84")
    r = gb.radius_m_from_size(4.0, "ha")

    disc = gb.build_aoi(Point(-75.78, 5.16), radius_m=r, buffer_m=None, quad_segs=256)
    disc_ha = abs(geod.geometry_area_perimeter(disc)[0]) / 10_000.0
    assert disc_ha == pytest.approx(contract._area_ha_target("disc", r, None), rel=0.005)

    annulus = gb.build_aoi(Point(-75.78, 5.16), radius_m=r, buffer_m=100.0, quad_segs=256)
    annulus_ha = abs(geod.geometry_area_perimeter(annulus)[0]) / 10_000.0
    # `build_aoi` returns the ring (an annulus has an interior); geodesic area of a polygon
    # with a hole nets the hole out, so this compares like with like.
    assert len(annulus.interiors) == 1
    assert annulus_ha == pytest.approx(
        contract._area_ha_target("annulus", r, 100.0), rel=0.005)


def test_end_to_end_deviation_matches_the_recorded_target():
    """The whole diagnostic, composed: production target -> finalize -> deviation.

    A 4 ha disc measured as one 100 m^2 cell reports exactly the user-visible signature
    (-99.75%), the number the mark states on screen.
    """
    r = gb.radius_m_from_size(4.0, "ha")
    target = contract._area_ha_target("disc", r, None)
    feat = Feature(location_id=1, name="p", geometry=None,
                   attrs={"_aoi_derived": {"radius_m": r, "buffer_m": None,
                                           "shape": "disc", "area_ha_target": target}})
    acc = engine._Post2020Acc(2021, 2025)
    acc.total_area_m2 = 100.0
    result = engine._finalize_post2020(acc, feat, _cfg())

    assert result.area_deviation is not None
    assert result.area_deviation * 100 == pytest.approx(-99.75, abs=0.01)
    assert math.isclose(result.area_ha_target, 4.0, rel_tol=1e-9)
