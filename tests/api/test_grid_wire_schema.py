# SPDX-License-Identifier: Apache-2.0

"""Schema-boundary tests for the grid-cells wire contract (`app.api.schemas`).

Every test constructs `GridCellsResponse` directly (no endpoint, no client). The response
model's @model_validator makes an incoherent response unconstructible (rules V1-V18).
"""

import math
import typing

import pytest
from pydantic import ValidationError

from app.api import schemas


def _served(**kw):
    base = dict(state="within", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2,
                render_budget_bytes=100, binding_term="max_cells", binding_cells=50,
                est_render_cells=0)  # V-17: a served response carries len(cells); cells=[] => 0
    base.update(kw)
    return base


def _wire(**kw):
    """The four per-response budget fields, defaulted to valid values so a test constructs
    (V-15/16/18) unless the rule under test is the one being exercised. V-17 does not bind
    `unservable` (both a None and an int are legitimate there), so the default None is fine
    for every non-served construction below."""
    base = dict(render_budget_bytes=100, binding_term="max_cells", binding_cells=50, est_render_cells=None)
    base.update(kw)
    return base


# ---- The model validator makes an incoherent response unconstructible ----

def test_rejects_within_with_both_aggs_null():
    # `state:'within'` with both aggs null is a payload a loose TS type
    # (`requested_agg: number | null` in results.ts) would permit. Python V1 rejects it;
    # the Python/TS parity test (web/src/lib/gridWireParity.test.ts) holds the TS type to
    # the same verdict.
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(
            state="within", requested_agg=None, served_agg=None, est_bytes=1, budget_bytes=2,
            **_wire()
        )


def test_raises_when_served_without_requested_agg():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="within", requested_agg=None, served_agg=4, est_bytes=1, budget_bytes=2, **_wire())


def test_raises_when_served_without_served_agg():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=None, est_bytes=1, budget_bytes=2, **_wire())


def test_raises_when_served_factors_mismatch():
    """V2: on a served response, requested_agg and served_agg must agree.

    No served path can make them differ (the agg-equality refusal runs upstream of the
    hysteresis zoom tolerance), but the rule stays as a guard on the wire contract.
    """
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=64, est_bytes=1, budget_bytes=2, **_wire())


def test_nonserved_may_carry_requested_agg_but_never_served_agg():
    """V3: a non-served response never carries `served_agg`, but may carry `requested_agg`.

    Nothing was served, so `served_agg` must be absent. The client's requested `agg` may
    still be reported on a refusal as disclosure: a client refused for `agg_band_mismatch`
    asked for a factor the band does not serve, and the response names it. This is the
    schema-level check.
    """
    # served_agg non-null on a non-served response is rejected:
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2, **_wire())
    # requested_agg alone may be carried on a refusal:
    resp = schemas.GridCellsResponse(
        state="unservable", requested_agg=65536, served_agg=None, est_bytes=1, budget_bytes=2,
        unservable_reason="agg_band_mismatch", unservable_message="agg 65536 does not match band 0",
        **_wire()
    )
    assert resp.requested_agg == 65536
    assert resp.served_agg is None


def test_raises_when_nonserved_carries_factors():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="computing", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2, **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(
            state="unservable", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2,
            unservable_reason="agg_band_mismatch", unservable_message="agg 4 does not match band 1",
            **_wire()
        )


def test_nonserved_requires_overview_false():
    """V10: a non-served state requires `overview is False`.

    A refusal claiming to be an overview render is incoherent (nothing was served, so
    nothing can be coarser than the finest band). The rule forbids
    `GridCellsResponse(state="unservable", overview=True, ...)`. The refusal arms of the
    wire contract default `overview` to False, so this only fires when a caller
    actively overrides it to True.
    """
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(
            state="unservable", overview=True, est_bytes=1, budget_bytes=2,
            unservable_reason="agg_band_mismatch", unservable_message="agg 4 does not match band 1",
            **_wire()
        )
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="computing", overview=True, est_bytes=0, budget_bytes=2, **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="beyond", overview=True, est_bytes=99, budget_bytes=2, **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="no_geometry", overview=True, est_bytes=0, budget_bytes=2, **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="needs_hydration", overview=True, est_bytes=0, budget_bytes=2, **_wire())
    # A non-served response with the default (or explicit False) overview still constructs:
    m = schemas.GridCellsResponse(
        state="unservable", overview=False, est_bytes=1, budget_bytes=2,
        unservable_reason="agg_band_mismatch", unservable_message="agg 4 does not match band 1",
        **_wire()
    )
    assert m.overview is False


def test_served_response_may_carry_overview_true():
    """A served response may carry `overview` either way.

    The rule binds only non-served states; a served finest-band render is `overview
    False`, a served coarse-band render `overview True`."""
    fine = schemas.GridCellsResponse(**_served(overview=False))
    assert fine.overview is False
    coarse = schemas.GridCellsResponse(**_served(overview=True))
    assert coarse.overview is True


def test_reason_iff_unservable():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2,
                                  unservable_reason="agg_not_in_band_set", unservable_message="x", **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason=None, unservable_message="x", **_wire())


def test_message_iff_unservable():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2,
                                  unservable_message="x", **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason="budget_exceeded", unservable_message=None, **_wire())


def test_refusal_carries_no_data():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(
            state="unservable", est_bytes=1, budget_bytes=2,
            unservable_reason="budget_exceeded", unservable_message="x",
            cells=[schemas.GridCell(index=0, col=0, row=0, bounds=[0, 0, 1, 1])],
            **_wire()
        )


def test_rejects_blank_message():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason="budget_exceeded", unservable_message="", **_wire())
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason="budget_exceeded", unservable_message="   ", **_wire())


def test_message_names_parameter_for_could_not_look():
    with pytest.raises(ValidationError):
        schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason="parameter_missing", unservable_message="the request was refused",
                                  **_wire())
    m = schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                  unservable_reason="parameter_missing",
                                  unservable_message="required query parameter 'zoom' is missing",
                                  **_wire())
    assert "zoom" in m.unservable_message
    # budget_exceeded carries no parameter token and must construct.
    schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                              unservable_reason="budget_exceeded", unservable_message="grid budget exceeded",
                              **_wire())


def test_raises_name_their_rule():
    for reason, msg in (("budget_exceeded", "x"),):
        with pytest.raises(ValueError) as exc:
            schemas.GridCellsResponse(state="unservable", est_bytes=1, budget_bytes=2,
                                      unservable_reason=reason, unservable_message="   ",
                                      **_wire())
        # Assert on the substance, not merely that an exception was raised. The input
        # reaches app/api/schemas.py's V8 raise (unservable_message must be non-blank)
        # and surfaces through the f"V{rule}: {message}" contract: the validator error
        # must name its V-rule. A test that never inspected the exception could pass
        # even if the rule name were dropped from the message.
        assert "V8:" in str(exc.value), (
            f"validator error must name its V-rule; got: {exc.value}"
        )


def test_green_controls_all_construct():
    schemas.GridCellsResponse(state="no_geometry", est_bytes=0, budget_bytes=2, downsampled=False, **_wire())
    schemas.GridCellsResponse(state="beyond", est_bytes=99, budget_bytes=2, downsampled=False, **_wire())
    schemas.GridCellsResponse(state="needs_hydration", est_bytes=0, budget_bytes=2, downsampled=False, **_wire())
    schemas.GridCellsResponse(state="computing", est_bytes=0, budget_bytes=2, downsampled=False, **_wire())
    schemas.GridCellsResponse(state="unservable", est_bytes=0, budget_bytes=2,
                              unservable_reason="budget_exceeded", unservable_message="grid cell budget exceeded",
                              **_wire())
    schemas.GridCellsResponse(**_served())


# ---- SERVED/NON_SERVED partition and vocabulary ----

def test_partition_set_equal_and_disjoint():
    declared = set(typing.get_args(schemas.GridCellsResponse.model_fields["state"].annotation))
    assert set(schemas.SERVED_GRID_STATES) | set(schemas.NON_SERVED_GRID_STATES) == declared
    assert set(schemas.SERVED_GRID_STATES) & set(schemas.NON_SERVED_GRID_STATES) == set()


def test_beyond_is_not_served():
    assert "beyond" in schemas.NON_SERVED_GRID_STATES
    assert "beyond" not in schemas.SERVED_GRID_STATES


def test_reason_vocabulary_exactly_eight():
    members = set(typing.get_args(schemas.UnservableReason))
    assert members == {
        "parameter_missing", "parameter_unparseable", "zoom_out_of_domain",
        "band_index_out_of_range", "agg_not_in_band_set", "agg_band_mismatch",
        "zoom_outside_hold_window", "budget_exceeded",
    }
    assert "budget_exceeded" in members
    assert "zoom_out_of_domain" in members
    assert {"parameter_missing", "parameter_unparseable"} <= members


# ---- The wire zoom domain is a positive admission predicate ----

def test_wire_domain_admits_finite_in_range():
    assert schemas.zoom_in_wire_domain(0.0)
    assert schemas.zoom_in_wire_domain(12.5)
    assert schemas.zoom_in_wire_domain(22.0)


def test_wire_domain_refuses_out_of_range():
    assert not schemas.zoom_in_wire_domain(-0.001)
    assert not schemas.zoom_in_wire_domain(22.001)


def test_wire_domain_refuses_non_finite_forward():
    assert not schemas.zoom_in_wire_domain(float("nan"))
    assert not schemas.zoom_in_wire_domain(float("inf"))
    assert not schemas.zoom_in_wire_domain(float("-inf"))


def test_wire_domain_comparison_form_admits_nan():
    # `1e400` parses to inf; the naive `not (z < 0 or z > 24)` admits NaN.
    z = float("nan")
    assert not (z < 0.0 or z > 24.0)


def test_wire_domain_not_supported_differs_by_domain_bound():
    # The wire admission domain is SUPPORTED_ZOOM_DOMAIN (0, 22), with no separate
    # [0, 24] literal; the upper bounds must be equal.
    from app.config import SUPPORTED_ZOOM_DOMAIN
    assert schemas.SUPPORTED_ZOOM_DOMAIN[1] == SUPPORTED_ZOOM_DOMAIN[1]


# =============================================================================
# The four per-response budget fields and their coherence rules
# (V-15/V-16/V-17/V-18), plus the two vocabularies asserted independently.
# =============================================================================

def test_binding_term_vocabulary_exactly_four():
    """`binding_term` has exactly four members, asserted beside (never into) the
    eight-member `UnservableReason`. A ninth reason or a missing binding term each drift
    one vocabulary without moving the other, so the two are asserted separately."""
    members = set(typing.get_args(schemas.BindingTerm))
    assert members == {"analysis_working_set", "native_render", "max_cells", "zoom_curve"}
    assert "zoom_curve" in members  # the arm for the zoom-curve limit
    assert members.isdisjoint(set(typing.get_args(schemas.UnservableReason)))


def test_render_budget_bytes_must_be_positive():
    with pytest.raises(ValidationError, match="V15"):
        schemas.GridCellsResponse(state="beyond", est_bytes=99, budget_bytes=2, downsampled=False,
                                  render_budget_bytes=0, binding_term="max_cells", binding_cells=50)
    with pytest.raises(ValidationError, match="V15"):
        schemas.GridCellsResponse(state="unservable", est_bytes=0, budget_bytes=2,
                                  unservable_reason="budget_exceeded", unservable_message="x",
                                  render_budget_bytes=0, binding_term="max_cells", binding_cells=50)


def test_binding_term_must_be_non_null_every_response():
    # The field is required by type; a None assignment is refused at validation.
    with pytest.raises(ValidationError, match="binding_term"):
        schemas.GridCellsResponse(state="computing", est_bytes=0, budget_bytes=2, downsampled=False,
                                  render_budget_bytes=100, binding_term=None, binding_cells=50)


def test_binding_cells_must_be_positive():
    with pytest.raises(ValidationError, match="V18"):
        schemas.GridCellsResponse(state="beyond", est_bytes=99, budget_bytes=2, downsampled=False,
                                  render_budget_bytes=100, binding_term="max_cells", binding_cells=0)


def test_none_on_no_grid_states_and_len_cells_on_served():
    cell = schemas.GridCell(index=0, col=0, row=0, bounds=[0, 0, 1, 1])
    # The four no-grid states must carry None — the contrast to the served limb.
    for st in ("no_geometry", "needs_hydration", "computing", "beyond"):
        with pytest.raises(ValidationError, match="V17"):
            schemas.GridCellsResponse(state=st, est_bytes=0, budget_bytes=2, downsampled=False,
                                      render_budget_bytes=100, binding_term="max_cells",
                                      binding_cells=50, est_render_cells=7)
    # A served response must equal len(cells), the render-cell count this request resolves to.
    with pytest.raises(ValidationError, match="V17"):
        schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=4, est_bytes=1,
                                  budget_bytes=2, render_budget_bytes=100, binding_term="max_cells",
                                  binding_cells=50, est_render_cells=9, cells=[cell])
    m = schemas.GridCellsResponse(state="within", requested_agg=4, served_agg=4, est_bytes=1,
                                  budget_bytes=2, render_budget_bytes=100, binding_term="max_cells",
                                  binding_cells=50, est_render_cells=1, cells=[cell])
    assert m.est_render_cells == 1 == len(m.cells)


def test_unservable_not_over_constrained():
    """V-17 deliberately does not bind `unservable`: the overscan refusal legitimately
    carries None (the count could not be determined), and the budget refusal legitimately
    carries an int (the refused AOI count)."""
    schemas.GridCellsResponse(state="unservable", est_bytes=0, budget_bytes=2,
                              unservable_reason="budget_exceeded", unservable_message="x",
                              render_budget_bytes=100, binding_term="native_render",
                              binding_cells=50, est_render_cells=None)
    schemas.GridCellsResponse(state="unservable", est_bytes=0, budget_bytes=2,
                              unservable_reason="budget_exceeded", unservable_message="x",
                              render_budget_bytes=100, binding_term="native_render",
                              binding_cells=50, est_render_cells=40_000)


def test_wire_field_presence_every_response():
    """V-15/16/18: the budget fields ride every state. They are required by type, so an
    omission is a construction error on every state."""
    for st in ("within", "near", "substituted", "beyond", "no_geometry", "needs_hydration",
               "computing", "unservable"):
        for field in ("render_budget_bytes", "binding_term", "binding_cells"):
            kw = _wire() if st in ("within", "near", "substituted") else _wire()
            kw.pop(field)
            if st in ("within", "near", "substituted"):
                base = dict(state=st, requested_agg=4, served_agg=4, est_bytes=1, budget_bytes=2)
            else:
                base = dict(state=st, est_bytes=0, budget_bytes=2, downsampled=False)
                if st == "unservable":
                    base.update(unservable_reason="budget_exceeded", unservable_message="x")
            with pytest.raises(ValidationError, match="Field required"):
                schemas.GridCellsResponse(**base, **kw)
