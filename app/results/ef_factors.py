# SPDX-License-Identifier: Apache-2.0
# Adapted from ghg.py in World Resources Institute's GNW Self-Hosted Monitoring scripts
# (https://github.com/wri/gnw-self-hosted-monitoring), licensed under Apache-2.0.
# Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""Owns: the emissions-factor arithmetic over stored per-gas, per-target-year emissions (pure, no I/O).
Place: app/results/, beside window.py and area_check.py, the other one-concern pure modules.
Public: ef_factors, GASES, weight, YIELD_NEEDED.

A loss in year Y-k (k = 0..19) is weighted 0.0975 - 0.005k, any other loss 0. Production (Mg) is the area (ha) times
the yield (kg/ha) over 1000, from the UNROUNDED inputs; each gas is rounded once, at the end, to 4 decimals, and the
total is the sum of the three rounded gases. A new analysis passes the year's stored sums (already weighted per pixel
and exactly summed); a location analyzed before those sums existed falls back to weighting its loss-year bins.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Iterable

GASES = ("co2", "ch4", "n2o")
YIELD_NEEDED = "yield_needed"
WINDOW_YEARS = 20


def window(year: int) -> tuple[int, int]:
    """The inclusive loss-year range a factor of `year` counts: the `WINDOW_YEARS` ending at `year`."""
    return year - WINDOW_YEARS + 1, year


def weight(year: int, loss_year: int) -> float:
    """The discount weight of a loss in `loss_year` for the factor of `year`; 0 outside the 20-year window."""
    k = year - loss_year
    return 0.0975 - 0.005 * k if 0 <= k < WINDOW_YEARS else 0.0


def _fields(row) -> tuple[str, int, float]:
    if isinstance(row, (tuple, list)):
        return row[0], int(row[1]), float(row[2])
    return row.gas, int(row.loss_year), float(row.mgco2e)


def ef_factors(loss_rows: Iterable, area_ha, yield_kg_ha, year: int, year_sums=None, *,
               target_year_sums=None, sums=None) -> dict:
    """{co2, ch4, n2o, total, status, error} for one location and year.

    `loss_rows`: (gas, loss_year, mgco2e) tuples or objects with those attributes. `year_sums`, when non-empty,
    is the year's stored {gas: mgco2e} exact weighted sum (the new order); a location without it (analyzed before
    the sums existed) is weighted from `loss_rows` as before. A missing yield is status `yield_needed`; a
    non-positive production (or area) is status `error` with the existing analysis error text; neither divides,
    returns NaN or raises. The factors are None unless status is `ok`."""
    if year_sums is None:
        year_sums = target_year_sums if target_year_sums is not None else sums
    none = {g: None for g in GASES} | {"total": None}
    if yield_kg_ha is None:
        return none | {"status": YIELD_NEEDED, "error": None}
    area = float(area_ha or 0.0)
    production = area * float(yield_kg_ha) / 1000.0
    if not production > 0:
        return none | {"status": "error",
                       "error": "ValueError: production (area x yield) must be positive to form an emissions factor"}
    if year_sums:
        weighted = {g: 0.0 for g in GASES}
        if isinstance(year_sums, Mapping):
            for gas, value in year_sums.items():
                if gas in weighted:
                    if isinstance(value, Mapping):
                        value = value.get(year, 0.0)
                    weighted[gas] = float(value)
        else:
            for row in year_sums:
                if hasattr(row, "gas"):
                    gas, value = row.gas, getattr(row, "mgco2e")
                else:
                    gas, value = row[0], row[-1]
                if gas in weighted:
                    weighted[gas] = float(value)
    else:
        weighted = {g: 0.0 for g in GASES}
        for row in loss_rows:
            gas, loss_year, mgco2e = _fields(row)
            if gas in weighted:
                weighted[gas] += weight(year, loss_year) * mgco2e
    out = {g: round(weighted[g] / production, 4) for g in GASES}
    out["total"] = round(sum(out[g] for g in GASES), 4)
    return out | {"status": "ok", "error": None}
