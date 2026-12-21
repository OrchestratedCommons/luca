# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import builtins
import sys

import numpy as np
import pytest
import xarray as xr
from click.testing import CliRunner

from app.cli import cli

pytestmark = pytest.mark.register


def _write_store(path, var: str = "band_data", fill: float = 7.0):
    y = np.array([4.0, 3.0, 2.0, 1.0])
    x = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    data = np.full((len(y), len(x)), fill, dtype=np.float32)
    xr.Dataset({var: (("y", "x"), data)}, coords={"y": y, "x": x}).to_zarr(
        str(path), mode="w", consolidated=False
    )


def _cfg_yaml(tmp_path, root):
    cfg = tmp_path / "config.yaml"
    cfg.write_text(
        "datasets:\n"
        f"  root: {root}\n"
        "  uris:\n"
        "    sbtn_area: '{root}/sbtn.zarr'\n"
    )
    return cfg


def test_check_store_ok_with_real_store(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _write_store(src / "sbtn.zarr")
    cfg = _cfg_yaml(tmp_path, src)
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert r.exit_code == 0, r.output
    assert "store OK" in r.output


def test_check_store_liveness_when_unhydrated(tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    cfg = _cfg_yaml(tmp_path, empty)
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert r.exit_code == 0, r.output
    assert "no store to verify" in r.output


def test_check_store_fails_on_broken_store(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _write_store(src / "sbtn.zarr", var="wrong_var")
    cfg = _cfg_yaml(tmp_path, src)
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert r.exit_code != 0
    assert "Error:" in r.output
    assert "readiness" in r.output.lower()


def test_check_store_fails_on_malformed_present_config(tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("datasets: {unterminated flow mapping\n")
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert r.exit_code != 0
    assert "Error:" in r.output
    assert "not loadable" in r.output.lower()


def test_check_store_liveness_when_config_absent(tmp_path):
    missing = tmp_path / "nope" / "config.yaml"
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(missing)])
    assert r.exit_code == 0, r.output
    assert "config absent" in r.output.lower()


def test_zero_arg_doctor_still_works():
    r = CliRunner().invoke(cli, ["doctor"])
    assert r.exit_code == 0
    assert "All imports OK." in r.output


def test_doctor_fails_when_app_import_dep_missing(monkeypatch):
    real_import = builtins.__import__

    def _guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
        if name == "httpx":
            raise ImportError("No module named 'httpx'")
        return real_import(name, globals, locals, fromlist, level)

    # This test must make app.api LOOK absent, so it evicts those modules from sys.modules and must put
    # them back. Once evicted, the next import rebuilds the package and every class in it becomes a NEW
    # CLASS OBJECT. A module that captured the old `schemas.GridCell` at import time then hands those
    # instances to a route whose response_model now names the new one, and pydantic refuses a GridCell
    # for not being a GridCell -- right shape, wrong identity. The damage lands on whatever runs LATER.
    saved = {}
    for mod_name in list(sys.modules):
        if mod_name == "httpx" or mod_name.startswith("app.api"):
            saved[mod_name] = sys.modules.pop(mod_name, None)

    try:
        monkeypatch.setattr(builtins, "__import__", _guarded_import)
        r = CliRunner().invoke(cli, ["doctor"])
        assert r.exit_code != 0
        assert "app.api.main" in r.output
        assert "httpx" in r.output
    finally:
        # Drop anything the guarded run re-imported (those are the SECOND identities), then put
        # the ORIGINAL module objects back, so downstream tests see the classes they started with.
        for mod_name in list(sys.modules):
            if mod_name == "httpx" or mod_name.startswith("app.api"):
                sys.modules.pop(mod_name, None)
        for mod_name, mod in saved.items():
            if mod is None:
                continue
            sys.modules[mod_name] = mod
            # Putting a module back in sys.modules does not re-link it to its parent package.
            # `import app.api.routers.basemap` normally does TWO things: it fills sys.modules AND
            # it sets `basemap` as an ATTRIBUTE of the `app.api.routers` package object. Restoring
            # only the first leaves a package that answers to `sys.modules` but fails `getattr`,
            # so `monkeypatch.setattr("app.api.routers.basemap...")` dies with
            #   AttributeError: module 'app.api.routers' has no attribute 'basemap'
            # -- present by one lookup path and absent by the other.
            parent_name, _, child = mod_name.rpartition(".")
            parent = sys.modules.get(parent_name)
            if parent is not None and getattr(parent, child, None) is not mod:
                setattr(parent, child, mod)


def test_check_store_meters_its_billed_reads_as_doctor_rows_with_no_list(tmp_path, monkeypatch):
    """A check-store run records its reads (list_id NULL, phase doctor), through a fresh metered fs."""
    from app.core import s3meter
    from app.results import dbconnect

    src = tmp_path / "src"
    src.mkdir()
    _write_store(src / "sbtn.zarr")
    cfg = _cfg_yaml(tmp_path, src)
    db = tmp_path / "out.duckdb"
    cfg.write_text(cfg.read_text() + f"output:\n  duckdb_path: {db}\n")
    seen = {}
    real_open = xr.open_zarr

    def stub_open(uri, **kw):   # stands in for the S3 store: bills one LIST + one GET to the active meter
        meter = s3meter.active()
        seen["metered"] = meter is not None
        meter.add("sbtn_area", "LIST", 0)
        meter.add("sbtn_area", "GET", 100)
        return real_open(uri, **kw)

    monkeypatch.setattr(xr, "open_zarr", stub_open)
    r = CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert r.exit_code == 0, r.output
    assert seen == {"metered": True}
    con = dbconnect.connect(str(db), read_only=True, retry_s=2.0)
    try:
        rows = con.execute("SELECT phase, dataset, op, requests, list_id FROM s3_metering ORDER BY op").fetchall()
    finally:
        con.close()
    assert rows == [("doctor", "sbtn_area", "GET", 1, None), ("doctor", "sbtn_area", "LIST", 1, None)]


def test_check_store_opens_the_store_with_a_fresh_instance_while_metered(tmp_path, monkeypatch):
    src = tmp_path / "src"
    src.mkdir()
    _write_store(src / "sbtn.zarr")
    cfg = _cfg_yaml(tmp_path, src)
    seen = {}
    real_open = xr.open_zarr
    from app.core import sourceconfig

    real_args = sourceconfig.open_zarr_call_args
    monkeypatch.setattr(sourceconfig, "open_zarr_call_args",
                        lambda *a, **k: (lambda u, kw, o, s: (u, {**kw, "storage_options": {"anon": True}}, o, s))(*real_args(*a, **k)))
    monkeypatch.setattr(xr, "open_zarr", lambda uri, **kw: (seen.update(kw), real_open(uri, **{k: v for k, v in kw.items() if k != "storage_options"}))[1])
    CliRunner().invoke(cli, ["doctor", "--check-store", "--config", str(cfg)])
    assert seen.get("storage_options", {}).get("skip_instance_cache") is True
