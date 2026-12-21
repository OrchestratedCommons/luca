# SPDX-License-Identifier: Apache-2.0

"""The tier geometry contract: the global lattice and the coarsening factors that every viz tier nests on.
This module stays import-light so request paths can use it without pulling in the dataset readers.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, Sequence

# Single source for tier coarsening geometry.
# Any factor chain used for bottom-up summarization must nest on this step.
COARSEN_STEP = 4

# ── the global lattice ────────────────────────────────────────────────────────────────────────────────────
# Origin (-180, +90), pitch = one native px. Derived from the one declared resolution (`footprint.RESOLUTION_M`
# / `footprint.METERS_PER_DEGREE`) — never re-declared.
#
# The derivation is deferred (module `__getattr__`, PEP 562) for a concrete reason: this module is a pure
# contract that `app.api.routers.lists` and the viz-status closure import, and `app.core.footprint` pulls
# `app.core.datasets`, `app.core.secretstore` and `app.core.sourceconfig` with it — an import-graph fence
# (tests/api/test_overlays.py) refuses that closure. Reading one of these three names imports footprint at that
# moment; nothing on a request path reads them.
# Native cell (r, c) covers lon [-180 + c*pitch, ... + pitch) and lat (90 - (r+1)*pitch, 90 - r*pitch].
#
# One derivation fills all three names (`_lattice`, below). PEP 562 `__getattr__` answers only attribute
# access on the module object (`tc.LATTICE_ROWS`, `from app.tier_contract import LATTICE_ROWS`); a bare
# global lookup inside this module's own functions is answered by `globals()` instead, so a function that
# read one of these names directly would raise NameError in a process that had not already from-imported
# it. The math functions therefore read the trio through `_lattice()` and never as bare globals.
_LATTICE_NAMES = ("LATTICE_PITCH_DEG", "LATTICE_ROWS", "LATTICE_COLS")
_LATTICE_CACHE: dict[str, float | int] = {}


# The footprint snaps out to whole 64-cells. A store-contract constant, like the 512 chunk side:
# changing it changes the store layout, so it needs a contract bump, not a config edit.
FOOTPRINT_SNAP_FACTOR = 64

# A bound within this many native px of a pixel edge snaps to that edge (not one beyond). Single definition:
# `app.core.vizgrid` imports this name rather than declaring a second tolerance.
EDGE_TOL_PX = 1e-6

# The draw floor: the map draws a tier only when its cells are at least this
# many CSS px wide at the current zoom. `cells` admission (render.py) and the client both use this value.
DRAW_FLOOR_CSS_PX = 2.0

# ── The device pixel: the server's mirror of the client constant ─────────────────────────────────────────
#
# The client's declaration is `SUB_PIXEL_PITCH_DEVICE_PX` (`web/src/lib/subPixelPresence.ts`), and a
# cross-runtime test (`web/src/lib/renderBandsConfig.parity.test.ts`) holds the two equal — a divergence
# fails the build rather than silently changing what the map admits.
#
# It is the floor `viz/cells` uses when the client sends its pixel ratio (`dpr`): a candidate is admitted
# when its cell is at least one device pixel, i.e. `SUB_PIXEL_PITCH_DEVICE_PX / dpr` CSS px. Without a ratio
# the 2 CSS px floor applies unchanged, so every legacy caller is unaffected.
SUB_PIXEL_PITCH_DEVICE_PX = 1.0

if TYPE_CHECKING:
    # The deferred trio, declared for type checkers only; `__getattr__` provides them at runtime.
    LATTICE_PITCH_DEG: float
    LATTICE_ROWS: int
    LATTICE_COLS: int

    from app.config import AppConfig, RenderBand


def _lattice() -> tuple[float, int, int]:
    """`(pitch, rows, cols)` — derived once from the one declared resolution, cached, and also
    bound into `globals()`.

    The three names are filled together on the first call: `native_window_for_bounds` and `cell_bounds`
    read them as bare globals, which `__getattr__` cannot answer (it runs only for attribute access on the
    module object), so the first derivation must leave every name those functions read in `globals()`.
    """
    if "LATTICE_PITCH_DEG" not in _LATTICE_CACHE:
        from app.core import footprint  # lazy: keeps this module's import closure pure

        pitch = footprint.RESOLUTION_M / footprint.METERS_PER_DEGREE
        _LATTICE_CACHE["LATTICE_PITCH_DEG"] = pitch
        _LATTICE_CACHE["LATTICE_ROWS"] = int(round(180.0 / pitch))
        _LATTICE_CACHE["LATTICE_COLS"] = int(round(360.0 / pitch))
        globals().update(_LATTICE_CACHE)  # all three at once: bare global reads are answered by globals()
    return (
        float(_LATTICE_CACHE["LATTICE_PITCH_DEG"]),
        int(_LATTICE_CACHE["LATTICE_ROWS"]),
        int(_LATTICE_CACHE["LATTICE_COLS"]),
    )


def __getattr__(name: str):
    """PEP 562 — the deferred lattice constants (see the comment above them)."""
    if name not in _LATTICE_NAMES:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    _lattice()
    return _LATTICE_CACHE[name]


@dataclass(frozen=True)
class NativeWindow:
    """Global native px, half-open [row0, row1) x [col0, col1)."""

    row0: int
    col0: int
    row1: int
    col1: int

    def __post_init__(self) -> None:
        if self.row1 < self.row0 or self.col1 < self.col0:
            raise ValueError(f"inverted window: {self!r}")


def _is_pixel_edge(u: float) -> bool:
    """True when `u` (a bound in native-px units) sits on a pixel edge within the tolerance."""
    return abs(u - round(u)) <= EDGE_TOL_PX


def _bound_lo(u: float) -> int:
    """The first pixel the low bound meets: floor, snapped to an edge when within tolerance."""
    if _is_pixel_edge(u):
        return int(round(u))
    return int(math.floor(u))


def _bound_hi(u: float) -> int:
    """The exclusive high bound: floor + 1, or the edge itself when within tolerance."""
    if _is_pixel_edge(u):
        return int(round(u))
    return int(math.floor(u)) + 1


def native_window_for_bounds(minx: float, miny: float, maxx: float, maxy: float) -> NativeWindow:
    """The native px a bbox meets, snapped out to whole px; bounds clamp to the lattice."""
    minx = min(max(float(minx), -180.0), 180.0)
    maxx = min(max(float(maxx), -180.0), 180.0)
    miny = min(max(float(miny), -90.0), 90.0)
    maxy = min(max(float(maxy), -90.0), 90.0)
    if minx > maxx:
        maxx = minx
    if miny > maxy:
        maxy = miny

    pitch, lattice_rows, lattice_cols = _lattice()
    col0 = _bound_lo((minx + 180.0) / pitch)
    col1 = _bound_hi((maxx + 180.0) / pitch)
    row0 = _bound_lo((90.0 - maxy) / pitch)
    row1 = _bound_hi((90.0 - miny) / pitch)

    col0 = min(max(col0, 0), lattice_cols)
    col1 = min(max(col1, 0), lattice_cols)
    row0 = min(max(row0, 0), lattice_rows)
    row1 = min(max(row1, 0), lattice_rows)
    # A degenerate bbox (a point) is one px; the same guard keeps an edge-snapped point from vanishing.
    if col1 <= col0:
        col1 = min(col0 + 1, lattice_cols)
        col0 = max(col1 - 1, 0)
    if row1 <= row0:
        row1 = min(row0 + 1, lattice_rows)
        row0 = max(row1 - 1, 0)
    return NativeWindow(row0, col0, row1, col1)


def snap_window(win: NativeWindow, factor: int) -> NativeWindow:
    """Snap a window OUT to whole `factor` cells (the union of the cells it meets)."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    row0 = (win.row0 // factor) * factor
    col0 = (win.col0 // factor) * factor
    row1 = -(-win.row1 // factor) * factor
    col1 = -(-win.col1 // factor) * factor
    return NativeWindow(row0, col0, row1, col1)


def cell_bounds(factor: int, R: int, C: int) -> tuple[float, float, float, float]:
    """(west, south, east, north) of the factor-f cell (R, C) — a function of (f, R, C) only.

    Every edge is computed as `origin + index * pitch` on an INTEGER index, so a coarse cell's edge is
    BITWISE equal to the outer edge of its sub-cells at a finer factor.
    """
    factor = int(factor)
    pitch, _rows, _cols = _lattice()
    west = -180.0 + float(C * factor) * pitch
    east = -180.0 + float((C + 1) * factor) * pitch
    north = 90.0 - float(R * factor) * pitch
    south = 90.0 - float((R + 1) * factor) * pitch
    return west, south, east, north


def cell_css_px(factor: int, zoom: float, projection_m_per_px_z0: float) -> float:
    """The size of a factor-f cell in CSS px at `zoom` — the one definition of this formula.

    `agg * footprint.RESOLUTION_M / (projection_m_per_px_z0 / 2 ** zoom)`. `footprint` is imported
    lazily (this module's import closure stays pure; see the deferred-lattice note above), and the
    resolution is READ from it rather than re-declared. `config.py`'s check 6 states the same formula
    over its own band rows and is deliberately left byte-identical.
    """
    from app.core import footprint  # lazy: keeps this module's import closure pure

    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    metres_per_px = float(projection_m_per_px_z0) / (2.0 ** float(zoom))
    return float(factor) * float(footprint.RESOLUTION_M) / metres_per_px


def cell_range(win: NativeWindow, factor: int) -> tuple[int, int, int, int]:
    """(R0, C0, R1, C1) — the half-open range of factor-f cells the window meets."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    return (
        win.row0 // factor,
        win.col0 // factor,
        -(-win.row1 // factor),
        -(-win.col1 // factor),
    )


def validate_vizgrid_tier_factors(factors: Sequence[object]) -> None:
    """The vizgrid tier set's load-time checks: divides the native-grid gcd, nesting, and the u32 lane bound.

    Read from `viz.tier_factors` only. `app.config.GRID_GCD_MODULUS` is the one declared modulus; the
    import stays DEFERRED so this module never imports `app.config` at module top (config.py's own
    `VizConfig` validator calls THIS function, and the `app.core.footprint` chain imports config), and
    because `GRID_GCD_MODULUS` is defined before any validator runs, the deferred read is safe.
    """
    from app.config import GRID_GCD_MODULUS

    values = list(factors)
    if not values:
        raise ValueError("viz.tier_factors must be non-empty")
    for factor in values:
        if isinstance(factor, bool) or not isinstance(factor, int):
            raise ValueError(f"viz.tier_factors entries must be int (not bool), got {factor!r}")
        if factor < 1:
            raise ValueError(f"viz.tier_factors factor must be >= 1, got {factor}")
    if len(set(values)) != len(values):
        raise ValueError(f"viz.tier_factors must have no duplicates, got {values}")
    if 1 not in values:
        raise ValueError(
            "viz.tier_factors must contain 1: every calculation starts at native (law PART 1)"
        )
    for factor in values:
        if GRID_GCD_MODULUS % factor != 0:
            raise ValueError(
                f"viz.tier_factors factor {factor} does not divide the native-grid gcd "
                f"({GRID_GCD_MODULUS}) (check 3a)"
            )
    snap = FOOTPRINT_SNAP_FACTOR
    for factor in values:
        if snap % factor != 0 and factor % snap != 0:
            raise ValueError(
                f"viz.tier_factors factor {factor} fails the nesting check: it must divide "
                f"{snap} or be divided by {snap} (so footprint B is a union of whole cells of every "
                f"tier <= {snap})"
            )
    for factor in values:
        if factor > 65_535:
            raise ValueError(
                f"viz.tier_factors factor {factor} exceeds 65,535 (check 3c): a u32 lane holds at "
                f"most f*f cells"
            )


def vizgrid_tier_factors(cfg: AppConfig) -> tuple[int, ...]:
    """The one reader of `viz.tier_factors` — the global grid's tier set.

    Deliberately not `analysis.tier_factor_ladder`: those are two different facts (the older
    pyramid's materialisation set vs the global grid's tier set), and no code reads both for
    one decision. Pure: no I/O.
    """
    return tuple(sorted({int(f) for f in cfg.viz.tier_factors}))


@dataclass(frozen=True)
class FactorSpec:
    """One materialisation factor with its provenance lane.

    Exactly two fields; a test asserts the field set, so adding one (say a `zoom_min`)
    is a schema change that fails it. The union contributes factor values and a provenance
    label, and nothing else — no zoom, no band identity, no selection rule.

    `lane` is provenance, not geometry: it records which declarer produced the
    factor so the terminal-state machine can be stated separately over the two
    lanes. A factor in both the analysis ladder and the display bands is
    `analysis` — the conservative choice.
    """

    factor: int
    lane: Literal["analysis", "display"]


LANE_ANALYSIS = "analysis"
LANE_DISPLAY = "display"


def materialisation_factors(cfg: AppConfig) -> tuple[FactorSpec, ...]:
    """The tier materialisation set = the enabled analysis ladder.

    The materialisation set is the enabled ladder — not the union with the display band
    aggs. A band whose tier is not enabled (a display band agg absent from the ladder,
    e.g. 960/7500/60000 under the default `[1, 8, 16, 125]`) is not materialised. It is
    opt-in: built only when the deployer adds it to `analysis.tier_factor_ladder` (a config
    edit — the enabled set is configuration, never a constant in code). A disabled
    band resolves to the coarsest enabled tier (a defined fallback, not an error);
    `/api/meta` marks those bands disabled so the client derives the collapse from
    the server rather than duplicating the rule.

    With the default shipped config this returns exactly four factors: [1, 8, 16, 125].

    The display-lane machinery (LANE_DISPLAY / TIER_DEFERRED / the terminal state
    machine) is left in place: with no display-only factor emitted it goes inert.

    This is the one place the ladder is read as a membership set: every caller — the
    drain loop, the compute guard, the HTTP fetch guard and the availability report —
    reads this function and never re-spells the set expression. No caller may re-read
    `tier_factor_ladder` to recover a lane; the lane is stamped here.

    Pure: no I/O, no clock, no module state. `cfg` in, ordered tuple out.
    """
    ladder = sorted({int(f) for f in cfg.analysis.tier_factor_ladder})
    return tuple(FactorSpec(f, LANE_ANALYSIS) for f in ladder)


def factors_in_union(cfg: AppConfig) -> tuple[int, ...]:
    """The bare sorted factor set of the union, for messages.

    Derived from materialisation_factors so the message names the same population
    the guards test against — never the ladder, which is no longer the authority.
    """
    return tuple(spec.factor for spec in materialisation_factors(cfg))


def enabled_render_bands(cfg: AppConfig) -> tuple[RenderBand, ...]:
    """The rows of ``cfg.ui.render_bands`` whose ``agg`` is in the enabled
    materialisation set.

    Composes the one permitted reader (``materialisation_factors``) and
    re-reads nothing — no caller re-reads ``tier_factor_ladder`` to recover a
    lane. Returns the enabled rows ordered finest-first by ``agg`` ascending,
    so the substitution walk can depend on the order.

    The `disabled` flag is derived by ``/api/meta`` from this set: a band whose agg
    is not in the returned rows is the coarse/display-only one and is served disabled.

    Immutability: the returned rows are deep copies of the configured bands,
    so mutating a returned row can never mutate shared ``cfg`` state — an
    immutable container of mutable members is not an immutable result.

    Pure: no I/O, no clock, no module state. ``cfg`` in, ordered tuple out.
    """
    enabled = {s.factor for s in materialisation_factors(cfg)}
    return tuple(
        b.model_copy(deep=True)
        for b in sorted(cfg.ui.render_bands, key=lambda b: int(b.agg))
        if int(b.agg) in enabled
    )
