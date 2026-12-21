# SPDX-License-Identifier: Apache-2.0
"""Synthetic emissions-factor lists for the API, export and contract tests: one place builds the display rows, through
the same bridge the upload commit uses, so a test reads what a real commit would have written. No network, no datasets."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.models import AlertsResult, EfLossYearBin, EfResult, Post2020Result
from app.results import bridge, dbconnect, store

YEARS = [2021, 2022, 2023, 2024, 2025]
RUN = "01RUNEF000000000000000000B"
WINDOW = {"start_date": "2026-02-01", "start_mode": "auto", "end_date": "2026-05-31", "end_mode": "auto"}

# Where the shared contract fixture lives (the web tests import the same file).
FIXTURE = Path(__file__).resolve().parents[1] / "web" / "src" / "components" / "fixtures" / "synthetic5.ef.json"


def seed_ef_list(display_db: str, tmp_path, list_id: str = "ef-1", locations=(), bins=(), yields=(),
                 pending=(), list_status: str = "COMPLETE", analyses=("post2020", "alerts", "ef"),
                 provenance=None) -> None:
    """Commit a run holding `locations` (dicts: location_id, name, status, error, area, commodity, code, outside),
    `bins` ((location_id, gas, loss_year, mgco2e)) and `yields` ((location_id, year, kg/ha)) into `display_db`.
    `pending` ids are left unfinished (their ef row is `pending`, the rerun placeholder state)."""
    run_db = str(Path(tmp_path) / "ef-run.duckdb")
    con = store.init_db(run_db, YEARS)
    ids = [int(loc["location_id"]) for loc in locations]
    store.insert_post2020(con, RUN, [Post2020Result(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                     for i in ids], YEARS)
    store.insert_alerts(con, RUN, [AlertsResult(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                   for i in ids])
    store.insert_ef(con, RUN, [
        EfResult(location_id=int(loc["location_id"]), name=loc.get("name") or f"L{loc['location_id']}",
                 status="error" if loc.get("status") == "error" else "ok", error=loc.get("error"),
                 total_area_ha=loc.get("area") or 0.0, outside_tcl_coverage=bool(loc.get("outside")),
                 commodity=loc.get("commodity"), commodity_code=loc.get("code"))
        for loc in locations])
    store.insert_ef_loss_year_bins(con, RUN, [EfLossYearBin(location_id=a, gas=b, loss_year=c, mgco2e=d)
                                              for a, b, c, d in bins])
    con.execute("INSERT INTO run_ef_yield VALUES " + ",".join(["(?, ?, ?, ?)"] * len(yields)),
                [v for loc, year, y in yields for v in (RUN, loc, year, y)]) if yields else None
    con.execute("INSERT INTO runs VALUES (?, 'f.geojson', now(), now(), ?, 0, ?)",
                [RUN, len(ids), json.dumps({"tcl_year": {"version": "synthetic-1"}})])
    con.close()
    bridge.bridge_run_to_list(display_db, run_db, RUN, list_id, "EF list", WINDOW, years=YEARS,
                              analyses=analyses, status=list_status)
    c = dbconnect.connect(display_db, retry_s=2.0)
    try:
        if pending:
            c.executemany("UPDATE ef_results SET status = 'pending' WHERE list_id = ? AND location_id = ?",
                          [[list_id, p] for p in pending])
        if provenance:
            c.execute("UPDATE lists SET ef_analysis_date = ?, ef_dataset_version = ? WHERE list_id = ?",
                      [provenance[0], provenance[1], list_id])
    finally:
        c.close()
