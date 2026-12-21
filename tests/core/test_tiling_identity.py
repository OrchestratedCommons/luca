# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import math
import os
import pathlib
import tempfile
from datetime import date

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from rioxarray.exceptions import NoDataInBounds
from shapely.geometry import MultiPolygon, box, mapping

import app.core.engine as engine
from app.ingest.reader import Feature
from app.results import queries
from tests.core.test_engine_memory import _build_datasets, _cfg, _window, _write_big_chunk_zarr

pytestmark = pytest.mark.memory_bounded

# Synthetic fixture geometry from tests/core/test_engine_memory.py is box(10,10,14,14).
# With tile_size_deg=2.0 this spans a deterministic 2x2 = 4-tile grid.

# The real-data identity check runs only when a local dataset copy and a location list are supplied:
# LUC_ANALYTICS_TEST_DATA_ROOT (a folder with the source zarrs) and LUC_ANALYTICS_TEST_LOCATIONS (a zipped shapefile).
SOURCE_ROOT = pathlib.Path(os.environ.get("LUC_ANALYTICS_TEST_DATA_ROOT", "/nonexistent-test-data"))
SHAPEFILE = pathlib.Path(os.environ.get("LUC_ANALYTICS_TEST_LOCATIONS", "/nonexistent-test-data/locations.zip"))


def _feature(geom, location_id: int = 1, name: str = "tiling-fixture"):
    return Feature(location_id=location_id, name=name, geometry=mapping(geom))


def _count_non_nan_pixels(ds) -> int:
    arr = np.asarray(ds.band_data.values, dtype=float)
    return int(np.count_nonzero(~np.isnan(arr)))


def _overlapping_tile_geoms(geom, tile_size_deg: float):
    minx, miny, maxx, maxy = geom.bounds
    step = tile_size_deg / 2.0
    x = minx
    while x < maxx:
        y = miny
        while y < maxy:
            inter = geom.intersection(box(x, y, x + tile_size_deg, y + tile_size_deg))
            if not inter.is_empty and inter.area > 0.0:
                yield inter
            y += step
        x += step


def _build_real_coord_edge_datasets(root):
    # Realistic non-integer lon/lat grid with pixel centers exactly on tile edges
    # for tile_size_deg=0.0002 (edges at ...,-74.9998,... and ...,4.0002,...).
    x = np.array([-74.9999, -74.9998, -74.9997], dtype="float64")
    y = np.array([4.0003, 4.0002, 4.0001], dtype="float64")  # descending y
    area = np.array(
        [[100.0, 200.0, 300.0], [400.0, 500.0, 600.0], [700.0, 800.0, 900.0]], dtype="float32"
    )
    # 2026-01-15 from _ALERTS_EPOCH(2014-12-31)
    alert_day = (date(2026, 1, 15) - date(2014, 12, 31)).days

    vars_by_ds = {
        "pixel_area_zarr": {"band_data": area},
        "sbtn_area_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "jrc_area_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "tcl_zarr": {"band_data": np.full((3, 3), 21.0, dtype="float32")},
        "tcl_drivers_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "int_dist_zarr": {
            "alert_date": np.full((3, 3), alert_day, dtype="int32"),
            "confidence": np.full((3, 3), 3, dtype="int8"),
        },
    }

    out = {}
    for key, vars_map in vars_by_ds.items():
        ds = xr.Dataset(
            {name: (("y", "x"), values) for name, values in vars_map.items()},
            coords={"y": y, "x": x},
        )
        path = f"{root}/{key}.zarr"
        ds.chunk({"y": 3, "x": 3}).to_zarr(path, mode="w")
        out[key] = xr.open_zarr(path, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)
    return out


def _build_real_coord_outer_boundary_datasets(root):
    # Realistic non-integer lon/lat grid where one pixel centroid sits exactly on the
    # feature/tile outer max boundaries (x=maxx and y=maxy).
    x = np.array([-74.75, -74.625, -74.5], dtype="float64")
    y = np.array([4.25, 4.125, 4.0], dtype="float64")  # descending y
    area = np.array(
        [[100.0, 200.0, 300.0], [400.0, 500.0, 600.0], [700.0, 800.0, 900.0]], dtype="float32"
    )
    alert_day = (date(2026, 1, 15) - date(2014, 12, 31)).days

    vars_by_ds = {
        "pixel_area_zarr": {"band_data": area},
        "sbtn_area_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "jrc_area_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "tcl_zarr": {"band_data": np.full((3, 3), 21.0, dtype="float32")},
        "tcl_drivers_zarr": {"band_data": np.ones((3, 3), dtype="float32")},
        "int_dist_zarr": {
            "alert_date": np.full((3, 3), alert_day, dtype="int32"),
            "confidence": np.full((3, 3), 3, dtype="int8"),
        },
    }

    out = {}
    for key, vars_map in vars_by_ds.items():
        ds = xr.Dataset(
            {name: (("y", "x"), values) for name, values in vars_map.items()},
            coords={"y": y, "x": x},
        )
        path = f"{root}/{key}.zarr"
        ds.chunk({"y": 3, "x": 3}).to_zarr(path, mode="w")
        out[key] = xr.open_zarr(path, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)
    return out


def _build_real_coord_interior_empty_owned_tile_datasets(root):
    # Tile-size 0.2°, geom [0,0.6]x[0,0.2]: the interior x-tile [0.2,0.4) clips real data
    # only at x==0.4 (shared edge). Correct ownership makes that tile empty and assigns the
    # shared-edge pixels to the right neighbor tile.
    x = np.array([0.2, 0.4, 0.5], dtype="float64")
    y = np.array([0.15, 0.05], dtype="float64")  # descending y
    area = np.array([[0.0, 100.0, 0.0], [0.0, 200.0, 0.0]], dtype="float32")
    mask = np.array([[0.0, 1.0, 1.0], [0.0, 1.0, 1.0]], dtype="float32")
    alert_day = (date(2026, 1, 15) - date(2014, 12, 31)).days

    vars_by_ds = {
        "pixel_area_zarr": {"band_data": area},
        "sbtn_area_zarr": {"band_data": mask},
        "jrc_area_zarr": {"band_data": mask},
        "tcl_zarr": {"band_data": np.full((2, 3), 21.0, dtype="float32")},
        "tcl_drivers_zarr": {"band_data": np.ones((2, 3), dtype="float32")},
        "int_dist_zarr": {
            "alert_date": np.full((2, 3), alert_day, dtype="int32"),
            "confidence": np.full((2, 3), 3, dtype="int8"),
        },
    }

    out = {}
    for key, vars_map in vars_by_ds.items():
        ds = xr.Dataset(
            {name: (("y", "x"), values) for name, values in vars_map.items()},
            coords={"y": y, "x": x},
        )
        path = f"{root}/{key}.zarr"
        ds.chunk({"y": 2, "x": 3}).to_zarr(path, mode="w")
        out[key] = xr.open_zarr(path, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)
    return out


def _sum_clip_m2(ds) -> float:
    return float(np.nansum(np.asarray(ds.band_data.values, dtype=float)))


def _close_value(a, b) -> bool:
    if isinstance(a, bool) or isinstance(b, bool):
        return a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(float(a), float(b), rel_tol=1e-6, abs_tol=0.0)
    if isinstance(a, dict) and isinstance(b, dict):
        if a.keys() != b.keys():
            return False
        return all(_close_value(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return False
        return all(_close_value(x, y) for x, y in zip(a, b))
    return a == b


def _assert_exact_or_close(left, right) -> bool:
    if left == right:
        return False
    assert _close_value(left, right)
    return True


def test_clip_all_omits_half_open_kwarg_when_none(monkeypatch):
    calls = []

    def _legacy_clip(ds, geom):
        calls.append((ds, geom))
        return "ok"

    monkeypatch.setattr(engine, "_clip", _legacy_clip)

    geom = box(0, 0, 1, 1)
    out = engine._clip_all({"a": 1, "b": 2}, geom)

    assert out == {"a": "ok", "b": "ok"}
    assert calls == [(1, geom), (2, geom)]


def test_tiling_identity_vs_baseline_synthetic(tmp_path):
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)
        feat = _feature(box(10, 10, 14, 14))

        p_b, a_b, bins_b = engine.process_features([feat], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled([feat], ds, cfg, win, tile_size_deg=2.0)

        assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]
    finally:
        for d in ds.values():
            d.close()


def test_tiling_pixel_conservation(tmp_path):
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    geom = box(10, 10, 14, 14)
    try:
        full_clip = engine._clip(ds["pixel_area_zarr"], geom)
        full_count = _count_non_nan_pixels(full_clip)

        tiled_count = 0
        for tg in engine._tile_geoms(geom, 2.0):
            clip = engine._clip(ds["pixel_area_zarr"], tg)
            tiled_count += _count_non_nan_pixels(clip)

        assert tiled_count == full_count

        overlapped_count = 0
        for tg in _overlapping_tile_geoms(geom, 2.0):
            try:
                clip = engine._clip(ds["pixel_area_zarr"], tg)
            except NoDataInBounds:
                continue
            overlapped_count += _count_non_nan_pixels(clip)

        assert overlapped_count > full_count
    finally:
        for d in ds.values():
            d.close()


def test_tiling_half_open_edge_ownership_real_coords(tmp_path):
    ds = _build_real_coord_edge_datasets(tmp_path)
    geom = box(-75.0, 4.0000, -74.9996, 4.0004)
    feat = _feature(geom, location_id=91, name="edge-ownership")
    cfg = _cfg()
    win = _window(cfg)
    tile_size = 0.0002

    try:
        # Negative control: the hazard half-open ownership prevents. A deliberately INCLUSIVE per-tile
        # clip (membership by the ORIGINAL geometry, tile box closed on every side) counts every
        # edge-centre pixel in BOTH neighbouring tiles, so it overshoots the untiled sum.
        full_clip = engine._clip(ds["pixel_area_zarr"], geom)
        full_sum = _sum_clip_m2(full_clip)
        inclusive_sum = 0.0
        for _tg, (bx0, by0, bx1, by1), _lx, _ly in engine._tile_geoms(geom, tile_size, with_bounds=True):
            try:
                sl = ds["pixel_area_zarr"].sel(x=slice(bx0, bx1), y=slice(by1, by0))
                inclusive_sum += _sum_clip_m2(sl.rio.clip([geom]))
            except NoDataInBounds:
                continue
        assert inclusive_sum > full_sum

        p_b, a_b, bins_b = engine.process_features([feat], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled(
            [feat], ds, cfg, win, tile_size_deg=tile_size
        )

        # Tiled output equals the untiled baseline under deterministic half-open ownership.
        assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]

        tiled_sum = p_t[0].total_area_ha * 10000.0
        assert math.isclose(tiled_sum, full_sum, rel_tol=0.0, abs_tol=0.0)
    finally:
        for d in ds.values():
            d.close()


def test_tiling_half_open_outer_boundary_real_coords(tmp_path):
    ds = _build_real_coord_outer_boundary_datasets(tmp_path)
    # One-tile extent on 0.25° grid; centroid at (-74.5, 4.25) lies on OUTER max boundaries.
    geom = box(-74.75, 4.0, -74.5, 4.25)
    feat = _feature(geom, location_id=92, name="outer-boundary")
    cfg = _cfg()
    win = _window(cfg)
    tile_size = 0.25

    try:
        full_clip = engine._clip(ds["pixel_area_zarr"], geom)
        full_sum = _sum_clip_m2(full_clip)

        # Negative control: a uniform half-open ([min,max) on EVERY tile, including outer
        # max boundaries) under-counts by dropping centroid(s) on x==maxx / y==maxy.
        round1_sum = 0.0
        for tg, tile_bounds, _, _ in engine._tile_geoms(geom, tile_size, with_bounds=True):
            try:
                round1_sum += _sum_clip_m2(
                    engine._clip(ds["pixel_area_zarr"], tg, half_open_bounds=tile_bounds)
                )
            except NoDataInBounds:
                continue
        assert round1_sum < full_sum

        p_b, a_b, bins_b = engine.process_features([feat], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled(
            [feat], ds, cfg, win, tile_size_deg=tile_size
        )

        # A uniform half-open rule would fail here; it passes once outer boundaries are owned
        # by the last tile in each direction.
        assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]

        tiled_sum = p_t[0].total_area_ha * 10000.0
        assert math.isclose(tiled_sum, full_sum, rel_tol=0.0, abs_tol=0.0)
    finally:
        for d in ds.values():
            d.close()


def test_tiling_empty_owned_tile_is_zero_contribution_and_bug_surfaces(tmp_path, monkeypatch):
    ds = _build_real_coord_interior_empty_owned_tile_datasets(tmp_path)
    geom = box(0.0, 0.0, 0.6, 0.2)
    feat = _feature(geom, location_id=93, name="interior-empty-owned")
    cfg = _cfg()
    win = _window(cfg)
    tile_size = 0.2

    try:
        interior_tile = None
        for tg, tile_bounds, is_last_x, is_last_y in engine._tile_geoms(
            geom, tile_size, with_bounds=True
        ):
            if math.isclose(tile_bounds[0], 0.2, rel_tol=0.0, abs_tol=1e-12) and math.isclose(
                tile_bounds[2], 0.4, rel_tol=0.0, abs_tol=1e-12
            ):
                interior_tile = (tg, tile_bounds, is_last_x, is_last_y)
                break
        assert interior_tile is not None

        tg, tile_bounds, is_last_x, is_last_y = interior_tile
        raw_clip = engine._clip(ds["pixel_area_zarr"], tg)
        assert _sum_clip_m2(raw_clip) > 0.0

        owned_clip = engine._clip(
            ds["pixel_area_zarr"],
            tg,
            half_open_bounds=tile_bounds,
            include_max_x=is_last_x,
            include_max_y=is_last_y,
        )
        assert owned_clip.sizes.get("x", 0) == 0 or owned_clip.sizes.get("y", 0) == 0
        assert math.isclose(_sum_clip_m2(owned_clip), 0.0, rel_tol=0.0, abs_tol=0.0)

        p_b, a_b, bins_b = engine.process_features([feat], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled(
            [feat], ds, cfg, win, tile_size_deg=tile_size
        )

        # Empty-after-ownership interior tile contributes zero without being treated as
        # no-source-data, and identity remains exact.
        assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]

        # Negative control: deliberately broken ownership drops shared-edge pixels from all
        # tiles (strict x>min on every tile), which must surface as baseline/tiled mismatch.
        def _broken_apply(clipped, bounds, *, include_max_x=False, include_max_y=False):
            minx, miny, maxx, maxy = bounds
            x_keep = (clipped.x > minx) & (
                (clipped.x <= maxx) if include_max_x else (clipped.x < maxx)
            )
            y_keep = (clipped.y >= miny) & (
                (clipped.y <= maxy) if include_max_y else (clipped.y < maxy)
            )
            return clipped.where(x_keep, drop=True).where(y_keep, drop=True)

        monkeypatch.setattr(engine, "_apply_half_open_tile_ownership", _broken_apply)
        p_bad, a_bad, bins_bad = engine.process_features_tiled(
            [feat], ds, cfg, win, tile_size_deg=tile_size
        )
        assert p_bad[0].status == "ok" and a_bad[0].status == "ok"
        assert p_bad[0].model_dump(exclude={"wall_time_s"}) != p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_bad[0].model_dump(exclude={"wall_time_s"}) != a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_bad] != [b.model_dump() for b in bins_b]
    finally:
        for d in ds.values():
            d.close()


def test_tiling_identity_multipolygon(tmp_path):
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)
        mp = MultiPolygon([box(10, 10, 11.5, 11.5), box(12.5, 12.5, 14.0, 14.0)])
        feat = _feature(mp)

        p_b, a_b, bins_b = engine.process_features([feat], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled([feat], ds, cfg, win, tile_size_deg=2.0)

        assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
        assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]
    finally:
        for d in ds.values():
            d.close()


def test_tiling_empty_and_error_paths(tmp_path):
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)

        no_overlap = _feature(box(-5, -5, -1, -1), location_id=2, name="outside")
        p_b, a_b, bins_b = engine.process_features([no_overlap], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled([no_overlap], ds, cfg, win, tile_size_deg=2.0)

        if p_b[0].status == "ok":
            assert p_t[0].model_dump(exclude={"wall_time_s"}) == p_b[0].model_dump(exclude={"wall_time_s"})
            assert a_t[0].model_dump(exclude={"wall_time_s"}) == a_b[0].model_dump(exclude={"wall_time_s"})
            assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]
        else:
            assert p_t[0].status != "ok"
            assert a_t[0].status != "ok"

        bad_geom = {"type": "Nope", "coordinates": [(0, 0)]}
        bad_feat = Feature(location_id=3, name="invalid", geometry=bad_geom)
        p_b2, a_b2, _ = engine.process_features([bad_feat], ds, cfg, win)
        p_t2, a_t2, _ = engine.process_features_tiled([bad_feat], ds, cfg, win, tile_size_deg=2.0)
        assert p_b2[0].status == "error" and a_b2[0].status == "error"
        assert p_t2[0].status == "error" and a_t2[0].status == "error"
    finally:
        for d in ds.values():
            d.close()


@pytest.mark.parametrize("tile", [None, 2.0])
def test_too_small_plot_is_geometry_too_small(tile, tmp_path):
    """A polygon inside one data pixel has no pixel centre in it: 1013, not the 2002 coverage error."""
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)
        feat = _feature(box(10.1, 10.1, 10.2, 10.2))
        if tile is None:
            p_rows, a_rows, _ = engine.process_features([feat], ds, cfg, win)
        else:
            p_rows, a_rows, _ = engine.process_features_tiled(
                [feat], ds, cfg, win, tile_size_deg=tile
            )
        for row in (*p_rows, *a_rows):
            assert row.status == "error"
            assert queries.classify_error_code(row.error) == "GEOMETRY_TOO_SMALL"
    finally:
        for d in ds.values():
            d.close()


@pytest.mark.parametrize("tile", [None, 2.0])
def test_a_plot_outside_the_layer_extent_is_no_coverage_not_too_small(tile, tmp_path):
    """A plot wholly outside the pixel-area grid has no coverage: 2002, not the 1013 too-small error."""
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)
        feat = _feature(box(-5, -5, -1, -1))
        if tile is None:
            p_rows, a_rows, _ = engine.process_features([feat], ds, cfg, win)
        else:
            p_rows, a_rows, _ = engine.process_features_tiled(
                [feat], ds, cfg, win, tile_size_deg=tile
            )
        for row in (*p_rows, *a_rows):
            assert row.status == "error"
            assert queries.classify_error_code(row.error) == "DATASETS_UNAVAILABLE"
    finally:
        for d in ds.values():
            d.close()


@pytest.mark.parametrize("tile", [None, 2.0])
def test_a_plot_over_a_pixel_center_is_analyzed(tile, tmp_path):
    ds = _build_datasets(tmp_path, n=16, writer=_write_big_chunk_zarr)
    try:
        cfg = _cfg()
        win = _window(cfg)
        feat = _feature(box(10.4, 10.4, 11.6, 11.6))     # contains the centres at (10.5, 10.5) and (11.5, 11.5)
        if tile is None:
            p_rows, a_rows, _ = engine.process_features([feat], ds, cfg, win)
        else:
            p_rows, a_rows, _ = engine.process_features_tiled(
                [feat], ds, cfg, win, tile_size_deg=tile
            )
        assert p_rows[0].status == "ok" and a_rows[0].status == "ok"
        assert p_rows[0].total_area_ha == pytest.approx(0.04)
    finally:
        for d in ds.values():
            d.close()


def test_ef_target_year_sums_and_total_area_are_exactly_tiled():
    """The 4-tile fixture: the carried exact-sum partials make the target-year sums and area bit-for-bit equal."""
    from tests.core.test_ef_engine import _feature as _ef_feature, _sets

    main, ef = _sets()
    whole, _ = engine.process_features_ef([_ef_feature()], main, ef, None)
    tiled, _ = engine.process_features_ef([_ef_feature()], main, ef, None, 2.0)
    assert tiled[0].target_year_sums == whole[0].target_year_sums
    assert tiled[0].total_area_ha == whole[0].total_area_ha


@pytest.mark.register
@pytest.mark.skipif(
    (not SHAPEFILE.exists()) or (not (SOURCE_ROOT / "v5/area_m_10m_f32.zarr").exists()),
    reason="LUC_ANALYTICS_TEST_DATA_ROOT / LUC_ANALYTICS_TEST_LOCATIONS not set",
)
def test_tiling_identity_col278_real_data():
    import yaml

    from app.config import load_config, resolve_alerts_window
    from app.core.datasets import open_datasets
    from app.ingest.reader import read_features

    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    base["datasets"]["root"] = str(SOURCE_ROOT)

    with tempfile.TemporaryDirectory() as td:
        cfg_path = pathlib.Path(td) / "cfg.yaml"
        cfg_path.write_text(yaml.safe_dump(base))
        cfg = load_config(str(cfg_path))

    try:
        datasets = open_datasets(cfg)
    except Exception as exc:
        pytest.skip(f"source datasets unavailable: {exc}")
    try:
        feats = read_features(str(SHAPEFILE))
        win = resolve_alerts_window(cfg.analysis)

        p_b, a_b, bins_b = engine.process_features(feats, datasets, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled(
            feats, datasets, cfg, win, tile_size_deg=0.5
        )

        fallback_used = False
        for pb, pt in zip(p_b, p_t):
            if pb.status != "ok":
                assert pt.status != "ok"
                continue
            fallback_used |= _assert_exact_or_close(
                pt.model_dump(exclude={"wall_time_s"}),
                pb.model_dump(exclude={"wall_time_s"}),
            )

        for ab, at in zip(a_b, a_t):
            if ab.status != "ok":
                assert at.status != "ok"
                continue
            fallback_used |= _assert_exact_or_close(
                at.model_dump(exclude={"wall_time_s"}),
                ab.model_dump(exclude={"wall_time_s"}),
            )

        bins_b_dump = [b.model_dump() for b in bins_b]
        bins_t_dump = [b.model_dump() for b in bins_t]
        if bins_t_dump != bins_b_dump:
            fallback_used = True
            by_day_b = {(r["location_id"], r["day_number"]): r for r in bins_b_dump}
            by_day_t = {(r["location_id"], r["day_number"]): r for r in bins_t_dump}
            assert by_day_b.keys() == by_day_t.keys()
            for k in by_day_b:
                assert _close_value(by_day_t[k], by_day_b[k])

        if fallback_used:
            print("tiling identity used _close fallback after exact mismatch")
    finally:
        for d in datasets.values():
            try:
                d.close()
            except Exception:
                pass
