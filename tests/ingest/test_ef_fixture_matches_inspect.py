# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor proposals in the generated web fixture equal the live inspect output on the same input."""
from __future__ import annotations

import csv
import sys
from pathlib import Path

import pytest

from app.config import AppConfig, DatasetConfig
from app.ingest.contract_inspect import propose_field_map_for_file

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fixtures"))
import generate_synthetic_web_fixtures as gen  # noqa: E402

_EF_TARGETS = ("location_name", "crop_yield", "commodity")


def _project(proposal: dict) -> dict:
    return {"header": proposal["header"], "sample_rows": proposal["sample_rows"],
            "crop_yield_years": proposal["crop_yield_years"],
            "targets": {t["target"]: (t["column"], t["method"], t["sample_values"])
                        for t in proposal["targets"] if t["target"] in _EF_TARGETS}}


@pytest.mark.parametrize("key", ["proposal", "proposalDated"])
def test_generated_proposal_equals_live_inspect(tmp_path, key):
    built = gen.build_ef()[key]
    path = tmp_path / "in.csv"
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(built["header"])
        w.writerows(built["sample_rows"])
    cfg = AppConfig(datasets=DatasetConfig(root=str(tmp_path / "root"), uris={}))
    assert _project(propose_field_map_for_file(str(path), cfg)) == _project(built)
