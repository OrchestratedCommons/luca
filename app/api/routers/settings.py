# SPDX-License-Identifier: Apache-2.0
"""Settings routes (`/api/settings`): Local data and Map visualizations here, the rest in the `settings_*` modules.

The memory, downloads, credentials and sources routes live in sibling modules and are included in this module's
`router`, so `app.include_router(settings.router)` serves all of them under one prefix.
"""

import logging

import yaml
from fastapi import APIRouter, Depends, HTTPException, Query

from app.api import deps, schemas
from app.api import local_data_versions as ldv
from app.api.deps import get_config, get_db, get_db_rw
from app.api.routers import settings_credentials, settings_credential_sources, settings_downloads, settings_memory, settings_sources
from app.api.routers.maps import (
    _viz_clear_body,
    _viz_clear_refusal,
    _viz_list_refs,
    _viz_refusal,
)
from app.api.routers.settings_memory import _atomic_write_yaml, _overlay_write_target
from app.config import AppConfig
from app.core import vizgrid, zarr_store
from app.results import queries
import app.runtime_settings as runtime_settings

router = APIRouter(prefix="/api/settings", tags=["settings"])
router.include_router(settings_memory.router)
router.include_router(settings_downloads.router)
router.include_router(settings_credentials.router)
router.include_router(settings_credential_sources.router)
router.include_router(settings_sources.router)

logger = logging.getLogger(__name__)


# ── Settings "Local data": thin pass-throughs over `app/core/zarr_store.py` ─────────────────────
# Three routes over the store (inventory / delete / enforce) plus the runtime-overlay cap write.
# They redefine none of the store's contract: every token it produces (`refusal`, `date_source`, `kind`)
# rides the wire unchanged, and the response model adds exactly one key (`first_cached`) so a "First saved"
# row can render its date. Mirrors web/src/components/SettingsLocalData.tsx.
LOCAL_DATA_MIN_GB = 1.0
LOCAL_DATA_MAX_GB = 10000.0
GIB = 1024 ** 3
LOCAL_DATA_MAX_IDS = 500


def _local_data_max_gb(cfg: AppConfig) -> tuple[float, str]:
    """(cap, source) for the live limit. The value always comes from `zarr_store.max_gb`; this function
    decides only the source label: "overlay" when the runtime overlay holds a value, else "config" when the
    operator's file sets `datasets.zarr_store.max_gb` explicitly, else "default".

    A read-only GET must not 500 on an unsafe overlay path: when the path-safety re-assertion raises, the value
    is still A's oracle and the label falls back to the config/default rule, with a warning naming the branch.
    `zarr_store.max_gb` reads the overlay itself, so that fallback label can understate where the value came from;
    the value is the enforced one either way, which is the only claim the page makes."""
    store_cfg = getattr(cfg.datasets, "zarr_store", None)
    explicitly_set = "max_gb" in getattr(store_cfg, "model_fields_set", set())
    fallback_source = "config" if explicitly_set else "default"
    try:
        overlay_path = _overlay_write_target(cfg)
        overlay_value = runtime_settings.overlay_zarr_max_gb(overlay_path)
    except Exception:  # noqa: BLE001 - an unsafe or unreadable overlay falls back to the config/default rule
        logger.warning(
            "local data: the runtime overlay path failed its safety check or could not be read; the cap value "
            "still comes from zarr_store.max_gb (which reads the overlay itself), so max_gb_source reads %r "
            "while the overlay may supply the value",
            fallback_source,
            exc_info=True,
        )
        overlay_value = None
    if overlay_value is not None:
        return zarr_store.max_gb(cfg), "overlay"
    return zarr_store.max_gb(cfg), fallback_source


def _local_data_wire_entry(entry: dict) -> dict:
    """The one inventory -> wire translation: `size_complete` never reaches the wire; an entry not fully
    measured carries `size_bytes: None` instead, so no total is stated over an unmeasured part."""
    wire = {key: value for key, value in entry.items() if key != "size_complete"}
    if not entry.get("size_complete", True):
        wire["size_bytes"] = None
    return wire


def _local_data_wire_total(entries: list[dict], *, shared: bool) -> int | None:
    """A per-kind total over the wire entries, or `None` when any of its parts is `None`."""
    parts = [e for e in entries if (e["kind"] == "shared") == shared]
    if any(e["size_bytes"] is None for e in parts):
        return None
    return sum(int(e["size_bytes"]) for e in parts)


def _local_data_over_limit(entries: list[dict], max_gb: float) -> bool | None:
    """The tri-state over-limit flag over the wire entries: True when the known shared bytes already exceed
    the cap (even with a part unmeasured), None when they do not and a shared part is unmeasured, else False."""
    shared = [e for e in entries if e["kind"] == "shared"]
    known = sum(int(e["size_bytes"]) for e in shared if e["size_bytes"] is not None)
    if known > max_gb * GIB:
        return True
    if any(e["size_bytes"] is None for e in shared):
        return None
    return False


def _local_data_payload(cfg: AppConfig) -> ldv.LocalDataResponse:
    # The translation runs first, so every figure below is derived from what the wire will carry.
    entries = [_local_data_wire_entry(entry) for entry in zarr_store.inventory(cfg)]
    max_gb, max_gb_source = _local_data_max_gb(cfg)
    versioned, lists_state, datasets = ldv.compose(cfg, entries, vizgrid.LAYER_CFG_KEYS)
    return ldv.LocalDataResponse(
        entries=[ldv.LocalDataEntry(**entry) for entry in versioned], lists_state=lists_state, datasets=datasets,
        cache_used_bytes=_local_data_wire_total(entries, shared=True),
        other_bytes=_local_data_wire_total(entries, shared=False),
        over_limit=_local_data_over_limit(entries, max_gb),
        max_gb=max_gb,
        max_gb_source=max_gb_source,  # type: ignore[arg-type]
    )


@router.get("/local-data", response_model=ldv.LocalDataResponse)
def get_local_data(cfg: AppConfig = Depends(get_config)) -> ldv.LocalDataResponse:
    """GET /api/settings/local-data — every local zarr layer the store knows about, plus the two per-kind totals
    (`cache_used_bytes` is the only one the limit governs) and the live cap with its source."""
    return _local_data_payload(cfg)


@router.post("/local-data/delete", response_model=schemas.LocalDataDeleteResult)
def delete_local_data(
    body: schemas.LocalDataDeleteRequest,
    cfg: AppConfig = Depends(get_config),
) -> schemas.LocalDataDeleteResult:
    """POST /api/settings/local-data/delete — the store's per-id outcome, unchanged. The three list refusals are 422
    and nothing is removed: an id the store does not know is not a 422 (it answers `unknown_id` for it)."""
    ids = list(body.ids)
    if not ids:
        raise HTTPException(status_code=422, detail="ids_empty")
    if len(ids) > LOCAL_DATA_MAX_IDS:
        raise HTTPException(status_code=422, detail="ids_too_many")
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="ids_duplicate")
    return schemas.LocalDataDeleteResult(**zarr_store.delete(cfg, ids))


@router.get("/local-data/max-size", response_model=ldv.LocalDataResponse)
def get_local_data_max_size(cfg: AppConfig = Depends(get_config)) -> ldv.LocalDataResponse:
    """GET /api/settings/local-data/max-size — the same payload the inventory route returns."""
    return _local_data_payload(cfg)


@router.put("/local-data/max-size", response_model=ldv.LocalDataResponse)
def put_local_data_max_size(
    body: schemas.LocalDataMaxSizeUpdate,
    cfg: AppConfig = Depends(get_config),
) -> ldv.LocalDataResponse:
    """PUT /api/settings/local-data/max-size — write ONLY `datasets.zarr_store.max_gb` into the runtime overlay
    (existing keys preserved, tmp + atomic replace, the same path-safety assertion the memory PUT uses), reload
    the config, run one eviction pass under the new cap, and return the reloaded payload."""
    try:
        value = runtime_settings.validate_positive_gb(body.max_gb)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"max_gb: {exc}") from exc
    if not (LOCAL_DATA_MIN_GB <= value <= LOCAL_DATA_MAX_GB):
        raise HTTPException(status_code=422, detail="max_gb: value_out_of_range")

    overlay_path = _overlay_write_target(cfg)
    existing: dict = {}
    if overlay_path.exists():
        try:
            parsed = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                existing = parsed
        except (OSError, yaml.YAMLError):
            raise HTTPException(status_code=500, detail="runtime overlay is unreadable") from None

    document = dict(existing)
    datasets_section = dict(document.get("datasets") or {})
    zarr_section = dict(datasets_section.get("zarr_store") or {})
    zarr_section["max_gb"] = value
    datasets_section["zarr_store"] = zarr_section
    document["datasets"] = datasets_section
    try:
        _atomic_write_yaml(overlay_path, document)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="failed to persist runtime overlay") from exc

    # The next Depends(get_config) re-reads the overlay (the cache_clear idiom the memory PUT uses), and
    # the eviction pass runs under the freshly loaded config.
    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if cache_clear is not None and callable(cache_clear):
        cache_clear()
    fresh = deps.get_config()
    zarr_store.enforce(fresh)
    return _local_data_payload(fresh)


# ── Settings "Map visualizations": the card payload and the List / app-wide clears ───────
# The card reads one payload (the store's usage, the live limit, the stored editions and the earlier-format
# breakdown) and the clear buttons post to the grid core (`app/core/vizgrid.py`) through the same refusal
# shape the Location clear routes use. `GET /local-data` does not cover it: the map card is its own surface
# over its own store. The limit PUT reuses the max-size route's idioms: the same path-safe
# `_overlay_write_target` + `_atomic_write_yaml`, the same `get_config.cache_clear()` reload, and the same
# `max_gb: <reason>` refusal strings (with `viz.grid_store_max_gb` as the only new overlay key).
MAP_DATA_MAX_GB = 10000.0
MAP_DATA_MAX_IDS = 500


def _map_data_ids(raw) -> list[str]:
    """The ids a map-data List route was given (the POST body, or the overlap GET's comma-split query),
    checked in the order `delete_local_data` checks its own: empty, then > 500, then duplicates. Each
    refusal is a 422 raised from the handler, never from a model."""
    ids = [str(part).strip() for part in raw if str(part).strip()]
    if not ids:
        raise HTTPException(status_code=422, detail={"code": "ids_empty"})
    if len(ids) > MAP_DATA_MAX_IDS:
        raise HTTPException(status_code=422, detail={"code": "ids_too_many"})
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail={"code": "ids_duplicate"})
    return ids


def _map_data_targets(conn, list_ids) -> list[tuple[str, int]]:
    """Every Location of every selected List, as one target set. An id no List answers is
    `list_not_found`, never silently dropped."""
    targets: list[tuple[str, int]] = []
    for list_id in list_ids:
        if queries.get_list_meta(conn, list_id) is None:
            raise _viz_refusal(404, "list_not_found", f"list {list_id!r} not found")
        rows = conn.execute(
            "SELECT location_id FROM post2020_results WHERE list_id = ? AND location_id != -1",
            [list_id],
        ).fetchall()
        targets.extend((list_id, int(location_id)) for (location_id,) in rows)
    return targets


def _map_data_version_dates(cfg: AppConfig, conn, wanted) -> dict[tuple[str, str], str | None]:
    """`version_date` per stored `(layer, edition)`: the first non-null `list_pins` date over the Lists in
    ascending `list_id`, else absent (the card renders "Date unknown")."""
    dates: dict[tuple[str, str], str | None] = {}
    if not queries.display_tables_exist(conn):   # a fresh install: no Lists yet, so no dates
        return dates
    for (list_id,) in conn.execute("SELECT list_id FROM lists ORDER BY list_id").fetchall():
        pins = vizgrid.list_pins(conn, cfg, str(list_id))
        for layer in vizgrid.LAYERS:
            key = (layer, pins[layer].get("edition"))
            if key not in wanted or dates.get(key):
                continue
            date = pins[layer].get("version_date")
            if date is not None:
                dates[key] = str(date)
    return dates


def _map_data_payload(cfg: AppConfig, conn) -> schemas.MapDataResponse:
    """The card's one payload. `used_bytes` is `vizgrid._store_usage` over all inventory rows
    (the same sum the storage limit compares and every `freed_bytes` is measured with);
    `earlier_format_bytes` is a part of it, shown as a breakdown, never added to it.

    Each figure is `None` when its own rows were not fully measured, or when a directory the
    walk could not list could hold its bytes: an `unlisted` path in an edition's folder nulls that
    edition, and one outside the current contract's folder (the map-store root counts as outside) nulls
    `earlier_format_bytes`. `used_bytes` is null for an incomplete row anywhere, so the card never states
    a total that leaves an unreadable file out.
    """
    rows = vizgrid.inventory(cfg)
    sizes: dict[tuple[str, str], int] = {}
    edition_complete: dict[tuple[str, str], bool] = {}
    earlier_format_bytes = 0
    earlier_complete = True
    unlisted = [str(row["path"]) for row in rows if row.get("status") == "unlisted"]
    for row in rows:
        size = int(row.get("size_bytes") or 0)
        status = row.get("status")
        if status == "current":
            key = (str(row["layer"]), str(row["edition"]))
            sizes[key] = sizes.get(key, 0) + size
            edition_complete[key] = edition_complete.get(key, True) and bool(
                row.get("size_complete", True)
            )
        elif status == "earlier_format":
            earlier_format_bytes += size
            earlier_complete = earlier_complete and bool(row.get("size_complete", True))
    dates = _map_data_version_dates(cfg, conn, set(sizes))
    used_bytes, used_complete = vizgrid._store_usage(cfg)
    return schemas.MapDataResponse(
        used_bytes=used_bytes if used_complete else None,
        max_gb=float(cfg.viz.grid_store_max_gb),
        editions=[
            schemas.MapDataEdition(
                layer=layer,
                edition=edition,
                version_date=dates.get((layer, edition)),
                size_bytes=(
                    size
                    if edition_complete.get((layer, edition), True)
                    and not any(
                        vizgrid.unlisted_in_edition(path, layer, edition) for path in unlisted
                    )
                    else None
                ),
            )
            for (layer, edition), size in sorted(sizes.items())
        ],
        earlier_format_bytes=(
            earlier_format_bytes
            if earlier_complete
            and not any(vizgrid.unlisted_outside_current_contract(path) for path in unlisted)
            else None
        ),
    )


def _map_data_clear(result) -> schemas.VizClearResponse:
    """One clear route's answer: the core's `cleared` body, or its refusal with the numbers it kept."""
    if result.outcome != "cleared":
        raise _viz_clear_refusal(result)
    return _viz_clear_body(result)


@router.get("/map-data", response_model=schemas.MapDataResponse)
def get_map_data(
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
) -> schemas.MapDataResponse:
    """GET /api/settings/map-data — the Map visualizations card's payload."""
    return _map_data_payload(cfg, conn)


@router.get("/map-data/damaged", response_model=schemas.MapDataDamagedResponse)
def get_map_data_damaged(
    cfg: AppConfig = Depends(get_config),
) -> schemas.MapDataDamagedResponse:
    """GET /api/settings/map-data/damaged — what `vizgrid.damaged_files` lists right now (a second request,
    so the card never waits on the decode walk)."""
    items = vizgrid.damaged_files(cfg)
    return schemas.MapDataDamagedResponse(
        count=len(items), size_bytes=sum(int(item.get("size_bytes") or 0) for item in items)
    )


@router.put("/map-data/limit", response_model=schemas.MapDataResponse)
def put_map_data_limit(
    body: schemas.MapDataLimitUpdate,
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
) -> schemas.MapDataResponse:
    """PUT /api/settings/map-data/limit — write ONLY `viz.grid_store_max_gb` into the runtime overlay
    (every other key preserved), reload the config through the max-size route's `cache_clear` idiom and
    return the reloaded payload. NOTHING is evicted: a limit below the usage removes nothing."""
    try:
        value = runtime_settings.validate_positive_gb(body.max_gb)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"max_gb: {exc}") from exc
    if value > MAP_DATA_MAX_GB:
        raise HTTPException(status_code=422, detail="max_gb: value_out_of_range")

    overlay_path = _overlay_write_target(cfg)
    existing: dict = {}
    if overlay_path.exists():
        try:
            parsed = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                existing = parsed
        except (OSError, yaml.YAMLError):
            raise HTTPException(status_code=500, detail="runtime overlay is unreadable") from None

    document = dict(existing)
    viz_section = dict(document.get("viz") or {})
    viz_section["grid_store_max_gb"] = value
    document["viz"] = viz_section
    try:
        _atomic_write_yaml(overlay_path, document)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="failed to persist runtime overlay") from exc

    # The next Depends(get_config) re-reads the overlay, and every pass that starts after this save reads
    # the new limit through `vizgrid._storage_limit_bytes(cfg)`. No eviction pass runs here.
    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if cache_clear is not None and callable(cache_clear):
        cache_clear()
    fresh = deps.get_config()
    return _map_data_payload(fresh, conn)


@router.get("/map-data/overlap", response_model=schemas.VizOverlapResponse)
def get_map_data_overlap(
    list_ids: str = Query(..., description="comma-separated List ids"),
    conn=Depends(get_db),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizOverlapResponse:
    """GET /api/settings/map-data/overlap — the Lists a Hard clear of the selected Lists would also
    remove pixels from, for the List-variant consent."""
    targets = _map_data_targets(conn, _map_data_ids(str(list_ids).split(",")))
    try:
        overlap = vizgrid.clear_overlap(cfg, conn, targets)
    except vizgrid.ExtentsUnknown as exc:
        raise _viz_refusal(503, "usage_unknown", str(exc)) from exc
    return schemas.VizOverlapResponse(lists=_viz_list_refs(overlap))


@router.post("/map-data/clear-lists", response_model=schemas.VizClearResponse)
def post_map_data_clear_lists(
    body: schemas.VizClearListsRequest,
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizClearResponse:
    """POST /api/settings/map-data/clear-lists — Clear (or, with consent, Hard clear) the selected Lists
    as one target set."""
    targets = _map_data_targets(conn, _map_data_ids(body.list_ids))
    result = vizgrid.clear_locations(
        cfg,
        conn,
        targets,
        hard=bool(body.hard),
        acknowledged=frozenset(str(item) for item in body.acknowledged),
    )
    return _map_data_clear(result)


@router.post("/map-data/clear-all", response_model=schemas.VizClearResponse)
def post_map_data_clear_all(
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizClearResponse:
    """POST /api/settings/map-data/clear-all — the app-wide clear."""
    return _map_data_clear(vizgrid.clear_all(cfg, conn))


@router.post("/map-data/clear-earlier-format", response_model=schemas.VizClearResponse)
def post_map_data_clear_earlier_format(
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizClearResponse:
    """POST /api/settings/map-data/clear-earlier-format — clear every earlier-format file."""
    return _map_data_clear(vizgrid.clear_earlier_format(cfg))


@router.post("/map-data/clear-damaged", response_model=schemas.VizClearResponse)
def post_map_data_clear_damaged(
    conn=Depends(get_db_rw),
    cfg: AppConfig = Depends(get_config),
) -> schemas.VizClearResponse:
    """POST /api/settings/map-data/clear-damaged — clear every damaged file. A partial outcome
    carries its numbers in the refusal's detail (see `_viz_clear_refusal`), so the card never says
    "Nothing was removed" after native files were removed."""
    return _map_data_clear(vizgrid.clear_damaged(cfg, conn))

