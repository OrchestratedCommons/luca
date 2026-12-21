// SPDX-License-Identifier: Apache-2.0

// Dataset config profiles and the "Data used" statement, in jsdom.
//   - The profile bar: choose -> Latest reads WRI's list first -> the server's dry-run plan in one status grid;
//     unresolved datasets named; a billed read needs the $ acknowledgement; Load / Save / Rename / Delete call the
//     profile endpoints; the status lines name the list and its age.
//   - The PDF "Data used" block and the results-page header render the ONE server statement. Control: a run with
//     no vintage recorded reads "vintage not recorded", never a guessed date.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import i18n from '../lib/i18n';
import { ageOf, dataUsedLines, dataUsedSummary } from '../lib/dataUsed';
import { formatCostUsdBound } from '../lib/s3Reads';
import { composePdfReport } from '../lib/pdfReport';
import type { DataUsed, DatasetProfileList, ProfilePlan, SourceConfigItem } from '../types/results';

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
  dataUsedSidecarUrl,
  deleteDatasetProfile,
  getDatasetProfiles,
  getSourceUpdates,
  renameDatasetProfile,
  resolveDatasetProfile,
  saveDatasetProfile,
} from '../api/endpoints';

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...(opts ?? {}) });
const PAYLOAD = { kind: 'lucanalytics.dataset_profile', version: 1, as_of: null, datasets: {} };
const COST = { requests: 2, max_bytes: 16 * 1024 * 1024, max_cost_usd: 0.00041, price_label: 'AWS list prices' };
const costText = formatCostUsdBound(COST.max_cost_usd);
const LIST_READ = '2026-12-03T00:00:00Z';
const listAge = ageOf(t, LIST_READ).text;
const card = (key: string, over: Partial<SourceConfigItem> = {}): SourceConfigItem => ({
  cfg_key: key,
  source_kind: 'local',
  location: `/data/${key}.zarr`,
  location_origin: 'store',
  credential_origin: 'none',
  credential_configured: false,
  username_configured: false,
  manifest_entry_name: `${key}_zarr`,
  manifest_read_at: LIST_READ,
  edition_date: '2026-01-01',
  upstream: { state: 'current', entry_name: `${key}_zarr` },
  selected_version: null,
  versions: [],
  cadence: 'static',
  recommended_sourcing: 'download_local',
  ...over,
});
const localCopyCard = (key: string): SourceConfigItem => card(key, {
  selected_version: {
    version_id: `ver-${key}`, cfg_key: key, origin: 'downloaded', state: 'ready',
    entry_name: `${key}_zarr`, upstream_location: 's3://b/x.zarr', hash: 'h1',
    updatetime: '2026-01-01T00:00:00Z', local_path: `/data/${key}.zarr`,
    copied_at: '2026-01-02T00:00:00Z', size: 1, files: 1, managed: true, under_root: true,
  },
});
const SAVED_ACTIVE = {
  name: 'SavedExact', applied_at: '2026-12-10T08:00:00Z', as_of: null,
  resolved: { pixel_area: { source_kind: 'local', location: '/data/pixel_area.zarr', version_id: null, updatetime: null } },
};
const profileList = (over: Partial<DatasetProfileList> = {}): DatasetProfileList => ({
  builtin: { name: '__latest__', payload: PAYLOAD },
  profiles: [
    { name: 'FY2025', payload: { ...PAYLOAD, as_of: '2025-12-31', datasets: { pixel_area: { source_kind: 'local', version: 'ver-1', location: null, region: null } } } },
    { name: 'OldFollow', payload: { ...PAYLOAD, datasets: { pixel_area: { source_kind: 'local', version: 'latest', location: null, region: null } } } },
  ],
  active: { name: '__latest__', applied_at: '2026-12-03T12:00:00Z', as_of: null, resolved: {} },
  state: 'applied',
  list_check_cost: COST,
  ...over,
});
const LOCAL_PLAN: ProfilePlan = {
  as_of: '2025-12-31',
  datasets: { pixel_area: { target: 'local', location: '/d/v1', version_id: 'ver-1', updatetime: '2025-07-08T00:00:00Z', edition_date: '2025-07-08', billed: false, note: null } },
  refused: {},
  billed: [],
};
const PLAN_EMPTY: ProfilePlan = { as_of: null, datasets: {}, refused: {}, billed: [] };

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.mocked(getDatasetProfiles).mockReset().mockResolvedValue(profileList());
  vi.mocked(resolveDatasetProfile).mockReset().mockResolvedValue(PLAN_EMPTY);
  vi.mocked(applyDatasetProfile).mockReset().mockResolvedValue({ plan: LOCAL_PLAN, active: profileList().active! });
  vi.mocked(saveDatasetProfile).mockReset().mockResolvedValue(profileList());
  vi.mocked(renameDatasetProfile).mockReset().mockResolvedValue(profileList());
  vi.mocked(deleteDatasetProfile).mockReset().mockResolvedValue({ ...profileList(), profiles: [] });
  vi.mocked(getSourceUpdates).mockReset().mockResolvedValue({
    checked_at: '2026-12-20T00:00:00Z', checked: true, datasets: [],
    list_ok: true, list_read_at: '2026-12-20T00:00:00Z', list_failure_cause: null,
  });
});

const choose = async (value: string) => {
  await screen.findByRole('option', { name: new RegExp(value === '__latest__' ? 'Latest' : value) });
  fireEvent.change(screen.getByTestId('profile-select'), { target: { value } });
};
const openPlan = async (value = '__latest__') => {
  await choose(value);
  fireEvent.click(screen.getByTestId('profile-goback'));
  return screen.findByTestId('profile-goback-dialog');
};

describe('the dataset setup bar (status line, chooser, confirmation and save)', () => {
  it('T4 S1: none loaded is stated; the chooser starts on Choose a setup… and Use is disabled', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ active: null, state: 'none' }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const active = await screen.findByTestId('profile-active');
    expect(active.textContent).toContain(t('settings.header.setupInUse'));
    expect(active.textContent).toContain(t('settings.profiles.activeNone'));
    const select = screen.getByTestId('profile-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect((screen.getByRole('option', { name: t('settings.profiles.selectPlaceholder') }) as HTMLOptionElement).selected).toBe(true);
    expect((screen.getByTestId('profile-goback') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T4 S2/S2b/S2c: Latest says since/date and follows with cost; a saved setup lists match age, newer count and local copy line', async () => {
    const first = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-active').textContent).toContain(t('settings.profiles.activeLatest', { date: '2026-12-03' })));
    expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.latestFollows', { cost: costText }));
    expect((screen.getByTestId('profile-select') as HTMLSelectElement).value).toBe('');
    first.unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ active: SAVED_ACTIVE }));
    const saved = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.matchesList', {
      date: '2026-12-03', age: listAge,
    })));
    saved.unmount();

    const second = render(<DatasetProfileBar sources={[card('pixel_area'), card('tcl_year', { upstream: { state: 'stale', entry_name: 'tcl_year_zarr' } })]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.newerInList', {
      count: 1, date: '2026-12-03', age: listAge, name: 'SavedExact',
    })));
    second.unmount();

    render(<DatasetProfileBar sources={[localCopyCard('pixel_area'), card('sbtn_area', { source_kind: 's3', location: 's3://b/s.zarr' })]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.matchesListLocal', {
      count: 1, date: '2026-12-03', age: listAge, datasets: t('settings.datasetName.pixel_area'),
    })));
    expect(screen.getByTestId('profile-currency').textContent).toContain(t('settings.datasetName.pixel_area'));
  });

  it('T1 mixed manifest dates with a newer edition: newerInListNoDate with count and name, no empty date clause', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ active: SAVED_ACTIVE }));
    render(<DatasetProfileBar sources={[
      card('pixel_area', { manifest_read_at: '2026-12-03T00:00:00Z' }),
      card('tcl_year', { manifest_read_at: '2026-12-04T00:00:00Z', upstream: { state: 'stale', entry_name: 'tcl_year_zarr' } }),
    ]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(
      t('settings.profiles.newerInListNoDate', { count: 1, name: 'SavedExact' }),
    ));
    const text = screen.getByTestId('profile-currency').textContent ?? '';
    expect(text).not.toContain('of .');
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('T2 mixed manifest dates with every card current: scopeCompare, never matchesList or matchesListLocal', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ active: SAVED_ACTIVE }));
    render(<DatasetProfileBar sources={[
      card('pixel_area', { manifest_read_at: '2026-12-03T00:00:00Z' }),
      card('sbtn_area', { manifest_read_at: '2026-12-04T00:00:00Z', source_kind: 's3', location: 's3://b/s.zarr' }),
    ]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.scopeCompare')));
    const text = screen.getByTestId('profile-currency').textContent ?? '';
    expect(text).not.toBe(t('settings.profiles.matchesList', { date: '2026-12-03', age: listAge }));
    expect(text).not.toContain(t('settings.profiles.matchesList', { date: '2026-12-04', age: listAge }));
  });

  it('T3 equal manifest dates with one newer edition: dated newerInList with that date and age', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({ active: SAVED_ACTIVE }));
    render(<DatasetProfileBar sources={[
      card('pixel_area', { manifest_read_at: '2026-12-03T00:00:00Z' }),
      card('tcl_year', { manifest_read_at: '2026-12-03T00:00:00Z', upstream: { state: 'stale', entry_name: 'tcl_year_zarr' } }),
    ]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(
      t('settings.profiles.newerInList', { count: 1, date: '2026-12-03', age: listAge, name: 'SavedExact' }),
    ));
  });

  it('T4 newerInListNoDate_one and _other exist in all five locales', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const key of ['settings.profiles.newerInListNoDate_one', 'settings.profiles.newerInListNoDate_other']) {
        const value = i18n.getResource(lng, 'common', key);
        expect(typeof value, `${lng} ${key}`).toBe('string');
        expect(String(value).length, `${lng} ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('T4 S3: changed by hand names the dataset and states the undo sentence (and without names when none can be named)', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({
      state: 'modified',
      active: {
        name: '__latest__', applied_at: '2026-12-03T12:00:00Z', as_of: null,
        resolved: { pixel_area: { source_kind: 's3', location: 's3://b/data.zarr', version_id: null, updatetime: null } },
      },
    }));
    const { unmount } = render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.activeModified', {
      datasets: t('settings.datasetName.pixel_area'), name: t('dataUsed.latestProfile'),
    })));
    expect(screen.getByTestId('profile-currency').textContent).toContain(t('dataUsed.latestProfile'));
    unmount();

    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({
      state: 'modified',
      active: { name: '__latest__', applied_at: '2026-12-03T12:00:00Z', as_of: null, resolved: {} },
    }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.activeModifiedNoNames', {
      name: t('dataUsed.latestProfile'),
    })));
  });

  it('T4 S4: a dated setup names its as-of and load dates and carries the reminder', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({
      state: 'applied',
      active: { name: 'FY2025', applied_at: '2026-12-18T08:00:00Z', as_of: '2025-12-31', resolved: {} },
    }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-active').textContent).toContain(t('settings.profiles.activeDated', {
      name: 'FY2025', asOf: '2025-12-31', date: '2026-12-18',
    })));
    expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.datedReminder'));
    expect((screen.getByTestId('profile-select') as HTMLSelectElement).value).toBe('');
    expect((screen.getByTestId('profile-goback') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T4 S4 modified: a dated setup changed by hand keeps the changed-by-hand sentence and the undo reminder', async () => {
    vi.mocked(getDatasetProfiles).mockResolvedValue(profileList({
      state: 'modified',
      active: {
        name: 'FY2025', applied_at: '2026-12-18T08:00:00Z', as_of: '2025-12-31',
        resolved: { pixel_area: { source_kind: 's3', location: 's3://b/data.zarr', version_id: null, updatetime: null } },
      },
    }));
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('profile-currency').textContent).toBe(t('settings.profiles.activeModified', {
      datasets: t('settings.datasetName.pixel_area'), name: 'FY2025',
    })));
  });

  it('T5 Use always confirms: Latest reads WRI list first, shows the grid, then applies only on its button', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue({ ...LOCAL_PLAN, as_of: null, datasets: {}, refused: {}, billed: [] });
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    const dialog = await openPlan('__latest__');
    await screen.findByTestId('dataset-status-grid');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.textContent).toContain(t('settings.header.goBackTitle', { name: t('dataUsed.latestProfile') }));
    expect(getSourceUpdates).toHaveBeenCalledWith(true, true);
    expect(resolveDatasetProfile).toHaveBeenCalledWith('__latest__');
    expect(applyDatasetProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('profile-load'));
    await waitFor(() => expect(applyDatasetProfile).toHaveBeenCalledTimes(1));
    expect(applyDatasetProfile).toHaveBeenCalledWith('__latest__', false);
    await waitFor(() => expect(screen.queryByTestId('profile-goback-dialog')).toBeNull());
  });

  it('T6 grid rows: Settings order, EF group, changed place, skipped unchanged cell and absent row', async () => {
    const cards = [
      card('sbtn_area', { source_kind: 's3', location: 's3://b/sbtn.zarr', edition_date: '2026-07-08' }),
      card('pixel_area', { source_kind: 's3', location: 's3://b/pixel-old.zarr', edition_date: '2026-01-01' }),
      card('jrc_area', { edition_date: '2026-01-02' }),
      card('emis_co2', { group: 'emissions', edition_date: '2026-08-11' }),
      card('emis_n2o', { group: 'emissions', edition_date: '2026-08-11' }),
    ];
    const plan: ProfilePlan = {
      as_of: null,
      datasets: {
        sbtn_area: { target: 's3', location: 's3://b/sbtn.zarr', version_id: null, updatetime: null, edition_date: '2026-07-08', billed: true, note: null },
        pixel_area: { target: 'local', location: '/data/pixel.zarr', version_id: null, updatetime: '2025-07-08T00:00:00Z', edition_date: '2025-07-08', billed: false, note: null },
        emis_co2: { target: 'local', location: '/data/emis_co2.zarr', version_id: null, updatetime: null, edition_date: '2026-08-11', billed: false, note: null },
      },
      refused: {},
      billed: ['sbtn_area'],
      skipped: { emis_n2o: 'manifest_entry_unknown' },
    };
    vi.mocked(resolveDatasetProfile).mockResolvedValue(plan);
    render(<DatasetProfileBar sources={cards} onSourcesChanged={vi.fn()} />);
    const dialog = await openPlan('__latest__');
    await within(dialog).findByTestId('dataset-status-grid');
    const grid = within(dialog).getByTestId('dataset-status-grid');
    const rows = within(grid).getAllByTestId(/^dataset-status-row-/).map((r) => r.getAttribute('data-key'));
    expect(rows).toEqual(['sbtn_area', 'pixel_area', 'jrc_area', 'emis_co2', 'emis_n2o']);
    const pixel = within(dialog).getByTestId('dataset-status-row-pixel_area');
    expect(within(pixel).getByTestId('dataset-status-now-pixel_area').textContent).toBe('2026-01-01');
    expect(within(pixel).getByTestId('dataset-status-next-pixel_area').textContent).toContain('2025-07-08');
    expect(within(pixel).getByTestId('dataset-status-next-pixel_area').textContent).not.toContain('↑');
    expect(within(pixel).getByTestId('dataset-status-from-pixel_area').textContent).toBe(t('settings.profiles.fromLocal'));
    expect(pixel.querySelector('.dataset-status-row-note')).toBeNull();
    expect(within(dialog).getByTestId('profile-plan-ef-heading').textContent).toBe(t('settings.profiles.planEfGroup'));
    const skipped = within(dialog).getByTestId('dataset-status-next-emis_n2o');
    expect(skipped.textContent).toBe(t('settings.profiles.cellUnchanged'));
    expect(skipped.getAttribute('title')).toBe(t('settings.profiles.skippedReason.manifest_entry_unknown'));
    expect(within(dialog).getByTestId('dataset-status-next-jrc_area').textContent).toBe(t('settings.profiles.cellUnchanged'));
    // skipped is not refused: the acknowledgement is the only reason the button is not enabled yet
    fireEvent.click(within(dialog).getByTestId('profile-ack'));
    expect((within(dialog).getByTestId('profile-load') as HTMLButtonElement).disabled).toBe(false);
  });

  it('T6 a 6-key and a 10-key plan render every row without error and without a not-part-of-setups line', async () => {
    const KEY6 = ['pixel_area', 'sbtn_area', 'jrc_area', 'int_dist', 'tcl_drivers', 'tcl_year'];
    const EF4 = ['emis_co2', 'emis_ch4', 'emis_n2o', 'emis_n2o_soil'];
    for (const keys of [KEY6, [...KEY6, ...EF4]]) {
      const cards = keys.map((key) => card(key, EF4.includes(key) ? { group: 'emissions' } : {}));
      const plan: ProfilePlan = {
        as_of: null,
        datasets: Object.fromEntries(keys.map((key) => [key, {
          target: 'local' as const, location: `/data/${key}.zarr`, version_id: null, updatetime: null, edition_date: '2026-01-01', billed: false, note: null,
        }])),
        refused: {}, billed: [],
      };
      vi.mocked(resolveDatasetProfile).mockResolvedValue(plan);
      const { unmount } = render(<DatasetProfileBar sources={cards} onSourcesChanged={vi.fn()} />);
      const dialog = await openPlan('__latest__');
      await within(dialog).findByTestId('dataset-status-grid');
      const planEl = within(dialog).getByTestId('profile-plan');
      expect(within(planEl).getAllByTestId(/^dataset-status-row-/)).toHaveLength(keys.length);
      expect(planEl.textContent).not.toMatch(/not part of setups/i);
      expect(planEl.textContent).not.toContain('settings.profiles.efNotInSetups');
      unmount();
    }
  });

  it('T6 no_local_copy_of_latest shows the one keep-local block with the real menu labels', async () => {
    const planNoSkipped: ProfilePlan = {
      as_of: null,
      datasets: { pixel_area: { target: 's3', location: 's3://b/pixel.zarr', version_id: null, updatetime: null, edition_date: '2026-07-08', billed: true, note: 'no_local_copy_of_latest' } },
      refused: {}, billed: ['pixel_area'],
    };
    const cards = [localCopyCard('pixel_area')];
    vi.mocked(resolveDatasetProfile).mockResolvedValue(planNoSkipped);
    const first = render(<DatasetProfileBar sources={cards} onSourcesChanged={vi.fn()} />);
    const dialog = await openPlan('__latest__');
    await within(dialog).findByTestId('dataset-status-grid');
    expect(screen.queryAllByTestId(/^dataset-status-next-/).filter((el) => el.textContent === t('settings.profiles.cellUnchanged'))).toHaveLength(0);
    const row = screen.getByTestId('dataset-status-row-pixel_area');
    expect(row.textContent).toContain(t('settings.profiles.rowOlderLocal'));
    expect(row.textContent).not.toContain('*');
    const blocks = screen.getAllByTestId('profile-keep-local');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].textContent).toContain(t('settings.profiles.keepLocalHeading'));
    expect(blocks[0].querySelectorAll('ol li')).toHaveLength(3);
    expect(blocks[0].textContent).not.toContain('keepLocalOnce');
    expect(blocks[0].textContent).toContain(t('settings.profiles.keepLocalMore'));
    first.unmount();

    vi.mocked(resolveDatasetProfile).mockResolvedValue({ ...planNoSkipped, skipped: {} });
    render(<DatasetProfileBar sources={cards} onSourcesChanged={vi.fn()} />);
    const secondDialog = await openPlan('__latest__');
    await within(secondDialog).findByTestId('dataset-status-grid');
    expect(screen.getAllByTestId('profile-keep-local')).toHaveLength(1);
  });

  it('T6 an unresolvable dataset is named and Use stays disabled (all or nothing)', async () => {
    vi.mocked(resolveDatasetProfile).mockResolvedValue({ ...LOCAL_PLAN, refused: { tcl_year: 'no_version_as_of' } });
    render(<DatasetProfileBar sources={[card('tcl_year')]} onSourcesChanged={vi.fn()} />);
    await openPlan('FY2025');
    const refused = await screen.findByTestId('dataset-status-next-tcl_year');
    expect(refused.textContent).toBe(t('settings.profiles.refused.no_version_as_of'));
    expect(screen.getByText(t('settings.profiles.unresolvedNote'))).toBeTruthy();
    expect((screen.getByTestId('profile-load') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T6 billed reads need the $ acknowledgement before Use', async () => {
    const billed: ProfilePlan = {
      ...LOCAL_PLAN,
      datasets: { int_dist: { target: 's3', location: 's3://b/i.zarr', version_id: null, updatetime: null, edition_date: '2026-01-01', billed: true, note: null } },
      billed: ['int_dist'],
    };
    vi.mocked(resolveDatasetProfile).mockResolvedValue(billed);
    render(<DatasetProfileBar sources={[card('int_dist', { source_kind: 'local' })]} onSourcesChanged={vi.fn()} />);
    await openPlan('FY2025');
    const load = await screen.findByTestId('profile-load') as HTMLButtonElement;
    expect(load.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('profile-ack'));
    expect(load.disabled).toBe(false);
    fireEvent.click(load);
    await waitFor(() => expect(applyDatasetProfile).toHaveBeenCalledWith('FY2025', true));
  });

  it('T7 Save sends { name, as_of } only for exact and dated choices; follow-latest setups keep loading and are labelled newest when used', async () => {
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await screen.findByRole('option', { name: t('settings.profiles.optionDated', { name: 'FY2025', date: '2025-12-31' }) });
    expect(screen.getByRole('option', { name: t('settings.profiles.optionFollow', { name: 'OldFollow' }) })).toBeTruthy();

    fireEvent.click(screen.getByTestId('profile-save-open'));
    await screen.findByTestId('profile-save-dialog');
    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'Exact one' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    await waitFor(() => expect(saveDatasetProfile).toHaveBeenCalledWith({ name: 'Exact one', as_of: null }));
    const exactBody = vi.mocked(saveDatasetProfile).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(Object.keys(exactBody).sort()).toEqual(['as_of', 'name']);
    expect('follow_latest' in exactBody).toBe(false);
    await waitFor(() => expect(screen.queryByTestId('profile-save-dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('profile-save-open'));
    await screen.findByTestId('profile-save-dialog');
    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'Dated one' } });
    fireEvent.click(screen.getByTestId('profile-keep-dated'));
    fireEvent.change(screen.getByTestId('profile-asof-input'), { target: { value: '2025-12-31' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    await waitFor(() => expect(saveDatasetProfile).toHaveBeenCalledWith({ name: 'Dated one', as_of: '2025-12-31' }));
    const datedBody = vi.mocked(saveDatasetProfile).mock.calls[1][0] as unknown as Record<string, unknown>;
    expect(Object.keys(datedBody).sort()).toEqual(['as_of', 'name']);
    expect('follow_latest' in datedBody).toBe(false);

    await openPlan('OldFollow');
    await waitFor(() => expect(resolveDatasetProfile).toHaveBeenCalledWith('OldFollow'));
    expect(applyDatasetProfile).not.toHaveBeenCalled();
  });

  it('Rename and Delete call their endpoints', async () => {
    render(<DatasetProfileBar sources={[card('pixel_area')]} onSourcesChanged={vi.fn()} />);
    await openPlan('FY2025');
    fireEvent.change(screen.getByTestId('profile-rename-input'), { target: { value: 'FY25' } });
    fireEvent.click(screen.getByTestId('profile-rename'));
    await waitFor(() => expect(renameDatasetProfile).toHaveBeenCalledWith('FY2025', 'FY25'));
    await openPlan('FY2025');
    fireEvent.click(screen.getByTestId('profile-delete'));
    await waitFor(() => expect(deleteDatasetProfile).toHaveBeenCalled());
  });

  it('T8 the info chip opens and closes with role note and localized W8 text in all five locales', async () => {
    const enText = i18n.t('settings.profiles.latestInfo', { ns: 'common', lng: 'en' });
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      await i18n.changeLanguage(lng);
      const { unmount } = render(<DatasetProfileBar sources={[]} onSourcesChanged={vi.fn()} />);
      const chip = await screen.findByTestId('setup-chip-setup-in-use');
      fireEvent.click(chip);
      const panel = screen.getByTestId('setup-chip-panel-setup-in-use');
      expect(panel.getAttribute('role')).toBe('note');
      const expected = i18n.t('settings.profiles.latestInfo', { ns: 'common', lng });
      expect(panel.textContent).toBe(expected);
      if (lng !== 'en') expect(panel.textContent).not.toBe(enText);
      fireEvent.click(chip);
      expect(screen.queryByTestId('setup-chip-panel-setup-in-use')).toBeNull();
      unmount();
    }
    await i18n.changeLanguage('en');
  });

  it('a refusal from the server is shown by name', async () => {
    const { ApiError } = await import('../api/client');
    vi.mocked(saveDatasetProfile).mockRejectedValue(new ApiError(422, 'name_reserved'));
    render(<DatasetProfileBar sources={[]} onSourcesChanged={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('profile-save-open'));
    fireEvent.change(await screen.findByTestId('profile-name-input'), { target: { value: 'Latest (manifest)' } });
    fireEvent.click(screen.getByTestId('profile-save'));
    expect((await screen.findByTestId('profile-error')).textContent).toContain(t('settings.profiles.refused.name_reserved'));
  });
});

const RECORDED: DataUsed = {
  recorded: true,
  recorded_at: '2026-09-24T00:00:00Z',
  profile: { name: 'FY2025', state: 'applied', as_of: '2025-12-31' },
  datasets: [
    { dataset: 'pixel_area', version_id: 'ver-1', date: '2025-07-08T00:00:00Z', date_kind: 'manifest_updatetime', source_kind: 'local', where: 'local', location: null, hash: 'h1', currency_state: 'stale', profile_name: 'FY2025' },
    { dataset: 'int_dist', version_id: null, date: null, date_kind: null, source_kind: 's3', where: 's3', location: null, hash: null, currency_state: 'current', profile_name: 'FY2025' },
  ],
};

describe('the Data used statement', () => {
  it('renders one line per source dataset with its date stamp, where it was read and the profile', () => {
    const lines = dataUsedLines(i18n.t.bind(i18n), RECORDED);
    expect(lines[0]).toBe(t('dataUsed.profileLine', { profile: `FY2025 (${t('dataUsed.asOf', { date: '2025-12-31' })})` }));
    expect(lines[1]).toBe(`pixel_area: ${t('dataUsed.updated', { date: '2025-07-08' })} | ${t('dataUsed.local')} | ver-1 | ${t('dataUsed.currency.stale')}`);
    expect(lines[2]).toContain(t('dataUsed.dateNotRecorded'));
    expect(lines[2]).toContain('S3');
    expect(dataUsedSummary(i18n.t.bind(i18n), RECORDED)).toContain('2025-07-08');
  });

  it('negative control: no vintage recorded reads "vintage not recorded" and carries no date', () => {
    for (const du of [undefined, null, { recorded: false, recorded_at: null, profile: null, datasets: [] } as DataUsed]) {
      expect(dataUsedLines(i18n.t.bind(i18n), du)).toEqual([t('dataUsed.notRecorded')]);
      expect(dataUsedSummary(i18n.t.bind(i18n), du)).toBe(t('dataUsed.notRecordedShort'));
    }
  });

  it('the PDF draws the Data used block after the map pair (the page-1/page-2 geometry is untouched)', () => {
    const calls: { kind: string; args: unknown[] }[] = [];
    const rec = (kind: string) => (...args: unknown[]) => { calls.push({ kind, args }); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc: any = { setFontSize: rec('setFontSize'), setTextColor: rec('setTextColor'), setDrawColor: rec('setDrawColor'),
      text: rec('text'), addImage: rec('addImage'), addPage: rec('addPage'), setFillColor: rec('setFillColor'), rect: rec('rect'),
      getTextWidth: (s: string) => s.length * 4, splitTextToSize: (s: string) => [s],
      output: () => new Blob(['pdf']), internal: { pageSize: { getWidth: () => 842, getHeight: () => 595 } } };
    const c = document.createElement('canvas');
    c.width = 100; c.height = 100;
    const lines = dataUsedLines(i18n.t.bind(i18n), RECORDED);
    const blob = composePdfReport([{ canvas: c, caption: 'L' }, { canvas: c, caption: 'R' }],
      { captions: ['L', 'R'], dataUsed: { heading: t('dataUsed.heading'), lines } }, { create: () => doc });
    expect(blob).not.toBeNull();
    const texts = calls.filter((x) => x.kind === 'text').map((x) => String(x.args[0]));
    const heading = texts.indexOf(t('dataUsed.heading'));
    expect(heading).toBeGreaterThan(texts.indexOf('R'));
    expect(texts.slice(heading + 1, heading + 1 + lines.length)).toEqual(lines);
    // Every Data-used line is PDF-safe text (the report font draws WinAnsi): no arrows / bullets beyond Latin-1
    for (const line of lines) expect(/^[\x20-\xff]*$/.test(line), line).toBe(true);
  });

  it('every CSV export URL maps to its Data-used sidecar (list and location exports)', () => {
    expect(dataUsedSidecarUrl('/api/lists/L1/export?analysis=alerts&start=a&end=b')).toBe('/api/lists/L1/export/data-used?analysis=alerts');
    expect(dataUsedSidecarUrl('/api/lists/L1/export?analysis=post2020')).toBe('/api/lists/L1/export/data-used?analysis=post2020');
    // A location export's sidecar carries that location's scope (guarded like the location export, not the list)
    expect(dataUsedSidecarUrl('/api/lists/L1/locations/7/export')).toBe('/api/lists/L1/export/data-used?loc_id=7');
    expect(dataUsedSidecarUrl('/api/lists/L1/locations/7/export?start=a&end=b')).toBe('/api/lists/L1/export/data-used?loc_id=7');
    expect(dataUsedSidecarUrl('/api/other')).toBeNull();
  });
});
