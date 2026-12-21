# SPDX-License-Identifier: Apache-2.0
"""Settings routes for dataset downloads, update checks, version history and dataset config profiles."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException

from app.api import schemas
from app.api.deps import get_config
from app.api.routers.settings_sources import _configured_cfg_keys, _dataset_cfg_keys, _source_item, _version_item
from app.config import AppConfig
from app.core import profiles, source_download, sourceconfig, upstream, versions
from app.core.sourceconfig import SourceStoreWriteError

router = APIRouter()

logger = logging.getLogger(__name__)


# ── rooted browser, preflight, size, download jobs, update check ──────
def _refused(exc: source_download.DownloadRefused) -> HTTPException:
    # refusals are the NAME only (never a path the caller may not see, never driver text)
    return HTTPException(status_code=422, detail=exc.code)


def _require_source(cfg: AppConfig, cfg_key: str) -> None:
    """A dataset with no source yet (an optional emissions-factor layer) refuses by name, as every other refusal does."""
    if not sourceconfig.is_configured(cfg, cfg_key):
        raise HTTPException(status_code=422, detail="source_not_configured")


def _job_model(job: dict) -> schemas.SourceDownloadJob:
    return schemas.SourceDownloadJob(**{k: job.get(k) for k in schemas.SourceDownloadJob.model_fields})


@router.get("/fs/list", response_model=schemas.FsListResponse)
def fs_list(
    dir: str | None = None, scope: Literal["download", "read"] = "download", cfg: AppConfig = Depends(get_config)
) -> schemas.FsListResponse:
    """The rooted directory browser: no `dir` lists the approved roots; a `dir` lists its child
    DIRECTORIES only; anything outside every root is refused by name and nothing about it is listed. `scope=read`
    (a folder the app only reads) also lists the READ-ONLY `datasets.browse_roots`."""
    try:
        return schemas.FsListResponse(**source_download.list_directories(cfg, dir, scope=scope))
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc


@router.get("/sources/{cfg_key}/download/preflight", response_model=schemas.DownloadPreflightResponse)
def download_preflight(cfg_key: str, dir: str, cfg: AppConfig = Depends(get_config)) -> schemas.DownloadPreflightResponse:
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    try:
        return schemas.DownloadPreflightResponse(**source_download.preflight(cfg, dir))
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc


@router.get("/sources/{cfg_key}/size", response_model=schemas.SourceSizeResponse)
def source_size(cfg_key: str, listing: bool = False, cfg: AppConfig = Depends(get_config)) -> schemas.SourceSizeResponse:
    """The local copy's manifest when one exists; a BILLED remote listing ONLY with `listing=1`
    (the explicit "Check size" press); otherwise `unknown`."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    if not (upstream.published_location(cfg, cfg_key) and not sourceconfig.is_configured(cfg, cfg_key)):
        _require_source(cfg, cfg_key)
    try:
        return schemas.SourceSizeResponse(**source_download.dataset_size(cfg, cfg_key, allow_listing=listing))
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc
    except Exception as exc:  # noqa: BLE001 - a listing failure is a classified outcome, never driver text
        logger.warning("size listing failed cfg_key=%s exc_type=%s", cfg_key, type(exc).__name__)
        raise HTTPException(status_code=502, detail="size_listing_failed") from exc


@router.post("/sources/{cfg_key}/download", response_model=schemas.SourceDownloadJob)
def start_download(cfg_key: str, body: schemas.SourceDownloadRequest, cfg: AppConfig = Depends(get_config)) -> schemas.SourceDownloadJob:
    """Queue a download for local use: destination under an approved root, requester-pays cost
    acknowledged, one job per dataset. The supervised worker runs it; the source switches to the local copy
    only when every file has landed."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    _require_source(cfg, cfg_key)
    try:
        job = source_download.create_job(cfg, cfg_key=cfg_key, destination=body.destination, acknowledged_cost=body.acknowledge_cost)
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc
    return _job_model(job)


@router.get("/sources/{cfg_key}/download", response_model=schemas.SourceDownloadJob | None)
def latest_download(cfg_key: str, cfg: AppConfig = Depends(get_config)) -> schemas.SourceDownloadJob | None:
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    job = source_download.latest_job(cfg, cfg_key)
    return _job_model(job) if job else None


@router.post("/sources/{cfg_key}/download/{job_id}/{action}", response_model=schemas.SourceDownloadJob)
def download_action(cfg_key: str, job_id: str, action: str, cfg: AppConfig = Depends(get_config)) -> schemas.SourceDownloadJob:
    """pause | resume | cancel. Resume is elective and keeps the bytes already landed."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    handlers = {"pause": source_download.request_pause, "resume": source_download.request_resume, "cancel": source_download.request_cancel}
    if action not in handlers:
        raise HTTPException(status_code=404, detail="unknown action")
    try:
        job = handlers[action](cfg, job_id)
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc
    if job["cfg_key"] != cfg_key:
        raise HTTPException(status_code=404, detail="job_not_found")
    return _job_model(job)


@router.get("/sources/updates")
def source_updates(check: bool = False, s3: bool = False, advance: bool = False,
                   cfg: AppConfig = Depends(get_config)):
    """Which datasets with a local copy changed upstream, BY NAME with the remote last-modified.
    A billed listing per copied dataset, run only with `check=1`. Without `s3=1` no WRI list request is made:
    local-copy currency is decided against the saved list only. With `s3=1` ONE fresh list read also covers datasets
    read from WRI's storage, and says whether it succeeded, when, and whether each will move on the next run.
    `advance=1` (only with `s3=1` and a successful read) moves an applied built-in Latest setup's following S3
    datasets to the edition the saved list names; the answer then lists `moved`."""
    if not check:
        return schemas.SourceUpdatesResponse(checked_at=None, checked=False, datasets=[],
                                             moved=[] if advance else None)
    result = source_download.check_updates(cfg, _configured_cfg_keys(cfg), include_s3=s3, advance_latest=advance)
    datasets = [schemas.SourceUpdateEntry(**d) for d in result["datasets"]]
    moved = result.get("moved") if advance else None
    if not s3:
        return schemas.SourceUpdatesResponse(checked_at=result["checked_at"], checked=True, datasets=datasets,
                                             moved=moved)
    return schemas.SourceUpdatesResponseWithList(
        checked_at=result["checked_at"], checked=True, datasets=datasets,
        list_ok=bool(result["list_ok"]), list_read_at=result.get("list_read_at"),
        list_failure_cause=result.get("list_failure_cause"), moved=moved,
    )


def _list_check_cost(cfg: AppConfig) -> dict:
    from app.ingest import rerun

    return rerun.list_check_cost(cfg)


@router.get("/sources/update-plan", response_model=schemas.SourceUpdatePlan)
def source_update_plan(cfg: AppConfig = Depends(get_config)) -> schemas.SourceUpdatePlan:
    """What "Update all to latest" would do: per app-downloaded local copy, download
    (stale/moved) or skip BY NAME (same_version_on_disk: never a duplicate download). Free: reads the recorded manifest
    snapshot and the app's own stores only."""
    return schemas.SourceUpdatePlan(**source_download.update_plan(cfg, _configured_cfg_keys(cfg)))


@router.post("/sources/update-all", response_model=schemas.SourceUpdateAllResult)
def source_update_all(body: schemas.SourceUpdateAllRequest, cfg: AppConfig = Depends(get_config)) -> schemas.SourceUpdateAllResult:
    """Queue the latest version of every CONFIRMED local copy the plan marks `download` (requester-pays transfer,
    acknowledged). Datasets the user did not confirm are never started; skipped ones are named with their reason."""
    try:
        out = source_download.update_all(cfg, _configured_cfg_keys(cfg), confirmed=body.cfg_keys, acknowledged_cost=body.acknowledge_cost)
    except source_download.DownloadRefused as exc:
        raise _refused(exc) from exc
    except SourceStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist source configuration") from exc
    return schemas.SourceUpdateAllResult(
        plan=schemas.SourceUpdatePlan(**out["plan"]), started=[_job_model(j) for j in out["started"]], refused=out["refused"],
    )


# ── version history, selection, adoption, user-designated read locations ──────────────────────
def _version_refused(exc: versions.VersionRefused) -> HTTPException:
    return HTTPException(status_code=422, detail=exc.code)


@router.get("/sources/{cfg_key}/versions", response_model=schemas.DatasetVersionList)
def list_source_versions(cfg_key: str, cfg: AppConfig = Depends(get_config)) -> schemas.DatasetVersionList:
    """Every version of this dataset the app knows: retained downloads, adopted folders, user-designated folders and
    the manifest entries seen. Free: reads the app's own store only."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    return schemas.DatasetVersionList(versions=[_version_item(cfg, r) for r in versions.list_versions(cfg, cfg_key)])


@router.post("/sources/{cfg_key}/select", response_model=schemas.SourceConfigResult, response_model_exclude_none=True)
def select_source_version(cfg_key: str, body: schemas.SourceSelectRequest, cfg: AppConfig = Depends(get_config)) -> schemas.SourceConfigResult:
    """What analyses of THIS dataset read: `latest_s3` (the manifest's current store; every later
    analysis read is billed, so the press acknowledges it), a retained `version`, or a user-designated `folder`
    (power user, read only, never the default). Issues no request; other datasets are untouched."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    try:
        versions.select(cfg, cfg_key, target=body.target, version_id=body.version_id, path=body.path,
                        acknowledge_cost=body.acknowledge_cost)
    except versions.VersionRefused as exc:
        raise _version_refused(exc) from exc
    except SourceStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist source configuration") from exc
    return schemas.SourceConfigResult(source=_source_item(cfg, cfg_key))


# ── dataset config profiles (save / load / rename / delete; Latest (manifest); as-of dates) ──────
def _profile_refused(exc: profiles.ProfileRefused) -> HTTPException:
    return HTTPException(status_code=422, detail=exc.code)


def _profile_list(cfg: AppConfig) -> schemas.DatasetProfileList:
    data = profiles.list_profiles(cfg)
    return schemas.DatasetProfileList(**data, list_check_cost=_list_check_cost(cfg))


@router.get("/profiles", response_model=schemas.DatasetProfileList)
def list_dataset_profiles(cfg: AppConfig = Depends(get_config)) -> schemas.DatasetProfileList:
    """The saved dataset profiles, the built-in Latest (manifest), the active profile and whether the
    sources still match it. Free: reads the app's own store only."""
    return _profile_list(cfg)


@router.post("/profiles", response_model=schemas.DatasetProfileList)
def save_dataset_profile(body: schemas.ProfileSaveRequest, cfg: AppConfig = Depends(get_config)) -> schemas.DatasetProfileList:
    """Save (upsert by name) the current per-dataset choices, or an explicit payload. Writes the profile store only:
    nothing analyses read changes until a profile is loaded."""
    try:
        payload = body.payload if body.payload is not None else profiles.capture_current(
            cfg, follow_latest=body.follow_latest, as_of=profiles.parse_as_of(body.as_of))
        profiles.save(cfg, body.name, payload)
    except profiles.ProfileRefused as exc:
        raise _profile_refused(exc) from exc
    return _profile_list(cfg)


@router.post("/profiles/rename", response_model=schemas.DatasetProfileList)
def rename_dataset_profile(body: schemas.ProfileRenameRequest, cfg: AppConfig = Depends(get_config)) -> schemas.DatasetProfileList:
    try:
        profiles.rename(cfg, body.name, body.new_name)
    except profiles.ProfileRefused as exc:
        raise _profile_refused(exc) from exc
    return _profile_list(cfg)


@router.post("/profiles/delete", response_model=schemas.DatasetProfileList)
def delete_dataset_profile(body: schemas.ProfileNameRequest, cfg: AppConfig = Depends(get_config)) -> schemas.DatasetProfileList:
    """Removes the named profile from the profile list. Lists, analyses and their exports are never touched."""
    try:
        profiles.delete(cfg, body.name)
    except profiles.ProfileRefused as exc:
        raise _profile_refused(exc) from exc
    return _profile_list(cfg)


@router.post("/profiles/resolve", response_model=schemas.ProfilePlan)
def resolve_dataset_profile(body: schemas.ProfileNameRequest, cfg: AppConfig = Depends(get_config)) -> schemas.ProfilePlan:
    """A DRY RUN of loading the profile: what every dataset would read, which reads are billed, and every dataset that
    cannot be resolved BY NAME (e.g. no retained version as of the date). No write, no request."""
    try:
        return schemas.ProfilePlan(**profiles.resolve(cfg, profiles.get_payload(cfg, body.name)))
    except profiles.ProfileRefused as exc:
        raise _profile_refused(exc) from exc


@router.post("/profiles/apply", response_model=schemas.ProfileApplyResult)
def apply_dataset_profile(body: schemas.ProfileApplyRequest, cfg: AppConfig = Depends(get_config)) -> schemas.ProfileApplyResult:
    """Load a profile: every dataset's source in ONE atomic write, or nothing (a dataset that cannot be resolved
    refuses the whole load; billed S3 reads need the acknowledgement). Issues no request."""
    try:
        out = profiles.apply(cfg, body.name, acknowledge_cost=body.acknowledge_cost)
    except profiles.ProfileRefused as exc:
        raise _profile_refused(exc) from exc
    except versions.VersionRefused as exc:
        raise _version_refused(exc) from exc
    except SourceStoreWriteError as exc:
        raise HTTPException(status_code=500, detail="failed to persist source configuration") from exc
    return schemas.ProfileApplyResult(**out)


@router.post("/sources/{cfg_key}/adopt", response_model=schemas.DatasetVersionItem)
def adopt_source_folder(cfg_key: str, body: schemas.SourceAdoptRequest, cfg: AppConfig = Depends(get_config)) -> schemas.DatasetVersionItem:
    """Adopt a folder already on disk (inside or outside the approved roots) as a version of this dataset,
    linked to its manifest entry or not. No request, nothing billed, NOTHING written into the folder: the record lives
    in the app's own store; size, file count and fingerprint are scanned in the background."""
    if cfg_key not in _dataset_cfg_keys():
        raise HTTPException(status_code=404, detail="unknown source key")
    try:
        row = versions.adopt(cfg, cfg_key, body.path, link=body.link)
    except versions.VersionRefused as exc:
        raise _version_refused(exc) from exc
    return _version_item(cfg, row)

