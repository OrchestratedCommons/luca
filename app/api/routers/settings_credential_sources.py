# SPDX-License-Identifier: Apache-2.0
"""Settings routes for the credential SOURCES: every source's state, the user's pin, the editable lookup names,
and the two delete operations with their guards.

Idea source: original to LUC Analytics (the HTTP half of
the credential source design). This module adds no second chain and no second vocabulary: `credsources.survey_credential` is
the one description of a credential's sources (the value path, the descriptor and this page all read it), and this
module maps it onto the wire, writes the user's choices into the runtime overlay, and applies the guards. The
card saves, probes and the S3 check stay in the sibling `settings_credentials` module.
"""

import logging
import threading
from typing import Literal, cast

from fastapi import APIRouter, Depends, HTTPException

from app.api import schemas
from app.api.deps import get_config
from app.api.routers.settings_memory import write_overlay_section
from app.config import AppConfig
from app.core import credsources, masterkey_os, secretstore
from app.core.secretstore import SecretStoreWriteError
from app.credential_vocab import CredentialSource

router = APIRouter()

logger = logging.getLogger(__name__)


def on_provider_credential_change(provider: str) -> None:
    """The one post-write hook every credential change runs (the tile proxy caches Google's auth)."""
    if provider != "google":
        return
    from app.api.routers import basemap

    basemap.reset_google_auth_cache()

# ── every credential's sources + the master key; the user's source choice and lookup names ─────
# The ONE description of a credential's sources is `credsources.survey_credential`: the value path
# (`resolve_credential`), the descriptor (`describe_credential`) and this page all read the same registry, so the
# table cannot disagree with what a job would use. This module adds no second chain and no second vocabulary: it
# maps the survey onto the wire, writes the user's choices into the runtime overlay, and applies the guards.
_NAME_SLOT_ORDER = ("id", "secret", "token", "single")

# One lock per credential, so two clicks cannot interleave a fresh "is it in use?" read with another's delete.
_CREDENTIAL_LOCKS: dict[str, threading.Lock] = {}
_CREDENTIAL_LOCKS_GUARD = threading.Lock()


def _credential_lock(credential: str) -> threading.Lock:
    with _CREDENTIAL_LOCKS_GUARD:
        lock = _CREDENTIAL_LOCKS.get(credential)
        if lock is None:
            lock = _CREDENTIAL_LOCKS[credential] = threading.Lock()
        return lock


def _name_slots(credential: str, source_id: str, cfg: AppConfig) -> list[schemas.CredentialNameSlot]:
    """The lookup names of one source for one credential: what it reads now, the shipped defaults and whether
    Settings may change them. Names only."""
    effective = credsources.credential_names(credential, source_id, cfg)
    defaults = credsources.credential_names_default(credential, source_id, cfg)
    editable = credsources.credential_names_editable(source_id)
    slots = [slot for slot in _NAME_SLOT_ORDER if slot in effective or slot in defaults]
    if not slots and editable:
        # The names are the user's and a shipped default is OPTIONAL. A source that ships none (Planet
        # has no Credential Manager default) still offers the empty slots, so the user can name the entry.
        slots = credsources.name_slot_shape(credential)
    return [
        schemas.CredentialNameSlot(
            slot=slot,
            names=list(effective.get(slot) or []),
            defaults=list(defaults.get(slot) or []),
            editable=editable,
        )
        for slot in slots
    ]


def _source_row(credential: str, row, cfg: AppConfig) -> schemas.CredentialSourceRow:
    return schemas.CredentialSourceRow(
        id=cast(CredentialSource, row.id),
        label_key=row.label_key,
        writable=row.writable,
        applies=row.applies,
        state=row.state,
        detail=row.detail,
        names=list(row.names),
        name_slots=_name_slots(credential, row.id, cfg),
        in_use=row.in_use,
        can_use=row.can_use,
        can_delete=row.can_delete,
    )


def credential_status(credential: str, cfg: AppConfig) -> schemas.CredentialStatusItem:
    """One credential's sources, mode and resolution. Every source is read for DISPLAY (a stored
    authenticator's plaintext is never materialised), and the value path is not walked twice: the survey decides
    the same resolution `resolve_credential` would reach, so the page can never show a different winner."""
    meta = secretstore.PROVIDER_FIELDS[credential]
    store_present = secretstore.is_store_present(credential, cfg)
    try:
        survey = credsources.survey_credential(credential, cfg)
    except SecretStoreWriteError:
        # A server-level store fault (an unreadable master key) degrades THIS credential's row, never the whole
        # listing. The store holds the ciphertext but cannot be read: the row says so by token, and the plan
        # (config + overlay only) still says which mode is in force.
        plan = credsources.source_plan(credential, cfg)
        logger.warning("credential sources unreadable for credential=%s; degrading", credential)
        return schemas.CredentialStatusItem(
            credential=credential,
            category=str(meta["category"]),
            mode=plan.mode,
            pinned_source=plan.pinned_source,
            locked_source=plan.locked_source,
            effective_source="store" if store_present else "none",
            resolution="blocked" if store_present else "ok",
            resolution_token=credsources.DETAIL_KEY_UNREADABLE if store_present else None,
            origin="store" if store_present else "none",
            store_present=store_present,
            store_shadowed=False,
        )

    stored_identifier: str | None = None
    if store_present and credential == "dataset_source_s3":
        try:
            stored_identifier = secretstore.get_stored_username(credential, cfg)
        except (secretstore.SecretStoreDecryptError, SecretStoreWriteError):
            stored_identifier = None
    # The deprecated `origin` keeps its old meaning (the source that HOLDS the credential), so an existing
    # client reads what it always read; `effective_source`/`resolution` carry the new, precise answer.
    held = credsources.holding_row(survey)
    origin = held.id if held is not None else "none"
    return schemas.CredentialStatusItem(
        credential=credential,
        category=str(meta["category"]),  # validated against the schema's Literal
        mode=survey.mode,
        pinned_source=survey.pinned_source,
        locked_source=survey.locked_source,
        effective_source=cast(CredentialSource, survey.effective_source),
        resolution=survey.resolution,
        resolution_token=survey.resolution_token,
        skipped=[
            schemas.CredentialSkippedSource(source=cast(CredentialSource, source), detail=detail)
            for source, detail in survey.skipped
        ],
        sources=[_source_row(credential, row, cfg) for row in survey.rows],
        origin=cast(CredentialSource, origin),
        store_present=store_present,
        store_shadowed=store_present and origin != "store",
        stored_identifier=stored_identifier,
    )


def _status_update(credential: str, cfg: AppConfig) -> schemas.CredentialStatusUpdate:
    """A change's answer. `store_copy_deletable` is the OFFER after a switch (design 6): the app holds a copy it
    is no longer using, and nothing has been deleted — the user decides."""
    item = credential_status(credential, cfg)
    store_row = next((row for row in item.sources if row.id == credsources.STORE_ID), None)
    return schemas.CredentialStatusUpdate(
        **item.model_dump(), store_copy_deletable=bool(store_row is not None and store_row.can_delete)
    )


def listed_credentials() -> list[str]:
    return [name for name, meta in secretstore.PROVIDER_FIELDS.items() if meta.get("settings_listed", True)]


def _known_credential(credential: str) -> None:
    if credential not in listed_credentials():
        raise HTTPException(status_code=404, detail="unknown credential")


@router.get("/credentials", response_model=schemas.CredentialStatusList)
def list_credentials(cfg: AppConfig = Depends(get_config)) -> schemas.CredentialStatusList:
    """Per credential: every registered source with its state, the source in use, the mode (deployer lock >
    user pin > Automatic) and the resolution, the editable lookup names with their defaults, and whether this
    host has an OS credential store at all. Never a secret value."""
    mk = secretstore.describe_master_key(cfg)
    return schemas.CredentialStatusList(
        master_key=schemas.MasterKeyStatusItem(
            origin=mk.origin,
            path=mk.path,
            beside_data=mk.beside_data,
            os_store_available=masterkey_os.os_store_available(cfg),
            os_store_detail=cast(
                "Literal['no_powershell', 'disabled_by_env'] | None", masterkey_os.os_store_detail(cfg)
            ),
        ),
        credentials=[credential_status(name, cfg) for name in listed_credentials()],
    )


def _write_pin(cfg: AppConfig, credential: str, source: str | None) -> AppConfig:
    """Persist the user's source choice in the runtime overlay (never in a secret store) and return the config
    the next request will load. None clears the pin, which returns the credential to Automatic."""

    def update(security_section: dict) -> dict:
        pins = dict(security_section.get("credential_source_pins") or {})
        if source is None:
            pins.pop(credential, None)
        else:
            pins[credential] = source
        if pins:
            security_section["credential_source_pins"] = pins
        else:
            security_section.pop("credential_source_pins", None)
        return security_section

    return write_overlay_section(cfg, "security", update)


def _pin_refusal_token(read) -> str:
    """The refusal token for a source that cannot be pinned: you cannot pin into a broken state."""
    if read.state == "unavailable":
        return "source_unavailable"
    if read.state == "could_not_look":
        return "source_unreadable"
    return "source_not_set"


@router.put("/credentials/{credential}/source", response_model=schemas.CredentialStatusUpdate)
def put_credential_source(
    credential: str,
    body: schemas.CredentialSourceUpdate,
    cfg: AppConfig = Depends(get_config),
) -> schemas.CredentialStatusUpdate:
    """Choose this credential's source: pin ONE source, or go back to the Automatic order.

    Refused (409) while the deployer's lock applies — the lock is config.yaml, which the app never writes, and it
    beats the user's choice. Pinning also needs the source to apply to this credential, to exist on this host and
    to hold the credential NOW (a fresh read, cache bypassed): pinning into a broken state would hide the very
    problem the page exists to show.
    """
    _known_credential(credential)
    plan = credsources.source_plan(credential, cfg)
    # A lock to a source refuses every change; a lock to "auto" still lets the user CLEAR a pin (the result is
    # the same Automatic order the deployer locked), but refuses a pin.
    if plan.locked_source is not None and not (plan.locked_source == "auto" and body.mode == "auto"):
        raise HTTPException(status_code=409, detail="locked")

    if body.mode == "auto":
        return _status_update(credential, _write_pin(cfg, credential, None))

    if body.source is None:
        raise HTTPException(status_code=422, detail="source_required")
    plugin = credsources.get_source(body.source)
    if plugin is None:
        raise HTTPException(status_code=422, detail="unknown_source")
    if not credsources.source_applies(body.source, credential, cfg):
        raise HTTPException(status_code=409, detail="not_applicable")
    available, _detail = plugin.availability(cfg)
    if not available:
        raise HTTPException(status_code=409, detail="source_unavailable")
    meta = secretstore.PROVIDER_FIELDS[credential]
    read = plugin.read(credential, meta, cfg, fresh=True)
    if read.state != "set":
        raise HTTPException(status_code=409, detail=_pin_refusal_token(read))

    return _status_update(credential, _write_pin(cfg, credential, body.source))


def _refuse_names_change(cfg: AppConfig, credential: str, source: str) -> None:
    """The shared guards of both name routes: a known credential, a registered source whose names Settings may
    edit, and no deployer lock (a lock owns the source choice, so it owns the names too)."""
    _known_credential(credential)
    if credsources.get_source(source) is None:
        raise HTTPException(status_code=404, detail="unknown source")
    if not credsources.credential_names_editable(source):
        raise HTTPException(status_code=409, detail="not_editable")
    if credsources.source_plan(credential, cfg).mode == "locked":
        raise HTTPException(status_code=409, detail="locked")


def _write_names(cfg: AppConfig, credential: str, source: str, names: dict[str, list[str]] | None) -> AppConfig:
    """Persist (or clear) the user's lookup names for one source in the runtime overlay. The external store is
    never written: this changes which entry the app READS, nothing else."""

    def update(names_section: dict) -> dict:
        per_provider = dict(names_section.get(credential) or {})
        if names is None:
            per_provider.pop(source, None)
        else:
            per_provider[source] = {
                str(slot): [str(name).strip() for name in values] for slot, values in names.items()
            }
        if per_provider:
            names_section[credential] = per_provider
        else:
            names_section.pop(credential, None)
        return names_section

    return write_overlay_section(cfg, "security", lambda section: _names_section(section, update))


def _names_section(security_section: dict, update) -> dict:
    """Apply a `credential_names` change inside the `security` section, leaving the pins untouched."""
    names_section = update(dict(security_section.get("credential_names") or {}))
    if names_section:
        security_section["credential_names"] = names_section
    else:
        security_section.pop("credential_names", None)
    return security_section


@router.put("/credentials/{credential}/names/{source}", response_model=schemas.CredentialStatusUpdate)
def put_credential_names(
    credential: str,
    source: str,
    body: schemas.CredentialNamesUpdate,
    cfg: AppConfig = Depends(get_config),
) -> schemas.CredentialStatusUpdate:
    """Set the lookup names a named source reads for this credential (the whole set, keyed by slot).

    Validated by the SOURCE'S OWN rule — the same one its reader uses — so what Settings accepts is exactly what
    the resolver will ask for. Refused 422 with the plug-in's token (`invalid_name`, `empty`, `unknown_slot`,
    `missing_slot`) and nothing is written; env and Docker secret names are refused as `not_editable` (they are
    the deployer's surface), and a locked credential refuses both name routes.
    """
    _refuse_names_change(cfg, credential, source)
    token = credsources.validate_credential_names(credential, source, body.names, cfg)
    if token is not None:
        raise HTTPException(status_code=409 if token == "not_editable" else 422, detail=token)
    return _status_update(credential, _write_names(cfg, credential, source, body.names))


@router.delete("/credentials/{credential}/names/{source}", response_model=schemas.CredentialStatusUpdate)
def delete_credential_names(
    credential: str,
    source: str,
    cfg: AppConfig = Depends(get_config),
) -> schemas.CredentialStatusUpdate:
    """Reset this credential's lookup names for one source to the shipped/config defaults (the overlay entry is
    removed; the default was never gone)."""
    _refuse_names_change(cfg, credential, source)
    return _status_update(credential, _write_names(cfg, credential, source, None))


def _store_in_use_refusal(credential: str, cfg: AppConfig) -> str | None:
    """None when the encrypted store's copy is NOT the source in use (deleting it is safe), else the refusal
    token. Every read here is FRESH (cache bypassed): the decision must be about the truth at delete time.

    `in_use` — the store is what the credential resolves from (Automatic with no higher source set, or a pin /
    lock naming the store). `cannot_confirm_other_source` — the source that would take over could not be checked,
    so deleting could leave the credential unset."""
    meta = secretstore.PROVIDER_FIELDS[credential]
    plan = credsources.source_plan(credential, cfg)
    if plan.effective_source is not None:
        if plan.effective_source == credsources.STORE_ID:
            return "in_use"
        plugin = credsources.get_source(plan.effective_source)
        if plugin is None:
            return None  # a pin to a source this build no longer registers: the store is not what is in use
        read = plugin.read(credential, meta, cfg, fresh=True)
        return "cannot_confirm_other_source" if read.state == "could_not_look" else None

    unconfirmed = False
    for plugin in credsources.ordered_sources():
        if plugin.id == credsources.STORE_ID:
            break
        if not credsources.source_applies(plugin.id, credential, cfg):
            continue
        read = plugin.read(credential, meta, cfg, fresh=True)
        if read.state == "set":
            return None  # a higher source holds it now, so the stored copy is not in use
        if read.state == "could_not_look":
            unconfirmed = True
    return "cannot_confirm_other_source" if unconfirmed else "in_use"


@router.delete("/credentials/{credential}", response_model=schemas.CredentialStatusItem)
def delete_credential(credential: str, cfg: AppConfig = Depends(get_config)) -> schemas.CredentialStatusItem:
    """Delete the encrypted store's copy of ONE credential — refused while that copy is the source in use, or
    while the source that would take over cannot be checked. Env, Docker secrets and the credential manager are
    never touched: the response names the source in use afterwards. To remove the copy even when it is in use
    and the last one set, use "Remove credential" (`POST .../remove`)."""
    _known_credential(credential)
    if not secretstore.is_store_present(credential, cfg):
        raise HTTPException(status_code=404, detail="no stored credential")
    with _credential_lock(credential):
        refusal = _store_in_use_refusal(credential, cfg)
        if refusal is not None:
            raise HTTPException(status_code=409, detail=refusal)
        try:
            removed = secretstore.delete_credential(
                credential, cfg, on_credential_change=on_provider_credential_change
            )
        except SecretStoreWriteError as exc:
            raise HTTPException(status_code=500, detail="failed to delete credential") from exc
    if not removed:
        raise HTTPException(status_code=404, detail="no stored credential")
    return credential_status(credential, cfg)


@router.post("/credentials/{credential}/remove", response_model=schemas.CredentialRemoveResult)
def remove_credential(
    credential: str,
    body: schemas.CredentialRemoveRequest,
    cfg: AppConfig = Depends(get_config),
) -> schemas.CredentialRemoveResult:
    """"Remove credential": drop this app's stored copy even while it is the source in use and the LAST one set,
    leaving the credential unset.

    It is a SEPARATE operation from "Delete stored copy" because it is the one that can leave a credential with
    no value anywhere: it requires the typed confirmation to name the credential exactly, and its answer states
    what resolves the credential now (`effective_source` "none" + `resolution` "ok" means unset). It never
    switches to another source and never touches env, a Docker secret or an OS credential store.
    """
    _known_credential(credential)
    if body.confirm.strip() != credential:
        # Static detail: the refused confirmation is never echoed.
        raise HTTPException(status_code=422, detail="confirm_mismatch")
    if not secretstore.is_store_present(credential, cfg):
        raise HTTPException(status_code=404, detail="no stored credential")
    with _credential_lock(credential):
        try:
            removed = secretstore.remove_credential(
                credential, cfg, on_credential_change=on_provider_credential_change
            )
        except SecretStoreWriteError as exc:
            raise HTTPException(status_code=500, detail="failed to delete credential") from exc
    if not removed:
        raise HTTPException(status_code=404, detail="no stored credential")
    item = credential_status(credential, cfg)
    return schemas.CredentialRemoveResult(**item.model_dump(), removed=True, store_copy_deletable=False)
