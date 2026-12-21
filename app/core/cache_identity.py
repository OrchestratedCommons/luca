# SPDX-License-Identifier: Apache-2.0

"""The identity of the SOURCE a cached window was read from.

A hydrate cache keyed only by (ds_key, window), or a tier cache keyed by the static config token
`datasets.version_id`, would let a re-run after a version / profile switch reuse windows hydrated from ANOTHER
version: a silently wrong result. So every cached window is attributed to a source identity:

    identity = sha256(source kind + location + the manifest hash of the entry at that location, when one is known)

The location is what version selection writes (each retained download has its own directory; manifest paths change
per version), and the manifest hash catches an upstream store rewritten in place at the same path.

ADDITIVE KEY SPACE. A cache created before identities existed carries none. On first use a BASELINE file
(`source-identity-baseline.json` in the cache root) records the identity of every dataset's source at that moment: the
legacy key space belongs to the baseline identity. A dataset whose source identity is its baseline keeps the legacy
keys unchanged (a rollback reads the same cache); any other identity gets a NEW key space (`<window>--<identity>`
window dirs, a suffixed tier contract). Old entries are never served for another identity, and nothing old is moved
or deleted.
"""

from __future__ import annotations

import hashlib
import json
import logging
from pathlib import Path

from app.config import AppConfig

logger = logging.getLogger(__name__)

BASELINE_NAME = "source-identity-baseline.json"
WINDOW_SEP = "--"


def _cfg_key_for(ds_key: str) -> str | None:
    from app.core.datasets import _DATASET_KEYS

    if ds_key in _DATASET_KEYS:
        return ds_key
    for cfg_key, mapped in _DATASET_KEYS.items():
        if mapped == ds_key:
            return cfg_key
    return None


def identity_for(kind: str, location: str, hash: str | None = None) -> str:
    """THE identity of a copy or edition: `{kind, location[, hash]}` with sorted keys, sha256, first
    16 hex. `location` is taken without a trailing `/`, and `hash` counts only when it is given — the caller decides
    WHICH hash applies (the manifest hash of the snapshot entry that named the location). Total over its input, so
    every identity already on disk (store folders, map editions, a List's recorded `source_identity`) is unchanged."""
    parts = {"kind": kind, "location": (location or "").rstrip("/")}
    if hash:
        parts["hash"] = hash
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode("utf-8")).hexdigest()[:16]


def source_identity(cfg: AppConfig, cfg_key: str) -> str:
    """The identity of what `cfg_key` reads NOW. No request: it reads the source store and the manifest snapshot —
    two small JSON files, read on every call like effective_source itself, so a switch is seen at once.

    It decides WHICH hash applies (the manifest hash only while the snapshot names the location read) and delegates
    the hashing to `identity_for` (there is one identity function)."""
    from app.core import sourceconfig, upstream

    source = sourceconfig.effective_source(cfg, cfg_key)
    location = source.location.rstrip("/")
    manifest_hash = None
    if source.source_kind == "s3":
        snapshot = sourceconfig.run_manifest_snapshot(cfg) or upstream.load_snapshot(cfg)
        entry = upstream.find_entry(snapshot, upstream.entry_name(cfg, cfg_key))
        if entry and (entry.get("location") or "").rstrip("/") == location and entry.get("hash"):
            manifest_hash = entry["hash"]
    return identity_for(source.source_kind, location, manifest_hash)


def _baseline_path(cfg: AppConfig) -> Path:
    return Path(cfg.datasets.cache_dir) / BASELINE_NAME


def baseline(cfg: AppConfig) -> dict[str, str]:
    """The identities the legacy (identity-less) key space belongs to — recorded ONCE, on first use, never rewritten."""
    from app.core.datasets import _DATASET_KEYS

    path = _baseline_path(cfg)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("identities"), dict):
            return {str(k): str(v) for k, v in data["identities"].items()}
        logger.warning("source identity baseline at %s has no identities; legacy cache entries are not served", path)
        return {}
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        logger.warning("source identity baseline at %s is unreadable; legacy cache entries are not served", path)
        return {}
    identities: dict[str, str] = {}
    for k in _DATASET_KEYS:
        try:
            identities[k] = source_identity(cfg, k)
        except KeyError:  # a dataset with no configured location has no source to attribute anything to
            continue
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "x", encoding="utf-8") as fh:  # exclusive create: the first writer wins, nobody rewrites it
            json.dump({"identities": identities, "note": "legacy cache key space = these source identities"}, fh,
                      indent=2, sort_keys=True)
            fh.write("\n")
    except FileExistsError:
        return baseline(cfg)
    except OSError:
        logger.warning("could not record the source identity baseline at %s; legacy cache entries are not served", path)
        return {}
    return identities


def key_suffix(cfg: AppConfig, ds_key: str) -> str | None:
    """None when the dataset reads its baseline source (legacy keys, unchanged); else the identity to key by."""
    cfg_key = _cfg_key_for(ds_key)
    if cfg_key is None:
        return None
    try:
        ident = source_identity(cfg, cfg_key)
    except KeyError:  # no configured location: nothing can be hydrated for it, the legacy keys stand
        return None
    return None if baseline(cfg).get(cfg_key) == ident else ident
