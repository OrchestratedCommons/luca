# SPDX-License-Identifier: Apache-2.0

"""Map-rendering settings: `viz_worker:`, `ui:` (render bands) and `viz:` (global grid store).

The background viz worker, the zoom-band table with its load-time invariants, and the global grid store keys.
"""
from __future__ import annotations
import math
from typing import Literal, Mapping
from pydantic import BaseModel, ConfigDict, Field, model_validator


class VizWorkerConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    enabled: bool = True
    # Must be > 0 for the drain loop to be scheduled (app.api.main starts the loop only when
    # poll_interval_s > 0). The default is a positive interval so an enabled worker actually runs;
    # `enabled: false` is the one explicit way to turn the worker off.
    poll_interval_s: int = 30
    batch_limit: int = 8
    max_concurrent_locations: int = 1
    # Staleness watchdog: `stale_processing_timeout_s` is the absolute ceiling of the size-scaled
    # freeze threshold. The other three keys define the size scaling: threshold_s = min(ceiling,
    # max(floor, ceil(stale_multiplier * est_bytes / stale_bytes_per_s))).
    stale_processing_timeout_s: int = 1800
    stale_bytes_per_s: int = 3550
    stale_multiplier: int = 4
    stale_floor_s: int = 300
    per_location_timeout_s: int = 600
    reclaim_on_startup: bool = True

    @model_validator(mode="after")
    def _validate(self) -> "VizWorkerConfig":
        if self.poll_interval_s < 0:
            raise ValueError(
                f"viz_worker.poll_interval_s must be >= 0, got {self.poll_interval_s}"
            )
        # Self-consistency: `enabled: true` alongside a non-scheduling interval reads as
        # ON while silently meaning OFF. Fail loudly instead.
        if self.enabled and self.poll_interval_s == 0:
            raise ValueError(
                "viz_worker.enabled is true but poll_interval_s is 0, which never "
                "schedules the drain loop (the worker would be enabled-but-dark). Set a "
                "positive poll_interval_s, or set viz_worker.enabled: false to disable "
                "the worker explicitly."
            )
        if self.batch_limit < 1:
            raise ValueError(f"viz_worker.batch_limit must be >= 1, got {self.batch_limit}")
        if self.max_concurrent_locations != 1:
            raise ValueError(
                "viz_worker.max_concurrent_locations must be 1; parallel drain is "
                f"not implemented, got {self.max_concurrent_locations}"
            )
        if self.stale_processing_timeout_s < 0:
            raise ValueError(
                "viz_worker.stale_processing_timeout_s must be >= 0, "
                f"got {self.stale_processing_timeout_s}"
            )
        if self.stale_bytes_per_s <= 0:
            raise ValueError(
                "viz_worker.stale_bytes_per_s must be > 0, "
                f"got {self.stale_bytes_per_s}"
            )
        if self.stale_multiplier < 1:
            raise ValueError(
                "viz_worker.stale_multiplier must be >= 1, "
                f"got {self.stale_multiplier}"
            )
        if self.stale_floor_s < 0:
            raise ValueError(
                "viz_worker.stale_floor_s must be >= 0, "
                f"got {self.stale_floor_s}"
            )
        if self.per_location_timeout_s < 0:
            raise ValueError(
                f"viz_worker.per_location_timeout_s must be >= 0, got {self.per_location_timeout_s}"
            )
        return self


# ────────────────────────────────────────────────────────────────────────────────
# Tiered rendering: band schema, invariants and selection.
# Every physical constant this arithmetic depends on has exactly ONE declaration per language
# layer, read by every consumer (validator, renderer, test) and recomputed by none. The Python
# declarations below are authoritative; the TypeScript mirrors live in web/src/lib/renderBands.ts
# and are joined to these by a build-failing parity test.
#
# The band table: seven rows partitioning the zoom range, with the aggregation column drawn from
# the factor set [1, 8, 16, 125, 960, 7500, 60000] and cell_px = 4 (CSS px) on all seven.
# Finest-first order, matching the ascending tier ladder. Native resolution is reached at the top
# zoom band (z16-22).
RENDER_BAND_DEFAULTS: list[dict] = [
    {"zoom_min": 16, "zoom_max": 22, "agg": 1, "cell_px": 4},
    {"zoom_min": 13, "zoom_max": 15, "agg": 8, "cell_px": 4},
    {"zoom_min": 12, "zoom_max": 12, "agg": 16, "cell_px": 4},
    {"zoom_min": 9, "zoom_max": 11, "agg": 125, "cell_px": 4},
    {"zoom_min": 6, "zoom_max": 8, "agg": 960, "cell_px": 4},
    {"zoom_min": 3, "zoom_max": 5, "agg": 7500, "cell_px": 4},
    {"zoom_min": 0, "zoom_max": 2, "agg": 60000, "cell_px": 4},
]

# One declared value per layer; no consumer recomputes it.
PROJECTION_M_PER_PX_Z0_DEFAULT: float = 156543.03
HYSTERESIS_ZOOM_DEFAULT: float = 0.5

# The global grid's default tier set, native first. `/api/meta` reads the same name, so the config
# default and the published default cannot drift.
VIZ_TIER_FACTOR_DEFAULTS: tuple[int, ...] = (1, 8, 16, 64)

# The declared zoom domain the bands must exactly partition (check 2b). It has no YAML key on
# purpose: it is a fixed property of the supported map, not a setting.
SUPPORTED_ZOOM_DOMAIN: tuple[int, int] = (0, 22)

# The divisor modulus for check 3a's "divides the gcd" predicate:
# gcd(GRID_COLS, GRID_ROWS) = gcd(3,600,000, 1,800,000) = 1,800,000. The TypeScript mirror lives
# in web/src/lib/renderBands.ts and is kept in step by the parity test. It is not GRID_ROWS: it
# numerically equals GRID_ROWS on this grid, which is a property of the grid, not of the rule.
GRID_GCD_MODULUS: int = 1_800_000


class RenderBand(BaseModel):
    """One row of ui.render_bands: four numeric columns, nothing else.

    Fields are floats (JSON numbers) so that integrality, order and in-domain bounds are
    checked in the validator (check 2a) rather than coerced by pydantic's int typing, which
    would silently truncate a non-integer bound. Aggregation values are validated as positive
    integers dividing the native-grid gcd in check 3a.

    `disabled` is a derived, never-configured flag: it marks a band whose agg is not in the
    enabled ladder (e.g. 960/7500/60000 under the default `[1,8,16,125]`), and is served only by
    `/api/meta` so the client takes the collapse-to-coarsest-enabled behaviour from the server
    rather than duplicating the rule. It defaults to False and `extra=forbid` rejects a YAML
    `disabled:` key; the meta handler sets it per band.
    """

    model_config = ConfigDict(extra="forbid")
    zoom_min: float
    zoom_max: float
    agg: float
    cell_px: float
    disabled: bool = False


def _is_integer(value: object) -> bool:
    """True iff value is a non-bool number with an integral value."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return float(value).is_integer()


def _fmt_int(value: float) -> str:
    """Format an integral float as an int for messages ('14' not '14.0')."""
    if float(value).is_integer():
        return str(int(value))
    return str(value)

def _validate_render_bands(bands: list[RenderBand], *, hysteresis_zoom: float, projection_m_per_px_z0: float) -> None:
    """The six load-time checks on the band table. Fail loud; refuse rather than degrade.

    Called by UiConfig's validator. Reads the native resolution from app.core.footprint,
    never an inline literal.
    """
    from app.core import footprint  # lazy: avoids the datasets ↔ config import cycle

    domain_lo, domain_hi = SUPPORTED_ZOOM_DOMAIN

    # ---- check 1: cell_px >= 1 ----
    for b in bands:
        if b.cell_px < 1:
            raise ValueError(
                f"ui.render_bands band {_fmt_int(b.zoom_min)}-{_fmt_int(b.zoom_max)}: cell_px must be >= 1, got {b.cell_px}"
            )

    # ---- check 2a: well-formedness — integral, ordered, in-domain bounds ----
    for b in bands:
        if not _is_integer(b.zoom_min):
            raise ValueError(
                f"ui.render_bands: zoom_min must be an integer, got {b.zoom_min!r} (check 2a)"
            )
        if not _is_integer(b.zoom_max):
            raise ValueError(
                f"ui.render_bands: zoom_max must be an integer, got {b.zoom_max!r} (check 2a)"
            )
        if b.zoom_min > b.zoom_max:
            raise ValueError(
                f"ui.render_bands band {_fmt_int(b.zoom_min)}-{_fmt_int(b.zoom_max)}: zoom_min must be <= zoom_max (check 2a)"
            )
        if not (domain_lo <= b.zoom_min <= b.zoom_max <= domain_hi):
            raise ValueError(
                f"ui.render_bands band {_fmt_int(b.zoom_min)}-{_fmt_int(b.zoom_max)}: bounds must lie within "
                f"SUPPORTED_ZOOM_DOMAIN {SUPPORTED_ZOOM_DOMAIN} (check 2a)"
            )

    # ---- check 2b: every integer zoom in the domain matches exactly one band ----
    for z in range(domain_lo, domain_hi + 1):
        matches = [b for b in bands if b.zoom_min <= z < b.zoom_max + 1]
        if len(matches) != 1:
            raise ValueError(
                f"ui.render_bands: zoom {z} must match exactly one band, got {len(matches)} "
                f"(check 2b — a gap or overlap in the partition)"
            )

    # ---- check 3a: every agg is a positive integer DIVIDING the native-grid gcd ----
    for b in bands:
        if not (_is_integer(b.agg) and int(b.agg) >= 1 and GRID_GCD_MODULUS % int(b.agg) == 0):
            raise ValueError(
                f"ui.render_bands band {_fmt_int(b.zoom_min)}-{_fmt_int(b.zoom_max)}: agg {b.agg} does not divide "
                f"the native-grid gcd ({GRID_GCD_MODULUS}) (check 3a)"
            )

    # ---- check 4: numeric-only columns (pydantic typing + finite) ----
    for b in bands:
        for name, value in (("zoom_min", b.zoom_min), ("zoom_max", b.zoom_max),
                            ("agg", b.agg), ("cell_px", b.cell_px)):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"ui.render_bands: {name} must be a number, got {value!r} (check 4)")

    # ---- check 5: hysteresis_zoom >= 0 and finite ----
    if not isinstance(hysteresis_zoom, (int, float)) or isinstance(hysteresis_zoom, bool):
        raise ValueError(f"ui.hysteresis_zoom must be a number, got {hysteresis_zoom!r}")
    if hysteresis_zoom < 0:
        raise ValueError(
            f"ui.hysteresis_zoom must be >= 0, got {hysteresis_zoom} (check 5)"
        )

    # ---- check 6: derived-footprint floor, in CSS px. The refusal names
    # EVERY offending band (and both numbers per band), not merely the first.
    native_resolution_m = footprint.RESOLUTION_M  # read, never re-declared
    check6_violations: list[str] = []
    for b in bands:
        derived = b.agg * native_resolution_m / (projection_m_per_px_z0 / 2 ** b.zoom_min)
        if derived < b.cell_px:
            check6_violations.append(
                f"band {_fmt_int(b.zoom_min)}-{_fmt_int(b.zoom_max)}: derived footprint {derived:.4f} CSS px "
                f"< cell_px {b.cell_px}"
            )
    if check6_violations:
        raise ValueError(
            "ui.render_bands fails check 6 (derived-footprint floor, invariant 4): "
            + "; ".join(check6_violations)
        )


class UiConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    show_eudr_badge: bool = False   # display-only EUDR badge on the POST-2020 tab; no effect on analysis or export
    # The one folder saved map configurations (.mpky files) live in: a POSIX path or a Windows drive path.
    # None => `map-configurations` beside datasets.source_store_path.
    map_configurations_dir: str | None = None
    # ── Tiered-rendering surface (served to the client through /api/meta) ──
    # render_bands: the band table, four numeric columns, nothing else.
    # Absent (config omits the key) => the documented default; present-and-invalid => refused at load.
    render_bands: list[RenderBand] = Field(
        default_factory=lambda: [RenderBand(**b) for b in RENDER_BAND_DEFAULTS]
    )
    ef_palette_anchor: Literal["absolute", "latest"] = "absolute"   # eftcl year palette: fixed calendar ramp or latest-year-relative
    hysteresis_zoom: float = HYSTERESIS_ZOOM_DEFAULT   # configurable, not a literal; default 0.5
    projection_m_per_px_z0: float = PROJECTION_M_PER_PX_Z0_DEFAULT  # one Python declaration

    @model_validator(mode="after")
    def _check_render_bands(self) -> "UiConfig":
        _validate_render_bands(
            self.render_bands,
            hysteresis_zoom=self.hysteresis_zoom,
            projection_m_per_px_z0=self.projection_m_per_px_z0,
        )
        return self


class VizConfig(BaseModel):
    """The global grid store's keys. Three of the four are restart-bound; `grid_store_max_gb` is live.

    The global grid store is the map path, so these keys always apply. `tier_factors` is the global
    grid's tier set, read only through `tier_contract.vizgrid_tier_factors` (it is not the
    analysis pyramid's ladder).

    Three of the keys are each read at one place:
    - `jit_workers` (>= 1) is the on-demand calculation executor's thread count, read at executor start
      (`vizgrid.start_executor`), which happens once per process in the lifespan;
    - `jit_cache_mb` (> 0) is the job table's RAM cap in MiB, read at every insert;
    - `grid_store_max_gb` (> 0) is the map store's own size limit in GiB, read at every pass. It is the
      ONE key that is NOT restart-bound: the runtime overlay's `viz.grid_store_max_gb` (written by
      `PUT /api/settings/map-data/limit`, merged by load_config beside `max_cells_ceiling`) wins over
      this value, so a saved limit applies to every pass that starts after the save. Lowering it
      evicts nothing; the next publish is refused.

    Checked at load: every factor divides the native-grid gcd (the same check as for render bands), every
    factor divides 64 or is divided by 64 (so a footprint is a union of whole cells of every tier <= 64),
    and every factor is <= 65,535 (the u32 lane bound). The checks live in `tier_contract`, next to the
    code that reads the factors.
    """

    model_config = ConfigDict(extra="ignore")
    jit_workers: int = 2
    tier_factors: list[int] = Field(default_factory=lambda: list(VIZ_TIER_FACTOR_DEFAULTS))
    jit_cache_mb: int = 256
    grid_store_max_gb: float = 2.0

    @model_validator(mode="before")
    @classmethod
    def _refuse_bool_factors(cls, data: object) -> object:
        # pydantic coerces `True` to 1 in a `list[int]`, which would silently turn a YAML boolean into a
        # tier. Refuse it on the RAW input, before coercion, so the entry never becomes a factor.
        raw = data.get("tier_factors") if isinstance(data, Mapping) else data
        if isinstance(raw, (list, tuple)):
            for value in raw:
                if isinstance(value, bool):
                    raise ValueError(
                        f"viz.tier_factors entries must be int (not bool), got {value!r}"
                    )
        return data

    @model_validator(mode="before")
    @classmethod
    def _refuse_bool_numbers(cls, data: object) -> object:
        # pydantic coerces `True` to 1 / 1.0 for the three numbers, which would silently turn a YAML
        # boolean into a thread count, a cap or a size limit. Refuse it on the RAW input.
        if isinstance(data, Mapping):
            for key in ("jit_workers", "jit_cache_mb", "grid_store_max_gb"):
                if isinstance(data.get(key), bool):
                    raise ValueError(f"viz.{key} must be a number (not bool), got {data[key]!r}")
        return data

    @model_validator(mode="after")
    def _check_tier_factors(self) -> "VizConfig":
        from app.tier_contract import validate_vizgrid_tier_factors  # lazy: see AnalysisConfig._check_tier_bounds

        validate_vizgrid_tier_factors(self.tier_factors)
        return self

    @model_validator(mode="after")
    def _check_jit_and_limit(self) -> "VizConfig":
        """The three numeric keys, each checked at load so a bad value fails loudly, never silently."""
        if int(self.jit_workers) < 1:
            raise ValueError(f"viz.jit_workers must be >= 1, got {self.jit_workers!r}")
        if int(self.jit_cache_mb) <= 0:
            raise ValueError(f"viz.jit_cache_mb must be > 0, got {self.jit_cache_mb!r}")
        if not math.isfinite(float(self.grid_store_max_gb)) or float(self.grid_store_max_gb) <= 0:
            raise ValueError(
                f"viz.grid_store_max_gb must be a finite number > 0, got {self.grid_store_max_gb!r}"
            )
        return self
