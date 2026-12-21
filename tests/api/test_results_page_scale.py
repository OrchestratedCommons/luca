# SPDX-License-Identifier: Apache-2.0
"""Measurement: what a 5,000-location list actually costs, and what the API must keep serving.

The operator asked what happens when a List holds 5,000 Locations. Measured here, on a synthetic fixture generated
in this test (never real `data/` content), on the base commit's endpoint:

    GET /api/lists/{id}/results/post2020   ->  5,000 rows, ~5.0 MB of JSON, ~0.4 s server time (min 372 ms / max 491 ms
    over three warm calls, 1,000 bytes per row)

That is the measurement AC-3 turns on. A browser holds 5,000 one-kilobyte row objects comfortably: V8 parses a 5 MB
JSON body in tens of milliseconds and the table renders one 50-row slice, so paging, search, status filter and column
sort stay CLIENT-side over ONE fetch, and the endpoint keeps today's whole-list response for a caller that passes no
`page`/`page_size`/`q`/`sort`/`filter`. The alternative (server-side paging) cannot express the sorts this page
offers without duplicating client-only state: the Visualization column's rank comes from the /viz-status read, and the
loss columns sort on the client's own loss-year scope and format toggle.

These tests pin the contract that decision depends on:

* the endpoint serves the WHOLE list (the client pages it) — with the numbers printed and a generous ceiling, so a
  change that explodes the payload or the time fails here instead of in someone's browser;
* the `page`/`sort` parameters stay accepted and do NOT truncate the response (a partial payload would silently
  break every existing caller and the map/CSV surfaces);
* the export of the same list still carries every one of the 5,000 locations, never only a page.
"""
from __future__ import annotations

import csv
import io
import time

import duckdb
import pytest

from app.results import attribution
from app.results.schema import init_db, insert_list_row, post2020_columns

pytestmark = pytest.mark.register

LIST_ID = "big-5000"
LOCATIONS = 5000
ERROR_EVERY = 10
YEARS = [2021, 2022, 2023, 2024, 2025]

# Generous ceilings: the measured payload is ~5.0 MB and the measured call ~0.4 s. These catch a regression of the
# right order (a per-row join, a duplicated column, an N+1 read), not the ordinary jitter of a shared machine.
MAX_PAYLOAD_BYTES = 12_000_000
MAX_SECONDS = 20.0


def _synthetic_row(i: int, columns: list[str]) -> list:
    """One synthetic location: names `Location <i>`, one error row in ten, a strictly increasing size."""
    status = "error" if i % ERROR_EVERY == 0 else "ok"
    area = 100.0 + i
    row = {c: None for c in columns}
    row.update({
        "list_id": LIST_ID,
        "location_id": i,
        "load_order": i,
        "name": f"Location {i}",
        "status": status,
        "error": "Sample error message" if status == "error" else None,
        "centroid_lat": 1.0 + (i % 700) / 100.0 if status == "ok" else None,
        "centroid_lon": -78.0 + (i % 800) / 100.0 if status == "ok" else None,
        "total_area_ha": area,
        "sbtn_area_ha": area * 0.9,
        "jrc_area_ha": area * 0.85,
        "sbtn_loss_ha": area * 0.05,
        "jrc_loss_ha": area * 0.04,
    })
    for year in YEARS:
        row[f"sbtn_loss_{year}"] = area * 0.01
        row[f"jrc_loss_{year}"] = area * 0.008
    for driver in ("perm_agric", "hard_commod", "shift_cult", "logging", "wildfire", "settle_infra", "other_nat"):
        row[f"driver_{driver}_ha"] = 1.5
    return [row[c] for c in columns]


def seed_big_list(db_path: str, locations: int = LOCATIONS) -> None:
    """A finished 5,000-location list, inserted in ONE executemany (the per-row path takes minutes at this size)."""
    conn = duckdb.connect(db_path)
    try:
        init_db(conn, YEARS)
        columns = post2020_columns(YEARS)
        rows = [_synthetic_row(i, columns) for i in range(1, locations + 1)]
        placeholders = ", ".join("?" for _ in columns)
        conn.executemany(
            f"INSERT INTO post2020_results ({', '.join(columns)}) VALUES ({placeholders})",
            rows,
        )
        insert_list_row(
            conn,
            LIST_ID,
            "Big list (synthetic)",
            "Coffee",
            analyses=("post2020",),
            processed_date="2026-10-28",
            dataset_version="demo-synthetic-v1",
            computed=locations,
            total=locations,
        )
    finally:
        conn.close()


@pytest.fixture(scope="module")
def big_db(tmp_path_factory):
    """Seeded ONCE per module: building 5,000 rows costs ~20 s and no test here writes to the DB."""
    db = str(tmp_path_factory.mktemp("big-list") / "big-list.duckdb")
    seed_big_list(db)
    return db


@pytest.fixture()
def big_client(big_db, monkeypatch):
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient

    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(datasets=DatasetConfig(uris={}), output=OutputConfig(duckdb_path=big_db)),
    )
    return TestClient(create_app())


def _measure(client) -> tuple[int, float, dict]:
    """Warm once, then take the best of three: the numbers this file's docstring quotes."""
    first = client.get(f"/api/lists/{LIST_ID}/results/post2020")
    assert first.status_code == 200, first.text
    timings = []
    response = first
    for _ in range(3):
        started = time.perf_counter()
        response = client.get(f"/api/lists/{LIST_ID}/results/post2020")
        timings.append(time.perf_counter() - started)
    assert response.status_code == 200, response.text
    return len(response.content), min(timings), response.json()


def test_results_endpoint_serves_the_whole_5000_row_list(big_client):
    """The measurement AC-3 rests on: the endpoint serves the whole list, and the client pages it."""
    payload_bytes, best_seconds, data = _measure(big_client)
    print(
        f"\n[measurement] results/post2020: {len(data['rows'])} rows, "
        f"{payload_bytes} bytes ({payload_bytes // max(len(data['rows']), 1)} B/row), "
        f"{best_seconds * 1000:.0f} ms best-of-three"
    )

    assert len(data["rows"]) == LOCATIONS
    assert payload_bytes < MAX_PAYLOAD_BYTES, (
        f"payload {payload_bytes} B exceeds the client-paging ceiling {MAX_PAYLOAD_BYTES} B: "
        "re-measure and move paging/search/filter/sort server-side"
    )
    assert best_seconds < MAX_SECONDS, f"endpoint took {best_seconds:.1f}s (ceiling {MAX_SECONDS}s)"

    # Every location is served, in load order: nothing is truncated and no page metadata is implied.
    ids = [row["location_id"] for row in data["rows"]]
    assert ids == list(range(1, LOCATIONS + 1))


def test_page_and_sort_parameters_stay_accepted_and_never_truncate(big_client):
    """A caller that passes the forward-compatible parameters still gets the WHOLE list, not a silent page."""
    plain = big_client.get(f"/api/lists/{LIST_ID}/results/post2020")
    paged = big_client.get(
        f"/api/lists/{LIST_ID}/results/post2020?page=2&page_size=50&q=Location&sort=name&filter=ok"
    )

    assert paged.status_code == 200
    assert len(paged.json()["rows"]) == LOCATIONS
    assert len(paged.content) == len(plain.content)


def test_export_of_the_paginated_list_still_carries_all_5000_locations(big_client):
    """Paging is a VIEW of the list: the CSV export of the same list still carries every location."""
    response = big_client.get(f"/api/lists/{LIST_ID}/export?analysis=post2020")
    assert response.status_code == 200, response.text

    text = attribution.strip_csv_block(response.content.decode("utf-8")).removeprefix("\ufeff")
    table = list(csv.reader(io.StringIO(text)))
    header, rows = table[0], table[1:]
    location_idx = header.index("location_id")

    exported = [row[location_idx] for row in rows if row and row[location_idx].isdigit()]
    assert len(exported) == LOCATIONS, f"export carried {len(exported)} locations, expected {LOCATIONS}"
    assert exported == [str(i) for i in range(1, LOCATIONS + 1)]
