# SPDX-License-Identifier: Apache-2.0

"""Dominant-driver rule. Single source of truth; applied to location
rows AND the aggregate. No dataset access."""

DRIVER_KEYS = [
    "perm_agric", "hard_commod", "shift_cult", "logging",
    "wildfire", "settle_infra", "other_nat",
]
DRIVER_LABELS = {
    "perm_agric":   "Permanent agriculture",
    "hard_commod":  "Hard commodities",
    "shift_cult":   "Shifting cultivation",
    "logging":      "Logging",
    "wildfire":     "Wildfire",
    "settle_infra": "Settlements & infrastructure",
    "other_nat":    "Other natural disturbances",
}
DRIVER_COLUMNS = [f"driver_{k}_ha" for k in DRIVER_KEYS]  # matches DuckDB columns

TIE_EPSILON = 1e-9   # exact-tie tolerance for top-2 driver areas (hectares)

def dominant_driver(driver_areas: dict[str, float], floor_ha: float = 0.01,
                    mixed_threshold: float = 0.5) -> dict:
    """Apply the dominant-driver rule. `driver_areas` maps DRIVER_KEYS -> ha (None/NaN -> 0).
    Returns {dominant_driver, dominant_driver_key, dominant_share,
             is_mixed, is_none, is_tie}.
      total < floor_ha            -> 'None detected'
      exact top-2 tie             -> 'Mixed (tie)'
      max_share > mixed_threshold -> '<Label> · NN%'
      else                        -> 'Mixed · top: <Label> NN%'
    `dominant_share` is a fraction 0..1 (None only for 'None detected';
    for a tie it is the top share, e.g. 0.5 for a 2-way tie).
    `dominant_driver_key` is the winning DRIVER_KEYS member so the FE can
    localize the line; it is None for 'None detected' and for 'Mixed (tie)'.
    The composed English `dominant_driver` string is UNCHANGED (CSV/export path
    and non-display fallback)."""
    vals = {k: (driver_areas.get(k) or 0.0) for k in DRIVER_KEYS}
    total = sum(v for v in vals.values() if v > 0)
    if total <= 0.0 or total < floor_ha:
        return {"dominant_driver": "None detected", "dominant_driver_key": None,
                "dominant_share": None,
                "is_mixed": False, "is_none": True, "is_tie": False}
    ordered = sorted(vals.values(), reverse=True)
    top1, top2 = ordered[0], ordered[1]
    is_tie = top1 > 0 and abs(top1 - top2) < TIE_EPSILON
    top_key = max(DRIVER_KEYS, key=lambda k: vals[k])
    share = vals[top_key] / total
    label = DRIVER_LABELS[top_key]
    pct = round(share * 100)
    if is_tie:
        return {"dominant_driver": "Mixed (tie)", "dominant_driver_key": None,
                "dominant_share": share,
                "is_mixed": True, "is_none": False, "is_tie": True}
    if share > mixed_threshold:
        return {"dominant_driver": f"{label} · {pct}%", "dominant_driver_key": top_key,
                "dominant_share": share,
                "is_mixed": False, "is_none": False, "is_tie": False}
    return {"dominant_driver": f"Mixed · top: {label} {pct}%", "dominant_driver_key": top_key,
            "dominant_share": share,
            "is_mixed": True, "is_none": False, "is_tie": False}