# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor CSV exports: the list CSV per year, the location detail columns, the finished gate and the
attribution block."""
from __future__ import annotations

import csv
import io
import sys
from pathlib import Path

import pytest

from app.results import attribution, dbconnect, export
from app.results.export_gate import ExportRefused
from app.results.csv_format import DEFAULT
from tests.ef_support import YEARS, seed_ef_list

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fixtures"))
import generate_synthetic_web_fixtures as gen  # noqa: E402

LIST = gen.EF_LIST_ID
UNIT = "MgCO2e_per_Mg_production"
HEADER = ["location_id", "location_name", "load_order", "status", "centroid_lat", "centroid_lon",
          "ef_analysis_date", "ef_dataset_version", "total_area_ha",
          "reporting_year", "commodity", "commodity_code", "yield_kg_ha", "production_Mg",
          f"ef_total_{UNIT}", f"ef_co2_{UNIT}", f"ef_ch4_{UNIT}", f"ef_n2o_{UNIT}",
          "error_code", "error_number", "explanation", "finished_state",
          "list_status", "list_locations_computed", "list_locations_total"]


def _seed():
    seed = gen.ef_seed()
    for loc in seed["locations"]:           # the engine's own error text, which classifies to a code
        if loc["status"] == "error":
            loc["error"] = "NoDataInBounds: No data found in bounds."
    return seed


@pytest.fixture
def conn(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, **_seed(), provenance=(gen.EF_DATE, gen.EF_VERSION))
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    yield c
    c.close()


def _table(payload: bytes) -> list[dict]:
    text = attribution.strip_csv_block(payload.decode("utf-8")).lstrip("﻿")
    return list(csv.DictReader(io.StringIO(text)))


def _export(conn, year=None, **kw):
    return export.unified_csv_bytes(conn, LIST, "ef", YEARS, year=year, **kw)


def test_the_column_order_is_fixed(conn):
    text = attribution.strip_csv_block(_export(conn).decode("utf-8")).lstrip("﻿")
    assert next(csv.reader(io.StringIO(text))) == HEADER


def test_one_row_per_location_for_the_year_with_four_decimal_factors(conn):
    rows = {r["location_id"]: r for r in _table(_export(conn, 2025))}
    one = rows["1"]
    assert (one["reporting_year"], one["commodity"], one["commodity_code"]) == ("2025", "Cocoa", "COCO")
    assert (one["total_area_ha"], one["yield_kg_ha"], one["production_Mg"]) == ("2", "1500", "3")
    assert [float(one[f"ef_{g}_{UNIT}"]) for g in ("total", "co2", "ch4", "n2o")] == [0.3, 0.25, 0.03, 0.02]
    assert one["ef_analysis_date"] == gen.EF_DATE and one["finished_state"] == "Complete"


def test_the_year_selects_the_file(conn):
    assert {r["reporting_year"] for r in _table(_export(conn, 2024)) if r["status"] == "ok"} == {"2024"}
    assert _export(conn, 2024) != _export(conn, 2025)
    assert _export(conn) == _export(conn, 2025)                 # the latest year by default


def test_a_location_with_no_yield_has_empty_factor_cells_and_a_reason(conn):
    row = {r["location_id"]: r for r in _table(_export(conn, 2025))}["3"]
    assert row["status"] == "yield_needed"
    assert [row[k] for k in ("yield_kg_ha", "production_Mg", f"ef_total_{UNIT}", f"ef_co2_{UNIT}",
                             f"ef_ch4_{UNIT}", f"ef_n2o_{UNIT}")] == [""] * 6
    assert "2025" in row["explanation"] and row["error_code"] == ""
    assert row["total_area_ha"] == "1.5" and row["commodity"] == "Palm Oil"


def test_an_errored_location_carries_its_code_number_and_explanation(conn):
    row = {r["location_id"]: r for r in _table(_export(conn, 2025))}["4"]
    assert row["status"] == "error" and row["error_code"] == "DATASETS_UNAVAILABLE" and row["error_number"] == "2002"
    assert row["explanation"].startswith("2002 - ") and row["ef_total_" + UNIT] == ""


def test_an_unfinished_list_refuses(demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, LIST, **gen.ef_seed(), pending=[2], list_status="INCOMPLETE")
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        with pytest.raises(ExportRefused):
            export.unified_csv_bytes(c, LIST, "ef", YEARS)
    finally:
        c.close()


def test_the_attribution_block_credits_the_emissions_datasets_and_names_ghg(conn):
    lines = attribution.comment_lines(_export(conn).decode("utf-8"))
    text = "\n".join(lines)
    assert "Harris, N. L., et al. (2021)" in text and "Gibbs, D. A." in text and "CC BY 4.0" in text
    assert "ghg.py" in text and "Hansen" in text


def test_the_other_analyses_do_not_cite_the_emissions_datasets():
    for analysis in ("post2020", "alerts", "detail"):
        assert "emissions" not in attribution.ANALYSIS_DATASETS[analysis]


# ── the location detail export ────────────────────────────────────────────────────────────────────────────────────
def _detail(conn, loc):
    payload = export.unified_csv_bytes(conn, LIST, "detail", YEARS, loc_id=loc)
    text = attribution.strip_csv_block(payload.decode("utf-8")).lstrip("﻿")
    return payload, next(csv.DictReader(io.StringIO(text)))


def test_the_location_export_appends_area_yield_production_and_factors_per_year(conn):
    payload, row = _detail(conn, 1)
    assert row["ef_total_area_ha"] == "2"
    assert (row["yield_kg_ha_2025"], row["production_Mg_2025"], row["yield_kg_ha_2024"]) == ("1500", "3", "1400")
    assert float(row[f"ef_total_{UNIT}_2025"]) == 0.3 and float(row[f"ef_n2o_{UNIT}_2024"]) == 0.01
    assert "Harris, N. L." in payload.decode("utf-8")                    # cited where the columns are present


def test_a_location_without_a_yield_for_a_year_has_empty_cells_for_it(conn):
    _, row = _detail(conn, 3)
    assert row["yield_kg_ha_2025"] == "" and row[f"ef_total_{UNIT}_2025"] == ""
    assert row["yield_kg_ha_2024"] == "900" and float(row[f"ef_total_{UNIT}_2024"]) == 0.5


def test_a_list_that_did_not_opt_in_exports_exactly_the_columns_it_did(demo_db):
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        payload = export.unified_csv_bytes(c, "demo-001", "detail", YEARS, loc_id=1)
    finally:
        c.close()
    assert b"ef_total_area_ha" not in payload and b"Harris, N. L." not in payload


def test_a_finished_list_with_no_yields_reports_the_latest_supported_year(demo_db, tmp_path):
    """The default year is queries.get_ef_results's one rule (latest supported year), never None."""
    from app.config import load_config
    seed = gen.ef_seed()
    seed["yields"] = []
    seed_ef_list(demo_db, tmp_path, "ef-noyield", **seed)
    c = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        cfg = load_config()
        rows = _table(export.unified_csv_bytes(c, "ef-noyield", "ef", YEARS, cfg=cfg))
    finally:
        c.close()
    latest = str(cfg.analysis.loss_year_max)
    assert "None" not in {r["explanation"] for r in rows} and not any("None" in r["explanation"] for r in rows)
    assert any(latest in r["explanation"] for r in rows if r["status"] == "yield_needed")
