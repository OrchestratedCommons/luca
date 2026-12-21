# SPDX-License-Identifier: Apache-2.0

"""Shared export permission check.

No metrics or exports are shown until an object's analysis is finished. Every export
path's allow/refuse verdict comes from `export_permission`, never from an inline copy of
the test: the CSV, data-used, PDF and CLI paths consume the same verdict, so there is
exactly ONE place where it is decided.

The verdict follows the export's scope. A whole-list export (`loc_id=None`) is permitted
only once the list is COMPLETE: a partial list is refused, never exported with blank rows
for its unfinished locations. A per-location export (`loc_id` given) is permitted once
THAT location's analysis is finished, whatever the rest of the list is doing.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.results.integrity import (
    COMPLETE,
    LIST_COMPLETE,
    ExportBlocked,
    ListNotFound,
    assert_export_scope_finished,
    counts_trustworthy as _counts_trustworthy,
    finished_state_map,
    list_completeness,
)
from app.results import queries


NOTHING_COMPUTED = "NOTHING_COMPUTED"
LIST_NOT_FOUND = "LIST_NOT_FOUND"
LIST_NOT_FINISHED = "LIST_NOT_FINISHED"  # some objects finished, the list has not
LOCATION_NOT_FINISHED = "LOCATION_NOT_FINISHED"  # the scoped location has not finished

# The 409 refusal code for each whole-list reason (the existing refusal body shape).
_REFUSAL_CODES = {NOTHING_COMPUTED: "EXPORT_NOTHING_COMPUTED", LIST_NOT_FINISHED: "EXPORT_LIST_INCOMPLETE"}


@dataclass(frozen=True)
class ExportPermission:
    """The complete export verdict plus the progress counts.

    `permitted` is the single flag that authorizes an export. `reason`
    classifies refusal independently. `computed`/`total`/`counts_trustworthy`
    travel together: a `null` computed is never read as "zero processed" --
    it always pairs with `counts_trustworthy=False`.
    """

    permitted: bool
    reason: str | None  # None | NOTHING_COMPUTED | LIST_NOT_FINISHED | LOCATION_NOT_FINISHED | LIST_NOT_FOUND
    list_status: str  # COMPLETE | INCOMPLETE
    computed: int | None
    total: int | None
    counts_trustworthy: bool


def any_object_finished(conn, list_id: str, *, analysis: str) -> bool:
    """True when at least one object of the list has finished `analysis` (state COMPLETE).

    Read from the batch finished-state map, never from the CSV text: a rerun
    placeholder carries identity rows (status 'pending') that are body rows of a
    CSV but are not finished objects.
    """
    return any(state == COMPLETE for state in finished_state_map(conn, list_id, analysis=analysis).values())


def export_permission(conn, list_id: str, *, analysis: str, loc_id: int | None = None) -> ExportPermission:
    """Return the export verdict for `list_id` and `analysis`, scoped to `loc_id` when given.

    Fail-closed: `ListNotFound` -> `LIST_NOT_FOUND`; whole list not COMPLETE ->
    `NOTHING_COMPUTED` when no object finished `analysis`, else `LIST_NOT_FINISHED`; the
    scoped location not finished -> `LOCATION_NOT_FINISHED`; any unexpected exception ->
    `permitted=False` without leaking the cause to the caller as a grant.
    """
    try:
        list_status, computed, total = list_completeness(conn, list_id)
        if loc_id is not None:
            try:
                assert_export_scope_finished(conn, list_id, [loc_id], analysis=analysis)
                refusal = None
            except ExportBlocked:
                refusal = LOCATION_NOT_FINISHED
        elif list_status == LIST_COMPLETE:
            refusal = None
        elif any_object_finished(conn, list_id, analysis=analysis):
            refusal = LIST_NOT_FINISHED
        else:
            refusal = NOTHING_COMPUTED
    except ListNotFound:
        return ExportPermission(
            permitted=False,
            reason=LIST_NOT_FOUND,
            list_status="INCOMPLETE",
            computed=None,
            total=None,
            counts_trustworthy=False,
        )
    except Exception:  # noqa: BLE001 -- fail-closed on any unexpected error
        return ExportPermission(
            permitted=False,
            reason=None,
            list_status="INCOMPLETE",
            computed=None,
            total=None,
            counts_trustworthy=False,
        )

    # Re-derive trustworthiness from the stored meta (before list_completeness
    # nulled the pair): a null computed always pairs with
    # counts_trustworthy=False, and is NEVER read as "zero processed".
    meta = queries.get_list_meta(conn, list_id)
    counts_trustworthy = _counts_trustworthy(
        list_status, meta.get("computed") if meta else None, meta.get("total") if meta else None
    )

    return ExportPermission(
        permitted=refusal is None,
        reason=refusal,
        list_status=list_status,
        computed=computed,
        total=total,
        counts_trustworthy=counts_trustworthy,
    )


class ExportRefused(Exception):
    """A whole-list export refused by `export_permission`; carries the verdict."""

    def __init__(self, perm: ExportPermission):
        self.perm = perm
        super().__init__(f"Export refused: {perm.reason}")


def require_list_export_permitted(conn, list_id: str, *, analysis: str) -> ExportPermission:
    """The whole-list export chokepoint: return the verdict, or raise `ExportRefused`."""
    perm = export_permission(conn, list_id, analysis=analysis)
    if not perm.permitted:
        raise ExportRefused(perm)
    return perm


def export_refusal_response(perm: ExportPermission) -> tuple[int, dict | str]:
    """The (HTTP status, detail) for a refused whole-list export.

    A reasoned refusal is a 409 with its stable code and the counts; a reason-less one (an
    unexpected gate error, or a list that vanished) is a 500, never a fall-through to the file.
    """
    code = _REFUSAL_CODES.get(perm.reason or "")
    if code is None:
        return 500, "export gate refused"
    return 409, {"code": code, "list_status": perm.list_status, "computed": perm.computed, "total": perm.total}


def export_refused_message(perm: ExportPermission) -> str:
    """CLI refusal text for a refused whole-list export. Callers may match on the code."""
    status, detail = export_refusal_response(perm)
    if status != 409:
        return "export_refused: the export check failed; nothing was written"
    counts = "" if perm.computed is None or perm.total is None else f" ({perm.computed} of {perm.total} locations analyzed)"
    return (
        f"export_refused: {detail['code']}: the list is {perm.list_status}{counts}. "
        "Export becomes available once the analysis of this list is complete."
    )
