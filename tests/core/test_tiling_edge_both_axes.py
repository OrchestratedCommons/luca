# SPDX-License-Identifier: Apache-2.0
"""A tiled clip owns every pixel whose centre sits exactly on a shared tile edge exactly once,
on each axis and on both half-open paths (process_features_tiled -> _clip_all, _compute_ef -> _clip_ef)."""
from __future__ import annotations

from datetime import date

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from shapely.geometry import box, mapping

import app.core.engine as engine
from app.ingest.reader import Feature
from tests.core.test_engine_memory import _cfg, _window

pytestmark = pytest.mark.memory_bounded

TS = 0.0002
_AREA = np.array([[100.0, 200.0, 300.0], [400.0, 500.0, 600.0], [700.0, 800.0, 900.0]], dtype="float32")
_X_ON_EDGE = [-74.9999, -74.9998, -74.9997]          # -74.9998 is a tile edge
_X_OFF_EDGE = [-74.99985, -74.99975, -74.99965]
_Y_ON_EDGE = [4.0003, 4.0002, 4.0001]                # 4.0002 is a tile edge
_Y_OFF_EDGE = [4.00035, 4.00025, 4.00015]
CASES = {
    "x_edge": (_X_ON_EDGE, _Y_OFF_EDGE),
    "y_edge": (_X_OFF_EDGE, _Y_ON_EDGE),
    "xy_edge": (_X_ON_EDGE, _Y_ON_EDGE),
}


def _write(root, key, x, y, vars_map):
    ds = xr.Dataset({n: (("y", "x"), v) for n, v in vars_map.items()},
                    coords={"y": np.array(y, dtype="float64"), "x": np.array(x, dtype="float64")})
    path = f"{root}/{key}.zarr"
    ds.chunk({"y": 3, "x": 3}).to_zarr(path, mode="w")
    return xr.open_zarr(path, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)


def _datasets(root, x, y):
    day = (date(2026, 1, 15) - date(2014, 12, 31)).days
    one, f = np.ones((3, 3), dtype="float32"), np.float32
    spec = {
        "pixel_area_zarr": {"band_data": _AREA},
        "sbtn_area_zarr": {"band_data": one}, "jrc_area_zarr": {"band_data": one},
        "tcl_zarr": {"band_data": np.full((3, 3), 21.0, dtype=f)}, "tcl_drivers_zarr": {"band_data": one},
        "int_dist_zarr": {"alert_date": np.full((3, 3), day, dtype="int32"),
                          "confidence": np.full((3, 3), 3, dtype="int8")},
    }
    return {k: _write(root, k, x, y, v) for k, v in spec.items()}


def _ef_datasets(root, x, y):
    code = np.full((3, 3), 21.0, dtype="float32")
    emis = np.arange(1, 10, dtype="float32").reshape(3, 3)
    return {
        "filtered_tcl_zarr": _write(root, "filtered_tcl_zarr", x, y, {"band_data": code}),
        "emis_co2_zarr": _write(root, "emis_co2_zarr", x, y, {"band_data": emis}),
    }


def _feat(geom):
    return Feature(location_id=94, name="edge", geometry=mapping(geom))


def _dump(r):
    return r.model_dump(exclude={"wall_time_s"})


@pytest.mark.parametrize("case", sorted(CASES))
def test_tiled_owns_edge_centres_once_process_features(tmp_path, case):
    x, y = CASES[case]
    ds = _datasets(tmp_path, x, y)
    geom = box(-75.0, 4.0, -74.9996, 4.0004)
    cfg = _cfg()
    win = _window(cfg)
    try:
        p_b, a_b, bins_b = engine.process_features([_feat(geom)], ds, cfg, win)
        p_t, a_t, bins_t = engine.process_features_tiled([_feat(geom)], ds, cfg, win, tile_size_deg=TS)
        assert p_b[0].total_area_ha == 0.45
        assert _dump(p_t[0]) == _dump(p_b[0])
        assert _dump(a_t[0]) == _dump(a_b[0])
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]
    finally:
        for d in ds.values():
            d.close()


@pytest.mark.parametrize("case", sorted(CASES))
def test_tiled_owns_edge_centres_once_ef_path(tmp_path, case):
    x, y = CASES[case]
    ds, ef = _datasets(tmp_path, x, y), _ef_datasets(tmp_path, x, y)
    geom = box(-75.0, 4.0, -74.9996, 4.0004)
    try:
        r_b, bins_b = engine._compute_ef(_feat(geom), ds, ef, None, geom)
        r_t, bins_t = engine._compute_ef(_feat(geom), ds, ef, None, geom, tile_size_deg=TS)
        assert r_b.total_area_ha == 0.45
        assert r_t.model_dump() == r_b.model_dump()
        assert [b.model_dump() for b in bins_t] == [b.model_dump() for b in bins_b]
        assert bins_b, "the EF layers must contribute so the clip path is exercised"
    finally:
        for d in list(ds.values()) + list(ef.values()):
            d.close()
