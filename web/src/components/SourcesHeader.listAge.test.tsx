// SPDX-License-Identifier: Apache-2.0
//
// The Settings list currency wording: the header names the WRI list date and its age (amber after 7 days), cards
// say Newest under an applied Latest setup or Matches with the date and age otherwise, each card names its edition
// date, Check for updates sends the advance flag (page-open stays check-only), and the local-copies button is
// renamed in all five locales.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import Settings from './Settings';
import SourcesHeader from './SourcesHeader';
import i18n from '../lib/i18n';
import { ageOf } from '../lib/dataUsed';
import type { DatasetProfileList, SourceConfigItem, SourceUpdatePlan } from '../types/results';
import en from '../locales/en/common.json';
import es from '../locales/es/common.json';
import fr from '../locales/fr/common.json';
import id from '../locales/id/common.json';
import pt from '../locales/pt/common.json';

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
  getFsList: vi.fn(async () => undefined),
  getDownloadPreflight: vi.fn(),
  getSourceSize: vi.fn(async () => undefined),
  startSourceDownload: vi.fn(),
  getSourceDownload: vi.fn(),
  sourceDownloadAction: vi.fn(),
  getSourceUpdates: vi.fn(),
  getUpdatePlan: vi.fn(),
  postUpdateAll: vi.fn(),
  checkS3Credential: vi.fn(),
  readUpstreamManifest: vi.fn(),
  selectSourceVersion: vi.fn(),
  adoptSourceFolder: vi.fn(),
  getDatasetProfiles: vi.fn(),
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
  getMemorySettings,
  getProviderSettings,
  getSourceDownload,
  getSourceSettings,
  getSourceUpdates,
  getUpdatePlan,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const ROOT = '/srv/state/datasets/gnw';
const src = (key: string, over: Partial<SourceConfigItem> = {}): SourceConfigItem => ({
  cfg_key: key, source_kind: 'local', location: `${ROOT}/${key}.zarr`, location_origin: 'store', credential_origin: 'none',
  credential_configured: false, username_configured: false, manifest_entry_name: `${key}_zarr`,
  upstream: { state: 'current', entry_name: `${key}_zarr` }, versions: [], cadence: 'static', recommended_sourcing: 'download_local', ...over,
});
const PLAN_NONE: SourceUpdatePlan = { checked_at: '2026-09-24T02:00:00Z', datasets: [] };
const profileList = (name: string | null, state: DatasetProfileList['state']): DatasetProfileList => ({
  builtin: { name: '__latest__', payload: { kind: 'p', version: 1, as_of: null, datasets: {} } },
  profiles: [], active: name ? { name, applied_at: '2026-12-10T08:00:00Z', as_of: null, resolved: {} } : null,
  state,
}) as DatasetProfileList;

const daysAgo = (days: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return `${d.toISOString().slice(0, 10)}T08:00:00Z`;
};

const quiet = (sources: SourceConfigItem[], profile: DatasetProfileList = profileList(null, 'none')) => {
  vi.mocked(getProviderSettings).mockResolvedValue({ providers: [] } as any);
  vi.mocked(getMemorySettings).mockRejectedValue(new Error('no memory in this test'));
  vi.mocked(getSourceSettings).mockResolvedValue({ sources } as any);
  vi.mocked(getSourceDownload).mockResolvedValue(null);
  vi.mocked(getSourceUpdates).mockResolvedValue({ checked_at: null, checked: true, datasets: [] });
  vi.mocked(getUpdatePlan).mockResolvedValue(PLAN_NONE);
  vi.mocked(checkS3Credential).mockResolvedValue({ valid: true, outcome: 'ok', credential_origin: 'store' } as any);
  vi.mocked(getDatasetProfiles).mockResolvedValue(profile);
};

describe('Settings list age, card wording and edition', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await i18n.changeLanguage('en');
  });

  it('T1 header: a 16-day-old list shows its age in the amber class; 7 days shows no amber; never read stays unchanged', async () => {
    const old = daysAgo(16);
    quiet([src('pixel_area', { manifest_read_at: old })]);
    const first = render(<Settings />);
    const oldLine = await screen.findByTestId('list-read');
    await waitFor(() => expect(oldLine.textContent).toBe(t('settings.header.listReadOn', { date: old.slice(0, 10), age: ageOf(t, old).text })));
    expect(oldLine.className).toMatch(/\bis-old\b/);
    expect(oldLine.className).toMatch(/\bis-amber\b/);
    expect(oldLine.getAttribute('data-old')).toBe('true');
    first.unmount();

    const seven = daysAgo(7);
    quiet([src('pixel_area', { manifest_read_at: seven })]);
    const second = render(<Settings />);
    const sevenLine = await screen.findByTestId('list-read');
    await waitFor(() => expect(sevenLine.textContent).toBe(t('settings.header.listReadOn', { date: seven.slice(0, 10), age: ageOf(t, seven).text })));
    expect(sevenLine.className).not.toMatch(/\bis-old\b/);
    expect(sevenLine.className).not.toMatch(/\bis-amber\b/);
    expect(sevenLine.getAttribute('data-old')).toBeNull();
    second.unmount();

    quiet([src('pixel_area')]);
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('list-read').textContent).toBe(t('settings.header.listNeverRead')));
  });

  it('T2 cards: applied Latest current reads Newest; a saved setup reads Matches with age; a newer card stays Newer', async () => {
    const readAt = daysAgo(3);
    const date = readAt.slice(0, 10);
    const age = ageOf(t, readAt).text;

    quiet([src('pixel_area', { manifest_read_at: readAt })], profileList('__latest__', 'applied'));
    const latest = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('source-status-word-pixel_area').textContent)
      .toBe(t('settings.card.statusNewestLatest', { date })));
    latest.unmount();

    quiet([src('pixel_area', { manifest_read_at: readAt })], profileList('Saved setup', 'applied'));
    const saved = render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('source-status-word-pixel_area').textContent)
      .toBe(t('settings.card.statusUpToDate', { date, age })));
    saved.unmount();

    quiet([src('pixel_area', {
      manifest_read_at: readAt,
      upstream: { state: 'stale', entry_name: 'pixel_area_zarr' },
    })], profileList('__latest__', 'applied'));
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('source-status-word-pixel_area').textContent)
      .toBe(t('settings.card.statusNewer')));
    expect(screen.getByTestId('source-status-word-pixel_area').textContent)
      .not.toBe(t('settings.card.statusNewestLatest', { date }));
  });

  it('T3 card edition line shows edition_date and is hidden when null', async () => {
    quiet([src('pixel_area', { edition_date: '2026-07-08' })]);
    const first = render(<Settings />);
    const edition = await screen.findByTestId('source-edition-pixel_area');
    expect(edition.textContent).toBe(t('settings.card.edition', { date: '2026-07-08' }));
    first.unmount();

    quiet([src('pixel_area', { edition_date: null })]);
    render(<Settings />);
    await screen.findByTestId('source-card-pixel_area');
    expect(screen.queryByTestId('source-edition-pixel_area')).toBeNull();
  });

  it('T4 Check for updates sends the advance flag; the page-open call does not', async () => {
    const sources = [src('pixel_area', { manifest_read_at: daysAgo(2) })];
    quiet(sources);
    vi.mocked(getSourceUpdates).mockImplementation(async (_check, s3, _advance) => (s3
      ? { checked_at: '2026-09-24T03:00:00Z', checked: true, datasets: [], list_ok: true, list_read_at: '2026-09-24T03:00:00Z', list_failure_cause: null }
      : { checked_at: null, checked: true, datasets: [] }));
    const onSourcesChanged = vi.fn();
    render(<SourcesHeader sources={sources} onSourcesChanged={onSourcesChanged} />);
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true));
    expect(getSourceUpdates).not.toHaveBeenCalledWith(true, true, true);
    fireEvent.click(await screen.findByTestId('check-updates'));
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledWith(true, true, true));
  });

  it('T5 the button label is updateAll new text in all five locales; no statusUpToDate* value keeps the old wording', () => {
    const cats = { en, es, fr, id, pt } as Record<string, any>;
    const expected: Record<string, string> = {
      en: 'Update copies on this computer',
      es: 'Actualizar copias en este equipo',
      fr: 'Mettre à jour les copies sur cet ordinateur',
      id: 'Perbarui salinan di komputer ini',
      pt: 'Atualizar cópias neste computador',
    };
    const oldBare: Record<string, string> = {
      en: 'Up to date', es: 'Actualizado', fr: 'À jour', id: 'Terbaru', pt: 'Atualizado',
    };
    for (const lng of Object.keys(cats)) {
      const common = cats[lng];
      expect(common.settings.header.updateAll).toBe(expected[lng]);
      for (const key of ['statusUpToDate', 'statusUpToDateNoDate']) {
        const value: string = common.settings.card[key];
        expect(value.startsWith(oldBare[lng])).toBe(false);
        expect(value).not.toBe(oldBare[lng]);
      }
    }
  });
});
