# SPDX-License-Identifier: Apache-2.0
"""The dataset keys of an ef list's analyses reach the rerun preview, billing, acknowledgement and run
provenance; a non-ef list keeps exactly the six keys."""
from __future__ import annotations

import pytest

from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core import datasets
from app.ingest import rerun
from app.results import dbconnect
from tests.ef_support import seed_ef_list

SIX = list(datasets._DATASET_KEYS)
EF = list(datasets._EF_DATASET_KEYS)


def _cfg(db, tmp_path, ef_scheme="s3://bkt"):
    uris = {k: f"{tmp_path}/{k}.zarr" for k in SIX} | {k: f"{ef_scheme}/{k}.zarr" for k in EF}
    return AppConfig(output=OutputConfig(duckdb_path=db), datasets=DatasetConfig(root=str(tmp_path), uris=uris))


def _locs():
    return [{"location_id": 1, "name": "A", "area": 1.0, "commodity": "Cocoa", "code": "COCO"}]


def test_dataset_keys_carrier(tmp_path):
    assert list(datasets.dataset_keys()) == SIX
    assert list(datasets.dataset_keys(True)) == SIX + EF


def test_ef_names_are_friendly():
    assert set(EF) <= set(rerun.FRIENDLY_NAMES)


def test_current_sources_non_ef_is_exactly_the_six(demo_db, tmp_path):
    assert list(rerun.current_sources(_cfg(demo_db, tmp_path), with_versions=False)) == SIX
    assert list(rerun.current_sources(_cfg(demo_db, tmp_path), with_versions=False, ef=True)) == SIX + EF


def test_ef_list_preview_and_start_bill_the_ef_layers(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "ef-3", locations=_locs(), yields=[(1, 2025, 1000.0)])
    cfg = _cfg(demo_db, tmp_path)
    con = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        view = rerun.preview(cfg, con, "ef-3")
    finally:
        con.close()
    assert view["billed"] == EF and [d["cfg_key"] for d in view["datasets"]] == SIX + EF
    with pytest.raises(rerun.RerunRefused) as exc:
        rerun.start(cfg, "ef-3", acknowledge_cost=False)
    assert exc.value.code == rerun.COST_NOT_ACKNOWLEDGED and exc.value.detail["billed"] == EF


def test_non_ef_list_keeps_the_six_keys(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, "plain-3", locations=_locs(), analyses=("post2020", "alerts"))
    cfg = _cfg(demo_db, tmp_path)
    con = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        view = rerun.preview(cfg, con, "plain-3")
    finally:
        con.close()
    assert view["billed"] == [] and [d["cfg_key"] for d in view["datasets"]] == SIX


def test_dataset_versions_records_the_ef_layers_for_an_ef_run(demo_db, tmp_path):
    cfg = _cfg(demo_db, tmp_path, ef_scheme=str(tmp_path))
    base = set(datasets.dataset_versions(cfg))
    with_ef = datasets.dataset_versions(cfg, ef=True)
    assert set(with_ef) - base == set(EF) and set(EF).isdisjoint(base)
