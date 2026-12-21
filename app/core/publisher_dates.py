# SPDX-License-Identifier: Apache-2.0

"""Idea source: the GFW Data API's dataset-VERSION metadata
(`https://data-api.globalforestwatch.org/dataset/gfw_integrated_alerts/v20261004`), whose
`data.metadata.content_date_range.end_date` DECLARES the last content date of that published version.

Why this tier exists: WRI's int_dist store declares nothing it can be read from — the live
`s3://gnw-monitoring-data/zarrs/intdist_date_conf.v20261004.zarr` carries NO zarr attrs at all
(`alert_date` attrs `[]`, dataset attrs `[]`), so no `STATISTICS_MAXIMUM` exists for it. The publisher
declares the content end date per version, free and keyless, and the store's own name carries the same
version token (`...v20261004.zarr`). This is tier 2.5 of the run's coverage-date chain (see
`app.core.datasets.read_dataset_meta`) and the pre-results fallback for a LIST with no stored window (see
`app.results.window`).

It EXTENDS the upstream-manifest reader's conventions instead of adding a second HTTP stack:
  - ONE bounded GET under the same deadline (`sourceconfig.run_probe_leg` + `security.probe_timeout_s`) and
    the same byte cap (`datasets.upstream.manifest_max_bytes`), using the same fsspec `cat_file` ranged-GET
    idiom `app.core.upstream.read_manifest` uses;
  - the answer kept in the same STATE directory as the manifest snapshot (one file beside it, atomically
    replaced), so a version token is looked up ONCE;
  - a read that cannot complete is a NAMED cause, and the answer is then the date in the version name (the last
    content day every version the publisher still describes declares); that answer is never cached. Only a URI with
    no version token falls through to the run date, which the captions label as a non-data bound (F-1).
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
import warnings
from datetime import date, datetime, timezone
from pathlib import Path

from app.config import AppConfig
from app.core import sourceconfig, upstream

logger = logging.getLogger(__name__)

# One file beside the manifest snapshot: the version token -> the publisher's declared content end date.
CACHE_NAME = "publisher-version-dates.json"
# The publication version token a store's URI carries: `...intdist_date_conf.v20261004.zarr` -> v20261004.
_TOKEN_RE = re.compile(r"v(\d{8})")


class PublisherReadFailed(RuntimeError):
    """A publisher metadata read that could not complete, by named cause (never driver text)."""

    def __init__(self, cause: str):
        super().__init__(cause)
        self.cause = cause


def version_token(uri: str | None) -> str | None:
    """The publication version token in a store URI (`v20261004`), or None when the URI carries none.
    The LAST match is the store's own name (a dated parent folder may carry an older token), so
    `s3://b/v20260708/intdist.v20261004.zarr` names v20261004."""
    matches = _TOKEN_RE.findall(uri or "")
    return f"v{matches[-1]}" if matches else None


def token_date(token: str) -> date:
    """The publication date a version token names (`v20261004` -> 2026-10-04): the ceiling on what that
    version's store can hold, so a declared content date is never passed beyond it."""
    return date(int(token[1:5]), int(token[5:7]), int(token[7:9]))


def metadata_url(cfg: AppConfig, token: str) -> str:
    """The publisher's metadata URL for one version (config names the API base and the dataset id)."""
    upstream_cfg = cfg.datasets.upstream
    return (
        f"{upstream_cfg.publisher_api_base_url.rstrip('/')}"
        f"/dataset/{upstream_cfg.publisher_dataset_id}/{token}"
    )


def cache_path(cfg: AppConfig) -> Path:
    """Where the per-version answers live: the existing state store, beside the manifest snapshot."""
    return upstream.snapshot_path(cfg).parent / CACHE_NAME


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _load_cache(cfg: AppConfig) -> dict:
    """The cached answers by version token; an unreadable cache is empty (a cache miss, never an error)."""
    try:
        data = json.loads(cache_path(cfg).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        logger.warning("publisher date cache at %s is unreadable", cache_path(cfg))
        return {}
    versions = data.get("versions") if isinstance(data, dict) else None
    return versions if isinstance(versions, dict) else {}


def _write_cache(cfg: AppConfig, versions: dict) -> None:
    """Atomically replace the cache (the same temp-file + os.replace idiom as the manifest snapshot)."""
    path = cache_path(cfg)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"versions": versions}, fh, indent=2, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, path)
    except OSError:
        Path(tmp).unlink(missing_ok=True)
        raise


def _default_get(cfg: AppConfig, url: str) -> bytes:
    """ONE bounded GET of the publisher's metadata, under the manifest reader's deadline and byte cap."""
    import fsspec

    cap = int(cfg.datasets.upstream.manifest_max_bytes)

    def _get() -> bytes:
        fs, path = fsspec.core.url_to_fs(url)
        return fs.cat_file(path, start=0, end=cap + 1)

    raw = sourceconfig.run_probe_leg(_get, timeout_s=max(float(cfg.security.probe_timeout_s), 0.05))
    if len(raw) > cap:
        raise PublisherReadFailed("metadata_too_large")
    return raw


def _parse_end_date(raw: bytes) -> str:
    """`data.metadata.content_date_range.end_date` from the publisher's answer, or a NAMED failure."""
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise PublisherReadFailed("metadata_unreadable") from exc
    data = payload.get("data") if isinstance(payload, dict) else None
    metadata = data.get("metadata") if isinstance(data, dict) else None
    content_range = metadata.get("content_date_range") if isinstance(metadata, dict) else None
    end = content_range.get("end_date") if isinstance(content_range, dict) else None
    if not isinstance(end, str):
        raise PublisherReadFailed("content_date_range_absent")
    try:
        date.fromisoformat(end)
    except ValueError as exc:
        raise PublisherReadFailed("content_date_range_absent") from exc
    return end


def read_content_end_date(cfg: AppConfig, token: str, *, get=None) -> str:
    """Read one version's DECLARED content end date from the publisher (ISO date). Raises PublisherReadFailed."""
    url = metadata_url(cfg, token)
    raw = (get or (lambda u: _default_get(cfg, u)))(url)
    return _parse_end_date(raw)


def declared_end_date(cfg: AppConfig | None, uri: str | None, *, read=None) -> str | None:
    """Tier 2.5: the publisher's content end date for the version token in `uri`.

    Returns an ISO date, or None to fall through to the run date (no token in the URI, or a token that is no
    calendar date). A read that could not complete returns the date in the version name, with a loud warning, and
    is not cached. A real answer is cached per version token in the existing state store, so a version is looked
    up once; a date later than the token's own publication date is clamped to it, because a store cannot hold
    content newer than its version names.
    `read` injects the HTTP reader (tests never touch the network).
    """
    if cfg is None:
        return None
    token = version_token(uri)
    if token is None:
        return None

    cached = _load_cache(cfg).get(token)
    if isinstance(cached, dict) and isinstance(cached.get("end_date"), str):
        return cached["end_date"]

    try:
        end = (read or (lambda tok: read_content_end_date(cfg, tok)))(token)
        ceiling = token_date(token).isoformat()
        end = min(end, ceiling)                      # never past what the store holds
    except Exception as exc:  # noqa: BLE001 - a named failure, never a crash on the run path
        cause = getattr(exc, "cause", None) or type(exc).__name__
        # The publisher keeps only recent daily versions, so an older pinned version stops answering. Every version
        # it does describe declares its last content day equal to the date in its name, so that date is the answer
        # here. It is NOT cached: a later real answer for this version still wins.
        try:
            fallback = token_date(token).isoformat()
        except ValueError:                           # a token that is no calendar date names no day
            logger.warning("publisher content date for %s could not be read (%s)", token, cause)
            return None
        logger.warning("publisher content date for %s could not be read (%s); using the date in the version name %s",
                       token, cause, fallback)
        warnings.warn(
            f"publisher_dates: the publisher's content end date for {token} could not be read ({cause}); "
            f"the alerts window ends at the date in the version name, {fallback}.",
            RuntimeWarning, stacklevel=3,
        )
        return fallback

    versions = _load_cache(cfg)
    versions[token] = {"end_date": end, "read_at": _now(), "url": metadata_url(cfg, token)}
    try:
        _write_cache(cfg, versions)
    except OSError:
        # The date is still usable this run; only the "look it up once" saving is lost.
        logger.warning("could not cache the publisher content date for %s", token)
    return end
