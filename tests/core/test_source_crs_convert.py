# SPDX-License-Identifier: Apache-2.0
"""Source raster CRS conversion: non-4326 coded/density planes convert onto the analysis grid;
area planes and unreadable declarations refuse with the numbered error; kept declarations stay."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np
import pyproj
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from rasterio.crs import CRS
from shapely.geometry import Point, box, mapping

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig
from app.core import datasets as datasets_mod
from app.core import engine, gridcells, hydrate
from app.ingest.reader import Feature

pytestmark = pytest.mark.register

_MAP = (
    ("pixel_area", "pixel_area_zarr"),
    ("sbtn_area", "sbtn_area_zarr"),
    ("jrc_area", "jrc_area_zarr"),
    ("int_dist", "int_dist_zarr"),
    ("tcl_drivers", "tcl_drivers_zarr"),
    ("tcl_year", "tcl_zarr"),
)
_PITCH = tc.LATTICE_PITCH_DEG
_N = 64
_RES = 11.132


def _lattice_region(n: int = _N):
    col0 = int(round((-74.0 + 180.0) / _PITCH))
    row0 = int(round((90.0 - 4.2) / _PITCH))
    x = -180.0 + (np.arange(col0, col0 + n, dtype=float) + 0.5) * _PITCH
    y = 90.0 - (np.arange(row0, row0 + n, dtype=float) + 0.5) * _PITCH
    return x, y


def _plain_datasets(n: int = _N) -> dict[str, xr.Dataset]:
    x, y = _lattice_region(n)
    tcl = np.zeros((n, n), dtype=np.float32)
    drv = np.zeros((n, n), dtype=np.float32)
    for r in range(n):
        for c in range(n):
            band = (r // 8) % 3
            tcl[r, c] = 21.0 if band == 1 else (22.0 if band == 2 else 0.0)
            drv[r, c] = float(((c // 8) % 3) + 1)

    def ds(**vars_):
        return xr.Dataset(
            {k: (("y", "x"), np.asarray(v, dtype=dt)) for k, (v, dt) in vars_.items()},
            coords={"y": y, "x": x},
        )

    return {
        "pixel_area_zarr": ds(band_data=(np.full((n, n), 100.0), "float32")),
        "sbtn_area_zarr": ds(band_data=(np.ones((n, n)), "float32")),
        "jrc_area_zarr": ds(band_data=(np.ones((n, n)), "float32")),
        "tcl_zarr": ds(band_data=(tcl, "float32")),
        "tcl_drivers_zarr": ds(band_data=(drv, "float32")),
        "int_dist_zarr": xr.Dataset(
            {
                "alert_date": (("y", "x"), np.full((n, n), 4100, dtype=np.int32)),
                "confidence": (("y", "x"), np.full((n, n), 3, dtype=np.int8)),
            },
            coords={"y": y, "x": x},
        ),
    }


def _crs_dataset(ds: xr.Dataset, crs) -> xr.Dataset:
    return ds.rio.write_crs(crs, inplace=False)


def _spatial_ref_var_dataset(ds: xr.Dataset, crs) -> xr.Dataset:
    wkt = CRS.from_user_input(crs).to_wkt()
    out = ds.copy()
    out["spatial_ref"] = xr.Variable((), 0, attrs={"crs_wkt": wkt, "spatial_ref": wkt})
    return out


def _reprojected(ds: xr.Dataset, crs: str, *, data_var_form: bool = False) -> xr.Dataset:
    src = ds.rio.write_crs("EPSG:4326", inplace=False)
    out = src.rio.reproject(crs, resolution=_RES)
    plain = xr.Dataset(
        {name: out[name] for name in ds.data_vars},
        coords={"y": out.y, "x": out.x},
    )
    if data_var_form:
        return _spatial_ref_var_dataset(plain, crs)
    return plain.rio.write_crs(crs, inplace=False)


def _write_store(path: Path, ds: xr.Dataset) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.to_zarr(str(path), mode="w", consolidated=False)
    return path


def _build_cfg(
    root: Path,
    *,
    overrides: dict[str, xr.Dataset] | None = None,
    extra_uris: dict[str, str] | None = None,
    cache_name: str = "cache",
) -> tuple[AppConfig, dict[str, Path]]:
    root.mkdir(parents=True, exist_ok=True)
    base = _plain_datasets()
    overrides = overrides or {}
    paths: dict[str, Path] = {}
    uris: dict[str, str] = {}
    for cfg_key, ds_key in _MAP:
        ds = overrides.get(ds_key, _crs_dataset(base[ds_key], "EPSG:4326"))
        path = _write_store(root / f"{cfg_key}.zarr", ds)
        paths[ds_key] = path
        uris[cfg_key] = str(path)
    if extra_uris:
        uris.update(extra_uris)
    cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(root),
            uris=uris,
            cache_dir=str(root.parent / f"{root.name}_{cache_name}"),
        )
    )
    return cfg, paths


def _geom() -> box:
    x, y = _lattice_region()
    return box(
        float(x[8] + 0.3 * _PITCH),
        float(y[-56] - 0.2 * _PITCH),
        float(x[56] - 0.4 * _PITCH),
        float(y[-8] + 0.3 * _PITCH),
    )


def _feature(geom=None) -> Feature:
    return Feature(location_id=1, name="convert-fixture", geometry=mapping(geom or _geom()))


def _run(cfg: AppConfig, geom=None, *, tiled: float | None = None):
    opened = datasets_mod.open_datasets(cfg)
    if tiled is None:
        return engine.process_features([_feature(geom)], opened, cfg, None)[0][0], opened
    return engine.process_features_tiled([_feature(geom)], opened, cfg, None, tiled)[0][0], opened


def _area_tol(total_area_ha: float) -> float:
    return max(0.005 * abs(total_area_ha), 0.01)


def _assert_area_close(got: float, expected: float, total_area_ha: float) -> None:
    assert abs(got - expected) <= _area_tol(total_area_ha), (got, expected, total_area_ha)


def test_t1_coded_planes_convert_to_reference_on_analysis_path(tmp_path):
    x, y = _lattice_region()
    base = _plain_datasets()
    geom = _geom()

    ref_cfg, _ = _build_cfg(tmp_path / "ref")
    ref_row, _ = _run(ref_cfg, geom)
    assert ref_row.status == "ok"

    tcl_3857 = _reprojected(base["tcl_zarr"], "EPSG:3857")
    drv_3857 = _reprojected(base["tcl_drivers_zarr"], "EPSG:3857")
    conv_cfg, _ = _build_cfg(
        tmp_path / "conv3857",
        overrides={"tcl_zarr": tcl_3857, "tcl_drivers_zarr": drv_3857},
    )
    conv_row, conv_opened = _run(conv_cfg, geom)
    assert conv_row.status == "ok"

    total = ref_row.total_area_ha
    for year in range(2021, 2026):
        _assert_area_close(conv_row.sbtn_loss_by_year[year], ref_row.sbtn_loss_by_year[year], total)
        _assert_area_close(conv_row.jrc_loss_by_year[year], ref_row.jrc_loss_by_year[year], total)
    for key in ref_row.driver_area_ha:
        _assert_area_close(conv_row.driver_area_ha[key], ref_row.driver_area_ha[key], total)

    # Inside the 5-pixel interior margin, converted pixels equal the reference exactly.
    ref_opened = datasets_mod.open_datasets(ref_cfg)
    conv_tcl = engine._clip(conv_opened["tcl_zarr"], geom)
    ref_tcl = engine._clip(ref_opened["tcl_zarr"], geom)
    inner_y = ref_tcl.y.values[5:-5]
    inner_x = ref_tcl.x.values[5:-5]
    np.testing.assert_array_equal(
        conv_tcl.band_data.sel(y=inner_y, x=inner_x).values,
        ref_tcl.band_data.sel(y=inner_y, x=inner_x).values,
    )

    # The second tcl store is declared EPSG:32618 in a spatial_ref data variable (real-store form).
    conv32618_cfg, _ = _build_cfg(
        tmp_path / "conv32618",
        overrides={
            "tcl_zarr": _reprojected(base["tcl_zarr"], "EPSG:32618", data_var_form=True),
            "tcl_drivers_zarr": drv_3857,
        },
    )
    conv32618_row, _ = _run(conv32618_cfg, geom)
    assert conv32618_row.status == "ok"
    for year in range(2021, 2026):
        _assert_area_close(conv32618_row.jrc_loss_by_year[year], ref_row.jrc_loss_by_year[year], total)

    # Tiled path (half_open_bounds) over the 3857 tcl store meets the same tolerance.
    tiled_row, _ = _run(conv_cfg, geom, tiled=0.00137)
    assert tiled_row.status == "ok"
    for year in range(2021, 2026):
        _assert_area_close(tiled_row.sbtn_loss_by_year[year], ref_row.sbtn_loss_by_year[year], total)
    for key in ref_row.driver_area_ha:
        _assert_area_close(tiled_row.driver_area_ha[key], ref_row.driver_area_ha[key], total)

    # hydrate_window over the 3857 store writes a 4326 window on lattice pixel centres equal to reference.
    tcl_path = _write_store(tmp_path / "hydrate_src" / "tcl.zarr", tcl_3857)
    hydrate_cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "hydrate_src"),
            uris={"tcl_year": str(tcl_path)},
            cache_dir=str(tmp_path / "hydrate_cache"),
        )
    )
    window_path = hydrate.hydrate_window(hydrate_cfg, "tcl_zarr", geom)
    out = xr.open_zarr(str(window_path), consolidated=False)
    out_crs = gridcells.declared_crs(out)
    assert out_crs is not None and gridcells.is_epsg4326(out_crs)
    col_pos = (out.x.values + 180.0) / _PITCH - 0.5
    row_pos = (90.0 - out.y.values) / _PITCH - 0.5
    assert np.allclose(col_pos, np.round(col_pos), atol=1e-5)
    assert np.allclose(row_pos, np.round(row_pos), atol=1e-5)
    ref_window = engine._clip(ref_opened["tcl_zarr"], geom)
    common_y = ref_window.y.values[5:-5]
    common_x = ref_window.x.values[5:-5]
    np.testing.assert_array_equal(
        out.band_data.sel(y=common_y, x=common_x).values,
        ref_window.band_data.sel(y=common_y, x=common_x).values,
    )


def test_t2_point_aoi_degenerate_branch_over_3857_tcl(tmp_path):
    base = _plain_datasets()
    tcl_3857 = _reprojected(base["tcl_zarr"], "EPSG:3857")
    cfg, _ = _build_cfg(tmp_path / "point", overrides={"tcl_zarr": tcl_3857})
    opened = datasets_mod.open_datasets(cfg)
    x, y = _lattice_region()
    row_idx, col_idx = 24, 24
    point = Point(float(x[col_idx]), float(y[row_idx]))
    ref_code = float(base["tcl_zarr"].band_data.values[row_idx, col_idx])
    clipped = engine._clip(opened["tcl_zarr"], point)
    assert float(clipped.band_data.values.ravel()[0]) == ref_code


def test_t3_unreadable_crs_wkt_refused_at_open(tmp_path):
    base = _plain_datasets()
    bad = base["tcl_zarr"].copy()
    bad["spatial_ref"] = xr.Variable(
        (), 0, attrs={"crs_wkt": "not a valid CRS", "spatial_ref": "not a valid CRS"}
    )
    cfg, _ = _build_cfg(tmp_path / "badwkt", overrides={"tcl_zarr": bad})
    with pytest.raises(gridcells.SourceCrsRefused) as excinfo:
        datasets_mod.open_datasets(cfg)
    exc = excinfo.value
    assert exc.reason == "unreadable"
    assert exc.dataset == "tcl_zarr"


def test_t3_unbuildable_transformer_refused_at_open_and_in_to_epsg4326(tmp_path, monkeypatch):
    base = _plain_datasets()
    tcl_3857 = _reprojected(base["tcl_zarr"], "EPSG:3857")
    cfg, _ = _build_cfg(tmp_path / "forced", overrides={"tcl_zarr": tcl_3857})

    def _boom(*args, **kwargs):
        raise RuntimeError("forced transformer failure")

    monkeypatch.setattr(pyproj.Transformer, "from_crs", staticmethod(_boom))
    with pytest.raises(gridcells.SourceCrsRefused) as excinfo:
        datasets_mod.open_datasets(cfg)
    assert excinfo.value.reason == "unreadable"
    assert excinfo.value.dataset == "tcl_zarr"

    like = gridcells.lattice_grid_for_bounds(*_geom().bounds)
    with pytest.raises(gridcells.SourceCrsRefused) as direct:
        gridcells.to_epsg4326(tcl_3857, like)
    assert direct.value.reason == "unreadable"


@pytest.mark.parametrize("ds_key", ["pixel_area_zarr", "sbtn_area_zarr"])
def test_t4_area_plane_in_other_crs_refused(tmp_path, ds_key):
    base = _plain_datasets()
    area_3857 = _reprojected(base[ds_key], "EPSG:3857")
    cfg, _ = _build_cfg(tmp_path / ds_key, overrides={ds_key: area_3857})
    with pytest.raises(gridcells.SourceCrsRefused) as excinfo:
        datasets_mod.open_datasets(cfg)
    exc = excinfo.value
    assert exc.reason == "area"
    assert exc.dataset == ds_key
    assert "EPSG:4326" in str(exc)


def test_t5_no_crs_and_4326_declarations_keep_values(tmp_path, monkeypatch):
    base = _plain_datasets()
    plain = base["tcl_zarr"]
    attrless = plain.copy()
    attrless["spatial_ref"] = xr.Variable((), 0)

    for name, ds in (("none", plain), ("attrless", attrless)):
        cfg, _ = _build_cfg(tmp_path / name, overrides={"tcl_zarr": ds})
        opened = datasets_mod.open_datasets(cfg)["tcl_zarr"]
        crs = gridcells.declared_crs(opened)
        assert crs is not None and gridcells.is_epsg4326(crs)

    coord_4326 = _crs_dataset(plain, "EPSG:4326")
    var_4326 = _spatial_ref_var_dataset(plain, "EPSG:4326")

    def _boom(*args, **kwargs):
        raise AssertionError("4326 declarations must not be resampled")

    monkeypatch.setattr(gridcells, "to_epsg4326", _boom)
    for name, ds in (("coord4326", coord_4326), ("var4326", var_4326)):
        cfg, _ = _build_cfg(tmp_path / name, overrides={"tcl_zarr": ds})
        opened = datasets_mod.open_datasets(cfg)["tcl_zarr"]
        crs = gridcells.declared_crs(opened)
        assert crs is not None and gridcells.is_epsg4326(crs)
        np.testing.assert_array_equal(opened.band_data.values, plain.band_data.values)
        clipped = engine._clip(opened, _geom())
        assert clipped.band_data.size > 0


def test_t6_all_six_openers_keep_coded_and_refuse_area(tmp_path, monkeypatch):
    base = _plain_datasets()
    geom = _geom()
    tcl_3857 = _reprojected(base["tcl_zarr"], "EPSG:3857")
    area_3857 = _reprojected(base["sbtn_area_zarr"], "EPSG:3857")

    # 1. open_datasets keeps 3857 for a coded plane.
    cfg, paths = _build_cfg(tmp_path / "open_main", overrides={"tcl_zarr": tcl_3857})
    opened = datasets_mod.open_datasets(cfg)
    crs = gridcells.declared_crs(opened["tcl_zarr"])
    assert crs is not None and not gridcells.is_epsg4326(crs)
    assert CRS.from_user_input(crs).to_epsg() == 3857

    # 2. open_ef_datasets keeps 3857 for a coded ef plane.
    ef_root = tmp_path / "open_ef"
    ef_path = _write_store(ef_root / "filtered.zarr", tcl_3857)
    ef_uris = {k: str(ef_path) for k in ("filtered_tcl_year", "emis_co2", "emis_ch4", "emis_n2o")}
    ef_cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(ef_root), uris=ef_uris, cache_dir=str(tmp_path / "open_ef_cache")
        )
    )
    ef_opened = datasets_mod.open_ef_datasets(ef_cfg)
    ef_crs = gridcells.declared_crs(ef_opened["filtered_tcl_zarr"])
    assert ef_crs is not None and CRS.from_user_input(ef_crs).to_epsg() == 3857

    # 3. read_layer_window source path converts a 3857 coded plane.
    cfg_src, _ = _build_cfg(tmp_path / "rw_src", overrides={"tcl_zarr": tcl_3857})
    got_src = datasets_mod.read_layer_window(cfg_src, "tcl_zarr", geom, allow_source=True)
    assert gridcells.is_epsg4326(gridcells.declared_crs(got_src))

    # 3b. read_layer_window cache path converts a 3857 coded local store.
    cached = _write_store(tmp_path / "cached" / "tcl.zarr", tcl_3857)
    with monkeypatch.context() as m:
        m.setattr(hydrate, "resolve_current_leased", lambda cfg, ds_key, g: (cached, None))
        got_cache = datasets_mod.read_layer_window(cfg_src, "tcl_zarr", geom)
        assert gridcells.is_epsg4326(gridcells.declared_crs(got_cache))

    # 4/5. hydrate_window and rehydrate_window write a 4326 window from a 3857 coded store.
    h_root = tmp_path / "hydrate_ops"
    h_path = _write_store(h_root / "tcl3857.zarr", tcl_3857)
    h_cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(h_root), uris={"tcl_year": str(h_path)}, cache_dir=str(tmp_path / "hydrate_ops_cache")
        )
    )
    for fn, cache_name in ((hydrate.hydrate_window, "cache_h"), (hydrate.rehydrate_window, "cache_r")):
        op_cfg = AppConfig(
            datasets=DatasetConfig(
                root=str(h_root),
                uris={"tcl_year": str(h_path)},
                cache_dir=str(tmp_path / cache_name),
            )
        )
        out_path = fn(op_cfg, "tcl_zarr", geom)
        out = xr.open_zarr(str(out_path), consolidated=False)
        assert gridcells.is_epsg4326(gridcells.declared_crs(out))

    # Area planes refuse in every opener that opens that dataset key.
    cfg_area, area_paths = _build_cfg(tmp_path / "area_main", overrides={"sbtn_area_zarr": area_3857})
    with pytest.raises(gridcells.SourceCrsRefused) as e:
        datasets_mod.open_datasets(cfg_area)
    assert e.value.reason == "area"

    area_ef_cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(tmp_path / "area_ef"),
            uris={"area": str(area_paths["sbtn_area_zarr"])},
            cache_dir=str(tmp_path / "area_ef_cache"),
        )
    )
    with monkeypatch.context() as m:
        m.setattr(datasets_mod, "_EF_DATASET_KEYS", {"area": "sbtn_area_zarr"})
        with pytest.raises(gridcells.SourceCrsRefused) as e:
            datasets_mod.open_ef_datasets(area_ef_cfg)
        assert e.value.reason == "area"

    with pytest.raises(gridcells.SourceCrsRefused) as e:
        datasets_mod.read_layer_window(cfg_area, "sbtn_area_zarr", geom, allow_source=True)
    assert e.value.reason == "area"

    area_cached = _write_store(tmp_path / "area_cached" / "sbtn.zarr", area_3857)
    with monkeypatch.context() as m:
        m.setattr(hydrate, "resolve_current_leased", lambda cfg, ds_key, g: (area_cached, None))
        with pytest.raises(gridcells.SourceCrsRefused) as e:
            datasets_mod.read_layer_window(cfg_area, "sbtn_area_zarr", geom)
        assert e.value.reason == "area"

    h_area_cfg = AppConfig(
        datasets=DatasetConfig(
            root=str(h_root),
            uris={"sbtn_area": str(area_paths["sbtn_area_zarr"])},
            cache_dir=str(tmp_path / "h_area_cache"),
        )
    )
    for fn in (hydrate.hydrate_window, hydrate.rehydrate_window):
        with pytest.raises(gridcells.SourceCrsRefused) as e:
            fn(h_area_cfg, "sbtn_area_zarr", geom)
        assert e.value.reason == "area"


def test_t7_is_epsg4326_and_prepare_plane_equivalents():
    assert gridcells.is_epsg4326("EPSG:4326") is True
    assert gridcells.is_epsg4326("OGC:CRS84") is True
    wkt_4326 = CRS.from_epsg(4326).to_wkt()
    assert gridcells.is_epsg4326(wkt_4326) is True
    assert gridcells.is_epsg4326("EPSG:3857") is False
    assert gridcells.is_epsg4326("EPSG:4269") is False

    da = xr.DataArray(
        np.array([[1.0, 2.0], [3.0, 4.0]], dtype=float),
        dims=("y", "x"),
        coords={"y": [1.5, 0.5], "x": [0.5, 1.5]},
        name="band_data",
    )
    crs84 = da.rio.write_crs("OGC:CRS84", inplace=False)
    plane = gridcells._prepare_plane(crs84)
    assert plane.arr.shape == (2, 2)

    x = np.arange(20, dtype=float) * 0.001 - 74.0
    y = (np.arange(20, dtype=float) * 0.001 + 4.0)[::-1]
    data = np.arange(400, dtype=np.float32).reshape(20, 20)
    ref = xr.DataArray(
        data, dims=("y", "x"), coords={"y": y, "x": x}, name="band_data"
    ).rio.write_crs("EPSG:4326", inplace=False)
    nad83 = xr.DataArray(
        data, dims=("y", "x"), coords={"y": y, "x": x}, name="band_data"
    ).rio.write_crs("EPSG:4269", inplace=False)
    converted = gridcells._prepare_plane(nad83, like=ref)
    assert converted.arr.shape == (20, 20)
    assert np.isfinite(converted.arr).all()


def test_t9_source_text_contract():
    root = Path(__file__).resolve().parents[2]
    datasets_text = (root / "app/core/datasets.py").read_text(encoding="utf-8")
    hydrate_text = (root / "app/core/hydrate.py").read_text(encoding="utf-8")
    assert datasets_text.count('write_crs("EPSG:4326"') + hydrate_text.count('write_crs("EPSG:4326"') == 1
    for rel in ("app/core/gridcells.py", "app/core/engine.py"):
        text = (root / rel).read_text(encoding="utf-8")
        assert re.search(r"except Exception[^\n]*:\s*(?:#[^\n]*)?\n\s*pass\b", text) is None
    from tests.source_scan import grep_tree

    pattern = "Resampling" + "." + "nearest"
    hits = grep_tree(pattern, ["app"])
    assert {hit.split(":", 1)[0] for hit in hits} == {"app/core/gridcells.py"}
