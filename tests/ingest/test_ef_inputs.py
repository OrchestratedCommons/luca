# SPDX-License-Identifier: Apache-2.0
"""Emissions-factor inputs of an upload: the resolver proposes the yield and commodity columns, a yield cell is stored
as given or reported (never rounded, never silently dropped), and a commodity maps to its MapSPAM code."""
from __future__ import annotations

import duckdb
import pytest

from app.config import AppConfig, DatasetConfig
from app.core.models import EfResult
from app.ingest import contract, ef_inputs
from app.ingest.contract_types import CSVMissingColumnsError
from app.ingest.reader import Feature, read_csv_features
from app.ingest.validators import propose_field_map, resolve_field_map
from app.results import bridge, store

LATEST = 2025


def _cfg() -> AppConfig:
    """A default config for tests that never open a dataset."""
    return AppConfig(datasets=DatasetConfig(root="/tmp/none", uris={}))

YEARS = [2021, 2022, 2023, 2024, 2025]


def _resolve(header, overrides=None):
    return resolve_field_map(header, "lat", "lon", "geometry", overrides=overrides, ef_latest_year=LATEST)


def _proposal(header, rows=()):
    return propose_field_map(list(header), _cfg().ingest, [dict(zip(header, r)) for r in rows],
                             ef_latest_year=LATEST)


# ── the resolver ──────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("column", ["yield", "Yield", "YIELD"])
def test_plain_yield_column_is_proposed_in_any_case(column):
    resolved, _ = _resolve(["id", "lat", "lon", column])
    assert resolved["crop_yield"]["column"] == column
    assert _proposal(["id", "lat", "lon", column])["crop_yield_years"] == []


def test_year_columns_are_proposed_with_their_years_case_insensitively():
    header = ["id", "lat", "lon", "yield_2024", "Yield_2025"]
    resolved, _ = _resolve(header)
    assert resolved["crop_yield"]["column"] == "Yield_2025"        # the most recent year is the proposed column
    assert _proposal(header)["crop_yield_years"] == [2024, 2025]
    assert ef_inputs.yield_columns(header, LATEST)["by_year"] == {2024: "yield_2024", 2025: "Yield_2025"}


def test_plain_yield_alone_maps_to_the_latest_supported_year():
    assert ef_inputs.yield_columns(["id", "yield"], LATEST)["by_year"] == {LATEST: "yield"}


def test_the_supported_years_are_the_six_ending_at_the_latest():
    assert ef_inputs.supported_years(LATEST) == [2020, 2021, 2022, 2023, 2024, 2025]


def test_a_yield_2020_column_is_read_and_stored():
    header = ["id", "lat", "lon", "yield_2020", "yield_2025"]
    resolved, notes = _resolve(header)
    assert resolved["crop_yield"]["column"] == "yield_2025"
    assert _proposal(header)["crop_yield_years"] == [2020, 2025]
    columns = ef_inputs.yield_columns(header, LATEST)
    assert columns["by_year"] == {2020: "yield_2020", 2025: "yield_2025"} and not columns["out_of_window"]
    feat = Feature(location_id=1, name="a", geometry=None, attrs={"yield_2020": "1234"})
    ef_inputs.attach_ef_inputs([feat], columns, None, None)
    assert feat.attrs["_ef_yield"] == {2020: 1234.0} and not notes


def test_a_year_outside_the_supported_window_is_reported_not_dropped():
    header = ["id", "lat", "lon", "yield_2019", "yield_2025"]
    resolved, notes = _resolve(header)
    assert resolved["crop_yield"]["column"] == "yield_2025"
    unsupported = [n for n in notes if n["code"] == "EF_YIELD_YEAR_UNSUPPORTED"]
    assert len(unsupported) == 1 and "yield_2019" in unsupported[0]["message"]
    columns = ef_inputs.yield_columns(header, LATEST)
    assert columns["out_of_window"] == {2019: "yield_2019"} and 2019 not in columns["by_year"]
    assert _proposal(header)["crop_yield_years"] == [2025]


def test_commodity_column_is_proposed_and_both_targets_are_offered_but_optional():
    resolved, _ = _resolve(["id", "lat", "lon", "Commodity", "yield"])
    assert resolved["commodity"]["column"] == "Commodity"
    proposal = _proposal(["id", "lat", "lon", "Commodity"], [("a", "1", "2", "cocoa")])
    targets = {t["target"]: t for t in proposal["targets"]}
    assert {"crop_yield", "commodity"} <= set(targets)
    assert targets["crop_yield"]["column"] is None          # no yield column: nothing proposed
    from app.ingest.validators import describe_field_map_targets
    assert describe_field_map_targets("point")["crop_yield"]["required"] is False


def test_an_override_names_the_yield_column_and_wins():
    resolved, _ = _resolve(["id", "lat", "lon", "kg_per_ha", "yield"], overrides={"crop_yield": "kg_per_ha"})
    assert resolved["crop_yield"] == {"column": "kg_per_ha", "method": "override", "suggested_column": None}


# ── crop_yield is required only when the list opts in ─────────────────────────────────────────────────────────────
def _csv(tmp_path, text):
    p = tmp_path / "plots.csv"
    p.write_text(text, encoding="utf-8")
    return str(p)


def test_crop_yield_is_required_only_with_the_opt_in(tmp_path):
    path = _csv(tmp_path, "id,lat,lon\na,1,2\n")
    cfg = _cfg()
    feats, _ = read_csv_features(path, cfg.ingest)
    assert feats and "_ef_yield" not in feats[0].attrs      # without the opt-in nothing asks for a yield
    with pytest.raises(CSVMissingColumnsError) as exc:
        contract._attach_ef_inputs(feats, cfg, None, None)
    assert exc.value.detail["target"] == "crop_yield"


# ── yields: as given, or reported ─────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("value", ["abc", "0", "-1", "1.23456", "nan", "inf", "-0.0001"])
def test_an_unusable_yield_stores_nothing_and_warns(value):
    assert ef_inputs.parse_yield(value) is None
    feat = Feature(location_id=1, name="a", geometry=None, attrs={"yield": value})
    ef_inputs.attach_ef_inputs([feat], ef_inputs.yield_columns(["yield"], LATEST), None, None)
    assert "_ef_yield" not in feat.attrs
    warning = feat.attrs["_validation_warnings"][0]
    assert warning["code"] == "EF_YIELD_INVALID" and repr(value) in warning["message"]


def test_a_blank_yield_stores_nothing_and_does_not_warn():
    feat = Feature(location_id=1, name="a", geometry=None, attrs={"yield": "  "})
    ef_inputs.attach_ef_inputs([feat], ef_inputs.yield_columns(["yield"], LATEST), None, None)
    assert "_ef_yield" not in feat.attrs and "_validation_warnings" not in feat.attrs


def test_four_decimals_are_stored_as_given():
    assert ef_inputs.parse_yield("1399.9846") == 1399.9846
    assert ef_inputs.parse_yield(1399.9846) == 1399.9846
    assert ef_inputs.parse_yield("1500") == 1500.0
    assert ef_inputs.parse_yield("1.50000") == 1.5          # trailing zeros are not decimals of precision


def test_unusable_yields_leave_the_location_yield_needed_and_a_good_one_is_stored(tmp_path):
    cfg = _cfg()
    path = _csv(tmp_path, "id,lat,lon,yield\n" + "\n".join(
        f"p{i},1,{i},{v}" for i, v in enumerate(["abc", "0", "-1", "1.23456", "1399.9846", ""], start=1)) + "\n")
    feats, _ = read_csv_features(path, cfg.ingest)
    contract._attach_ef_inputs(feats, cfg, None, None)
    assert [f.attrs.get("_ef_yield") for f in feats] == [None, None, None, None, {2025: 1399.9846}, None]
    assert [bool(f.attrs.get("_validation_warnings")) for f in feats] == [True, True, True, True, False, False]

    run_db = str(tmp_path / "run.duckdb")
    run = "01RUNEF000000000000000000C"
    con = store.init_db(run_db, YEARS)
    store.insert_ef(con, run, [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0)
                               for f in feats])
    store.insert_ef_yield(con, run, feats)
    con.execute("INSERT INTO runs VALUES (?, 'f.csv', now(), now(), 6, 0, '{}')", [run])
    con.close()
    display = str(tmp_path / "display.duckdb")
    bridge.bridge_run_to_list(display, run_db, run, "L", "List", {"start_date": "2026-02-01", "start_mode": "auto",
                                                                    "end_date": "2026-05-31", "end_mode": "auto"},
                              years=YEARS, analyses=("post2020", "alerts", "ef"))
    d = duckdb.connect(display)
    assert d.execute("SELECT location_id, year, yield_kg_ha FROM ef_yield ORDER BY 1").fetchall() == [(5, 2025, 1399.9846)]
    status = dict(d.execute("SELECT location_id, status FROM ef_results").fetchall())
    assert [status[i] for i in range(1, 7)] == ["yield_needed"] * 4 + ["ok", "yield_needed"]


# ── commodity ─────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name,display,code", [
    ("palm oil", "Palm Oil", "OILP"), ("Palm Oil", "Palm Oil", "OILP"), ("Aceite de palma", "Palm Oil", "OILP"),
    ("OILP", "Palm Oil", "OILP"), ("oilp", "Palm Oil", "OILP"), ("Cocoa", "Cocoa", "COCO"),
    ("Cacau", "Cocoa", "COCO"), ("Caoutchouc", "Rubber", "RUBB"), ("kedelai", "Soy", "SOYB"),
    ("Caña de azúcar", "Sugar Cane", "SUGC"), ("  sugar   cane ", "Sugar Cane", "SUGC"),
])
def test_a_commodity_name_in_any_locale_maps_to_its_mapspam_code(name, display, code):
    assert ef_inputs.resolve_commodity(name) == {"display": display, "code": code}


@pytest.mark.parametrize("name,display", [
    ("Cattle", "Cattle"), ("Coffee", "Coffee"), ("café", "Coffee"), ("Pulp and Paper", "Pulp and Paper"),
    ("Other", "Other"), ("Multiple", "Multiple"), ("Unknown", "Unknown"), ("Shea butter", "Shea butter"),
])
def test_a_non_crop_or_custom_commodity_is_display_text_with_no_code(name, display):
    assert ef_inputs.resolve_commodity(name) == {"display": display, "code": None}


def test_a_blank_commodity_is_none():
    assert ef_inputs.resolve_commodity("  ") is None and ef_inputs.resolve_commodity(None) is None


def _feats(values):
    return [Feature(location_id=i, name=f"p{i}", geometry=None, attrs={"commodity": v, "yield": "1"})
            for i, v in enumerate(values, start=1)]


def _attach(feats, column, list_value):
    ef_inputs.attach_ef_inputs(feats, ef_inputs.yield_columns(["yield"], LATEST), column, list_value)
    return [f.attrs.get("_ef_commodity") for f in feats]


def test_the_list_commodity_fills_every_location_when_no_column_is_mapped():
    soy = {"display": "Soy", "code": "SOYB"}
    assert _attach(_feats(["cocoa", ""]), None, "soy") == [soy, soy]


def test_the_list_commodity_fills_blanks_only_when_a_column_is_mapped():
    got = _attach(_feats(["cocoa", "", "  "]), "commodity", "soy")
    assert got == [{"display": "Cocoa", "code": "COCO"}, {"display": "Soy", "code": "SOYB"},
                   {"display": "Soy", "code": "SOYB"}]


def test_with_no_list_commodity_blanks_stay_blank():
    assert _attach(_feats(["cocoa", ""]), "commodity", None) == [{"display": "Cocoa", "code": "COCO"}, None]
    assert _attach(_feats(["cocoa", ""]), "commodity", "") == [{"display": "Cocoa", "code": "COCO"}, None]


# ── the per-location commodity survives a rerun ───────────────────────────────────────────────────────────────────
def test_the_location_commodity_survives_an_in_place_rerun(tmp_path):
    from app.core.engine import _ef_commodity
    from app.ingest import rerun
    from app.results import dbconnect
    from tests.ef_support import RUN, WINDOW, YEARS as Y, seed_ef_list

    display = str(tmp_path / "display.duckdb")
    seed_ef_list(display, tmp_path, "L1", locations=[
        {"location_id": 1, "area": 2.0, "commodity": "Coffee", "code": None},
        {"location_id": 2, "area": 2.0, "commodity": "Cocoa", "code": "COCO"}], yields=[(1, 2025, 1000.0)])
    con = dbconnect.connect(display, retry_s=2.0)
    try:
        opted_in, stored = rerun._ef_state(con, "L1")
        carried = rerun._ef_yields(con, "L1")
    finally:
        con.close()
    assert opted_in and stored == {1: {"display": "Coffee", "code": None}, 2: {"display": "Cocoa", "code": "COCO"}}
    assert carried == {1: {2025: 1000.0}}

    feats = [Feature(location_id=i, name=f"L{i}", geometry=None,
                     attrs={"_ef_commodity": stored[i]} | ({"_ef_yield": carried[i]} if i in carried else {}))
             for i in (1, 2)]
    new_run = "01RUNEF000000000000000000D"
    run_db = str(tmp_path / "second.duckdb")
    con = store.init_db(run_db, Y)
    from app.core.models import AlertsResult, Post2020Result
    store.insert_post2020(con, new_run, [Post2020Result(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                         for i in (1, 2)], Y)
    store.insert_alerts(con, new_run, [AlertsResult(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                       for i in (1, 2)])
    store.insert_ef(con, new_run, [EfResult(location_id=f.location_id, name=f.name, status="ok", total_area_ha=2.0,
                                            **_ef_commodity(f)) for f in feats])
    store.insert_ef_yield(con, new_run, feats)
    con.execute("INSERT INTO runs VALUES (?, 'f.geojson', now(), now(), 2, 0, '{}')", [new_run])
    con.close()
    bridge.swap_run_into_list(display, run_db, new_run, "L1", WINDOW, years=Y, computed=2, total=2)
    d = duckdb.connect(display)
    assert d.execute("SELECT location_id, commodity, commodity_code FROM ef_results ORDER BY 1").fetchall() == [
        (1, "Coffee", None), (2, "Cocoa", "COCO")]
    assert d.execute("SELECT location_id, year, yield_kg_ha FROM ef_yield").fetchall() == [(1, 2025, 1000.0)]
