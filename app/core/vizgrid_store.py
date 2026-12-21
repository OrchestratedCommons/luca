# SPDX-License-Identifier: Apache-2.0

"""Store contract, paths and the List's pins.

The layer table (native dtype, fill and encoding), the source/native result dataclasses, the on-disk
path helpers, edition and identity validation, the one pin resolver (`list_pins`) shared by the routes
and the drain, and footprint geometry on the lattice.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

import numpy as np
from shapely.geometry import shape as _shape

from app.core import cache_identity, hydrate
from app.core import sourceconfig
from app.core.datasets import EF_GRID_LAYER_DEFS, RENDER_LAYER_DEFS
from app.results import queries, vintage
from app.tier_contract import FOOTPRINT_SNAP_FACTOR, NativeWindow, native_window_for_bounds, snap_window


# ── the store contract ───────────────────────────────────────────────────────────────────────────────────
VIZGRID_CONTRACT = 1


CHUNK = 512
# CORE_LAYERS are the drained layers; EF_LAYERS are served only on request (never drained, `viz_status` does not describe them).
CORE_LAYERS: tuple[str, ...] = tuple(lid for lid, _label, _ds_key, _hue in RENDER_LAYER_DEFS)
EF_LAYERS: tuple[str, ...] = tuple(lid for lid, _label, _ds_key, _hue in EF_GRID_LAYER_DEFS)
LAYERS: tuple[str, ...] = CORE_LAYERS + EF_LAYERS
LAYER_DS_KEYS: dict[str, str] = {lid: ds_key for lid, _label, ds_key, _hue in (*RENDER_LAYER_DEFS, *EF_GRID_LAYER_DEFS)}
LAYER_CFG_KEYS: dict[str, str] = {lid: hydrate._cfg_key_for_ds(ds_key) for lid, ds_key in LAYER_DS_KEYS.items()}


def active_layers(cfg: Mapping) -> tuple[str, ...]:
    """CORE_LAYERS plus each EF grid layer whose source is configured: the layers whose cfg key or source identity can resolve.

    ONE predicate for "this optional layer is configured". A loop that resolves a cfg key or an identity
    (`current_edition`, `source_identity`, `effective_source`) iterates this, never `LAYERS`.
    """
    return CORE_LAYERS + tuple(layer for layer in EF_LAYERS if sourceconfig.is_configured(cfg, LAYER_CFG_KEYS[layer]))


# The native table. `unencodable` = a source value the encoding cannot hold: written as FILL and
# counted, never as a calculated 0.
NATIVE_DTYPE: dict[str, str] = {"tcl": "uint8", "eftcl": "uint8", "alerts": "uint16", "sbtn": "uint8", "jrc": "uint8"}


NATIVE_FILL: dict[str, int] = {"tcl": 255, "eftcl": 255, "alerts": 0xFFFF, "sbtn": 255, "jrc": 255}
NATIVE_ENCODING: dict[str, str] = {
    "tcl": "tcl-loss-code-u8-v1",
    "eftcl": "tcl-loss-code-u8-v1",
    "alerts": "alerts-class-day-u16-v1",
    "sbtn": "presence-u8-v1",
    "jrc": "presence-u8-v1",
}
ALERT_CONF_CLASS: dict[int, int] = {0: 0, 2: 1, 3: 2, 4: 3}
ALERT_DAY_MAX = 16_382
_EDITION_RE = re.compile(r"^[0-9a-f]{16}$")
_STEP_TOL_DEG = 1e-9


# The float64 intermediate `encode_native` builds is bounded to ONE store chunk row at a time: the
# source is read and encoded in slabs of `CHUNK` rows, so a footprint of ~1e8 px costs one slab's
# intermediate (~CHUNK x width x 8 bytes) instead of the whole window's (~800 MB), plus the encoded copy
# the caller keeps (1-2 bytes/px). No window bound is imposed: the memory profile is bounded by shape, not
# by a refusal that would fail on a large real Location.
_SLAB_ROWS = CHUNK


class OffLattice(ValueError):
    """The source's coordinates are not on the global lattice (or its extent leaves it)."""


@dataclass(frozen=True)
class SourceExtent:
    """The source array's place on the global lattice, derived from its own coordinates."""

    row_offset: int
    col_offset: int
    src_rows: int
    src_cols: int


@dataclass(frozen=True)
class SourceCopy:
    """One encoded copy of a window's pixels, with its global origin."""

    values: np.ndarray
    unencodable_px: int
    row: int
    col: int


@dataclass
class NativeResult:
    """The outcome of one `ensure_native` pass, with its counts."""

    outcome: str
    chunks_published: int
    chunks_unchanged: int
    px_written: int
    unencodable_px: int
    detail: str | None = None


class _StoreMismatch(RuntimeError):
    """An existing store's recorded identity does not match this (layer, edition, source)."""


# ── the paths ────────────────────────────────────────────────────────────────────────────────────────────


def root(cfg) -> Path:
    """`<cache_dir>/vizgrid`; never creates it."""
    return Path(cfg.datasets.cache_dir) / "vizgrid"


def _validate_layer(layer: str) -> None:
    if layer not in LAYERS:
        raise ValueError(f"unknown vizgrid layer: {layer!r} (expected one of {LAYERS})")


def _validate_edition(edition: str) -> None:
    if not isinstance(edition, str) or not _EDITION_RE.match(edition):
        raise ValueError(f"edition must be 16 lowercase hex characters, got {edition!r}")


def _validate_identity(layer: str, edition: str) -> None:
    _validate_layer(layer)
    _validate_edition(edition)


def store_dir(cfg, layer: str, edition: str, factor: int) -> Path:
    """`<cache_dir>/vizgrid/v<contract>/<layer>/<edition>/f<factor>`; never creates it."""
    _validate_identity(layer, edition)
    return root(cfg) / f"v{VIZGRID_CONTRACT}" / layer / edition / f"f{int(factor)}"


def lock_path(cfg, layer: str, edition: str, factor: int, R: int, C: int) -> Path:
    """`<root>/v<contract>/<layer>/<edition>/.locks/f<factor>/<R>_<C>.lock`, OUTSIDE the store, so a
    Clear that moves the store never moves a lock."""
    _validate_identity(layer, edition)
    return (
        root(cfg)
        / f"v{VIZGRID_CONTRACT}"
        / layer
        / edition
        / ".locks"
        / f"f{int(factor)}"
        / f"{int(R)}_{int(C)}.lock"
    )


def _create_lock_path(cfg, layer: str, edition: str, factor: int) -> Path:
    return lock_path(cfg, layer, edition, factor, 0, 0).parent / "create.lock"


def current_edition(cfg, layer: str) -> str:
    """The edition the layer's source reads NOW: `cache_identity.source_identity(cfg, cfg_key)`."""
    _validate_layer(layer)
    return cache_identity.source_identity(cfg, LAYER_CFG_KEYS[layer])


# ── the List's pin: ONE resolver, shared by the routes and the drain ─────────────────────────────────────


def list_pins(conn, cfg, list_id: str) -> dict[str, dict]:
    """The List's pin per layer, resolved from `lists.dataset_version`.

    Per layer: `edition` (None = nothing captured), `calculable` (its edition IS the source read now),
    `version_date` / `date_source` (the recorded `data_used` line, null for `latest_unrecorded` and for a
    missing entry) and `disclosure` (`pinned` / `latest_unrecorded` / `not_captured`; the cells route
    refines a non-calculable pin to `partly_captured` from the response it actually serves).

    The map routes and the drain read this ONE resolver, so a pin cannot come to mean two things. Every
    dataset fact comes from the ONE reader of a List's record (`vintage.recorded_version`), so the pin's
    identity and date can never disagree with the version home or "Data used".
    """
    record = queries.get_list_dataset_versions(conn, list_id).get(list_id)
    out: dict[str, dict] = {}
    row = conn.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()
    has_ef = "ef" in ((row[0] if row else None) or [])
    active = active_layers(cfg)
    for layer in LAYERS:
        cfg_key = LAYER_CFG_KEYS[layer]
        if layer in EF_LAYERS and not (has_ef and layer in active):
            # An EF layer is on-demand: with no configured source or no ef analysis there is no identity to resolve.
            out[layer] = {"edition": None, "calculable": False, "version_date": None, "date_source": None,
                          "disclosure": "not_captured"}
            continue
        current = current_edition(cfg, layer)
        recorded = vintage.recorded_version(record, cfg_key)
        if recorded["state"] == vintage.NOT_CAPTURED:
            # A record with no entry for this cfg_key captured nothing (edition null, no chunks).
            out[layer] = {
                "edition": None,
                "calculable": False,
                "version_date": None,
                "date_source": None,
                "disclosure": "not_captured",
            }
            continue
        if recorded["state"] == vintage.UNRECORDED:
            # An empty, NULL or non-JSON pin records nothing, and a run recorded before `source_identity` existed
            # has no pinned edition: both read the current edition under the red label.
            out[layer] = {
                "edition": current,
                "calculable": True,
                "version_date": None,
                "date_source": None,
                "disclosure": "latest_unrecorded",
            }
            continue
        identity = recorded["identity"]
        calculable = identity == current
        # A pin's date is taken only when the record carries the vintage marker, as it does today by reading
        # `data_used`'s lines, which are empty without the marker.
        marker = recorded["vintage_recorded"]
        out[layer] = {
            "edition": identity,
            "calculable": calculable,
            "version_date": recorded["date"] if marker else None,
            "date_source": recorded["date_kind"] if marker else None,
            "disclosure": "pinned" if calculable else "not_captured",
        }
    return out


def calculable_editions(pins: dict[str, dict]) -> tuple[tuple[str, str], ...]:
    """The calculable layers' `(layer, edition)` pairs, in the module's layer order."""
    return tuple(
        (layer, pins[layer]["edition"])
        for layer in LAYERS
        if pins[layer]["calculable"] and pins[layer]["edition"]
    )


# ── geometry ─────────────────────────────────────────────────────────────────────────────────────────────


def geometry_of(geom):
    """A shapely geometry from a shapely geometry, a GeoJSON mapping or GeoJSON text."""
    if isinstance(geom, str):
        return _shape(json.loads(geom))
    if isinstance(geom, Mapping):
        return _shape(dict(geom))
    if hasattr(geom, "bounds"):
        return geom
    raise ValueError(f"cannot read a geometry from {type(geom)!r}")


def footprint(geom) -> NativeWindow:
    """Footprint B: the geometry's bbox snapped OUT to whole `FOOTPRINT_SNAP_FACTOR` cells."""
    return snap_window(native_window_for_bounds(*geometry_of(geom).bounds), FOOTPRINT_SNAP_FACTOR)


def chunks_meeting(win: NativeWindow, factor: int = 1) -> list[tuple[int, int]]:
    """The store chunks the window meets, ascending (R, C). The store chunk is 512 cells of the tier."""
    factor = int(factor)
    if factor < 1:
        raise ValueError(f"factor must be >= 1, got {factor}")
    size = CHUNK * factor
    if win.row1 <= win.row0 or win.col1 <= win.col0:
        return []
    r0, r1 = win.row0 // size, (win.row1 - 1) // size
    c0, c1 = win.col0 // size, (win.col1 - 1) // size
    return [(R, C) for R in range(r0, r1 + 1) for C in range(c0, c1 + 1)]
