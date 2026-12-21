# SPDX-License-Identifier: Apache-2.0

"""Owns: the emissions-factor INPUTS read from an uploaded list - the yield columns, the per-location commodity and the
yield bounds the PATCH route shares (pure; no I/O, no imports of app.core / app.results / app.api).
Place: app/ingest/, beside validators.py (the one field-map resolver) which proposes every mapping target.
Public: parse_yield, yield_columns, resolve_commodity, attach_ef_inputs, EF_COMMODITIES, YIELD_MAX_DECIMALS.

The resolver proposes the `crop_yield` and `commodity` columns; this module only turns the proposed columns' cells
into attributes on the feature (`_ef_yield` {year: kg/ha}, `_ef_commodity` {display, code}) and reports each cell it
cannot use through the row warning channel (`_validation_warnings`).
"""
from __future__ import annotations

import math
import re
from decimal import Decimal, InvalidOperation
from typing import Any

YIELD_MAX_DECIMALS = 4
SUPPORTED_YEARS = 6          # the most recent years a yield may be given for, counted back from the latest data year
                             # (2020 to 2025 today, matching ghg.py's factor years)

_YEAR_COLUMN = re.compile(r"^yield[\s_\-]*(\d{4})$", re.IGNORECASE)
_PLAIN_YIELD = re.compile(r"^yield$", re.IGNORECASE)

# MapSPAM 4-character crop code per ef commodity (display name -> code). Names in each supported locale resolve to the
# same row. Coffee has NO row: MapSPAM splits it into arabica and robusta crops, so it is kept as display text.
EF_COMMODITIES: dict[str, tuple[str, str]] = {
    "cocoa": ("Cocoa", "COCO"),
    "palm oil": ("Palm Oil", "OILP"),
    "rubber": ("Rubber", "RUBB"),
    "soy": ("Soy", "SOYB"),
    "sugar cane": ("Sugar Cane", "SUGC"),
}

# Recognised names (per locale) -> key of EF_COMMODITIES, or None for a recognised name that has no crop code.
_NAMES: dict[str, str | None] = {
    # English
    "cocoa": "cocoa", "palm oil": "palm oil", "rubber": "rubber", "soy": "soy", "sugar cane": "sugar cane",
    # Spanish
    "cacao": "cocoa", "aceite de palma": "palm oil", "caucho": "rubber", "soja": "soy",
    "caña de azúcar": "sugar cane",
    # French
    "huile de palme": "palm oil", "caoutchouc": "rubber", "canne à sucre": "sugar cane",
    # Indonesian
    "kakao": "cocoa", "minyak sawit": "palm oil", "karet": "rubber", "kedelai": "soy", "tebu": "sugar cane",
    # Portuguese
    "cacau": "cocoa", "óleo de palma": "palm oil", "borracha": "rubber", "cana-de-açúcar": "sugar cane",
}

# Recognised names that are stored as display text with no crop code (Coffee: arabica/robusta split; the rest are not crops).
_DISPLAY_ONLY = {
    "coffee": "Coffee", "café": "Coffee", "kopi": "Coffee",
    "cattle": "Cattle", "ganado": "Cattle", "bétail": "Cattle", "ternak": "Cattle", "gado": "Cattle",
    "pulp and paper": "Pulp and Paper", "pulpa y papel": "Pulp and Paper", "pâte à papier et papier": "Pulp and Paper",
    "pulp dan kertas": "Pulp and Paper", "celulose e papel": "Pulp and Paper",
    "other": "Other", "otro": "Other", "autre": "Other", "lainnya": "Other", "outro": "Other",
    "multiple": "Multiple", "varios": "Multiple", "multiples": "Multiple",
    "beberapa": "Multiple", "múltiplos": "Multiple",
    "unknown": "Unknown", "desconocido": "Unknown", "inconnu": "Unknown", "tidak diketahui": "Unknown",
    "desconhecido": "Unknown",
}
_CODES = {code: key for key, (_display, code) in EF_COMMODITIES.items()}


def resolve_commodity(value: Any) -> dict | None:
    """{display, code} for a commodity cell, or None when the cell is blank. A name in any supported locale
    (case-insensitive) or an ef MapSPAM code maps to the ef commodity; a recognised non-crop name and any custom text
    are kept as display text with code None."""
    text = " ".join(str(value).split()) if value is not None else ""
    if not text:
        return None
    folded = text.casefold()
    key = _NAMES.get(folded)
    if key is None and text.upper() in _CODES:
        key = _CODES[text.upper()]
    if key is not None:
        display, code = EF_COMMODITIES[key]
        return {"display": display, "code": code}
    return {"display": _DISPLAY_ONLY.get(folded, text), "code": None}


def parse_yield(value: Any) -> float | None:
    """The yield (kg/ha) as given: a finite number > 0 with at most YIELD_MAX_DECIMALS decimals. Anything else
    (blank, non-numeric, <= 0, non-finite, more decimals) is None; a value is never rounded to fit."""
    if value is None or isinstance(value, bool):
        return None
    try:
        d = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    if not d.is_finite() or d <= 0:
        return None
    try:
        exponent = d.normalize().as_tuple().exponent
    except ArithmeticError:                            # an exponent beyond the decimal context (1e999999999)
        return None
    if isinstance(exponent, int) and exponent < -YIELD_MAX_DECIMALS:
        return None
    value = float(d)
    return value if math.isfinite(value) and value > 0 else None   # 1e999 converts to inf, a tiny one to 0.0


def supported_years(latest_year: int) -> list[int]:
    return list(range(latest_year - SUPPORTED_YEARS + 1, latest_year + 1))


def yield_columns(header: list[str], latest_year: int | None, override: str | None = None) -> dict:
    """The yield columns of `header`: {"by_year": {year: column}, "out_of_window": {year: column}, "primary": column|None}.

    A `yield_YYYY` column (any case) is that year's yield; a plain `yield` column is the most recent supported year's.
    An override names ONE column, treated the same way (its year when it carries one, else the latest). Years outside
    the supported window are reported in `out_of_window`, never silently dropped. `primary` is the column the resolver
    publishes for the target (the plain column, else the most recent year's)."""
    out: dict = {"by_year": {}, "out_of_window": {}, "primary": None, "dated_years": []}
    if latest_year is None:
        return out
    window = set(supported_years(latest_year))
    plain: str | None = None
    for col in ([override] if override else list(header)):
        name = str(col).strip()
        m = _YEAR_COLUMN.match(name)
        if m:
            year = int(m.group(1))
            (out["by_year"] if year in window else out["out_of_window"]).setdefault(year, col)
            if year in window:
                out["dated_years"].append(year)
        elif override or _PLAIN_YIELD.match(name):
            plain = plain or col
    out["dated_years"] = sorted(set(out["dated_years"]))
    if plain is not None:
        out["by_year"][latest_year] = plain   # the published primary is the column read (one resolver)
        out["primary"] = plain
    elif out["by_year"]:
        out["primary"] = out["by_year"][max(out["by_year"])]
    return out


def _warn(code: str, message: str, suggestion: str | None = None) -> dict:
    return {"code": code, "severity": "warning", "message": message, "suggestion": suggestion}


def attach_ef_inputs(feats: list, columns: dict, commodity_column: str | None, list_commodity: str | None) -> None:
    """Read each feature's yields and commodity from its own attributes (the uploaded row), in place.

    `columns` is `yield_columns(...)`. A yield cell that is blank sets nothing (the location needs a yield for that
    year); a cell that is not a number, is <= 0 or has more than YIELD_MAX_DECIMALS decimals sets nothing and adds a
    row warning. Commodity: the row's own cell when a column is mapped and the cell is not blank; otherwise the
    list-level value (`lists.commodity`) when there is one; otherwise none."""
    list_value = resolve_commodity(list_commodity)
    for feat in feats:
        yields: dict[int, float] = {}
        for year, col in sorted(columns["by_year"].items()):
            raw = feat.attrs.get(col)
            if raw is None or str(raw).strip() == "":
                continue
            parsed = parse_yield(raw)
            if parsed is None:
                feat.attrs.setdefault("_validation_warnings", []).append(_warn(
                    "EF_YIELD_INVALID",
                    f"yield for {year} ({col!r}) is not a number above zero with at most "
                    f"{YIELD_MAX_DECIMALS} decimals: {str(raw).strip()!r}; no yield is stored for {year}",
                    suggestion="correct the value in the file or add the yield on the results page"))
                continue
            yields[year] = parsed
        if yields:
            feat.attrs["_ef_yield"] = yields
        own = resolve_commodity(feat.attrs.get(commodity_column)) if commodity_column else None
        chosen = own or list_value
        if chosen is not None:
            feat.attrs["_ef_commodity"] = chosen
