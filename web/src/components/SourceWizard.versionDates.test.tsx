// SPDX-License-Identifier: Apache-2.0
//
// Version dates render through day(), and "See versions" focuses the dataset heading.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Fragment } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Settings from './Settings';
import SettingsVersionGroup from './SettingsVersionGroup';
import { openWizard } from '../test/settingsSources';
import { AWS_KEY_ID_PREFIX } from '../test/fakeKeys';
import type { DatasetVersionItem, S3CredentialCheckResult, SourceConfigItem } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  deleteStoredCredential: vi.fn(),
  putProviderCredential: vi.fn(),
  putSourceSetting: vi.fn(),
  probeSourceSetting: vi.fn(),
  probeProviderCredential: vi.fn(),
  getMemorySettings: vi.fn(),
  putMemorySettings: vi.fn(),
  getFsList: vi.fn(),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(),
  checkS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
  getUpdatePlan: vi.fn(async () => ({ checked_at: null, datasets: [] })),
  postUpdateAll: vi.fn(),
  resolveDatasetProfile: vi.fn(),
  applyDatasetProfile: vi.fn(),
  saveDatasetProfile: vi.fn(),
  renameDatasetProfile: vi.fn(),
  deleteDatasetProfile: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  checkS3Credential,
  getDatasetProfiles,
  getFsList,
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
} from '../api/endpoints';

const ROOT = '/srv/state/datasets/gnw';
const PIXEL_URI = 's3://gnw-monitoring-data/zarrs/pixel.area.v1.zarr';
const V1: DatasetVersionItem = {
  version_id: 'ver-pixel-1', cfg_key: 'pixel_area', origin: 'downloaded', state: 'ready', entry_name: 'pixel_area_zarr',
  upstream_location: PIXEL_URI, hash: 'h1', updatetime: '2026-03-14T00:00:00Z', local_path: `${ROOT}/pixel.area.v1.a.zarr`,
  copied_at: '2026-03-20T00:00:00Z', size: 4 * 1024 ** 3, files: 12, managed: true, under_root: true,
};
const V2: DatasetVersionItem = { ...V1, version_id: 'ver-pixel-2', hash: 'h2', updatetime: '2026-07-12T00:00:00Z', local_path: `${ROOT}/pixel.area.v1.b.zarr`, copied_at: '2026-07-13T00:00:00Z' };
const SEEN: DatasetVersionItem = { version_id: 'ver-pixel-up', cfg_key: 'pixel_area', origin: 'upstream', state: 'remote', entry_name: 'pixel_area_zarr', upstream_location: 's3://gnw-monitoring-data/zarrs/pixel.area.v0.zarr', updatetime: '2025-11-01T00:00:00Z', managed: false, under_root: false };

const base = (key: string, over: Partial<SourceConfigItem>): SourceConfigItem => ({
  cfg_key: key, source_kind: 'local', location: `${ROOT}/${key}.zarr`, location_origin: 'store', credential_origin: 'none',
  credential_configured: false, username_configured: false, region: 'us-east-1', manifest_entry_name: `${key}_zarr`,
  upstream: { state: 'unknown_origin', entry_name: `${key}_zarr` }, versions: [], cadence: 'static', recommended_sourcing: 'download_local', ...over,
});
const PIXEL = base('pixel_area', {
  location: V2.local_path!, selected_version: V2, versions: [V1, V2, SEEN], upstream: { state: 'current', entry_name: 'pixel_area_zarr' },
  local_copy: { destination: V2.local_path!, source_uri: PIXEL_URI, downloaded_at: V2.copied_at!, bytes_total: 4 * 1024 ** 3, files_total: 12 },
});
const ALL = [PIXEL];
const OK_CRED: S3CredentialCheckResult = { valid: true, outcome: 'ok', principal: 'user/luc-reader', account_last4: '4821', access_key_hint: AWS_KEY_ID_PREFIX + '…J7QF', credential_origin: 'store', aws_error_code: null };
const GROUP_PROPS = {
  dataset: { cfg_key: 'pixel_area', map_layer: null, configured: true, current_listed: true, versions: [], lists_unrecorded: [] },
  index: 0, entries: {}, entryIndex: () => 0, listsState: 'ok' as const, selected: new Set<string>(), busy: false,
  reasonLine: () => null, onToggle: () => {}, onToggleAll: () => {}, openChip: null, onChip: () => {},
};
const quiet = (sources: SourceConfigItem[] = ALL, cred: S3CredentialCheckResult = OK_CRED) => {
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

const next = async (dialog: HTMLElement, key: string) => {
  const btn = within(dialog).getByTestId(`wizard-next-${key}`) as HTMLButtonElement;
  await waitFor(() => expect(btn.disabled).toBe(false));
  fireEvent.click(btn);
};
/** Step 1 opens with nothing picked: pick a path first */
const pick = (dialog: HTMLElement, key: string, p: 'a' | 'b' | 'c') => fireEvent.click(within(dialog).getByTestId(`wizard-path-${p}-${key}`));

describe('version dates and See versions', () => {
  beforeEach(() => { vi.resetAllMocks(); quiet(); });

  it('card using line uses day()', async () => {
    render(<Settings />);
    expect((await screen.findByTestId('source-using-pixel_area')).textContent).toBe('Using: a copy on this computer, from 2026-07-12');
  });

  it('wizard copy line uses day()', async () => {
    render(<Settings />);
    const dialog = await openWizard('pixel_area');
    pick(dialog, 'pixel_area', 'b');
    await next(dialog, 'pixel_area');
    const group = within(dialog).getByTestId('version-select-pixel_area');
    expect(within(group).getByText('Copy of 2026-03-14 - already on this computer, free')).toBeTruthy();
  });

  it('see versions focuses the dataset heading', async () => {
    render(<Fragment><Settings /><SettingsVersionGroup {...GROUP_PROPS} /></Fragment>);
    await screen.findByTestId('source-see-versions-pixel_area');
    const h4 = document.getElementById('versions-pixel_area');
    expect(h4?.tagName).toBe('H4');
    expect(h4?.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(screen.getByTestId('source-see-versions-pixel_area'));
    expect(document.activeElement).toBe(h4);
  });

  it('see versions falls back to the Local data title when the dataset heading is absent', async () => {
    render(<Settings />);
    await screen.findByTestId('source-see-versions-pixel_area');
    expect(document.getElementById('versions-pixel_area')).toBeNull();
    fireEvent.click(screen.getByTestId('source-see-versions-pixel_area'));
    expect(document.activeElement?.id).toBe('local-data-title');
  });
});
