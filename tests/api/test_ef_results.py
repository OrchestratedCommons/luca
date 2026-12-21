# SPDX-License-Identifier: Apache-2.0
"""The emissions-factor API: results per year, the pending state, the yield PATCH, and the contract the web client
is built against (the shared fixture, compared field for field)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from tests.ef_support import FIXTURE, seed_ef_list

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fixtures"))
import generate_synthetic_web_fixtures as gen  # noqa: E402  (the one owner of the contract fixture)

PROVENANCE = (gen.EF_DATE, gen.EF_VERSION)


@pytest.fixture
def ef_client(client, demo_db, tmp_path):
    seed = gen.ef_seed()
    seed_ef_list(demo_db, tmp_path, gen.EF_LIST_ID, **seed, provenance=PROVENANCE)
    return client


def _get(client, year=None):
    suffix = f"?year={year}" if year else ""
    response = client.get(f"/api/lists/{gen.EF_LIST_ID}/results/ef{suffix}")
    assert response.status_code == 200, response.text
    return response.json()


# ── the contract: the served responses are the fixture the web client is tested against ───────────────────────────
@pytest.mark.parametrize("year,key", [(None, "response2025"), (2025, "response2025"), (2024, "response2024")])
def test_results_match_the_shared_contract_fixture_field_for_field(ef_client, year, key):
    expected = json.loads(FIXTURE.read_text(encoding="utf-8"))[key]
    assert _get(ef_client, year) == expected


def test_an_unfinished_location_matches_the_processing_fixture(client, demo_db, tmp_path):
    seed = gen.ef_seed()
    keep = {1, 2}
    seed = {"locations": [l for l in seed["locations"] if l["location_id"] in keep],
            "bins": [b for b in seed["bins"] if b[0] in keep],
            "yields": [y for y in seed["yields"] if y[0] in keep and y[1] == 2025]}
    seed_ef_list(demo_db, tmp_path, gen.EF_LIST_ID, **seed, pending=[2], provenance=PROVENANCE)
    expected = json.loads(FIXTURE.read_text(encoding="utf-8"))["processing"]
    assert _get(client) == expected


def test_the_contract_fixture_is_the_generators_output():
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == gen.build()["synthetic5.ef.json"]


# ── results ──────────────────────────────────────────────────────────────────────────────────────────────────────
def test_years_are_descending_and_the_latest_is_the_default(ef_client):
    body = _get(ef_client)
    assert body["years_processed"] == [2025, 2024] and body["year"] == 2025


def test_a_year_outside_the_supported_window_is_refused(ef_client):
    assert ef_client.get(f"/api/lists/{gen.EF_LIST_ID}/results/ef?year=2010").status_code == 422


def test_an_unfinished_location_is_pending_with_every_number_null(client, demo_db, tmp_path):
    seed = gen.ef_seed()
    seed_ef_list(demo_db, tmp_path, gen.EF_LIST_ID, **seed, pending=[1, 5], provenance=PROVENANCE)
    body = _get(client)
    by_id = {r["location_id"]: r for r in body["rows"]}
    for loc in (1, 5):
        row = by_id[loc]
        assert row["status"] == "pending"
        assert [row[k] for k in ("total_area_ha", "yield_kg_ha", "production_mg", "ef")] == [None] * 4
    assert by_id[2]["status"] == "ok" and by_id[2]["ef"] is not None
    assert (body["pending"], body["locations_ok"], body["locations_error"], body["total"]) == (2, 2, 1, 5)


def test_the_response_has_no_aggregate(ef_client):
    assert "aggregate" not in _get(ef_client)


def test_unknown_list_is_404(client):
    assert client.get("/api/lists/nope/results/ef").status_code == 404


def test_the_list_carries_the_ef_analysis(ef_client):
    meta = next(l for l in ef_client.get("/api/lists").json() if l["list_id"] == gen.EF_LIST_ID)
    assert "ef" in meta["analyses"]


# ── PATCH ef-yield ───────────────────────────────────────────────────────────────────────────────────────────────
def _patch(client, loc, year, value):
    return client.patch(f"/api/lists/{gen.EF_LIST_ID}/locations/{loc}/ef-yield",
                        json={"year": year, "yield_kg_ha": value})


def test_a_four_decimal_yield_is_accepted_and_stored_as_given(ef_client):
    response = _patch(ef_client, 3, 2025, 1399.9846)
    assert response.status_code == 200, response.text
    row = response.json()
    assert (row["location_id"], row["status"], row["yield_kg_ha"]) == (3, "ok", 1399.9846)
    assert row["production_mg"] == pytest.approx(1.5 * 1399.9846 / 1000.0)
    assert row["ef"] is not None
    assert {r["location_id"]: r for r in _get(ef_client)["rows"]}[3]["yield_kg_ha"] == 1399.9846


@pytest.mark.parametrize("value", [0, -1, -0.5, 1.23456, 0.00001])
def test_a_zero_negative_or_over_precise_yield_is_refused(ef_client, value):
    assert _patch(ef_client, 3, 2025, value).status_code == 422
    assert {r["location_id"]: r for r in _get(ef_client)["rows"]}[3]["status"] == "yield_needed"


def test_a_year_outside_the_window_is_refused_on_patch(ef_client):
    assert _patch(ef_client, 3, 2010, 1000).status_code == 422


def test_patch_recomputes_only_that_location(ef_client):
    before = {r["location_id"]: r for r in _get(ef_client)["rows"]}
    assert _patch(ef_client, 1, 2025, 3000).status_code == 200
    after = {r["location_id"]: r for r in _get(ef_client)["rows"]}
    assert after[1]["yield_kg_ha"] == 3000 and after[1]["ef"] != before[1]["ef"]
    assert after[1]["ef"]["total"] == pytest.approx(0.15, abs=1e-4)      # production doubled, the factor halves
    for loc in (2, 3, 4, 5):
        assert after[loc] == before[loc]


def test_patch_never_opens_a_dataset(ef_client, monkeypatch):
    def refuse(*a, **k):
        raise AssertionError("a dataset was opened while saving a yield")
    from app.core import datasets, zarr_store
    monkeypatch.setattr(datasets, "open_datasets", refuse)
    monkeypatch.setattr(datasets, "open_ef_datasets", refuse)
    monkeypatch.setattr(zarr_store, "open_dataset", refuse)
    assert _patch(ef_client, 3, 2024, 900.5).status_code == 200


def test_patch_on_an_unfinished_location_is_refused(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, gen.EF_LIST_ID, **gen.ef_seed(), pending=[3], provenance=PROVENANCE)
    assert _patch(client, 3, 2025, 1000).status_code == 409


def test_patch_on_an_unknown_list_is_404(client):
    assert client.patch("/api/lists/nope/locations/1/ef-yield", json={"year": 2025, "yield_kg_ha": 1}).status_code == 404


# ── one location's rows ──────────────────────────────────────────────────────────────────────────────────────────
def test_location_id_returns_only_that_locations_row_for_each_year(ef_client):
    for year in (2025, 2024):
        body = ef_client.get(f"/api/lists/{gen.EF_LIST_ID}/results/ef?year={year}&location_id=2").json()
        assert [r["location_id"] for r in body["rows"]] == [2]
        assert body["years_processed"] == [2025, 2024] and body["year"] == year


def test_without_location_id_the_list_is_unchanged(ef_client):
    assert len(_get(ef_client)["rows"]) == 5


def test_an_unfinished_location_stays_pending_when_asked_for_alone(client, demo_db, tmp_path):
    seed_ef_list(demo_db, tmp_path, gen.EF_LIST_ID, **gen.ef_seed(), pending=[1], provenance=PROVENANCE)
    body = client.get(f"/api/lists/{gen.EF_LIST_ID}/results/ef?location_id=1").json()
    assert [(r["location_id"], r["status"], r["ef"]) for r in body["rows"]] == [(1, "pending", None)]


def test_the_unknown_analysis_message_lists_every_analysis_key(client):
    from app.results import attribution
    text = client.get("/api/attribution?analysis=nope").json()["detail"]
    assert all(k in text for k in attribution.ANALYSIS_DATASETS)
