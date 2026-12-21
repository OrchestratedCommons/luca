# SPDX-License-Identifier: Apache-2.0

"""Shared FastAPI dependencies: the cached config accessor, per-request read-only and read-write DB connections,
and the memory-settings response builder used by the settings routes.
"""

import logging, os
import threading
from fastapi import HTTPException, Query, Request
from app import i18n
from app.api import schemas
from app.config import AppConfig, load_config
from app.results import dbconnect
from app.results.csv_format import CsvDialect, parse_dialect
import app.runtime_settings as runtime_settings

_log = logging.getLogger(__name__)


def request_language(
    request: Request,
    lang: str | None = Query(None, description="UI language (en|es|fr|id|pt); else the luc_lang cookie, then Accept-Language"),
) -> str:
    """The language a route answers in (app/i18n.py): `?lang=`, then the `luc_lang` cookie, then Accept-Language,
    else English. An unknown value falls through to the next source; it is never a 400."""
    return i18n.resolve_language(lang, request.cookies.get(i18n.COOKIE), request.headers.get("accept-language"))


def request_csv_dialect(
    csv_format: str | None = Query(
        None,
        description=(
            "CSV dialect: comma (separator , decimal .) or semicolon (separator ; decimal ,); absent = comma"
        ),
    ),
) -> CsvDialect:
    """The CSV dialect a route writes (`?csv_format=`), `comma` when the request names none (the format every earlier
    release wrote, so a client that names nothing is unchanged).

    An unknown token is a 400, never a silent fall back to comma: the caller would then hold a file that contradicts
    the format it asked for. The message is a static string naming only the accepted values; it never echoes the
    rejected token, which arrives from a query string and is untrusted text.
    """
    try:
        return parse_dialect(csv_format)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

def _load_config_now() -> AppConfig:
    """Read the config file this process runs on. CONFIG_PATH selects the file path only; credentials are not
    resolved here (see app/core/secretstore.py)."""
    return load_config(os.environ.get("CONFIG_PATH") or os.environ.get("LUC_ANALYTICS_CONFIG") or "config.yaml")


class _InflightConfigLoad:
    """ONE cold-cache config load, shared by every caller that arrives while it runs (`get_config`)."""

    __slots__ = ("generation", "done", "result", "error")

    def __init__(self, generation: int) -> None:
        self.generation = generation
        self.done = threading.Event()
        self.result: AppConfig | None = None
        self.error: BaseException | None = None


# The cached config, its invalidation epoch, and the load in flight -- under ONE lock. `cache_clear()` bumps the
# epoch, so a load that began before an invalidation is never served to a caller that arrived after it.
_CONFIG_LOCK = threading.Lock()
_CONFIG_GENERATION = 0
_CONFIG_VALUE: AppConfig | None = None
_CONFIG_INFLIGHT: _InflightConfigLoad | None = None


def get_config() -> AppConfig:
    """The ONE cached API config accessor: ONE `load_config` per cold cache, shared by every concurrent caller.

    `lru_cache` alone does not stop two threads from both MISSING and both running `load_config`: on a cold cache
    (process start, every `cache_clear()`, and the start of every test) N concurrent requests ran N concurrent
    config loads -- N YAML reads, N memory-cap resolutions, N overlay validations -- and a transient failure inside
    one of them was multiplied into N answers. So the first caller becomes the leader of a flight, every caller that
    arrives while it runs waits for it and receives its outcome (the same AppConfig, or the same exception), and a
    caller that arrives after `cache_clear()` never receives the config the clear was meant to drop. This is the
    shape `app/core/secretstore.py` already uses for the one credential-manager read (`_InflightCredRead`); the
    credential flight caches name-keyed outcome tokens, so the mechanism is the same and the state is not shared.

    The cache is intentional: the runtime PUT (/api/settings/memory) invalidates it via
    `deps.get_config.cache_clear()` (guarded by getattr/callable, as in the startup code in api/main_workers.py), so
    the next `Depends(get_config)` re-runs load_config, re-reads the settings overlay, and rebuilds
    cfg.runtime_resolution.
    """
    global _CONFIG_VALUE, _CONFIG_INFLIGHT
    while True:
        with _CONFIG_LOCK:
            if _CONFIG_VALUE is not None:
                return _CONFIG_VALUE
            generation = _CONFIG_GENERATION
            flight = _CONFIG_INFLIGHT
            leader = flight is None
            if leader:
                flight = _CONFIG_INFLIGHT = _InflightConfigLoad(generation)
        if not leader:
            flight.done.wait()
            with _CONFIG_LOCK:
                stale = flight.generation != _CONFIG_GENERATION
            if stale:
                continue  # invalidated while we waited: ask again rather than serve a pre-clear config
            if flight.error is not None:
                raise flight.error
            assert flight.result is not None
            return flight.result

        try:
            cfg = _load_config_now()
        except BaseException as exc:  # noqa: BLE001 - shared with every waiter, then raised to the leader's caller
            with _CONFIG_LOCK:
                flight.error = exc
                if _CONFIG_INFLIGHT is flight:
                    _CONFIG_INFLIGHT = None
            flight.done.set()
            raise
        with _CONFIG_LOCK:
            if _CONFIG_INFLIGHT is flight:
                _CONFIG_INFLIGHT = None
            stale = flight.generation != _CONFIG_GENERATION
            if not stale:
                _CONFIG_VALUE = cfg
        flight.result = cfg
        flight.done.set()
        if stale:
            continue  # the invalidation won the race: load again for the current generation
        return cfg


def _clear_config_cache() -> None:
    """Drop the cached config (`get_config.cache_clear()`, the settings PUT idiom): the next read loads it again."""
    global _CONFIG_GENERATION, _CONFIG_VALUE
    with _CONFIG_LOCK:
        _CONFIG_GENERATION += 1
        _CONFIG_VALUE = None


get_config.cache_clear = _clear_config_cache  # type: ignore[attr-defined]  # the accessor's public invalidation

def connect_for_request(cfg: AppConfig, *, read_only: bool) -> dbconnect.Connection:
    """The one request-side results-DB connect: only a holder clash (dbconnect.is_config_clash, past
    output.connect_retry_s) is the 503 busy answer; any other failure (a corrupt or unreadable file, a directory at
    the path...) is a 500 whose body carries no path or driver text, and the server log names the exception type."""
    try:
        return dbconnect.connect(cfg.output.duckdb_path, read_only=read_only, retry_s=cfg.output.connect_retry_s)
    except Exception as exc:  # noqa: BLE001 - classified here: the clash is busy, everything else surfaces
        if dbconnect.is_config_clash(exc):
            raise HTTPException(status_code=503, detail="Results database is busy; try again.") from exc
        _log.error("results database connect failed exc_type=%s", type(exc).__name__, exc_info=True)
        raise HTTPException(status_code=500,
            detail="Results database could not be opened; the server log names the error.") from exc

def get_db():
    cfg = get_config()
    if not os.path.exists(cfg.output.duckdb_path):
        raise HTTPException(status_code=503,
            detail="Results database not found. Seed it: "
                   "python -m scripts.seed_demo --synthetic")
    # Read-only INTENT (dbconnect refuses writes) under the process's one configuration, so the viz-drain,
    # the S3 meter and the commit paths never collide with it; only an unmanaged holder is waited out
    conn = connect_for_request(cfg, read_only=True)
    try:
        yield conn
    finally:
        conn.close()

def get_db_rw():
    cfg = get_config()
    if not os.path.exists(cfg.output.duckdb_path):
        raise HTTPException(status_code=503,
            detail="Results database not found. Seed it: "
                   "python -m scripts.seed_demo --synthetic")
    conn = connect_for_request(cfg, read_only=False)   # read-write
    try:
        yield conn
    finally:
        conn.close()


def memory_settings_response(cfg: AppConfig) -> schemas.MemorySettingsResponse | None:
    """The GET-payload memory tree built from the loaded resolution.

    Lives here (not in a router) because both the settings router (GET/PUT
    /api/settings/memory) and the lists router (/api/meta) publish it, and this
    module's import closure is clean of `app.core.*`: an import-graph test forbids
    lists.py from reaching app.core except through app.ingest.
    `render_budget_bytes` is CellsResolution's stored int, the single
    producer for every byte/cell figure it carries. Returns None when the config carries
    no runtime_resolution (directly-constructed AppConfig), so /api/meta can publish the
    tree gracefully while GET /api/settings/memory refuses with 500.
    """
    res = cfg.runtime_resolution
    if res is None:
        return None
    cells = res.cells
    shares = cfg.analysis.memory_shares
    # The memory bounds ride the same payload; a directly-constructed resolution gets the defaults.
    bounds = res.bounds or runtime_settings.resolve_bounds(host_limit=res.host_limit, effective_gb=res.effective_gb)
    return schemas.MemorySettingsResponse(
        memory_budget_gb=res.effective_gb,
        effective_source=res.effective_source,
        host_limit=res.host_limit,
        cap_vs_host=res.cap_vs_host,
        shares=schemas.MemorySharesView(
            analysis_working_set=shares.analysis_working_set,
            native_render=shares.native_render,
            reserve=shares.reserve,
        ),
        analysis_budget_bytes=cells.analysis_budget_bytes,
        render_budget_bytes=cells.render_budget_bytes,
        affordable=cells.affordable,
        render_bound=cells.render_bound,
        memory_headroom=cells.memory_headroom,
        max_cells_native=cells.ceiling,                  # as CONFIGURED
        max_cells_native_min=cfg.analysis.grid_max_cells,  # the PUT floor
        effective_ceiling=cells.effective_ceiling,
        max_cells_native_clamped=cells.effective_ceiling < cells.ceiling,
        ceiling_term=cells.ceiling_term,
        host_ceiling_gb=bounds.host_ceiling_gb,
        host_ceiling_source=bounds.host_ceiling_source,
        host_limit_override_gb=bounds.host_limit_override_gb,
        os_reserve_gb=bounds.os_reserve_gb,
        os_reserve_source=bounds.os_reserve_source,
        os_reserve_default_gb=bounds.os_reserve_default_gb,
        app_min_gb=bounds.app_min_gb,
        app_min_source=bounds.app_min_source,
        app_min_provisional=bounds.app_min_provisional,
        allocation_max_gb=bounds.allocation_max_gb,
        allocation_below_min=bounds.allocation_below_min,
        allocation_exceeds_max=bounds.allocation_exceeds_max,
    )
