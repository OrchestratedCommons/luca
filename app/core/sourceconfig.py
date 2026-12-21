# SPDX-License-Identifier: Apache-2.0

"""Effective dataset sources: the persisted source store layered over config, the storage options and credential
origin for each source, and the probe that classifies why a source cannot be read. Credential precedence is
described in secretstore.py.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, NoReturn, cast

from pydantic import TypeAdapter, ValidationError

from app.config import (
    AppConfig,
    DatasetSourceConfig,
    DatasetSourceS3,
    resolved_storage_options,
    resolved_uri,
)
from app.core import secretstore

logger = logging.getLogger(__name__)

LocationOrigin = Literal["store", "config", "default", "run"]
# Vocabulary for provenance/display; each value names one tier of the credential chain:
# - env: an environment variable (AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY, or the legacy LUC_ANALYTICS_SOURCE_S3_KEY)
# - docker_secret: Docker secret files of the same names (/run/secrets/<NAME>)
# - credential_manager: the OS credential manager (Windows Credential Manager targets)
# - stored: credential saved via Settings (the encrypted secretstore)
# - config: LEGACY plaintext pair in config.yaml storage_options
# - ambient: shared credentials/profile/instance role resolver path
# - none: no credential in play
# - form: a credential typed into the Settings form and probed WITHOUT being saved
#   (the "Test connection" leg); it never appears on a persisted source, only on a probe result
CredentialOrigin = Literal["none", "ambient", "config", "env", "docker_secret", "credential_manager", "stored", "form"]

_SOURCE_ADAPTER = TypeAdapter(DatasetSourceConfig)


@dataclass(frozen=True)
class EffectiveSource:
    cfg_key: str
    source_kind: Literal["local", "https", "s3"]
    location: str
    location_origin: LocationOrigin
    requester_pays: bool | None


class SourceStoreWriteError(RuntimeError):
    """Persisting non-secret source configuration failed."""


def _source_store_path(cfg: AppConfig) -> Path:
    return Path(cfg.datasets.source_store_path)


def parse_source_config(value: object) -> DatasetSourceConfig:
    return _SOURCE_ADAPTER.validate_python(value)


def _coerce_source_config(value: object) -> DatasetSourceConfig | None:
    try:
        return parse_source_config(value)
    except ValidationError:
        return None


def _load_source_store(cfg: AppConfig) -> dict[str, DatasetSourceConfig]:
    path = _source_store_path(cfg)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError:
        logger.warning("unable to read source store at %s", path, exc_info=True)
        return {}

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        logger.warning("source store at %s is not valid JSON", path)
        return {}

    if not isinstance(payload, dict):
        return {}

    raw_sources = payload.get("sources") if isinstance(payload.get("sources"), dict) else payload
    if not isinstance(raw_sources, dict):
        return {}

    out: dict[str, DatasetSourceConfig] = {}
    for cfg_key, source_obj in raw_sources.items():
        if not isinstance(cfg_key, str):
            continue
        source = _coerce_source_config(source_obj)
        if source is None:
            logger.warning("ignoring invalid source-store entry for cfg_key=%s", cfg_key)
            continue
        out[cfg_key] = source
    return out


def _to_effective(cfg_key: str, source: DatasetSourceConfig, *, origin: LocationOrigin) -> EffectiveSource:
    requester_pays = bool(source.requester_pays) if isinstance(source, DatasetSourceS3) else None
    return EffectiveSource(
        cfg_key=cfg_key,
        source_kind=source.source_kind,
        location=source.location,
        location_origin=origin,
        requester_pays=requester_pays,
    )


def _atomic_write_source_store(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2, sort_keys=True)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
    except OSError as exc:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise SourceStoreWriteError(f"failed to persist source store at {path}") from exc


def _source_store_payload(entries: dict[str, DatasetSourceConfig]) -> dict[str, object]:
    return {
        "sources": {
            cfg_key: source.model_dump(exclude_none=True)
            for cfg_key, source in sorted(entries.items())
        }
    }


def persist_source(cfg: AppConfig, cfg_key: str, source: DatasetSourceConfig) -> None:
    persist_sources(cfg, {cfg_key: source})


def persist_sources(cfg: AppConfig, sources: dict[str, DatasetSourceConfig]) -> None:
    """Persist several datasets' sources in ONE atomic write (a dataset profile applies all or nothing).
    Uses the same store and payload as persist_source, so analyses read sources from one place."""
    entries = _load_source_store(cfg)
    entries.update(sources)
    _atomic_write_source_store(_source_store_path(cfg), _source_store_payload(entries))
    # An explicit source choice ends any "follows WRI" mark for those datasets.
    try:
        from app.core import upstream

        upstream.forget_following(cfg, list(sources))
    except Exception:  # noqa: BLE001 - a best-effort mark must never make a source write fail
        logger.warning("could not clear the WRI-following mark after a source write", exc_info=True)


def source_provider_for_kind(source_kind: Literal["local", "https", "s3"]) -> str | None:
    if source_kind == "s3":
        return "dataset_source_s3"
    if source_kind == "https":
        return "dataset_source_https"
    return None


def _infer_kind_from_location(location: str) -> Literal["local", "https", "s3"]:
    if location.startswith("s3://"):
        return "s3"
    if location.startswith("http://") or location.startswith("https://"):
        return "https"
    if "://" in location:
        return "https"
    return "local"


def _is_remote_location(location: str) -> bool:
    return "://" in location


def wri_default_applies(cfg: AppConfig, cfg_key: str) -> bool:
    """Whether this key should read from WRI online when no explicit source and no local store exist.

    True only for a main dataset whose `uris` entry is local and absent, with no stored source and no
    `datasets.sources` entry: a fresh install's default. An existing folder, an explicit source and every
    optional dataset keep their configured source."""
    if cfg_key not in cfg.datasets.upstream.entries:
        return False
    if cfg_key in _load_source_store(cfg) or cfg_key in cfg.datasets.sources:
        return False
    if cfg_key not in cfg.datasets.uris:
        return False
    location = resolved_uri(cfg.datasets, cfg_key)
    if _is_remote_location(location):
        return False
    return not Path(location).exists()


def run_scoped_config(cfg: AppConfig, *, switch_to_latest: bool = False,
                      sources: dict[str, str] | None = None,
                      snapshot: dict | None = None) -> AppConfig:
    """Return a COPY of `cfg` carrying a run-only source choice and, when given, the run's in-memory WRI list.
    Nothing is persisted: the shared config and every Settings file stay untouched."""
    scoped = cfg.model_copy(deep=True)
    scoped._run_source_overrides = dict(sources or {})
    scoped._run_switch_to_latest = bool(switch_to_latest)
    scoped._run_manifest_snapshot = snapshot
    return scoped


def run_switch_to_latest(cfg: AppConfig) -> bool:
    return bool(getattr(cfg, "_run_switch_to_latest", False))


def run_source_overrides(cfg: AppConfig) -> dict[str, str]:
    return dict(getattr(cfg, "_run_source_overrides", {}) or {})


def run_manifest_snapshot(cfg: AppConfig) -> dict | None:
    value = getattr(cfg, "_run_manifest_snapshot", None)
    return value if isinstance(value, dict) else None


def effective_source(cfg: AppConfig, cfg_key: str) -> EffectiveSource:
    run_sources = getattr(cfg, "_run_source_overrides", None)
    if isinstance(run_sources, dict) and isinstance(run_sources.get(cfg_key), str) and run_sources[cfg_key]:
        return EffectiveSource(
            cfg_key=cfg_key,
            source_kind="s3",
            location=run_sources[cfg_key],
            location_origin="run",
            requester_pays=True,
        )
    store_sources = _load_source_store(cfg)
    if cfg_key in store_sources:
        return _to_effective(cfg_key, store_sources[cfg_key], origin="store")

    config_source = cfg.datasets.sources.get(cfg_key)
    if config_source is not None:
        return _to_effective(cfg_key, config_source, origin="config")

    if wri_default_applies(cfg, cfg_key):
        from app.core import versions  # lazy: versions imports this module

        wri = versions.wri_location(cfg, cfg_key)
        if wri and wri.startswith("s3://"):
            return EffectiveSource(
                cfg_key=cfg_key,
                source_kind="s3",
                location=wri,
                location_origin="default",
                requester_pays=True,
            )

    location = resolved_uri(cfg.datasets, cfg_key)
    kind = _infer_kind_from_location(location)
    requester_pays = False if kind == "s3" else None
    return EffectiveSource(
        cfg_key=cfg_key,
        source_kind=kind,
        location=location,
        location_origin="config",
        requester_pays=requester_pays,
    )


def is_configured(cfg: AppConfig, cfg_key: str) -> bool:
    """Whether `effective_source` can answer for this key: a stored source, a `datasets.sources` entry or a
    `datasets.uris` entry. The six core datasets ship uris; the optional emissions-factor ones do not."""
    return cfg_key in _load_source_store(cfg) or cfg_key in cfg.datasets.sources or cfg_key in cfg.datasets.uris


def stored_source_keys(cfg: AppConfig) -> list[str]:
    """The datasets whose source the user stored explicitly (origin "store"); a read never invents one."""
    return list(_load_source_store(cfg))


def effective_uri(cfg: AppConfig, cfg_key: str) -> str:
    return effective_source(cfg, cfg_key).location


def _requester_pays_opt_in(source: EffectiveSource) -> bool:
    return source.source_kind == "s3" and source.requester_pays is True


def _nonempty_str(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    out = value.strip()
    return out or None


def _s3_pair_from_config_options(options: dict) -> tuple[str | None, str | None, dict[str, str]]:
    key = _nonempty_str(options.get("key"))
    secret = _nonempty_str(options.get("secret"))
    if key and secret:
        companion: dict[str, str] = {}
        token = _nonempty_str(options.get("token"))
        if token:
            companion["token"] = token
        return (key, secret, companion)

    aws_key = _nonempty_str(options.get("aws_access_key_id"))
    aws_secret = _nonempty_str(options.get("aws_secret_access_key"))
    if aws_key and aws_secret:
        companion = {}
        aws_session_token = _nonempty_str(options.get("aws_session_token"))
        if aws_session_token:
            companion["aws_session_token"] = aws_session_token
        return (aws_key, aws_secret, companion)

    return (None, None, {})


def _strip_s3_credential_selectors(options: dict) -> None:
    # Deterministic single-writer merge: remove all credential selectors before applying
    # the winning tier. Companion values for the winner (e.g., aws_session_token) must be
    # re-applied by the caller after this strip.
    for selector in (
        "key",
        "secret",
        "token",
        "aws_access_key_id",
        "aws_secret_access_key",
        "aws_session_token",
        "profile",
        "anon",
    ):
        options.pop(selector, None)


def _strip_https_credential_selectors(options: dict) -> None:
    # HTTPS token/auth are treated as alternative credential forms, not companions
    # to basic auth; when basic auth wins, these selectors are intentionally removed.
    for selector in ("username", "password", "auth", "token"):
        options.pop(selector, None)


def _chain_origin(origin: str) -> CredentialOrigin:
    # the chain's store tier keeps this vocabulary's historical token
    return cast(CredentialOrigin, "stored" if origin == "store" else origin)


def _s3_options_and_origin(cfg: AppConfig, options: dict) -> tuple[dict, CredentialOrigin]:
    # The credential chain is secretstore.resolve_credential (precedence: see app/core/secretstore.py);
    # the environment tier reads the AWS standard names, then LUC_ANALYTICS_SOURCE_S3_KEY.
    # One shared credential serves every S3 source.
    #
    # A BLOCKED credential (a pin/lock naming a source that has no value, or a source that could not be
    # checked with nothing else set) raises out of resolve_credential and is deliberately NOT caught here:
    # the legacy plaintext pair and the ambient resolver are reached ONLY on origin "none", because a pin
    # means exactly one source and a "could not look" is not an "absent".
    resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
    if resolved.origin != "none":
        _strip_s3_credential_selectors(options)
        options["key"] = resolved.username
        options["secret"] = resolved.secret
        if resolved.token:
            options["token"] = resolved.token
        return (options, _chain_origin(resolved.origin))

    # Legacy fallback: a plaintext pair in config.yaml storage_options is still read (never written),
    # but only when the chain above holds nothing.
    cfg_key, cfg_secret, cfg_companion = _s3_pair_from_config_options(options)
    if cfg_key and cfg_secret:
        _strip_s3_credential_selectors(options)
        options["key"] = cfg_key
        options["secret"] = cfg_secret
        options.update(cfg_companion)
        return (options, "config")

    # Ambient: profile / shared-credentials file / instance role.
    return (options, "ambient")


def _https_options_and_origin(cfg: AppConfig, options: dict) -> tuple[dict, CredentialOrigin]:
    # Prepared for HTTPS support once the fsspec/aiohttp auth behaviour is verified.
    # Kept in place behind the refusal in _raise_https_source_not_supported.

    # The credential chain, as for S3.
    resolved = secretstore.resolve_credential("dataset_source_https", cfg)
    if resolved.origin != "none":
        _strip_https_credential_selectors(options)
        options["username"] = resolved.username
        options["password"] = resolved.secret
        return (options, _chain_origin(resolved.origin))

    # Legacy fallback: explicit plaintext values in config (read, never written).
    cfg_username = _nonempty_str(options.get("username"))
    cfg_password = _nonempty_str(options.get("password"))
    if cfg_username and cfg_password:
        _strip_https_credential_selectors(options)
        options["username"] = cfg_username
        options["password"] = cfg_password
        return (options, "config")

    return (options, "ambient" if options else "none")


def _raise_https_source_not_supported(source: EffectiveSource) -> NoReturn:
    raise RuntimeError(
        f"refusing source {source.cfg_key!r} ({source.location}): HTTPS dataset sources are not supported yet "
        "(the HTTP authentication path is untested); refusing to silently return inert username/password "
        "storage_options."
    )


def region_for(cfg: AppConfig, cfg_key: str, options: dict | None = None) -> str:
    """The AWS region an S3 source is read in: the dataset's own
    `datasets.upstream.regions` entry, else a region the storage options already name, else the default
    `datasets.upstream.region` (us-east-1, the WRI bucket's region)."""
    upstream = cfg.datasets.upstream
    if cfg_key in upstream.regions:
        return upstream.regions[cfg_key]
    client_kwargs = (options or {}).get("client_kwargs") or {}
    return str(client_kwargs.get("region_name") or upstream.region)


def _apply_region(cfg: AppConfig, cfg_key: str, options: dict) -> None:
    # client_kwargs is COPIED: resolved_storage_options is a shallow copy of the config's dict
    client_kwargs = dict(options.get("client_kwargs") or {})
    client_kwargs["region_name"] = region_for(cfg, cfg_key, options)
    options["client_kwargs"] = client_kwargs


def _aws_ambient_source_present() -> bool:
    """Whether botocore's default credential chain yields credentials with its network providers removed.

    It asks the one real AWS chain, with only that chain's two network providers (container-role and iam-role)
    removed; the remaining providers read local files or run a configured process. Known limits: a host whose only
    AWS access is an instance or container role reads as missing and must enter a key in Settings; a profile that
    names credential_process, or assume-role with credential_source, runs that source at the gate as the next S3
    read would, and a credential_source of Ec2InstanceMetadata or EcsContainer can still ask metadata because the
    role provider holds its own reference to that sourcer. A chain that raises is a "could not look", not "absent".
    """
    import botocore.session

    session = botocore.session.Session()
    provider = session.get_component("credential_provider")
    provider.remove("container-role")
    provider.remove("iam-role")
    return session.get_credentials() is not None


def wri_key_missing(cfg: AppConfig) -> str | None:
    """The first main dataset read from WRI online with no credential anywhere, or None.

    Read-only: it asks the ONE credential chain for the origin and never makes an STS or S3 call. The ambient
    probe asks that same default chain with its own network providers removed, so it never asks instance metadata
    through those providers; it shares the could-not-look rule below, where a chain that raises is not "absent".
    Known limits: a host whose only AWS access is an instance or container role reads as missing and must enter a
    key in Settings; a profile that names credential_process, or assume-role with credential_source, runs that
    source at the gate as the next S3 read would, and a credential_source of Ec2InstanceMetadata or EcsContainer
    can still ask metadata.
    """
    for cfg_key in cfg.datasets.upstream.entries:
        source = effective_source(cfg, cfg_key)
        if source.source_kind != "s3" and not wri_default_applies(cfg, cfg_key):
            continue
        if source.source_kind != "s3":
            # Before the first manifest read the default has no S3 path yet; it is still WRI online.
            source = EffectiveSource(
                cfg_key=cfg_key,
                source_kind="s3",
                location=source.location,
                location_origin=source.location_origin,
                requester_pays=True,
            )
        try:
            origin = credential_origin_for_source(cfg, cfg_key, source=source)
            if origin != "ambient":
                continue
            if _aws_ambient_source_present():
                return None
            return cfg_key
        except Exception:  # noqa: BLE001 — could not look is not absent
            logger.warning(
                "Could not resolve the credential origin or ask the ambient AWS chain for dataset %s; treating the "
                "key as unknown",
                cfg_key,
                exc_info=True,
            )
            return None
    return None


def credential_origin_for_source(
    cfg: AppConfig,
    cfg_key: str,
    *,
    source: EffectiveSource | None = None,
) -> CredentialOrigin:
    src = source or effective_source(cfg, cfg_key)
    if src.source_kind == "local":
        return "none"

    options = resolved_storage_options(cfg.datasets)
    options.pop("requester_pays", None)

    if src.source_kind == "s3":
        _options, origin = _s3_options_and_origin(cfg, options)
        return origin

    _options, origin = _https_options_and_origin(cfg, options)
    return origin


def effective_storage_options(
    cfg: AppConfig,
    cfg_key: str,
    *,
    source: EffectiveSource | None = None,
) -> tuple[dict, CredentialOrigin]:
    src = source or effective_source(cfg, cfg_key)

    if src.source_kind == "local":
        return ({}, "none")

    # resolved_storage_options returns a shallow copy of cfg.datasets.storage_options;
    # we only mutate top-level selectors on that copy.
    options = resolved_storage_options(cfg.datasets)
    options.pop("requester_pays", None)

    if src.source_kind == "s3":
        options, credential_origin = _s3_options_and_origin(cfg, options)
        _apply_region(cfg, cfg_key, options)
        if _requester_pays_opt_in(src):
            options["requester_pays"] = True
        return (options, credential_origin)

    _raise_https_source_not_supported(src)


def open_zarr_call_args(
    cfg: AppConfig,
    cfg_key: str,
    *,
    source: EffectiveSource | None = None,
) -> tuple[str, dict, CredentialOrigin, EffectiveSource]:
    """The open call for a source: the PERSISTED one by default, or an explicit `source`
    (the Settings form's values, probed without being saved) resolved
    through the same storage-option ladder."""
    src = source or effective_source(cfg, cfg_key)
    kwargs: dict = {"consolidated": False}
    if _is_remote_location(src.location):
        storage_options, credential_origin = effective_storage_options(cfg, cfg_key, source=src)
        if storage_options:
            kwargs["storage_options"] = storage_options
    else:
        credential_origin = "none"
    return (src.location, kwargs, credential_origin, src)


def form_source(cfg_key: str, source: DatasetSourceConfig) -> EffectiveSource:
    """An EffectiveSource built from a parsed form payload that is NOT
    persisted. `location_origin` is "store" only because the probe never reports it; the
    value the page shows for the persisted source comes from `effective_source`."""
    return _to_effective(cfg_key, source, origin="store")


def explicit_s3_storage_options(cfg: AppConfig, source: EffectiveSource, username: str, secret: str) -> dict:
    """Storage options for an s3 probe of a credential the user TYPED
    (not stored): the config's storage_options minus every credential selector, plus the typed
    key pair, plus the requester-pays opt-in. Nothing is read from or written to the secret
    store. Origin for the result: "form"."""
    options = resolved_storage_options(cfg.datasets)
    options.pop("requester_pays", None)
    _strip_s3_credential_selectors(options)
    options["key"] = username
    options["secret"] = secret
    _apply_region(cfg, source.cfg_key, options)
    if _requester_pays_opt_in(source):
        options["requester_pays"] = True
    return options


def _looks_like_access_denied(exc: Exception) -> bool:
    text = f"{exc!r} {exc}".lower()
    return "accessdenied" in text or "access denied" in text or "403" in text


def maybe_raise_requester_pays_refusal(exc: Exception, source: EffectiveSource) -> None:
    # Reactive guard by design: attempt the fetch, and when an AccessDenied/403 comes back
    # for an s3 source without requester-pays opt-in, translate to a clear refusal that
    # names the flag and the source. This avoids pre-emptively blocking normal s3 buckets.
    if source.source_kind != "s3" or _requester_pays_opt_in(source):
        return
    if not _looks_like_access_denied(exc):
        return

    raise RuntimeError(
        f"refusing source {source.cfg_key!r} ({source.location}): requester-pays access is "
        "disabled for this source because requester_pays is false. "
        "Enable requester_pays=true on this source to opt in to requester-pays charges."
    ) from exc


ProbeOutcome = Literal[
    "ok",
    "gate2_requester_pays_disabled",
    "gate1_unauthorized",
    "gate1_no_credential",
    "gate1_decrypt_failed",
    "unreachable",
    "not_a_zarr_store",
    "timed_out",
    # the location leg's named causes (app.core.awscheck)
    "gate1_invalid_credential",
    "location_not_found",
    "region_mismatch",
    "permission_denied",
    "aws_error",
]

ProbeGate = Literal["none", "1", "2"]


class ProbeTimedOut(Exception):
    """A probe leg exceeded its explicit deadline.

    A hang must be a CLASSIFIED outcome, never silence and never an unbounded wait. The
    worker thread that is still blocked is left to finish on its own (a thread cannot be
    force-killed); the probe itself has already given up and returned."""


def run_probe_leg(fn, *, timeout_s: float):
    """Run one blocking probe leg under an explicit, CONFIGURABLE deadline.

    Returns ``fn()``'s result, or raises :class:`ProbeTimedOut` when the bound is exceeded.
    The deadline comes from config (`security.probe_timeout_s`, from the cached config: a change to config.yaml
    needs a restart), never a hardcoded literal.

    A daemon worker thread runs the leg; ``join(timeout=...)`` enforces the bound without a
    hard-kill (a thread cannot be force-killed). On expiry we give up and return immediately
    — the still-blocked daemon thread is left to finish on its own and cannot block the
    caller or process exit. A hang is thereby a CLASSIFIED outcome, never an unbounded wait.
    """
    import threading

    box: dict[str, object] = {}

    def _runner() -> None:
        try:
            box["result"] = fn()
            box["done"] = True
        except BaseException as exc:  # noqa: BLE001 - capture the leg's failure
            box["exc"] = exc
            box["done"] = True

    thread = threading.Thread(target=_runner, daemon=True, name="probe-leg")
    thread.start()
    thread.join(timeout=timeout_s)
    if not box.get("done"):
        raise ProbeTimedOut(f"probe leg exceeded {timeout_s:.1f}s")
    if "exc" in box:
        raise box["exc"]  # type: ignore[misc]
    return box.get("result")


def _looks_like_network_or_endpoint(exc: Exception) -> bool:
    """True when the failure is transport/connectivity shape — reachability, not auth.

    A network or DNS outage must never be read as a credential or requester-pays gate: a
    user with working credentials must not be sent to change them for a connectivity fault."""
    if isinstance(exc, (ConnectionError, TimeoutError)):
        return True
    text = f"{exc!r} {exc}".lower()
    return any(
        k in text
        for k in (
            "connection refused",
            "connection reset",
            "connection closed",
            "connection error",
            "could not connect",
            "failed to connect",
            "no route to host",
            "network is unreachable",
            "name resolution",
            "could not resolve",
            "temporary failure in name resolution",
            "nodename nor servname",
            "getaddrinfo",
            "gaierror",
            "timed out",
            "timeout",
            "dns",
            "socket",
            "endpoint",
        )
    )


def _looks_like_auth_refusal(exc: Exception) -> bool:
    """True when the failure is authorization/credential shape (not purely transport).

    A superset of _looks_like_access_denied that also catches other auth refusals
    (401 / forbidden / unauthorized / invalid credentials), so a non-AccessDenied auth
    failure is still NAMED as a gate instead of collapsing into network or "absent store"."""
    if _looks_like_access_denied(exc):
        return True
    text = f"{exc!r} {exc}".lower()
    return any(
        k in text
        for k in (
            "unauthorized",
            "not authorized",
            "authorization",
            "authentication",
            "forbidden",
            "permission denied",
            "invalid credentials",
            "invalidcredential",
            "access denied",
            "401",
        )
    )


def _auth_gate(
    exc: Exception,
    source: EffectiveSource,
    *,
    credential_origin: CredentialOrigin,
) -> ProbeOutcome | None:
    """Return the gate outcome for an auth-shaped failure, else None.

    Distinguishes the two gates: an auth refusal while requester-pays
    opt-in is OFF is our Gate-2 config (the app refuses the charged request); with opt-in ON
    it is a credential (Gate-1) problem. When no credential genuinely resolves at any tier
    (origin == "none"), the credential-free meaning (gate1_no_credential) is used instead of
    guessing "unauthorized" at a credential we do not have."""
    if not _looks_like_auth_refusal(exc):
        return None
    if not _requester_pays_opt_in(source):
        return "gate2_requester_pays_disabled"
    if source.source_kind == "s3" and credential_origin == "none":
        return "gate1_no_credential"
    return "gate1_unauthorized"


def classify_probe_outcome(
    exc: Exception,
    source: EffectiveSource,
    *,
    credential_origin: CredentialOrigin,
) -> ProbeOutcome:
    """Non-raising sibling of maybe_raise_requester_pays_refusal: classify an OPEN-phase
    probe outcome (the store did not open).

    Every failing value NAMES its gate:
      - gate2_*  -> Gate 2, our config: requester-pays opt-in is off for an s3 source that
                    the bucket charges for.
      - gate1_*  -> Gate 1, the credential: revoked/wrong/no-permission, none at any tier, or
                    unreadable with the active key.
      - unreachable -> a network / endpoint / transport failure, or a case that does not
                    classify; NEVER a guessed gate.

    Reuses _requester_pays_opt_in and _looks_like_access_denied (via
    _looks_like_auth_refusal) rather than re-deriving either predicate. It distinguishes
    auth / requester-pays / network failures instead of collapsing them, and when a case
    genuinely does not classify it returns ``unreachable`` explicitly rather than
    guessing a gate. Never renders an exception message (a driver error can echo a key).
    """
    if isinstance(exc, secretstore.SecretStoreDecryptError):
        return "gate1_decrypt_failed"

    if isinstance(exc, secretstore.CredentialSourceBlocked):
        # The credential is blocked (a pin/lock whose source has no value, or nothing set while a source
        # could not be checked). Gate 1, and the refusal token travels as the probe's detail_code.
        return "gate1_no_credential"

    # Network/endpoint failures are NEITHER gate — never name a credential problem on a
    # reachability fault, even when no explicit credential resolved.
    if _looks_like_network_or_endpoint(exc):
        return "unreachable"

    auth = _auth_gate(exc, source, credential_origin=credential_origin)
    if auth is not None:
        return auth

    # Unclassifiable: say so explicitly rather than guessing a gate.
    return "unreachable"


def classify_assertion_probe_outcome(
    exc: Exception,
    source: EffectiveSource,
    *,
    credential_origin: CredentialOrigin,
) -> ProbeOutcome:
    """Classify a failure that surfaced during the NONEMPTY ASSERTION on an OPENED store.

    xarray/zarr opens LAZILY: the real access/authorization/connectivity fault is deferred
    to first touch, which for this probe is _assert_nonempty_source. So an exception raised
    there is run through the SAME auth/network discrimination as the open phase — a lazy
    AccessDenied must name its gate, not a "bad store". Only an exception that is NEITHER
    auth NOR network (the store truly opened as a handle but is empty / malformed) is a
    genuine ``not_a_zarr_store``.
    """
    if isinstance(exc, secretstore.SecretStoreDecryptError):
        return "gate1_decrypt_failed"

    if isinstance(exc, secretstore.CredentialSourceBlocked):
        return "gate1_no_credential"

    if _looks_like_network_or_endpoint(exc):
        return "unreachable"

    auth = _auth_gate(exc, source, credential_origin=credential_origin)
    if auth is not None:
        return auth

    return "not_a_zarr_store"


def probe_gate_for_outcome(outcome: str) -> ProbeGate:
    """Map a probe outcome to its gate: ``1`` / ``2`` for failures that NAME their gate,
    ``none`` for success and for failures that are neither gate."""
    if outcome.startswith("gate2"):
        return "2"
    if outcome.startswith("gate1"):
        return "1"
    return "none"


def source_provenance(cfg: AppConfig, cfg_key: str) -> dict[str, object]:
    """Return effective source provenance for one dataset key.

    credential_origin is one of the CredentialOrigin values (none, ambient, config, stored, and the
    env / docker_secret / credential_manager tiers).
    """
    uri, _kwargs, credential_origin, source = open_zarr_call_args(cfg, cfg_key)
    out: dict[str, object] = {
        "uri": uri,
        "source_kind": source.source_kind,
        "location_origin": source.location_origin,
        "credential_origin": credential_origin,
    }
    if source.source_kind == "s3":
        out["requester_pays"] = bool(source.requester_pays)
    return out
