# SPDX-License-Identifier: Apache-2.0

"""Native display conversion of declared-CRS sources, with CRS-named refusals."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import rioxarray  # noqa: F401
import xarray as xr
from rasterio.crs import CRS

from app import tier_contract as tc
from app.config import AppConfig, DatasetConfig, OutputConfig, VizConfig
from app.core import gridcells, hydrate, vizgrid, vizgrid_native

PITCH = tc.LATTICE_PITCH_DEG
TCL_KEY = "tcl_zarr"
ALERTS_KEY = "int_dist_zarr"
_RES = 11.132


def _cfg(tmp_path: Path, name: str = "run") -> AppConfig:
    root = tmp_path / name
    return AppConfig(
        datasets=DatasetConfig(
            root=str(root / "src"),
            uris={
                "tcl_year": "tcl.zarr",
                "int_dist": "alerts.zarr",
                "sbtn_area": "sbtn.zarr",
                "jrc_area": "jrc.zarr",
            },
            cache_dir=str(root / "cache"),
        ),
        output=OutputConfig(duckdb_path=str(root / "results.duckdb")),
        viz=VizConfig(),
    )


def _region(n: int = 64):
    col0 = int(round((-74.0 + 180.0) / PITCH))
    row0 = int(round((90.0 - 4.2) / PITCH))
    x = -180.0 + (np.arange(col0, col0 + n, dtype=float) + 0.5) * PITCH
    y = 90.0 - (np.arange(row0, row0 + n, dtype=float) + 0.5) * PITCH
    return row0, col0, x, y


def _tcl_source(n: int = 64) -> xr.Dataset:
    _row0, _col0, x, y = _region(n)
    values = np.zeros((n, n), dtype=np.float32)
    for r in range(n):
        for c in range(n):
            band = (r // 8) % 3
            values[r, c] = 21.0 if band == 1 else (22.0 if band == 2 else 0.0)
    return xr.Dataset({"band_data": (("y", "x"), values)}, coords={"y": y, "x": x})


def _alerts_source(n: int = 64) -> xr.Dataset:
    _row0, _col0, x, y = _region(n)
    alert_date = np.zeros((n, n), dtype=np.int32)
    confidence = np.zeros((n, n), dtype=np.float32)
    for r in range(n):
        for c in range(n):
            rband = (r // 8) % 3
            cband = (c // 8) % 3
            alert_date[r, c] = 100 + cband * 20
            confidence[r, c] = float((3, 4, 0)[rband])
    return xr.Dataset(
        {
            "alert_date": (("y", "x"), alert_date),
            "confidence": (("y", "x"), confidence),
        },
        coords={"y": y, "x": x},
    )


def _band_source(n: int = 64, value: float = 1.0) -> xr.Dataset:
    _row0, _col0, x, y = _region(n)
    return xr.Dataset(
        {"band_data": (("y", "x"), np.full((n, n), value, dtype=np.float32))},
        coords={"y": y, "x": x},
    )


def _reprojected(ds: xr.Dataset, crs: str, *, data_var_form: bool = False) -> xr.Dataset:
    src = ds.rio.write_crs("EPSG:4326", inplace=False)
    out = src.rio.reproject(crs, resolution=_RES)
    plain = xr.Dataset(
        {name: out[name] for name in ds.data_vars},
        coords={"y": out.y, "x": out.x},
    )
    if data_var_form:
        wkt = CRS.from_user_input(crs).to_wkt()
        plain["spatial_ref"] = xr.Variable((), 0, attrs={"crs_wkt": wkt, "spatial_ref": wkt})
        return plain
    return plain.rio.write_crs(crs, inplace=False)


def _inject(monkeypatch: pytest.MonkeyPatch, sources: dict) -> None:
    def _open(cfg, ds_key, *, local_first=False, snapshot_out=None):
        value = sources.get(ds_key)
        if value is None:
            raise FileNotFoundError(ds_key)
        if isinstance(value, Exception):
            raise value
        if snapshot_out is not None:
            snapshot_out.append(None)
        return value

    monkeypatch.setattr(hydrate, "_open_layer_store", _open)


def test_declared_crs_sources_convert_onto_native_lattice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    row0, col0, _x, _y = _region()
    win = tc.NativeWindow(row0, col0, row0 + 64, col0 + 64)

    ref_cfg = _cfg(tmp_path, "reference")
    _inject(
        monkeypatch,
        {TCL_KEY: _tcl_source(), ALERTS_KEY: _alerts_source()},
    )
    ref_tcl_edition = vizgrid.current_edition(ref_cfg, "tcl")
    ref_alerts_edition = vizgrid.current_edition(ref_cfg, "alerts")
    assert vizgrid.ensure_native(ref_cfg, "tcl", ref_tcl_edition, win).outcome == "stored"
    assert vizgrid.ensure_native(ref_cfg, "alerts", ref_alerts_edition, win).outcome == "stored"
    ref_tcl = vizgrid.read_native(ref_cfg, "tcl", ref_tcl_edition, win)
    ref_alerts = vizgrid.read_native(ref_cfg, "alerts", ref_alerts_edition, win)

    conv_cfg = _cfg(tmp_path, "converted")
    _inject(
        monkeypatch,
        {
            TCL_KEY: _reprojected(_tcl_source(), "EPSG:3857"),
            ALERTS_KEY: _reprojected(_alerts_source(), "EPSG:32618", data_var_form=True),
        },
    )
    tcl_edition = vizgrid.current_edition(conv_cfg, "tcl")
    alerts_edition = vizgrid.current_edition(conv_cfg, "alerts")
    assert vizgrid.ensure_native(conv_cfg, "tcl", tcl_edition, win).outcome == "stored"
    assert vizgrid.ensure_native(conv_cfg, "alerts", alerts_edition, win).outcome == "stored"
    tcl = vizgrid.read_native(conv_cfg, "tcl", tcl_edition, win)
    alerts = vizgrid.read_native(conv_cfg, "alerts", alerts_edition, win)

    for got, expected in ((tcl, ref_tcl), (alerts, ref_alerts)):
        np.testing.assert_array_equal(got[5:-5, 5:-5], expected[5:-5, 5:-5])
        assert float((got == expected).mean()) >= 0.99


@pytest.mark.parametrize(
    ("layer", "ds_key", "source"),
    [
        ("sbtn", "sbtn_area_zarr", _band_source),
        ("jrc", "jrc_area_zarr", _band_source),
    ],
)
def test_area_sources_in_other_crs_are_refused(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    layer: str,
    ds_key: str,
    source,
) -> None:
    row0, col0, _x, _y = _region()
    win = tc.NativeWindow(row0, col0, row0 + 64, col0 + 64)
    cfg = _cfg(tmp_path, layer)
    _inject(monkeypatch, {ds_key: _reprojected(source(), "EPSG:3857")})

    def _no_conversion(*args, **kwargs):
        raise AssertionError("an area source must refuse before conversion")

    monkeypatch.setattr(gridcells, "to_epsg4326", _no_conversion)
    edition = vizgrid.current_edition(cfg, layer)
    result = vizgrid.ensure_native(cfg, layer, edition, win)
    assert result.outcome == "source_area_crs"
    assert result.detail["code"] == "SOURCE_AREA_CRS"
    assert result.detail["number"] == 2005
    assert result.detail["dataset"] == ds_key
    assert not vizgrid.store_dir(cfg, layer, edition, 1).exists()


def test_unparseable_crs_declaration_names_dataset_and_crs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    row0, col0, _x, _y = _region()
    win = tc.NativeWindow(row0, col0, row0 + 64, col0 + 64)
    cfg = _cfg(tmp_path, "bad")
    bad = _tcl_source()
    bad["spatial_ref"] = xr.Variable(
        (), 0, attrs={"crs_wkt": "not a valid CRS", "spatial_ref": "not a valid CRS"}
    )
    _inject(monkeypatch, {TCL_KEY: bad})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, win)
    assert result.outcome == "source_crs_unreadable"
    assert result.outcome != "source_off_lattice"
    assert result.detail["code"] == "SOURCE_CRS_UNREADABLE"
    assert result.detail["number"] == 2004
    assert result.detail["dataset"] == "tcl_zarr"
    assert result.detail["declared_crs"]
    assert "not a valid CRS" in result.detail["declared_crs"]
    assert not vizgrid.store_dir(cfg, "tcl", edition, 1).exists()


def test_4326_source_identity_and_off_lattice_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    row0, col0, x, y = _region()
    win = tc.NativeWindow(row0, col0, row0 + 64, col0 + 64)
    source = _tcl_source()
    assert vizgrid_native.lattice_view(source, win) is source
    no_crs = xr.Dataset(
        {"band_data": (("y", "x"), source["band_data"].values)},
        coords={"y": y, "x": x},
    )
    assert vizgrid_native.lattice_view(no_crs, win) is no_crs

    cfg = _cfg(tmp_path, "off")
    ascending = xr.Dataset(
        {"band_data": (("y", "x"), np.zeros((4, 4), dtype=np.float32))},
        coords={"y": np.arange(4.0, 0.0, -1.0), "x": np.arange(4.0)},
    ).rio.write_crs("EPSG:4326", inplace=False)
    _inject(monkeypatch, {TCL_KEY: ascending})
    edition = vizgrid.current_edition(cfg, "tcl")
    result = vizgrid.ensure_native(cfg, "tcl", edition, tc.NativeWindow(100_000, 0, 100_004, 4))
    assert result.outcome == "source_off_lattice"

    ref_cfg = _cfg(tmp_path, "lattice")
    _inject(monkeypatch, {TCL_KEY: source})
    ref_edition = vizgrid.current_edition(ref_cfg, "tcl")
    assert vizgrid.ensure_native(ref_cfg, "tcl", ref_edition, win).outcome == "stored"
    ref_store = vizgrid.store_dir(ref_cfg, "tcl", ref_edition, 1)
    ref_bytes = {
        str(path.relative_to(ref_store)): path.read_bytes()
        for path in sorted(ref_store.rglob("*"))
        if path.is_file() and path.name != "zarr.json"
    }

    baseline_cfg = _cfg(tmp_path, "baseline")
    _inject(monkeypatch, {TCL_KEY: source})
    monkeypatch.setattr(
        vizgrid_native, "lattice_view", lambda ds, _win, *, dataset=None: ds
    )
    baseline_edition = vizgrid.current_edition(baseline_cfg, "tcl")
    assert vizgrid.ensure_native(baseline_cfg, "tcl", baseline_edition, win).outcome == "stored"
    baseline_store = vizgrid.store_dir(baseline_cfg, "tcl", baseline_edition, 1)
    baseline_bytes = {
        str(path.relative_to(baseline_store)): path.read_bytes()
        for path in sorted(baseline_store.rglob("*"))
        if path.is_file() and path.name != "zarr.json"
    }
    assert ref_bytes and ref_bytes == baseline_bytes


def test_cellstate_extent_check_uses_converted_footprint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    row0, col0, _x, _y = _region()
    cfg = _cfg(tmp_path, "extent")
    _inject(monkeypatch, {TCL_KEY: _reprojected(_tcl_source(), "EPSG:3857")})
    outside = tc.NativeWindow(0, 0, 8, 8)
    inside = tc.NativeWindow(row0, col0, row0 + 64, col0 + 64)
    assert vizgrid._source_extent_meets(cfg, "tcl", outside) is False
    assert vizgrid._source_extent_meets(cfg, "tcl", inside) is True


def test_new_outcome_names_are_in_both_public_vocabularies() -> None:
    for name in ("source_crs_unreadable", "source_area_crs"):
        assert name in vizgrid.PASS_FAILURE_OUTCOMES
        assert name in vizgrid.JOB_FAILED_OUTCOMES
    assert set(vizgrid.PASS_FAILURE_OUTCOMES) <= set(vizgrid.JOB_FAILED_OUTCOMES)
