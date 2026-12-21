# SPDX-License-Identifier: Apache-2.0
"""The ef inputs read at commit time follow the inspect resolution (yield like commodity), and a missing EF layer
source on an ef run is refused by name. Engines and opener are fakes; no dataset, no S3."""
from __future__ import annotations

import pytest

import app.ingest.contract as contract
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest.contract_types import CSVMissingColumnsError

CSV = "name,geometry,yield\np1,\"POLYGON((1 1, 2 1, 2 2, 1 2, 1 1))\",1399.9846\n"


def _cfg(tmp_path, fuzzy=True, uris=None):
    return AppConfig(
        datasets=DatasetConfig(root=str(tmp_path), uris=uris or {}),
        output=OutputConfig(duckdb_path=str(tmp_path / "display.duckdb")),
        ingest=IngestConfig(
            upload_enabled=True, validation_fuzzy_field_map=fuzzy,
            async_upload=AsyncUploadConfig(enabled=True, progress_flush_ms=0, max_concurrent_jobs=1,
                                           max_inflight_jobs=32, job_sweep_interval_s=0)))


def _feats(cfg, tmp_path, field_map=None):
    path = tmp_path / "plots.csv"
    path.write_text(CSV, encoding="utf-8")
    feats = contract.validate_and_read(str(path), cfg, None, field_map)
    contract._attach_ef_inputs(feats, cfg, field_map, None)
    return feats


def test_fuzzy_off_without_a_yield_override_the_commit_maps_no_yield_and_refuses_by_name(tmp_path):
    cfg = _cfg(tmp_path, fuzzy=False)
    with pytest.raises(CSVMissingColumnsError) as exc:
        _feats(cfg, tmp_path)
    assert exc.value.detail["target"] == "crop_yield"


def test_fuzzy_off_with_a_yield_override_the_column_is_mapped_and_read(tmp_path):
    cfg = _cfg(tmp_path, fuzzy=False)
    feats = _feats(cfg, tmp_path, {"crop_yield": "yield"})
    assert feats[0].attrs["_ef_yield"] == {2025: 1399.9846} or list(feats[0].attrs["_ef_yield"].values()) == [1399.9846]


def test_fuzzy_on_maps_the_yield_column_as_before(tmp_path):
    feats = _feats(_cfg(tmp_path, fuzzy=True), tmp_path)
    assert list(feats[0].attrs["_ef_yield"].values()) == [1399.9846]


def test_an_ef_upload_with_one_ef_source_unconfigured_is_datasets_missing_naming_the_key(tmp_path, monkeypatch):
    import app.core.datasets as datasets_mod
    import app.core.engine as engine_mod
    from app.core.datasets import _EF_DATASET_KEYS
    from app.ingest import jobstore
    from app.results import schema as result_schema
    import duckdb

    uris = {k: f"{k}.zarr" for k in ("pixel_area", "sbtn_area", "jrc_area", "int_dist", "tcl_drivers", "tcl_year")}
    uris.update({k: f"{k}.zarr" for k in _EF_DATASET_KEYS if k != "emis_n2o"})
    cfg = _cfg(tmp_path, uris=uris)
    con = duckdb.connect(cfg.output.duckdb_path)
    result_schema.init_db(con, [2021, 2022])
    con.close()
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta", lambda ds, cfg=None: {"derived_floor": None, "derived_stamp": None})
    monkeypatch.setattr(engine_mod, "process_features", lambda *a, **k: pytest.fail("billed pass must not start"))
    src = tmp_path / "plots.csv"
    src.write_text(CSV, encoding="utf-8")
    jobstore.init_jobstore(cfg)
    jobstore.create_job(cfg, job_id="j1", list_id="l1", list_name="L", commodity=None, tmp_path=str(src),
                        analyses_ef=True)
    contract.run_upload_job(str(src), cfg, job_id="j1", list_id="l1", list_name="L")
    job = jobstore.get_job(cfg, "j1")
    assert (job.state, job.error_code) == ("error", "DATASETS_MISSING")
    assert job.error_detail["dataset"] == "emis_n2o"
