# SPDX-License-Identifier: Apache-2.0

"""Owns: reading a yield CSV for an EXISTING list - the ONE function (`analyse`) both the preview and the commit use.
Place: app/ingest/, beside ef_inputs.py (the yield columns and the yield bounds it reuses) and validators.py (the one
field-map resolver, used for the name and yield columns).
Public: analyse, ImportRefused.

Each CSV row is matched to a location by NAME (trimmed, exact) when the list's location names are unique and every
row names one; otherwise by a `location_id` column; otherwise the import is refused by name, listing the rows that
could not be matched (never by row order). Every refusal the single-yield PATCH route has holds per row: a year
outside the supported window is listed (never written), an invalid yield is listed, a location whose emissions
analysis has not finished is listed. Nothing here writes: the caller writes `result["writes"]` in one transaction
only when `result["refusals"]` is empty."""
from __future__ import annotations

import csv

from app.ingest import ef_inputs
from app.ingest.contract_types import YieldImportUnreadableError

NO_EF = "YIELD_IMPORT_NO_EF"
NO_YIELD_COLUMN = "YIELD_IMPORT_NO_YIELD_COLUMN"
NO_ROW_KEY = "YIELD_IMPORT_UNMATCHED_ROWS"
OUT_OF_WINDOW = "YIELD_IMPORT_YEAR_OUT_OF_WINDOW"
INVALID = "YIELD_IMPORT_INVALID_YIELD"
UNFINISHED = "YIELD_IMPORT_UNFINISHED_LOCATION"
NO_USABLE_YIELD = "YIELD_IMPORT_NO_USABLE_YIELD"
EMPTY = "YIELD_IMPORT_NO_ROWS"


class ImportRefused(Exception):
    """The commit's all-or-nothing refusal: `code` is the first refusal's, `detail` is the whole analysis."""

    def __init__(self, code: str, message: str, detail: dict):
        super().__init__(message)
        self.code = code
        self.detail = detail


def _read(path: str) -> tuple[list[str], list[dict]]:
    try:
        with open(path, newline="", encoding="utf-8-sig") as fh:
            reader = csv.DictReader(fh)
            header = list(reader.fieldnames or [])
            rows = [r for r in reader if any(str(v or "").strip() for v in r.values())]
    except (UnicodeDecodeError, csv.Error) as e:
        raise YieldImportUnreadableError(f"the yield file cannot be read ({type(e).__name__})")
    return header, rows


def _refuse(code: str, message: str, **detail) -> dict:
    return {"code": code, "message": message, **detail}


def _columns(header: list[str], cfg, yield_column: str | None, name_column: str | None):
    """(yield columns, name column, location_id column): the yield and name columns come from the ONE resolver
    (a user's choice is its override); `location_id` is the header of that exact name (any case)."""
    from app.ingest.validators import resolve_field_map

    ing = cfg.ingest
    overrides = {k: v for k, v in (("crop_yield", yield_column), ("location_name", name_column)) if v}
    resolved, _notes = resolve_field_map(
        header, ing.csv_lat_column, ing.csv_lon_column, ing.csv_wkt_column,
        synonyms=getattr(ing, "fuzzy_field_synonyms", None) or None, overrides=overrides or None,
        fuzzy=bool(ing.validation_fuzzy_field_map), name_auto_apply=True,
        ef_latest_year=cfg.analysis.loss_year_max)
    cols = ef_inputs.yield_columns(header, cfg.analysis.loss_year_max, yield_column)
    name_col = resolved["location_name"]["column"] or resolved["location_name"].get("suggested_column")
    id_col = next((h for h in header if str(h).strip().casefold() == "location_id"), None)
    if name_col is not None and name_col == id_col:   # the resolver reads a location_id column as the name synonym
        name_col = None
    return cols, name_col, id_col


def analyse(conn, cfg, list_id: str, path: str, *, yield_column: str | None = None,
            name_column: str | None = None) -> dict:
    """The counts, the row lists, the refusals and the writes for `path` against list `list_id` (which exists)."""
    from app.results import integrity

    refusals: list[dict] = []
    analyses = conn.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()[0] or []
    locs = conn.execute("SELECT location_id, name FROM post2020_results WHERE list_id = ? AND location_id >= 0 "
                        "ORDER BY location_id", [list_id]).fetchall()
    out = {"list_id": list_id, "matched": 0, "unmatched": [], "invalid": [], "unfinished": [], "out_of_window": [],
           "new_years": [], "replaced": 0, "rows": [], "writes": [], "refusals": refusals}
    if "ef" not in analyses:
        refusals.append(_refuse(NO_EF, "This list has no emissions-factor analysis, so there is no yield to import."))
        return out
    header, rows = _read(path)
    cols, name_col, id_col = _columns(header, cfg, yield_column, name_column)
    out["out_of_window"] = [{"year": y, "column": c} for y, c in sorted(cols["out_of_window"].items())]
    if out["out_of_window"]:
        refusals.append(_refuse(OUT_OF_WINDOW, "A yield column is for a year outside the supported emissions-factor "
                                "years; nothing was written.", years=[o["year"] for o in out["out_of_window"]]))
    if not cols["by_year"]:
        refusals.append(_refuse(NO_YIELD_COLUMN, "The file has no yield column (yield or yield_YYYY for a supported year)."))
        return out
    if not rows:
        refusals.append(_refuse(EMPTY, "The file has no rows."))
        return out

    names = [(n or "").strip() for _i, n in locs]
    by_name = {(n or "").strip(): int(i) for i, n in locs}
    ids = {int(i) for i, _n in locs}
    use_name = (name_col is not None and len(set(names)) == len(names)
                and all(str(r.get(name_col) or "").strip() for r in rows))
    if not use_name and id_col is None:
        # the whole file is unmatched: never matched by row order
        out["unmatched"] = [{"row": n, "value": None} for n in range(1, len(rows) + 1)]
        refusals.append(_refuse(NO_ROW_KEY, "The rows cannot be matched to the list's locations: add a name column "
                                "naming each location (when the list's names are unique) or a location_id column.",
                                rows=[u["row"] for u in out["unmatched"]]))
        return out

    stored = conn.execute("SELECT location_id, year FROM ef_yield WHERE list_id = ? AND yield_kg_ha IS NOT NULL",
                          [list_id]).fetchall()
    stored_set = {(int(a), int(b)) for a, b in stored}
    stored_years = {b for _a, b in stored_set}
    seen: set[tuple[int, int]] = set()
    state_cache: dict[int, str] = {}
    for n, row in enumerate(rows, start=1):
        if use_name:
            key = str(row.get(name_col) or "").strip()
            loc = by_name.get(key)
        else:
            key = str(row.get(id_col) or "").strip()
            loc = int(key) if key.lstrip("-").isdigit() and int(key) in ids else None
        if loc is None:
            out["unmatched"].append({"row": n, "value": key or None})
            continue
        out["matched"] += 1
        if loc not in state_cache:
            state_cache[loc] = integrity.resolve_object_state(conn, list_id, loc, analysis="ef")
        if state_cache[loc] != integrity.COMPLETE:
            out["unfinished"].append({"row": n, "location_id": loc})
            continue
        if all(row.get(c) is None or str(row.get(c)).strip() == "" for c in cols["by_year"].values()):
            out["invalid"].append({"row": n, "location_id": loc, "year": None, "column": None, "value": "",
                                   "reason": "blank"})
            continue
        for year, col in sorted(cols["by_year"].items()):
            raw = row.get(col)
            if raw is None or str(raw).strip() == "":
                continue
            value = ef_inputs.parse_yield(raw)
            if value is None or (loc, year) in seen:
                out["invalid"].append({"row": n, "location_id": loc, "year": year, "column": col,
                                       "value": str(raw).strip(),
                                       "reason": "duplicate" if value is not None else "invalid"})
                continue
            seen.add((loc, year))
            replaced = (loc, year) in stored_set
            out["replaced"] += int(replaced)
            out["writes"].append((loc, year, value))
            out["rows"].append({"row": n, "location_id": loc, "year": year, "yield_kg_ha": value,
                                "replaces": replaced})
    out["new_years"] = sorted({y for _l, y, _v in out["writes"]} - stored_years)
    for code, items, msg in (
            (NO_ROW_KEY, out["unmatched"], "Some rows match no location of this list."),
            (NO_USABLE_YIELD, [i for i in out["invalid"] if i["reason"] == "blank"],
             "Some matched rows have no yield value in any year column."),
            (INVALID, [i for i in out["invalid"] if i["reason"] != "blank"], "Some yields are not a number above zero with at most "
                                      f"{ef_inputs.YIELD_MAX_DECIMALS} decimals (or repeat a location and year)."),
            (UNFINISHED, out["unfinished"], "Some locations' emissions analysis has not finished.")):
        if items:
            refusals.append(_refuse(code, msg, rows=[i["row"] for i in items]))
    return out
