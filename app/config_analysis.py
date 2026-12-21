# SPDX-License-Identifier: Apache-2.0

"""Analysis settings: the `analysis:` block of the config.

Loss-year bounds, alerts window, memory budget and its shares, zoom-adaptive limits and the tier ladder,
plus the helpers that resolve the alerts window and the display years from them.
"""
from __future__ import annotations
import math
from datetime import date, datetime, timezone
from pydantic import BaseModel, ConfigDict, Field, model_validator

import app.runtime_settings as runtime_settings


# The positive floor on the two ACTIVE shares. `reserve` stays legal at 0.0 and is excluded
# from the floor: it is a named slot, not an active share, and no bound is derived from it.
# The floor binds exactly the two shares a bound is computed from.
_MIN_ACTIVE_SHARE = 0.01


class MemorySharesConfig(BaseModel):
    """The named shares of the parent memory budget.

    Fractions of `analysis.memory_budget_gb`; the sum must be <= 1.0 (config load fails, naming
    the offending total). `analysis_working_set` and `native_render` are refused below
    `_MIN_ACTIVE_SHARE = 0.01`, so a zero share, which would make every `/grid` request fail, cannot
    be represented. `reserve` is a named slot (shipped 0.0) so a future memory-limited feature needs
    no new top-level knob; it is never the source of a bound.
    """

    model_config = ConfigDict(extra="ignore")
    analysis_working_set: float = 0.75
    native_render: float = 0.25
    reserve: float = 0.0

    @model_validator(mode="after")
    def _check_shares(self) -> "MemorySharesConfig":
        total = self.analysis_working_set + self.native_render + self.reserve
        for name, value in (
            ("analysis_working_set", self.analysis_working_set),
            ("native_render", self.native_render),
            ("reserve", self.reserve),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(
                    f"analysis.memory_shares.{name} must be a number, got {value!r}"
                )
            if not math.isfinite(float(value)):
                raise ValueError(
                    f"analysis.memory_shares.{name} must be finite, got {value!r}"
                )
            if not (0.0 <= value <= 1.0):
                raise ValueError(
                    f"analysis.memory_shares.{name} must be in [0,1], got {value}"
                )
        if total > 1.0:
            raise ValueError(
                "analysis.memory_shares sum to "
                f"{total:.2f}, which exceeds 1.0 (analysis_working_set={self.analysis_working_set}, "
                f"native_render={self.native_render}, reserve={self.reserve})"
            )
        # A percentage floor bounds a RATIO; reserve stays 0.0.
        for name in ("analysis_working_set", "native_render"):
            value = float(getattr(self, name))
            if value < _MIN_ACTIVE_SHARE:
                raise ValueError(
                    f"analysis.memory_shares.{name} is {value}, below the minimum active "
                    f"share {_MIN_ACTIVE_SHARE}"
                )
        return self


class ZoomAdaptiveConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    enabled: bool = True
    baseline_zoom: int = 12
    native_zoom: int = 19
    step_mult: float = 2.0
    refine_cap: float = 16.0
    max_cells_ceiling: int = 200000

    @model_validator(mode="after")
    def _check_zoom_curve(self) -> "ZoomAdaptiveConfig":
        if self.baseline_zoom < 0:
            raise ValueError("analysis.zoom_adaptive.baseline_zoom must be >= 0")
        if self.native_zoom < self.baseline_zoom:
            raise ValueError(
                "analysis.zoom_adaptive.native_zoom must be >= "
                "analysis.zoom_adaptive.baseline_zoom"
            )
        if self.step_mult < 1.0:
            raise ValueError("analysis.zoom_adaptive.step_mult must be >= 1.0")
        if self.refine_cap < 1.0:
            raise ValueError("analysis.zoom_adaptive.refine_cap must be >= 1.0")
        if self.max_cells_ceiling <= 0:
            raise ValueError("analysis.zoom_adaptive.max_cells_ceiling must be > 0")
        return self


class AnalysisConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    loss_year_min: int = 2021                     # tcl_year > 20
    loss_year_max: int = 2025
    alerts_start_date: str = "auto"
    alerts_end_date: str = "auto"
    alerts_start_floor: str = "2026-01-01"
    none_floor_ha: float = 0.01
    mixed_threshold: float = 0.5
    # Area-cutoff guard: the working-set memory budget. The 2.0 GB default matches the recommended
    # minimum. Raising it (e.g. to 3.0) is a one-line config edit.
    memory_budget_gb: float = 2.0
    # The RECOMMENDED MINIMUM allocation is read-only text sourced from config, never from the runtime
    # overlay and never from the page. None means the provisional 2.0 GB (runtime_settings.APP_MIN_GB_DEFAULT);
    # a number here is a measured value. The allocation warning compares against whichever applies.
    # The OS reserve stays editable.
    app_min_gb: float | None = None
    # near-state threshold: est >= near_fraction * budget => "near" advisory state.
    budget_near_fraction: float = 0.8
    # Harmonized-grid response cap (max AOI-intersecting cells emitted after level-of-detail reduction).
    grid_max_cells: int = 40000
    # Tier-pyramid controls. The full factor set is [1, 8, 16, 125, 960, 7500, 60000], written as a
    # literal list (finest first) rather than derived by arithmetic. The default ladder is the four
    # finest factors [1, 8, 16, 125]; [960, 7500, 60000] are opt-in, because the target envelope is
    # Docker with <= 2 GB RAM and the three coarsest tiers must be requested explicitly. A band whose
    # tier is not enabled resolves to the COARSEST ENABLED tier (a defined fallback, not an error):
    # with this default, bands z0-8 resolve to 125. The enabled ladder is read through
    # `tier_contract.materialisation_factors`.
    tier_factor_ladder: list[int] = Field(
        default_factory=lambda: [1, 8, 16, 125]
    )
    zoom_adaptive: ZoomAdaptiveConfig = Field(default_factory=ZoomAdaptiveConfig)
    # One parent budget, named shares. Fractions of memory_budget_gb; a sum > 1.0 is refused at load.
    # Shares are read-only and derived: never overlay-writable, no edit control, no pending value, no
    # write path. Changing a share is a config.yaml edit plus a restart.
    memory_shares: MemorySharesConfig = Field(default_factory=MemorySharesConfig)

    @model_validator(mode="after")
    def _check_loss_year_bounds(self) -> "AnalysisConfig":
        if self.loss_year_max < self.loss_year_min:
            raise ValueError(
                f"loss_year_max ({self.loss_year_max}) must be >= "
                f"loss_year_min ({self.loss_year_min})")
        return self

    @model_validator(mode="after")
    def _check_app_min_gb(self) -> "AnalysisConfig":
        # The recommended minimum must be a positive finite GB value; a zero, negative or NaN value
        # would silently make the warning and the shown minimum wrong.
        if self.app_min_gb is not None:
            from app import runtime_settings

            try:
                self.app_min_gb = runtime_settings.validate_positive_gb(self.app_min_gb)
            except ValueError as exc:
                raise ValueError(f"analysis.app_min_gb: {exc}") from exc
        return self

    @model_validator(mode="after")
    def _check_threshold_bounds(self) -> "AnalysisConfig":
        if not (0.0 <= self.mixed_threshold <= 1.0):
            raise ValueError(
                f"analysis.mixed_threshold must be in [0,1], got {self.mixed_threshold}"
            )
        if self.none_floor_ha < 0:
            raise ValueError(
                f"analysis.none_floor_ha must be >= 0, got {self.none_floor_ha}"
            )
        return self

    @model_validator(mode="after")
    def _check_budget_bounds(self) -> "AnalysisConfig":
        runtime_settings.validate_memory_budget_gb(self.memory_budget_gb)
        if not (0.0 < self.budget_near_fraction <= 1.0):
            raise ValueError(
                "analysis.budget_near_fraction must be in (0,1], "
                f"got {self.budget_near_fraction}"
            )
        if self.grid_max_cells <= 0:
            raise ValueError(
                "analysis.grid_max_cells must be > 0, "
                f"got {self.grid_max_cells}"
            )
        if self.zoom_adaptive.max_cells_ceiling < self.grid_max_cells:
            raise ValueError(
                "analysis.zoom_adaptive.max_cells_ceiling must be >= analysis.grid_max_cells"
            )
        # Derived-level positive floor, checked where the parent and the shares are both visible. The
        # share-level floor (>= 0.01) bounds a RATIO, and no ratio bounds a count without its parent: a
        # legal parent of a few hundred bytes with a legal 0.01 share would still yield
        # render_budget_bytes == 0. This check makes `render_budget_bytes > 0` and `binding_cells > 0`
        # unreachable violations for any loadable config. Both refuse with the derived byte figure named.
        from app.runtime_settings import BYTES_PER_RENDER_CELL, _cells_denominator

        _parent_bytes = int(self.memory_budget_gb * 1024**3)
        _native_derived = int(_parent_bytes * self.memory_shares.native_render)
        if _native_derived < int(BYTES_PER_RENDER_CELL):
            raise ValueError(
                "analysis.memory_shares.native_render affords fewer than one render cell: "
                f"int({_parent_bytes} x {self.memory_shares.native_render}) = {_native_derived} "
                f"bytes < BYTES_PER_RENDER_CELL ({int(BYTES_PER_RENDER_CELL)})"
            )
        _analysis_derived = int(_parent_bytes * self.memory_shares.analysis_working_set)
        if _analysis_derived < _cells_denominator():
            raise ValueError(
                "analysis.memory_shares.analysis_working_set affords fewer than one analysis "
                f"cell: int({_parent_bytes} x {self.memory_shares.analysis_working_set}) = "
                f"{_analysis_derived} bytes < {_cells_denominator()} (BYTES_PER_CELL x N_DATASETS)"
            )
        return self

    @model_validator(mode="after")
    def _check_tier_bounds(self) -> "AnalysisConfig":
        if not self.tier_factor_ladder:
            raise ValueError("analysis.tier_factor_ladder must be non-empty")

        # Deferred (a function-local import) to keep this module's import closure small: only this validator
        # needs the tier-contract coarsening-step constant, so `app.tier_contract` is not pulled in whenever
        # `app.config` is imported. This is a closure-size choice, not a cycle guard: `app.tier_contract`
        # imports `app.config` only lazily (inside its vizgrid validator) and under TYPE_CHECKING, and imports
        # `app.core.footprint` only lazily inside `_lattice()`, so a top-level import here would close no cycle.
        from app.tier_contract import COARSEN_STEP as TIER_COARSEN_STEP

        step = int(TIER_COARSEN_STEP)
        if step < 2:
            raise ValueError(f"invalid tier_contract.COARSEN_STEP={step}; expected >= 2")

        for factor in self.tier_factor_ladder:
            if not isinstance(factor, int) or isinstance(factor, bool):
                raise ValueError(
                    "analysis.tier_factor_ladder entries must be int (not bool), "
                    f"got {factor!r}"
                )
            if factor < 1:
                raise ValueError(
                    "analysis.tier_factor_ladder factor must be >= 1, "
                    f"got {factor}"
                )
        if len(set(self.tier_factor_ladder)) != len(self.tier_factor_ladder):
            raise ValueError(
                "analysis.tier_factor_ladder must have no duplicates, "
                f"got {self.tier_factor_ladder}"
            )
        return self


def resolve_alerts_window(
    analysis: AnalysisConfig,
    derived_floor: str | None = None,
    derived_stamp: str | None = None,
    today: date | str | None = None,
) -> dict:
    """Resolve [start,end] + modes, enforcing floor<=start<=end<=stamp (fail-loud).
    Returns {'start_date','start_mode','end_date','end_mode','start_source','end_source',
    'confidence_min'} (ISO strings + int).

    An "auto" end is OPEN: it ends at the alerts coverage date (a declared manifest/store maximum or
    the publisher's content date), or at the run date (UTC calendar date, or the injected `today`)
    when no tier declares one. The stored mode distinguishes those: 'open' when the coverage chain
    answered, 'open_run_date' when it did not. Every explicit configured end is 'custom', even one
    equal to the coverage/run date, so a reader can always tell a chosen date from the default.
    `*_source` says WHICH tier produced the bound: 'declared' (a date the data supplied), 'open' (the
    run date, no data bound), or 'custom' (an explicit configured date).
    Raises ValueError on any bound violation."""
    config_floor = analysis.alerts_start_floor        # configured floor, e.g. "2026-01-01"
    # effective floor: derived metadata wins, but NEVER below the configured floor (clamp up)
    if derived_floor is not None:
        effective_floor = max(derived_floor, config_floor)   # ISO strings sort == date order
    else:
        effective_floor = config_floor
    if derived_stamp is not None:
        effective_stamp = derived_stamp
    else:
        run_date = today if today is not None else datetime.now(timezone.utc).date()
        effective_stamp = (date.fromisoformat(run_date) if isinstance(run_date, str)
                           else run_date).isoformat()

    start = effective_floor if analysis.alerts_start_date == "auto" else analysis.alerts_start_date
    start_mode = "auto" if analysis.alerts_start_date in ("auto", effective_floor) else "custom"
    if analysis.alerts_end_date == "auto":
        end = effective_stamp
        end_mode = "open" if derived_stamp is not None else "open_run_date"
    else:
        end = analysis.alerts_end_date
        end_mode = "custom"
    # WHICH tier produced each bound (additive; modes above keep their existing vocabulary).
    start_source = "custom" if start_mode == "custom" else (
        "declared" if derived_floor is not None else "config")
    end_source = "custom" if end_mode == "custom" else (
        "declared" if derived_stamp is not None else "open")
    f, s, e, st = (date.fromisoformat(x) for x in (effective_floor, start, end, effective_stamp))
    if not (f <= s <= e <= st):
        raise ValueError(
            f"alerts window out of bounds: floor={effective_floor} start={start} "
            f"end={end} stamp={effective_stamp}")
    return {"start_date": start, "start_mode": start_mode,
            "end_date": end, "end_mode": end_mode,
            "start_source": start_source, "end_source": end_source,
            "confidence_min": 3}


def loss_years(analysis: "AnalysisConfig") -> list[int]:
    """The ONE post-2020 display-year list, derived from config bounds.
    Single source: analysis.loss_year_min..loss_year_max inclusive.
    Centralized so no module hardcodes a year list."""
    return list(range(analysis.loss_year_min, analysis.loss_year_max + 1))
