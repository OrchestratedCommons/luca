# SPDX-License-Identifier: Apache-2.0
"""Settings routes for credential cards: per-provider save, status and origin, the master key, the S3 credential
check and the upstream manifest read.

The per-source table, the user's source choice, the lookup names and the two delete operations live in the sibling
`settings_credential_sources` module; this one owns the card-facing surface.
"""

import logging
import re
from typing import cast

from fastapi import APIRouter, Depends, HTTPException
from starlette.concurrency import run_in_threadpool

from app.api import schemas
from app.api.deps import get_config
from app.api.routers.settings_credential_sources import (
    credential_status,
    on_provider_credential_change as _on_provider_credential_change,
)
from app.api.routers.settings_sources import _dataset_cfg_keys
from app.config import AppConfig
from app.core import awscheck, secretstore, upstream
from app.core.secretstore import SecretStoreWriteError

router = APIRouter()

logger = logging.getLogger(__name__)

# The shape of an identifier credential (cdse instance id); mirrored by web/src/components/Settings.tsx
IDENTIFIER_SHAPE = re.compile(r"^[A-Za-z0-9-]{8,64}$")


@router.get("/providers", response_model=schemas.ProviderStatusList)
def list_providers(cfg: AppConfig = Depends(get_config)) -> schemas.ProviderStatusList:
    providers: list[schemas.ProviderStatus] = []
    for provider, meta in secretstore.PROVIDER_FIELDS.items():
        if meta.get("category") != "basemap":
            continue
        try:
            d = secretstore.describe_credential(provider, cfg)
        except SecretStoreWriteError:
            # A server-level store fault on ONE provider (e.g. an
            # unreadable master key) must degrade that provider to a
            # configured-but-dark descriptor the UI can render, never abort the
            # whole listing. The fault is only reachable from the store branch
            # (env / credential_manager never decrypt), so a stored ciphertext
            # exists and configured stays true; disabled_reason names why the
            # field is dark. describe_credential's own propagation contract is
            # unchanged — the degradation is the endpoint's business.
            logger.warning("credential unreadable for provider=%s; degrading", provider)
            d = secretstore.CredentialDescription(
                kind=cast(secretstore.CredentialKind, meta["kind"]),
                source="store",
                disabled_reason="key_unreadable",
                value=None,
                username_configured=True,
            )
        if d.kind == "identifier":
            credential: schemas.CredentialFieldDescriptor = schemas.IdentifierFieldDescriptor(
                kind="identifier",
                source=d.source,
                disabled_reason=d.disabled_reason,
                value=d.value,
            )
        else:
            credential = schemas.AuthenticatorFieldDescriptor(
                kind="authenticator",
                source=d.source,
                disabled_reason=d.disabled_reason,
            )
        providers.append(
            schemas.ProviderStatus(
                provider=provider,
                needs_username=bool(meta["needs_username"]),
                configured=d.source != "none",
                username_configured=d.username_configured,
                credential=credential,
                stored_username=_stored_username(provider, meta, cfg),
            )
        )
    return schemas.ProviderStatusList(providers=providers)


def _stored_username(provider: str, meta: dict[str, object], cfg: AppConfig) -> str | None:
    """The encrypted store's username half for a username provider (the Planet card pre-fills it), or
    None. Only that half is decrypted (get_stored_username never touches the key); a store fault yields None."""
    if not bool(meta["needs_username"]):
        return None
    try:
        return secretstore.get_stored_username(provider, cfg)
    except (secretstore.SecretStoreDecryptError, SecretStoreWriteError):
        return None


@router.put("/providers/{provider}", response_model=schemas.StoreCredentialResult)
def put_provider_credential(
    provider: str,
    body: schemas.StoreCredentialRequest,
    cfg: AppConfig = Depends(get_config),
) -> schemas.StoreCredentialResult:
    meta = secretstore.PROVIDER_FIELDS.get(provider)
    if meta is None or meta.get("category") != "basemap":
        raise HTTPException(status_code=404, detail="unknown provider")

    api_key = (body.api_key or "").strip()
    username = (body.username or "").strip() or None

    if not api_key:
        raise HTTPException(status_code=422, detail="api_key is required")
    # An IDENTIFIER credential (cdse's instance id) is validated as a SHAPE, not treated as a
    # secret: letters, digits and hyphens, 8-64 characters. The detail is static (the refused value is never
    # echoed). Authenticators (planet, google) carry secrets of any shape and are not touched by this rule.
    if meta.get("kind") == "identifier" and not IDENTIFIER_SHAPE.fullmatch(api_key):
        raise HTTPException(
            status_code=422,
            detail="identifier must be 8-64 characters of letters, digits or hyphens",
        )
    if bool(meta["needs_username"]) and not username:
        raise HTTPException(status_code=422, detail="username is required for this provider")

    try:
        secretstore.store_credential(
            provider,
            api_key,
            username,
            cfg,
            on_credential_change=_on_provider_credential_change,
        )
    except SecretStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist credential") from exc

    return schemas.StoreCredentialResult(provider=provider, configured=True, message=None)


@router.put("/credentials/s3", response_model=schemas.CredentialStatusItem)
def put_s3_credential(body: schemas.S3CredentialSaveRequest, cfg: AppConfig = Depends(get_config)) -> schemas.CredentialStatusItem:
    """The AWS card's Save: write the ONE shared S3 credential (both halves) to the encrypted store, the
    same write an S3 source Save makes. Answers the credential's status (origin, store presence, stored access key
    id), never the secret; a refusal echoes neither field."""
    typed = _typed_pair(body.username, body.secret)
    if typed is None:
        raise HTTPException(status_code=422, detail="username and secret are required")
    username, secret = typed
    try:
        secretstore.store_credential("dataset_source_s3", secret, username, cfg)
    except SecretStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist credential") from exc
    return credential_status("dataset_source_s3", cfg)


def _resolved_provider_credential(provider: str, cfg: AppConfig) -> tuple[str | None, str | None]:
    """The credential IN USE for one basemap provider, resolved by the ONE resolver
    ``secretstore.resolve_provider_credential`` (env > credential manager > store) under the
    same ref ``_probed_credential_origin`` describes: cdse through the ref named by
    ``cdse_credential_ref``, google and planet through their own provider name. (The tile
    proxy's ``_google_api_key`` calls the same resolver; the deprecated yaml key is warned
    about and ignored there, never resolved, so there is no fourth source to describe.)"""
    return secretstore.resolve_provider_credential(_probed_credential_ref(provider, cfg), cfg)


def _probed_credential_ref(provider: str, cfg: AppConfig) -> str:
    """The ONE store ref both the value resolver and the origin descriptor use for a provider:
    cdse -> ``cfg.maps.cdse_credential_ref``, falling back to the literal ``cdse``
    when the setting is empty (the tile proxy's default); everything else -> its own name.
    One function so the two callers can never disagree on the record."""
    if provider == "cdse":
        return (cfg.maps.cdse_credential_ref or "").strip() or "cdse"
    return provider


def _probed_credential_origin(provider: str, cfg: AppConfig) -> str:
    """The origin of the SAME record ``_resolved_provider_credential`` reads.

    cdse resolves the ref named by ``cfg.maps.cdse_credential_ref``, which need
    not be the literal ``cdse``; a descriptor taken for the provider name would then report
    a different record than the value that was probed. (google/planet resolve under their
    own provider name, so their descriptor is already the right one.)
    """
    # describe_credential and resolve_provider_credential apply the same env > credential
    # manager > store order to the same ref, so the source named here is the record probed.
    return secretstore.describe_credential(_probed_credential_ref(provider, cfg), cfg).source


@router.post("/providers/{provider}/probe", response_model=schemas.ProviderProbeResult)
async def probe_provider_credential(
    provider: str,
    body: schemas.ProviderProbeRequest | None = None,
    cfg: AppConfig = Depends(get_config),
) -> schemas.ProviderProbeResult:
    """Probe a basemap provider credential: does it work, and if not WHICH class of failure occurred.

    Without a body: the stored/resolved credential. With a body: the values typed into the
    Settings card, probed exactly as typed and NEVER persisted (neither the credential nor
    anything else). Every leg goes through the tile proxy's own helpers — this endpoint must
    not assemble its own upstream URL. The response carries stable tokens only (no message,
    no exception text), so an upstream error that echoes a credential cannot reach the body.
    Refusals are static strings for the same reason.
    """
    meta = secretstore.PROVIDER_FIELDS.get(provider)
    if meta is None or meta.get("category") != "basemap":
        raise HTTPException(status_code=404, detail="unknown provider")

    from app.api.routers import basemap

    if body is not None:
        api_key = (body.api_key or "").strip()
        username = (body.username or "").strip() or None
        # A HALF planet pair is refused with a fixed string naming the rule, echoing
        # neither field (a typed pair is never silently completed or dropped).
        if bool(meta["needs_username"]) and bool(api_key) != bool(username):
            raise HTTPException(status_code=422, detail="api_key and username must be provided together")
        credential_origin: str = "form" if api_key else "none"
    else:
        try:
            # store reads + decrypt / credential-manager subprocesses run in the threadpool, off the loop
            credential_origin = await run_in_threadpool(_probed_credential_origin, provider, cfg)
            api_key, username = await run_in_threadpool(_resolved_provider_credential, provider, cfg)
        except secretstore.CredentialSourceBlocked as exc:
            # The source the mode allows has no value (or could not be checked and nothing else is set).
            # The refusal token is the whole answer: no other source is tried, and the response carries
            # the token, never a value or exception text.
            return schemas.ProviderProbeResult(
                provider=provider,
                outcome="misconfigured",
                detail_code=exc.token,
                credential_origin="none",
            )
        except (SecretStoreWriteError, secretstore.SecretStoreDecryptError, KeyError):
            # A server-level store fault (or an unregistered cdse ref) is a configuration
            # fault, never a statement about the credential the user typed.
            return schemas.ProviderProbeResult(
                provider=provider,
                outcome="misconfigured",
                detail_code="misconfigured",
                credential_origin="none",
            )
        api_key = (api_key or "").strip()
        username = (username or "").strip() or None
        # A stored HALF pair (a planet key without its username, or the reverse) is a
        # configuration fault: probing it would answer `unauthorized` for a credential the
        # upstream never judged. Same rule as the typed body's 422, on the stored path.
        if bool(meta["needs_username"]) and bool(api_key) != bool(username):
            return schemas.ProviderProbeResult(
                provider=provider,
                outcome="misconfigured",
                detail_code="misconfigured",
                credential_origin=credential_origin,
            )

    if not api_key:
        return schemas.ProviderProbeResult(
            provider=provider,
            outcome="not_configured",
            detail_code="not_configured",
            credential_origin=credential_origin,
        )

    outcome = await basemap.probe_basemap_credential(provider, cfg, api_key=api_key, username=username)
    return schemas.ProviderProbeResult(
        provider=provider,
        outcome=outcome,
        detail_code=outcome,
        credential_origin=credential_origin,
    )

def _typed_pair(username: str | None, secret: str | None) -> tuple[str, str] | None:
    """A typed key pair, both halves or neither (a half pair is refused by name, echoing neither field)."""
    u, s = (username or "").strip() or None, (secret or "").strip() or None
    if bool(u) != bool(s):
        raise HTTPException(status_code=422, detail="username and secret must be provided together")
    return (u, s) if u and s else None


# ── Check credentials (STS, free) and the WRI manifest read ($, one GET) ─────────────────────
@router.post("/credentials/s3/check", response_model=schemas.S3CredentialCheckResult)
def check_s3_credential(
    body: schemas.S3CredentialCheckRequest | None = None,
    cfg: AppConfig = Depends(get_config),
) -> schemas.S3CredentialCheckResult:
    """The credential check, independent of any bucket: STS GetCallerIdentity with the typed pair
    (never persisted) or the ONE shared S3 credential the chain resolves. Answers the principal and the account's
    last four digits; nothing is stored, nothing is logged but the outcome token."""
    typed = _typed_pair(body.username, body.secret) if body is not None else None
    token: str | None = None
    if typed is not None:
        origin, (username, secret) = "form", typed
    else:
        try:
            resolved = secretstore.resolve_credential("dataset_source_s3", cfg)
        except secretstore.SecretStoreDecryptError:
            return schemas.S3CredentialCheckResult(valid=False, outcome="decrypt_failed", credential_origin="store")
        except secretstore.CredentialSourceBlocked as exc:
            # A blocked credential is a credential problem, and the token says WHICH one (a pin to a source that
            # has no value, one that cannot be checked, ...). The token is a stable string, never a value.
            logger.info("s3 credential check blocked token=%s", exc.token)
            return schemas.S3CredentialCheckResult(
                valid=False, outcome=exc.token, detail_code=exc.token, credential_origin="none"
            )
        if resolved.origin == "none" or not resolved.username or not resolved.secret:
            return schemas.S3CredentialCheckResult(valid=False, outcome="no_credential", credential_origin="none")
        origin, username, secret, token = resolved.origin, resolved.username, resolved.secret, resolved.token
    result = awscheck.check_credentials(cfg, username=username, secret=secret, token=token)
    hint = f"{username[:4]}…{username[-4:]}" if len(username) >= 8 else None
    return schemas.S3CredentialCheckResult(**result, access_key_hint=hint, credential_origin=origin)


def _manifest_entries(cfg: AppConfig, snapshot: dict | None) -> list[schemas.UpstreamEntryItem]:
    out = []
    for cfg_key in _dataset_cfg_keys():
        name = upstream.entry_name(cfg, cfg_key)
        if not name:
            continue
        entry = upstream.find_entry(snapshot, name) or {}
        out.append(schemas.UpstreamEntryItem(cfg_key=cfg_key, entry_name=name, location=entry.get("location"), updatetime=entry.get("updatetime")))
    return out


@router.post("/upstream/manifest", response_model=schemas.UpstreamReadResult)
def read_upstream_manifest(body: schemas.UpstreamReadRequest, cfg: AppConfig = Depends(get_config)) -> schemas.UpstreamReadResult:
    """Read the WRI manifest: ONE billed GET of `datasets.upstream.manifest_uri` (requester-pays, so
    the press must acknowledge it). Returns every dataset's entry location (the S3 prefill) and records the read —
    or its named failure — for the card status lines. Nothing else is written."""
    if not body.acknowledge_requester_pays:
        raise HTTPException(status_code=422, detail="requester_pays_not_acknowledged")
    typed = _typed_pair(body.username, body.secret)
    uri = cfg.datasets.upstream.manifest_uri
    try:
        snapshot = upstream.read_manifest(cfg, form_credential=typed)
    except upstream.UpstreamReadFailed as exc:  # every failure, incl. an undecryptable stored credential, by name
        return schemas.UpstreamReadResult(ok=False, manifest_uri=uri, cause=exc.cause, aws_error_code=exc.aws_error_code)
    return schemas.UpstreamReadResult(
        ok=True, manifest_uri=uri, read_at=snapshot.get("read_at"), version=snapshot.get("version"),
        entries=_manifest_entries(cfg, snapshot),
    )
