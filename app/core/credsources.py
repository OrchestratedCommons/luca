# SPDX-License-Identifier: Apache-2.0

"""app.core.credsources — the credential SOURCE registry and its plug-ins.

Idea source: original to LUC Analytics (the tiers were the `tiers` tuple inside
`secretstore._resolve_external`; this module is that tuple, one object per tier, plus the read states
the chain could not express).

One registry, one chain. Every credential source is a plug-in with its own availability, its own name
mapping and its own read, and `secretstore.resolve_credential` walks `ordered_sources()` — the value
path and the display path both go through this registry, so a new source is added by registering a
plug-in, not by editing the chain, the router and the UI.

A read answers ONE of four states, and the two middle ones are never merged:

    set            the source holds the credential
    not_set        the source was looked at and has nothing (or only half of a pair: detail "incomplete")
    could_not_look the source could not be asked (detail "timed_out" / "failed" / "key_unreadable");
                   this is NOT "not set" and is never cached
    unavailable    the source does not exist on this host (detail "no_powershell" / "no_secrets_dir")
                   or does not apply to this credential (detail "not_applicable")

`read()` is the VALUE path and may decrypt the encrypted store. `status()` is the DISPLAY path: it
never materialises a stored authenticator (only an identifier, which is shown anyway), so a Settings
listing cannot turn a read-only endpoint into a secret read.

The encrypted store is the only writable source, and `register_source` refuses any other writable
plug-in: external sources expose no write or delete method, so the app cannot change them by
construction, not by convention.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Literal, Protocol, cast

from app.credential_vocab import CredentialSource
from app.core import credmanager

logger = logging.getLogger(__name__)

SourceState = Literal["unavailable", "could_not_look", "not_set", "set"]
SourceMode = Literal["auto", "pinned", "locked"]
ResolutionState = Literal["ok", "warning", "blocked"]

# Stable detail tokens. Never free text, never a value.
DETAIL_NO_POWERSHELL = "no_powershell"
DETAIL_NO_SECRETS_DIR = "no_secrets_dir"
DETAIL_NOT_APPLICABLE = "not_applicable"
DETAIL_TIMED_OUT = "timed_out"
DETAIL_FAILED = "failed"
DETAIL_KEY_UNREADABLE = "key_unreadable"
DETAIL_INCOMPLETE = "incomplete"

# Stable refusal tokens (one per way a credential can be blocked). Never a value.
TOKEN_PINNED_NOT_SET = "pinned_source_not_set"
TOKEN_PINNED_INCOMPLETE = "pinned_source_incomplete"
TOKEN_PINNED_UNAVAILABLE = "pinned_source_unavailable"
TOKEN_PINNED_UNREADABLE = "pinned_source_unreadable"
TOKEN_PINNED_UNKNOWN = "pinned_source_unknown"
TOKEN_COULD_NOT_LOOK = "could_not_look"

STORE_ID = "store"


class CredentialResolutionError(Exception):
    """A credential did not resolve, for a reason that names the SOURCE and a stable token.

    Never carries a secret, a username or an exception body: a refusal is safe to log and safe to
    put on the wire.
    """


class CredentialSourceBlocked(CredentialResolutionError):
    """The credential is blocked: the mode allows exactly one source and that source is not `set`.

    `token` is one of the TOKEN_* strings; `source` is the source id (or the pin that is not
    registered). `skipped` names the higher sources that could not be looked at, in precedence order.
    """

    def __init__(
        self,
        provider: str,
        source: str | None,
        token: str,
        *,
        skipped: tuple[tuple[str, str | None], ...] = (),
    ) -> None:
        self.provider = provider
        self.source = source
        self.token = token
        self.skipped = tuple(skipped)
        super().__init__(f"credential {provider!r} is blocked ({token}, source={source!r})")

    def __reduce__(self):
        return (type(self), (self.provider, self.source, self.token), self.__dict__.copy())


@dataclass(frozen=True)
class SourceRead:
    """One source's answer for one credential. The value fields are excluded from repr()."""

    state: SourceState
    detail: str | None = None
    has_username: bool = False
    secret: str | None = field(default=None, repr=False)
    username: str | None = field(default=None, repr=False)
    token: str | None = field(default=None, repr=False)


class CredentialSourcePlugin(Protocol):
    """One credential source. `id` is also a `CredentialSource` wire literal."""

    id: CredentialSource
    label_key: str
    precedence: int  # Automatic order: lower is tried first
    writable: bool  # True ONLY for the encrypted store
    names_editable: bool  # whether Settings may override this source's lookup names

    def availability(self, cfg) -> tuple[bool, str | None]: ...

    def applies_to(self, provider: str, meta: dict[str, object]) -> bool: ...

    def names_default(self, provider: str, meta: dict[str, object], cfg) -> dict[str, list[str]]: ...

    def names(self, provider: str, meta: dict[str, object], cfg) -> list[str]: ...

    def validate_names(
        self, provider: str, meta: dict[str, object], names: dict[str, list[str]]
    ) -> str | None: ...

    def read(self, provider: str, meta: dict[str, object], cfg, *, fresh: bool = False) -> SourceRead: ...

    def status(self, provider: str, meta: dict[str, object], cfg) -> SourceRead: ...


class WritableSource(Protocol):
    """The encrypted store's extra operations. No other plug-in may implement these."""

    def present(self, provider: str, cfg) -> bool: ...

    def write(self, provider: str, secret: str, username: str | None, cfg) -> None: ...

    def delete(self, provider: str, cfg) -> bool: ...


# ── the registry ──────────────────────────────────────────────────────────────────────────────
SOURCES: dict[str, CredentialSourcePlugin] = {}


def register_source(plugin: CredentialSourcePlugin) -> None:
    """Register one source. A duplicate id, a duplicate precedence, an id outside the wire vocabulary
    or a writable plug-in that is not the encrypted store is refused: each of those would create a
    second way to answer the same question."""
    source_id = plugin.id
    if source_id in SOURCES:
        raise ValueError(f"duplicate credential source id {source_id!r}")
    if source_id not in cast(tuple[str, ...], CredentialSource.__args__):
        raise ValueError(f"credential source id {source_id!r} is not in the CredentialSource vocabulary")
    if plugin.writable and source_id != STORE_ID:
        raise ValueError(f"credential source {source_id!r} may not be writable: only {STORE_ID!r} is")
    for existing in SOURCES.values():
        if existing.precedence == plugin.precedence:
            raise ValueError(
                f"credential source {source_id!r} reuses precedence {plugin.precedence} "
                f"of {existing.id!r}"
            )
    SOURCES[source_id] = plugin


def ordered_sources() -> list[CredentialSourcePlugin]:
    """Every registered source, Automatic order (lowest precedence first)."""
    return sorted(SOURCES.values(), key=lambda plugin: plugin.precedence)


def get_source(source_id: str) -> CredentialSourcePlugin | None:
    return SOURCES.get(source_id)


def source_applies(source_id: str, provider: str, cfg) -> bool:
    """Whether one registered source can answer for one credential at all (the same rule the survey
    renders as "does not apply"): a named source with no name configured for the credential does not."""
    from app.core import secretstore  # lazy: secretstore imports this module

    plugin = SOURCES.get(source_id)
    if plugin is None:
        return False
    return _applies(plugin, provider, secretstore._provider_meta(provider), cfg)


# ── lookup names: the shipped/config defaults, the user's override, and validation ────────────
def _meta_names(meta: dict[str, object]) -> dict[str, list[str]]:
    """The names a credential's own registry entry declares (env variable names, and the same names
    as Docker secret file names)."""
    out: dict[str, list[str]] = {}
    pair = meta.get("pair_names")
    if isinstance(pair, tuple) and len(pair) >= 2:
        out["id"] = [str(pair[0])]
        out["secret"] = [str(pair[1])]
        if len(pair) > 2:
            out["token"] = [str(pair[2])]
    out["single"] = [str(meta["env_var"])]
    return out


def _overlay_names(provider: str, source_id: str, cfg) -> dict[str, list[str]] | None:
    """The user's override for (provider, source), from the runtime overlay (merged into the config at
    load). None when the user has not changed the names."""
    configured = getattr(cfg.security, "credential_names", None) or {}
    per_provider = configured.get(provider) or {}
    override = per_provider.get(source_id)
    if not override:
        return None
    return {str(slot): [str(name) for name in names] for slot, names in override.items()}


def _flat_names(names: dict[str, list[str]]) -> list[str]:
    """The display order the sources read in: the pair's id, its secret, its token, then the single."""
    out: list[str] = []
    for slot in ("id", "secret", "token", "single"):
        out.extend(names.get(slot) or [])
    return out


def _applies(plugin: CredentialSourcePlugin, provider: str, meta, cfg) -> bool:
    """Whether this source can answer for this credential at all: a named source with no name
    configured for the credential does not apply to it (shown as such, never silently skipped)."""
    if not plugin.applies_to(provider, meta):
        return False
    if plugin.names_editable and not plugin.names(provider, meta, cfg):
        return False
    return True


def _effective_names(plugin: CredentialSourcePlugin, provider: str, meta, cfg) -> dict[str, list[str]]:
    """The names this source actually reads: the user's override when the source allows editing and
    one exists, else the shipped/config default."""
    if plugin.names_editable:
        override = _overlay_names(provider, plugin.id, cfg)
        if override:
            return override
    return plugin.names_default(provider, meta, cfg)


def _validate_names(
    plugin: CredentialSourcePlugin, provider, meta, names: dict[str, list[str]], cfg
) -> str | None:
    """Shared shape checks, then the plug-in's own rule. Returns a stable token, or None when valid."""
    if not plugin.names_editable:
        return "not_editable"
    if not names:
        return "empty"
    default_slots = set(plugin.names_default(provider, meta, cfg)) | {"id", "secret", "token", "single"}
    for slot, values in names.items():
        if slot not in default_slots:
            return "unknown_slot"
        if not values:
            return "empty"
        if not all(isinstance(name, str) and name.strip() for name in values):
            return "invalid_name"
    # An override REPLACES the whole set, so it must name every slot the default names: a body that carried
    # only half of a pair would leave the other half pointing at nothing and read as "not set".
    missing = set(plugin.names_default(provider, meta, cfg)) - set(names)
    if missing:
        return "missing_slot"
    return plugin.validate_names(provider, meta, names)


# ── the four plug-ins, built from the tiers that already existed ───────────────────────────────
def _half_pair(meta: dict[str, object], get) -> bool:
    """A pair credential with exactly one of its two halves present (the single-name form was already
    tried and missed). Read directly so "half set" is not reported as "not set"."""
    pair = meta.get("pair_names")
    if not (isinstance(pair, tuple) and len(pair) >= 2):
        return False
    ident, secret = get(str(pair[0])), get(str(pair[1]))
    return bool(ident) != bool(secret)


def _read_from_names(meta: dict[str, object], get) -> SourceRead:
    """One name-getter's answer for one credential, in the four states."""
    from app.core import secretstore  # lazy: secretstore imports this module

    secret, username, token = secretstore._named_lookup(meta, get)
    if secret and (username or not bool(meta.get("pair_required"))):
        return SourceRead(
            "set", has_username=bool(username), secret=secret, username=username, token=token
        )
    if _half_pair(meta, get):
        return SourceRead("not_set", DETAIL_INCOMPLETE)
    return SourceRead("not_set")


class EnvSource:
    """Environment variables: the deployer's surface, read-only to the app, and never editable in
    Settings (an env name is a deployer decision, not a per-user preference)."""

    id: CredentialSource = "env"
    label_key = "settings.source.env"
    precedence = 100
    writable = False
    names_editable = False

    def availability(self, cfg) -> tuple[bool, str | None]:
        return (True, None)

    def applies_to(self, provider: str, meta: dict[str, object]) -> bool:
        return True

    def names_default(self, provider: str, meta: dict[str, object], cfg) -> dict[str, list[str]]:
        return _meta_names(meta)

    def names(self, provider: str, meta: dict[str, object], cfg) -> list[str]:
        return _flat_names(self.names_default(provider, meta, cfg))

    def validate_names(self, provider, meta, names) -> str | None:
        return None

    def read(self, provider: str, meta: dict[str, object], cfg, *, fresh: bool = False) -> SourceRead:
        from app.core import secretstore  # lazy: secretstore imports this module

        return _read_from_names(meta, secretstore._env_get)

    def status(self, provider: str, meta: dict[str, object], cfg) -> SourceRead:
        return self.read(provider, meta, cfg)


class DockerSecretSource:
    """Docker secret files (<docker_secrets_dir>/<name>): deployer-supplied, read-only, not editable."""

    id: CredentialSource = "docker_secret"
    label_key = "settings.source.docker_secret"
    precedence = 200
    writable = False
    names_editable = False

    def availability(self, cfg) -> tuple[bool, str | None]:
        from app.core import secretstore  # lazy: secretstore imports this module

        directory = secretstore._docker_secrets_dir(cfg)
        return (directory.is_dir(), None if directory.is_dir() else DETAIL_NO_SECRETS_DIR)

    def applies_to(self, provider: str, meta: dict[str, object]) -> bool:
        return True

    def names_default(self, provider: str, meta: dict[str, object], cfg) -> dict[str, list[str]]:
        return _meta_names(meta)

    def names(self, provider: str, meta: dict[str, object], cfg) -> list[str]:
        return _flat_names(self.names_default(provider, meta, cfg))

    def validate_names(self, provider, meta, names) -> str | None:
        return None

    def read(self, provider: str, meta: dict[str, object], cfg, *, fresh: bool = False) -> SourceRead:
        from app.core import secretstore  # lazy: secretstore imports this module

        available, detail = self.availability(cfg)
        if not available:
            return SourceRead("unavailable", detail)
        unreadable: list[bool] = []

        def _get(name: str) -> str | None:
            value, detail = secretstore._read_docker_secret_detail(cfg, name)
            if detail == DETAIL_FAILED:
                unreadable.append(True)
            return value

        read = _read_from_names(meta, _get)
        if read.state == "not_set" and unreadable:
            # a secret file that exists but cannot be read is "could not look", never "not set"
            return SourceRead("could_not_look", DETAIL_FAILED)
        return read

    def status(self, provider: str, meta: dict[str, object], cfg) -> SourceRead:
        return self.read(provider, meta, cfg)


class CredentialManagerSource:
    """The OS credential manager (Windows Credential Manager, native or through WSL interop).

    Availability is a host FACT (is there a PowerShell to ask?), so a host without one answers
    `unavailable/no_powershell` — never `not_set`. A read that could not RUN answers
    `could_not_look` and is never treated as a miss.
    """

    id: CredentialSource = "credential_manager"
    label_key = "settings.source.credential_manager"
    precedence = 300
    writable = False
    names_editable = True

    def availability(self, cfg) -> tuple[bool, str | None]:
        path = credmanager.resolve_powershell_path(cfg.security.powershell_path)
        import os  # local: only the availability check needs it

        available = bool(path) and os.path.exists(path)
        return (available, None if available else DETAIL_NO_POWERSHELL)

    def applies_to(self, provider: str, meta: dict[str, object]) -> bool:
        return True  # refined by names(): no names configured means "does not apply"

    def names_default(self, provider: str, meta: dict[str, object], cfg) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        pair = (cfg.security.credential_manager_pairs or {}).get(provider) or {}
        for slot in ("id", "secret"):
            names = pair.get(slot)
            if names:
                out[slot] = [str(name) for name in names]
        single = (cfg.security.credential_manager_names or {}).get(provider) or []
        if single:
            out["single"] = [str(name) for name in single]
        return out

    def names(self, provider: str, meta: dict[str, object], cfg) -> list[str]:
        return _flat_names(_effective_names(self, provider, meta, cfg))

    def validate_names(self, provider, meta, names) -> str | None:
        for values in names.values():
            for name in values:
                if not credmanager.is_valid_target_name(name):
                    return "invalid_name"
        return None

    def read(self, provider: str, meta: dict[str, object], cfg, *, fresh: bool = False) -> SourceRead:
        from app.core import secretstore  # lazy: secretstore imports this module

        available, detail = self.availability(cfg)
        if not available:
            return SourceRead("unavailable", detail)
        names = _effective_names(self, provider, meta, cfg)
        if not names:
            return SourceRead("unavailable", DETAIL_NOT_APPLICABLE)
        secret, username, token, outcome = secretstore._credential_manager_lookup(
            provider, meta, cfg, names=names, fresh=fresh
        )
        if outcome == "hit":
            return SourceRead("set", has_username=bool(username), secret=secret, username=username, token=token)
        if outcome in (DETAIL_TIMED_OUT, DETAIL_FAILED):
            return SourceRead("could_not_look", outcome)
        # A half pair is not distinguishable here: the manager read stops at the first target that
        # answers, so "the id target answered and the secret target did not" would need a second read.
        # It is reported as not_set, which is the truthful answer to "does this source hold it"""
        return SourceRead("not_set")

    def status(self, provider: str, meta: dict[str, object], cfg) -> SourceRead:
        return self.read(provider, meta, cfg)


class StoreSource:
    """The encrypted store the app writes: the ONLY writable source, and the only one whose value
    lives on this disk (so a decrypt failure is a named could-not-look, not a miss)."""

    id: CredentialSource = STORE_ID
    label_key = "settings.source.store"
    precedence = 900
    writable = True
    names_editable = False

    def availability(self, cfg) -> tuple[bool, str | None]:
        return (True, None)

    def applies_to(self, provider: str, meta: dict[str, object]) -> bool:
        return True

    def names_default(self, provider: str, meta: dict[str, object], cfg) -> dict[str, list[str]]:
        return {}  # keyed by provider, so there is no name to look up

    def names(self, provider: str, meta: dict[str, object], cfg) -> list[str]:
        return []

    def validate_names(self, provider, meta, names) -> str | None:
        return None

    def present(self, provider: str, cfg) -> bool:
        from app.core import secretstore  # lazy: secretstore imports this module

        return secretstore.is_store_present(provider, cfg)

    def read(self, provider: str, meta: dict[str, object], cfg, *, fresh: bool = False) -> SourceRead:
        from app.core import secretstore  # lazy: secretstore imports this module
        from app.core.secretstore_files import SecretStoreDecryptError

        has_api, has_username = secretstore._store_presence(provider, cfg)
        if not has_api:
            return SourceRead("not_set")
        if bool(meta.get("pair_required")) and not has_username:
            return SourceRead("not_set", DETAIL_INCOMPLETE)
        try:
            secret, username = secretstore.get_credential(provider, cfg)
        except SecretStoreDecryptError:
            return SourceRead("could_not_look", DETAIL_KEY_UNREADABLE)
        if not secret:
            return SourceRead("not_set")
        return SourceRead("set", has_username=bool(username), secret=secret, username=username)

    def status(self, provider: str, meta: dict[str, object], cfg) -> SourceRead:
        """The display read. An authenticator's stored plaintext is NEVER materialised; an identifier
        is decrypted (it is shown anyway) so an unreadable store reads as key_unreadable, not as set."""
        from app.core import secretstore  # lazy: secretstore imports this module
        from app.core.secretstore_files import SecretStoreDecryptError

        has_api, has_username = secretstore._store_presence(provider, cfg)
        if not has_api:
            return SourceRead("not_set")
        if bool(meta.get("pair_required")) and not has_username:
            return SourceRead("not_set", DETAIL_INCOMPLETE, has_username=has_username)
        if meta.get("kind") == "identifier":
            try:
                value, _username = secretstore.get_credential(provider, cfg)
            except SecretStoreDecryptError:
                return SourceRead("could_not_look", DETAIL_KEY_UNREADABLE, has_username=has_username)
            return SourceRead("set", has_username=has_username, secret=value)
        return SourceRead("set", has_username=has_username)

    def write(self, provider: str, secret: str, username: str | None, cfg) -> None:
        from app.core import secretstore  # lazy: secretstore imports this module

        secretstore.store_credential(provider, secret, username, cfg)

    def delete(self, provider: str, cfg) -> bool:
        from app.core import secretstore  # lazy: secretstore imports this module

        return secretstore.delete_credential(provider, cfg)


register_source(EnvSource())
register_source(DockerSecretSource())
register_source(CredentialManagerSource())
register_source(StoreSource())


# ── the mode: deployer lock > user pin > Automatic ────────────────────────────────────────────
@dataclass(frozen=True)
class SourcePlan:
    """Which sources the VALUE path may read for one credential."""

    mode: SourceMode
    pinned_source: str | None
    locked_source: str | None  # a source id, or "auto" for a lock to the Automatic order
    effective_source: str | None  # the one source the mode allows; None means Automatic

    @property
    def automatic(self) -> bool:
        return self.effective_source is None


def source_plan(provider: str, cfg) -> SourcePlan:
    """deployer lock > user pin > Automatic, for one credential.

    The lock is config.yaml (the app never writes it) and it overrides the pin; the pin is the
    runtime overlay, so a change takes effect at the next load without a restart.
    """
    lock = (getattr(cfg.security, "credential_source_lock", None) or {})
    locked = lock.get(provider, lock.get("*"))
    pin = (getattr(cfg.security, "credential_source_pins", None) or {}).get(provider)
    if locked is not None:
        if locked == "auto":
            return SourcePlan("locked", pin, "auto", None)
        return SourcePlan("locked", pin, locked, locked)
    if pin:
        return SourcePlan("pinned", pin, None, pin)
    return SourcePlan("auto", None, None, None)


def _blocked_token(read: SourceRead) -> str:
    """The refusal token for a source the mode allowed but that is not `set`."""
    if read.state == "unavailable":
        return TOKEN_PINNED_UNAVAILABLE
    if read.state == "could_not_look":
        return TOKEN_PINNED_UNREADABLE
    if read.detail == DETAIL_INCOMPLETE:
        return TOKEN_PINNED_INCOMPLETE
    return TOKEN_PINNED_NOT_SET


# ── one pass over the registry: the value path ───────────────────────────────────────────────
@dataclass(frozen=True)
class SourceResolution:
    """What the value path found: the source in use (or "none"), the read that won, and the higher
    sources that could not be looked at (a warning, never a silent fall-through)."""

    source: str  # a source id, or "none"
    read: SourceRead
    skipped: tuple[tuple[str, str | None], ...] = ()


_WARNED_SKIPPED: set[tuple[str, str, str | None]] = set()


def _warn_skipped_once(provider: str, skipped: tuple[tuple[str, str | None], ...], used: str) -> None:
    for source_id, detail in skipped:
        key = (provider, source_id, detail)
        if key in _WARNED_SKIPPED:
            continue
        _WARNED_SKIPPED.add(key)
        logger.warning(
            "credential source could not be checked provider=%s source=%s detail=%s using=%s",
            provider,
            source_id,
            detail,
            used,
        )


def resolve_sources(provider: str, meta: dict[str, object], cfg) -> SourceResolution:
    """Walk the registry for one credential under the mode, and answer the source in use.

    Automatic: the first `set` source wins; `not_set` and `unavailable` are walked past; a
    `could_not_look` is carried in `skipped` and the walk continues (the next source that is set is
    used, with a warning). When nothing is set and a source could not be looked at, the answer is
    BLOCKED — "unknown" is not "absent".

    Pinned / locked: only the one source is read. Anything but `set` raises
    `CredentialSourceBlocked`; no other source is tried, so a silent fallback is impossible.
    """
    plan = source_plan(provider, cfg)
    if plan.effective_source is not None:
        plugin = get_source(plan.effective_source)
        if plugin is None:
            raise CredentialSourceBlocked(provider, plan.effective_source, TOKEN_PINNED_UNKNOWN)
        # The pinned source is read even when it does not apply to this credential: the truthful answer is
        # then "it holds nothing" (or "it is not available here"), which is a refusal, not a skip.
        read = plugin.read(provider, meta, cfg)
        if read.state == "set":
            return SourceResolution(plugin.id, read)
        raise CredentialSourceBlocked(
            provider, plugin.id, _blocked_token(read)
        )

    skipped: list[tuple[str, str | None]] = []
    for plugin in ordered_sources():
        if not _applies(plugin, provider, meta, cfg):
            continue
        read = plugin.read(provider, meta, cfg)
        if read.state == "set":
            if skipped:
                _warn_skipped_once(provider, tuple(skipped), plugin.id)
            return SourceResolution(plugin.id, read, tuple(skipped))
        if read.state == "could_not_look":
            skipped.append((plugin.id, read.detail))
    if skipped:
        raise CredentialSourceBlocked(provider, skipped[0][0], TOKEN_COULD_NOT_LOOK, skipped=tuple(skipped))
    return SourceResolution("none", SourceRead("not_set"))


# ── one pass over the registry: the display path ─────────────────────────────────────────────
@dataclass(frozen=True)
class SourceRow:
    """One source's row in the Settings table. Carries the read (values repr-excluded) and the three
    per-row decisions the UI needs; it never carries a name that is a value."""

    id: str
    label_key: str
    writable: bool
    state: SourceState
    detail: str | None
    names: tuple[str, ...]
    applies: bool
    in_use: bool
    can_use: bool
    can_delete: bool
    read: SourceRead = field(default_factory=lambda: SourceRead("not_set"), repr=False)


@dataclass(frozen=True)
class SourceSurvey:
    """Every applicable source for one credential, the mode, and the resolution the resolver would
    reach. This is the ONE description the Settings table renders."""

    provider: str
    mode: SourceMode
    pinned_source: str | None
    locked_source: str | None
    target_source: str | None  # the ONE source the mode allows; None means Automatic
    effective_source: str  # the source that resolves, or "none"
    resolution: ResolutionState
    resolution_token: str | None
    skipped: tuple[tuple[str, str | None], ...]
    rows: tuple[SourceRow, ...]

    def row(self, source_id: str) -> SourceRow | None:
        return next((row for row in self.rows if row.id == source_id), None)


def survey_credential(provider: str, cfg) -> SourceSurvey:
    """Read EVERY source for display (never a stored authenticator's plaintext) and decide the
    resolution the value path would reach. The rows are in precedence order and include a source
    that does not apply, so the list of possible sources stays complete and honest."""
    from app.core import secretstore  # lazy: secretstore imports this module

    meta = secretstore._provider_meta(provider)
    plan = source_plan(provider, cfg)
    rows: list[SourceRow] = []
    for plugin in ordered_sources():
        applies = _applies(plugin, provider, meta, cfg)
        if not applies:
            read = SourceRead("unavailable", DETAIL_NOT_APPLICABLE)
        else:
            available, detail = plugin.availability(cfg)
            read = plugin.status(provider, meta, cfg) if available else SourceRead("unavailable", detail)
        rows.append(
            SourceRow(
                id=plugin.id,
                label_key=plugin.label_key,
                writable=plugin.writable,
                state=read.state,
                detail=read.detail,
                names=tuple(plugin.names(provider, meta, cfg)),
                applies=applies,
                in_use=False,
                can_use=False,
                can_delete=False,
                read=read,
            )
        )

    skipped: list[tuple[str, str | None]] = []
    effective = "none"
    token: str | None = None
    resolution: ResolutionState = "ok"
    if plan.effective_source is not None:
        target = next((row for row in rows if row.id == plan.effective_source), None)
        if target is None:
            resolution, token = "blocked", TOKEN_PINNED_UNKNOWN
        elif target.state == "set":
            effective = target.id
        else:
            resolution, token = "blocked", _blocked_token(target.read)
    else:
        for row in rows:
            if not row.applies:
                continue
            if row.state == "set":
                effective = row.id
                break
            if row.state == "could_not_look":
                skipped.append((row.id, row.detail))
        if effective == "none" and skipped:
            resolution, token = "blocked", TOKEN_COULD_NOT_LOOK
        elif skipped:
            resolution = "warning"

    out: list[SourceRow] = []
    for row in rows:
        in_use = resolution != "blocked" and row.id == effective
        present = row.writable and row.state in ("set", "could_not_look")
        out.append(
            SourceRow(
                id=row.id,
                label_key=row.label_key,
                writable=row.writable,
                state=row.state,
                detail=row.detail,
                names=row.names,
                applies=row.applies,
                in_use=in_use,
                can_use=(
                    row.applies and row.state == "set" and not in_use and plan.mode != "locked"
                ),
                can_delete=bool(present and not in_use),
                read=row.read,
            )
        )
    return SourceSurvey(
        provider=provider,
        mode=plan.mode,
        pinned_source=plan.pinned_source,
        locked_source=plan.locked_source,
        target_source=plan.effective_source,
        effective_source=effective,
        resolution=resolution,
        resolution_token=token,
        skipped=tuple(skipped),
        rows=tuple(out),
    )


def holding_row(survey: SourceSurvey) -> SourceRow | None:
    """The row that HOLDS the credential under the mode in force: the first `set` source in precedence
    order, or a stored ciphertext the active key cannot read (held, but dark). None when no source holds
    it. `describe_credential` and `is_configured` both read this, so they cannot disagree."""
    if survey.target_source is not None:
        row = survey.row(survey.target_source)
        candidates: tuple[SourceRow, ...] = (row,) if row is not None else ()
    else:
        candidates = tuple(row for row in survey.rows if row.applies)
    for row in candidates:
        if row.state == "set":
            return row
        if row.state == "could_not_look" and row.detail == DETAIL_KEY_UNREADABLE:
            return row
    return None


# ── names: the interface R2 (Settings) calls ─────────────────────────────────────────────────
def credential_names(provider: str, source_id: str, cfg) -> dict[str, list[str]]:
    """The names the source actually reads for this credential (the user's override or the default)."""
    from app.core import secretstore  # lazy: secretstore imports this module

    plugin = SOURCES[source_id]
    return _effective_names(plugin, provider, secretstore._provider_meta(provider), cfg)


def credential_names_default(provider: str, source_id: str, cfg) -> dict[str, list[str]]:
    """The shipped/config names — what "Reset to default" restores."""
    from app.core import secretstore  # lazy: secretstore imports this module

    plugin = SOURCES[source_id]
    return plugin.names_default(provider, secretstore._provider_meta(provider), cfg)


def credential_names_editable(source_id: str) -> bool:
    plugin = SOURCES.get(source_id)
    return bool(plugin and plugin.names_editable)


def name_slot_shape(provider: str) -> list[str]:
    """The slots a user fills for this credential when its source ships NO default: a pair credential needs its
    id and secret, a single-value one a single name (the same shape the shipped defaults use). The
    names are the user's and the shipped default is optional, so an empty slot set must still be offered."""
    from app.core import secretstore  # lazy: secretstore imports this module

    pair = secretstore._provider_meta(provider).get("pair_names")
    if isinstance(pair, tuple) and len(pair) >= 2:
        return ["id", "secret"]
    return ["single"]


def validate_credential_names(
    provider: str, source_id: str, names: dict[str, list[str]], cfg
) -> str | None:
    """Validate a user-typed name set for one source. Returns a stable token, or None when valid.
    Changing a name never writes to the external store: it only changes which entry the app reads."""
    from app.core import secretstore  # lazy: secretstore imports this module

    plugin = SOURCES.get(source_id)
    if plugin is None:
        return "unknown_source"
    return _validate_names(plugin, provider, secretstore._provider_meta(provider), names, cfg)
