# SPDX-License-Identifier: Apache-2.0
"""Wire models for the map grid: polygon overlays, preflight and the grid-cells response with its coherence rules."""

import math
from typing import Literal

from pydantic import BaseModel, model_validator

from app.config import SUPPORTED_ZOOM_DOMAIN
from app.core.models import GridCell  # noqa: F401  (defined in the core; re-exported for the API)


class PolygonsOverlayItem(BaseModel):
    location_id: int
    load_order: int | None = None
    name: str | None = None
    status: str = "ok"
    centroid_lat: float | None = None
    centroid_lon: float | None = None
    total_area_ha: float = 0.0
    sbtn_loss_ha: float = 0.0
    jrc_loss_ha: float = 0.0
    geometry_geojson: dict | None = None   # parsed GeoJSON; None when absent/unparseable


class PolygonsOverlayResponse(BaseModel):
    list_id: str
    features: list[PolygonsOverlayItem] = []


class PreflightResponse(BaseModel):
    est_bytes: int
    budget_bytes: int
    state: Literal["within", "near", "beyond"]
    cell_count: int
    n_datasets: int


class RenderLayer(BaseModel):
    id: str
    label: str
    hue: str
    validated: bool
    empty: bool = False
    png_data_uri: str | None = None


class RenderResponse(BaseModel):
    state: Literal["within", "near", "beyond", "no_geometry", "needs_hydration", "computing"]
    bounds: list[list[float]] | None = None
    layers: list[RenderLayer] = []
    est_bytes: int
    budget_bytes: int
    downsampled: bool = False


class TierLevel(BaseModel):
    factor: int
    cached: bool
    resolution_m: float | None = None


class TierAvailableResponse(BaseModel):
    list_id: str
    loc_id: int
    state: Literal["within", "near", "beyond", "no_geometry"]
    levels: list[TierLevel] = []
    native_factor: int = 1


class TierFetchResponse(BaseModel):
    factor: int
    state: Literal["ready", "computing", "no_geometry", "beyond", "not_available"]
    bounds: list[list[float]] | None = None
    layers: list[RenderLayer] = []
    downsampled: bool = False
    cached: bool = False


class GridLayerValues(BaseModel):
    """Per-layer grid payload. `values` contains normalized display saturation in (0,1]."""

    id: str
    label: str
    hue: str
    validated: bool
    empty: bool = False
    values: dict[str, float] = {}
    dated: dict[str, int] | None = None
    saturation_semantics: Literal["coverage_fraction", "confidence", "presence"] | None = None


# `substituted` is a SERVED-family state: substitution is a third honest population,
# served at a different agg than requested; the wire owns one discriminator for
# population: `state`. It joins SERVED_GRID_STATES so the `served` computation below
# picks it up, with no second served-ness flag. It is representable here and is
# never produced until the substitution walk exists.
SERVED_GRID_STATES = ("within", "near", "substituted")
NON_SERVED_GRID_STATES = ("beyond", "no_geometry", "needs_hydration", "computing", "unservable")

# The wire refusal vocabulary: eight members. Members are named per producing
# situation; `parameter_missing` / `parameter_unparseable` each name three situations and
# are the two members for which `unservable_message` must name its parameter (V9).
UnservableReason = Literal[
    "parameter_missing",
    "parameter_unparseable",
    "zoom_out_of_domain",
    "band_index_out_of_range",
    "agg_not_in_band_set",
    "agg_band_mismatch",
    "zoom_outside_hold_window",
    "budget_exceeded",
]

# The wire zoom domain is SUPPORTED_ZOOM_DOMAIN: one number, one definition, so there is no
# private second range to diverge from it. Domain admission is a POSITIVE predicate so that `NaN` / `inf` /
# `-inf`, which fail every ordinary comparison, are refused by construction rather than
# by an exhaustive pair of range checks.
def zoom_in_wire_domain(value: float) -> bool:
    return math.isfinite(value) and SUPPORTED_ZOOM_DOMAIN[0] <= value <= SUPPORTED_ZOOM_DOMAIN[1]


# The fourth member names the ZOOM CURVE (int(base*mult) in AUTO), the one bound none of
# the other three members names. A DIFFERENT FIELD from `UnservableReason` (WHY the request
# was refused, exactly EIGHT members): `binding_term` says WHICH NODE is the limit;
# `binding_cells` says WHAT that limit is. `CellsResolution.ceiling_term` is the CONFIG-level
# 3-member sibling (different domain, different question) — both come from the one `tightest()`
# helper.
BindingTerm = Literal["analysis_working_set", "native_render", "max_cells", "zoom_curve"]


class GridCellsResponse(BaseModel):
    state: Literal["within", "near", "substituted", "beyond", "no_geometry", "needs_hydration", "computing", "unservable"]
    crs: str = "EPSG:4326"
    grid_resolution: list[float] | None = None
    bounds: list[list[float]] | None = None
    cells: list[GridCell] = []
    layers: list[GridLayerValues] = []
    est_bytes: int
    budget_bytes: int
    downsampled: bool = False
    overview: bool = False
    # `render_budget_bytes` and `binding_cells`/`binding_term` are properties of the
    # CONFIG/RESOLUTION (and the per-request zoom ceiling), so they ride EVERY response and are
    # never null; `est_render_cells` is a property of the REQUEST, so it is null wherever no
    # request-grid exists.
    render_budget_bytes: int                        # from CellsResolution, verbatim. ALWAYS present.
    binding_term: BindingTerm                       # 4 members. ALWAYS present.
    binding_cells: int                              # THE BINDING LIMIT IN CELLS. ALWAYS present.
    est_render_cells: int | None = None             # the requested render-cell count. NULLABLE.
    requested_agg: int | None = None
    served_agg: int | None = None
    unservable_reason: UnservableReason | None = None
    unservable_message: str | None = None

    @model_validator(mode="after")
    def _enforce_wire_coherence(self):
        """Wire-coherence rules: an incoherent grid response is unconstructible.

        Every rule names itself in its message (the V<n> prefix, which tests match) so a builder
        failure points at the rule. A validator failure surfaces as a 500 at the endpoint: a loud builder bug
        beats a 200 carrying a body no consumer can detect.
        """
        served = self.state in SERVED_GRID_STATES

        def _raise(rule: str, message: str):
            raise ValueError(f"V{rule}: {message}")

        if served:
            if self.requested_agg is None or self.served_agg is None:
                _raise("1", f"served state {self.state} requires non-null requested_agg and served_agg")
            if self.state == "substituted":
                # Rule V11 applies to the substituted population only.
                # An 'I substituted' response whose aggs match is a stamp on a
                # substitution that did not happen. The direction is not constrained:
                # a BUDGET substitution is served strictly coarser than requested, but a
                # DISABLED-band substitution serves the COARSEST ENABLED
                # band, which may be FINER than the disabled band the client named
                # (safe: finer data never hides a loss). The invariant that holds for BOTH
                # is that the served and requested aggs MUST DIFFER.
                if self.requested_agg == self.served_agg:
                    _raise("11", "a substituted response must serve at a different agg than requested (requested_agg != served_agg)")
            elif self.requested_agg != self.served_agg:
                # Rule V2 applies to the ordinary served population (SERVED minus
                # substituted), with full unconditional force for every ordinary served
                # response.
                _raise("2", "requested_agg must equal served_agg on a served response")
        else:
            if self.served_agg is not None:
                _raise("3", f"non-served state {self.state} requires null served_agg (requested_agg may disclose the client's requested factor)")
            if self.overview is not False:
                _raise("10", f"non-served state {self.state} requires overview is False (a refusal cannot claim to be an overview render)")

        if (self.unservable_reason is not None) != (self.state == "unservable"):
            _raise("4", "unservable_reason is set if and only if state == 'unservable'")
        if (self.unservable_message is not None) != (self.state == "unservable"):
            _raise("5", "unservable_message is set if and only if state == 'unservable'")

        if self.state == "unservable":
            if self.cells or self.layers or self.grid_resolution is not None:
                _raise("6", "an unservable response carries no data (cells/layers/grid_resolution empty)")
            if self.unservable_message is None or self.unservable_message.strip() == "":
                _raise("8", "unservable_message must be non-blank (a refusal cannot be constructed mute)")
            if self.unservable_reason in ("parameter_missing", "parameter_unparseable"):
                if not any(
                    tok in self.unservable_message for tok in ("zoom", "band", "agg")
                ):
                    _raise("9", "a COULD-NOT-LOOK message must name its parameter (zoom, band or agg)")

        # Rules V15-V18 cover the budget and binding fields.
        # V15 and V18 stay `> 0` (never relaxed to `>= 0`): they are BACKSTOPS over a population
        # the config check has already emptied. They can never fail from a loadable config,
        # which is why the refusal belongs at config load.
        if self.render_budget_bytes <= 0:
            _raise("15", "render_budget_bytes must be > 0 on every response (stored int)")
        if self.binding_cells <= 0:
            _raise("18", "binding_cells must be > 0 on every response")
        # V16: binding_term is non-null by type (no default); this check gives the rule its name.
        if self.binding_term is None:
            _raise("16", "binding_term must be non-null on every response")
        # V17: est_render_cells is a REQUEST property: None where no request-grid exists;
        # on a served response it equals len(cells). NOT constrained on `unservable`,
        # where None and an int are both legitimate.
        if self.state in ("no_geometry", "needs_hydration", "computing", "beyond"):
            if self.est_render_cells is not None:
                _raise("17", f"est_render_cells must be None on {self.state} (no request-grid exists)")
        elif served:
            if self.est_render_cells != len(self.cells):
                _raise("17", "est_render_cells must equal len(cells) on a served response")
        return self
