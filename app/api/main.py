# SPDX-License-Identifier: Apache-2.0

"""The FastAPI application factory: middleware, the access-key guard, error handlers, the routers and the
packaged web client. Background workers start from main_workers.py.
"""

import faulthandler
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from app.version import __version__
from app.api import access, logsetup, main_workers
from app.api.middleware import RequestIdMiddleware, SecurityHeadersMiddleware, UploadSizeGuardMiddleware
from app.api.routers import attribution, basemap, capture_readiness, detail, geometry, health, help as help_menu, lists, map_configurations, maps, preflight, render, s3_history, settings, uploads
from app.core.secretstore import CredentialSourceBlocked, SecretStoreDecryptError
from app.results.integrity import ExportBlocked, export_blocked_payload
from app.results.export_gate import ExportRefused, export_refusal_response
from app.results.viz_status_vocab import VizStatusSchemaUnavailable, viz_status_unavailable_payload


# Enable the fault handler at import so a native crash (SIGSEGV / abort) writes a
# Python traceback for every thread to stderr (journald under systemd) instead of dying silently. Guarded:
# when the interpreter was started with `PYTHONFAULTHANDLER` (or `-X faulthandler`) the handler is already
# installed and this is a no-op, so the two mechanisms never fight.
if not faulthandler.is_enabled():
    faulthandler.enable(all_threads=True)


log = logging.getLogger(__name__)


def _sanitize_validation_detail(errors: list[dict]) -> list[dict]:
    cleaned: list[dict] = []
    for err in errors:
        if not isinstance(err, dict):
            continue
        e = dict(err)
        e.pop("input", None)
        e.pop("ctx", None)
        cleaned.append(e)
    return cleaned


def _access_key() -> str | None:
    """The access key in force for this request (see app/api/access.py); None means localhost-only use."""
    from app.api import deps

    try:
        cfg = deps.get_config()
    except Exception:  # noqa: BLE001 - an unreadable config must not open the app: fall back to the env key only
        return (os.environ.get(access.ENV_KEY) or "").strip() or None
    return access.load_key(cfg)


def _access_key_required() -> bool:
    """True when the server listens on a network interface (`serve` records its bind host), so a missing key refuses."""
    return not access.is_loopback(os.environ.get(access.BIND_HOST_ENV) or "127.0.0.1")


def _aws_key_present() -> bool:
    """True when an AWS key is already in force (the same read-only answer the Settings card shows)."""
    from app.api import deps
    from app.api.routers.settings_credential_sources import credential_status

    try:
        return credential_status("dataset_source_s3", deps.get_config()).origin != "none"
    except Exception:  # noqa: BLE001 - an unreadable store or config keeps today's welcome text
        return False


def _upload_cap() -> int:
    from app.api import deps

    return deps.get_config().ingest.max_upload_bytes


def create_app() -> FastAPI:
    # The `app` logger, quiet HTTP clients and the access-key redaction on the uvicorn access log, here as well
    # as in `serve`, so a bare `uvicorn` launch gets them too. The configured level is applied at start-up.
    logsetup.configure_logging()
    @asynccontextmanager
    async def _lifespan(_app: FastAPI):
        # Order matters: caches, then the display-DB migration, then the vizgrid sweep, then the workers.
        main_workers.reconcile_caches()
        main_workers.migrate_display_db()
        main_workers.sweep_vizgrid()
        main_workers.start_upload_jobs(_app)
        main_workers.start_download_worker(_app)
        main_workers.start_viz_worker(_app)
        main_workers.start_executor(_app)
        main_workers.start_credential_warmup(_app)
        try:
            yield
        finally:
            main_workers.stop_workers(_app)

    app = FastAPI(title="LUC Analytics", version=__version__, lifespan=_lifespan)
    app.add_middleware(UploadSizeGuardMiddleware, cap_provider=_upload_cap)
    app.add_middleware(
        access.AccessKeyMiddleware,
        key_provider=_access_key,
        key_required=_access_key_required,
        aws_key_present=_aws_key_present,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["*"],
    )
    # Added last, so they run outermost: every response (a refusal included) carries the id and the headers.
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(RequestIdMiddleware)

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(request: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422,
            content={"detail": _sanitize_validation_detail(exc.errors())},
        )

    @app.exception_handler(SecretStoreDecryptError)
    async def secretstore_decrypt_handler(_: Request, __: SecretStoreDecryptError):
        return JSONResponse(
            status_code=500,
            content={"detail": "stored credential is unreadable — verify the master key"},
        )

    @app.exception_handler(CredentialSourceBlocked)
    async def credential_source_blocked_handler(_: Request, exc: CredentialSourceBlocked):
        # A BACKSTOP: every route maps a blocked credential to its own vocabulary. This handler exists so
        # a path that forgets to cannot answer with a bare 500: the refusal carries the stable token (and
        # never a value, a username or exception text).
        return JSONResponse(
            status_code=503,
            content={"code": "CREDENTIAL_BLOCKED", "token": exc.token, "source": exc.source},
        )

    @app.exception_handler(ExportBlocked)
    async def export_blocked_handler(_: Request, exc: ExportBlocked):
        return JSONResponse(status_code=409, content={"detail": export_blocked_payload(exc)})

    # A whole-list export refused at the CSV chokepoint: the same body the export routes send.
    @app.exception_handler(ExportRefused)
    async def export_refused_handler(_: Request, exc: ExportRefused):
        status, detail = export_refusal_response(exc.perm)
        return JSONResponse(status_code=status, content={"detail": detail})

    # The 503 body is a closed {code, remedy} discriminator built by a function, not a string,
    # in the same way as the ExportBlocked body above. The driver error is carried on the
    # exception for logging only and never reaches the response body; the handler logs it here.
    @app.exception_handler(VizStatusSchemaUnavailable)
    async def viz_status_schema_unavailable_handler(
        _: Request, exc: VizStatusSchemaUnavailable
    ):
        log.error(
            "viz_status schema unavailable (%s during %s); driver_error=%r",
            exc.code,
            exc.operation,
            exc.driver_error,
        )
        return JSONResponse(
            status_code=503, content={"detail": viz_status_unavailable_payload(exc)}
        )

    app.include_router(lists.router)
    app.include_router(attribution.router)
    app.include_router(s3_history.router)  # the permanent S3 read-cost history (read-only)
    app.include_router(detail.router)
    app.include_router(health.router)
    app.include_router(help_menu.router)  # the "?" menu: About, the user guide, Downloads
    app.include_router(maps.router)  # back-compat loader-config (key always None)
    app.include_router(map_configurations.router)  # saved map configurations: one .mpky file each, one folder
    app.include_router(basemap.router)  # basemap capabilities + tile proxy
    app.include_router(preflight.router)  # area-cutoff preflight guard
    app.include_router(render.router)  # the map grid's ensure/cells routes (the only map path)
    app.include_router(settings.router)
    app.include_router(uploads.router)
    app.include_router(geometry.router)  # derived-size readback (the one owner of the size formula)
    app.include_router(capture_readiness.router)  # runtime capture-readiness budget

    dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    index_html = dist / "index.html"

    def _is_contained(candidate: Path, root: Path) -> bool:
        try:
            return candidate.resolve().is_relative_to(root.resolve())
        except (OSError, ValueError):
            return False

    if index_html.exists():

        @app.get("/{full_path:path}", include_in_schema=False)
        async def _spa_catch_all(full_path: str):
            # Registered last so explicit /api routes win before this fallback.
            if full_path == "api" or full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Not Found")

            if full_path in ("", "/"):
                return FileResponse(str(index_html))

            candidate = dist / full_path
            if _is_contained(candidate, dist) and candidate.is_file():
                return FileResponse(str(candidate))

            # Suffix heuristic: unknown dotted paths are treated as missing assets.
            # If frontend adds dotted SPA routes in the future, check an explicit
            # allowlist of known client routes *before* this branch.
            if Path(full_path).suffix:
                raise HTTPException(status_code=404, detail="Not Found")

            return FileResponse(str(index_html))

    return app


app = create_app()
