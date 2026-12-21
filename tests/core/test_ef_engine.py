# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor engine path on a small synthetic grid (in-memory, no network).

Grid: 40 x 40 pixels of 100 m2, pixel centres at k + 0.5, descending y. The AOI box(10,10,14,14) holds 16 pixels
(0.16 ha): its columns x=10.5 and 11.5 lost in 2025 (code 25), x=12.5 in 2024 (code 24), x=13.5 had no loss.
"""
import math

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from shapely.geometry import box, mapping

import app.core.engine as engine
from app.ingest.reader import Feature
from app.results import queries

N = 40


def _layer(fill=None, *, func=None, origin=0.0, n=N):
    x = np.arange(n, dtype="float64") + 0.5 + origin
    y = (np.arange(n, dtype="float64") + 0.5 + origin)[::-1]
    if func is not None:
        data = np.array([[func(xx, yy) for xx in x] for yy in y], dtype="float64")
    else:
        data = np.full((n, n), fill, dtype="float64")
    ds = xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})
    return ds.rio.write_crs("EPSG:4326", inplace=True)


def _array_layer(data):
    data = np.asarray(data, dtype="float64")
    n = data.shape[0]
    x = np.arange(n, dtype="float64") + 0.5
    y = (np.arange(n, dtype="float64") + 0.5)[::-1]
    ds = xr.Dataset({"band_data": (("y", "x"), data)}, coords={"y": y, "x": x})
    return ds.rio.write_crs("EPSG:4326", inplace=True)


def _loss(xx, yy):
    return 25.0 if xx < 12 else (24.0 if xx < 13 else 0.0)


def _feature(geom=None, loc=1):
    return Feature(location_id=loc, name=f"loc{loc}", geometry=mapping(geom or box(10, 10, 14, 14)))


def _sets(*, ch4=None, loss=None):
    main = {"pixel_area_zarr": _layer(100.0), "sbtn_area_zarr": None}
    ef = {
        "filtered_tcl_zarr": loss if loss is not None else _layer(func=_loss),
        "emis_co2_zarr": _layer(50.0),
        "emis_ch4_zarr": ch4 if ch4 is not None else _layer(2.0),
        "emis_n2o_zarr": _layer(1.0),
    }
    return main, ef


def _bins(rows):
    return {(b.gas, b.loss_year): b.mgco2e for b in rows}


@pytest.mark.parametrize("tile", [None, 2.0])
def test_per_gas_per_loss_year_emissions_and_all_pixel_area(tile):
    main, ef = _sets()
    rows, bins = engine.process_features_ef([_feature()], main, ef, None, tile)
    assert rows[0].status == "ok" and rows[0].error is None
    # all 16 AOI pixels count in the area, including the 4 that never lost: 16 x 100 m2 = 0.16 ha
    assert rows[0].total_area_ha == pytest.approx(0.16)
    assert rows[0].outside_tcl_coverage is False
    got = _bins(bins)
    # co2 50 Mg/ha: 8 px lost in 2025 -> 50 x 800 m2 / 1e4 = 4.0 ; 4 px in 2024 -> 2.0 ; no row for the unlost pixels
    assert got[("co2", 2025)] == pytest.approx(4.0)
    assert got[("co2", 2024)] == pytest.approx(2.0)
    assert got[("ch4", 2025)] == pytest.approx(0.16) and got[("ch4", 2024)] == pytest.approx(0.08)
    assert got[("n2o", 2025)] == pytest.approx(0.08)
    assert all(year in (2024, 2025) for _, year in got)


def test_tiled_equals_untiled():
    main, ef = _sets()
    a_rows, a_bins = engine.process_features_ef([_feature()], main, ef, None)
    b_rows, b_bins = engine.process_features_ef([_feature()], main, ef, None, 2.0)
    assert a_rows[0].total_area_ha == pytest.approx(b_rows[0].total_area_ha)
    assert _bins(a_bins) == pytest.approx(_bins(b_bins))


def test_a_missing_emissions_layer_contributes_zero():
    far = _layer(7.0, origin=500.0)                 # a sparse layer whose grid does not reach this AOI
    main, ef = _sets(ch4=far)
    rows, bins = engine.process_features_ef([_feature()], main, ef, None)
    assert rows[0].status == "ok"
    got = _bins(bins)
    assert not [k for k in got if k[0] == "ch4"]
    assert got[("co2", 2025)] == pytest.approx(4.0)


@pytest.mark.parametrize("tile", [None, 2.0])
def test_a_too_small_aoi_is_a_per_location_plot_too_small_error_row(tile):
    main, ef = _sets()
    tiny = box(10.1, 10.1, 10.2, 10.2)               # holds no pixel centre
    ok = _feature(loc=2)
    rows, bins = engine.process_features_ef([_feature(tiny, loc=1), ok], main, ef, None, tile)
    assert [r.status for r in rows] == ["error", "ok"]       # the run went on to the next location
    assert queries.classify_error_code(rows[0].error) == "GEOMETRY_TOO_SMALL"
    assert {b.location_id for b in bins} == {2}


@pytest.mark.parametrize("tile", [None, 2.0])
def test_a_plot_outside_the_layer_extent_is_no_coverage_not_too_small(tile):
    """A plot wholly outside the pixel-area grid has no coverage: 2002, not the 1013 too-small error."""
    main, ef = _sets()
    rows, bins = engine.process_features_ef([_feature(box(-5, -5, -1, -1))], main, ef, None, tile)
    assert rows[0].status == "error"
    assert queries.classify_error_code(rows[0].error) == "DATASETS_UNAVAILABLE"
    assert bins == []


@pytest.mark.parametrize("tile", [None, 2.0])
def test_a_plot_with_no_loss_layer_data_is_error_2003_with_no_factor(tile):
    main, ef = _sets(loss=_layer(25.0, origin=500.0))     # a layer whose grid does not reach this plot
    rows, bins = engine.process_features_ef([_feature()], main, ef, None, tile)
    assert rows[0].status == "error"
    assert queries.classify_error_code(rows[0].error) == "EF_LOSS_LAYER_MISSING"
    assert rows[0].target_year_sums == {} and bins == []


def test_all_zero_loss_location_is_ok_with_factor_zero_and_no_bins():
    main, ef = _sets(loss=_layer(0.0))
    rows, bins = engine.process_features_ef([_feature()], main, ef, None)
    assert rows[0].status == "ok" and rows[0].outside_tcl_coverage is False and bins == []
    assert {value for years in rows[0].target_year_sums.values() for value in years.values()} == {0.0}


def test_a_post2020_only_run_opens_and_clips_no_ef_dataset(monkeypatch):
    """The ef layers are not part of the main dataset set: `_clip_all` over it never sees them, and the opener the
    post2020/alerts run uses does not name them."""
    from app.core import datasets

    assert not set(datasets._EF_DATASET_KEYS) & set(datasets._DATASET_KEYS)
    assert not set(datasets._EF_DATASET_KEYS.values()) & set(datasets._DATASET_KEYS.values())
    clipped = []
    real = engine._clip
    monkeypatch.setattr(engine, "_clip", lambda ds, geom, **kw: clipped.append(ds) or real(ds, geom, **kw))
    main = {k: _layer(1.0) for k in datasets._DATASET_KEYS.values() if k != "int_dist_zarr"}
    engine._clip_all(main, box(10, 10, 14, 14))
    assert len(clipped) == len(main)
    _, ef = _sets()
    assert not any(ds is v for ds in clipped for v in ef.values())


def test_open_ef_datasets_refuses_an_unconfigured_key_by_name():
    from app.config import AppConfig, DatasetConfig
    from app.core import datasets

    cfg = AppConfig(datasets=DatasetConfig(uris={"pixel_area": "{root}/p.zarr"}))
    with pytest.raises(datasets.DatasetsMissing) as err:
        datasets.open_ef_datasets(cfg)
    assert err.value.dataset == "filtered_tcl_year"


def test_open_datasets_for_a_post2020_run_opens_no_ef_store(monkeypatch):
    from app.config import AppConfig, DatasetConfig
    from app.core import datasets, zarr_store

    uris = {k: "{root}/x.zarr" for k in datasets._DATASET_KEYS} | {k: "{root}/e.zarr" for k in datasets._EF_DATASET_KEYS}
    cfg = AppConfig(datasets=DatasetConfig(root="/unused", uris=uris))
    opened = []

    def fake_open(_cfg, cfg_key, **_kw):
        opened.append(cfg_key)
        return _layer(1.0).assign({"alert_date": (("y", "x"), np.zeros((N, N)))})

    monkeypatch.setattr(zarr_store, "open_dataset", fake_open)
    out = datasets.open_datasets(cfg)
    assert sorted(opened) == sorted(datasets._DATASET_KEYS)
    assert not set(out) & set(datasets._EF_DATASET_KEYS.values())
    opened.clear()
    ef = datasets.open_ef_datasets(cfg)
    assert sorted(opened) == sorted(datasets._EF_DATASET_KEYS) and set(ef) == set(datasets._EF_DATASET_KEYS.values())


def _all_nan_loss():
    return _layer(np.nan)


@pytest.mark.parametrize("tile", [None, 2.0])
def test_all_nan_tcl_window_is_error_2003_with_no_factor(tile):
    main, ef = _sets(loss=_all_nan_loss())
    rows, bins = engine.process_features_ef([_feature()], main, ef, None, tile)
    assert rows[0].status == "error"
    assert queries.classify_error_code(rows[0].error) == "EF_LOSS_LAYER_MISSING"
    assert rows[0].target_year_sums == {} and bins == []


def test_tiled_and_whole_geometry_agree_on_a_missing_loss_layer():
    main, ef = _sets(loss=_all_nan_loss())
    whole, _ = engine.process_features_ef([_feature()], main, ef, None)
    tiled, _ = engine.process_features_ef([_feature()], main, ef, None, 2.0)
    assert [r.status for r in (whole[0], tiled[0])] == ["error", "error"]
    assert {queries.classify_error_code(r.error) for r in (whole[0], tiled[0])} == {"EF_LOSS_LAYER_MISSING"}
    assert whole[0].target_year_sums == tiled[0].target_year_sums == {}


def test_a_tiled_plot_is_ok_when_only_one_tile_has_loss_layer_data():
    """The 4-degree plot spans two 2-degree tiles in x; the loss layer is finite only west of 12, so the
    eastern tiles have no data at all. The whole plot has data, so the result is ok, not error 2003."""
    main, ef = _sets(loss=_layer(func=lambda xx, yy: 25.0 if xx < 12 else np.nan))
    rows, bins = engine.process_features_ef([_feature()], main, ef, None, 2.0)
    assert rows[0].status == "ok" and rows[0].error is None
    assert _bins(bins)[("co2", 2025)] == pytest.approx(4.0)


def test_out_of_range_loss_codes_are_ignored_and_old_in_range_years_stored(monkeypatch):
    from app.config_analysis import AnalysisConfig

    ymax = AnalysisConfig().loss_year_max
    cmax = ymax - 2000
    real_bincount = engine.np.bincount

    def bounded_bincount(x, *args, **kwargs):
        # fail before allocating: the histogram must be sized by the loss-year bound, never by the data
        minlength = kwargs.get("minlength", 0)
        assert minlength <= cmax + 1, f"histogram sized {minlength}, above the bound {cmax + 1}"
        assert len(x) == 0 or int(x.max()) < minlength, f"code {int(x.max())} reaches past minlength {minlength}"
        return real_bincount(x, *args, **kwargs)

    monkeypatch.setattr(engine.np, "bincount", bounded_bincount)
    for code in (10 ** 9, cmax + 1):
        main, ef = _sets(loss=_layer(float(code)))
        rows, bins = engine.process_features_ef([_feature()], main, ef, None)
        # the engine records a raised error on the row, so a tripped bound shows as a non-ok status
        assert rows[0].status == "ok" and rows[0].error is None
        assert rows[0].outside_tcl_coverage is False and bins == []
    old = ymax - 30 - 2000
    if old < 1:
        old = 1
    main, ef = _sets(loss=_layer(float(old)))
    _, bins = engine.process_features_ef([_feature()], main, ef, None)
    assert {b.loss_year for b in bins} == {2000 + old}


def test_open_ef_datasets_resolves_every_source_tier(tmp_path, monkeypatch):
    from app.config import AppConfig, DatasetConfig
    from app.core import datasets, sourceconfig, zarr_store
    from app.config_datasets import DatasetSourceLocal

    opened = []
    monkeypatch.setattr(zarr_store, "open_dataset", lambda cfg, key: opened.append(key) or _layer(1.0))
    src = lambda k: DatasetSourceLocal(source_kind="local", location=f"/x/{k}.zarr")
    keys = list(datasets._EF_DATASET_KEYS)
    cfg = AppConfig(datasets=DatasetConfig(
        uris={keys[0]: "{root}/a.zarr"},
        sources={keys[1]: src(keys[1]), keys[2]: src(keys[2])},
        source_store_path=str(tmp_path / "sc.json")))
    # keys[3] only in the persisted store
    monkeypatch.setattr(sourceconfig, "_load_source_store",
                        lambda c: {keys[3]: src(keys[3])})
    out = datasets.open_ef_datasets(cfg)
    assert set(out) == set(datasets._EF_DATASET_KEYS.values()) and opened == keys


def test_open_ef_datasets_absent_key_in_every_tier_is_refused_by_name():
    from app.config import AppConfig, DatasetConfig
    from app.core import datasets

    cfg = AppConfig(datasets=DatasetConfig(uris={}))
    with pytest.raises(datasets.DatasetsMissing) as err:
        datasets.open_ef_datasets(cfg)
    assert err.value.dataset == "filtered_tcl_year"


def test_weighted_per_pixel_sum_shapes_the_factor_seeded():
    """Seed 0 is pinned: on this clip the old bins order rounds to ...084, the exact per-pixel order to ...082."""
    from app.config_analysis import AnalysisConfig
    from app.ingest import ef_inputs
    from app.results import ef_factors

    rng = np.random.default_rng(0)
    count = 8
    area = np.exp(rng.uniform(0, 10, count))
    code = rng.integers(24, 26, count)
    emis = rng.normal(0, 1, count) * np.exp(rng.uniform(0, 35, count))

    area_full = np.zeros((N, N))
    emis_full = np.zeros((N, N))
    loss_full = np.zeros((N, N))
    area_full[26:30, 10:14].flat[:count] = area
    emis_full[26:30, 10:14].flat[:count] = emis
    loss_full[26:30, 10:14].flat[:count] = code
    main = {"pixel_area_zarr": _array_layer(area_full)}
    ef = {"filtered_tcl_zarr": _array_layer(loss_full), "emis_co2_zarr": _array_layer(emis_full)}

    rows, bins = engine.process_features_ef([_feature()], main, ef, None)
    assert rows[0].status == "ok"
    assert set(rows[0].target_year_sums["co2"]) == set(
        ef_inputs.supported_years(AnalysisConfig().loss_year_max))

    k = 2025 - 2000 - code
    w = np.where((code >= 1) & (k >= 0) & (k < 20), 0.0975 - 0.005 * k, 0.0)
    production = math.fsum(area.tolist()) / 1e4          # area ha, yield 1000 kg/ha -> the same Mg
    expected = round(math.fsum((emis * area * w).tolist()) / 1e4 / production, 4)

    stored = {"co2": rows[0].target_year_sums["co2"][2025]}
    assert ef_factors.ef_factors(bins, rows[0].total_area_ha, 1000.0, 2025, stored)["co2"] == expected
    assert ef_factors.ef_factors(bins, rows[0].total_area_ha, 1000.0, 2025)["co2"] != expected


def test_a_cancelling_clip_keeps_the_exact_sum():
    area_full = np.zeros((N, N))
    emis_full = np.zeros((N, N))
    loss_full = np.zeros((N, N))
    values = [1e16, 1.0, -1e16]
    area_full[26, 10:13] = 1.0
    emis_full[26, 10:13] = values
    loss_full[26, 10:13] = 25.0
    main = {"pixel_area_zarr": _array_layer(area_full)}
    ef = {"filtered_tcl_zarr": _array_layer(loss_full), "emis_co2_zarr": _array_layer(emis_full)}

    rows, _ = engine.process_features_ef([_feature()], main, ef, None)
    expected = math.fsum([value * 0.0975 for value in values]) / 1e4
    assert expected == 0.0975 / 1e4
    assert rows[0].target_year_sums["co2"][2025] == expected
