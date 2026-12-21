# SPDX-License-Identifier: Apache-2.0

"""Small ASGI middlewares: a request id and the browser security headers on every HTTP response, and the
early size refusal of an oversized upload."""

from __future__ import annotations

import re
import uuid
from typing import Callable

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.logsetup import request_id_var

REQUEST_ID_HEADER = "x-request-id"
_SAFE_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

# nosniff: no content-type guessing. Referrer-Policy: other sites (map tile hosts) see only the origin, never a
# path or query string. frame-ancestors/X-Frame-Options: the app is never framed by another page.
SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
)


class RequestIdMiddleware:
    """Gives every HTTP request an id (a safe incoming `X-Request-ID` is kept), exposes it to the log
    lines written while serving it, and returns it in the `X-Request-ID` response header."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        incoming = next(
            (v.decode("latin-1") for k, v in scope.get("headers", []) if k.lower() == REQUEST_ID_HEADER.encode()),
            "",
        )
        rid = incoming if _SAFE_REQUEST_ID.match(incoming) else uuid.uuid4().hex
        token = request_id_var.set(rid)

        async def _send(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = [h for h in message.get("headers", []) if h[0].lower() != REQUEST_ID_HEADER.encode()]
                headers.append((REQUEST_ID_HEADER.encode(), rid.encode("latin-1")))
                message["headers"] = headers
            await send(message)

        try:
            await self.app(scope, receive, _send)
        finally:
            request_id_var.reset(token)


class SecurityHeadersMiddleware:
    """Adds the browser security headers to every HTTP response that does not already set them."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def _send(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                present = {k.lower() for k, _ in headers}
                headers.extend((k, v) for k, v in SECURITY_HEADERS if k not in present)
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, _send)


# The routes that accept an uploaded file (POST).
UPLOAD_PATHS = frozenset({"/api/lists", "/api/lists/preview", "/api/uploads", "/api/uploads/inspect"})
# Room for the multipart framing around the file (boundaries, part headers, the small form fields).
MULTIPART_OVERHEAD_BYTES = 64 * 1024


class UploadSizeGuardMiddleware:
    """Refuses an upload whose declared Content-Length already exceeds the size cap, before the body is read.

    The framework spools a multipart body to disk before the route handler runs, so the streaming cap applied
    while the handler copies the file would let a client make the server write the whole oversized body first.
    A request without a Content-Length (chunked transfer) is still bounded by that streaming cap.
    """

    def __init__(self, app: ASGIApp, cap_provider: Callable[[], int]) -> None:
        self.app = app
        self.cap_provider = cap_provider

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("method") == "POST" and scope.get("path") in UPLOAD_PATHS:
            declared = next((v for k, v in scope.get("headers", []) if k.lower() == b"content-length"), None)
            try:
                size = int(declared) if declared is not None else None
            except ValueError:
                size = None
            try:
                cap = self.cap_provider() if size is not None else None
            except Exception:  # noqa: BLE001 - no readable cap: the handler's streaming cap still applies
                cap = None
            if size is not None and cap is not None:
                if size > cap + MULTIPART_OVERHEAD_BYTES:
                    response = JSONResponse(
                        status_code=413,
                        content={"code": "FILE_TOO_LARGE", "message": f"upload exceeds cap {cap}",
                                 "detail": {"size": size, "cap": cap}},
                    )
                    await response(scope, receive, send)
                    return
        await self.app(scope, receive, send)
