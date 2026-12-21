# SPDX-License-Identifier: Apache-2.0

"""Logging for the served app: the `app` logger level, quiet HTTP clients, and no access key in any log line.

- The `app` logger tree gets one stderr handler at the configured level (`logging.level`, default INFO)
  whose lines carry the request id. Before this, the root logger's WARNING default dropped every INFO line.
- `httpx` and `httpcore` log at WARNING: at INFO they print request URLs, and a basemap provider URL can
  carry an API key.
- The uvicorn access log prints each request line with its query string; the first-visit link carries
  `?access_key=...`, so a filter on `uvicorn.access` replaces the value before the line is written.
"""

from __future__ import annotations

import contextvars
import logging
import re
import sys

# The id of the request being served, set by the request-id middleware ("-" outside a request).
request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("luc_request_id", default="-")

_ACCESS_KEY_RE = re.compile(r"(access_key=)[^&\s\"']*", re.IGNORECASE)
_REDACTED = r"\1[redacted]"
_HANDLER_NAME = "luc-app-stderr"
_QUIET_LOGGERS = ("httpx", "httpcore")


def redact(text: str) -> str:
    """`text` with every `access_key=<value>` replaced by `access_key=[redacted]`."""
    return _ACCESS_KEY_RE.sub(_REDACTED, text)


class AccessKeyRedactFilter(logging.Filter):
    """Redacts the access key from a record's message and string arguments (never drops the record)."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(redact(a) if isinstance(a, str) else a for a in record.args)
        elif isinstance(record.args, dict):
            record.args = {k: redact(v) if isinstance(v, str) else v for k, v in record.args.items()}
        return True


class RequestIdFilter(logging.Filter):
    """Adds `record.request_id` (the id of the request being served, or "-")."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get()
        return True


def install_access_log_redaction() -> None:
    """Attach the redaction filter to the uvicorn access logger (idempotent)."""
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, AccessKeyRedactFilter) for f in access.filters):
        access.addFilter(AccessKeyRedactFilter())


def configure_logging(level: str | None = None) -> None:
    """Set up the `app` logger tree and quiet the HTTP client loggers (idempotent).

    The configured level is applied on the app's stderr handler; the `app` logger itself passes every record
    on, so a host that adds its own handler (a test's log capture, an embedding process) still decides its own
    level. `level` None keeps a level set earlier (by `serve`, from config) and otherwise uses INFO.
    """
    app_log = logging.getLogger("app")
    handler = next((h for h in app_log.handlers if h.get_name() == _HANDLER_NAME), None)
    if handler is None:
        handler = logging.StreamHandler(sys.stderr)
        handler.set_name(_HANDLER_NAME)
        handler.addFilter(RequestIdFilter())
        handler.addFilter(AccessKeyRedactFilter())
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s [%(request_id)s] %(message)s"))
        handler.setLevel(level or logging.INFO)
        app_log.addHandler(handler)
    elif level is not None:
        handler.setLevel(level)
    app_log.setLevel(logging.DEBUG)
    for name in _QUIET_LOGGERS:
        quiet = logging.getLogger(name)
        if quiet.level == logging.NOTSET or quiet.level < logging.WARNING:
            quiet.setLevel(logging.WARNING)
    install_access_log_redaction()
