// SPDX-License-Identifier: Apache-2.0

import type { DatasetVersionItem } from './resultsVersions';
import type { RerunListCheckCost } from './results';

export type CredentialKind = 'identifier' | 'authenticator';
export type CredentialSource = 'none' | 'env' | 'docker_secret' | 'credential_manager' | 'store';
export type CredentialReason = 'key_unreadable';

export interface IdentifierFieldDescriptor {
  kind: 'identifier';
  source: CredentialSource;
  disabled_reason: CredentialReason | null;
  value: string | null;
}

export interface AuthenticatorFieldDescriptor {
  kind: 'authenticator';
  source: CredentialSource;
  disabled_reason: CredentialReason | null;
}

// The axes stay orthogonal: kind, source and disabled_reason are three independent facts.
// Do NOT flatten them into one status enum (ok | masked | unconfigured | error): a
// configured-but-dark identifier is kind=identifier AND source=store AND disabled_reason present
// at once, and no single enum value carries all three.
export type CredentialFieldDescriptor =
  | IdentifierFieldDescriptor
  | AuthenticatorFieldDescriptor;

export interface ProviderStatus {
  provider: string;
  needs_username: boolean;
  configured: boolean;
  username_configured: boolean;
  // Optional: a missing descriptor renders as masked (see Settings.tsx).
  credential?: CredentialFieldDescriptor;
  /** The encrypted store's username for a username provider (Planet pre-fills it); never the key. */
  stored_username?: string | null;
}

export interface ProviderStatusList {
  providers: ProviderStatus[];
}

export interface StoreCredentialResult {
  provider: string;
  configured: boolean;
  message: string | null;
}

export type SourceKind = 'local' | 'https' | 's3';
export type SourceLocationOrigin = 'store' | 'config' | 'default';
// 'form': a probe opened the credential typed into the form (nothing is stored)
export type SourceCredentialOrigin =
  | 'none'
  | 'ambient'
  | 'config'
  | 'env'
  | 'docker_secret'
  | 'credential_manager'
  | 'stored'
  | 'form';

/** The optional probe body: the form's values, opened as typed and never persisted. */
export interface SourceProbeRequest {
  source_kind: SourceKind;
  location: string;
  requester_pays?: boolean;
  username?: string;
  secret?: string;
}

/** The local copy a dataset reads from after a completed download. */
export interface LocalCopySummary {
  destination: string | null;
  source_uri: string | null;
  downloaded_at: string | null;
  bytes_total: number;
  files_total: number;
}

export interface SourceConfigItem {
  cfg_key: string;
  /** false for an optional dataset with no source yet (it then carries no source_kind / location). */
  configured?: boolean;
  /** "emissions" for the emissions-factor datasets (own heading on the page); absent for the six core ones. */
  group?: 'emissions';
  source_kind?: SourceKind;
  location?: string;
  location_origin?: SourceLocationOrigin;
  credential_origin: SourceCredentialOrigin;
  credential_configured: boolean;
  username_configured: boolean;
  /** The stored access key ID (an identifier, shown unmasked), never the secret. */
  username?: string | null;
  requester_pays?: boolean;
  local_copy?: LocalCopySummary | null;
  /** The AWS region an S3 read of this dataset uses (from config). */
  region?: string | null;
  /** the dataset's WRI manifest entry and its location in the latest manifest read (the S3 prefill; free to list) */
  manifest_entry_name?: string | null;
  manifest_location?: string | null;
  /** WRI's published S3 location for a dataset its manifest does not list (never a manifest value; no currency) */
  published_location?: string | null;
  manifest_read_at?: string | null;
  /** The edition's one date (YYYY-MM-DD) from the server's edition_date rule; null = not known. */
  edition_date?: string | null;
  /** The card's currency against the WRI manifest. */
  upstream?: UpstreamStatus | null;
  /** The version analyses read now, the versions retained, and what Latest (remote S3) reads. */
  selected_version?: DatasetVersionItem | null;
  versions?: DatasetVersionItem[];
  latest_remote_location?: string | null;
  /** The update cadence and the recommended sourcing it implies (never a forced switch). */
  cadence?: 'static' | 'annual' | 'quarterly' | 'monthly' | null;
  recommended_sourcing?: 'download_local' | 'read_s3' | null;
}

/** One dataset version known to the app. `managed` is true only for a copy the app downloaded. */
export type DatasetVersionOrigin = 'downloaded' | 'adopted' | 'user_designated' | 'upstream';
export interface SourceSelectRequest {
  target: 'latest_s3' | 'version' | 'folder';
  version_id?: string;
  path?: string;
  acknowledge_cost?: boolean;
}
export interface SourceAdoptRequest { path: string; link: boolean }

// Dataset config profiles (server: app/core/profiles.py validates every payload)
export interface ProfileDatasetEntry {
  source_kind: 'local' | 's3';
  version: string | null; // a registry version id, 'latest', or null (= the location itself)
  location: string | null;
  region: string | null;
}
export interface ProfilePayload {
  kind: string;
  version: number;
  as_of: string | null;
  datasets: Record<string, ProfileDatasetEntry>;
}
export interface DatasetProfile { name: string; payload: ProfilePayload; saved_at?: string | null }
export interface ProfileActive {
  name: string;
  applied_at: string | null;
  as_of: string | null;
  resolved: Record<string, { source_kind: string; location: string; version_id: string | null; updatetime: string | null }>;
}
export interface DatasetProfileList {
  builtin: DatasetProfile;
  profiles: DatasetProfile[];
  active: ProfileActive | null;
  state: 'applied' | 'modified' | 'none';
  /** The most one WRI-list read can cost, from the server's configured cost model. */
  list_check_cost?: RerunListCheckCost | null;
}
export interface ProfilePlanItem {
  target: 'local' | 's3' | 'folder';
  location: string;
  version_id: string | null;
  updatetime: string | null;
  /** The edition's one date (YYYY-MM-DD) from the server's edition_date rule; null = not known. */
  edition_date?: string | null;
  billed: boolean;
  note: string | null;
}
export interface ProfilePlan {
  as_of: string | null;
  datasets: Record<string, ProfilePlanItem>;
  refused: Record<string, string>;
  billed: string[];
  /** Datasets the server leaves unchanged while using a setup, keyed by cfg_key, with a reason code. */
  skipped?: Record<string, string>;
}
export interface ProfileApplyResult { plan: ProfilePlan; active: ProfileActive }
export interface ProfileSaveRequest { name: string; as_of?: string | null }

/** The eight currency states (the only vocabulary the status line may use). */
export type UpstreamState =
  | 'current'
  | 'stale'
  | 'moved'
  | 'not_checked'
  | 'unknown_origin'
  | 'check_failed'
  | 'no_manifest_match'
  | 'scan_pending';
export interface UpstreamStatus {
  state: UpstreamState;
  entry_name?: string | null;
  entry_location?: string | null;
  entry_updatetime?: string | null;
  recorded_location?: string | null;
  checked_at?: string | null;
  failure_cause?: string | null;
}

/** Check credentials — AWS STS GetCallerIdentity: free, bucket-independent; never the secret or the whole account id. */
export interface S3CredentialCheckRequest { username?: string; secret?: string }
/** The AWS card's Save: both halves of the one shared S3 credential. */
export interface S3CredentialSaveRequest { username: string; secret: string }
export type S3CredentialCheckOutcome =
  | 'ok' | 'credentials' | 'no_credential' | 'decrypt_failed' | 'unreachable' | 'timed_out' | 'aws_error'
  // a BLOCKED credential: the same refusal token GET /settings/credentials reports, never a generic failure
  | 'pinned_source_not_set' | 'pinned_source_incomplete' | 'pinned_source_unavailable'
  | 'pinned_source_unreadable' | 'pinned_source_unknown' | 'could_not_look';
export interface S3CredentialCheckResult {
  valid: boolean;
  outcome: S3CredentialCheckOutcome;
  aws_error_code?: string | null;
  principal?: string | null;
  account_last4?: string | null;
  access_key_hint?: string | null;
  credential_origin: 'none' | 'env' | 'docker_secret' | 'credential_manager' | 'store' | 'form';
}

/** The WRI manifest read — ONE billed GET on a requester-pays bucket. */
export interface UpstreamReadRequest { acknowledge_requester_pays: boolean; username?: string; secret?: string }
export interface UpstreamEntryItem { cfg_key: string; entry_name: string; location?: string | null; updatetime?: string | null }
export interface UpstreamReadResult {
  ok: boolean;
  manifest_uri: string;
  read_at?: string | null;
  version?: number | string | null;
  entries: UpstreamEntryItem[];
  cause?: string | null;
  aws_error_code?: string | null;
}

// ── Rooted file browser, download preflight, size, download jobs and update check ────
export interface FsEntry { name: string; path: string }
/** `read_only_roots` = the subset of `roots` that is a read-only browse root (listed for scope=read only) */
export interface FsListResponse {
  roots: string[];
  read_only_roots?: string[];
  /** A typed Windows drive path reads as `<drive_mount_root>/<letter>/...` (null: not a POSIX server) */
  drive_mount_root?: string | null;
  dir: string | null;
  parent: string | null;
  entries: FsEntry[];
}
export interface DownloadPreflightResponse { dir: string; exists: boolean; is_dir: boolean | null; writable: boolean; free_bytes: number | null }
export interface SourceSizeResponse { cfg_key: string; method: 'manifest' | 'listing' | 'unknown'; bytes: number | null; files: number | null; billed: boolean }
export interface SourceDownloadRequest { destination: string; acknowledge_cost: boolean }
export type SourceDownloadState = 'queued' | 'running' | 'pausing' | 'paused' | 'cancelling' | 'cancelled' | 'interrupted' | 'failed' | 'done';
export interface SourceDownloadJob {
  job_id: string;
  cfg_key: string;
  source_uri: string;
  destination: string;
  state: SourceDownloadState;
  bytes_total: number;
  bytes_done: number;
  files_total: number;
  files_done: number;
  error_code: string | null;
  created_at: string | null;
  updated_at: string | null;
  completed_at: string | null;
  acknowledged_cost: boolean;
}
export interface SourceUpdateEntry {
  cfg_key: string;
  local_downloaded_at: string | null;
  local_bytes: number;
  source_uri: string | null;
  /** The copy's currency state against its manifest entry */
  state: UpstreamState;
  changed: boolean | null;
  entry_location?: string | null;
  entry_updatetime?: string | null;
  failure_cause?: string | null;
  error_code: string | null;
  /** Present only for an S3 dataset covered by `s3=1`. */
  source_kind?: 's3' | null;
  /** With `s3=1`, whether a newer edition moves the dataset on the next run or the chosen edition stays. */
  moves_on_next_run?: boolean | null;
}
export interface SourceUpdatesResponse {
  checked_at: string | null;
  checked: boolean;
  datasets: SourceUpdateEntry[];
  /** The `s3=1` body always carries all three list fields; the old body omits them. */
  list_ok?: boolean | null;
  list_read_at?: string | null;
  list_failure_cause?: string | null;
}
/** "Update all to latest": local copies only, never a duplicate download. */
export type SourceUpdateSkipReason = 'up_to_date' | 'not_checked' | 'same_version_on_disk' | 'download_active' | 'no_destination';
export interface SourceUpdatePlanItem {
  cfg_key: string;
  state: UpstreamState;
  action: 'download' | 'skip';
  reason: SourceUpdateSkipReason | null;
  destination: string | null;
  version_id: string;
  updatetime: string | null;
  copied_at: string | null;
  bytes: number;
  entry_location: string | null;
  entry_updatetime: string | null;
  duplicate_version_id: string | null;
}
export interface SourceUpdatePlan { checked_at: string | null; datasets: SourceUpdatePlanItem[] }
export interface SourceUpdateAllResult { plan: SourceUpdatePlan; started: SourceDownloadJob[]; refused: Record<string, string> }

export interface SourceConfigList {
  sources: SourceConfigItem[];
}

export interface SourceConfigResult {
  source: SourceConfigItem;
}

export type SourceProbeOutcome =
  | 'ok'
  | 'gate2_requester_pays_disabled'
  | 'gate1_unauthorized'
  | 'gate1_no_credential'
  | 'gate1_decrypt_failed'
  | 'unreachable'
  | 'not_a_zarr_store'
  | 'timed_out'
  // The location check's named causes (an AWS error code each)
  | 'gate1_invalid_credential'
  | 'location_not_found'
  | 'region_mismatch'
  | 'permission_denied'
  | 'aws_error';

export type SourceProbeGate = 'none' | '1' | '2';

export interface SourceProbeResult {
  cfg_key: string;
  outcome: SourceProbeOutcome;
  gate: SourceProbeGate;
  source_kind: SourceKind;
  requester_pays?: boolean;
  credential_origin: SourceCredentialOrigin;
  credential_configured: boolean;
  detail_code: string;
  /** What was probed, never the credential */
  probed_uri?: string | null;
  region?: string | null;
  request_payer_sent?: boolean | null;
  aws_error_code?: string | null;
  bucket_region?: string | null;
}

// ── Basemap provider credential probe (Settings "Test connection") ───
// Mirrors app/api/schemas.py ProviderProbeResult: a CLOSED outcome vocabulary and no
// message/free-text field, so the UI renders the reason from the token through the
// settings.* locale keys and an upstream error string can never reach the DOM.
export type ProviderProbeOutcome =
  | 'ok'
  | 'unauthorized'
  | 'unreachable'
  | 'timed_out'
  | 'misconfigured'
  | 'not_configured'
  // The provider is turned OFF in this server's configuration (maps.cdse_enabled): a statement about the
  // config, not about the credential, so it is its own outcome and never 'misconfigured'.
  | 'disabled';

/** 'form': the probe carried the value typed into the card, not a stored one. */
export type ProviderCredentialOrigin =
  | 'none'
  | 'env'
  | 'docker_secret'
  | 'credential_manager'
  | 'store'
  | 'form';

// ── Per credential: the tier in use, and the master key's origin (mirrors schemas.py). ─────
// No field carries a secret; the only value is the stored AWS access key ID.
export type MasterKeyOrigin = 'env' | 'docker_secret' | 'keyfile' | 'generated' | 'os_store' | 'invalid' | 'none';

export interface MasterKeyStatus {
  origin: MasterKeyOrigin;
  path: string | null;
  beside_data: boolean;
  /** HOST FACT: is there an OS credential store this build can reach at all? The master-key wording follows
   *  this capability, never a guess about the operating system. */
  os_store_available?: boolean;
  os_store_detail?: 'no_powershell' | 'disabled_by_env' | null;
}

/** The four states a source answers with (mirrors credsources.SourceState): the two middle ones are never
 *  merged, because "could not check" is not "not set". */
export type CredentialSourceState = 'set' | 'not_set' | 'could_not_look' | 'unavailable';
export type CredentialSourceMode = 'auto' | 'pinned' | 'locked';
export type CredentialResolutionState = 'ok' | 'warning' | 'blocked';

/** One lookup slot of one source for one credential: the names read NOW, the shipped/config DEFAULTS (what
 *  "Reset to default" restores) and whether Settings may change them. Names only, never a value. */
export interface CredentialNameSlot {
  slot: string;
  names: string[];
  defaults: string[];
  editable: boolean;
}

/** One source's row in the Settings table. A source that does not apply is still listed (applies=false,
 *  detail="not_applicable"), so the set of possible sources stays complete. */
export interface CredentialSourceRow {
  id: CredentialSource;
  label_key: string;
  writable: boolean;
  applies: boolean;
  state: CredentialSourceState;
  detail: string | null;
  names: string[];
  name_slots: CredentialNameSlot[];
  in_use: boolean;
  can_use: boolean;
  can_delete: boolean;
}

/** A higher source the Automatic walk could not check: the page says WHY it is using a lower one. */
export interface CredentialSkippedSource {
  source: CredentialSource;
  detail: string | null;
}

export interface CredentialStatus {
  credential: string;
  category: 'basemap' | 'dataset_source';
  // the source choice: deployer lock > user pin > Automatic
  mode: CredentialSourceMode;
  pinned_source: string | null;
  locked_source: string | null;
  effective_source: CredentialSource;
  resolution: CredentialResolutionState;
  resolution_token: string | null;
  skipped: CredentialSkippedSource[];
  sources: CredentialSourceRow[];
  // kept for one release (design section 13); `origin` == effective_source
  origin: CredentialSource;
  store_present: boolean;
  store_shadowed: boolean;
  stored_identifier?: string | null;
}

/** A source change's answer: the credential's status plus whether the store now holds a copy that is NOT in
 *  use (the page offers to delete it; nothing is deleted by the switch itself). */
export interface CredentialStatusUpdate extends CredentialStatus {
  store_copy_deletable: boolean;
}

/** "Remove credential"'s answer: what the credential resolves from NOW (`effective_source`/`resolution` say
 *  it; `none` + `ok` means it is unset), never a value. */
export interface CredentialRemoveResult extends CredentialStatusUpdate {
  removed: boolean;
}

export interface CredentialSourceUpdate {
  mode: 'auto' | 'pinned';
  source?: string;
}

export interface CredentialNamesUpdate {
  names: Record<string, string[]>;
}

export interface CredentialStatusList {
  master_key: MasterKeyStatus;
  credentials: CredentialStatus[];
}

export interface ProviderProbeRequest {
  api_key?: string;
  username?: string;
}

export interface ProviderProbeResult {
  provider: string;
  outcome: ProviderProbeOutcome;
  detail_code: string;
  credential_origin: ProviderCredentialOrigin;
}
