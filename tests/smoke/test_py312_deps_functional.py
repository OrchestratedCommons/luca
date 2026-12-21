# SPDX-License-Identifier: Apache-2.0
import duckdb
import numpy as np
import pytest
import xarray as xr
import rioxarray  # noqa: F401 - register .rio accessor
from cryptography.fernet import Fernet
from shapely.geometry import box, mapping

from app.config import resolved_uri


@pytest.mark.smoke
def test_py312_critical_deps_functional_roundtrip_and_ops(cfg):
    token = b"zarr-v3-py312"
    f = Fernet(Fernet.generate_key())
    assert f.decrypt(f.encrypt(token)) == token

    con = duckdb.connect()
    try:
        assert con.execute("select count(*) from range(5)").fetchone()[0] == 5
    finally:
        con.close()

    da = xr.DataArray(
        np.arange(16, dtype=np.float32).reshape(4, 4),
        dims=("y", "x"),
        coords={"y": [0.0, 1.0, 2.0, 3.0], "x": [0.0, 1.0, 2.0, 3.0]},
    ).rio.write_crs("EPSG:4326", inplace=False)
    clipped = da.rio.clip([mapping(box(0.0, 0.0, 1.5, 1.5))], crs="EPSG:4326", drop=True)
    assert clipped.size > 0
    assert clipped.shape[0] <= da.shape[0] and clipped.shape[1] <= da.shape[1]

    from tests.dataset_mount import require_datasets
    require_datasets("sbtn_area")

    # Use the session `cfg` fixture (config.example.yaml pinned to the real mount), NOT
    # load_config("config.yaml"): without a deployment config the latter silently falls back
    # to config.example.yaml's relative data/current/** URIs, which may not exist, so the test
    # would die on FileNotFoundError instead of proving the py3.12 zarr-v3 read works.
    store = resolved_uri(cfg.datasets, "sbtn_area")
    ds = xr.open_zarr(store, consolidated=False)
    assert int(ds.sizes.get("x", 0)) > 0
    assert int(ds.sizes.get("y", 0)) > 0
    assert "band_data" in ds.data_vars
