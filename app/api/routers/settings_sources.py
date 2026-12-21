# SPDX-License-Identifier: Apache-2.0

"""Dataset-source settings routes: list the effective sources, change a source's location, and probe
whether a source is readable.
"""

import logging
from typing import cast

from fastapi import APIRouter, Depends, HTTPException
from pydantic import ValidationError

from app.api import schemas
from app.api.deps import get_config
from app.config import AppConfig, resolved_storage_options
from app.core import (
    awscheck,
    hostpath,
    s3meter,
    secretstore,
    source_download,
    sourceconfig,
    upstream,
    versions,
)
from app.core.secretstore import SecretStoreWriteError
from app.core.sourceconfig import SourceStoreWriteError
from app.results.vintage import edition_date_of

router = APIRouter()

logger = logging.getLogger(__name__)


def _dataset_cfg_keys() -> list[str]:
    """The six core datasets, then the four optional emissions-factor ones (`datasets.dataset_keys` is the carrier)."""
    from app.core import datasets

    return list(datasets.dataset_keys(ef=True))


def _group_for(cfg_key: str) -> str | None:
    from app.core import datasets

    return "emissions" if cfg_key not in datasets.dataset_keys() else None


def _configured_cfg_keys(cfg: AppConfig) -> list[str]:
    """The keys that have a source (the bulk update routes act on these only)."""
    return [k for k in _dataset_cfg_keys() if sourceconfig.is_configured(cfg, k)]


def _upstream_fields(cfg: AppConfig, cfg_key: str, source: sourceconfig.EffectiveSource, snapshot: dict | None,
                     selected: dict | None = None) -> dict:
    """The region, the manifest prefill and the currency for one card, from the stored snapshot only (building
    the list issues no request). A local card reading a registry version decides currency on THAT version."""
    name = upstream.entry_name(cfg, cfg_key)
    entry = upstream.find_entry(snapshot, name) if snapshot and snapshot.get("read_at") else None
    out: dict = {
        "region": sourceconfig.region_for(cfg, cfg_key, resolved_storage_options(cfg.datasets)),
        "manifest_entry_name": name,
        "manifest_location": entry.get("location") if entry else None,
        "manifest_read_at": snapshot.get("read_at") if entry and snapshot else None,
        "published_location": upstream.published_location(cfg, cfg_key),
        "upstream": None,
    }
    # One currency oracle: the run vintage records the same decision (versions.currency_for).
    decided = versions.currency_for(cfg, cfg_key, source, selected, snapshot)
    if decided is not None:
        out["upstream"] = schemas.UpstreamStatus(**decided)
    return out


def _version_item(cfg: AppConfig, row: dict) -> schemas.DatasetVersionItem:
    return schemas.DatasetVersionItem(**versions.public(cfg, row))


def _version_fields(cfg: AppConfig, cfg_key: str, source: sourceconfig.EffectiveSource | None) -> tuple[dict, dict | None]:
    """The selected version, the retained versions, the Latest (remote S3) location and the cadence recommendation.
    The registry is read-only here except for backfilling completed downloads that predate it."""
    try:
        rows = versions.list_versions(cfg, cfg_key)
        selected = versions.selected_version(cfg, cfg_key, source) if source is not None else None
        latest = versions.latest_remote_location(cfg, cfg_key)
    except Exception as exc:  # noqa: BLE001 - a card still renders its source when the registry cannot be read
        logger.warning("version registry unreadable cfg_key=%s exc_type=%s", cfg_key, type(exc).__name__)
        rows, selected, latest = [], None, None
    return {
        "selected_version": _version_item(cfg, selected) if selected else None,
        "versions": [_version_item(cfg, r) for r in rows],
        "latest_remote_location": latest,
        "cadence": versions.cadence_for(cfg, cfg_key),
        "recommended_sourcing": versions.recommended_sourcing(cfg, cfg_key),
    }, selected


def _unconfigured_item(cfg: AppConfig, cfg_key: str, snapshot: dict | None) -> schemas.SourceConfigItem:
    """A key with no source carries every card field that needs none (versions, cadence, the Recommended sourcing,
    the Latest location and, when an entry name is configured, the manifest prefill and the currency from the SAME
    oracle). The source-dependent fields stay empty."""
    fields: dict = {}
    name = upstream.entry_name(cfg, cfg_key)
    if name:
        entry = upstream.find_entry(snapshot, name) if snapshot and snapshot.get("read_at") else None
        # no source = no location to compare: no snapshot is passed, so the oracle's rule 1 yields "not_checked"
        decided = upstream.decide_currency(kind="s3", location="", entry_name=name, copy=None, snapshot=None)
        fields = {
            "manifest_entry_name": name,
            "manifest_location": entry.get("location") if entry else None,
            "manifest_read_at": snapshot.get("read_at") if entry and snapshot else None,
            "upstream": schemas.UpstreamStatus(**decided),
        }
    version_fields, _selected = _version_fields(cfg, cfg_key, None)
    return schemas.SourceConfigItem(cfg_key=cfg_key, configured=False, group=_group_for(cfg_key),
                                    published_location=upstream.published_location(cfg, cfg_key),
                                    **fields, **version_fields)


def _source_item(cfg: AppConfig, cfg_key: str, snapshot: dict | None = None) -> schemas.SourceConfigItem:
    if snapshot is None:
        snapshot = upstream.load_snapshot(cfg)
    if not sourceconfig.is_configured(cfg, cfg_key):
        return _unconfigured_item(cfg, cfg_key, snapshot)
    source = sourceconfig.effective_source(cfg, cfg_key)
    if (source.source_kind == "local" and not (snapshot and snapshot.get("read_at"))
            and sourceconfig.wri_default_applies(cfg, cfg_key)):
        # A new install reads the main datasets from WRI online before the first manifest read: no location is
        # resolved yet, so the card carries the default origin and currency, and the first analysis fills the path.
        # After a read the snapshot decides: a missing entry stays local, so the card never hides a real
        # DatasetsMissing behind a working WRI claim.
        source = sourceconfig.EffectiveSource(cfg_key=cfg_key, source_kind="s3", location="",
                                             location_origin="default", requester_pays=True)
    provider = sourceconfig.source_provider_for_kind(source.source_kind)
    if provider is None:
        credential_configured, username_configured = (False, False)
        stored_username: str | None = None
    else:
        described = secretstore.describe_credential(provider, cfg)
        credential_configured, username_configured = (described.source != "none", described.username_configured)
        # The access key ID (an identifier) rides the item so the page can show it unmasked. Only the STORED id,
        # and only while the store is the tier in use (an env / Docker-secret / credential-manager id was never
        # typed on this page); only the id half is decrypted, the secret is never read here.
        stored_username = secretstore.get_stored_username(provider, cfg) if described.source == "store" else None

    version_fields, selected = _version_fields(cfg, cfg_key, source)
    local_copy = None
    if source.source_kind == "local":
        summary = source_download.local_copy_summary(cfg, cfg_key)
        # the summary describes THIS location (a source re-pointed elsewhere by hand is not "the copy")
        if summary and summary.get("destination") and str(summary["destination"]) == source.location:
            local_copy = schemas.LocalCopySummary(**summary)
        elif selected is not None and selected["origin"] in ("downloaded", "adopted"):
            # an earlier retained version, or an adopted folder, is the copy this card reads
            local_copy = schemas.LocalCopySummary(
                destination=selected.get("local_path"),
                source_uri=selected.get("upstream_location") or selected.get("provenance_note"),
                downloaded_at=selected.get("copied_at"),
                bytes_total=int(selected.get("size") or 0),
                files_total=int(selected.get("files") or 0),
            )
    return schemas.SourceConfigItem(
        cfg_key=cfg_key,
        group=_group_for(cfg_key),
        source_kind=source.source_kind,
        location=source.location,
        location_origin=source.location_origin,
        requester_pays=source.requester_pays,
        credential_origin=sourceconfig.credential_origin_for_source(cfg, cfg_key, source=source),
        credential_configured=credential_configured,
        username_configured=username_configured,
        username=(stored_username or None),
        local_copy=local_copy,
        edition_date=edition_date_of(selected.get("updatetime") if selected else None, source.location),
        **_upstream_fields(cfg, cfg_key, source, snapshot, selected),
        **version_fields,
    )


@router.get("/sources", response_model=schemas.SourceConfigList, response_model_exclude_none=True)
def list_sources(cfg: AppConfig = Depends(get_config)) -> schemas.SourceConfigList:
    snapshot = upstream.load_snapshot(cfg)
    return schemas.SourceConfigList(sources=[_source_item(cfg, cfg_key, snapshot) for cfg_key in _dataset_cfg_keys()])


def _typed_location(cfg: AppConfig, source_kind: str, raw: str) -> str:
    """A local folder typed as a Windows drive path reads through its mount; an unmounted drive is refused by
    name. Remote locations are taken as typed."""
    location = (raw or "").strip()
    if source_kind != "local":
        return location
    try:
        folder = hostpath.posix_folder(location, hostpath.mount_root(cfg))
    except hostpath.DriveNotMounted as exc:
        raise HTTPException(status_code=422, detail=exc.code) from exc
    # On a server bound to a network address, a typed folder must lie under a download or browse root, the same
    # rule the adopt and select-folder paths apply (one refusal code, never an existence answer).
    if folder:
        try:
            versions.confine_when_networked(cfg, folder)
        except versions.VersionRefused as exc:
            raise HTTPException(status_code=422, detail=exc.code) from exc
    return folder


@router.put(
    "/sources/{cfg_key}",
    response_model=schemas.SourceConfigResult,
    response_model_exclude_none=True,
)
def put_source(
    cfg_key: str,
    body: schemas.SourceConfigRequest,
    cfg: AppConfig = Depends(get_config),
) -> schemas.SourceConfigResult:
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")

    location = _typed_location(cfg, body.source_kind, body.location)
    if not location:
        raise HTTPException(status_code=422, detail="location is required")

    source_payload: dict[str, object] = {
        "source_kind": body.source_kind,
        "location": location,
    }
    if body.requester_pays is not None:
        source_payload["requester_pays"] = body.requester_pays

    try:
        parsed_source = sourceconfig.parse_source_config(source_payload)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    username = (body.username or "").strip() or None
    secret = (body.secret or "").strip() or None
    provider = sourceconfig.source_provider_for_kind(parsed_source.source_kind)

    if provider is None and (username or secret):
        raise HTTPException(status_code=422, detail="credentials are not accepted for local sources")
    if provider is not None and bool(secret) != bool(username):
        raise HTTPException(status_code=422, detail="username and secret must be provided together")

    try:
        sourceconfig.persist_source(cfg, cfg_key, parsed_source)
    except SourceStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist source configuration") from exc

    if provider is not None and username and secret:
        try:
            secretstore.store_credential(provider, secret, username, cfg)
        except SecretStoreWriteError as exc:
            raise HTTPException(status_code=500, detail="failed to persist credential") from exc

    return schemas.SourceConfigResult(source=_source_item(cfg, cfg_key))


@router.post(
    "/sources/{cfg_key}/probe",
    response_model=schemas.SourceProbeResult,
    response_model_exclude_none=True,
)
def probe_source(
    cfg_key: str,
    body: schemas.SourceProbeRequest | None = None,
    cfg: AppConfig = Depends(get_config),
) -> schemas.SourceProbeResult:
    """Probe a source: does it open, and if not, WHICH check failed.

    Without a body: the CURRENTLY PERSISTED source. With a body ("Test connection" is separate from
    "Save source"): the FORM's values, opened exactly as typed with exactly the typed credential, and
    NOTHING is persisted, neither the source nor the credential. Goes through ``open_zarr_call_args``
    and must not assemble its own URI or storage options. The response carries stable tokens only, with
    no free text and no exception text, so a driver error that echoes a key can never reach the body;
    the refusals below are static strings for the same reason.
    """
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")

    import xarray as xr

    from app.core import datasets

    form_credential: tuple[str, str] | None = None
    if body is None:
        if not sourceconfig.is_configured(cfg, cfg_key):
            raise HTTPException(status_code=422, detail="source_not_configured")
        source = sourceconfig.effective_source(cfg, cfg_key)
    else:
        location = _typed_location(cfg, body.source_kind, body.location)
        if not location:
            raise HTTPException(status_code=422, detail="location is required")
        source_payload: dict[str, object] = {"source_kind": body.source_kind, "location": location}
        if body.requester_pays is not None:
            source_payload["requester_pays"] = body.requester_pays
        try:
            parsed_source = sourceconfig.parse_source_config(source_payload)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors()) from exc
        username = (body.username or "").strip() or None
        secret = (body.secret or "").strip() or None
        provider = sourceconfig.source_provider_for_kind(parsed_source.source_kind)
        if provider is None and (username or secret):
            raise HTTPException(status_code=422, detail="credentials are not accepted for local sources")
        if provider is not None and bool(secret) != bool(username):
            raise HTTPException(status_code=422, detail="username and secret must be provided together")
        source = sourceconfig.form_source(cfg_key, parsed_source)
        if username and secret:
            form_credential = (username, secret)

    if source.source_kind == "https":
        # Refuse https exactly as the save/read path already does (see sourceconfig).
        raise HTTPException(
            status_code=400,
            detail="HTTPS dataset sources are not supported yet",
        )

    credential_origin: str = "none"
    if source.source_kind == "s3":
        credential_origin = "form" if form_credential else sourceconfig.credential_origin_for_source(cfg, cfg_key, source=source)

    ds_key = datasets.dataset_keys(ef=True)[cfg_key]

    # What the probe echoes: the URI, the region, whether requester-pays was sent, the AWS error code
    # verbatim, the bucket's own region. Filled by the leg below; never the credential.
    echo: dict[str, object] = {"probed_uri": source.location}
    if source.source_kind == "s3":
        # what the location request CARRIED, filled by the location leg; None while no request has been made
        echo["request_payer_sent"] = None
        echo["region"] = sourceconfig.region_for(cfg, cfg_key, resolved_storage_options(cfg.datasets))

    def _location_leg(storage_options: dict) -> str | None:
        # ONE ListObjectsV2 of the store root, BEFORE the zarr open: its AWS error code names the cause
        # (credential / location / region / permission / requester-pays), which the zarr reader would blur
        echo["region"] = (storage_options.get("client_kwargs") or {}).get("region_name")
        try:
            loc = awscheck.check_location(source.location, storage_options)
        except Exception as exc:  # noqa: BLE001 - classified, never rendered; raised before any request was sent
            # The probe is the user's own way to check a rotated key, so a credential error from THIS leg
            # (the one that runs first) must drop the cached credential-manager read too.
            secretstore.invalidate_credential_cache_on_auth_error(exc)
            loc = awscheck.location_failure(exc, requester_pays=False)
            logger.warning("probe location classified cfg_key=%s outcome=%s code=%s exc_type=%s", cfg_key, loc["outcome"], loc["aws_error_code"], type(exc).__name__)
        # the echo reports what the list request actually carried (check_location reads it from the request kwargs);
        # no request made (the filesystem could not be built) -> None, never a claim
        echo.update(aws_error_code=loc["aws_error_code"], bucket_region=loc["bucket_region"], request_payer_sent=loc.get("request_payer_sent"))
        if not loc["ok"]:
            echo["detail_code"] = loc["detail_code"]
            return str(loc["outcome"])
        if loc["bucket_region"] and echo["region"] and loc["bucket_region"] != echo["region"]:
            echo["detail_code"] = "region_mismatch"
            return "region_mismatch"
        return None

    def _open_leg() -> str:
        # the leg runs in its own thread: the meter is opened here (a probe belongs to no list)
        with s3meter.non_list_read(cfg, "probe", cfg_key):
            return _open_leg_unmetered()

    def _open_leg_unmetered() -> str:
        # One bounded leg carries BOTH phases so the lazily-opened xarray handle and its
        # blocking first-touch share the same deadline (a blackholed endpoint can hang
        # either at open or at the nonempty assertion). The two phases' failures are classified
        # separately: open failures via classify_probe_outcome, assertion failures via
        # classify_assertion_probe_outcome.
        try:
            if form_credential is not None:
                # the typed credential, nothing read from the secret store, nothing written anywhere
                open_uri = source.location
                kwargs = {"consolidated": False, "storage_options": sourceconfig.explicit_s3_storage_options(cfg, source, *form_credential)}
            else:
                open_uri, kwargs, _origin, _src = sourceconfig.open_zarr_call_args(cfg, cfg_key, source=source)
            if source.source_kind == "s3":
                refused = _location_leg(s3meter.metered_open_kwargs({"storage_options": kwargs.get("storage_options") or {}})["storage_options"])
                if refused is not None:
                    return refused
            ds = xr.open_zarr(open_uri, **s3meter.metered_open_kwargs(kwargs))
        except secretstore.SecretStoreDecryptError:
            return "gate1_decrypt_failed"
        except secretstore.CredentialSourceBlocked as exc:
            # The ONE source the mode allows has no value (or could not be checked and nothing else is
            # set). The token is the whole answer; the probe names it as detail_code and never retries
            # another source on its own.
            echo["detail_code"] = exc.token
            return "gate1_no_credential"
        except Exception as exc:  # noqa: BLE001
            # The probe opens the source with the SAME cached credential-manager key as the reads, so an
            # AWS credential error here drops that cache and the next attempt re-reads (the open leg runs
            # only when the location leg passed, so both legs carry the call).
            secretstore.invalidate_credential_cache_on_auth_error(exc)
            result = sourceconfig.classify_probe_outcome(
                exc, source, credential_origin=credential_origin
            )
            # Log ONLY stable tokens + the exception TYPE name — never its rendered message,
            # which can carry a credential (logs and responses never carry exception text).
            logger.warning(
                "probe classified cfg_key=%s outcome=%s exc_type=%s",
                cfg_key,
                result,
                type(exc).__name__,
            )
            return result
        try:
            datasets._assert_nonempty_source(ds, ds_key, open_uri)
        except Exception as exc:  # noqa: BLE001
            result = sourceconfig.classify_assertion_probe_outcome(
                exc, source, credential_origin=credential_origin
            )
            logger.warning(
                "probe assertion classified cfg_key=%s outcome=%s exc_type=%s",
                cfg_key,
                result,
                type(exc).__name__,
            )
            return result
        return "ok"

    timeout_s = cfg.security.probe_timeout_s
    try:
        # Every probe leg has an explicit, CONFIGURABLE deadline; a hang is a classified
        # outcome (timed_out), never an unbounded wait and never silence.
        outcome = sourceconfig.run_probe_leg(_open_leg, timeout_s=max(timeout_s, 0.05))
    except sourceconfig.ProbeTimedOut:
        outcome = "timed_out"
        logger.warning(
            "probe timed out cfg_key=%s bound=%s", cfg_key, timeout_s
        )

    provider = sourceconfig.source_provider_for_kind(source.source_kind)
    if form_credential is not None:
        credential_configured = True  # the typed pair was in play for this probe (nothing stored)
    elif provider is None:
        credential_configured = False
    else:
        credential_configured, _username_configured = secretstore.is_configured(provider, cfg)

    return schemas.SourceProbeResult(
        cfg_key=cfg_key,
        outcome=outcome,
        gate=sourceconfig.probe_gate_for_outcome(outcome),
        source_kind=source.source_kind,
        requester_pays=source.requester_pays,
        credential_origin=credential_origin,
        credential_configured=credential_configured,
        # the location leg's code when IT refused (an AWS code / no_objects_at_prefix), else the outcome token
        detail_code=f"timed_out_at_{timeout_s}" if outcome == "timed_out" else str(echo.get("detail_code") or outcome),
        probed_uri=cast(str | None, echo.get("probed_uri")),
        region=cast(str | None, echo.get("region")),
        request_payer_sent=cast(bool | None, echo.get("request_payer_sent")),
        aws_error_code=cast(str | None, echo.get("aws_error_code")),
        bucket_region=cast(str | None, echo.get("bucket_region")),
    )
