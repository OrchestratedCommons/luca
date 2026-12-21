# SPDX-License-Identifier: Apache-2.0

"""app.results.area_check — the area-reconciliation predicate, single-sourced.

A produced AOI has an ANALYTIC area that is independent of how the pipeline MEASURES it:
a disc of radius r is exactly pi*r^2, an annulus is the difference of two such discs
(`app.ingest.geometry_build.area_ha_from_radius_m` owns that formula). The measured area is
something else entirely — the sum of `pixel_area` over a center-in raster clip
(`app.core.engine`). When the two cannot be reconciled, the displayed number is one the
system cannot vouch for.

Design rule: a computed value the system cannot reconcile is VISIBLY MARKED, never silently
displayed.

ONE threshold comparison, THREE consumers:
  - `app.core.engine` finalizers      -> the fail-loud WARNING
  - `app.api.routers.lists`           -> the per-row served verdict
  - `app.api.routers.detail`          -> the detail-payload verdict
Single-sourcing it is what guarantees the log and the user-visible mark can never disagree
about which values are unreconciled.

Layer note: this module sits in `app.results` (not `app.core`) deliberately — the overlay
import fence forbids the literal `app.core` in `app/api/routers/lists.py`, and `app.core`
importing `app.results` is the already-sanctioned direction (cf. `app.results.drivers`).
It has NO imports of its own: pure arithmetic on a fraction and a threshold.
"""
from __future__ import annotations

# Fail-safe threshold, used ONLY when a caller has no resolvable config (unit-test callers,
# older call sites). The OPERATIVE value is `IngestConfig.aoi_area_check_warn_pct`, read from
# configuration. Having a fallback means the check is never silently skipped.
AREA_CHECK_WARN_PCT_FALLBACK = 0.10


def warn_pct(cfg) -> float:
    """Resolve `ingest.aoi_area_check_warn_pct` from a config, else the fail-safe fallback."""
    try:
        pct = float(cfg.ingest.aoi_area_check_warn_pct)
    except Exception:  # noqa: BLE001 — a cfg-less caller must still get a usable threshold
        return AREA_CHECK_WARN_PCT_FALLBACK
    return pct if pct > 0 else AREA_CHECK_WARN_PCT_FALLBACK


def is_not_reconciled(deviation, threshold: float) -> bool:
    """True when a measured area cannot be reconciled with its analytic target.

    `deviation` is the SIGNED fraction (measured - target)/target, or None when there is no
    analytic target at all. None => False: absence of a target is NOT evidence of a wrong
    number, and a row with nothing to reconcile against must never be marked.
    """
    if deviation is None:
        return False
    try:
        deviation = float(deviation)
    except (TypeError, ValueError):
        return False
    if deviation != deviation:            # NaN — unreconcilable, but not evidence either way
        return False
    return abs(deviation) > threshold


def verdict(row: dict, cfg) -> bool:
    """`is_not_reconciled` for a result row dict — the shape both API routers hold."""
    return is_not_reconciled(row.get("area_deviation"), warn_pct(cfg))
