// SPDX-License-Identifier: Apache-2.0

// The Use Latest confirmation: reading state before the read finishes, one shared dataset status grid with its
// symbols and key, one keep-on-this-computer note, read-failure handling, the setup status lines and the shared
// age helper. No Settings write happens before the user confirms.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import i18n from '../lib/i18n';
import { ageOf } from '../lib/dataUsed';
import { formatCostUsdBound } from '../lib/s3Reads';
import { headingSlug } from '../lib/markdown';
import type { DatasetProfileList, ProfilePlan, SourceConfigItem } from '../types/results';

vi.mock('../api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...real,
    getDatasetProfiles: vi.fn(),
    saveDatasetProfile: vi.fn(),
    renameDatasetProfile: vi.fn(),
    deleteDatasetProfile: vi.fn(),
    resolveDatasetProfile: vi.fn(),
    applyDatasetProfile: vi.fn(),
    getSourceUpdates: vi.fn(),
  };
});

import DatasetProfileBar from './DatasetProfileBar';
import {
  applyDatasetProfile,
  deleteDatasetProfile,
  getDatasetProfiles,
  getSourceUpdates,
  renameDatasetProfile,
  resolveDatasetProfile,
  saveDatasetProfile,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const PAYLOAD = { kind: 'lucanalytics.dataset_profile', version: 1, as_of: null, datasets: {} };
const COST = { requests: 2, max_bytes: 16 * 1024 * 1024, max_cost_usd: 0.0024, price_label: 'AWS list prices' };
const costText = formatCostUsdBound(COST.max_cost_usd);
const SAVED_READ = '2026-12-03T11:38:12Z';
const KEYS = ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year',
  'filtered_tcl_year', 'emis_co2', 'emis_ch4', 'emis_n2o'];
const EF = new Set(['filtered_tcl_year', 'emis_co2', 'emis_ch4', 'emis_n2o']);

const card = (key: string, over: Partial<SourceConfigItem> = {}): SourceConfigItem => ({
  cfg_key: key,
  source_kind: 'local',
  location: `/data/${key}.zarr`,
  location_origin: 'store',
  credential_origin: 'none',
  credential_configured: false,
  username_configured: false,
  manifest_entry_name: `${key}_zarr`,
  manifest_read_at: SAVED_READ,
  edition_date: '2026-07-08',
  upstream: { state: 'current', entry_name: `${key}_zarr` },
  selected_version: null,
  versions: [],
  cadence: 'static',
  recommended_sourcing: 'download_local',
  ...(EF.has(key) ? { group: 'emissions' as const } : {}),
  ...over,
});
const downloadedCard = (key: string): SourceConfigItem => card(key, {
  selected_version: {
    version_id: `ver-${key}`, cfg_key: key, origin: 'downloaded', state: 'ready',
    entry_name: `${key}_zarr`, upstream_location: 's3://b/x.zarr', hash: 'h1',
    updatetime: '2026-07-08T00:00:00Z', local_path: `/data/${key}.zarr`,
    copied_at: '2026-07-09T00:00:00Z', size: 1, files: 1, managed: true, under_root: true,
  },
});
const item = (key: string, over: Partial<ProfilePlan['datasets'][string]> = {}) => ({
  target: 'local' as const,
  location: `/data/${key}.zarr`,
  version_id: null,
  updatetime: null,
  edition_date: '2026-07-08',
  billed: false,
  note: null,
  ...over,
});
const planOf = (rows: Record<string, Partial<ProfilePlan['datasets'][string]>>, extra: Partial<ProfilePlan> = {}): ProfilePlan => {
  const datasets = Object.fromEntries(Object.entries(rows).map(([key, over]) => [key, item(key, over)]));
  return {
    as_of: null,
    datasets,
    refused: {},
    billed: Object.entries(datasets).filter(([, p]) => p.billed).map(([key]) => key),
    ...extra,
  };
};
const profileList = (over: Partial<DatasetProfileList> = {}): DatasetProfileList => ({
  builtin: { name: '__latest__', payload: PAYLOAD },
  profiles: [
    { name: 'FY2025', payload: { ...PAYLOAD, as_of: '2025-12-31', datasets: { pixel_area: { source_kind: 'local', version: 'ver-1', location: null, region: null } } } },
    { name: 'Mid-2026', payload: { ...PAYLOAD, datasets: { pixel_area: { source_kind: 'local', version: 'ver-1', location: null, region: null } } } },
  ],
  active: { name: '__latest__', applied_at: '2026-12-19T22:59:36Z', as_of: null, resolved: {} },
  state: 'applied',
  list_check_cost: COST,
  ...over,
});
const okRead = (readAt = '2026-12-20T01:00:00Z') => ({
  checked_at: readAt, checked: true, datasets: [],
  list_ok: true, list_read_at: readAt, list_failure_cause: null,
});

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.mocked(getDatasetProfiles).mockReset().mockResolvedValue(profileList());
  vi.mocked(resolveDatasetProfile).mockReset().mockResolvedValue(planOf({ pixel_area: {} }));
  vi.mocked(applyDatasetProfile).mockReset().mockResolvedValue({ plan: planOf({ pixel_area: {} }), active: profileList().active! });
  vi.mocked(saveDatasetProfile).mockReset().mockResolvedValue(profileList());
  vi.mocked(renameDatasetProfile).mockReset().mockResolvedValue(profileList());
  vi.mocked(deleteDatasetProfile).mockReset().mockResolvedValue({ ...profileList(), profiles: [] });
  vi.mocked(getSourceUpdates).mockReset().mockResolvedValue(okRead());
});

const choose = async (value: string) => {
  await waitFor(() => {
    const select = screen.getByTestId('profile-select') as HTMLSelectElement;
    expect(select.querySelector(`option[value="${value}"]`)).toBeTruthy();
  });
  fireEvent.change(screen.getByTestId('profile-select'), { target: { value } });
};
const openLatest = async () => {
  await choose('__latest__');
  fireEvent.click(screen.getByTestId('profile-goback'));
  return screen.findByTestId('profile-goback-dialog');
};

describe('DatasetProfileBar Use Latest confirmation', () => {
  it('T1 one keep-local box under Latest with billed rows; row note only on downloaded copies whose plan note says no local copy; no removed key text', async () => {
    for (const marked of [0, 1, 9, 10]) {
      const sources = KEYS.map((key, i) => (i < marked ? downloadedCard(key) : card(key)));
      const rows = Object.fromEntries(KEYS.map((key, i) => [key, {
        target: 's3' as const,
        location: `s3://b/${key}.zarr`,
        billed: true,
        note: i < marked ? 'no_local_copy_of_latest' : null,
      }]));
      vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf(rows));
      const { unmount } = render(<DatasetProfileBar sources={sources} onSourcesChanged={vi.fn()} />);
      const dialog = await openLatest();
      await within(dialog).findByTestId('dataset-status-grid');
      const blocks = within(dialog).queryAllByTestId('profile-keep-local');
      expect(blocks, `marked=${marked}`).toHaveLength(1);
      const rowEls = within(dialog).getAllByTestId(/^dataset-status-row-/);
      const noteRows = rowEls.filter((r) => (r.textContent ?? '').includes(t('settings.profiles.rowOlderLocal')));
      expect(noteRows, `marked=${marked}`).toHaveLength(marked);
      const text = blocks[0].textContent ?? '';
      expect(text).toContain(t('settings.profiles.keepLocalHeading'));
      expect(blocks[0].querySelectorAll('ol li')).toHaveLength(3);
      expect(text).toContain(`${t('settings.card.change')} > ${t('settings.wizard.optionB')}`);
      const link = blocks[0].querySelector('a');
      expect(link?.textContent).toBe(t('settings.profiles.keepLocalMore'));
      const dialogText = dialog.textContent ?? '';
      for (const removed of [
        'noLocalLatest', 'keepLocalTitle', 'keepLocalDownload', 'keepLocalAdopt', 'keepLocalByHand',
        'useLatestNote', 'useLatestNoteNoDate', 'planChanges', 'planNowReads', 'planUnchanged',
      ]) {
        expect(dialogText).not.toContain(removed);
      }
      expect(dialogText).not.toContain('Changes:');
      expect(dialogText).not.toContain('These are the newest editions in WRI');
      unmount();
    }

    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
      pixel_area: {},
      sbtn_area: {},
    }));
    const { unmount } = render(
      <DatasetProfileBar sources={[downloadedCard('pixel_area'), card('sbtn_area')]} onSourcesChanged={vi.fn()} />,
    );
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-grid');
    expect(within(dialog).queryAllByTestId('profile-keep-local')).toHaveLength(0);
    expect(dialog.querySelector('.dataset-status-key-note')).toBeNull();
    unmount();
  });

  it('T2 reading state: cost bound only, Use disabled, no table; check called with s3 and no advance flag, then resolve; other setups open directly', async () => {
    let release!: (v: Awaited<ReturnType<typeof getSourceUpdates>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof getSourceUpdates>>>((resolve) => { release = resolve; });
    vi.mocked(getSourceUpdates).mockReturnValueOnce(pending);
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({ pixel_area: {} }));
    const first = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    const reading = await within(dialog).findByTestId('profile-reading');
    expect(reading.textContent).toBe(t('settings.profiles.readingList', { cost: costText }));
    expect(within(dialog).queryByTestId('dataset-status-grid')).toBeNull();
    expect(within(dialog).queryByRole('table')).toBeNull();
    expect((within(dialog).getByTestId('profile-load') as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.textContent.match(/\$\d[\d.]*/g)).toEqual([`$${costText}`]);
    expect((screen.getByTestId('profile-goback') as HTMLButtonElement).textContent).toBe(t('settings.header.goBackLatest'));
    expect(screen.getByTestId('profile-goback').getAttribute('title')).toBe(t('settings.header.goBackLatestTitle', { cost: costText }));
    expect(resolveDatasetProfile).not.toHaveBeenCalled();

    release(okRead('2026-12-20T01:00:00Z'));
    await within(dialog).findByTestId('dataset-status-grid');
    expect(getSourceUpdates).toHaveBeenCalledWith(true, true);
    expect(vi.mocked(getSourceUpdates).mock.calls[0]).toHaveLength(2);
    expect(resolveDatasetProfile).toHaveBeenCalledWith('__latest__');
    expect(vi.mocked(getSourceUpdates).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(resolveDatasetProfile).mock.invocationCallOrder[0]);

    first.unmount();
    const second = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    vi.mocked(getSourceUpdates).mockClear();
    vi.mocked(resolveDatasetProfile).mockClear();
    await choose('FY2025');
    fireEvent.click(second.getByTestId('profile-goback'));
    await waitFor(() => expect(resolveDatasetProfile).toHaveBeenCalledWith('FY2025'));
    await screen.findByTestId('dataset-status-grid');
    expect(getSourceUpdates).not.toHaveBeenCalled();
  });

  it('T3 the key shows only symbols present: same and local for local rows; billed but not moved or local for an s3 row', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
      pixel_area: {},
      sbtn_area: {},
    }));
    const first = render(<DatasetProfileBar sources={[card('pixel_area'), card('sbtn_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-key');
    expect(within(dialog).getByTestId('dataset-status-key-same')).toBeTruthy();
    expect(within(dialog).getByTestId('dataset-status-key-local')).toBeTruthy();
    expect(within(dialog).queryByTestId('dataset-status-key-billed')).toBeNull();
    expect(within(dialog).queryByTestId('dataset-status-key-moved')).toBeNull();
    expect(within(dialog).queryByTestId('dataset-status-key-couldBeLocal')).toBeNull();
    first.unmount();

    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
      pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true, edition_date: '2026-07-08' },
    }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const second = await openLatest();
    await within(second).findByTestId('dataset-status-key');
    expect(within(second).getByTestId('dataset-status-key-billed')).toBeTruthy();
    expect(within(second).queryByTestId('dataset-status-key-local')).toBeNull();
    expect(within(second).queryByTestId('dataset-status-key-moved')).toBeNull();
  });

  it('T4 the menu labels in keepLocalStep2 equal the card labels in each of the five languages', async () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      await i18n.changeLanguage(lng);
      const raw = String(i18n.getResource(lng, 'common', 'settings.profiles.keepLocalStep2'));
      expect(raw, lng).toContain('{{change}}');
      expect(raw, lng).toContain('{{download}}');
      vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
        pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true, note: 'no_local_copy_of_latest' },
      }));
      const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
      const dialog = await openLatest();
      await within(dialog).findByTestId('dataset-status-grid');
      const block = within(dialog).getByTestId('profile-keep-local').textContent ?? '';
      const change = i18n.t('settings.card.change', { ns: 'common', lng });
      const download = i18n.t('settings.wizard.optionB', { ns: 'common', lng });
      expect(block, lng).toContain(change);
      expect(block, lng).toContain(download);
      unmount();
    }
    await i18n.changeLanguage('en');
  });

  it('T5 Cancel after the read calls no apply and no other settings write endpoint', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({ pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true } }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-grid');
    fireEvent.click(within(dialog).getByTestId('profile-goback-cancel'));
    await waitFor(() => expect(screen.queryByTestId('profile-goback-dialog')).toBeNull());
    expect(applyDatasetProfile).not.toHaveBeenCalled();
    expect(saveDatasetProfile).not.toHaveBeenCalled();
    expect(renameDatasetProfile).not.toHaveBeenCalled();
    expect(deleteDatasetProfile).not.toHaveBeenCalled();
    expect(getSourceUpdates).toHaveBeenCalledWith(true, true);
  });

  it('T6 read failure with a saved list shows readFailed above the saved-list grid and Try again re-reads; with none, readFailedNoList and Use disabled', async () => {
    vi.mocked(getSourceUpdates).mockResolvedValueOnce({
      checked_at: '2026-12-20T01:00:00Z', checked: true, datasets: [],
      list_ok: false, list_read_at: `2026-12-03T11:38:12Z`, list_failure_cause: 'network',
    });
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({ pixel_area: {} }));
    const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    const failed = await within(dialog).findByTestId('profile-read-failed');
    expect(failed.textContent).toBe(t('settings.profiles.readFailed', {
      cause: t('settings.upstreamCause.network'),
      date: '2026-12-03',
      age: ageOf(t, SAVED_READ).text,
    }));
    expect(within(dialog).getByTestId('dataset-status-grid')).toBeTruthy();
    vi.mocked(getSourceUpdates).mockResolvedValueOnce(okRead('2026-12-20T02:00:00Z'));
    vi.mocked(resolveDatasetProfile).mockResolvedValueOnce(planOf({ pixel_area: { edition_date: '2026-12-06' } }));
    fireEvent.click(within(dialog).getByTestId('profile-try-again'));
    await waitFor(() => expect(getSourceUpdates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(dialog).queryByTestId('profile-read-failed')).toBeNull());
    expect(within(dialog).getByTestId('dataset-status-next-pixel_area').textContent).toContain('2026-12-06');
    unmount();

    vi.mocked(getSourceUpdates).mockResolvedValueOnce({
      checked_at: '2026-12-20T01:00:00Z', checked: true, datasets: [],
      list_ok: false, list_read_at: null, list_failure_cause: 'credentials',
    });
    vi.mocked(resolveDatasetProfile).mockClear();
    render(<DatasetProfileBar sources={[card('pixel_area', { manifest_read_at: null })]} onSourcesChanged={vi.fn()} />);
    const dialog2 = await openLatest();
    const failed2 = await within(dialog2).findByTestId('profile-read-failed');
    expect(failed2.textContent).toBe(t('settings.profiles.readFailedNoList', {
      cause: t('settings.upstreamCause.credentials'),
    }));
    expect(within(dialog2).queryByTestId('dataset-status-grid')).toBeNull();
    expect((within(dialog2).getByTestId('profile-load') as HTMLButtonElement).disabled).toBe(true);
    expect(resolveDatasetProfile).not.toHaveBeenCalled();
  });

  it('T7 grid order and group: Settings order, EF group heading; dates are edition_date; skipped row is unchanged with reason title', async () => {
    const cards = [
      card('tcl_year', { edition_date: '2026-01-01' }),
      card('pixel_area', { edition_date: '2026-01-01' }),
      card('int_dist', { source_kind: 's3', location: 's3://b/i.zarr', edition_date: '2026-11-04' }),
      card('emis_co2', { edition_date: '2026-08-11' }),
    ];
    const plan = planOf({
      tcl_year: { edition_date: '2026-07-08' },
      pixel_area: { edition_date: '2026-07-08' },
      int_dist: { target: 's3', location: 's3://b/i.zarr', billed: true, edition_date: '2026-12-06' },
    }, { skipped: { emis_co2: 'manifest_entry_unknown' } });
    vi.mocked(resolveDatasetProfile).mockResolvedValue(plan);
    render(<DatasetProfileBar sources={cards} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-grid');
    const grid = within(dialog).getByTestId('dataset-status-grid');
    const rows = within(grid).getAllByTestId(/^dataset-status-row-/).map((r) => r.getAttribute('data-key'));
    expect(rows).toEqual(['tcl_year', 'pixel_area', 'int_dist', 'emis_co2']);
    expect(within(dialog).getByTestId('dataset-status-now-pixel_area').textContent).toBe('2026-01-01');
    expect(within(dialog).getByTestId('dataset-status-next-pixel_area').textContent).toContain('2026-07-08');
    expect(within(dialog).getByTestId('dataset-status-next-int_dist').textContent).toContain('2026-12-06');
    expect(within(dialog).getByTestId('dataset-status-next-int_dist').textContent).toContain('↑');
    expect(within(dialog).getByTestId('profile-plan-ef-heading').textContent).toBe(t('settings.profiles.planEfGroup'));
    const skipped = within(dialog).getByTestId('dataset-status-next-emis_co2');
    expect(skipped.textContent).toBe(t('settings.profiles.cellUnchanged'));
    expect(skipped.getAttribute('title')).toBe(t('settings.profiles.skippedReason.manifest_entry_unknown'));
  });

  it('T7b the up-arrow means newer only: an older or undated plan row shows no up-arrow; missing cost stays readable', async () => {
    for (const nextDate of ['2025-07-08', null]) {
      vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({ pixel_area: { edition_date: nextDate } }));
      const first = render(<DatasetProfileBar sources={[card('pixel_area', { edition_date: '2026-07-08' })]} onSourcesChanged={vi.fn()} />);
      await choose('FY2025');
      fireEvent.click(screen.getByTestId('profile-goback'));
      const dialog = await screen.findByTestId('profile-goback-dialog');
      await within(dialog).findByTestId('dataset-status-grid');
      const next = within(dialog).getByTestId('dataset-status-next-pixel_area');
      expect(next.textContent).not.toContain('↑');
      expect(within(dialog).queryByTestId('dataset-status-key-newer')).toBeNull();
      first.unmount();
    }

    let release!: (v: Awaited<ReturnType<typeof getSourceUpdates>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof getSourceUpdates>>>((resolve) => { release = resolve; });
    vi.mocked(getSourceUpdates).mockReturnValueOnce(pending);
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ list_check_cost: null }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(
      t('settings.profiles.latestFollowsNoCost'),
    ));
    const dialog = await openLatest();
    const reading = await within(dialog).findByTestId('profile-reading');
    expect(reading.textContent).toBe(t('settings.profiles.readingListNoCost'));
    expect(reading.textContent).not.toContain('About $,');
    expect(screen.getByTestId('profile-goback').getAttribute('title')).toBe(
      t('settings.header.goBackLatestTitleNoCost'),
    );
    release(okRead());
    await within(dialog).findByTestId('dataset-status-grid');
  });

  it('T8 status lines: Latest shows activeLatest and latestFollows with the cost; a saved setup shows matchesList with age', async () => {
    const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-active').textContent).toContain(
      t('settings.profiles.activeLatest', { date: '2026-12-19' }),
    ));
    expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.latestFollows', { cost: costText }));
    unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({
      active: { name: 'Mid-2026', applied_at: '2026-12-10T08:00:00Z', as_of: null, resolved: {} },
    }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.matchesList', {
      date: '2026-12-03', age: ageOf(t, SAVED_READ).text,
    })));
  });

  it('C-T1 keepLocalAnchor matches the guide heading slug in all five locales and the box links there in a new tab', async () => {
    for (const { lng, dir } of [
      { lng: 'en', dir: '' },
      { lng: 'es', dir: 'es' },
      { lng: 'fr', dir: 'fr' },
      { lng: 'id', dir: 'id' },
      { lng: 'pt', dir: 'pt' },
    ]) {
      await i18n.changeLanguage(lng);
      const file = join(process.cwd(), '..', 'docs', 'user-guide', dir, '06-settings.md');
      const lines = readFileSync(file, 'utf-8').split('\n');
      const heading = lines[292];
      expect(heading.startsWith('### '), `${lng} heading`).toBe(true);
      const anchor = t('settings.profiles.keepLocalAnchor');
      expect(headingSlug(heading.replace(/^###\s+/, '')), lng).toBe(anchor);
      vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
        pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true },
      }));
      const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
      const dialog = await openLatest();
      await within(dialog).findByTestId('dataset-status-grid');
      const link = within(dialog).getByTestId('profile-keep-local').querySelector('a');
      expect(link?.getAttribute('href')?.endsWith(`#${anchor}`), lng).toBe(true);
      expect(link?.getAttribute('target')).toBe('_blank');
      unmount();
    }
    await i18n.changeLanguage('en');
  });

  it('C-T2 a saved setup with a billed s3 row shows no keep-local box or key note; Latest shows both', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
      pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true },
    }));
    const first = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await choose('FY2025');
    fireEvent.click(first.getByTestId('profile-goback'));
    const savedDialog = await first.findByTestId('profile-goback-dialog');
    await within(savedDialog).findByTestId('dataset-status-grid');
    expect(within(savedDialog).queryByTestId('profile-keep-local')).toBeNull();
    expect(savedDialog.querySelector('.dataset-status-key-note')).toBeNull();
    first.unmount();

    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-grid');
    expect(within(dialog).getByTestId('profile-keep-local')).toBeTruthy();
    expect(dialog.querySelector('.dataset-status-key-note')?.textContent).toBe(t('settings.profiles.keyAnyLocal'));
  });

  it('C-T3 no grid cell contains "*" or "⇄" for any fixture', async () => {
    const fixtures: Array<{ cards: SourceConfigItem[]; plan: ProfilePlan }> = [
      {
        cards: [downloadedCard('pixel_area'), card('sbtn_area')],
        plan: planOf({
          pixel_area: { target: 's3', location: 's3://b/pixel_area.zarr', billed: true, note: 'no_local_copy_of_latest' },
          sbtn_area: { target: 's3', location: 's3://b/sbtn_area.zarr', billed: true, note: 'no_local_copy_of_latest' },
        }),
      },
      {
        cards: [downloadedCard('pixel_area'), card('sbtn_area')],
        plan: planOf({ pixel_area: {}, sbtn_area: {} }),
      },
      {
        cards: [card('pixel_area', { source_kind: 's3', location: 's3://b/pixel-old.zarr', edition_date: '2026-01-01' })],
        plan: planOf({
          pixel_area: { target: 'local', location: '/data/pixel.zarr', edition_date: '2025-07-08' },
        }),
      },
      {
        cards: [card('pixel_area'), card('sbtn_area')],
        plan: planOf({}, { skipped: { pixel_area: 'manifest_entry_unknown' }, refused: { sbtn_area: 'no_version_as_of' } }),
      },
    ];
    for (const fixture of fixtures) {
      vi.mocked(resolveDatasetProfile).mockResolvedValue(fixture.plan);
      const { unmount } = render(<DatasetProfileBar sources={fixture.cards} onSourcesChanged={vi.fn()} />);
      const dialog = await openLatest();
      await within(dialog).findByTestId('dataset-status-grid');
      for (const cell of Array.from(dialog.querySelectorAll('.dataset-status-grid td'))) {
        const text = cell.textContent ?? '';
        expect(text).not.toContain('*');
        expect(text).not.toContain('⇄');
      }
      unmount();
    }
  });

  it('C-T4 a downloaded older copy gets the row note; a folder gets none and reads WRI online', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
      pixel_area: { target: 's3', location: 's3://b/pixel_area.zarr', billed: true, note: 'no_local_copy_of_latest' },
      sbtn_area: { target: 's3', location: 's3://b/sbtn_area.zarr', billed: true, note: 'no_local_copy_of_latest' },
    }));
    render(
      <DatasetProfileBar
        sources={[downloadedCard('pixel_area'), card('sbtn_area')]}
        onSourcesChanged={vi.fn()}
      />,
    );
    const dialog = await openLatest();
    await within(dialog).findByTestId('dataset-status-grid');
    const pixel = within(dialog).getByTestId('dataset-status-row-pixel_area');
    expect(pixel.textContent).toContain(t('settings.profiles.rowOlderLocal'));
    const sbtn = within(dialog).getByTestId('dataset-status-row-sbtn_area');
    expect(sbtn.querySelector('.dataset-status-row-note')).toBeNull();
    expect(within(sbtn).getByTestId('dataset-status-from-sbtn_area').textContent).toBe(
      t('settings.profiles.fromS3'),
    );
  });

  it('C-T5 the third box step names Latest in every language and no raw key text appears in the box', async () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      await i18n.changeLanguage(lng);
      vi.mocked(resolveDatasetProfile).mockResolvedValue(planOf({
        pixel_area: { target: 's3', location: 's3://b/pixel.zarr', billed: true },
      }));
      const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
      const dialog = await openLatest();
      await within(dialog).findByTestId('dataset-status-grid');
      const box = within(dialog).getByTestId('profile-keep-local');
      const items = box.querySelectorAll('li');
      expect(items, lng).toHaveLength(3);
      expect(items[2].textContent, lng).toContain(i18n.t('dataUsed.latestProfile', { ns: 'common', lng }));
      const text = box.textContent ?? '';
      expect(text, lng).not.toContain('settings.');
      expect(text, lng).not.toContain('dataUsed.');
      unmount();
    }
    await i18n.changeLanguage('en');
  });

  it('T10 every new key is present in all five locales and every removed key is absent there', () => {
    const newRootKeys = ['age.today', 'age.yesterday', 'age.daysAgo_one', 'age.daysAgo_other'];
    const newKeys = [
      'settings.header.goBackLatest', 'settings.header.goBackLatestTitle',
      'settings.header.goBackLatestTitleNoCost',
      'settings.profiles.readingList', 'settings.profiles.readingListNoCost',
      'settings.profiles.latestFollowsNoCost', 'settings.profiles.latestLead', 'settings.profiles.latestPromise',
      'settings.profiles.readFailed', 'settings.profiles.readFailedNoList', 'settings.profiles.tryAgain',
      'settings.profiles.colDataset', 'settings.profiles.colNow', 'settings.profiles.colLatest',
      'settings.profiles.colWithSetup', 'settings.profiles.colFrom',
      'settings.profiles.fromLocal', 'settings.profiles.fromS3', 'settings.profiles.fromFolder',
      'settings.profiles.cellUnchanged',
      'settings.profiles.symSame', 'settings.profiles.symNewer',
      'settings.profiles.symBilled', 'settings.profiles.symKeyTitle', 'settings.profiles.symLocal',
      'settings.profiles.gasGroup', 'settings.profiles.rowOlderLocal', 'settings.profiles.keyAnyLocal',
      'settings.profiles.keepLocalHeading', 'settings.profiles.keepLocalMore',
      'settings.profiles.keepLocalStep1', 'settings.profiles.keepLocalStep2',
      'settings.profiles.keepLocalStep3', 'settings.profiles.keepLocalNewer',
      'settings.profiles.keepLocalAnchor',
      'settings.profiles.loadedLatest', 'settings.profiles.activeLatest', 'settings.profiles.latestFollows',
      'settings.profiles.matchesList', 'settings.profiles.matchesListLocal_one', 'settings.profiles.matchesListLocal_other',
      'settings.profiles.newerInList_one', 'settings.profiles.newerInList_other',
    ];
    const rewrittenAgeKeys = ['settings.profiles.matchesList', 'settings.profiles.matchesListLocal_one',
      'settings.profiles.matchesListLocal_other', 'settings.profiles.newerInList_one', 'settings.profiles.newerInList_other'];
    const removed = [
      'noLocalLatest', 'keepLocalTitle', 'keepLocalDownload', 'keepLocalAdopt', 'keepLocalByHand',
      'useLatestNote', 'useLatestNoteNoDate', 'planChanges', 'planNowReads', 'planUnchanged',
      'planLocal', 'planS3', 'planFolder', 'planDate', 'planSourceLocal', 'planSourceS3', 'planSourceFolder',
      'movedFrom', 'symMoved', 'symCouldBeLocal', 'keepLocalOnce',
    ];
    const at = (obj: Record<string, unknown>, path: string): unknown =>
      path.split('.').reduce<unknown>((cur, part) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined), obj);
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      const data = JSON.parse(readFileSync(join(process.cwd(), 'src', 'locales', lng, 'common.json'), 'utf-8')) as Record<string, unknown>;
      for (const key of [...newRootKeys, ...newKeys]) {
        const value = at(data, key);
        expect(typeof value, `${lng} ${key}`).toBe('string');
        expect(String(value).length, `${lng} ${key}`).toBeGreaterThan(0);
      }
      for (const key of rewrittenAgeKeys) {
        expect(String(at(data, key)), `${lng} ${key}`).toContain('{{age}}');
      }
      const step2 = String(at(data, 'settings.profiles.keepLocalStep2'));
      expect(step2, lng).toContain('{{change}}');
      expect(step2, lng).toContain('{{download}}');
      for (const key of removed) {
        expect(at(data, `settings.profiles.${key}`), `${lng} removed ${key}`).toBeUndefined();
      }
    }
  });
});
