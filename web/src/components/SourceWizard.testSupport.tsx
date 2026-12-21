// SPDX-License-Identifier: Apache-2.0
//
// Shared fixtures and helpers for the SourceWizard test files (cards, steps, controlMapping). The importing
// test file supplies the vi.mock of '../api/endpoints'.

import { vi, expect } from 'vitest';
import { fireEvent, waitFor, within } from '@testing-library/react';

import i18n from '../lib/i18n';
import type { DatasetVersionItem, S3CredentialCheckResult, SourceConfigItem, SourceDownloadJob, SourceProbeResult } from '../types/results';
import { AWS_KEY_ID_PREFIX, awsAccessKeyId } from '../test/fakeKeys';

import {
  adoptSourceFolder,
  checkS3Credential,
  getDatasetProfiles,
  getFsList,
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
  probeSourceSetting,
  putSourceSetting,
  readUpstreamManifest,
  selectSourceVersion,
  startSourceDownload,
} from '../api/endpoints';

export const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
export const ROOT = '/srv/state/datasets/gnw';
export const PIXEL_URI = 's3://gnw-monitoring-data/zarrs/pixel.area.v1.zarr';
export const INT_URI = 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr';

export const V1: DatasetVersionItem = {
  version_id: 'ver-pixel-1', cfg_key: 'pixel_area', origin: 'downloaded', state: 'ready', entry_name: 'pixel_area_zarr',
  upstream_location: PIXEL_URI, hash: 'h1', updatetime: '2026-03-14T00:00:00Z', local_path: `${ROOT}/pixel.area.v1.a.zarr`,
  copied_at: '2026-03-20T00:00:00Z', size: 4 * 1024 ** 3, files: 12, managed: true, under_root: true,
};
export const V2: DatasetVersionItem = { ...V1, version_id: 'ver-pixel-2', hash: 'h2', updatetime: '2026-07-12T00:00:00Z', local_path: `${ROOT}/pixel.area.v1.b.zarr`, copied_at: '2026-07-13T00:00:00Z' };
export const SEEN: DatasetVersionItem = { version_id: 'ver-pixel-up', cfg_key: 'pixel_area', origin: 'upstream', state: 'remote', entry_name: 'pixel_area_zarr', upstream_location: 's3://gnw-monitoring-data/zarrs/pixel.area.v0.zarr', updatetime: '2025-11-01T00:00:00Z', managed: false, under_root: false };

export const base = (key: string, over: Partial<SourceConfigItem>): SourceConfigItem => ({
  cfg_key: key, source_kind: 'local', location: `${ROOT}/${key}.zarr`, location_origin: 'store', credential_origin: 'none',
  credential_configured: false, username_configured: false, region: 'us-east-1', manifest_entry_name: `${key}_zarr`,
  upstream: { state: 'unknown_origin', entry_name: `${key}_zarr` }, versions: [], cadence: 'static', recommended_sourcing: 'download_local', ...over,
});
export const PIXEL = base('pixel_area', {
  location: V2.local_path!, selected_version: V2, versions: [V1, V2, SEEN], upstream: { state: 'current', entry_name: 'pixel_area_zarr' },
  local_copy: { destination: V2.local_path!, source_uri: PIXEL_URI, downloaded_at: V2.copied_at!, bytes_total: 4 * 1024 ** 3, files_total: 12 },
});
export const SBTN = base('sbtn_area', { selected_version: { ...V1, version_id: 'ver-sbtn-adopted', cfg_key: 'sbtn_area', origin: 'adopted', managed: false, under_root: false } });
export const JRC = base('jrc_area', { source_kind: 's3', location: 's3://gnw-monitoring-data/zarrs/jrc.area.v1.zarr', requester_pays: true, upstream: { state: 'check_failed', entry_name: 'jrc_area_zarr', failure_cause: 'network', checked_at: '2026-09-24T02:00:00Z' } });
export const INTDIST = base('int_dist', { source_kind: 's3', location: INT_URI, requester_pays: true, cadence: 'monthly', recommended_sourcing: 'read_s3', upstream: { state: 'current', entry_name: 'int_dist_zarr' } });
export const DRIVERS = base('tcl_drivers', { cadence: 'annual', upstream: { state: 'stale', entry_name: 'tcl_drivers_zarr' }, local_copy: { destination: `${ROOT}/tcl_drivers.zarr`, source_uri: 's3://x', downloaded_at: '2026-01-05T00:00:00Z', bytes_total: 1, files_total: 1 }, selected_version: { ...V1, version_id: 'ver-drv', cfg_key: 'tcl_drivers', updatetime: '2026-01-05T00:00:00Z' } });
export const TCLYEAR = base('tcl_year', { cadence: 'annual', location: '', upstream: null, selected_version: null });
export const ALL = [PIXEL, SBTN, JRC, INTDIST, DRIVERS, TCLYEAR];

export const FAKE_GOOD_ID = awsAccessKeyId('good');
export const FAKE_X_ID = awsAccessKeyId('x');
export const OK_CRED: S3CredentialCheckResult = { valid: true, outcome: 'ok', principal: 'user/luc-reader', account_last4: '4821', access_key_hint: AWS_KEY_ID_PREFIX + '…J7QF', credential_origin: 'store', aws_error_code: null };
export const NO_CRED: S3CredentialCheckResult = { valid: false, outcome: 'no_credential', principal: null, account_last4: null, credential_origin: 'none', aws_error_code: null };
export const probe = (over: Partial<SourceProbeResult>): SourceProbeResult => ({
  cfg_key: 'int_dist', outcome: 'ok', gate: 'none', source_kind: 's3', requester_pays: true, credential_origin: 'stored', credential_configured: true,
  detail_code: 'ok', probed_uri: INT_URI, region: 'us-east-1', request_payer_sent: true, aws_error_code: null, bucket_region: 'us-east-1', ...over,
});
export const MANIFEST_OK = {
  ok: true, manifest_uri: 's3://gnw-monitoring-data/post2020-manifest.json', read_at: '2026-09-24T02:00:00Z', version: 4,
  entries: ALL.map((s) => ({ cfg_key: s.cfg_key, entry_name: `${s.cfg_key}_zarr`, location: s.cfg_key === 'int_dist' ? INT_URI : `s3://gnw-monitoring-data/zarrs/${s.cfg_key}.zarr` })),
};
export const job = (over: Partial<SourceDownloadJob>): SourceDownloadJob => ({
  job_id: 'dl-1', cfg_key: 'int_dist', source_uri: INT_URI, destination: ROOT, state: 'running', bytes_total: 8 * 1024 ** 3, bytes_done: 2 * 1024 ** 3,
  files_total: 10, files_done: 2, error_code: null, created_at: null, updated_at: null, completed_at: null, acknowledged_cost: true, ...over,
});

export const writes = () => [putSourceSetting, selectSourceVersion, adoptSourceFolder, startSourceDownload].reduce((n, f) => n + vi.mocked(f).mock.calls.length, 0);
export const billedCalls = () => vi.mocked(readUpstreamManifest).mock.calls.length + vi.mocked(probeSourceSetting).mock.calls.length;

export const quiet = (sources: SourceConfigItem[] = ALL, cred: S3CredentialCheckResult = OK_CRED) => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSettings).mockResolvedValue({ sources } as any);
  vi.mocked(getSourceSize).mockImplementation(async (cfg_key: string) => ({ cfg_key, method: 'unknown', bytes: null, files: null, billed: false }));
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
  vi.mocked(getFsList).mockResolvedValue({ roots: ['/srv/state/datasets'], dir: null, parent: null, entries: [] });
  vi.mocked(checkS3Credential).mockResolvedValue(cred);
  vi.mocked(getDatasetProfiles).mockResolvedValue({ builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } }, profiles: [], active: null, state: 'none' } as any);
};

export const step = (dialog: HTMLElement) => dialog.getAttribute('data-step');
export const next = async (dialog: HTMLElement, key: string) => {
  const btn = within(dialog).getByTestId(`wizard-next-${key}`) as HTMLButtonElement;
  await waitFor(() => expect(btn.disabled).toBe(false));
  fireEvent.click(btn);
};
/** Step 1 opens with nothing picked: pick a path first */
export const pick = (dialog: HTMLElement, key: string, p: 'a' | 'b' | 'c') => fireEvent.click(within(dialog).getByTestId(`wizard-path-${p}-${key}`));
