# SPDX-License-Identifier: Apache-2.0
"""Tests that engine clipping is numerically unchanged by the bounded-memory clip, and that peak RSS stays bounded.

The equivalence test compares process_features against a prefix-clip reference on a small synthetic grid with
hand-computed golden values. The RSS test runs a child process and is opt-in (LUC_ANALYTICS_RUN_MEMORY_TESTS=1, POSIX).
"""
import os
import sys
import json
import pytest
import textwrap
import numpy as np
import xarray as xr
import rioxarray  # noqa: F401
from shapely.geometry import box, mapping
from datetime import date

pytestmark = pytest.mark.memory_bounded

_EPOCH = date(2014, 12, 31)
# Default AnalysisConfig defaults: starts 2026-01-01; the end is the run date (open window)
_IN_WINDOW_DAY = (date(2026, 1, 15) - _EPOCH).days

_DATASET_VARS = {
    "pixel_area_zarr":  {"band_data":  ("float32", 100.0)},
    "sbtn_area_zarr":   {"band_data":  ("float32", 1.0)},
    "jrc_area_zarr":    {"band_data":  ("float32", 1.0)},
    "tcl_zarr":         {"band_data":  ("float32", 21.0)},
    "tcl_drivers_zarr": {"band_data":  ("float32", 1.0)},
    "int_dist_zarr":    {"alert_date": ("int32", _IN_WINDOW_DAY), "confidence": ("int8", 3)},
}

def _coords(n: int):
    x = np.arange(n, dtype="float64") + 0.5
    y = (np.arange(n, dtype="float64") + 0.5)[::-1]  # DESCENDING y order
    return x, y

def _ds(n, data_vars):
    x, y = _coords(n)
    return xr.Dataset(
        {name: (("y", "x"), np.full((n, n), fill, dtype=dt)) for name, (dt, fill) in data_vars.items()},
        coords={"y": y, "x": x},
    )

def _write_big_chunk_zarr(path, n, data_vars):
    _ds(n, data_vars).chunk({"y": n, "x": n}).to_zarr(str(path), mode="w")

def _write_small_chunk_zarr(path, n, data_vars):
    _ds(n, data_vars).chunk({"y": 8, "x": 8}).to_zarr(str(path), mode="w")

def _build_datasets(root, n, writer):
    out = {}
    for key, dvars in _DATASET_VARS.items():
        p = f"{root}/{key}.zarr"
        writer(p, n, dvars)
        out[key] = xr.open_zarr(p, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)
    return out

_C0, _K = 10, 4
_POLY = box(_C0, _C0, _C0 + _K, _C0 + _K)  # bounds (10,10,14,14)

def _feature():
    return import_Feature()

def import_Feature():
    from app.ingest.reader import Feature
    return Feature(location_id=1, name="mem-fixture", geometry=mapping(_POLY))

def _cfg():
    from app.config import AppConfig, DatasetConfig
    ds = DatasetConfig(root="/unused", uris={k: "{root}/x.zarr" for k in
        ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")})
    return AppConfig(datasets=ds)

def _window(cfg):
    from app.config import resolve_alerts_window
    return resolve_alerts_window(cfg.analysis)

def _clip_prefix_reference(ds, geom):
    b = geom.bounds
    sliced = ds.sel(x=slice(b[0], b[2]), y=slice(b[3], b[1]))
    if "band" in sliced.dims:
        sliced = sliced.squeeze("band", drop=True)
    return sliced.rio.clip([geom])

def test_numeric_equivalence_old_vs_new_clip(tmp_path, monkeypatch):
    import app.core.engine as engine
    n = 64
    ds = _build_datasets(tmp_path, n, _write_big_chunk_zarr)
    cfg = _cfg()
    feat = _feature()
    win = _window(cfg)
    
    # reference path: engine._clip replaced by the prefix-clip reference
    monkeypatch.setattr(engine, "_clip", _clip_prefix_reference)
    old_p, old_a, old_bins = engine.process_features([feat], ds, cfg, win)
    
    # current path: engine._clip restored
    monkeypatch.undo()
    new_p, new_a, new_bins = engine.process_features([feat], ds, cfg, win)
    
    # non-empty-window guard: a silent empty clip must fail, not pass
    assert new_p[0].status == "ok" and new_p[0].total_area_ha > 0
    
    # reference == current, field by field (exclude wall_time_s)
    assert new_p[0].model_dump(exclude={"wall_time_s"}) == old_p[0].model_dump(exclude={"wall_time_s"})
    assert new_a[0].model_dump(exclude={"wall_time_s"}) == old_a[0].model_dump(exclude={"wall_time_s"})
    assert [b.model_dump() for b in new_bins] == [b.model_dump() for b in old_bins]
    
    # hand goldens (16 px; pixel_area=100 m², sbtn=jrc=1, tcl=21, driver band1, alert conf3 in-window)
    p = new_p[0]
    assert p.total_area_ha == round(16 * 100 / 10000.0, 4)     # 0.16
    assert p.sbtn_area_ha  == round(16 * 1   / 10000.0, 4)     # 0.0016
    assert p.jrc_area_ha   == round(16 * 1   / 10000.0, 4)     # 0.0016
    assert p.sbtn_loss_ha  == round(16 * 1   / 10000.0, 4)     # 0.0016
    assert p.jrc_loss_ha   == round(16 * 1   / 10000.0, 4)     # 0.0016
    assert p.sbtn_loss_by_year[2021] == round(16 * 1 / 10000.0, 4)   # code 21
    assert all(p.sbtn_loss_by_year[y] == 0.0 for y in (2022, 2023, 2024, 2025))
    assert p.driver_area_ha["perm_agric"] == round(16 * 100 / 10000.0, 4)   # 0.16
    assert all(p.driver_area_ha[k] == 0.0 for k in
               ("hard_commod","shift_cult","logging","wildfire","settle_infra","other_nat"))
    
    a = new_a[0]
    assert a.alert_area_ha == round(16 * 100 / 10000.0, 4)     # 0.16
    assert a.sbtn_alert_area_ha == round(16 * 100 / 10000.0, 4)
    assert a.jrc_alert_area_ha  == round(16 * 100 / 10000.0, 4)
    assert len(new_bins) == 1 and new_bins[0].day_number == _IN_WINDOW_DAY
    assert new_bins[0].alert_area_ha == round(16 * 100 / 10000.0, 4)


_MEM_OPT_IN = os.environ.get("LUC_ANALYTICS_RUN_MEMORY_TESTS") == "1"

try:
    import resource
except ImportError:
    resource = None

@pytest.mark.skipif(
    not _MEM_OPT_IN or resource is None or sys.platform.startswith("win"),
    reason="set LUC_ANALYTICS_RUN_MEMORY_TESTS=1 on POSIX to run the RSS memory test"
)
def test_peak_rss_bounded_vs_unbounded(tmp_path):
    import subprocess
    n = 1536                                   # one float32 chunk ~= 1536*1536*4 = 9.4 MB per dataset
    
    def _run(mode):
        r = subprocess.run(
            [sys.executable, "-c", _CHILD_SCRIPT, str(tmp_path), str(n), mode],
            capture_output=True, text=True
        )
        assert r.returncode == 0, f"{mode} child failed rc={r.returncode}: {r.stderr[-2000:]}"
        line = [line_str for line_str in r.stdout.splitlines() if line_str.startswith("RESULT ")][-1]
        return json.loads(line[len("RESULT "):])
        
    bounded   = _run("bounded")
    unbounded = _run("unbounded")
    
    assert bounded["status"] == "ok" and unbounded["status"] == "ok"
    assert bounded["total_area_ha"] == unbounded["total_area_ha"] > 0
    
    b_delta, u_delta = bounded["rss_delta_kb"], unbounded["rss_delta_kb"]
    
    # Assert a conservative >1.5x separation (without the bounded clip, bounded == unbounded and this fails)
    assert u_delta > 1.5 * b_delta, f"no separation: bounded={b_delta}KB unbounded={u_delta}KB"
    # absolute budget shape ("completes within budget")
    # Calibrated to python 3.12 / zarr 3.2.1; observed quiet b_delta 52-63MB;
    # 128MB = regression canary with ~2x headroom over observed max;
    # the separation assertion remains the real memory-bound check.
    assert b_delta < 128 * 1024, f"bounded workload delta too high: {b_delta}KB"


_CHILD_SCRIPT = textwrap.dedent('''
    import sys, json, resource
    import numpy as np, xarray as xr, rioxarray            # heavy stack imported first
    from shapely.geometry import box, mapping
    import app.core.engine as engine
    from app.ingest.reader import Feature
    from app.config import AppConfig, DatasetConfig, resolve_alerts_window
    from datetime import date
    
    root, n, mode = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    EPOCH = date(2014, 12, 31); DAY = (date(2026,1,15) - EPOCH).days
    
    VARS = {
      "pixel_area_zarr": {"band_data": ("float32", 100.0)},
      "sbtn_area_zarr":  {"band_data": ("float32", 1.0)},
      "jrc_area_zarr":   {"band_data": ("float32", 1.0)},
      "tcl_zarr":        {"band_data": ("float32", 21.0)},
      "tcl_drivers_zarr":{"band_data": ("float32", 1.0)},
      "int_dist_zarr":   {"alert_date": ("int32", DAY), "confidence": ("int8", 3)},
    }
    
    def coords(n):
        x = np.arange(n, dtype="float64") + 0.5
        y = (np.arange(n, dtype="float64") + 0.5)[::-1]
        return x, y
        
    def build(root, n):
        x, y = coords(n); out = {}
        for key, dv in VARS.items():
            ds = xr.Dataset({nm:(("y","x"), np.full((n,n), fv, dtype=dt)) for nm,(dt,fv) in dv.items()},
                            coords={"y": y, "x": x})
            p = f"{root}/{key}.zarr"; ds.chunk({"y": n, "x": n}).to_zarr(p, mode="w")
            del ds                                          # free source array between datasets
            out[key] = xr.open_zarr(p, consolidated=False).rio.write_crs("EPSG:4326", inplace=True)
        return out
        
    def prefix_clip(ds, geom):                              # unbounded == pre-fix body (no .load())
        b = geom.bounds
        s = ds.sel(x=slice(b[0], b[2]), y=slice(b[3], b[1]))
        if "band" in s.dims: s = s.squeeze("band", drop=True)
        return s.rio.clip([geom])
        
    if mode == "unbounded":
        engine._clip = prefix_clip
        
    ds = build(root, n)
    cfg = AppConfig(datasets=DatasetConfig(root="/u",
          uris={k: "{root}/x.zarr" for k in ("pixel_area","sbtn_area","jrc_area","int_dist","tcl_drivers","tcl_year")}))
    win = resolve_alerts_window(cfg.analysis)
    feat = Feature(location_id=1, name="m", geometry=mapping(box(10,10,14,14)))
    
    base = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss     # KB (Linux) after imports+build
    p, a, bins = engine.process_features([feat], ds, cfg, win)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    print("RESULT " + json.dumps({"status": p[0].status,
          "total_area_ha": p[0].total_area_ha, "rss_delta_kb": max(0, peak - base)}))
''')
