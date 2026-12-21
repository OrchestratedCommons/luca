// SPDX-License-Identifier: Apache-2.0
//
// The emissions-factor dataset cards: the six core cards first, then the heading "Emissions factor datasets" over the
// four emissions-factor cards (the same DatasetSourceCard), a not-configured card in the existing "Not set up yet" words
// whose Change opens the existing wizard, and the Pixel area card's "Used by" line (and no other card's).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import Settings from './Settings';
import i18n from '../lib/i18n';
import type { SourceConfigItem } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getProviderSettings: vi.fn(),
  getSourceSettings: vi.fn(),
  getCredentialSettings: vi.fn(async () => ({ master_key: { origin: 'none', path: null, beside_data: false }, credentials: [] })),
  getMemorySettings: vi.fn(),
  getSourceDownload: vi.fn(),
  getSourceUpdates: vi.fn(),
  getSourceSize: vi.fn(),
  getFsList: vi.fn(async () => undefined),
  checkS3Credential: vi.fn(async () => undefined),
  readUpstreamManifest: vi.fn(),
  getLocalData: vi.fn(() => Promise.reject(new Error('unmocked getLocalData'))),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import {
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceSize,
  getSourceUpdates,
} from '../api/endpoints';

const t = (key: string) => i18n.t(key, { ns: 'common' });
const CORE = ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year'];
const EF = ['filtered_tcl_year', 'emis_co2', 'emis_ch4', 'emis_n2o'];

const configured = (cfg_key: string, group?: 'emissions'): SourceConfigItem => ({
  cfg_key, group, configured: true, source_kind: 's3', location: `s3://bucket/${cfg_key}.zarr`, location_origin: 'config',
  credential_origin: 'none', credential_configured: false, username_configured: false,
});
const notConfigured = (cfg_key: string): SourceConfigItem => ({
  cfg_key, group: 'emissions', configured: false, cadence: 'annual', recommended_sourcing: 'download_local', credential_origin: 'none', credential_configured: false, username_configured: false,
});

describe('emissions-factor dataset cards', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as never);
    vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
    vi.mocked(getSourceSize).mockResolvedValue({ cfg_key: 'x', method: 'unknown', bytes: null, files: null, billed: false } as never);
    vi.mocked(getSourceDownload).mockResolvedValue(null);
    vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
    vi.mocked(getSourceSettings).mockResolvedValue({ sources: [...CORE.map((k) => configured(k)), ...EF.map(notConfigured)] } as never);
  });

  it('renders the six cards, then the heading, then the four emissions-factor cards', async () => {
    render(<Settings />);
    const core = await screen.findByTestId('source-cards');
    const heading = await screen.findByTestId('source-group-emissions');
    const ef = screen.getByTestId('source-cards-emissions');
    expect(heading.textContent).toBe('Emissions factor datasets');
    expect(within(core).getAllByTestId(/^source-card-[a-z0-9_]+$/).map((e) => e.dataset.testid)).toEqual(CORE.map((k) => `source-card-${k}`));
    expect(within(ef).getAllByTestId(/^source-card-[a-z0-9_]+$/).map((e) => e.dataset.testid)).toEqual(EF.map((k) => `source-card-${k}`));
    // the order on the page: core grid, heading, emissions grid
    expect(core.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(ef) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a not-configured card reads "Not set up yet" with its description, and no status word', async () => {
    render(<Settings />);
    const card = await screen.findByTestId('source-card-emis_co2');
    expect(within(card).getByTestId('source-using-emis_co2').textContent).toBe(t('settings.card.notSetUp'));
    expect(within(card).getByTestId('source-about-emis_co2').textContent).toBe(t('settings.datasetAbout.emis_co2'));
    expect(within(card).queryByTestId('source-status-word-emis_co2')).toBeNull();
    expect(within(card).getByTestId('source-card-name-emis_co2').textContent).toBe('Gross CO2 emissions from tree-cover loss');
  });

  it('Change on a not-configured card opens the existing wizard for that dataset, recommending the download', async () => {
    render(<Settings />);
    fireEvent.click(await screen.findByTestId('source-change-emis_n2o'));
    expect(await screen.findByRole('heading', { level: 2, name: /Gross N2O emissions from tree-cover loss/ })).toBeTruthy();
    expect((await screen.findByTestId('wizard-path-b-emis_n2o-recommended')).textContent).toBe(t('settings.wizard.recommended'));
    expect(screen.queryByTestId('wizard-path-a-emis_n2o-recommended')).toBeNull();
  });

  it('a not-configured card with an entry name and a stored manifest reads "Not checked"', async () => {
    vi.mocked(getSourceSettings).mockResolvedValue({
      sources: [...CORE.map((k) => configured(k)), ...EF.map((k) => (k === 'emis_co2'
        ? { ...notConfigured(k), cadence: 'annual', recommended_sourcing: 'download_local', manifest_entry_name: 'emis_co2_zarr',
            manifest_location: 's3://wri/emis_co2.zarr', upstream: { state: 'not_checked', entry_name: 'emis_co2_zarr' } }
        : notConfigured(k)))],
    } as never);
    render(<Settings />);
    const card = await screen.findByTestId('source-card-emis_co2');
    expect(within(card).getByTestId('source-using-emis_co2').textContent).toBe(t('settings.card.notSetUp'));
    expect(within(card).getByTestId('source-status-word-emis_co2').textContent).toBe(t('settings.card.statusNotChecked'));
    expect(within(screen.getByTestId('source-card-emis_ch4')).queryByTestId('source-status-word-emis_ch4')).toBeNull();
  });

  it('only the Pixel area card says it is also used by the emissions factor analysis', async () => {
    render(<Settings />);
    const used = await screen.findAllByTestId(/^source-used-by-/);
    expect(used.map((e) => e.dataset.testid)).toEqual(['source-used-by-pixel_area']);
    expect(used[0].textContent).toBe('Used by: Post-2020 analysis, Emissions factor');
  });
});
