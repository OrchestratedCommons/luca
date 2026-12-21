# SPDX-License-Identifier: Apache-2.0
"""The post-2020 and alerts sums read the three area layers as float64, as post2020.py does.

The synthetic stores are float32, and one cell is large enough that a float32 sum drops the
1.0 cells. A spy on `engine._sum_m2` checks the dtype of every argument; the totals are then
compared exactly with the float64 reference sums.
"""
from __future__ import annotations

import numpy as np
import xarray as xr

from app.core import engine

# One 1e8 cell plus 10001 cells of 1.0: float32 cannot hold the 1.0s at this magnitude,
# so the float32 sum differs from the float64 sum.
_LARGE = 1e8
_N_ONES = 10001


def _band(values):
    arr = np.asarray(values, dtype=np.float32)
    ny, nx = arr.shape
    return xr.Dataset(
        {"band_data": (("y", "x"), arr)},
        coords={"x": np.arange(nx), "y": np.arange(ny)},
    )


def _clips():
    shape = (1, _N_ONES + 1)
    area = np.ones(shape, dtype=np.float32)
    area[0, 0] = _LARGE
    tcl = np.full(shape, 21.0, dtype=np.float32)       # post-2020 loss in 2021
    drv = np.ones(shape, dtype=np.float32)             # every cell has driver 1
    alert_date = np.full(shape, 4019, dtype=np.float32)
    confidence = np.full(shape, 3, dtype=np.float32)
    x = np.arange(shape[1])
    y = np.arange(shape[0])
    return area, {
        "pixel_area_zarr": _band(area),
        "sbtn_area_zarr": _band(area),
        "jrc_area_zarr": _band(area),
        "tcl_zarr": _band(tcl),
        "tcl_drivers_zarr": _band(drv),
        "int_dist_zarr": xr.Dataset(
            {
                "alert_date": (("y", "x"), alert_date),
                "confidence": (("y", "x"), confidence),
            },
            coords={"x": x, "y": y},
        ),
    }


def _reference():
    area = np.ones((1, _N_ONES + 1), dtype=np.float64)
    area[0, 0] = _LARGE
    sbtn = area.copy()
    jrc = area.copy()
    tcl = np.full(area.shape, 21.0, dtype=np.float64)
    post2020 = tcl > 20
    return {
        "total": float(area.sum()),
        "sbtn": float(sbtn.sum()),
        "jrc": float(jrc.sum()),
        "sbtn_loss": float((post2020 * sbtn).sum()),
        "jrc_loss": float((post2020 * jrc).sum()),
        "sbtn_2021": float(((tcl == 21) * sbtn).sum()),
        "jrc_2021": float(((tcl == 21) * jrc).sum()),
        "driver_1": float(area.sum()),
        "alert": float(area.sum()),
        "sbtn_alert": float((area * (sbtn > 0)).sum()),
        "jrc_alert": float((area * (jrc > 0)).sum()),
    }


def test_synthetic_store_really_needs_the_float64_sum():
    area = np.ones((1, _N_ONES + 1), dtype=np.float32)
    area[0, 0] = _LARGE
    assert float(area.sum(dtype=np.float32)) != float(area.astype(np.float64).sum())


def test_area_layers_are_float64_before_every_sum(monkeypatch):
    _area, clips = _clips()
    ref = _reference()
    dtypes = []
    original = engine._sum_m2

    def spy(masked):
        dtypes.append(masked.dtype)
        return original(masked)

    monkeypatch.setattr(engine, "_sum_m2", spy)

    p_acc = engine._Post2020Acc(2021, 2025)
    engine._accumulate_post2020(p_acc, clips)
    a_acc = engine._AlertsAcc()
    engine._accumulate_alerts(a_acc, clips, 4019, 4199, 3)

    assert dtypes, "the spy saw no sums"
    assert all(dtype == np.float64 for dtype in dtypes), dtypes

    assert p_acc.total_area_m2 == ref["total"]
    assert p_acc.sbtn_area_m2 == ref["sbtn"]
    assert p_acc.jrc_area_m2 == ref["jrc"]
    assert p_acc.sbtn_loss_m2 == ref["sbtn_loss"]
    assert p_acc.jrc_loss_m2 == ref["jrc_loss"]
    assert p_acc.sbtn_by_year_m2[2021] == ref["sbtn_2021"]
    assert p_acc.jrc_by_year_m2[2021] == ref["jrc_2021"]
    assert p_acc.driver_area_m2[engine.DRIVER_KEYS[0]] == ref["driver_1"]

    assert a_acc.total_area_m2 == ref["total"]
    assert a_acc.alert_area_m2 == ref["alert"]
    assert a_acc.sbtn_alert_m2 == ref["sbtn_alert"]
    assert a_acc.jrc_alert_m2 == ref["jrc_alert"]
