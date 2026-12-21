# SPDX-License-Identifier: Apache-2.0
"""Tests for dataset opening and the declared-constants window in app.core.datasets.

storage_options must be omitted for a local path (zarr-3 raises "storage_options was provided
but unused") and forwarded for a remote fsspec URI (provider auth). The dataset-window tests
check that the date window comes from declared attributes or the manifest, never from an array scan.
"""
import warnings

import numpy as np
import pytest
import xarray as xr

import app.core.datasets as datasets_mod
from app.config import AppConfig, DatasetConfig
from app.core.datasets import _is_remote_uri, open_datasets

pytestmark = pytest.mark.register

_KEYS = ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")


def _make_cfg(root: str, storage_options: dict, declared_constants: dict | None = None) -> AppConfig:
    """Minimal AppConfig whose six dataset uris all point at <root>/test.zarr."""
    if declared_constants is None:
        declared_constants = {}
    ds = DatasetConfig(
        root=root,
        uris={k: "{root}/test.zarr" for k in _KEYS},
        storage_options=storage_options,
        declared_constants=declared_constants,
    )
    return AppConfig(datasets=ds)


def _write_local_zarr(path) -> None:
    """Write a tiny zarr store in the current env's zarr format."""
    ds = xr.Dataset(
        {
            "band_data": (("y", "x"), np.zeros((2, 2), dtype=np.float32)),
            "alert_date": (("y", "x"), np.ones((2, 2), dtype=np.int32)),
        },
        coords={"y": [0.0, 1.0], "x": [0.0, 1.0]},
    )
    ds.to_zarr(str(path), mode="w")


def test_is_remote_uri_discriminates_scheme():
    """Negative-control: the discriminant flags remote schemes, not local paths."""
    assert _is_remote_uri("s3://bucket/x.zarr")
    assert _is_remote_uri("gs://bucket/x.zarr")
    assert _is_remote_uri("https://host/x.zarr")
    assert _is_remote_uri("az://c/x.zarr")
    assert not _is_remote_uri("/mnt/d/datasets/x.zarr")
    assert not _is_remote_uri("./data/current/x.zarr")
    assert not _is_remote_uri("test.zarr")


def test_open_datasets_local_omits_storage_options(tmp_path):
    """A local path gets no storage_options (passing them unconditionally raises TypeError under zarr-3).

    Drives the real open_datasets against a real local zarr store, with no stubbing of the
    production path, so it exercises the exact code the CLI run path uses.
    """
    _write_local_zarr(tmp_path / "test.zarr")
    cfg = _make_cfg(root=str(tmp_path), storage_options={})
    out = open_datasets(cfg)  # must NOT raise TypeError for a local path
    assert set(out) == {
        "pixel_area_zarr", "sbtn_area_zarr", "jrc_area_zarr",
        "int_dist_zarr", "tcl_drivers_zarr", "tcl_zarr",
    }, "open_datasets must return all six dataset keys"
    for name, dset in out.items():
        assert isinstance(dset, xr.Dataset), f"{name} is not an xr.Dataset"


def test_open_datasets_remote_forwards_storage_options(tmp_path, monkeypatch):
    """A remote URI forwards storage_options to the shared store's source store.

    The opener builds a read-through store, so the source is constructed with `FsspecStore.from_url`.
    """
    captured: list[dict] = []

    class _FakeStore:
        pass

    def _fake_from_url(url, storage_options=None, **_kwargs):
        captured.append({"url": url, "storage_options": storage_options})
        return _FakeStore()

    monkeypatch.setattr(datasets_mod.xr, "open_zarr", lambda *a, **k: xr.Dataset(
        {
            "band_data": (("y", "x"), np.zeros((1, 1), dtype=np.float32)),
            "alert_date": (("y", "x"), np.ones((1, 1), dtype=np.int32)),
        },
        coords={"y": [0.0], "x": [0.0]},
    ))
    monkeypatch.setattr("app.core.zarr_store.FsspecStore.from_url", staticmethod(_fake_from_url))
    so = {"profile": "myorg"}
    cfg = _make_cfg(root="s3://bucket/prefix", storage_options=so)
    cfg.datasets.zarr_store.root = str(tmp_path / "zstore")
    open_datasets(cfg)

    assert captured, "the remote source store was never constructed"
    for call in captured:
        assert call["url"].startswith("s3://"), f"unexpected uri {call['url']}"
        # an S3 read also carries its region (config, default us-east-1)
        assert call["storage_options"] == {**so, "client_kwargs": {"region_name": "us-east-1"}}, (
            "storage_options must be forwarded for a remote URI (W4 provider auth)"
        )


def test_open_datasets_local_does_not_forward_storage_options(monkeypatch):
    """Companion discriminant: a local URI must NOT receive storage_options."""
    captured: list[dict] = []

    def _fake_open_zarr(uri, **kwargs):
        captured.append({"uri": uri, **kwargs})
        return xr.Dataset(
            {
                "band_data": (("y", "x"), np.zeros((1, 1), dtype=np.float32)),
                "alert_date": (("y", "x"), np.ones((1, 1), dtype=np.int32)),
            },
            coords={"y": [0.0], "x": [0.0]},
        )

    monkeypatch.setattr(datasets_mod.xr, "open_zarr", _fake_open_zarr)
    cfg = _make_cfg(root="./data/current", storage_options={"profile": "myorg"})
    open_datasets(cfg)

    assert captured, "xr.open_zarr was never called"
    for call in captured:
        assert "://" not in call["uri"], f"expected a local uri, got {call['uri']}"
        assert "storage_options" not in call, (
            "storage_options must be OMITTED for a local path (zarr-3 TypeError guard)"
        )
        assert call["consolidated"] is False


def test_open_datasets_requester_pays_flag_off_refuses_with_named_message(monkeypatch):
    def _deny_open(_uri, **_kwargs):
        raise RuntimeError("AccessDenied: Access Denied")

    monkeypatch.setattr(datasets_mod.xr, "open_zarr", _deny_open)

    cfg = AppConfig(
        datasets=DatasetConfig(
            root="s3://bucket/prefix",
            uris={k: "{root}/test.zarr" for k in _KEYS},
            sources={
                "pixel_area": {
                    "source_kind": "s3",
                    "location": "s3://bucket/pixel_area.zarr",
                    "requester_pays": False,
                }
            },
        )
    )

    with pytest.raises(RuntimeError) as excinfo:
        open_datasets(cfg)

    msg = str(excinfo.value)
    assert "requester_pays" in msg
    assert "pixel_area" in msg
    assert "s3://bucket/pixel_area.zarr" in msg


def _write_int_dist_zarr(path, *, max_alert_day=4199, with_attrs=True, inject_nan=False):
    import numpy as np, xarray as xr
    dtype = "float64" if inject_nan else "int32"
    data = np.array([[10, max_alert_day]], dtype=dtype)
    if inject_nan:
        data = data.astype("float64"); data[0, 0] = np.nan
    alert = xr.DataArray(data, dims=("y", "x"))
    if with_attrs:
        alert.attrs["STATISTICS_MAXIMUM"] = max_alert_day
    ds = xr.Dataset({"alert_date": alert,
                     "confidence": (("y", "x"), np.array([[3, 4]], dtype="int8"))})
    ds.to_zarr(str(path), mode="w")


def _write_tcl_zarr(path, *, max_tcl_code=24, with_attrs=True, inject_nan=False, all_nan=False):
    import numpy as np, xarray as xr
    if all_nan:
        data = np.array([[np.nan, np.nan]], dtype="float64")
    else:
        data = np.array([[1, max_tcl_code]], dtype="float64" if inject_nan else "float32")
        if inject_nan:
            data[0, 0] = np.nan
    band = xr.DataArray(data, dims=("y", "x"))
    if with_attrs:
        band.attrs["STATISTICS_MAXIMUM"] = max_tcl_code
    xr.Dataset({"band_data": band}).to_zarr(str(path), mode="w")


def _open(path):
    import xarray as xr
    return xr.open_zarr(str(path), consolidated=False)


# The declared-attrs path resolves with no array compute.
def test_read_dataset_meta_no_compute_on_declared_path(tmp_path, monkeypatch):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    def _boom(*a, **k):
        raise AssertionError("startup scan ran — .compute() called")
    monkeypatch.setattr(xr.DataArray, "compute", _boom, raising=False)
    meta = read_dataset_meta(datasets)  # UNCLAMPED layer
    assert meta == {"derived_floor": "2025-01-01", "derived_stamp": "2026-06-30"}


# Negative control: the compute stub does fire when something scans the array.
def test_read_dataset_meta_no_compute_on_declared_path_negative_control(tmp_path, monkeypatch):
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    ds = _open(tmp_path / "tcl.zarr")
    def _boom(*a, **k):
        raise AssertionError("compute called")
    monkeypatch.setattr(xr.DataArray, "compute", _boom, raising=False)
    def _scan(d):
        return d.band_data.max().compute()
    with pytest.raises(AssertionError, match="compute called"):
        _scan(ds)


# NaN in the array cannot produce a stale window: the declared attrs drive it.
def test_declared_attrs_drive_window_regardless_of_array(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24, inject_nan=True)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199, inject_nan=True)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    meta = read_dataset_meta(datasets)
    assert meta["derived_floor"] == "2025-01-01"   # from DECLARED attr, not scan
    assert meta["derived_stamp"] == "2026-06-30"   # the declared alerts coverage date


def test_all_nan_array_still_uses_declared_attrs(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24, all_nan=True)   # attrs still 24
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    meta = read_dataset_meta(datasets)
    assert meta["derived_floor"] == "2025-01-01"   # declared attr wins; NOT stale None
    assert meta["derived_stamp"] == "2026-06-30"


# Missing attrs fail soft but loudly (a warning, window None).
def test_warns_loudly_when_constants_missing(tmp_path, recwarn):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", with_attrs=False)
    _write_int_dist_zarr(tmp_path / "int.zarr", with_attrs=False)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    meta = read_dataset_meta(datasets)
    assert meta == {"derived_floor": None, "derived_stamp": None}
    msgs = " ".join(str(w.message) for w in recwarn.list)
    assert "max_tcl_code" in msgs and "max_alert_day" in msgs


# Negative control: no warning when the attrs are present.
def test_warns_loudly_when_constants_missing_negative_control(tmp_path):
    from app.core.datasets import read_dataset_meta
    import warnings
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    with warnings.catch_warnings(record=True) as w:
        warnings.simplefilter("always")
        meta = read_dataset_meta(datasets)
        assert len([x for x in w if issubclass(x.category, RuntimeWarning)]) == 0
    assert meta == {"derived_floor": "2025-01-01", "derived_stamp": "2026-06-30"}


# The manifest (second tier) supplies the constants when attrs are missing.
def test_manifest_tier_override(tmp_path):
    from app.core.datasets import read_dataset_meta
    import warnings
    _write_tcl_zarr(tmp_path / "tcl.zarr", with_attrs=False)
    _write_int_dist_zarr(tmp_path / "int.zarr", with_attrs=False)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    cfg = _make_cfg(root=str(tmp_path), storage_options={}, declared_constants={"max_tcl_code": 24, "max_alert_day": 4199})
    with warnings.catch_warnings(record=True) as w:
        warnings.simplefilter("always")
        meta = read_dataset_meta(datasets, cfg=cfg)
        assert len([x for x in w if issubclass(x.category, RuntimeWarning)]) == 0
    assert meta == {"derived_floor": "2025-01-01", "derived_stamp": "2026-06-30"}


# A manifest-declared constant is authoritative over store attrs when explicitly set.
def test_pin_manifest_authoritative_over_store_attrs(tmp_path):
    from app.core.datasets import read_dataset_meta
    # Stores carry attrs whose values differ from the declared constants.
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=20, with_attrs=True)          # attr → 2021-01-01
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=3000, with_attrs=True)  # attr → 2023-03-19
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    cfg = _make_cfg(root=str(tmp_path), storage_options={},
                    declared_constants={"max_tcl_code": 25, "max_alert_day": 4199})
    meta = read_dataset_meta(datasets, cfg=cfg)
    # The declared constants win over the store attrs: tcl 25 and alert day 4199 (2026-06-30).
    assert meta["derived_floor"] == "2026-01-01"   # 2000 + 25 + 1
    assert meta["derived_stamp"] == "2026-06-30"


# Negative control: with no declared constants, store attrs (20, 3000) drive the window,
# so the test above passes because the declared constants override the attrs, not by coincidence.
def test_pin_manifest_authoritative_over_store_attrs_negative_control(tmp_path):
    from app.core.datasets import read_dataset_meta
    from datetime import date, timedelta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=20, with_attrs=True)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=3000, with_attrs=True)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    cfg = _make_cfg(root=str(tmp_path), storage_options={},
                    declared_constants={})   # nothing declared → attrs are authoritative
    meta = read_dataset_meta(datasets, cfg=cfg)
    assert meta["derived_floor"] == date(2000 + 20 + 1, 1, 1).isoformat()          # 2021-01-01
    # Must not equal the declared-constant value: its absence changes the outcome.
    assert meta["derived_floor"] != "2026-01-01"
    assert meta["derived_stamp"] == "2023-03-19"   # attr alert day 3000


# The tcl constant still resolves: declare it and it wins over the tcl attr. The int_dist attr
# still supplies the coverage end.
def test_partial_pin_resolves_floor_only(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=20, with_attrs=True)          # attr → 2021-01-01
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=3000, with_attrs=True)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    cfg = _make_cfg(root=str(tmp_path), storage_options={},
                    declared_constants={"max_tcl_code": 25})   # declare ONLY tcl_code
    meta = read_dataset_meta(datasets, cfg=cfg)
    assert meta["derived_floor"] == "2026-01-01"   # declared value wins for tcl
    assert meta["derived_stamp"] == "2023-03-19"   # attr alert day 3000


# Validation check `declared == encoding-derived == nanmax` (three-way).
def test_gate_check_3way(tmp_path):
    import numpy as np
    from app.core.datasets import _read_declared_max, _encoding_derived_max, gate_check_declared_max
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    ds = _open(tmp_path / "int.zarr")
    declared = _read_declared_max(ds, "alert_date")            # 4199
    ceiling = _encoding_derived_max("int_dist_zarr", "alert_date")  # 65535
    nanmax = int(np.nanmax(ds["alert_date"].values))          # 4199
    assert gate_check_declared_max(declared, ceiling, nanmax) is True
    # neg-control: declared != nanmax → False
    assert gate_check_declared_max(4200, ceiling, nanmax) is False
    # neg-control: declared exceeds encoding ceiling → False
    assert gate_check_declared_max(70000, ceiling, nanmax) is False
    # NaN nanmax → False (no crash)
    assert gate_check_declared_max(4199, ceiling, float("nan")) is False


# Attr coercion: strings, floats and ints all coerce to int.
@pytest.mark.parametrize("stats_max_val, expected", [
    ("24", 24),
    (24.0, 24),
    (24, 24),
])
def test_attr_coercion_robustness(tmp_path, stats_max_val, expected):
    from app.core.datasets import _read_declared_max
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    ds = _open(tmp_path / "tcl.zarr")
    ds.band_data.attrs["STATISTICS_MAXIMUM"] = stats_max_val
    assert _read_declared_max(ds, "band_data") == expected


def test_attr_coercion_garbage_falls_through(tmp_path):
    from app.core.datasets import _read_declared_max
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    ds = _open(tmp_path / "tcl.zarr")
    ds.band_data.attrs["STATISTICS_MAXIMUM"] = "n/a"
    assert _read_declared_max(ds, "band_data") is None


# read_dataset_meta works with and without a cfg argument.
def test_call_site_signature_backward_compat(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    cfg = _make_cfg(root=str(tmp_path), storage_options={})
    # works with cfg
    meta_with = read_dataset_meta(datasets, cfg=cfg)
    assert meta_with == {"derived_floor": "2025-01-01", "derived_stamp": "2026-06-30"}
    # works without cfg
    meta_without = read_dataset_meta(datasets)
    assert meta_without == {"derived_floor": "2025-01-01", "derived_stamp": "2026-06-30"}


# Static guard: the datasets module never scans an array at startup.
def test_no_startup_array_scan_in_datasets_module():
    from pathlib import Path
    src = Path("app/core/datasets.py").read_text()
    assert ".max().compute()" not in src


def test_no_startup_array_scan_negative_control(tmp_path):
    seeded = tmp_path / "seeded.py"
    seeded.write_text("x = arr.max().compute()\n")
    assert ".max().compute()" in seeded.read_text()   # proves the grep string discriminates


# read_dataset_meta is total: it never raises on empty or garbage input.
def test_total_function_invariant_on_empty_and_garbage(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", with_attrs=False)
    _write_int_dist_zarr(tmp_path / "int.zarr", with_attrs=False)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    # garbage attrs
    datasets["tcl_zarr"].band_data.attrs["STATISTICS_MAXIMUM"] = "garbage"
    datasets["int_dist_zarr"].alert_date.attrs["STATISTICS_MAXIMUM"] = "garbage"
    meta = read_dataset_meta(datasets, cfg=None)
    assert meta == {"derived_floor": None, "derived_stamp": None}

    # missing keys: the chain is empty and the open window will end at the run date
    meta_missing = read_dataset_meta({})
    assert meta_missing == {"derived_floor": None, "derived_stamp": None}


def test_negative_control_inf_attr(tmp_path):
    from app.core.datasets import _read_declared_max
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}
    
    datasets["tcl_zarr"].band_data.attrs["STATISTICS_MAXIMUM"] = "inf"
    datasets["int_dist_zarr"].alert_date.attrs["STATISTICS_MAXIMUM"] = "-inf"
    
    assert _read_declared_max(datasets["tcl_zarr"], "band_data") is None
    assert _read_declared_max(datasets["int_dist_zarr"], "alert_date") is None


def test_negative_control_inf_manifest(tmp_path):
    from app.core.datasets import _read_manifest_max
    _write_tcl_zarr(tmp_path / "tcl.zarr", with_attrs=False)
    _write_int_dist_zarr(tmp_path / "int.zarr", with_attrs=False)
    
    cfg = _make_cfg(root=str(tmp_path), storage_options={}, declared_constants={"max_tcl_code": "inf", "max_alert_day": "-inf"})
    
    assert _read_manifest_max(cfg, "max_tcl_code") is None
    assert _read_manifest_max(cfg, "max_alert_day") is None


def test_negative_control_huge_tcl_code_value_error():
    from app.core.datasets import _derive_floor_stamp
    res = _derive_floor_stamp(99999999, None)
    assert res["derived_floor"] is None


def test_negative_control_huge_alert_day_overflow_error():
    from app.core.datasets import _derive_floor_stamp
    res = _derive_floor_stamp(None, 10**12)
    assert res["derived_stamp"] is None


def test_negative_control_end_to_end_no_raise(tmp_path):
    from app.core.datasets import read_dataset_meta
    _write_tcl_zarr(tmp_path / "tcl.zarr", max_tcl_code=24)
    _write_int_dist_zarr(tmp_path / "int.zarr", max_alert_day=4199)
    datasets = {"tcl_zarr": _open(tmp_path / "tcl.zarr"),
                "int_dist_zarr": _open(tmp_path / "int.zarr")}

    datasets["tcl_zarr"].band_data.attrs["STATISTICS_MAXIMUM"] = "inf"
    datasets["int_dist_zarr"].alert_date.attrs["STATISTICS_MAXIMUM"] = 10**12
    cfg = _make_cfg(root=str(tmp_path), storage_options={}, declared_constants={"max_tcl_code": 99999999, "max_alert_day": "inf"})

    meta = read_dataset_meta(datasets, cfg=cfg)
    assert meta == {"derived_floor": None, "derived_stamp": None}


# NOTE: these two use the session `cfg` fixture (config.example.yaml pointed at the real
# mount), not load_config("config.yaml"). A deployer's config.yaml is untracked, so on a
# tree without one load_config() silently falls back to config.example.yaml, whose
# relative `data/current/**` URIs do not exist; the tests would then fail on
# FileNotFoundError for a path they never meant to read, without exercising the
# v3-vs-forced-v2 behaviour they exist to check. The fixture makes the mount the only
# variable, and `require_datasets_for` checks it per store against the fixture cfg rather
# than by stat-ing an unrelated directory.


@pytest.mark.smoke
def test_v3_open_nonempty_all_six_real_sources(cfg):
    from tests.dataset_mount import ALL_SIX, require_datasets_for
    require_datasets_for(cfg, *ALL_SIX)

    opened = open_datasets(cfg)
    expected = {
        "pixel_area_zarr": "band_data",
        "sbtn_area_zarr": "band_data",
        "jrc_area_zarr": "band_data",
        "int_dist_zarr": "alert_date",
        "tcl_drivers_zarr": "band_data",
        "tcl_zarr": "band_data",
    }
    for ds_key, var in expected.items():
        ds = opened[ds_key]
        assert int(ds.sizes.get("x", 0)) > 0
        assert int(ds.sizes.get("y", 0)) > 0
        assert var in ds.data_vars


@pytest.mark.smoke
def test_forced_v2_negative_control_opens_empty(cfg):
    from tests.dataset_mount import require_datasets_for
    require_datasets_for(cfg, "sbtn_area")

    from app.config import resolved_uri

    store = resolved_uri(cfg.datasets, "sbtn_area")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        ds_v2 = xr.open_zarr(store, consolidated=False, zarr_format=2)
    assert dict(ds_v2.sizes) == {}
    assert list(ds_v2.data_vars) == []


def test_assert_nonempty_source_fail_loud_guard():
    from app.core.datasets import _assert_nonempty_source

    empty = xr.Dataset()
    with pytest.raises(RuntimeError, match="zarr-v3 source read returned no data"):
        _assert_nonempty_source(empty, "sbtn_area_zarr", "dummy://store")

    ok = xr.Dataset(
        {"alert_date": (("y", "x"), np.ones((1, 1), dtype=np.int16))},
        coords={"y": [0.0], "x": [0.0]},
    )
    _assert_nonempty_source(ok, "int_dist_zarr", "dummy://store")

