# SPDX-License-Identifier: Apache-2.0

"""Who may reach the app: localhost by default, an access key for anything else.

The app has no user accounts. Its safe default is to listen on the loopback interface only, so only
programs on the same machine can reach it. To listen on a network interface (a LAN, or a container
whose port is published), an access key is required: `luc-analytics serve` refuses to start on a
non-loopback address without one.

When a key is in force, every request must carry it, except the liveness route `/api/health`:
- the `X-LUC-Access-Key` header, or `Authorization: Bearer <key>` (scripts), or
- the `luc_access` cookie, which the app sets after the user opens any page with `?access_key=<key>`
  once (the server prints that link when it generates a key).

Key sources, first match wins: the environment variable `LUC_ANALYTICS_ACCESS_KEY`, the Docker secret
of the same name, then the key file `access-key` in the state directory (created by
`luc-analytics serve` when it must listen on a network interface and no key was supplied).
The key is never logged.

Fail closed: once the app listens on a network interface, or once it has seen a key in force, a
missing key (for example the key file deleted while the server runs) refuses every protected
request with 503 instead of opening the app. Restart the server to generate a new key.
"""

from __future__ import annotations

import hmac
import html
import ipaddress
import os
import secrets
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qsl, urlencode

from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app import i18n
from app.core.source_download_roots import BIND_HOST_ENV  # noqa: F401 - re-export; core owns it (core may not import api)

ENV_KEY = "LUC_ANALYTICS_ACCESS_KEY"
KEY_FILE_NAME = "access-key"
COOKIE = "luc_access"
HEADER = "x-luc-access-key"
QUERY = "access_key"
EXEMPT_PATHS = frozenset({"/api/health"})
MIN_KEY_LENGTH = 16


class BindRefused(RuntimeError):
    """Raised when the app would listen on a network interface without an access key."""


def is_loopback(host: str) -> bool:
    """True for 127.0.0.0/8, ::1 and the name localhost; False for 0.0.0.0, :: and every other address."""
    host = (host or "").strip().strip("[]")
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _state_dir(cfg) -> Path:
    from app.core import secretstore

    return secretstore._state_dir(cfg)


def key_file_path(cfg) -> Path:
    return _state_dir(cfg) / KEY_FILE_NAME


def load_key(cfg) -> str | None:
    """The access key in force, or None. Env, then Docker secret, then the state-directory key file."""
    from app.core import secretstore

    value = (os.environ.get(ENV_KEY) or "").strip()
    if value:
        return value
    value = secretstore._read_docker_secret(cfg, ENV_KEY)
    if value:
        return value
    try:
        value = key_file_path(cfg).read_text(encoding="utf-8").strip()
    except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
        return None
    return value or None


def ensure_key(cfg) -> tuple[str, bool]:
    """The key in force, generating the key file when there is none. Returns (key, created)."""
    existing = load_key(cfg)
    if existing:
        return existing, False
    path = key_file_path(cfg)
    path.parent.mkdir(parents=True, exist_ok=True)
    key = secrets.token_urlsafe(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(key + "\n")
    return key, True


def check_bind(host: str, key: str | None) -> None:
    """Refuse a network-interface bind without a usable access key."""
    if is_loopback(host):
        return
    if not key:
        raise BindRefused(
            f"Refusing to listen on {host}: the app has no user accounts, so a network address needs an access key. "
            f"Set {ENV_KEY} (environment or Docker secret), or run `luc-analytics serve --host {host}` to generate one, "
            "or listen on 127.0.0.1."
        )
    if len(key) < MIN_KEY_LENGTH:
        raise BindRefused(f"The access key is too short: use at least {MIN_KEY_LENGTH} characters.")


def _matches(candidate: str | None, key: str) -> bool:
    return bool(candidate) and hmac.compare_digest(candidate.encode("utf-8"), key.encode("utf-8"))


_PAGE = """<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><title>LUC Analytics</title></head>
<body style="font-family: sans-serif; max-width: 40rem; margin: 4rem auto; line-height: 1.5">
<h1>{heading}</h1>
<p>{body}</p>{notice}</body></html>"""


def _notice(lang: str) -> str:
    """The machine-translation notice paragraph, or an empty string for a non-machine-translated language."""
    if not i18n.is_machine_translated(lang):
        return ""
    return f'<p><small>{i18n.t(lang, "language.machineTranslatedNotice")}</small></p>'


def locked_page(lang: str = i18n.DEFAULT) -> str:
    """The 401 page in `lang` (the text is catalog text with no user input, so nothing needs escaping)."""
    return _PAGE.format(
        lang=lang, heading=i18n.t(lang, "access.lockedHeading"), body=i18n.t(lang, "access.lockedBody"),
        notice=_notice(lang),
    )


def key_missing_page(lang: str = i18n.DEFAULT) -> str:
    """The 503 page in `lang`."""
    return _PAGE.format(
        lang=lang, heading=i18n.t(lang, "access.keyMissingHeading"), body=i18n.t(lang, "access.keyMissingBody"),
        notice=_notice(lang),
    )


def welcome_page(link: str, lang: str = i18n.DEFAULT, key_present: bool = False) -> str:
    """The first-run welcome page in `lang`: the full key link to save, a copy button and the next step.

    With an AWS key already in force, the page says it will be used and offers to keep it or enter a new one;
    otherwise it asks for the key and opens the app.

    `link` holds the key, so the caller sends this page only with `no-store` and no referrer. The page loads no
    external resource; its one inline script is the copy button."""
    t = lambda k: i18n.t(lang, k)  # noqa: E731
    next_step = t("access.welcomeKeyExisting") if key_present else t("access.welcomeNext")
    if key_present:
        actions = (
            f'<a href="/"><button type="button">{t("access.welcomeKeyKeep")}</button></a>\n'
            f'<a href="/settings"><button type="button">{t("access.welcomeKeyNew")}</button></a>'
        )
    else:
        actions = f'<a href="/"><button type="button">{t("access.welcomeOpen")}</button></a>'
    body = (
        f'{t("access.welcomeBody")}\n<p><code id="luc-link" style="word-break: break-all">{html.escape(link)}</code></p>\n'
        f'<p>{next_step}</p>\n'
        f'<p><button type="button" id="luc-copy">{t("access.welcomeCopy")}</button>\n{actions}</p>\n'
        '<script>document.getElementById("luc-copy").addEventListener("click",function(){'
        'navigator.clipboard.writeText(document.getElementById("luc-link").textContent);});</script>'
    )
    return _PAGE.format(lang=lang, heading=t("access.welcomeHeading"), body=body, notice=_notice(lang))


COOKIE_MAX_AGE = 400 * 24 * 60 * 60  # the browser cap (400 days): the saved link's cookie survives a browser restart


_LOCKED_PAGE = locked_page()
_KEY_MISSING_PAGE = key_missing_page()


def _request_language(scope: Scope, headers: dict[str, str]) -> str:
    """The negotiated language of a request: ?lang=, then the luc_lang cookie, then Accept-Language."""
    query = parse_qsl(scope.get("query_string", b"").decode("latin-1"), keep_blank_values=True)
    return i18n.resolve_language(
        next((v for k, v in query if k == i18n.QUERY), None),
        _cookie_value(headers.get("cookie", ""), i18n.COOKIE),
        headers.get("accept-language"),
    )


def _arrived_on_network_address(scope: Scope) -> bool:
    """True when the connection arrived on a non-loopback IP address of this host.

    This holds whatever launched the app (`serve` records its bind host, a bare `uvicorn --host 0.0.0.0` does
    not), so a network request without a key in force is refused rather than let through. A server name that is
    not an IP literal (a test client) gives no evidence either way and falls back to the recorded bind host.
    """
    server = scope.get("server")
    if not server:
        return False
    host = str(server[0]).strip("[]")
    try:
        return not ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _is_https(scope: Scope, headers: dict[str, str]) -> bool:
    """True when the browser reached the app over https (directly, or through a TLS-terminating proxy)."""
    return scope.get("scheme") == "https" or headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"


class AccessKeyMiddleware:
    """ASGI middleware that enforces the access key whenever one is in force.

    `key_provider` is called per request (an environment lookup and at most two small file reads), so a key
    supplied or generated after start-up takes effect without a restart. It fails closed: when `key_required()`
    is true (a network-interface bind) or a key was in force earlier in this process, a request that finds no
    key is refused with 503, never let through."""

    def __init__(
        self, app: ASGIApp, key_provider: Callable[[], str | None], key_required: Callable[[], bool] = lambda: False,
        aws_key_present: Callable[[], bool] = lambda: False,
    ) -> None:
        self.app = app
        self.key_provider = key_provider
        self.key_required = key_required
        self.aws_key_present = aws_key_present
        self._key_seen = False

    @staticmethod
    def _set_cookie(response, key: str, scope: Scope, headers: dict[str, str]) -> None:
        response.set_cookie(
            COOKIE, key, max_age=COOKIE_MAX_AGE, httponly=True, samesite="strict", path="/",
            secure=_is_https(scope, headers),
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or scope.get("path") in EXEMPT_PATHS:
            await self.app(scope, receive, send)
            return
        key = self.key_provider()
        if key is None:
            if not (self._key_seen or self.key_required() or _arrived_on_network_address(scope)):
                await self.app(scope, receive, send)
                return
            if scope["type"] != "http":
                await send({"type": "websocket.close", "code": 1008})
                return
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
            lang = _request_language(scope, headers)
            if scope.get("path", "/").startswith("/api/"):
                response = JSONResponse({"detail": i18n.t(lang, "access.unavailableDetail")}, status_code=503)
            else:
                response = HTMLResponse(key_missing_page(lang), status_code=503)
            await response(scope, receive, send)
            return
        self._key_seen = True
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        bearer = headers.get("authorization", "")
        presented = headers.get(HEADER) or (bearer[7:].strip() if bearer.lower().startswith("bearer ") else None)
        cookie = _cookie_value(headers.get("cookie", ""), COOKIE)
        query = parse_qsl(scope.get("query_string", b"").decode("latin-1"), keep_blank_values=True)
        offered = next((v for k, v in query if k == QUERY), None)
        path = scope.get("path", "/")
        if (
            scope["type"] == "http" and scope.get("method") == "GET" and _matches(offered, key)
            and ("welcome", "1") in query
        ):  # the installer's first-run link: answer with the welcome page, even for a browser that has the cookie
            link = f"{'https' if _is_https(scope, headers) else 'http'}://{headers.get('host', 'localhost')}/?{QUERY}={key}"
            response = HTMLResponse(
                welcome_page(link, _request_language(scope, headers), self.aws_key_present())
            )
            response.headers["Cache-Control"] = "no-store"
            response.headers["Referrer-Policy"] = "no-referrer"
            self._set_cookie(response, key, scope, headers)
            await response(scope, receive, send)
            return
        if _matches(presented, key) or _matches(cookie, key):
            await self.app(scope, receive, send)
            return
        if scope["type"] == "http" and scope.get("method") == "GET" and _matches(offered, key):
            rest = urlencode([(k, v) for k, v in query if k != QUERY])
            response = RedirectResponse(path + (f"?{rest}" if rest else ""), status_code=303)
            self._set_cookie(response, key, scope, headers)
            await response(scope, receive, send)
            return
        if scope["type"] != "http":
            await send({"type": "websocket.close", "code": 1008})
            return
        lang = _request_language(scope, headers)
        if path.startswith("/api/"):
            response = JSONResponse({"detail": i18n.t(lang, "access.requiredDetail")}, status_code=401)
        else:
            response = HTMLResponse(locked_page(lang), status_code=401)
        await response(scope, receive, send)


def _cookie_value(header: str, name: str) -> str | None:
    for part in header.split(";"):
        k, _, v = part.strip().partition("=")
        if k == name:
            return v
    return None
