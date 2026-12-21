# SPDX-License-Identifier: Apache-2.0

"""Secret store: master key resolution, the credential resolution chain and the encrypted credential files.

Credential precedence, canonical statement: the credential SOURCES are registered in
app/core/credsources.py and `resolve_credential` walks them in precedence order — environment variable,
Docker secret, OS credential manager, encrypted file store — and the first source that holds the credential
wins under Automatic. A credential can be pinned to ONE source by the user (runtime overlay) or locked to one
by the deployer (config.yaml); then only that source is read, and anything but "set" is a named refusal, never
a fallback. Only for dataset source access, and only when NO source holds the credential (origin "none"), a
plaintext pair left in the config file's storage_options is read as a last, legacy fallback by sourceconfig
(never written), and after that the ambient resolver (profile, shared-credentials file, instance role) applies.
The file and provider-registry helpers live in secretstore_files.py and secretstore_providers.py and are
re-exported here.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, cast

from cryptography.fernet import Fernet, InvalidToken

from app.credential_vocab import CredentialReason, CredentialSource
from app.core import credmanager, credsources, masterkey_os
from app.core.credsources import (  # noqa: F401  (re-exported: the source registry and its vocabulary)
    SOURCES,
    CredentialResolutionError,
    CredentialSourceBlocked,
    CredentialSourcePlugin,
    SourcePlan,
    SourceRead,
    SourceResolution,
    SourceRow,
    SourceState,
    SourceSurvey,
    WritableSource,
    credential_names,
    credential_names_default,
    credential_names_editable,
    get_source,
    ordered_sources,
    register_source,
    resolve_sources,
    source_plan,
    survey_credential,
    validate_credential_names,
)
from app.core.secretstore_files import (  # noqa: F401  (re-exported)
    SecretStoreDecryptError,
    SecretStoreWriteError,
    _app_tree,
    _atomic_write_provider,
    _beside_data,
    _ensure_store_dir,
    _is_within,
    _load_or_create_key,
    _provider_path,
    _read_provider_ciphertext,
    _supplied_key,
    _try_read_existing_valid_key,
    _wait_for_existing_valid_key,
)
from app.core.secretstore_providers import (  # noqa: F401  (re-exported)
    PROVIDER_FIELDS,
    CredentialKind,
    _check_provider_registry,
    _provider_meta,
)

logger = logging.getLogger(__name__)


# master key order: see masterkey_os.
MASTER_KEY_NAME = "LUC_ANALYTICS_SECRET_KEY"
STATE_DIR_ENV = "LUC_ANALYTICS_STATE_DIR"
DOCKER_SECRETS_DIR_DEFAULT = "/run/secrets"
GENERATED_KEY_NAME = "secret.key"

MasterKeyOrigin = Literal["env", "docker_secret", "keyfile", "generated", "os_store", "invalid", "none"]


@dataclass(frozen=True)
class MasterKeyStatus:
    """Where the master key comes from. `path` is the key FILE; `beside_data`: it shares a state tree with the
    credentials. Never carries the key."""

    origin: MasterKeyOrigin
    path: str | None
    beside_data: bool


def _docker_secrets_dir(cfg) -> Path:
    return Path(cfg.security.docker_secrets_dir or DOCKER_SECRETS_DIR_DEFAULT)


def _read_docker_secret_detail(cfg, name: str) -> tuple[str | None, str | None]:
    """(value, detail) for one Docker secret file: (value, None) when read, (None, None) when absent or
    empty, (None, "failed") when the file is there but cannot be read (a could-not-look, not a miss)."""
    path = _docker_secrets_dir(cfg) / name
    try:
        raw = path.read_text(encoding="utf-8")
    except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
        return (None, None)
    except OSError:
        logger.warning("Docker secret %s is present but unreadable; skipping it", name)
        return (None, credsources.DETAIL_FAILED)
    return (raw.strip() or None, None)


def _read_docker_secret(cfg, name: str) -> str | None:
    """One Docker secret file (<docker_secrets_dir>/<name>), stripped; None when absent, empty or
    unreadable (the master-key path treats all three the same)."""
    return _read_docker_secret_detail(cfg, name)[0]


def _state_dir(cfg) -> Path:
    configured = (cfg.security.state_dir or "").strip()
    if configured:
        return Path(configured)
    from_env = os.environ.get(STATE_DIR_ENV, "").strip()
    if from_env:
        return Path(from_env)
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    else:
        base = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(base) / "luc-analytics"


def _generated_key_path(cfg) -> Path:
    return _state_dir(cfg) / GENERATED_KEY_NAME


def describe_master_key(cfg) -> MasterKeyStatus:
    """Where the master key comes from (read-only: never migrates)."""
    if os.environ.get(MASTER_KEY_NAME, "").strip():
        return MasterKeyStatus(origin="env", path=None, beside_data=False)
    if _read_docker_secret(cfg, MASTER_KEY_NAME):
        return MasterKeyStatus(origin="docker_secret", path=None, beside_data=False)
    legacy, generated = Path(cfg.security.secret_key_file), _generated_key_path(cfg)
    for f in (legacy, generated):
        if f.exists() and _try_read_existing_valid_key(f) is None:
            return MasterKeyStatus(origin="invalid", path=str(f), beside_data=False)
    if legacy.exists():
        return MasterKeyStatus(origin="keyfile", path=str(legacy), beside_data=_beside_data(legacy, cfg))
    if generated.exists():
        return MasterKeyStatus(origin="generated", path=str(generated), beside_data=_beside_data(generated, cfg))
    if masterkey_os.os_key_if_no_file(cfg) is not None:
        return MasterKeyStatus(origin="os_store", path=None, beside_data=False)
    return MasterKeyStatus(origin="none", path=str(generated), beside_data=False)


def _master_key(cfg, *, create: bool, migrate: bool = True) -> bytes | None:
    env_raw = os.environ.get(MASTER_KEY_NAME, "")
    if env_raw.strip():
        return _supplied_key(env_raw, f"environment variable {MASTER_KEY_NAME}")
    docker_raw = _read_docker_secret(cfg, MASTER_KEY_NAME)
    if docker_raw:
        return _supplied_key(docker_raw, f"Docker secret {MASTER_KEY_NAME}")
    legacy = Path(cfg.security.secret_key_file)
    if legacy.exists():
        key = _try_read_existing_valid_key(legacy)
        if key is None:
            raise SecretStoreWriteError("the secret-store master key file (security.secret_key_file) is not a valid key")
        migrate and masterkey_os.migrate_key_file(cfg, legacy, key)
        return key
    generated = _generated_key_path(cfg)
    if generated.exists():
        key = _wait_for_existing_valid_key(generated)  # a concurrent first writer may be mid-write
        migrate and masterkey_os.migrate_key_file(cfg, generated, key)
        return key
    os_key = masterkey_os.os_key_if_no_file(cfg) or (masterkey_os.create_in_os_store(cfg) if create else None)
    if os_key is None and create and masterkey_os.os_unreadable(cfg):
        raise SecretStoreWriteError("the OS credential store could not be read; try again")
    if os_key is not None or not create:
        return os_key
    if _is_within(generated, _app_tree()):
        raise SecretStoreWriteError(
            "refusing to generate the secret-store master key inside the application tree "
            f"({generated.parent}); set {MASTER_KEY_NAME} (env or Docker secret) or security.state_dir"
        )
    key = _load_or_create_key(str(generated))
    logger.warning(
        "no secret-store master key was supplied (%s env or Docker secret); generated one at %s",
        MASTER_KEY_NAME,
        generated,
    )
    return key


def _fernet(cfg, *, create: bool = True) -> Fernet:
    """The store's cipher. create=True (a WRITE) may generate a key under the state dir; a READ never creates one:
    ciphertext with no key anywhere is unreadable (SecretStoreDecryptError), never "fixed" by a fresh key."""
    key = _master_key(cfg, create=create)
    if key is None:
        raise SecretStoreDecryptError("stored credential is unreadable: no secret-store master key is available")
    return Fernet(key)


def store_credential(
    provider: str,
    api_key: str,
    username: str | None,
    cfg,
    *,
    on_credential_change: Callable[[str], None] | None = None,
) -> None:
    _ensure_store_dir(cfg)
    meta = _provider_meta(provider)
    f = _fernet(cfg)
    payload: dict[str, object] = {
        "api_key": f.encrypt(api_key.encode("utf-8")).decode("utf-8"),
    }
    if bool(meta["needs_username"]):
        payload["username"] = (
            f.encrypt((username or "").encode("utf-8")).decode("utf-8") if username is not None else None
        )
    else:
        payload["username"] = None
    _atomic_write_provider(provider, payload, cfg)
    invalidate_credential_cache()

    if on_credential_change is None:
        return

    try:
        on_credential_change(provider)
    except Exception:  # noqa: BLE001
        logger.exception("credential change callback failed for provider=%s", provider)


def get_credential(provider: str, cfg) -> tuple[str | None, str | None]:
    _provider_meta(provider)
    payload = _read_provider_ciphertext(provider, cfg)
    token = payload.get("api_key")
    if not isinstance(token, str) or not token:
        return (None, None)

    f = _fernet(cfg, create=False)
    try:
        api_key = f.decrypt(token.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise SecretStoreDecryptError("stored credential is unreadable") from exc

    username_token = payload.get("username")
    if isinstance(username_token, str) and username_token:
        try:
            username = f.decrypt(username_token.encode("utf-8")).decode("utf-8")
        except InvalidToken as exc:
            raise SecretStoreDecryptError("stored credential is unreadable") from exc
    else:
        username = None

    return (api_key, username)


def _parse_planet_env(raw: str) -> tuple[str | None, str | None]:
    if ":" not in raw:
        return (raw, None)
    username, api_key = raw.split(":", 1)
    return (api_key, username)


# ── Credential resolution (every credential: S3 sources and basemap providers) ────────────────────────────────
# One registry (app/core/credsources.py) and one entry point. Automatic order: env -> Docker secret -> OS
# credential manager -> encrypted file store; the first source that holds the credential wins. A user pin
# (runtime overlay) or a deployer lock (config.yaml) narrows the chain to ONE source. A source's NAMES are the
# credential's environment variable names: `pair_names` (id, secret[, token]) first, then the single `env_var`
# ("user:key" for a username provider). A Docker secret is the file of the same name under the Docker secrets
# dir. The credential manager reads `security.credential_manager_pairs[provider]` (id + secret targets) and then
# `security.credential_manager_names[provider]` (one target, same format as the env variable) — or the user's
# edited names from the runtime overlay, which is what makes a shared Credential Manager entry usable.


@dataclass(frozen=True)
class ResolvedCredential:
    """The credential IN USE for one provider and the source it came from. Values never appear in repr().

    `skipped` names the higher sources that could not be checked before the winning one was used
    (Automatic only), so a caller can show the warning; it is empty on the normal path.
    """

    origin: CredentialSource
    secret: str | None = field(default=None, repr=False)
    username: str | None = field(default=None, repr=False)
    token: str | None = field(default=None, repr=False)
    skipped: tuple[tuple[str, str | None], ...] = ()


def _named_lookup(meta: dict[str, object], get: Callable[[str], str | None]) -> tuple[str | None, str | None, str | None]:
    pair = meta.get("pair_names")
    if isinstance(pair, tuple) and len(pair) >= 2:
        ident, secret = get(str(pair[0])), get(str(pair[1]))
        if ident and secret:
            token = get(str(pair[2])) if len(pair) > 2 else None
            return (secret, ident, token)
    raw = get(str(meta["env_var"]))
    if raw:
        if bool(meta["needs_username"]):
            secret, username = _parse_planet_env(raw)
            return (secret, username, None)
        return (raw, None, None)
    return (None, None, None)


def _env_get(name: str) -> str | None:
    return os.environ.get(name) or None


# Each credential-manager read is a PowerShell process (~1 s on this host); one Settings listing resolves several
# credentials, so a HIT is kept for security.cred_resolver_success_cache_s and a NOT-FOUND for
# security.cred_resolver_cache_s (0 = off). A resolver FAILURE is never cached. In process memory only.
_CM_CACHE: dict[tuple[str, ...], tuple[float, str | None]] = {}
_CM_CACHE_LOCK = threading.Lock()
_CM_CACHE_GENERATION = 0

# Cold first read. The process starts COLD: the first credential-manager read after a start
# pays the WSL->Windows interop + PowerShell start, which exceeds cred_resolver_timeout_s. While COLD every
# read uses security.cred_resolver_cold_timeout_s; the first read that ends `hit` or `not_found` flips the
# process WARM, and every later read uses cred_resolver_timeout_s. The latch is ONE WAY: a later timed_out or
# failed read leaves it WARM, and cache invalidation never flips it back. In process memory only.
_CM_WARM = False

# Single-flight and thread-safe (its callers are OS threads: the background warm-up thread the async
# lifespan starts, and job worker threads). One in-flight read per target; concurrent callers for that target
# wait for and receive the leader's outcome, so N callers never start N PowerShell processes.
_CM_INFLIGHT: dict[tuple[str, ...], "_InflightCredRead"] = {}
_CM_INFLIGHT_LOCK = threading.Lock()

# The outcome token of the last credential-manager read THIS THREAD ran or joined; the warm-up reads it to log
# one token per provider without re-deriving the chain (and never a value).
_CM_LAST_OUTCOME = threading.local()

# The credential-manager resolver vocabulary. `hit`/`not_found` are answered reads; `timed_out`/`failed`
# (a non-zero exit or an OSError) are reads that could not RUN and are never cached.
CMOutcome = Literal["hit", "not_found", "timed_out", "failed"]


class _InflightCredRead:
    """One credential-manager read shared by every concurrent caller for the same target names."""

    __slots__ = ("done", "result", "error", "generation")

    def __init__(self, generation: int) -> None:
        self.done = threading.Event()
        self.result: tuple[str | None, CMOutcome] | None = None
        self.error: BaseException | None = None
        # the cache-invalidation epoch at the moment this shared read began: a result is planted only when no
        # invalidation raced it, and every caller (leader and joiner) is judged against the SAME epoch.
        self.generation = generation


def _cm_timeout_s(cfg) -> float:
    """The deadline for the NEXT credential-manager read: the cold one while COLD, the normal one once WARM."""
    if _CM_WARM:
        return float(cfg.security.cred_resolver_timeout_s)
    return float(cfg.security.cred_resolver_cold_timeout_s)


def _cm_mark_warm() -> None:
    global _CM_WARM
    _CM_WARM = True


def _read_credential_manager_target(names: list[str], cfg) -> tuple[str | None, CMOutcome]:
    """The ONE credential-manager read for one target name list, with its outcome token.

    A `hit` or `not_found` marks the process WARM; a `timed_out` or `failed` (non-zero exit / OSError) leaves
    it COLD. A failure is RETURNED, never raised, so every single-flight caller shares the SAME outcome.
    """
    try:
        value = credmanager.resolve_named_secret(
            names,
            powershell_path=cfg.security.powershell_path,
            timeout_s=_cm_timeout_s(cfg),
        )
    except credmanager.CredentialResolverUnavailable as exc:
        return None, ("timed_out" if "timed out" in str(exc) else "failed")
    if value:
        _cm_mark_warm()
        return value, "hit"
    _cm_mark_warm()
    return None, "not_found"


def _single_flight_credential_manager_read(names: list[str], cfg) -> tuple[str | None, CMOutcome, int]:
    """Run `_read_credential_manager_target` ONCE for `names`, sharing the outcome with concurrent callers.

    Returns (value, outcome, generation) where generation is the invalidation epoch the shared read began under.
    """
    key = tuple(names)
    with _CM_INFLIGHT_LOCK:
        flight = _CM_INFLIGHT.get(key)
        if flight is None:
            flight = _InflightCredRead(_CM_CACHE_GENERATION)
            _CM_INFLIGHT[key] = flight
            leader = True
        else:
            leader = False
    if not leader:
        # the leader's read is bounded by its own timeout, so every waiter is bounded by it too
        flight.done.wait()
        if flight.error is not None:
            raise flight.error
        assert flight.result is not None
        return (*flight.result, flight.generation)
    try:
        result = _read_credential_manager_target(names, cfg)
        flight.result = result
        return (*result, flight.generation)
    except BaseException as exc:  # noqa: BLE001 — shared with every waiter, then re-raised to the leader's caller
        flight.error = exc
        raise
    finally:
        flight.done.set()
        with _CM_INFLIGHT_LOCK:
            _CM_INFLIGHT.pop(key, None)


def invalidate_credential_cache() -> None:
    """Drop every cached credential-manager read and invalidate any read already in flight.

    Called by store_credential / delete_credential after a successful write/removal and by
    invalidate_credential_cache_on_auth_error when a store open is refused for a credential reason. A read that
    began before the invalidation must not re-plant its value afterwards, so a generation counter is bumped here
    and checked before a result is stored.
    """
    global _CM_CACHE_GENERATION
    with _CM_CACHE_LOCK:
        _CM_CACHE.clear()
        _CM_CACHE_GENERATION += 1


def invalidate_credential_cache_on_auth_error(exc: BaseException) -> bool:
    """Drop every cached credential-manager read when `exc` names an AWS CREDENTIAL cause. True when it did.

    The one place that decides "an AWS credential error means the credential in use is stale": every S3
    credential consumer calls this instead of re-deriving the predicate — datasets.open_datasets,
    hydrate._open_layer_store, the Settings source probe (both legs), awscheck.check_credentials (STS) and
    check_location (the location leg), the CLI `check-store` open, upstream.read_manifest (`Check upstream`),
    and source_download's remote fs calls (`_remote_fs`, `remote_listing`, `_copy_one` — source size / listing /
    download). `awscheck.classify` is the one classifier (its awscheck.CREDENTIAL_CODES set); a non-credential
    failure (a network fault, AccessDenied, a missing bucket) leaves the cache untouched, and the exception is
    never consumed — every caller re-raises it unchanged.
    """
    from app.core import awscheck  # local import: awscheck -> sourceconfig -> secretstore at module load

    if awscheck.classify(exc)[0] != "credentials":
        return False
    invalidate_credential_cache()
    return True


def _credential_manager_lookup(
    provider: str,
    meta: dict[str, object],
    cfg,
    *,
    names: dict[str, list[str]] | None = None,
    fresh: bool = False,
) -> tuple[str | None, str | None, str | None, CMOutcome | None]:
    """The credential-manager read for one provider: (secret, username, token, outcome).

    `names` is the effective name set (the source plug-in passes the user's override or the shipped
    default, so an edited target name is the name actually read); None reads the config's own pairs /
    names. `fresh=True` bypasses the cache READ (a source switch or a delete guard must see the truth
    now); the single-flight read and the cache WRITE are unchanged.

    The outcome token is the aggregate of the reads that ran: `hit` when a value came back,
    `timed_out`/`failed` when any read could not RUN, `not_found` when every read answered "absent",
    None when nothing ran (no names configured, or the answer came from the cache).
    """
    outcomes: list[CMOutcome] = []

    def _resolve(target_names: list[str]) -> str | None:
        if not target_names:
            return None
        success_ttl = float(cfg.security.cred_resolver_success_cache_s)
        miss_ttl = float(cfg.security.cred_resolver_cache_s)
        key = tuple(target_names)
        now = time.monotonic()
        if not fresh:
            with _CM_CACHE_LOCK:
                cached = _CM_CACHE.get(key)
                # A cached entry is served only under the ACTIVE ttl for its kind (a hit uses the success
                # ttl, a not-found the not-found ttl), so ttl 0 means "read every time" even for an entry planted
                # under an earlier, positive ttl by another AppConfig (a tier swap).
                if cached is not None and cached[0] > now and (success_ttl if cached[1] else miss_ttl) > 0:
                    return cached[1]
        # One shared read per target; the outcome token drives the cold/warm timeout and the cache.
        value, outcome, generation = _single_flight_credential_manager_read(target_names, cfg)
        outcomes.append(outcome)
        if outcome in ("hit", "not_found"):
            ttl = success_ttl if outcome == "hit" else miss_ttl
            if ttl > 0:
                with _CM_CACHE_LOCK:
                    # a lookup result is stored only if no invalidation raced it since that lookup began
                    if _CM_CACHE_GENERATION == generation:
                        _CM_CACHE[key] = (now + ttl, value)
        return value

    def _outcome() -> CMOutcome | None:
        for token in ("timed_out", "failed", "not_found"):
            if token in outcomes:
                return cast(CMOutcome, token)
        return None

    def _done(secret, username, token) -> tuple[str | None, str | None, str | None, CMOutcome | None]:
        overall = "hit" if secret else _outcome()
        _CM_LAST_OUTCOME.value = overall
        return (secret, username, token, overall)

    if names is None:
        names = {}
        pair = cfg.security.credential_manager_pairs.get(provider) or {}
        for slot in ("id", "secret"):
            if pair.get(slot):
                names[slot] = list(pair[slot])
        single = cfg.security.credential_manager_names.get(provider) or []
        if single:
            names["single"] = list(single)

    ident = _resolve(list(names.get("id") or []))
    if ident:  # the secret target is read only when its id is there (one PowerShell call saved per miss)
        secret = _resolve(list(names.get("secret") or []))
        if secret:
            return _done(secret, ident, None)
    single_value = _resolve(list(names.get("single") or []))
    if single_value:
        if bool(meta["needs_username"]):
            secret, username = _parse_planet_env(single_value)
            return _done(secret, username, None)
        return _done(single_value, None, None)
    return _done(None, None, None)


def resolve_credential(provider: str, cfg) -> ResolvedCredential:
    """THE resolver, and the only one: the registered sources in Automatic order (environment, Docker
    secret, credential manager, encrypted store), or the ONE source a pin/lock allows.

    Automatic: the first source that holds the credential wins; a source that could not be checked is
    carried on `skipped` and the next source that holds it is used (with one warning per process).
    Nothing set and a source that could not be checked raises `CredentialSourceBlocked` — "unknown"
    is not "absent", and the caller must not treat it as one.

    Pinned / locked: only the one source is read; anything but `set` raises `CredentialSourceBlocked`,
    so a silent fallback to a lower source is impossible by construction.

    Raises SecretStoreDecryptError only when the encrypted store holds the credential and the active
    key cannot read it (that condition keeps its own type, whichever mode named the store)."""
    meta = _provider_meta(provider)
    try:
        found = credsources.resolve_sources(provider, meta, cfg)
    except credsources.CredentialSourceBlocked as exc:
        # The store's "could not look" is its unreadable key: keep the one carrier that names it, so
        # every consumer that already maps a store fault keeps that mapping unchanged.
        store_dark = (
            exc.source == credsources.STORE_ID and exc.token == credsources.TOKEN_PINNED_UNREADABLE
        ) or any(
            source == credsources.STORE_ID and detail == credsources.DETAIL_KEY_UNREADABLE
            for source, detail in exc.skipped
        )
        if store_dark:
            raise SecretStoreDecryptError("stored credential is unreadable") from exc
        raise
    if found.source == "none":
        return ResolvedCredential(origin="none")
    read = found.read
    return ResolvedCredential(
        origin=cast(CredentialSource, found.source),
        secret=read.secret,
        username=read.username,
        token=read.token,
        skipped=found.skipped,
    )


def resolve_provider_credential(provider: str, cfg) -> tuple[str | None, str | None]:
    """(secret, username) of the credential in use, by the ONE chain (legacy tuple form of resolve_credential).
    A blocked credential raises CredentialSourceBlocked; the caller maps it to its own vocabulary."""
    resolved = resolve_credential(provider, cfg)
    return (resolved.secret, resolved.username)


def _credential_manager_providers(cfg) -> list[str]:
    """Every provider the credential manager can answer for, dataset_source_s3 first (the shared S3
    credential a job needs first), then the rest by name: the config's pairs and names, plus any
    provider whose Credential Manager names the user edited in Settings (the overlay)."""
    names = set(cfg.security.credential_manager_pairs) | set(cfg.security.credential_manager_names)
    names |= {
        provider
        for provider, per_source in (getattr(cfg.security, "credential_names", None) or {}).items()
        if "credential_manager" in per_source
    }
    ordered = ["dataset_source_s3"] if "dataset_source_s3" in names else []
    ordered += sorted(name for name in names if name != "dataset_source_s3")
    return ordered


def warmup_credential_manager(cfg) -> None:
    """Resolve every configured credential-manager provider through the ONE chain a job uses
    (env -> Docker secret -> credential manager), dataset_source_s3 first, so a credential-manager hit lands
    under the exact cache key the job reads and no CredRead happens when a higher tier holds the credential.

    Best effort by construction: an unexpected failure for one provider never escapes (the app lifespan starts
    this in a background thread and startup must never fail because of it). Logs ONLY the outcome token per
    provider — never a secret or an id value.
    """
    for provider in _credential_manager_providers(cfg):
        _CM_LAST_OUTCOME.value = None
        try:
            resolve_credential(provider, cfg)
        except credsources.CredentialSourceBlocked as exc:
            # a pin/lock, or a source that could not be checked and nothing else set: the token only
            logger.warning("credential warm-up provider=%s outcome=blocked token=%s", provider, exc.token)
            continue
        except Exception:  # noqa: BLE001 — a warm-up fault must never escape into startup
            outcome = getattr(_CM_LAST_OUTCOME, "value", None) or "failed"
            logger.warning("credential warm-up provider=%s outcome=%s", provider, outcome)
            continue
        outcome = getattr(_CM_LAST_OUTCOME, "value", None)
        if outcome is None:
            # a higher tier (env / Docker secret) or the encrypted store already holds it: no CredRead ran
            logger.info("credential warm-up provider=%s outcome=skipped", provider)
        else:
            logger.info("credential warm-up provider=%s outcome=%s", provider, outcome)


def _store_presence(provider: str, cfg) -> tuple[bool, bool]:
    payload = _read_provider_ciphertext(provider, cfg)
    has_api = isinstance(payload.get("api_key"), str) and bool(payload.get("api_key"))
    has_username = isinstance(payload.get("username"), str) and bool(payload.get("username"))
    return (has_api, has_username)


def is_store_present(provider: str, cfg) -> bool:
    """The encrypted file store holds an entry for this provider (whether or not a higher tier wins)."""
    _provider_meta(provider)
    return _store_presence(provider, cfg)[0]


@dataclass(frozen=True)
class CredentialDescription:
    """One descriptor for one credential field: KIND / STATE-source / REASON.

    kind is the declared field kind (identifier | authenticator). source is which
    tier won under env > docker_secret > credential_manager > store precedence (or none).
    disabled_reason says why a configured field is dark (key_unreadable when the
    stored ciphertext cannot be decrypted with the active key). value carries the
    winning tier's value ONLY for kind == "identifier"; it is always None for an
    authenticator and is excluded from repr() so a traceback never shows it.
    """

    kind: CredentialKind
    source: CredentialSource
    disabled_reason: CredentialReason | None
    value: str | None = field(repr=False)
    username_configured: bool


def describe_credential(provider: str, cfg) -> CredentialDescription:
    """One pass over the SAME registry as resolve_credential; yields the descriptor.

    `source` is the source that HOLDS the credential under the mode in force (a user pin or a deployer
    lock narrows it to the one source named), or "none". A stored ciphertext the active key cannot read
    still counts as held — source "store" with disabled_reason="key_unreadable" — so a dark field stays
    diagnosable instead of turning into an opaque "none". SecretStoreWriteError is a server-level fault
    and propagates, exactly as from every other get_credential caller. The display read never
    materialises a stored authenticator; only an identifier is decrypted (it is shown anyway).
    """
    meta = _provider_meta(provider)
    kind = cast(CredentialKind, meta["kind"])
    needs_username = bool(meta["needs_username"])
    survey = credsources.survey_credential(provider, cfg)
    row = credsources.holding_row(survey)

    disabled_reason: CredentialReason | None = None
    if row is not None and row.state == "could_not_look" and row.detail == credsources.DETAIL_KEY_UNREADABLE:
        disabled_reason = "key_unreadable"
    winner: str | None = row.read.secret if (row is not None and kind == "identifier") else None

    return CredentialDescription(
        kind=kind,
        source=cast(CredentialSource, row.id if row is not None else "none"),
        disabled_reason=disabled_reason,
        value=winner,
        username_configured=(not needs_username)
        or bool(row is not None and (row.read.username or row.read.has_username)),
    )


def is_configured(provider: str, cfg) -> tuple[bool, bool]:
    """(configured, username_configured) by the same pass describe_credential makes, so the two can never
    disagree. A stored ciphertext that the active key cannot read counts as configured (it is there, and
    the descriptor names why it is dark); no secret is materialised (a stored authenticator is never
    decrypted, an identifier is read only to prove it is set)."""
    meta = _provider_meta(provider)
    needs_username = bool(meta["needs_username"])
    row = credsources.holding_row(credsources.survey_credential(provider, cfg))
    if row is None:
        return (False, not needs_username)
    return (True, (not needs_username) or bool(row.read.username or row.read.has_username))


def get_stored_username(provider: str, cfg) -> str | None:
    """The encrypted store's username / access key id for a pair credential — decrypting ONLY that half (the
    secret's ciphertext is never touched). None when absent. Raises SecretStoreDecryptError when unreadable."""
    _provider_meta(provider)
    token = _read_provider_ciphertext(provider, cfg).get("username")
    if not isinstance(token, str) or not token:
        return None
    try:
        return _fernet(cfg, create=False).decrypt(token.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise SecretStoreDecryptError("stored credential is unreadable") from exc


def delete_credential(
    provider: str,
    cfg,
    *,
    on_credential_change: Callable[[str], None] | None = None,
) -> bool:
    """Remove ONE provider's entry from the encrypted file store. True when an entry was removed, False when there
    was none. Only the registry-named file <secret_store_dir>/<provider>.enc.json is touched (an unknown provider is
    a KeyError before any path is formed); env / Docker secret / credential-manager tiers are never modified."""
    path = _provider_path(provider, cfg)
    try:
        path.unlink()
    except FileNotFoundError:
        return False
    except OSError as exc:
        raise SecretStoreWriteError("failed to delete credential") from exc
    logger.info("deleted the encrypted-store credential for provider=%s", provider)
    invalidate_credential_cache()
    if on_credential_change is not None:
        try:
            on_credential_change(provider)
        except Exception:  # noqa: BLE001
            logger.exception("credential change callback failed for provider=%s", provider)
    return True


def remove_credential(
    provider: str,
    cfg,
    *,
    on_credential_change: Callable[[str], None] | None = None,
) -> bool:
    """The "Remove credential" operation: drop this app's stored copy of one credential even while that
    copy is the source IN USE and even when it is the LAST source set, leaving the credential unset.

    It is the deliberate action the operator ruled in (typed confirmation in Settings): the caller has
    said "remove it", so it does not refuse on in-use. It never switches to another source, and it
    never touches env, a Docker secret or an OS credential store. One implementation with
    `delete_credential`: the only difference between the two actions is the confirmation and the
    in-use guard the Settings API applies before it calls this.
    """
    return delete_credential(provider, cfg, on_credential_change=on_credential_change)
