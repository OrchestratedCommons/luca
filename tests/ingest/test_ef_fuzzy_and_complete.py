# SPDX-License-Identifier: Apache-2.0
"""Commit-time ef mapping honours the fuzzy flag as inspect does, and a partial commit that stops in
the ef pass is INCOMPLETE."""
from __future__ import annotations

import duckdb

import app.ingest.contract as contract
from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.core.models import EfResult
from app.ingest import contract_inspect
from app.ingest.reader import Feature
from app.results import store

_SQ = "POLYGON((1 1, 2 1, 2 2, 1 2, 1 1))"


def _cfg(tmp_path, fuzzy):
    return AppConfig(datasets=DatasetConfig(root=str(tmp_path), uris={}),
                     ingest=IngestConfig(validation_fuzzy_field_map=fuzzy),
                     output=OutputConfig(duckdb_path=str(tmp_path / "d.duckdb")))


def test_flag_false_maps_no_commodity_at_inspect_and_none_at_commit(tmp_path):
    path = tmp_path / "p.csv"
    path.write_text(f'name,geometry,yield,crop\na,"{_SQ}",100,Cocoa\n', encoding="utf-8")
    cfg = _cfg(tmp_path, False)
    proposal = contract_inspect.propose_field_map_for_file(str(path), cfg)
    assert [t["column"] for t in proposal["targets"] if t["target"] == "commodity"] == [None]
    feat = Feature(location_id=1, name="a", geometry=None, attrs={"name": "a", "geometry": _SQ, "yield": "100", "crop": "Cocoa"})
    contract._attach_ef_inputs([feat], cfg, {"crop_yield": "yield"}, None)   # fuzzy off: the yield needs its override
    assert "_ef_commodity" not in feat.attrs
    on = _cfg(tmp_path, True)
    assert [t["column"] for t in contract_inspect.propose_field_map_for_file(str(path), on)["targets"]
            if t["target"] == "commodity"] == ["crop"]
    feat2 = Feature(location_id=1, name="a", geometry=None, attrs={"name": "a", "geometry": _SQ, "yield": "100", "crop": "Cocoa"})
    contract._attach_ef_inputs([feat2], on, None, None)
    assert feat2.attrs["_ef_commodity"]["display"] == "Cocoa"


def test_a_location_without_its_ef_row_is_not_processed(tmp_path):
    from app.core.models import Post2020Result
    run_db = str(tmp_path / "r.duckdb")
    con = store.init_db(run_db, [2024, 2025])
    store.insert_ef(con, "R1", [EfResult(location_id=1, name="a", status="ok")])
    con.close()
    post = [Post2020Result(location_id=i, name="x", status="ok") for i in (1, 2, 3)]
    assert contract._processed_count(run_db, "R1", post, True) == 1          # 2 and 3 never reached the ef pass
    assert contract._processed_count(run_db, "R1", post, False) == 3         # a non-ef list: unchanged
