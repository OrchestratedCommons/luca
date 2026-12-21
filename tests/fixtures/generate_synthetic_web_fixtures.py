#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Generate the synthetic 278-row web fixtures under web/src/components/fixtures/.

Writes synthetic278.post2020.json, synthetic278.alerts.json and synthetic278.vizStatus.json:
the response bodies the results tabs consume for a list with id "synthetic-278". It also writes synthetic5.ef.json:
the emissions-factor tab's responses (two years, an unfinished list) and the upload's field-map proposals for a
five-location list "synthetic-ef-1" whose values are small enough to check by hand; `ef_seed()` hands the same list
to the API tests as stored rows, so the served responses are compared with this file field for field. Every value is
invented from a seeded RNG: locations are "Synthetic Plot 001" to "Synthetic Plot 278", and all
areas, losses and driver splits are random draws with plausible magnitudes. Output is
deterministic.

Shape properties the web tests rely on:

* 278 rows per tab, 270 with status "ok" and 8 with status "error" (the same 8 location ids
  in every file), each error carrying a "NoDataInBounds" message.
* The alerts aggregate has excluded_count 8, aggregate_scope "disclosed_subset" and
  percent_computable 0.9712; its area totals are the sums over the ok rows.
* 55 ok rows have a positive alert area; the vizStatus file has 270 "Idle" rows followed by
  8 "Complete" rows.

Run from the repository root:

    python tests/fixtures/generate_synthetic_web_fixtures.py            # (re)write the files
    python tests/fixtures/generate_synthetic_web_fixtures.py --check    # compare, write nothing
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = ROOT / "web" / "src" / "components" / "fixtures"

SEED = 20260102
LIST_ID = "synthetic-278"
N_ROWS = 278
ERROR_IDS = (187, 188, 189, 191, 196, 197, 198, 199)
COMPLETE_VIZ_IDS = (1, 2, 67, 80, 113, 161, 213, 235)
ERR_A = "NoDataInBounds: Unable to determine bounds from coordinates. Data variable: band_data"
ERR_B = "NoDataInBounds: No data found in bounds. Data variable: band_data"
WINDOW = {
    "start_date": "2026-01-01", "start_mode": "auto",
    "end_date": "2026-06-30", "end_mode": "auto",
    "floor": "2026-01-01", "stamp": "2026-06-30",
}
DRIVERS = [
    ("perm_agric", "Permanent agriculture"),
    ("hard_commod", "Hard commodities"),
    ("shift_cult", "Shifting cultivation"),
    ("logging", "Logging"),
    ("wildfire", "Wildfire"),
    ("settle_infra", "Settlements & infrastructure"),
    ("other_nat", "Other natural disturbances"),
]
DRIVER_KEYS = [k for k, _ in DRIVERS]
LABELS = dict(DRIVERS)


def r4(x: float) -> float:
    return round(x, 4)


def build_sites(rng: random.Random) -> list[dict]:
    """One dict of invented measurements per location id (1-based)."""
    sites = []
    alert_ids = set(rng.sample([i for i in range(1, N_ROWS + 1) if i not in ERROR_IDS], 55))
    mixed_id = rng.choice([i for i in range(1, N_ROWS + 1) if i not in ERROR_IDS])
    for loc in range(1, N_ROWS + 1):
        site = {"location_id": loc, "name": f"Synthetic Plot {loc:03d}", "load_order": loc - 1}
        if loc in ERROR_IDS:
            site["error"] = ERR_A if ERROR_IDS.index(loc) < 4 else ERR_B
            sites.append(site)
            continue
        total = r4(min(5848.1728, max(0.0123, rng.lognormvariate(4.0, 1.6))))
        sbtn = r4(total * rng.choice([0.0, 0.0, rng.uniform(0.01, 0.35)]))
        jrc = r4(total * rng.choice([0.0, rng.uniform(0.005, 0.3)]))
        site.update(total=total, sbtn=sbtn, jrc=jrc)
        site["sbtn_loss"] = r4(rng.uniform(0.0, 0.05 * sbtn)) if sbtn and rng.random() < 0.18 else 0.0
        site["jrc_loss"] = r4(rng.uniform(0.0, 0.05 * jrc)) if jrc and rng.random() < 0.16 else 0.0
        drivers = {k: 0.0 for k in DRIVER_KEYS}
        roll = rng.random()
        if loc == mixed_id:
            total_drv = r4(total * 0.6)
            drivers["perm_agric"] = r4(total_drv * 0.48)
            drivers["logging"] = r4(total_drv * 0.4)
            drivers["other_nat"] = r4(total_drv - drivers["perm_agric"] - drivers["logging"])
        elif roll < 0.12:
            pass  # no driver detected
        else:
            if roll < 0.92:
                key = "perm_agric"
            else:
                key = rng.choice(["other_nat", "shift_cult", "logging", "settle_infra"])
            drivers[key] = r4(total * rng.uniform(0.02, 0.9))
        site["drivers"] = drivers
        site["sbtn_flag"] = sbtn > 0 and rng.random() < 0.96
        site["jrc_flag"] = jrc > 0 and rng.random() < 0.9
        if loc in alert_ids:
            alert = r4(min(total, rng.lognormvariate(0.3, 1.2)))
            site["alert"] = alert
            site["sbtn_alert"] = r4(alert * 0.1) if sbtn and rng.random() < 0.3 else 0.0
            site["jrc_alert"] = r4(alert * 0.1) if jrc and rng.random() < 0.25 else 0.0
        else:
            site["alert"] = site["sbtn_alert"] = site["jrc_alert"] = 0.0
        sites.append(site)
    return sites


def dominant(drivers: dict[str, float], mixed: bool) -> dict:
    total = sum(drivers.values())
    if total <= 0:
        return {"dominant_driver": "None detected", "dominant_driver_key": None, "dominant_share": 0.0,
                "is_mixed": False, "is_none": True, "is_tie": False}
    key = max(drivers, key=lambda k: drivers[k])
    share = drivers[key] / total
    if mixed:
        return {"dominant_driver": f"Mixed · top: {LABELS[key]} {round(share * 100)}%",
                "dominant_driver_key": key, "dominant_share": round(share, 4),
                "is_mixed": True, "is_none": False, "is_tie": False}
    return {"dominant_driver": f"{LABELS[key]} · {round(share * 100)}%",
            "dominant_driver_key": key, "dominant_share": round(share, 4),
            "is_mixed": False, "is_none": False, "is_tie": False}


def post_row(site: dict) -> dict:
    row = {
        "location_id": site["location_id"], "name": site["name"], "load_order": site["load_order"],
        "status": "ok", "error": None, "wire_state": "Complete",
        "centroid_lat": None, "centroid_lon": None,
    }
    if "error" in site:
        row.update(status="error", error=site["error"], wire_state="Failed")
        for k in ("total_area_ha", "area_not_reconciled", "area_deviation", "sbtn_area_ha", "jrc_area_ha",
                  "sbtn_loss_ha", "jrc_loss_ha", "dominant_driver", "dominant_driver_key", "dominant_share",
                  "is_mixed", "is_none", "is_tie", "sbtn_flag", "jrc_flag"):
            row[k] = None
        for k in DRIVER_KEYS:
            row[f"driver_{k}_ha"] = None
        row["sbtn_loss_by_year"] = {}
        row["jrc_loss_by_year"] = {}
        return row
    drivers = site["drivers"]
    mixed = sum(1 for v in drivers.values() if v > 0) >= 3
    row.update(total_area_ha=site["total"], area_not_reconciled=False, area_deviation=None,
               sbtn_area_ha=site["sbtn"], jrc_area_ha=site["jrc"],
               sbtn_loss_ha=site["sbtn_loss"], jrc_loss_ha=site["jrc_loss"])
    for k in DRIVER_KEYS:
        row[f"driver_{k}_ha"] = drivers[k]
    row.update(dominant(drivers, mixed))
    row.update(sbtn_flag=site["sbtn_flag"], jrc_flag=site["jrc_flag"],
               sbtn_loss_by_year={}, jrc_loss_by_year={})
    return row


def alert_row(site: dict) -> dict:
    row = {
        "location_id": site["location_id"], "name": site["name"], "load_order": site["load_order"],
        "status": "ok", "error": None, "wire_state": "Complete",
    }
    if "error" in site:
        row.update(status="error", error=site["error"], wire_state="Failed", total_area_ha=0.0,
                   area_not_reconciled=False, area_deviation=None, alert_area_ha=None,
                   sbtn_alert_area_ha=None, jrc_alert_area_ha=None, sbtn_area_ha=0.0, jrc_area_ha=0.0,
                   window_start=None, window_end=None)
        return row
    row.update(total_area_ha=site["total"], area_not_reconciled=False, area_deviation=None,
               alert_area_ha=site["alert"], sbtn_alert_area_ha=site["sbtn_alert"],
               jrc_alert_area_ha=site["jrc_alert"], sbtn_area_ha=site["sbtn"], jrc_area_ha=site["jrc"],
               window_start=WINDOW["start_date"], window_end=WINDOW["end_date"])
    return row


# ── the emissions-factor list: five locations, two years ──────────────────────────────────────────────────────────
EF_LIST_ID = "synthetic-ef-1"
EF_YEARS = (2025, 2024)
EF_DATE, EF_VERSION = "2026-11-10", "synthetic-1"
# (id, commodity, MapSPAM code, area ha, outside tree cover loss coverage); location 4 failed (too small an area)
EF_SITES = (
    (1, "Cocoa", "COCO", 2.0, False), (2, "Sugar Cane", "SUGC", 4.0, False), (3, "Palm Oil", "OILP", 1.5, False),
    (4, None, None, None, False), (5, "Rubber", "RUBB", 3.0, True),
)
EF_ERROR = "Area too small for analysis"
# yield kg/ha per year; location 3 has no 2025 yield, so it is `yield_needed` in 2025
EF_YIELDS = {2025: {1: 1500, 2: 2500, 5: 1000}, 2024: {1: 1400, 2: 2500, 3: 900, 5: 1000}}
# the factor each (year, location) must come to, as (total, co2, ch4, n2o) in MgCO2e per Mg production
EF_FACTORS = {
    2025: {1: (0.3, 0.25, 0.03, 0.02), 2: (0.0, 0.0, 0.0, 0.0), 5: (0.13, 0.1234, 0.0056, 0.001)},
    2024: {1: (0.23, 0.2, 0.02, 0.01), 2: (0.0, 0.0, 0.0, 0.0), 3: (0.5, 0.5, 0.0, 0.0),
           5: (0.13, 0.1234, 0.0056, 0.001)},
}
_W0, _W1 = 0.0975, 0.0925        # the discount weight of a loss in the reporting year, and one year before it


def ef_seed() -> dict:
    """The stored rows (per-gas loss rows and yields) whose factors come to EF_FACTORS: a 2024 loss is weighted
    _W0 in the 2024 factor and _W1 in the 2025 one, a 2025 loss _W0 in the 2025 factor and not at all in 2024's."""
    bins = []
    for loc, _c, _code, area, _o in EF_SITES:
        for g, gas in enumerate(("co2", "ch4", "n2o"), start=1):
            p24 = (area or 0.0) * EF_YIELDS[2024].get(loc, 0) / 1000.0
            p25 = (area or 0.0) * EF_YIELDS[2025].get(loc, 0) / 1000.0
            b24 = EF_FACTORS[2024].get(loc, (0, 0, 0, 0))[g] * p24 / _W0
            # no 2025 factor to meet (no yield that year): no 2025 loss
            b25 = (EF_FACTORS[2025][loc][g] * p25 - _W1 * b24) / _W0 if loc in EF_FACTORS[2025] else 0.0
            assert b25 > -1e-12, (loc, gas)
            for year, mg in ((2024, b24), (2025, max(b25, 0.0))):
                if mg > 0:
                    bins.append((loc, gas, year, mg))
    return {
        "locations": [{"location_id": loc, "name": f"Synthetic Plot {loc:03d}", "commodity": c, "code": code,
                       "area": area, "outside": out, "status": "error" if area is None else "ok",
                       "error": EF_ERROR if area is None else None} for loc, c, code, area, out in EF_SITES],
        "bins": bins,
        "yields": [(loc, year, y) for year, by_loc in EF_YIELDS.items() for loc, y in by_loc.items()],
    }


def _ef_row(loc: int, year: int, *, pending: bool = False) -> dict:
    _loc, commodity, code, area, outside = EF_SITES[loc - 1]
    row = {"location_id": loc, "name": f"Synthetic Plot {loc:03d}", "load_order": loc - 1,
           "wire_state": "Idle" if pending else "Complete", "commodity": commodity, "commodity_code": code,
           "status": "pending" if pending else "ok", "error": None, "total_area_ha": None, "yield_kg_ha": None,
           "production_mg": None, "ef": None, "outside_tcl_coverage": outside}
    if pending:
        return row
    if area is None:
        return row | {"status": "error", "error": EF_ERROR, "wire_state": "Failed"}   # a failed location, as the siblings
    y = EF_YIELDS[year].get(loc)
    row["total_area_ha"] = area
    if y is None:
        return row | {"status": "yield_needed"}
    total, co2, ch4, n2o = EF_FACTORS[year][loc]
    return row | {"yield_kg_ha": y, "production_mg": round(area * y / 1000.0, 4),
                  "ef": {"total": total, "co2": co2, "ch4": ch4, "n2o": n2o}}


def _ef_response(year: int, rows: list[dict], *, ok: int, error: int, pending: int, years: tuple) -> dict:
    return {"list_id": EF_LIST_ID, "locations_ok": ok, "locations_error": error, "pending": pending,
            "total": len(rows), "ef_analysis_date": EF_DATE, "ef_dataset_version": EF_VERSION,
            "years_processed": list(years), "year": year, "rows": rows}


def _ef_proposal(*, with_yield: bool, dated: bool = False) -> dict:
    """What the live inspect step returns for this header (a contract test compares the two on the same input): a plain
    `yield` column publishes no years (`crop_yield_years` is for `yield_YYYY` columns only) and every target is a
    synonym match; `dated` is the `yield_2025` / `yield_2024` header, whose primary column is the latest year's."""
    yield_cols = ["yield_2025", "yield_2024"] if dated else ["yield"]
    header = ["Location_Name", *yield_cols, "commodity", "list_id", "location_id"]
    samples = ([["Synthetic Plot 001", "1500", "1400", "COCO", "1", "3"], ["Synthetic Plot 002", "2500", "2400", "SUGC", "2", "1"]]
               if dated else
               [["Synthetic Plot 001", "1500", "COCO", "1", "3"], ["Synthetic Plot 002", "2500", "SUGC", "2", "1"]])
    n = len(yield_cols)

    def target(name, column, method, col_index, required=False):
        return {"target": name, "column": column, "method": method,
                "sample_values": [r[col_index] for r in samples] if col_index is not None else [],
                "suggested_column": None, "required": required, "group": None}

    targets = [dict(target("location_name", "Location_Name", "synonym", 0), sample_values=["Synthetic Plot 001", "Synthetic Plot 002"],
                    suggested_column="Location_Name"),
               target("crop_yield", yield_cols[0] if with_yield else None, "synonym" if with_yield else "none", 1),
               target("commodity", "commodity", "synonym", 1 + n)]
    return {"format": "geojson", "supported": True, "header": header, "targets": targets,
            "geometry_source": "file", "notes": [], "sample_rows": samples, "size_suggestion": None,
            "size_entry_enabled": False, "crop_yield_years": [2024, 2025] if dated and with_yield else []}


def build_ef() -> dict:
    full = tuple(range(1, 6))
    r25 = [_ef_row(i, 2025) for i in full]
    r24 = [_ef_row(i, 2024) for i in full]
    processing = [_ef_row(1, 2025), _ef_row(2, 2025, pending=True)]
    return {
        "response2025": _ef_response(2025, r25, ok=4, error=1, pending=0, years=EF_YEARS),
        "response2024": _ef_response(2024, r24, ok=4, error=1, pending=0, years=EF_YEARS),
        "processing": _ef_response(2025, processing, ok=1, error=0, pending=1, years=(2025,)),
        "proposal": _ef_proposal(with_yield=True),
        "proposalDated": _ef_proposal(with_yield=True, dated=True),
        "proposalNoYield": _ef_proposal(with_yield=False),
    }


def build() -> dict[str, dict]:
    rng = random.Random(SEED)
    sites = build_sites(rng)
    ok = [s for s in sites if "error" not in s]
    post_rows = [post_row(s) for s in sites]
    alert_rows = [alert_row(s) for s in sites]

    post_aggregate = {
        "location_id": -1, "name": "All locations", "load_order": -1, "status": "ok", "error": None,
        "centroid_lat": None, "centroid_lon": None, "total_area_ha": None, "sbtn_area_ha": None,
        "jrc_area_ha": None, "sbtn_loss_ha": None, "jrc_loss_ha": None,
        "sbtn_loss_by_year": {}, "jrc_loss_by_year": {},
    }
    for k in DRIVER_KEYS:
        post_aggregate[f"driver_{k}_ha"] = None
    for k in ("dominant_driver", "dominant_driver_key", "dominant_share", "is_mixed", "is_none", "is_tie",
              "sbtn_flag", "jrc_flag", "area_ha_target"):
        post_aggregate[k] = None

    alert_aggregate = {
        "location_id": -1, "name": "All locations", "load_order": -1, "status": "ok", "error": None,
        "centroid_lat": None, "centroid_lon": None,
        "total_area_ha": r4(sum(s["total"] for s in ok)),
        "sbtn_area_ha": r4(sum(s["sbtn"] for s in ok)),
        "jrc_area_ha": r4(sum(s["jrc"] for s in ok)),
        "alert_area_ha": r4(sum(s["alert"] for s in ok)),
        "sbtn_alert_area_ha": r4(sum(s["sbtn_alert"] for s in ok)),
        "jrc_alert_area_ha": r4(sum(s["jrc_alert"] for s in ok)),
        "window_start": None, "window_start_mode": None, "window_end": None, "window_end_mode": None,
        "area_ha_target": None, "area_deviation": None, "area_not_reconciled": None,
        "wire_state": "Complete", "excluded_count": len(ERROR_IDS),
        "aggregate_scope": "disclosed_subset", "percent_computable": 0.9712,
        "error_code": None, "explanation": None,
    }

    def viz(loc: int, status: str, rank: int) -> dict:
        return {"location_id": loc, "viz_status": status, "sort_rank": rank,
                "error_message": None, "failure_reason": None, "updated_at": None}

    idle = [viz(i, "Idle", 2) for i in range(1, N_ROWS + 1) if i not in COMPLETE_VIZ_IDS]
    done = [viz(i, "Complete", 5) for i in COMPLETE_VIZ_IDS]
    return {
        "synthetic278.post2020.json": {"list_id": LIST_ID, "aggregate": post_aggregate, "rows": post_rows},
        "synthetic278.alerts.json": {"list_id": LIST_ID, "window": WINDOW, "aggregate": alert_aggregate,
                                     "rows": alert_rows},
        "synthetic278.vizStatus.json": {"list_id": LIST_ID, "rows": idle + done},
        "synthetic5.ef.json": build_ef(),
    }


def render(obj: dict) -> str:
    return json.dumps(obj, separators=(",", ":")) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="compare with the files on disk; write nothing")
    args = parser.parse_args()
    files = build()
    if args.check:
        bad = [n for n, obj in files.items() if not (OUT / n).exists() or (OUT / n).read_text() != render(obj)]
        print("web fixtures match the generator" if not bad else f"differs: {bad}")
        return 1 if bad else 0
    OUT.mkdir(parents=True, exist_ok=True)
    for name, obj in files.items():
        (OUT / name).write_text(render(obj), encoding="utf-8")
    print("Wrote", ", ".join(files), "in", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
