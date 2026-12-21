// SPDX-License-Identifier: Apache-2.0
//
// The Settings page's API: basemap providers and credentials (status, store, probe, delete), the dataset sources
// (configuration, probes, local downloads, versions and updates), the local data copies, the memory settings and
// the dataset profiles. Every call goes through `fetchJson`.

import { fetchJson } from "./client";
import type {
  ProviderStatusList,
  StoreCredentialResult,
  ProviderProbeRequest,
  ProviderProbeResult,
  SourceConfigList,
  CredentialStatus,
  CredentialStatusList,
  CredentialStatusUpdate,
  CredentialRemoveResult,
  CredentialSourceUpdate,
  CredentialNamesUpdate,
  SourceConfigResult,
  SourceProbeRequest,
  SourceProbeResult,
  MemorySettingsResponse,
  MemorySettingsUpdate,
  LocalDataDeleteResult,
  FsListResponse,
  DownloadPreflightResponse,
  SourceSizeResponse,
  SourceDownloadJob,
  SourceDownloadRequest,
  SourceUpdatesResponse,
  SourceUpdatePlan,
  SourceUpdateAllResult,
  S3CredentialCheckRequest,
  S3CredentialSaveRequest,
  S3CredentialCheckResult,
  UpstreamReadRequest,
  UpstreamReadResult,
  DatasetVersionItem,
  SourceSelectRequest,
  SourceAdoptRequest,
  DatasetProfileList,
  ProfilePlan,
  ProfileApplyResult,
  ProfileSaveRequest,
} from "../types/results";
import type { VersionedLocalDataResponse } from "../types/versionHome";

export const getProviderSettings = () => fetchJson<ProviderStatusList>("/api/settings/providers");
export const putProviderCredential = (provider: string, body: { api_key: string; username?: string }) =>
  fetchJson<StoreCredentialResult>(`/api/settings/providers/${encodeURIComponent(provider)}`,
    { method: "PUT", body: JSON.stringify(body) });
// Basemap provider "Test connection": with a body it probes the card's values exactly as typed and persists
// nothing; without a body it probes the stored/resolved credential. The response is stable tokens only
// (outcome/detail_code/credential_origin); the UI translates them.
export const probeProviderCredential = (provider: string, body?: ProviderProbeRequest) =>
  fetchJson<ProviderProbeResult>(
    `/api/settings/providers/${encodeURIComponent(provider)}/probe`,
    body ? { method: 'POST', body: JSON.stringify(body) } : { method: 'POST' },
  );
export const getSourceSettings = () => fetchJson<SourceConfigList>('/api/settings/sources');
// Every credential's origin tier plus the master key; delete ONE encrypted-store entry.
export const getCredentialSettings = () => fetchJson<CredentialStatusList>('/api/settings/credentials');
export const deleteStoredCredential = (credential: string) =>
  fetchJson<CredentialStatus>(`/api/settings/credentials/${encodeURIComponent(credential)}`, { method: 'DELETE' });
// Choose the source for ONE credential: pin a source, or return to the Automatic order. The answer is the
// credential's new status plus whether the store still holds a copy that is NOT in use (an offer, never a delete).
export const putCredentialSource = (credential: string, body: CredentialSourceUpdate) =>
  fetchJson<CredentialStatusUpdate>(`/api/settings/credentials/${encodeURIComponent(credential)}/source`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
// The lookup names one named source reads for one credential (the WHOLE set, keyed by slot). Names only: the
// external store is never written, this changes which entry the app reads.
export const putCredentialNames = (credential: string, source: string, body: CredentialNamesUpdate) =>
  fetchJson<CredentialStatusUpdate>(
    `/api/settings/credentials/${encodeURIComponent(credential)}/names/${encodeURIComponent(source)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
export const resetCredentialNames = (credential: string, source: string) =>
  fetchJson<CredentialStatusUpdate>(
    `/api/settings/credentials/${encodeURIComponent(credential)}/names/${encodeURIComponent(source)}`,
    { method: 'DELETE' },
  );
// "Remove credential": the stored copy is dropped even when it is in use and is the last one set. The typed
// confirmation must equal the credential name exactly; the answer says what resolves it now (or none).
export const removeStoredCredential = (credential: string) =>
  fetchJson<CredentialRemoveResult>(`/api/settings/credentials/${encodeURIComponent(credential)}/remove`, {
    method: 'POST',
    body: JSON.stringify({ confirm: credential }),
  });
// The runtime-editable memory tree. GET returns the same payload the `/api/meta` builder
// publishes; PUT accepts exactly two optional keys (both independently omittable) and returns
// the freshly loaded payload. The surface renders what the API returns, with no optimistic
// local state.
export const getMemorySettings = () => fetchJson<MemorySettingsResponse>('/api/settings/memory');
export const putMemorySettings = (body: MemorySettingsUpdate) =>
  fetchJson<MemorySettingsResponse>('/api/settings/memory', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
// Settings "Local data": the inventory, the per-id delete and the live cache limit.
// Thin pass-throughs over the zarr store (`app/core/zarr_store.py`); the three routes add no store of their own.
export const getLocalData = () => fetchJson<VersionedLocalDataResponse>('/api/settings/local-data');
export const deleteLocalData = (ids: string[]) =>
  fetchJson<LocalDataDeleteResult>('/api/settings/local-data/delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
export const putLocalDataMaxSize = (max_gb: number) =>
  fetchJson<VersionedLocalDataResponse>('/api/settings/local-data/max-size', {
    method: 'PUT',
    body: JSON.stringify({ max_gb }),
  });

export const putSourceSetting = (
  cfgKey: string,
  body: {
    source_kind: 'local' | 'https' | 's3';
    location: string;
    requester_pays?: boolean;
    username?: string;
    secret?: string;
  },
) => fetchJson<SourceConfigResult>(`/api/settings/sources/${encodeURIComponent(cfgKey)}`,
  { method: 'PUT', body: JSON.stringify(body) });
// POST probe. Without a request body it probes the currently persisted source, so a user verifies
// what is actually saved, not what is typed into an unsaved form. With a body it probes the form's
// values, opened exactly as typed and never persisted, so "Test connection" is separate from
// "Save source" and a failed connection is never saved. The response is stable tokens only
// (outcome/detail_code); the UI translates them.
export const probeSourceSetting = (cfgKey: string, body?: SourceProbeRequest) =>
  fetchJson<SourceProbeResult>(
    `/api/settings/sources/${encodeURIComponent(cfgKey)}/probe`,
    body ? { method: 'POST', body: JSON.stringify(body) } : { method: 'POST' },
  );
// ── rooted browser, preflight, size, download jobs, update check ────
/** `scope='read'` (a folder the app only reads) also lists the read-only browse roots. */
export const getFsList = (dir?: string, scope: 'download' | 'read' = 'download') => {
  const query = [dir ? `dir=${encodeURIComponent(dir)}` : '', scope === 'read' ? 'scope=read' : ''].filter(Boolean).join('&');
  return fetchJson<FsListResponse>(`/api/settings/fs/list${query ? `?${query}` : ''}`);
};
export const getDownloadPreflight = (cfgKey: string, dir: string) =>
  fetchJson<DownloadPreflightResponse>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/download/preflight?dir=${encodeURIComponent(dir)}`);
/** `listing=true` is the explicit (billed) request; without it the answer is the manifest or unknown. */
export const getSourceSize = (cfgKey: string, listing: boolean) =>
  fetchJson<SourceSizeResponse>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/size${listing ? '?listing=1' : ''}`);
export const startSourceDownload = (cfgKey: string, body: SourceDownloadRequest) =>
  fetchJson<SourceDownloadJob>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/download`, { method: 'POST', body: JSON.stringify(body) });
export const getSourceDownload = (cfgKey: string) =>
  fetchJson<SourceDownloadJob | null>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/download`);
export const sourceDownloadAction = (cfgKey: string, jobId: string, action: 'pause' | 'resume' | 'cancel') =>
  fetchJson<SourceDownloadJob>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/download/${encodeURIComponent(jobId)}/${action}`, { method: 'POST' });
export const getSourceUpdates = (check: boolean, s3 = false, advance = false) => {
  const query = [check ? 'check=1' : '', s3 ? 's3=1' : '', advance ? 'advance=1' : ''].filter(Boolean).join('&');
  return fetchJson<SourceUpdatesResponse>(`/api/settings/sources/updates${query ? `?${query}` : ''}`);
};
// "Update all to latest": the plan is free (the recorded snapshot only); the action downloads only the
// confirmed local copies, with cost acknowledged.
export const getUpdatePlan = () => fetchJson<SourceUpdatePlan>('/api/settings/sources/update-plan');
export const postUpdateAll = (cfgKeys: string[]) =>
  fetchJson<SourceUpdateAllResult>('/api/settings/sources/update-all', {
    method: 'POST',
    body: JSON.stringify({ acknowledge_cost: true, cfg_keys: cfgKeys }),
  });
// Check credentials (AWS STS, free, bucket-independent): the typed pair (never persisted) or,
// without a body, the one shared S3 credential the chain resolves.
export const checkS3Credential = (body?: S3CredentialCheckRequest) =>
  fetchJson<S3CredentialCheckResult>(
    '/api/settings/credentials/s3/check',
    body ? { method: 'POST', body: JSON.stringify(body) } : { method: 'POST' },
  );
// The AWS card's Save: writes the one shared S3 credential to the encrypted store; answers its status
// (origin, store presence, stored access key id), never the secret.
export const putS3Credential = (body: S3CredentialSaveRequest) =>
  fetchJson<CredentialStatus>('/api/settings/credentials/s3', { method: 'PUT', body: JSON.stringify(body) });
// Read the WRI manifest: one billed GET (requester pays); refreshes every card's upstream line.
export const readUpstreamManifest = (body: UpstreamReadRequest) =>
  fetchJson<UpstreamReadResult>('/api/settings/upstream/manifest', { method: 'POST', body: JSON.stringify(body) });
// What analyses of one dataset read (latest remote S3, a retained version or a power-user folder)
// and adopting a folder already on disk. Neither issues a request to any bucket; nothing is written into a folder.
export const selectSourceVersion = (cfgKey: string, body: SourceSelectRequest) =>
  fetchJson<SourceConfigResult>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/select`, { method: 'POST', body: JSON.stringify(body) });
export const adoptSourceFolder = (cfgKey: string, body: SourceAdoptRequest) =>
  fetchJson<DatasetVersionItem>(`/api/settings/sources/${encodeURIComponent(cfgKey)}/adopt`, { method: 'POST', body: JSON.stringify(body) });
// Dataset config profiles. Save/rename/delete write the profile list only; resolve is a dry run;
// apply writes every dataset's source in one step (or nothing). None issues a request to any bucket.
const postProfiles = <T,>(path: string, body: unknown) =>
  fetchJson<T>(`/api/settings/profiles${path}`, { method: 'POST', body: JSON.stringify(body) });
export const getDatasetProfiles = () => fetchJson<DatasetProfileList>('/api/settings/profiles');
export const saveDatasetProfile = (body: ProfileSaveRequest) => postProfiles<DatasetProfileList>('', body);
export const renameDatasetProfile = (name: string, newName: string) =>
  postProfiles<DatasetProfileList>('/rename', { name, new_name: newName });
export const deleteDatasetProfile = (name: string) => postProfiles<DatasetProfileList>('/delete', { name });
export const resolveDatasetProfile = (name: string) => postProfiles<ProfilePlan>('/resolve', { name });
export const applyDatasetProfile = (name: string, acknowledgeCost: boolean) =>
  postProfiles<ProfileApplyResult>('/apply', { name, acknowledge_cost: acknowledgeCost });
