# SPDX-License-Identifier: Apache-2.0
"""Wire models for dataset sources: source config, currency, downloads, profiles, probes and credential checks."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.api.schemas_lists import RerunListCheckCost
from app.api.schemas_versions import DatasetVersionItem


class SourceConfigRequest(BaseModel):
    source_kind: Literal["local", "https", "s3"]
    location: str
    requester_pays: bool | None = None
    username: str | None = None
    secret: str | None = None


class LocalCopySummary(BaseModel):
    """The local copy a dataset reads from after a completed download."""
    destination: str | None = None
    source_uri: str | None = None
    downloaded_at: str | None = None
    bytes_total: int = 0
    files_total: int = 0


UpstreamState = Literal["current", "stale", "moved", "not_checked", "unknown_origin", "check_failed",
                        "no_manifest_match", "scan_pending"]


class UpstreamStatus(BaseModel):
    """A card's currency against the WRI manifest. `state` is exactly one of the eight states;
    `failure_cause` names why a comparison could not complete (check_failed)."""
    state: UpstreamState
    entry_name: str | None = None          # the manifest entry this dataset is linked to (config)
    entry_location: str | None = None      # that entry's location in the latest manifest read
    entry_updatetime: str | None = None
    recorded_location: str | None = None   # what this card reads (S3) / where its copy came from (local copy)
    checked_at: str | None = None          # the latest manifest read attempt
    failure_cause: str | None = None


class DatasetVersionList(BaseModel):
    versions: list[DatasetVersionItem]


class SourceSelectRequest(BaseModel):
    """What analyses of this dataset read: the latest upstream store on S3 ($ per analysis — acknowledged), a
    retained local version, or a folder the user designates (power user, not managed)."""
    target: Literal["latest_s3", "version", "folder"]
    version_id: str | None = None
    path: str | None = None
    acknowledge_cost: bool = False


class SourceAdoptRequest(BaseModel):
    path: str
    link: bool = False


# ── dataset config profiles (app/core/profiles.py validates every payload) ────────────────────
class ProfileDatasetEntry(BaseModel):
    source_kind: Literal["local", "s3"]
    version: str | None = None      # a registry version id, "latest", or None (= the location itself)
    location: str | None = None
    region: str | None = None


class ProfilePayload(BaseModel):
    kind: str
    version: int
    as_of: str | None = None        # pinned "as of <date>" (YYYY-MM-DD)
    datasets: dict[str, ProfileDatasetEntry]


class DatasetProfile(BaseModel):
    name: str
    payload: ProfilePayload
    saved_at: str | None = None


class ProfileActive(BaseModel):
    name: str
    applied_at: str | None = None
    as_of: str | None = None
    resolved: dict[str, dict] = {}


class DatasetProfileList(BaseModel):
    builtin: DatasetProfile
    profiles: list[DatasetProfile] = []
    active: ProfileActive | None = None
    state: Literal["applied", "modified", "none"] = "none"
    list_check_cost: RerunListCheckCost


class ProfileSaveRequest(BaseModel):
    """Save the CURRENT per-dataset choices under `name` (pinned to the retained versions read now, or following
    latest), optionally pinned "as of" a date; or save an explicit payload."""
    name: str
    as_of: str | None = None
    follow_latest: bool = False
    payload: dict | None = None


class ProfileNameRequest(BaseModel):
    name: str


class ProfileRenameRequest(BaseModel):
    name: str
    new_name: str


class ProfileApplyRequest(BaseModel):
    name: str
    acknowledge_cost: bool = False


class ProfilePlanItem(BaseModel):
    target: Literal["local", "s3", "folder"]
    location: str
    version_id: str | None = None
    updatetime: str | None = None
    edition_date: str | None = None
    billed: bool = False
    note: str | None = None


class ProfilePlan(BaseModel):
    as_of: str | None = None
    datasets: dict[str, ProfilePlanItem] = {}
    refused: dict[str, str] = {}
    skipped: dict[str, str] = {}
    billed: list[str] = []


class ProfileApplyResult(BaseModel):
    plan: ProfilePlan
    active: ProfileActive


class SourceConfigItem(BaseModel):
    cfg_key: str
    # A dataset with no source yet (an optional emissions-factor layer) is `configured: false` and carries no
    # source_kind / location; every other item has both.
    configured: bool = True
    # "emissions" for the emissions-factor datasets (shown under their own heading); absent for the six core ones
    group: Literal["emissions"] | None = None
    source_kind: Literal["local", "https", "s3"] | None = None
    location: str | None = None
    location_origin: Literal["store", "config", "default"] | None = None
    credential_origin: Literal["none", "ambient", "config", "env", "docker_secret", "credential_manager", "stored"] = "none"
    credential_configured: bool = False
    username_configured: bool = False
    # The stored ACCESS KEY ID — an identifier, shown UNMASKED so the user knows
    # which ID is in use (visible after save and on reload). The secret is NEVER carried by any response.
    username: str | None = None
    requester_pays: bool | None = None
    # present when the dataset reads from a completed local copy
    local_copy: LocalCopySummary | None = None
    # The AWS region an S3 read of this dataset uses (config), the dataset's manifest
    # entry and its location in the latest manifest read (the S3 prefill; listing the cards issues no request),
    # and the currency state
    region: str | None = None
    manifest_entry_name: str | None = None
    manifest_location: str | None = None
    # WRI's published S3 location for a dataset its manifest does not list (config); never a manifest value
    published_location: str | None = None
    manifest_read_at: str | None = None
    upstream: UpstreamStatus | None = None
    # The version analyses read now, the versions retained, what "Latest (remote S3)" would read,
    # and the cadence-driven RECOMMENDATION (never a switch)
    selected_version: DatasetVersionItem | None = None
    edition_date: str | None = None
    versions: list[DatasetVersionItem] = Field(default_factory=list)
    latest_remote_location: str | None = None
    cadence: Literal["static", "annual", "quarterly", "monthly"] | None = None
    recommended_sourcing: Literal["download_local", "read_s3"] | None = None

    @model_validator(mode="after")
    def _configured_items_name_their_source(self) -> "SourceConfigItem":
        if self.configured and (self.source_kind is None or self.location is None or self.location_origin is None):
            raise ValueError("a configured source carries source_kind, location and location_origin")
        return self


# ── rooted browser, preflight, size, download jobs, update check ──────


class FsEntry(BaseModel):
    name: str
    path: str


class FsListResponse(BaseModel):
    roots: list[str]
    # the subset of roots that is READ-ONLY (a browse root: listed for a folder the app only reads)
    read_only_roots: list[str] = Field(default_factory=list)
    # a typed Windows drive path reads as <drive_mount_root>/<letter>/... (None: not a POSIX server)
    drive_mount_root: str | None = None
    dir: str | None
    parent: str | None
    entries: list[FsEntry]


class DownloadPreflightResponse(BaseModel):
    dir: str
    exists: bool
    is_dir: bool | None
    writable: bool
    free_bytes: int | None


class SourceSizeResponse(BaseModel):
    cfg_key: str
    method: Literal["manifest", "listing", "unknown"]
    bytes: int | None
    files: int | None
    billed: bool


class SourceDownloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    destination: str
    acknowledge_cost: bool = False


class SourceDownloadJob(BaseModel):
    job_id: str
    cfg_key: str
    source_uri: str
    destination: str
    state: Literal["queued", "running", "pausing", "paused", "cancelling", "cancelled", "interrupted", "failed", "done"]
    bytes_total: int
    bytes_done: int
    files_total: int
    files_done: int
    error_code: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    completed_at: str | None = None
    acknowledged_cost: bool = False


class SourceUpdateEntry(BaseModel):
    cfg_key: str
    local_downloaded_at: str | None
    local_bytes: int
    source_uri: str | None
    # the copy's currency state against its manifest ENTRY (location + hash + updatetime)
    state: UpstreamState
    changed: bool | None          # None = the check could not run (never rendered as up to date)
    entry_location: str | None = None
    entry_updatetime: str | None = None
    failure_cause: str | None = None
    error_code: str | None
    # Present only for an S3 dataset covered by `s3=1`; omitted (exactly the old body) otherwise.
    source_kind: Literal["s3"] | None = Field(default=None, exclude_if=lambda value: value is None)
    moves_on_next_run: bool | None = Field(default=None, exclude_if=lambda value: value is None)


class SourceUpdateMove(BaseModel):
    dataset: str
    old_location: str
    new_location: str


class SourceUpdatesResponse(BaseModel):
    checked_at: str | None
    checked: bool
    datasets: list[SourceUpdateEntry]
    # The fresh WRI list read, present only with `s3=1`; omitted otherwise so the old body is unchanged.
    list_ok: bool | None = Field(default=None, exclude_if=lambda value: value is None)
    list_read_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    list_failure_cause: str | None = Field(default=None, exclude_if=lambda value: value is None)
    # The datasets moved by this check, present only when the opt-in advance flag was sent.
    moved: list[SourceUpdateMove] | None = Field(default=None, exclude_if=lambda value: value is None)


class SourceUpdatesResponseWithList(SourceUpdatesResponse):
    """The `s3=1` body: all three list-outcome fields are ALWAYS present, including a null failure cause when the
    fresh read succeeded. Without `s3=1` the route returns the base model, whose old body is unchanged."""

    list_ok: bool
    list_read_at: str | None
    list_failure_cause: str | None


# "Update all to latest": local copies only, never a duplicate download
class SourceUpdatePlanItem(BaseModel):
    cfg_key: str
    state: UpstreamState
    action: Literal["download", "skip"]
    reason: Literal["up_to_date", "not_checked", "same_version_on_disk", "download_active", "no_destination"] | None = None
    destination: str | None = None
    version_id: str
    updatetime: str | None = None
    copied_at: str | None = None
    bytes: int = 0
    entry_location: str | None = None
    entry_updatetime: str | None = None
    duplicate_version_id: str | None = None


class SourceUpdatePlan(BaseModel):
    checked_at: str | None = None
    datasets: list[SourceUpdatePlanItem]


class SourceUpdateAllRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    acknowledge_cost: bool = False
    cfg_keys: list[str] = []


class SourceUpdateAllResult(BaseModel):
    plan: SourceUpdatePlan
    started: list[SourceDownloadJob]
    refused: dict[str, str]


class SourceConfigList(BaseModel):
    sources: list[SourceConfigItem] = []


class SourceConfigResult(BaseModel):
    source: SourceConfigItem


class SourceProbeResult(BaseModel):
    """Result of a POST /api/settings/sources/{cfg_key}/probe call.

    Deliberately NO free-text server-rendered message and NO exception text: the UI renders
    the message from ``outcome``/``detail_code``, making it structurally impossible for a
    driver's error string (which can echo a key) to reach a response body.
    """

    cfg_key: str
    outcome: Literal[
        "ok",
        "gate2_requester_pays_disabled",
        "gate1_unauthorized",
        "gate1_no_credential",
        "gate1_decrypt_failed",
        "unreachable",
        "not_a_zarr_store",
        "timed_out",
        # the location leg's named causes (an AWS error code each)
        "gate1_invalid_credential",   # InvalidAccessKeyId / SignatureDoesNotMatch
        "location_not_found",         # NoSuchBucket / NoSuchKey / no objects under the prefix
        "region_mismatch",            # PermanentRedirect / the bucket answers from another region
        "permission_denied",          # AccessDenied with requester-pays declared
        "aws_error",                  # any other AWS error code, named verbatim in aws_error_code
    ]
    gate: Literal["none", "1", "2"]
    source_kind: Literal["local", "https", "s3"]
    requester_pays: bool | None = None
    # "form": the probe opened a credential typed into the form, not a stored one
    credential_origin: Literal["none", "ambient", "config", "env", "docker_secret", "credential_manager", "stored", "form"]
    credential_configured: bool
    detail_code: str
    # what was probed, never the credential: the URI, the region the request was
    # signed for, whether the requester-pays header was sent, the AWS error code verbatim, the bucket's region
    probed_uri: str | None = None
    region: str | None = None
    request_payer_sent: bool | None = None
    aws_error_code: str | None = None
    bucket_region: str | None = None


class SourceProbeRequest(BaseModel):
    """The OPTIONAL body of a probe: the
    Settings form's values, opened exactly as typed and NEVER persisted. Without a body the
    probe still targets the persisted source. The same shape as SourceConfigRequest so the
    page sends one object to either endpoint."""

    model_config = ConfigDict(extra="forbid")
    source_kind: Literal["local", "https", "s3"]
    location: str
    requester_pays: bool | None = None
    username: str | None = None
    secret: str | None = None


class S3CredentialCheckRequest(BaseModel):
    """The OPTIONAL body of Check credentials: a pair typed into a card, checked as typed and
    NEVER persisted. Without a body the shared credential the chain resolves is checked."""

    model_config = ConfigDict(extra="forbid")
    username: str | None = None
    secret: str | None = None


class S3CredentialSaveRequest(BaseModel):
    """The AWS card's Save: the ONE shared S3 credential's pair (access key id + secret access key),
    written to the encrypted store exactly as an S3 source Save writes it. Both halves are required."""

    model_config = ConfigDict(extra="forbid")
    username: str | None = None
    secret: str | None = None


class S3CredentialCheckResult(BaseModel):
    """STS GetCallerIdentity — free, bucket-independent. Never the secret, never the whole account id.

    `outcome` answers the credential's own refusal tokens when the mode allows exactly one source and that
    source cannot resolve (`pinned_source_not_set`, `pinned_source_unavailable`, `pinned_source_unreadable`,
    `pinned_source_incomplete`, `pinned_source_unknown`, `could_not_look`), so the card can say WHY instead of a
    generic "credentials". `detail_code` repeats the token for clients that switch on the older field shape;
    the pre-existing values (`credentials`, `no_credential`, `decrypt_failed`) stay for one release."""

    valid: bool
    outcome: Literal[
        "ok",
        "credentials",
        "no_credential",
        "decrypt_failed",
        "unreachable",
        "timed_out",
        "aws_error",
        "pinned_source_not_set",
        "pinned_source_incomplete",
        "pinned_source_unavailable",
        "pinned_source_unreadable",
        "pinned_source_unknown",
        "could_not_look",
    ]
    detail_code: str | None = None       # the same stable token, when the outcome is a refusal by source
    aws_error_code: str | None = None
    principal: str | None = None         # the ARN's resource part, e.g. "user/alice"
    account_last4: str | None = None
    access_key_hint: str | None = None   # first 4 + last 4 of the access key ID (an identifier)
    credential_origin: Literal["none", "env", "docker_secret", "credential_manager", "store", "form"]


class UpstreamReadRequest(BaseModel):
    """Read the WRI manifest: ONE billed GET on a requester-pays bucket, so the press must
    acknowledge requester-pays. An optional typed pair (a card's form) is used as typed, never persisted."""

    model_config = ConfigDict(extra="forbid")
    acknowledge_requester_pays: bool = False
    username: str | None = None
    secret: str | None = None


class UpstreamEntryItem(BaseModel):
    cfg_key: str
    entry_name: str
    location: str | None = None
    updatetime: str | None = None


class UpstreamReadResult(BaseModel):
    ok: bool
    manifest_uri: str
    read_at: str | None = None
    version: int | str | None = None
    entries: list[UpstreamEntryItem] = []
    cause: str | None = None             # a failed read, by name
    aws_error_code: str | None = None
