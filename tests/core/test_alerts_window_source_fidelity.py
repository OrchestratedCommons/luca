# SPDX-License-Identifier: Apache-2.0
"""The alerts window ends at the data coverage date; `stamp_source` says where that end came from.

The coverage chain (manifest override, store attrs, cached publisher date) supplies the default end.
With no tier at all the open window ends at the run date. `stamp_source` is the one caption rule: only
an end the coverage chain supplied (every stored row an open run) is "latest available data".
"""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pytest
import xarray as xr

from app.config import AnalysisConfig, AppConfig, DatasetConfig, resolve_alerts_window
from app.core.datasets import ALERTS_EPOCH, read_dataset_meta
from app.results.alerts_dates import iso_from_alert_day_number
from app.results.window import stamp_source, validate_custom_window

pytestmark = pytest.mark.register

OLD_MAX_DAY = 4199           # 2026-06-30: the older local copy's declared maximum
NEW_MAX_DAY = 4306           # 2026-10-15: a newer publication's declared coverage date


def _write_tcl(path, max_tcl_code: int = 24, *, attr_shape: str = "scalar") -> None:
    band = xr.DataArray(np.array([[1, max_tcl_code]], dtype="float32"), dims=("y", "x"))
    if attr_shape == "scalar":
        band.attrs["STATISTICS_MAXIMUM"] = max_tcl_code
    elif attr_shape == "list":
        band.attrs["STATISTICS_MAXIMUM"] = [max_tcl_code]
    elif attr_shape == "none":
        pass
    elif attr_shape != "table":
        raise AssertionError(f"unknown attr_shape {attr_shape!r}")
    ds = xr.Dataset({"band_data": band})
    if attr_shape == "table":
        ds.attrs["STATISTICS_MAXIMUM"] = {"band_data": max_tcl_code}
    ds.to_zarr(str(path), mode="w")


def _write_int_dist(path, max_alert_day: int, *, attr_shape: str = "scalar") -> None:
    """An int_dist store declaring its content coverage date in any publication shape."""
    alert = xr.DataArray(np.array([[10, max_alert_day]], dtype="int32"), dims=("y", "x"))
    if attr_shape == "scalar":
        alert.attrs["STATISTICS_MAXIMUM"] = max_alert_day
    elif attr_shape == "list":
        alert.attrs["STATISTICS_MAXIMUM"] = [max_alert_day]
    elif attr_shape not in ("table", "none"):
        raise AssertionError(f"unknown attr_shape {attr_shape!r}")
    ds = xr.Dataset({"alert_date": alert,
                     "confidence": (("y", "x"), np.array([[3, 4]], dtype="int8"))})
    if attr_shape == "table":
        ds.attrs["STATISTICS_MAXIMUM"] = {"alert_date": max_alert_day}
    ds.to_zarr(str(path), mode="w")


def _open(path):
    return xr.open_zarr(str(path), consolidated=False)


def _no_scan(monkeypatch):
    def _boom(*_a, **_k):
        raise AssertionError("the alerts window path scanned an array — the startup scan is banned")
    monkeypatch.setattr(xr.DataArray, "compute", _boom, raising=False)


def test_declared_floor_is_read_in_every_shape_a_publication_can_carry_it(tmp_path, monkeypatch):
    _no_scan(monkeypatch)
    for shape in ("scalar", "list", "table"):
        _write_tcl(tmp_path / f"tcl-{shape}.zarr", max_tcl_code=24, attr_shape=shape)
        meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / f"tcl-{shape}.zarr")})
        assert meta["derived_floor"] == "2025-01-01"


def test_int_dist_declared_maximum_is_the_coverage_date(tmp_path, monkeypatch):
    _no_scan(monkeypatch)
    _write_tcl(tmp_path / "tcl.zarr")
    _write_int_dist(tmp_path / "int.zarr", NEW_MAX_DAY)
    meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                              "int_dist_zarr": _open(tmp_path / "int.zarr")})
    assert meta == {"derived_floor": "2025-01-01", "derived_stamp": "2026-10-15"}

    w = resolve_alerts_window(AnalysisConfig(), meta["derived_floor"], meta["derived_stamp"])
    assert (w["end_date"], w["end_mode"], w["end_source"]) == ("2026-10-15", "open", "declared")


def test_int_dist_declared_maximum_is_read_in_every_publication_shape(tmp_path, monkeypatch):
    """A one-element per-band list and a group-level per-variable table declare the same coverage date."""
    _no_scan(monkeypatch)
    _write_tcl(tmp_path / "tcl.zarr")
    for shape in ("scalar", "list", "table"):
        _write_int_dist(tmp_path / f"int-{shape}.zarr", NEW_MAX_DAY, attr_shape=shape)
        meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                                  "int_dist_zarr": _open(tmp_path / f"int-{shape}.zarr")})
        assert meta["derived_stamp"] == "2026-10-15"


def test_a_multi_band_list_is_not_a_declared_maximum(tmp_path, monkeypatch):
    """A per-band list with more than one value is not a single maximum: fall through, never pick a band."""
    _no_scan(monkeypatch)
    _write_tcl(tmp_path / "tcl.zarr")
    _write_int_dist(tmp_path / "int.zarr", NEW_MAX_DAY)
    ds = _open(tmp_path / "int.zarr")
    ds.alert_date.attrs["STATISTICS_MAXIMUM"] = [11, 22]
    with pytest.warns(RuntimeWarning, match="max_alert_day"):
        meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / "tcl.zarr"), "int_dist_zarr": ds})
    assert meta["derived_stamp"] is None


def test_manifest_override_still_wins_over_a_declared_attribute(tmp_path, monkeypatch):
    _no_scan(monkeypatch)
    _write_tcl(tmp_path / "tcl.zarr", max_tcl_code=20)
    _write_int_dist(tmp_path / "int.zarr", OLD_MAX_DAY)
    cfg = AppConfig(datasets=DatasetConfig(root=str(tmp_path), uris={},
                                           declared_constants={"max_tcl_code": 25,
                                                               "max_alert_day": NEW_MAX_DAY}))
    meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                              "int_dist_zarr": _open(tmp_path / "int.zarr")}, cfg=cfg)
    assert meta == {"derived_floor": "2026-01-01", "derived_stamp": "2026-10-15"}


def test_a_missing_declaration_warns_and_falls_through_to_the_run_date(tmp_path):
    _write_tcl(tmp_path / "tcl.zarr", attr_shape="none")
    with pytest.warns(RuntimeWarning) as rec:
        meta = read_dataset_meta({"tcl_zarr": _open(tmp_path / "tcl.zarr")})
    msg = " ".join(str(w.message) for w in rec)
    assert "max_tcl_code" in msg and "max_alert_day" in msg
    assert meta == {"derived_floor": None, "derived_stamp": None}

    w = resolve_alerts_window(AnalysisConfig(), None, None, today="2026-12-07")
    assert (w["end_date"], w["end_mode"]) == ("2026-12-07", "open_run_date")


def test_an_explicit_configured_end_date_is_custom_even_when_equal_to_coverage():
    w = resolve_alerts_window(AnalysisConfig(alerts_end_date="2026-10-15"),
                              derived_stamp="2026-10-15")
    assert (w["end_date"], w["end_mode"], w["end_source"]) == ("2026-10-15", "custom", "custom")


def test_the_custom_range_bound_is_the_same_end_the_window_resolved():
    end = "2026-10-15"
    s, e = validate_custom_window("2026-01-01", end, "2026-01-01", end)
    assert e.isoformat() == end
    next_day = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
    from fastapi import HTTPException
    with pytest.raises(HTTPException):
        validate_custom_window("2026-01-01", next_day, "2026-01-01", end)


def test_alert_day_number_maps_back_to_the_same_end_date():
    assert iso_from_alert_day_number(NEW_MAX_DAY) == "2026-10-15"
    assert (ALERTS_EPOCH + timedelta(days=NEW_MAX_DAY)).isoformat() == "2026-10-15"


def _cfg(*, end_date: str = "auto") -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/srv/luc/data", uris={}),
        analysis=AnalysisConfig(alerts_end_date=end_date),
    )


def test_stamp_source_declared_only_for_a_current_open_run():
    assert stamp_source("alerts_stored", _cfg()) == "declared"


def test_stamp_source_config_for_day_bins_only():
    """Day bins end at the last counted alert day, not the coverage date: never 'latest available data'."""
    assert stamp_source("day_bins", _cfg()) == "config"


def test_stamp_source_config_for_any_non_data_bound():
    assert stamp_source("alerts_results", _cfg()) == "config"
    assert stamp_source("config_default", _cfg()) == "config"


def test_stamp_source_custom_for_an_explicit_end_date():
    assert stamp_source("config_default", _cfg(end_date="2026-05-31")) == "custom"
