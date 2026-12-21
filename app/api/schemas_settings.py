# SPDX-License-Identifier: Apache-2.0
"""Wire models for Settings: credential status and probes, the memory allocation and the local zarr data manager."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.credential_vocab import CredentialReason, CredentialSource
from app.runtime_settings import AppMinSource, BoundSource, CapVsHost, HostCeilingSource, HostLimitResolution, LayerRole


class IdentifierFieldDescriptor(BaseModel):
    kind: Literal["identifier"]
    source: CredentialSource
    disabled_reason: CredentialReason | None = None
    value: str | None = Field(None, repr=False)


class AuthenticatorFieldDescriptor(BaseModel):
    kind: Literal["authenticator"]
    source: CredentialSource
    disabled_reason: CredentialReason | None = None


# THE AXES STAY ORTHOGONAL. kind, source and disabled_reason are three independent facts.
# Do NOT flatten them into one status enum (ok | masked | unconfigured | error): a
# configured-but-dark IDENTIFIER is kind=identifier AND source=store AND disabled_reason present
# at once, and no single enum value carries three facts. Flattening would make one field mean two things.
CredentialFieldDescriptor = Annotated[
    IdentifierFieldDescriptor | AuthenticatorFieldDescriptor,
    Field(discriminator="kind"),
]


# ── per credential: where it came from; the master key's origin. NEVER a secret. ─────────────
class MasterKeyStatusItem(BaseModel):
    # env | Docker secret | keyfile | generated | OS store | none
    origin: Literal["env", "docker_secret", "keyfile", "generated", "os_store", "invalid", "none"]
    path: str | None = None          # the key FILE (keyfile / generated; for none: where one would be generated)
    beside_data: bool                # the key file shares a state tree with the encrypted credentials
    # The HOST FACT the master-key wording follows: is there an OS credential store this build can reach at all?
    # On a host without one (the Docker image, plain Linux) the page must never promise one, so the wording is
    # chosen from this capability and never from a guess about the operating system.
    os_store_available: bool = False
    os_store_detail: Literal["no_powershell", "disabled_by_env"] | None = None


# The four states a source can answer with (mirrors credsources.SourceState): the two middle ones are never
# merged, because "could not check" is not "not set".
CredentialSourceState = Literal["set", "not_set", "could_not_look", "unavailable"]
CredentialSourceMode = Literal["auto", "pinned", "locked"]
CredentialResolutionState = Literal["ok", "warning", "blocked"]


class CredentialNameSlot(BaseModel):
    """One lookup slot of one source for one credential: the names read NOW, the shipped/config DEFAULTS
    (what "Reset to default" restores) and whether Settings may change them. Names only — never a value.

    A slot is one target of a pair credential (id, secret, token) or the single name of a single-value one;
    `names` is what the reader will ask for, so an edit is visible as the thing it changed."""

    model_config = ConfigDict(extra="forbid")
    slot: str
    names: list[str] = []
    defaults: list[str] = []
    editable: bool = False


class CredentialSourceRow(BaseModel):
    """One source's row in the Settings table. A source that does not apply to this credential is still
    listed (applies=false, detail="not_applicable"), so the set of possible sources stays complete."""

    model_config = ConfigDict(extra="forbid")
    id: CredentialSource
    label_key: str                   # the i18n key the row's name renders from
    writable: bool                   # true ONLY for the encrypted store (the only source this app writes)
    applies: bool
    state: CredentialSourceState
    detail: str | None = None        # a stable token: no_powershell | no_secrets_dir | not_applicable | timed_out |
    #                                  failed | key_unreadable | incomplete
    names: list[str] = []            # the names this source reads (names, never values)
    name_slots: list[CredentialNameSlot] = []
    in_use: bool                     # the source the credential resolves from right now
    can_use: bool                    # "Use this source" is offered (set, not in use, not locked)
    can_delete: bool                 # "Delete stored copy" is offered (a stored copy that is not in use)


class CredentialSkippedSource(BaseModel):
    """A higher source the Automatic walk could not check. Carried so the page can say WHY it is using a
    lower one instead of silently doing so."""

    model_config = ConfigDict(extra="forbid")
    source: CredentialSource
    detail: str | None = None


class CredentialStatusItem(BaseModel):
    credential: str                  # the registry name (dataset_source_s3 = the ONE shared AWS credential)
    category: Literal["basemap", "dataset_source"]
    # --- the source choice (deployer lock > user pin > Automatic) ---
    mode: CredentialSourceMode = "auto"
    pinned_source: str | None = None      # the user's pin, even when a lock overrides it
    locked_source: str | None = None      # a source id, or "auto" for a deployer lock to the Automatic order
    effective_source: CredentialSource = "none"   # the source in use, or none
    resolution: CredentialResolutionState = "ok"  # ok | warning (a higher source was skipped) | blocked
    resolution_token: str | None = None   # the refusal token when blocked (a stable token, never free text)
    skipped: list[CredentialSkippedSource] = []
    sources: list[CredentialSourceRow] = []
    # --- kept for one release (design section 13); `origin` == effective_source ---
    origin: CredentialSource         # the tier IN USE: env | docker_secret | credential_manager | store | none
    store_present: bool              # the encrypted file store holds an entry (deletable)
    store_shadowed: bool             # ... but a higher tier wins, so the stored entry is not in use
    # the stored ACCESS KEY ID of the shared AWS credential (an identifier, shown as such); never the secret
    stored_identifier: str | None = None


class CredentialStatusUpdate(CredentialStatusItem):
    """A source change's answer: the credential's new status, plus whether the encrypted store now holds a
    copy that is NOT in use (the page offers to delete it; nothing is deleted by the switch itself)."""

    store_copy_deletable: bool = False


class CredentialRemoveResult(CredentialStatusUpdate):
    """"Remove credential"'s answer: what the credential resolves from NOW (`effective_source`/`resolution`
    say it; `none` + `ok` means it is unset), never a value."""

    removed: bool


class CredentialStatusList(BaseModel):
    master_key: MasterKeyStatusItem
    credentials: list[CredentialStatusItem]


class CredentialSourceUpdate(BaseModel):
    """PUT /api/settings/credentials/{credential}/source — pin one source, or return to the Automatic order.

    `source` is REQUIRED for "pinned" and refused for "auto" (`extra="forbid"` plus the route's own check),
    so a body can never mean two things. It is typed `str`, not the closed `CredentialSource` set, so an id this
    build does not register is answered with the route's own stable token (`unknown_source`) rather than a
    schema error list."""

    model_config = ConfigDict(extra="forbid")
    mode: Literal["auto", "pinned"]
    source: str | None = None


class CredentialNamesUpdate(BaseModel):
    """PUT /api/settings/credentials/{credential}/names/{source} — the lookup names a named source reads.

    The body is the WHOLE name set for that source, keyed by slot (id / secret / token / single), so an edit
    replaces the set rather than silently leaving one half of a pair pointing at an old target. Names only:
    the app never writes an external store, it only changes which entry it reads."""

    model_config = ConfigDict(extra="forbid")
    names: dict[str, list[str]]


class CredentialRemoveRequest(BaseModel):
    """POST /api/settings/credentials/{credential}/remove — the typed confirmation, which must name the
    credential exactly. It is the ONLY thing standing between a click and losing the last copy of a value."""

    model_config = ConfigDict(extra="forbid")
    confirm: str


class ProviderStatus(BaseModel):
    provider: str
    needs_username: bool
    configured: bool
    username_configured: bool
    credential: CredentialFieldDescriptor
    # The Planet card shows its Username first, pre-filled: the username the ENCRYPTED STORE holds for a
    # username provider (what Save wrote), never an env / credential-manager value and never the key. None otherwise.
    stored_username: str | None = None


class ProviderStatusList(BaseModel):
    providers: list[ProviderStatus] = []


class StoreCredentialRequest(BaseModel):
    api_key: str | None = None
    username: str | None = None


class StoreCredentialResult(BaseModel):
    provider: str
    configured: bool
    message: str | None = None


class ProviderProbeRequest(BaseModel):
    """The OPTIONAL body of a basemap provider probe: the credential values typed
    into the Settings card, probed exactly as typed and NEVER persisted. The same shape as
    ``StoreCredentialRequest`` so the page sends one object to either endpoint."""

    model_config = ConfigDict(extra="forbid")
    api_key: str | None = None
    username: str | None = None


class ProviderProbeResult(BaseModel):
    """Result of a POST /api/settings/providers/{provider}/probe call.

    Deliberately NO free-text server-rendered message and NO exception text: the UI renders
    the message from ``outcome`` through the ``settings.*`` locale keys, making it
    structurally impossible for an upstream error string (which can echo a credential) to
    reach a response body.
    """

    provider: str
    outcome: Literal[
        "ok",
        "unauthorized",
        "unreachable",
        "timed_out",
        "misconfigured",
        "not_configured",
        "disabled",
    ]
    detail_code: str
    # "form": the probe carried the value typed into the card, not a stored one
    credential_origin: Literal["none", "env", "docker_secret", "credential_manager", "store", "form"]


# The memory settings wire. `shares` are READ-ONLY DERIVED: no `editable` flag,
# no `pending_value`, no write path exists (changing a share is a
# config.yaml edit plus a restart). `shares_editable` is a DELIBERATE CONSTANT that
# denies the capability to the client. NO `restart_required` and NO
# `pending_value` on this model: both editable fields apply through the runtime-settings re-read path, and
# read-only shares have nothing to pend.
class MemorySharesView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    analysis_working_set: float
    native_render: float
    reserve: float


class MemorySettingsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # --- the parent (EDITABLE) ---
    memory_budget_gb: float
    effective_source: LayerRole
    host_limit: HostLimitResolution                # state / value_gb / probe / source_path
    cap_vs_host: CapVsHost
    # --- the shares (READ-ONLY DERIVED) ---
    shares: MemorySharesView
    shares_editable: Literal[False] = False        # a CONSTANT, so the client cannot infer otherwise
    analysis_budget_bytes: int                     # from the resolution, verbatim
    render_budget_bytes: int                       # from the resolution, verbatim
    affordable: int
    render_bound: int
    memory_headroom: int
    # --- the secondary control (EDITABLE, CLAMPED) ---
    max_cells_native: int                          # as CONFIGURED
    max_cells_native_min: int                      # == cfg.analysis.grid_max_cells, THE PUT FLOOR
    effective_ceiling: int                         # min(max_cells_native, memory_headroom)
    max_cells_native_clamped: bool                 # effective_ceiling < max_cells_native
    ceiling_term: Literal["analysis_working_set", "native_render", "max_cells"]
    # --- the bounds around the allocation ---
    host_ceiling_gb: float | None                  # the working ceiling; None when unknown
    host_ceiling_source: HostCeilingSource         # detected | override | entered | unknown
    host_limit_override_gb: float | None           # the stored override/entered value (overlay host_limit_gb)
    os_reserve_gb: float                           # EDITABLE; default max(3 GB, 10 % of host)
    os_reserve_source: BoundSource
    os_reserve_default_gb: float
    app_min_gb: float                              # READ-ONLY: config.yaml analysis.app_min_gb, else the provisional 2.0 GB
    app_min_source: AppMinSource                   # "config" | "default" (never "overlay")
    app_min_provisional: bool
    allocation_max_gb: float | None                # ceiling - reserve; None when the ceiling is unknown
    allocation_below_min: bool                     # WARNING flag (a floor with a warning, never a block)
    allocation_exceeds_max: bool                   # BLOCKING flag (the PUT refuses this state)


class MemorySettingsUpdate(BaseModel):
    """PUT /api/settings/memory — every key OPTIONAL and independently omittable (None == OMITTED).
    Two clear operations remove a stored key: `clear_host_limit` ("Use detected" removes the override)
    and `clear_os_reserve` (back to the default reserve, source "default")."""
    model_config = ConfigDict(extra="forbid")      # any other key ⇒ 422, INCLUDING "shares" and "app_min_gb"
    memory_budget_gb: float | None = None
    max_cells_native: int | None = None
    host_limit_gb: float | None = None
    os_reserve_gb: float | None = None
    # `app_min_gb` is NOT a member — the recommended minimum is read-only config; a body carrying it is 422.
    clear_host_limit: bool | None = None
    clear_os_reserve: bool | None = None


# ── the local zarr layer manager (Settings "Local data") ─────────────────────────────
# These models are a THIN WIRE SHELL over the `zarr_store.inventory` / `delete` contract: they add
# `first_cached` (the date a `date_source == "first_cached"` row must render) and they
# redefine none of its tokens. `refusal` and `date_source` are free strings passed through unchanged, so a new
# token from `zarr_store` renders rather than 500-ing the page; `kind` is a closed set and unknown keys are
# refused (`extra="forbid"`, as every model in this module), so a new kind or key from `zarr_store` fails
# validation until it is added here: the honest failure, not a silent passthrough.
LocalDataKind = Literal["shared", "download", "manual"]
LocalDataMaxSource = Literal["overlay", "config", "default"]


class LocalDataEntry(BaseModel):
    """One local zarr layer, exactly the `zarr_store` inventory keys plus `first_cached`.

    `size_bytes` is `None` when the entry was not fully measured (`zarr_store.inventory`'s
    `size_complete` is False). `size_complete` itself never reaches the wire: the null IS the statement."""
    model_config = ConfigDict(extra="forbid")
    id: str
    dataset: str
    kind: LocalDataKind
    version_date: str | None = None
    date_source: str
    first_cached: str | None = None
    size_bytes: int | None
    current: bool
    in_use: bool
    deletable: bool
    refusal: str | None = None
    path: str


class LocalDataResponse(BaseModel):
    """GET /api/settings/local-data — the inventory plus the two per-kind totals and the live cap.

    A total is `None` when ANY of its parts is `None`, and `over_limit` is a tri-state: True when the
    known shared bytes already exceed the cap (even with a part unmeasured), None when they do not and a shared
    part is unmeasured, else the plain comparison. Download and manual copies never count toward the limit."""
    model_config = ConfigDict(extra="forbid")
    entries: list[LocalDataEntry]
    cache_used_bytes: int | None  # sum of size_bytes over kind == "shared" — the only kind the limit governs
    other_bytes: int | None       # sum over kind == "download" and "manual"
    over_limit: bool | None
    max_gb: float
    max_gb_source: LocalDataMaxSource


class LocalDataDeleteRequest(BaseModel):
    """POST /api/settings/local-data/delete — the ids to remove. Shape only; the route names the refusal token."""
    model_config = ConfigDict(extra="forbid")
    ids: list[str]


class LocalDataDeleteResult(BaseModel):
    """The `zarr_store` `delete` outcome, unchanged: `deleted` in request order; `refused` keyed by id, token as value."""
    model_config = ConfigDict(extra="forbid")
    deleted: list[str]
    refused: dict[str, str]


class LocalDataMaxSizeUpdate(BaseModel):
    """PUT /api/settings/local-data/max-size — `max_gb` as RECEIVED (`Any`, so a bool or a string reaches the
    route's own `validate_positive_gb` vocabulary instead of a schema-shaped error list)."""
    model_config = ConfigDict(extra="forbid")
    max_gb: object
