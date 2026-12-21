# SPDX-License-Identifier: Apache-2.0
import math
from typing import get_type_hints

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from rasterio.crs import CRS
from shapely.geometry import box
from shapely.ops import unary_union

from app.api import schemas
from app.core import gridcells


def _clip_100x100() -> xr.DataArray:
    x = np.arange(100, dtype=float) + 0.5
    y = np.arange(100, dtype=float) + 0.5
    da = xr.DataArray(
        np.ones((100, 100), dtype=float),
        dims=("y", "x"),
        coords={"y": y, "x": x},
        name="band_data",
    )
    return da.rio.write_crs("EPSG:4326", inplace=False)


def _thin_diagonal_aoi():
    parts = []
    for i in range(100):
        parts.append(box(i + 0.1, i + 0.1, i + 0.9, i + 0.9))
    return unary_union(parts)


def test_lod_irregular_aoi_two_bound_and_no_overcoarsen(monkeypatch: pytest.MonkeyPatch):
    # The band's `agg` is the sole cell-size driver: `choose_target_grid` takes the
    # band-supplied factor verbatim and the budget is a refusal bound, not a sizing input.
    # There is no solve loop (growing the factor until the AOI fits would be emergent
    # sizing under a condition nobody watches). The properties are therefore (a) the
    # factor is used verbatim, (b) an over-budget factor refuses, (c) a fitting factor
    # returns without adjustment.
    clip = _clip_100x100()
    aoi = _thin_diagonal_aoi()
    budget = 100

    seen_mask_sizes: list[int] = []
    real_aoi_mask = gridcells._aoi_mask

    def spy_aoi_mask(target, aoi_geom):
        seen_mask_sizes.append(target.nrows * target.ncols)
        return real_aoi_mask(target, aoi_geom)

    monkeypatch.setattr(gridcells, "_aoi_mask", spy_aoi_mask)

    # (a) a fitting band factor is used verbatim — downsample_factor IS the factor.
    target = gridcells.choose_target_grid({"sbtn": clip}, factor=8, grid_max_cells=budget, aoi_geom=aoi)
    cells, _ = gridcells.build_cells(target, aoi)
    assert target.downsample_factor == 8
    assert len(cells) <= budget
    assert seen_mask_sizes
    assert max(seen_mask_sizes) <= gridcells._LATTICE_OVERSCAN * budget

    # (b) an over-budget band factor REFUSES (GridBudgetRefused) — never silently re-sizes.
    with pytest.raises(gridcells.GridBudgetRefused):
        gridcells.choose_target_grid({"sbtn": clip}, factor=1, grid_max_cells=budget, aoi_geom=aoi)


def test_layer_cell_values_signature_cells_list_only():
    hints = get_type_hints(gridcells.layer_cell_values)
    assert hints["cells"] == list[gridcells.GridCell]


def test_prepare_plane_squeezes_singleton_band_time_dims():
    da = xr.DataArray(
        np.array([[[[1.0, 2.0], [3.0, 4.0]]]], dtype=float),
        dims=("time", "band", "y", "x"),
        coords={"time": [0], "band": [1], "y": [0.5, 1.5], "x": [0.5, 1.5]},
        name="band_data",
    ).rio.write_crs("EPSG:4326", inplace=False)

    p = gridcells._prepare_plane(da)
    assert p.arr.shape == (2, 2)
    assert np.allclose(p.arr, np.array([[1.0, 2.0], [3.0, 4.0]], dtype=float))


def test_prepare_plane_refuses_non_4326_without_target_grid():
    da = xr.DataArray(
        np.ones((2, 2), dtype=float),
        dims=("y", "x"),
        coords={"y": [1.5, 0.5], "x": [0.5, 1.5]},
        name="band_data",
    ).rio.write_crs("EPSG:3857", inplace=False)
    with pytest.raises(gridcells.SourceCrsRefused):
        gridcells._prepare_plane(da)


def test_prepare_plane_converts_non_4326_given_target_grid():
    x = np.arange(20, dtype=float) * 0.001 - 74.0
    y = (np.arange(20, dtype=float) * 0.001 + 4.0)[::-1]
    data = np.arange(400, dtype=np.float32).reshape(20, 20)
    ref = xr.DataArray(
        data, dims=("y", "x"), coords={"y": y, "x": x}, name="band_data"
    ).rio.write_crs("EPSG:4326", inplace=False)
    src = ref.rio.reproject("EPSG:3857", resolution=100.0)
    plane = gridcells._prepare_plane(src, like=ref)
    assert plane.arr.shape == (20, 20)
    assert plane.x.shape == (20,) and plane.y.shape == (20,)
    assert np.isfinite(plane.arr).all()


def test_prepare_plane_no_crs_and_wkt_4326_do_not_reproject(monkeypatch: pytest.MonkeyPatch):
    from rioxarray.raster_array import RasterArray

    calls: list[object] = []

    def spy_reproject(*args, **kwargs):
        calls.append((args, kwargs))
        return args[0]

    monkeypatch.setattr(RasterArray, "reproject", spy_reproject)

    no_crs = xr.DataArray(
        np.array([[1.0, 2.0], [3.0, 4.0]], dtype=float),
        dims=("y", "x"),
        coords={"y": [1.5, 0.5], "x": [0.5, 1.5]},
        name="band_data",
    )
    assert no_crs.rio.crs is None
    p = gridcells._prepare_plane(no_crs)
    assert p.arr.shape == (2, 2)
    assert np.allclose(p.arr, np.array([[1.0, 2.0], [3.0, 4.0]], dtype=float))

    import re

    wkt = CRS.from_epsg(4326).to_wkt()
    wkt = re.sub(r",?\s*AUTHORITY\[[^\]]*\]", "", wkt)
    assert "AUTHORITY" not in wkt
    wkt_da = xr.DataArray(
        np.ones((2, 2), dtype=float),
        dims=("y", "x"),
        coords={"y": [1.5, 0.5], "x": [0.5, 1.5]},
        name="band_data",
    ).rio.write_crs(CRS.from_wkt(wkt), inplace=False)
    p_wkt = gridcells._prepare_plane(wkt_da)
    assert p_wkt.arr.shape == (2, 2)
    assert calls == []


def _da(arr: np.ndarray, x: np.ndarray, y: np.ndarray) -> xr.DataArray:
    return xr.DataArray(arr, dims=("y", "x"), coords={"y": y, "x": x}, name="band_data").rio.write_crs(
        "EPSG:4326", inplace=False
    )


def test_presence_preserving_binary_for_jrc_sbtn_tcl():
    target = gridcells.TargetGrid(dx=1.0, dy=1.0, west=0.0, south=0.0, ncols=1, nrows=1)
    cells = [gridcells.GridCell(index=0, col=0, row=0, bounds=[0.0, 0.0, 1.0, 1.0])]
    x = np.array([0.125, 0.375, 0.625, 0.875], dtype=float)
    y = np.array([0.125, 0.375, 0.625, 0.875], dtype=float)

    half = np.array(
        [
            [1, 1, 1, 1],
            [1, 1, 1, 1],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
        ],
        dtype=float,
    )
    jrc_half, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(primary=_da(half, x, y)),
        "jrc",
        target,
        date_filter=None,
        cells=cells,
    )
    assert jrc_half["0"] == 1.0

    sbtn_half, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(primary=_da(half, x, y)),
        "sbtn",
        target,
        date_filter=None,
        cells=cells,
    )
    assert sbtn_half["0"] == 1.0

    tcl = np.array(
        [
            [24, 0, 0, 0],
            [0, 24, 0, 0],
            [0, 0, 24, 0],
            [0, 0, 0, 0],
        ],
        dtype=float,
    )
    tcl_values, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(primary=_da(tcl, x, y)),
        "tcl",
        target,
        date_filter=None,
        cells=cells,
    )
    assert tcl_values["0"] == 1.0


def test_alerts_confidence_saturation_mapping():
    target = gridcells.TargetGrid(dx=1.0, dy=1.0, west=0.0, south=0.0, ncols=2, nrows=2)
    cells = [
        gridcells.GridCell(index=0, col=0, row=0, bounds=[0.0, 0.0, 1.0, 1.0]),
        gridcells.GridCell(index=1, col=1, row=0, bounds=[1.0, 0.0, 2.0, 1.0]),
        gridcells.GridCell(index=2, col=0, row=1, bounds=[0.0, 1.0, 1.0, 2.0]),
        gridcells.GridCell(index=3, col=1, row=1, bounds=[1.0, 1.0, 2.0, 2.0]),
    ]
    x = np.array([0.5, 1.5], dtype=float)
    y = np.array([0.5, 1.5], dtype=float)

    alert_date = _da(np.array([[10, 10], [10, 10]], dtype=float), x, y)
    confidence = _da(np.array([[3, 4], [5, 2]], dtype=float), x, y)

    values, dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(primary=alert_date, confidence=confidence),
        "alerts",
        target,
        date_filter=None,
        cells=cells,
    )

    assert values["0"] == 0.6
    assert values["1"] == 1.0
    assert values["2"] == 1.0
    assert "3" not in values
    assert dated is not None


def test_ac_negctrl_presence_preserving_binary_tcl_sbtn_jrc():
    target = gridcells.TargetGrid(dx=200.0, dy=200.0, west=0.0, south=0.0, ncols=1, nrows=1)
    cells = [gridcells.GridCell(index=0, col=0, row=0, bounds=[0.0, 0.0, 200.0, 200.0])]

    x = np.arange(200, dtype=float) + 0.5
    y = np.arange(200, dtype=float) + 0.5
    sparse = np.zeros((200, 200), dtype=float)
    sparse[3, 3] = 1.0

    tcl = sparse.copy()
    tcl[tcl > 0] = 24.0

    for layer_id, arr in (("jrc", sparse), ("sbtn", sparse), ("tcl", tcl)):
        values, _dated, _empty = gridcells.layer_cell_values(
            gridcells.LayerArrays(primary=_da(arr, x, y)),
            layer_id,
            target,
            date_filter=None,
            cells=cells,
        )
        assert values["0"] == 1.0


def test_ac_negctrl_alerts_confidence_gradient_preserved():
    target = gridcells.TargetGrid(dx=2.0, dy=2.0, west=0.0, south=0.0, ncols=1, nrows=1)
    cells = [gridcells.GridCell(index=0, col=0, row=0, bounds=[0.0, 0.0, 2.0, 2.0])]
    x = np.array([0.5, 1.5], dtype=float)
    y = np.array([0.5, 1.5], dtype=float)

    values_highest, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(
            primary=_da(np.array([[10, 10], [0, 0]], dtype=float), x, y),
            confidence=_da(np.array([[4, 3], [2, 2]], dtype=float), x, y),
        ),
        "alerts",
        target,
        date_filter=None,
        cells=cells,
    )
    assert values_highest["0"] == 1.0

    values_high_only, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(
            primary=_da(np.array([[10, 10], [0, 0]], dtype=float), x, y),
            confidence=_da(np.array([[3, 3], [2, 2]], dtype=float), x, y),
        ),
        "alerts",
        target,
        date_filter=None,
        cells=cells,
    )
    assert values_high_only["0"] == 0.6


def test_contract_and_round_to_zero_floor_with_schema_validation():
    target = gridcells.TargetGrid(dx=3_000_000.0, dy=1.0, west=0.0, south=0.0, ncols=1, nrows=1)
    cells = [gridcells.GridCell(index=0, col=0, row=0, bounds=[0.0, 0.0, 3_000_000.0, 1.0])]
    x = np.arange(3_000_000, dtype=float) + 0.5
    y = np.array([0.5], dtype=float)
    sparse = np.zeros((1, 3_000_000), dtype=float)
    sparse[0, 0] = 10.0

    values, _dated, _empty = gridcells.layer_cell_values(
        gridcells.LayerArrays(primary=_da(sparse, x, y)),
        "jrc",
        target,
        date_filter=None,
        cells=cells,
    )

    assert values["0"] == 1.0
    assert 0 < values["0"] <= 1.0

    payload = schemas.GridLayerValues(
        id="jrc",
        label="JRC",
        hue="#6366f1",
        validated=True,
        empty=False,
        values=values,
        dated=None,
        saturation_semantics="coverage_fraction",
    )
    assert payload.saturation_semantics == "coverage_fraction"
