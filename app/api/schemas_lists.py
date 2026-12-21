# SPDX-License-Identifier: Apache-2.0
"""Wire models for lists: list metadata, the "Data used" statement, S3 reads, reruns, uploads and field-map proposals."""

from datetime import timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class DataUsedProfile(BaseModel):
    name: str | None = None           # "__latest__" = the built-in Latest (manifest); None = no profile applied
    state: Literal["applied", "modified", "none"] | None = None
    as_of: str | None = None


class DataUsedLine(BaseModel):
    dataset: str
    version_id: str | None = None
    date: str | None = None           # the date stamp; None = not recorded (never guessed)
    date_kind: Literal["manifest_updatetime", "copied"] | None = None
    edition_date: str | None = None   # the edition's one date (YYYY-MM-DD); None = not known
    source_kind: str | None = None
    where: str | None = None          # local | s3
    location: str | None = None
    hash: str | None = None
    currency_state: str | None = None  # the card's currency at run time
    profile_name: str | None = None


class ListCheckMove(BaseModel):
    dataset: str
    old_location: str
    new_location: str


class ListCheck(BaseModel):
    """The WRI list a run read: when, whether it succeeded, its cause if not, the read time of the list
    it used, the branch that read it (`latest` or `switch`; older records read null), and the (now always empty)
    legacy moved list. `checked_at` None means the read failed and an earlier list was used."""
    checked_at: str | None = None
    ok: bool
    cause: str | None = None
    used_list_from: str | None = None
    origin: Literal["latest", "switch"] | None = None
    moved: list[ListCheckMove] = []


class DataUsed(BaseModel):
    """THE one "Data used" statement (app/core/vintage.py) every export surface renders.
    `recorded` False = the run predates vintage recording ("vintage not recorded")."""
    recorded: bool = False
    recorded_at: str | None = None
    profile: DataUsedProfile | None = None
    datasets: list[DataUsedLine] = []
    list_check: ListCheck | None = Field(default=None, exclude_if=lambda value: value is None)


class UpdateInProgress(BaseModel):
    """A list's in-flight update, as the page and the Lists table need it: which job, and its honest
    progress. The list's own served row is NOT touched while an in-place update runs; this is the progress."""
    job_id: str
    done: int = 0
    total: int = 0


class ListMeta(BaseModel):
    list_id: str
    name: str
    location_count: int
    commodity: str | None = None
    analyses: list[str] = []
    last_run: str | None = None
    created_at: str | None = None
    status: str = "INCOMPLETE"
    computed: int | None = None
    total: int | None = None
    # The run's accept instant and the instant its last location reached a terminal state, as ISO-8601 UTC
    # strings. run_started_at is recorded on every run path; run_finished_at stays null for anything but a COMPLETE
    # commit (a partial/INCOMPLETE commit has a start but no finish). Both are null for lists recorded before this
    # column existed.
    run_started_at: str | None = None
    run_finished_at: str | None = None
    data_used: DataUsed | None = None  # the results page header (profile + vintage summary)

    @field_validator("run_started_at", "run_finished_at", mode="before")
    @classmethod
    def _run_instant_iso_utc(cls, value):
        """The stored run instants are naive UTC datetimes; the wire carries ISO-8601 UTC strings. This
        is the ONE place that conversion happens, so both list read-back routes (lists + uploads) agree."""
        if value is None or isinstance(value, str):
            return value
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")

    # a dataset reads a different source now than this list's run recorded (computed locally, no request)
    newer_data_available: bool = False
    # what this list's run read from S3 (measured), costed at config prices; None = nothing read from S3
    s3_reads: "S3Reads | None" = None
    # an update of THIS list is in flight (in place, or this list is a copy's placeholder). The served
    # results remain the previous run's until the in-place swap; `done`/`total` are the job's honest progress.
    update_in_progress: "UpdateInProgress | None" = None


class S3ReadsDataset(BaseModel):
    dataset: str
    requests: int
    bytes: int
    by_op: dict[str, int] = {}


class S3ReadsPart(BaseModel):
    """One kind of reading of a list's S3 measurement (its analysis, or viewing its maps)."""
    requests: int
    bytes: int
    cost_usd: float
    estimated: bool = False
    price_label: str | None = None
    price_labels: list[str] = []
    datasets: list[S3ReadsDataset] = []


class S3Reads(BaseModel):
    requests: int
    bytes: int
    cost_usd: float
    # True when any row had no stored price (a legacy row): its cost is priced at the current model
    estimated: bool = False
    # the sole label the rows were billed under; null when they were billed under more than one (see price_labels)
    price_label: str | None = None
    price_labels: list[str] = []
    datasets: list[S3ReadsDataset] = []
    # the same totals split by what the reads were for (app/results/s3cost.reading_kind)
    analysis: S3ReadsPart | None = None
    map: S3ReadsPart | None = None


class RerunSource(BaseModel):
    kind: str
    location: str
    version: str | None = None
    updatetime: str | None = None


class RerunDataset(BaseModel):
    cfg_key: str
    name: str
    original: RerunSource | None = None   # what the original run recorded; None = not recorded
    current: RerunSource | None = None    # what the dataset reads now
    changed: bool | None = None           # None = unknown (nothing recorded), never claimed either way
    billed: bool = False                  # current source is S3 (requester pays)


class RerunEstimateDataset(BaseModel):
    cfg_key: str
    bytes: float
    requests: float
    basis_list_id: str
    bytes_per_location: float


class RerunEstimate(BaseModel):
    bytes: float
    requests: float
    by_op: dict[str, float] = {}
    cost_usd: float
    # True when any row had no stored price (a legacy row): its cost is priced at the current model
    estimated: bool = False
    price_label: str
    datasets: list[RerunEstimateDataset] = []


class RerunListCheckCost(BaseModel):
    requests: int
    max_bytes: int
    max_cost_usd: float
    price_label: str


class RunSetup(BaseModel):
    kind: Literal["latest", "saved", "modified", "none"]
    name: str | None = None


class RunDatasetRow(BaseModel):
    dataset: str
    group: Literal["main", "emissions_factor"]
    marked: bool
    reason: Literal["local", "not_in_list"] | None = None
    current_edition: str | None = None
    list_edition: str | None = None
    last_edition: str | None = None
    last_date: str | None = None
    this_edition: str | None = None
    this_date: str | None = None
    newer: bool | None = None
    from_: Literal["s3", "local"] | None = Field(default=None, serialization_alias="from")
    last_from: Literal["s3", "local"] | None = None


class RerunPreview(BaseModel):
    list_id: str
    name: str
    new_name: str
    location_count: int
    datasets: list[RerunDataset]
    billed: list[str]
    estimate: RerunEstimate | None = None  # None = "Cost unknown until a first run is measured."
    price_label: str
    # the carried visualization tags; the preview always computes the carry.
    viz_tags: int | None = None
    # the last successful WRI list read (local snapshot only); the list-check cost and marked-edition estimate only
    # when the run-only switch is on.
    list_checked_at: str | None = None
    list_check_cost: RerunListCheckCost | None = None
    marked_estimate: RerunEstimate | None = None
    will_read_list: bool = False
    local_may_bill: bool = False
    # the setup the run will use, and one row per dataset the run reads.
    setup: RunSetup = Field(default_factory=lambda: RunSetup(kind="none", name=None))
    dataset_rows: list[RunDatasetRow] = []


class RerunRequest(BaseModel):
    acknowledge_cost: bool = False
    # the copy's name is dateless, so `date_label` carries no meaning; it is accepted
    # and ignored (this model does not set extra="forbid").
    date_label: str | None = None
    # "in_place" updates THIS list atomically at completion; "copy" (and an absent mode) creates a new one.
    mode: Literal["in_place", "copy"] | None = None
    # carry the visualization tags of a COPY's origin to the new list. Absent or
    # false is a no-op.
    carry_viz_tags: bool | None = None
    # analyses to ADD to the list (in place only): "ef" runs the emissions-factor pass over the list's stored locations.
    add_analyses: list[Literal["ef"]] | None = None
    # the previous WRI list read's instant: the only way to run on that earlier list after a failed check.
    use_list_from: str | None = None
    # this run only: marked datasets read the editions WRI's list names; Settings never change.
    switch_to_latest: bool = False


class YieldImportPreview(BaseModel):
    """The one analysis of a yield CSV: counts, the row lists and the refusals (a commit is refused while any)."""
    list_id: str
    matched: int
    unmatched: list[dict]
    invalid: list[dict]
    unfinished: list[dict]
    out_of_window: list[dict]
    new_years: list[int]
    replaced: int
    rows: list[dict]
    refusals: list[dict]
    can_commit: bool


class YieldImportCommitted(BaseModel):
    list_id: str
    written: int
    replaced: int
    new_years: list[int]


class RerunAccepted(BaseModel):
    list_id: str
    job_id: str
    name: str
    billed: list[str] = []
    list_check: ListCheck | None = Field(default=None, exclude_if=lambda value: value is None)


ListMeta.model_rebuild()


class ExportPermission(BaseModel):
    """The export chokepoint verdict, plus the computed/total counts it was decided on."""
    permitted: bool
    reason: str | None = None          # None | NOTHING_COMPUTED | LIST_NOT_FINISHED | LOCATION_NOT_FINISHED | LIST_NOT_FOUND
    list_status: str = "INCOMPLETE"
    computed: int | None = None
    total: int | None = None
    counts_trustworthy: bool = False

class UploadResult(ListMeta):
    """POST /api/lists response: the registered list row + synchronous-run provenance.
    Subclasses ListMeta so the shape is a superset of the GET /api/lists row."""
    run_id: str | None = None
    locations_ok: int | None = None
    locations_error: int | None = None


class RecordPreviewItem(BaseModel):
    load_order: int
    name: str
    status: Literal["ok", "error"]
    error_code: str | None = None
    explanation: str | None = None
    warnings: list[dict] | None = None


class UploadPreviewResponse(BaseModel):
    """POST /api/lists/preview response."""

    rows_in_file: int
    rows_parsed: int
    rows_dropped_pre_parse: int
    locations_ok: int
    locations_error: int
    records: list[RecordPreviewItem] = []


class FieldMapTarget(BaseModel):
    """One row of the manual field-map table."""

    target: str                       # plain-language target id (latitude, location_name, …)
    column: str | None = None         # the column that WILL BE USED at ingest
    method: Literal["exact", "normalized", "synonym", "override", "none"] = "none"
    sample_values: list[str] = []     # shown to the user as evidence of the match
    suggested_column: str | None = None
    required: bool = False
    group: str | None = None


class FieldMapSizeSuggestion(BaseModel):
    column: str
    kind: Literal["area", "radius"]


class FieldMapProposal(BaseModel):
    """POST /api/uploads/inspect response — what the ONE resolver proposes."""

    format: str
    supported: bool = True            # false is a defensive fallback for unregistered formats
    header: list[str] = []
    targets: list[FieldMapTarget] = []
    geometry_source: Literal["point", "wkt", "file"] | None = None
    notes: list[dict] = []
    sample_rows: list[list[str]] = []
    size_suggestion: FieldMapSizeSuggestion | None = None
    size_entry_enabled: bool = False  # false until size entry is enabled
    crop_yield_years: list[int] = []  # years of the `yield_YYYY` columns found; empty for a single `yield` column


class UploadJobAccepted(BaseModel):
    job_id: str
    list_id: str
    state: str = "queued"
    list_check: ListCheck | None = Field(default=None, exclude_if=lambda value: value is None)


class RecordReportItem(BaseModel):
    load_order: int
    name: str
    phase: Literal["parse", "analysis"]
    status: Literal["ok", "error"]
    error_code: str | None = None
    # Every code this record carries, in order. Omitted/None for an old row, which has only error_code.
    error_codes: list[str] | None = None
    # The standard number of `error_code` (app/results/queries.py:ERROR_CODES), served so the review screen
    # shows the same leading number as the CSV and the user guide without a second table in the browser.
    error_number: int | None = None
    # The standard number of each entry of `error_codes`, in the same order.
    error_numbers: list[int | None] | None = None
    explanation: str | None = None
    warnings: list[dict] | None = None


class AnalysisProgressItem(BaseModel):
    """One analysis pass of an upload: its completion by location (additive to records_processed/total)."""
    ids: list[str]
    label_keys: list[str]
    done: int = 0
    total: int = 0
    state: Literal["pending", "running", "done"] = "pending"


class UploadJobStatus(BaseModel):
    job_id: str
    state: Literal["queued", "parsing", "awaiting_window", "analysing", "awaiting_commit",
                   "registering", "done", "error"]
    records_total: int = 0
    records_processed: int = 0
    locations_ok: int | None = None
    locations_error: int | None = None
    report_ready: bool = False
    records: list[RecordReportItem] | None = None
    list_id: str | None = None
    run_id: str | None = None
    list_status: str | None = None
    computed: int | None = None
    total: int | None = None
    code: str | None = None
    message: str | None = None
    detail: dict | None = None
    analysis_progress: list[AnalysisProgressItem] = []
    progress_step: Literal["analysing", "saving", "committing"] | None = None
