# SPDX-License-Identifier: Apache-2.0
"""Validation and planning for a runtime memory-settings update (`PUT /api/settings/memory`).

The router owns HTTP and the overlay file; this module owns the rules: it checks a requested change against the
state the write would produce and answers with the overlay keys to set and to drop, or refuses with a status and a
message that names the key and the bound."""

from __future__ import annotations

from dataclasses import dataclass, field

import app.runtime_settings as runtime_settings
from app.config import AppConfig


class MemoryUpdateRefused(Exception):
    """The update is refused: `status` is the HTTP status the router answers with, `detail` its body."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


@dataclass
class MemoryUpdatePlan:
    """What a valid update changes in the `analysis:` section of the overlay."""

    analysis_update: dict[str, object] = field(default_factory=dict)
    remove_keys: set[str] = field(default_factory=set)


def plan_memory_update(body, cfg: AppConfig) -> MemoryUpdatePlan:
    """Validate `body` (a `MemorySettingsUpdate`) against `cfg` and return the overlay change it asks for.

    `None` means omitted: a None value is never persisted, never written as null and never clears an
    existing overlay value; "supplied" means non-None. Nothing supplied is refused (422).

    Every bound is enforced against the state the write would produce (whichever key moved), with a refusal
    that names the key and the bound:
      host_limit_gb        > 0; when the probe detected a limit, <= that limit (an override can only lower it)
      clear_host_limit     removes the stored override ("Use detected")
      os_reserve_gb        > 0 and below the working host ceiling
      clear_os_reserve     removes the stored reserve (back to the default, source "default"); a body that
                           also carries os_reserve_gb is refused naming both
      (app_min_gb          not accepted: the recommended minimum is read-only config
                           (analysis.app_min_gb, else the provisional 2.0 GB); a body carrying it is refused
                           by the schema, and a stale overlay value is dropped by every write)
      memory_budget_gb     validated as the config layer does; <= ceiling - reserve when the ceiling is known
      max_cells_native     >= analysis.grid_max_cells and <= the memory headroom of the allocation the
                           write produces (refused, never silently clamped)
    """
    supplied = {
        key: getattr(body, key)
        for key in ("memory_budget_gb", "max_cells_native", "host_limit_gb", "os_reserve_gb")
        if getattr(body, key) is not None
    }
    clear_host = bool(body.clear_host_limit)
    clear_reserve = bool(body.clear_os_reserve)
    if not supplied and not clear_host and not clear_reserve:
        raise MemoryUpdateRefused(422, "nothing to update")
    if clear_reserve and "os_reserve_gb" in supplied:
        raise MemoryUpdateRefused(422, "os_reserve_gb and clear_os_reserve are exclusive: send one")

    res = cfg.runtime_resolution
    if res is None:
        raise MemoryUpdateRefused(500, "runtime memory resolution unavailable")
    bounds_now = res.bounds or runtime_settings.resolve_bounds(host_limit=res.host_limit, effective_gb=res.effective_gb)
    host_limit = res.host_limit

    analysis_update: dict[str, object] = {}
    remove_keys: set[str] = set()

    # Step 1 — the parent: validated exactly as the config layer validates it.
    allocation = float(res.effective_gb)
    if body.memory_budget_gb is not None:
        try:
            allocation = runtime_settings.validate_memory_budget_gb(body.memory_budget_gb)
        except ValueError as exc:
            raise MemoryUpdateRefused(422, f"memory_budget_gb: {exc}") from exc
        analysis_update["memory_budget_gb"] = allocation

    # Step 2 — the two editable bound keys: positive finite GB, each refused by name.
    bound_values: dict[str, float] = {}
    for key in ("host_limit_gb", "os_reserve_gb"):
        raw = getattr(body, key)
        if raw is None:
            continue
        try:
            bound_values[key] = runtime_settings.validate_positive_gb(raw)
        except ValueError as exc:
            raise MemoryUpdateRefused(422, f"{key}: {exc}") from exc

    # the host override the write would leave in place
    if clear_host:
        override: float | None = None
        remove_keys.add("host_limit_gb")
    elif "host_limit_gb" in bound_values:
        override = bound_values["host_limit_gb"]
        analysis_update["host_limit_gb"] = override
    else:
        override = bounds_now.host_limit_override_gb
    if (
        override is not None
        and host_limit.state == "detected"
        and host_limit.value_gb is not None
        and override > float(host_limit.value_gb) + 1e-9
    ):
        raise MemoryUpdateRefused(
            422,
            f"host_limit_gb must not exceed the detected host limit ({host_limit.value_gb:g} GB)",
        )

    reserve_override = bound_values.get("os_reserve_gb")
    if clear_reserve:
        remove_keys.add("os_reserve_gb")  # the stored reserve goes; the default applies again
    elif reserve_override is not None:
        analysis_update["os_reserve_gb"] = reserve_override
    elif bounds_now.os_reserve_source == "overlay":
        reserve_override = bounds_now.os_reserve_gb
    # A stale `app_min_gb` in the overlay is never read and is dropped by this write.
    remove_keys.add("app_min_gb")

    prospective = runtime_settings.resolve_bounds(
        host_limit=host_limit,
        effective_gb=allocation,
        host_limit_override_gb=override,
        os_reserve_override_gb=reserve_override,
        app_min_config_gb=cfg.analysis.app_min_gb,
    )
    if prospective.host_ceiling_gb is not None and prospective.os_reserve_gb >= prospective.host_ceiling_gb:
        raise MemoryUpdateRefused(
            422,
            f"os_reserve_gb must be below the host memory limit ({prospective.host_ceiling_gb:g} GB)",
        )
    if prospective.allocation_exceeds_max:
        raise MemoryUpdateRefused(
            422,
            (
                "memory_budget_gb exceeds the host limit minus the OS reserve "
                f"(max {prospective.allocation_max_gb:g} GB = {prospective.host_ceiling_gb:g} - {prospective.os_reserve_gb:g})"
            ),
        )

    # Step 3 — max_cells_native: three refusals at the boundary (floor, type and headroom).
    if body.max_cells_native is not None:
        value = body.max_cells_native
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise MemoryUpdateRefused(422, "max_cells_native must be a positive integer")
        # The cross-field floor, mirroring app/config.py (the load-time backstop). Read from cfg at call
        # time, never hardcoded, so there is no second copy of the default to drift.
        floor = cfg.analysis.grid_max_cells
        if value < floor:
            raise MemoryUpdateRefused(
                422,
                f"max_cells_native must be >= analysis.grid_max_cells ({floor})",
            )
        # The headroom of the allocation this write produces is the ceiling; a value above it is
        # refused. The resolution-time clamp stays as the backstop for config-file values and for an
        # allocation lowered under an already-stored ceiling (the disclosure row still names those).
        shares = cfg.analysis.memory_shares
        cells = runtime_settings.resolve_cells(
            effective_bytes=int(allocation * 1024**3),
            analysis_working_set=float(shares.analysis_working_set),
            native_render=float(shares.native_render),
            zoom_cells_ceiling=value,
        )
        if value > cells.memory_headroom:
            raise MemoryUpdateRefused(
                422,
                (
                    f"max_cells_native must be <= the memory headroom ({cells.memory_headroom} cells at "
                    f"{allocation:g} GB, bound by {'analysis working set' if cells.affordable <= cells.render_bound else 'native render'})"
                ),
            )
        analysis_update["zoom_adaptive"] = {"max_cells_ceiling": value}

    return MemoryUpdatePlan(analysis_update=analysis_update, remove_keys=remove_keys)
