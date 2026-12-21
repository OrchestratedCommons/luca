# SPDX-License-Identifier: Apache-2.0

"""Runtime settings: the overlay file's schema, and the layered resolution (field default, packaged example,
operator config, runtime overlay) of the memory cap and cell budget. Only the overlay's allowlisted keys change
without a restart (saving one clears the cached config); every other setting is read once per process.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Mapping

import yaml
from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

from app.runtime_settings_host import (  # re-export
    HostLimitResolution,
    _V1_UNLIMITED_SENTINEL_THRESHOLD,
    _iter_ancestor_dirs,
    _parse_unified_cgroup_path,
    probe_host_memory_limit,
)

LayerRole = Literal["field_default", "packaged_example", "operator_config", "runtime_overlay"]
LayerState = Literal["not_consulted", "file_absent", "ignored", "rejected", "supplied"]
LayerReason = Literal[
    "unreadable",
    "unparseable",
    "empty_document",
    "root_not_mapping",
    "key_absent",
    "value_not_numeric",
    "value_not_finite",
    "value_out_of_range",
    "schema_violation",
]
CapVsHost = Literal["exceeds", "within_limit", "unknown"]
# Where the working host ceiling comes from, and where a bound's value comes from.
HostCeilingSource = Literal["detected", "override", "entered", "unknown"]
# "config" is the source of the read-only recommended app minimum when config.yaml sets
# analysis.app_min_gb; the OS reserve is "default" or "overlay". One literal per bound, so neither can
# carry the other's source: the reserve is never "config", the minimum never "overlay".
BoundSource = Literal["default", "overlay"]
AppMinSource = Literal["default", "config"]

# OS reserve default = max(3 GB, 10 % of the host ceiling). The recommended app minimum ships as a
# provisional 2.0 GB. The reserve is editable in the UI and persisted in the overlay; these are the
# defaults when the overlay carries no value.
OS_RESERVE_FLOOR_GB = 3.0
OS_RESERVE_HOST_FRACTION = 0.10
APP_MIN_GB_DEFAULT = 2.0


def validate_positive_gb(value: object) -> float:
    """A bound expressed in GB: a finite number strictly above zero (bool is not a number)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("value_not_numeric")
    candidate = float(value)
    if not math.isfinite(candidate):
        raise ValueError("value_not_finite")
    if candidate <= 0:
        raise ValueError("value_out_of_range")
    return candidate


class RuntimeOverlayZoomAdaptive(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_cells_ceiling: int | None = None


class RuntimeOverlayAnalysis(BaseModel):
    model_config = ConfigDict(extra="forbid")
    memory_budget_gb: float | None = None
    # The overlay allowlist includes analysis.zoom_adaptive.max_cells_ceiling (the storage path of
    # the wire `max_cells_native`). Memory shares are not in the allowlist and are never written
    # to the overlay: they are load-time only and read-only derived.
    zoom_adaptive: RuntimeOverlayZoomAdaptive | None = None
    # Three more allowlisted keys: the typed / overriding host ceiling, the editable OS reserve and
    # the (legacy) app minimum. All three are GB, positive and finite; anything else rejects the whole
    # overlay (schema_violation) so a bad value can never silently become a bound. Shares stay out of
    # the allowlist.
    host_limit_gb: float | None = None
    os_reserve_gb: float | None = None
    # `app_min_gb` is no longer read (the recommended minimum comes from config.yaml
    # analysis.app_min_gb, else the provisional default) and is no longer accepted by the PUT. The key
    # stays tolerated here so an older overlay still loads (a stale value must not reject the whole
    # overlay and take the memory settings with it); the next Apply drops it from the file.
    app_min_gb: float | None = None

    @field_validator("host_limit_gb", "os_reserve_gb", "app_min_gb", mode="before")
    @classmethod
    def _positive_gb(cls, value: object) -> float | None:
        if value is None:
            return None
        return validate_positive_gb(value)


class RuntimeOverlayZarrStore(BaseModel):
    """The one runtime-writable zarr-store key: `max_gb`. The cache cap can be set at runtime, so
    this key is in the overlay allowlist; everything else in `datasets.zarr_store` stays restart-bound config. A non-positive or non-finite
    value rejects the whole overlay (schema_violation), never silently becomes a cap."""

    model_config = ConfigDict(extra="forbid")
    max_gb: float | None = None

    @field_validator("max_gb", mode="before")
    @classmethod
    def _positive_gb(cls, value: object) -> float | None:
        if value is None:
            return None
        return validate_positive_gb(value)


class RuntimeOverlayDatasets(BaseModel):
    model_config = ConfigDict(extra="forbid")
    zarr_store: RuntimeOverlayZarrStore | None = None


class RuntimeOverlayViz(BaseModel):
    """The one allowlisted `viz` key: `grid_store_max_gb`, the map store's own size limit. The limit
    applies as soon as it is saved: the PUT persists it here and clears the cached config, so the next
    `load_config` merges it (beside the `analysis.zoom_adaptive.max_cells_ceiling` merge) and
    `vizgrid._storage_limit_bytes` reads the new value from that config at its next pass. The config is
    otherwise cached for the life of the process, so only these overlay keys take effect without a restart. The other `viz.*` keys stay restart-bound
    config and are not in the allowlist; `extra="forbid"` rejects the
    whole overlay for any other key, so a bad value can never silently become a bound."""

    model_config = ConfigDict(extra="forbid")
    grid_store_max_gb: float | None = None

    @field_validator("grid_store_max_gb", mode="before")
    @classmethod
    def _positive_gb(cls, value: object) -> float | None:
        if value is None:
            return None
        return validate_positive_gb(value)


class RuntimeOverlaySecurity(BaseModel):
    """The allowlisted `security` keys: the user's credential SOURCE choices.

    `credential_source_pins` maps a credential to the source the user chose in Settings; `credential_names`
    maps a credential and a named source to the lookup names the user typed (the shipped config values are
    the defaults, and deleting the override restores them). Both are app-written, live at the next load, and
    never stored in a secret store. Values are typed as `str`/`list[str]` ONLY: a pin naming a source this
    build no longer registers must block its own credential, never reject the whole overlay (which would
    also drop the memory settings it carries). The deployer's lock is NOT here — it is config.yaml, which the
    app never writes."""

    model_config = ConfigDict(extra="forbid")
    credential_source_pins: dict[str, str] | None = None
    credential_names: dict[str, dict[str, dict[str, list[str]]]] | None = None


class RuntimeOverlay(BaseModel):
    model_config = ConfigDict(extra="forbid")
    analysis: RuntimeOverlayAnalysis | None = None
    datasets: RuntimeOverlayDatasets | None = None
    viz: RuntimeOverlayViz | None = None
    security: RuntimeOverlaySecurity | None = None


def overlay_zarr_max_gb(overlay_path: Path) -> float | None:
    """The overlay's `datasets.zarr_store.max_gb`, or None when the overlay/keys are absent. Only called after
    the overlay passed schema validation, so a present value is a positive finite number."""
    document = read_overlay_document(overlay_path)
    datasets = document.get("datasets") if document else None
    if not isinstance(datasets, Mapping):
        return None
    zarr_store = datasets.get("zarr_store")
    if not isinstance(zarr_store, Mapping):
        return None
    value = zarr_store.get("max_gb")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return None


class MemoryCapLayer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: LayerRole
    path: str | None
    state: LayerState
    reason: LayerReason | None
    value_gb: float | None
    contributes: bool
    winning: bool


class CellsResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")

    affordable: int                 # derived from the analysis share (analysis_budget_bytes // 24)
    analysis_budget_bytes: int      # int(parent * shares.analysis_working_set), truncated toward zero
    render_budget_bytes: int        # int(parent * shares.native_render), truncated; the single producer
    render_bound: int               # int(render_budget_bytes // BYTES_PER_RENDER_CELL), from the stored int
    memory_headroom: int            # min(affordable, render_bound)
    ceiling: int                    # max_cells_native as configured
    effective_ceiling: int          # min(ceiling, memory_headroom): the clamp
    ceiling_term: Literal["analysis_working_set", "native_render", "max_cells"]  # 3 members
    # Note: `ceiling_term` is not the wire's `binding_term` (4 members). It names which config
    # node owns `effective_ceiling`, resolved at config load. Both come from the one
    # `tightest()` helper so the vocabulary is shared even though the domains are not.


class MemoryBoundsResolution(BaseModel):
    """The bounds around the app allocation, resolved at config load.

    host ceiling: the detected limit (read-only) unless an override is stored (`host_limit_gb`); when
    the probe cannot determine one, the stored value is the entered ceiling; with neither, unknown.
    OS reserve: the stored `os_reserve_gb`, else max(3 GB, 10 % of the ceiling). App minimum
    (read-only): config.yaml `analysis.app_min_gb` when set (source "config"), else the provisional
    2.0 GB (source "default"), never the overlay or the page. allocation_max = ceiling - reserve
    (None when the ceiling is unknown). `allocation_below_min` is a warning flag (a floor with a
    warning, never a block); `allocation_exceeds_max` is the blocking flag the PUT refuses on.
    """

    model_config = ConfigDict(extra="forbid")

    host_ceiling_gb: float | None
    host_ceiling_source: HostCeilingSource
    host_limit_override_gb: float | None
    os_reserve_gb: float
    os_reserve_source: BoundSource
    os_reserve_default_gb: float
    app_min_gb: float
    app_min_source: AppMinSource
    app_min_provisional: bool
    allocation_max_gb: float | None
    allocation_below_min: bool
    allocation_exceeds_max: bool


def default_os_reserve_gb(host_ceiling_gb: float | None) -> float:
    """max(3 GB, 10 % of the host); the 3 GB floor alone when the host is unknown."""
    if host_ceiling_gb is None:
        return OS_RESERVE_FLOOR_GB
    return max(OS_RESERVE_FLOOR_GB, OS_RESERVE_HOST_FRACTION * float(host_ceiling_gb))


def resolve_host_ceiling(
    host_limit: HostLimitResolution, host_limit_override_gb: float | None
) -> tuple[float | None, HostCeilingSource]:
    """A stored value overrides a detected limit (or is the ceiling when nothing was detected);
    without one the detected value is the ceiling; with neither the ceiling is unknown."""
    if host_limit_override_gb is not None:
        if host_limit.state == "detected" and host_limit.value_gb is not None:
            return float(host_limit_override_gb), "override"
        return float(host_limit_override_gb), "entered"
    if host_limit.state == "detected" and host_limit.value_gb is not None:
        return float(host_limit.value_gb), "detected"
    return None, "unknown"


def resolve_bounds(
    *,
    host_limit: HostLimitResolution,
    effective_gb: float,
    host_limit_override_gb: float | None = None,
    os_reserve_override_gb: float | None = None,
    app_min_config_gb: float | None = None,
) -> MemoryBoundsResolution:
    ceiling, source = resolve_host_ceiling(host_limit, host_limit_override_gb)
    reserve_default = default_os_reserve_gb(ceiling)
    reserve = float(os_reserve_override_gb) if os_reserve_override_gb is not None else reserve_default
    # The recommended minimum is config-sourced (read-only); the overlay's stale app_min_gb is never read.
    app_min = float(app_min_config_gb) if app_min_config_gb is not None else APP_MIN_GB_DEFAULT
    allocation_max = (ceiling - reserve) if ceiling is not None else None
    if allocation_max is not None and allocation_max < 0:
        allocation_max = 0.0
    return MemoryBoundsResolution(
        host_ceiling_gb=ceiling,
        host_ceiling_source=source,
        host_limit_override_gb=(float(host_limit_override_gb) if host_limit_override_gb is not None else None),
        os_reserve_gb=reserve,
        os_reserve_source=("overlay" if os_reserve_override_gb is not None else "default"),
        os_reserve_default_gb=reserve_default,
        app_min_gb=app_min,
        app_min_source=("config" if app_min_config_gb is not None else "default"),
        app_min_provisional=(app_min_config_gb is None),
        allocation_max_gb=allocation_max,
        allocation_below_min=(float(effective_gb) < app_min),
        allocation_exceeds_max=(allocation_max is not None and float(effective_gb) > allocation_max + 1e-9),
    )


OVERLAY_BOUND_KEYS = ("host_limit_gb", "os_reserve_gb", "app_min_gb")


def overlay_bound_overrides(overlay_path: Path) -> dict[str, float | None]:
    """The three bound keys as the overlay stores them (None when absent). Only called after the
    overlay passed schema validation, so a present value is a positive finite number."""
    out: dict[str, float | None] = {key: None for key in OVERLAY_BOUND_KEYS}
    document = read_overlay_document(overlay_path)
    analysis = document.get("analysis") if document else None
    if not isinstance(analysis, Mapping):
        return out
    for key in OVERLAY_BOUND_KEYS:
        value = analysis.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = float(value)
    return out


class MemoryCapResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")

    effective_gb: float
    effective_bytes: int
    effective_source: LayerRole
    layers: list[MemoryCapLayer]
    overridden_layers: list[LayerRole]
    host_limit: HostLimitResolution
    cap_vs_host: CapVsHost
    cells: CellsResolution
    # The resolved bounds; None only on a directly-constructed resolution (test harness).
    bounds: MemoryBoundsResolution | None = None


@dataclass(frozen=True)
class _LayerEval:
    role: LayerRole
    path: str | None
    state: LayerState
    reason: LayerReason | None
    value_gb: float | None


_MIN_NONZERO_BYTE_BUDGET_GB = 1.0 / float(1024**3)

# The wire cost of one rendered grid cell (uncompressed JSON). Measured on a real polygon list with
# 4,000 cells at stride, using the real `GridCell.model_dump_json()` + `GridLayerValues.model_dump_json()`:
# `cells[]` 119.1 B + four saturated `RENDER_LAYER_DEFS` layers 75.1 B.
# Re-measure when `GridCell`, `GridLayerValues`, or `RENDER_LAYER_DEFS` change.
# 194.2 is the saturated figure: bare is 119.1, a 1.63x spread, and a bound calibrated on a
# sparse polygon under-bounds a dense one by 63% exactly where the payload is largest
# (`app/core/gridcells.py`, `if np.any(Vb):`: values are written only where a layer has presence).
# 194.2 is a measured cost, not an allocation: a property of the `native_render` subsidiary,
# never a top-level knob.
BYTES_PER_RENDER_CELL = 194.2

# The total order for `tightest()`. Ties resolve to the term listed first, which
# reports the term whose relief is necessary, not the one easiest to raise: memory terms
# outrank cell-count terms; `zoom_curve` ranks last, being the only term that cannot
# be raised from Settings at all.
_TIGHTEST_ORDER = ("analysis_working_set", "native_render", "max_cells", "zoom_curve")


def tightest(candidates: Mapping[str, int]) -> tuple[int, str]:
    """Select the numerically smallest bound, breaking ties by the total order above.

    `analysis_working_set` > `native_render` > `max_cells` > `zoom_curve`.
    It is the single producer of every `ceiling_term`, `binding_term` and `binding_cells`
    value in the system: no call site re-derives a term by comparing bounds itself.
    """
    best_value: int | None = None
    best_term: str | None = None
    for term in _TIGHTEST_ORDER:
        if term not in candidates:
            continue
        value = candidates[term]
        if best_value is None or value < best_value:
            best_value = value
            best_term = term
    if best_term is None or best_value is None:
        raise ValueError("tightest: at least one candidate bound is required")
    return best_value, best_term


def resolve_cells(
    *,
    effective_bytes: int,
    analysis_working_set: float,
    native_render: float,
    zoom_cells_ceiling: int,
) -> CellsResolution:
    """Config-level cell resolution, computed once at config load.

    `effective_bytes` is the resolved parent budget.
    `analysis_budget_bytes`/`render_budget_bytes` truncate toward zero: a budget that
    rounds up spends a byte its share did not allocate, so the subsidiaries truncate
    identically and their sum can never exceed the parent. `render_bound` derives from the
    stored int, never a re-multiplied float.
    """
    analysis_budget_bytes = int(effective_bytes * analysis_working_set)
    render_budget_bytes = int(effective_bytes * native_render)
    affordable = analysis_budget_bytes // _cells_denominator()
    render_bound = int(render_budget_bytes // BYTES_PER_RENDER_CELL)
    memory_headroom = min(affordable, render_bound)
    effective_ceiling, ceiling_term = tightest(
        {
            "analysis_working_set": affordable,
            "native_render": render_bound,
            "max_cells": int(zoom_cells_ceiling),
        }
    )
    return CellsResolution(
        affordable=affordable,
        analysis_budget_bytes=analysis_budget_bytes,
        render_budget_bytes=render_budget_bytes,
        render_bound=render_bound,
        memory_headroom=memory_headroom,
        ceiling=int(zoom_cells_ceiling),
        effective_ceiling=effective_ceiling,
        ceiling_term=ceiling_term,
    )


def _memory_budget_reason(value: object) -> LayerReason | None:
    if isinstance(value, bool):
        return "value_not_numeric"
    if not isinstance(value, (int, float)):
        return "value_not_numeric"
    candidate = float(value)
    if not math.isfinite(candidate):
        return "value_not_finite"
    if candidate <= 0:
        return "value_out_of_range"
    # Keep the value in-range for the int(GB * 1024**3) budget conversion used by
    # request-path gates: values that truncate to 0 bytes are rejected instead of
    # silently becoming a perpetual-beyond cap.
    if candidate < _MIN_NONZERO_BYTE_BUDGET_GB:
        return "value_out_of_range"
    return None


def validate_memory_budget_gb(value: object) -> float:
    reason = _memory_budget_reason(value)
    if reason is not None:
        raise ValueError(reason)
    return float(value)


def _is_same_or_within(candidate: Path, target: Path) -> bool:
    return candidate == target or target in candidate.parents


def assert_overlay_path_safe(
    *,
    overlay_path: Path,
    config_path: Path,
    example_path: Path,
    secret_key_file: Path,
    secret_store_dir: Path,
    generated_key_file: Path | None = None,
    allow_missing_parent: bool = False,
) -> Path:
    overlay_resolved = overlay_path.resolve()
    targets = {
        "config_path": config_path.resolve(),
        "packaged_example": example_path.resolve(),
        "security.secret_key_file": secret_key_file.resolve(),
        "security.secret_store_dir": secret_store_dir.resolve(),
    }
    if generated_key_file is not None:
        # The master key the app generates under security.state_dir
        targets["security.state_dir key"] = generated_key_file.resolve()
    for label, target in targets.items():
        # Reject both containment directions: overlay nested in a protected target,
        # or a protected target nested inside the overlay path.
        if _is_same_or_within(overlay_resolved, target) or _is_same_or_within(target, overlay_resolved):
            raise ValueError(
                "runtime.overlay_path collision "
                f"(target={label}, overlay_path={overlay_resolved}, target_path={target})"
            )

    overlay_parent = overlay_resolved.parent
    if not overlay_parent.exists() or not overlay_parent.is_dir():
        if not allow_missing_parent:
            raise ValueError(
                "runtime.overlay_path parent directory must exist "
                f"(overlay_path={overlay_resolved}, parent={overlay_parent})"
            )

    return overlay_resolved


def _rejected_eval(*, role: LayerRole, path: str | None, reason: LayerReason) -> _LayerEval:
    return _LayerEval(role=role, path=path, state="rejected", reason=reason, value_gb=None)


def _evaluate_mapping_layer(
    *,
    role: LayerRole,
    path: str,
    document: object,
    enforce_overlay_schema: bool,
) -> _LayerEval:
    if document is None:
        return _LayerEval(
            role=role,
            path=path,
            state="ignored",
            reason="empty_document",
            value_gb=None,
        )
    if not isinstance(document, Mapping):
        return _rejected_eval(role=role, path=path, reason="root_not_mapping")

    if enforce_overlay_schema:
        try:
            RuntimeOverlay.model_validate(document)
        except ValidationError:
            return _rejected_eval(role=role, path=path, reason="schema_violation")

    analysis_value = document.get("analysis")
    if not isinstance(analysis_value, Mapping) or "memory_budget_gb" not in analysis_value:
        return _LayerEval(
            role=role,
            path=path,
            state="ignored",
            reason="key_absent",
            value_gb=None,
        )

    memory_budget_raw = analysis_value.get("memory_budget_gb")
    reason = _memory_budget_reason(memory_budget_raw)
    if reason is not None:
        return _rejected_eval(role=role, path=path, reason=reason)

    return _LayerEval(
        role=role,
        path=path,
        state="supplied",
        reason=None,
        value_gb=float(memory_budget_raw),
    )


def _evaluate_runtime_overlay_layer(overlay_path: Path) -> _LayerEval:
    resolved_path = str(overlay_path.resolve())
    try:
        raw = overlay_path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return _LayerEval(
            role="runtime_overlay",
            path=resolved_path,
            state="file_absent",
            reason=None,
            value_gb=None,
        )
    except UnicodeDecodeError:
        return _rejected_eval(role="runtime_overlay", path=resolved_path, reason="unreadable")
    except OSError:
        return _rejected_eval(role="runtime_overlay", path=resolved_path, reason="unreadable")

    try:
        document = yaml.safe_load(raw)
    except yaml.YAMLError:
        return _rejected_eval(role="runtime_overlay", path=resolved_path, reason="unparseable")

    return _evaluate_mapping_layer(
        role="runtime_overlay",
        path=resolved_path,
        document=document,
        enforce_overlay_schema=True,
    )


def read_overlay_document(overlay_path: Path) -> dict | None:
    """The parsed overlay mapping, or None when absent/empty/not-a-mapping.

    Used by load_config to merge the overlay's allowed keys into the config: the runtime
    PUT writes them, and only load_config can apply them (the resolution layer carries the
    memory budget; the `zoom_adaptive.max_cells_ceiling` key is merged here). Does
    not raise: the layer evaluation (`_evaluate_runtime_overlay_layer`) owns error
    classification, and this read only runs after that evaluation has already validated the
    document.
    """
    try:
        raw = overlay_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    try:
        document = yaml.safe_load(raw)
    except yaml.YAMLError:
        return None
    if not isinstance(document, Mapping):
        return None
    return dict(document)


def _raise_if_rejected(layer: _LayerEval) -> None:
    if layer.state != "rejected":
        return
    raise ValueError(
        f"{layer.role} rejected ({layer.reason})"
        + (f" at {layer.path}" if layer.path is not None else "")
    )


def _effective_source_from_layers(layers: list[_LayerEval]) -> tuple[LayerRole, float]:
    supplied = [(idx, layer) for idx, layer in enumerate(layers) if layer.state == "supplied"]
    if not supplied:
        raise ValueError("no supplied memory budget layer")
    idx, winner = supplied[-1]
    if winner.value_gb is None:
        raise ValueError(f"winning layer {winner.role} has no value")
    return layers[idx].role, winner.value_gb


def _build_layers_with_flags(
    layers: list[_LayerEval],
    *,
    winning_role: LayerRole,
) -> list[MemoryCapLayer]:
    out: list[MemoryCapLayer] = []
    for layer in layers:
        contributes = layer.state == "supplied"
        winning = layer.role == winning_role
        out.append(
            MemoryCapLayer(
                role=layer.role,
                path=layer.path,
                state=layer.state,
                reason=layer.reason,
                value_gb=layer.value_gb,
                contributes=contributes,
                winning=winning,
            )
        )
    return out


def _overridden_layers(layers: list[MemoryCapLayer]) -> list[LayerRole]:
    out: list[LayerRole] = []
    for layer in layers:
        if layer.role == "field_default":
            continue
        if layer.contributes and not layer.winning:
            out.append(layer.role)
    return out


def _cells_denominator() -> int:
    from app.core.footprint import BYTES_PER_CELL, N_DATASETS

    return int(BYTES_PER_CELL) * int(N_DATASETS)


def resolve_memory_cap(
    *,
    packaged_example_path: Path,
    packaged_example_consulted: bool,
    packaged_example_exists: bool,
    packaged_example_document: object,
    operator_config_path: Path,
    operator_config_exists: bool,
    operator_config_document: object,
    runtime_overlay_path: Path,
    field_default_gb: float,
    zoom_cells_ceiling: int,
    # The `memory_shares` model (app.config.MemorySharesConfig), duck-typed rather than
    # imported to avoid the config<->runtime import cycle. Exposes analysis_working_set and
    # native_render as floats; shares are read-only derived and never overlay-writable.
    shares: object,
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    proc_self_cgroup_path: Path = Path("/proc/self/cgroup"),
    # config.yaml analysis.app_min_gb (None means the provisional default); the only source of the
    # recommended minimum. The overlay's app_min_gb is tolerated at load and ignored here.
    app_min_gb: float | None = None,
) -> MemoryCapResolution:
    default_layer = _LayerEval(
        role="field_default",
        path=None,
        state="supplied",
        reason=None,
        value_gb=validate_memory_budget_gb(field_default_gb),
    )

    packaged_path_str = str(packaged_example_path.resolve())
    if not packaged_example_consulted:
        packaged_layer = _LayerEval(
            role="packaged_example",
            path=packaged_path_str,
            state="not_consulted",
            reason=None,
            value_gb=None,
        )
    elif not packaged_example_exists:
        packaged_layer = _LayerEval(
            role="packaged_example",
            path=packaged_path_str,
            state="file_absent",
            reason=None,
            value_gb=None,
        )
    else:
        packaged_layer = _evaluate_mapping_layer(
            role="packaged_example",
            path=packaged_path_str,
            document=packaged_example_document,
            enforce_overlay_schema=False,
        )
        _raise_if_rejected(packaged_layer)

    operator_path_str = str(operator_config_path.resolve())
    if not operator_config_exists:
        operator_layer = _LayerEval(
            role="operator_config",
            path=operator_path_str,
            state="file_absent",
            reason=None,
            value_gb=None,
        )
    else:
        operator_layer = _evaluate_mapping_layer(
            role="operator_config",
            path=operator_path_str,
            document=operator_config_document,
            enforce_overlay_schema=False,
        )
        _raise_if_rejected(operator_layer)

    runtime_layer = _evaluate_runtime_overlay_layer(runtime_overlay_path)

    layer_stack = [default_layer, packaged_layer, operator_layer, runtime_layer]
    winning_role, effective_gb = _effective_source_from_layers(layer_stack)
    effective_bytes = int(effective_gb * 1024**3)

    layers = _build_layers_with_flags(layer_stack, winning_role=winning_role)
    overridden_layers = _overridden_layers(layers)

    host_limit = probe_host_memory_limit(
        cgroup_root=cgroup_root,
        proc_self_cgroup_path=proc_self_cgroup_path,
    )
    if host_limit.state == "cannot_determine" or host_limit.value_gb is None:
        cap_vs_host: CapVsHost = "unknown"
    elif effective_gb > host_limit.value_gb:
        cap_vs_host = "exceeds"
    else:
        cap_vs_host = "within_limit"

    cells = resolve_cells(
        effective_bytes=effective_bytes,
        analysis_working_set=float(getattr(shares, "analysis_working_set")),
        native_render=float(getattr(shares, "native_render")),
        zoom_cells_ceiling=zoom_cells_ceiling,
    )

    # The bounds from the overlay's three keys (a rejected overlay contributes nothing;
    # load_config refuses it by name right after this returns).
    overrides = (
        overlay_bound_overrides(runtime_overlay_path)
        if runtime_layer.state != "rejected"
        else {key: None for key in OVERLAY_BOUND_KEYS}
    )
    bounds = resolve_bounds(
        host_limit=host_limit,
        effective_gb=effective_gb,
        host_limit_override_gb=overrides["host_limit_gb"],
        os_reserve_override_gb=overrides["os_reserve_gb"],
        app_min_config_gb=app_min_gb,  # overrides["app_min_gb"] (a stale overlay value) is deliberately not read
    )

    return MemoryCapResolution(
        effective_gb=effective_gb,
        effective_bytes=effective_bytes,
        effective_source=winning_role,
        layers=layers,
        overridden_layers=overridden_layers,
        host_limit=host_limit,
        cap_vs_host=cap_vs_host,
        cells=cells,
        bounds=bounds,
    )
