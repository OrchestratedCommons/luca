# SPDX-License-Identifier: Apache-2.0

"""Helpers shared by the upload routes: the uploads-disabled refusal, streaming an upload to a temporary file
within the size cap, and mapping ingest errors to JSON responses.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from fastapi import HTTPException, UploadFile
from fastapi.responses import JSONResponse
from ulid import ULID

from app import ingest

_UPLOAD_CHUNK = 1024 * 1024

# The stable machine code of the "uploads are switched off in the server config" refusal; the web client
# keys its translated notice on it.
UPLOADS_DISABLED = "UPLOADS_DISABLED"


def uploads_disabled() -> HTTPException:
    """The 503 every list-creating route raises while `ingest.upload_enabled` is false."""
    return HTTPException(
        status_code=503,
        detail={"code": UPLOADS_DISABLED, "message": "Uploads are disabled in the server config (ingest.upload_enabled=false)"},
    )


def _safe_suffix(filename: str | None) -> str:
    suf = Path(filename or "").suffix.lower()
    return suf if suf in ingest.supported_extensions() else ""


def stream_to_temp(file: UploadFile, cfg) -> str:
    cap = cfg.ingest.max_upload_bytes
    suffix = _safe_suffix(file.filename)
    tmp_path = os.path.join(tempfile.gettempdir(), f"luc_upload_{ULID()}{suffix}")

    total = 0
    try:
        with open(tmp_path, "wb") as out:
            while True:
                chunk = file.file.read(_UPLOAD_CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > cap:
                    raise ingest.FileTooLargeError(
                        f"upload exceeds cap {cap}",
                        detail={"size": total, "cap": cap},
                    )
                out.write(chunk)
    except BaseException:
        # The caller never learns the path of a partial file, so this is its only chance to be removed.
        remove_quietly(tmp_path)
        raise

    return tmp_path


def remove_quietly(path: str | None) -> None:
    """Delete a temporary upload file, ignoring one that is already gone."""
    if path:
        try:
            os.remove(path)
        except OSError:
            pass



def ingest_error_response(e: ingest.IngestError) -> JSONResponse:
    return JSONResponse(
        status_code=e.http_status,
        content={"code": e.code, "message": str(e), "detail": e.detail},
    )
