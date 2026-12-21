// SPDX-License-Identifier: Apache-2.0

// Operator ruling: the Post-2020 and Alerts tabs work the same. Once no member is unfinished, the "All locations"
// row shows the totals over the members with results; when some members finished in error, each total (Size and
// the summed area/alert columns) carries an ⓘ note that the figure leaves those locations out. While any member is
// unfinished the row stays "N of M pending" (no metric until finished); when every member is in error it reads
// "M of M without data"; a list with no errors shows its totals with no note.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import PostTab from './PostTab';
import AlertsTab from './AlertsTab';
import i18n from '../lib/i18n';

vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getMeta: vi.fn(() => Promise.resolve({
    loss_years: [2021, 2022],
    driver_keys: ['perm_agric', 'hard_commod', 'shift_cult', 'logging', 'wildfire', 'settle_infra', 'other_nat'],
    driver_labels: {},
    none_floor_ha: 0.01,
    mixed_threshold: 0.5,
  })),
}));
vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getPost2020, getAlerts, getListVizStatus } from '../api/endpoints';
import { getDriversExpanded } from '../lib/prefs';

const YEARS = [2021, 2022];
const CHIP_LABEL = 'Totals exclude locations with errors';
const NOTE_270 = 'Totals for 270 of 278 locations: the locations with errors (8) are not included.';

const mkRow = (overrides: Record<string, any>) => ({
  location_id: 1,
  name: 'Test Location',
  load_order: 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 3,
  jrc_loss_ha: 4,
  sbtn_loss_by_year: { 2021: 1, 2022: 2 },
  jrc_loss_by_year: { 2021: 2, 2022: 2 },
  driver_perm_agric_ha: 1,
  driver_hard_commod_ha: 1,
  driver_shift_cult_ha: 1,
  driver_logging_ha: 1,
  driver_wildfire_ha: 1,
  driver_settle_infra_ha: 1,
  driver_other_nat_ha: 1,
  dominant_driver: 'None detected',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
  alert_area_ha: 5,
  sbtn_alert_area_ha: 2,
  jrc_alert_area_ha: 3,
  window_start: null,
  ...overrides,
});

/** The served aggregate of a finished 278-location list with 8 error members (totals over the 270). */
const AGG_SUBSET = mkRow({
  location_id: -1, name: 'All locations', excluded_count: 8, aggregate_scope: 'disclosed_subset',
  total_area_ha: 27000,
});
/** The served aggregate of a finished list with no error member. */
const AGG_ALL = mkRow({
  location_id: -1, name: 'All locations', excluded_count: 0, aggregate_scope: 'all', total_area_ha: 27800,
});
/** A withheld aggregate: every value blank, no scope. */
const AGG_WITHHELD = mkRow({
  location_id: -1, name: 'All locations', excluded_count: 8, aggregate_scope: null,
  total_area_ha: null, sbtn_loss_by_year: null, jrc_loss_by_year: null, sbtn_loss_ha: null, jrc_loss_ha: null,
  alert_area_ha: null, sbtn_alert_area_ha: null, jrc_alert_area_ha: null,
  driver_perm_agric_ha: null, driver_hard_commod_ha: null, driver_shift_cult_ha: null, driver_logging_ha: null,
  driver_wildfire_ha: null, driver_settle_infra_ha: null, driver_other_nat_ha: null,
});

const response = (aggregate: any, pending: number, locationsError: number) => ({
  list_id: 'test-list',
  aggregate,
  rows: [mkRow({ location_id: 10 })],
  pending,
  total: 278,
  locations_error: locationsError,
});

const renderPost = () => render(
  <PostTab listId="test-list" lossYears={YEARS} onLossYearsChange={() => {}}
    alertRange={null} onAlertRangeChange={() => {}} />,
);
const renderAlerts = () => render(
  <AlertsTab listId="test-list" lossYears={YEARS} onLossYearsChange={() => {}}
    alertRange={null} onAlertRangeChange={() => {}} />,
);

/** The "All locations" table row. */
const aggregateRow = async () => (await screen.findByText('All locations')).closest('tr') as HTMLElement;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDriversExpanded).mockReturnValue(false);
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
  void i18n.changeLanguage('en');
});

describe.each([
  // Size + SBTN + JRC (driver columns collapsed).
  ['PostTab', renderPost, () => vi.mocked(getPost2020), 3],
  // Size + natural forest (SBTN) + JRC forest + all alerts.
  ['AlertsTab', renderAlerts, () => vi.mocked(getAlerts), 4],
] as const)('%s "All locations" totals and the excluded-locations note', (_name, renderTab, mockFetch, chips) => {
  it(`270 ok + 8 error: totals shown, the note on each of the ${chips} totals with the counts`, async () => {
    mockFetch().mockResolvedValue(response(AGG_SUBSET, 0, 8) as any);
    renderTab();
    const row = await aggregateRow();
    const notes = within(row).getAllByRole('button', { name: CHIP_LABEL });
    expect(notes).toHaveLength(chips);
    expect(within(row).getByText(/27,000/)).toBeTruthy();   // the Size total is shown
    expect(within(row).queryByText(/of 278 (pending|without data)/)).toBeNull();

    fireEvent.click(notes[0]);
    expect(within(row).getByRole('dialog').textContent).toContain(NOTE_270);
  });

  it('no error member: totals shown with no note', async () => {
    mockFetch().mockResolvedValue(response(AGG_ALL, 0, 0) as any);
    renderTab();
    const row = await aggregateRow();
    expect(within(row).getByText(/27,800/)).toBeTruthy();
    expect(within(row).queryByRole('button', { name: CHIP_LABEL })).toBeNull();
  });

  it('a member still unfinished: "N of M pending", no totals and no note', async () => {
    mockFetch().mockResolvedValue(response(AGG_WITHHELD, 2, 8) as any);
    renderTab();
    const row = await aggregateRow();
    expect(within(row).getByText('2 of 278 pending')).toBeTruthy();
    expect(within(row).queryByText(/27,000/)).toBeNull();
    expect(within(row).queryByRole('button', { name: CHIP_LABEL })).toBeNull();
  });

  it('every member in error: "278 of 278 without data", no note', async () => {
    mockFetch().mockResolvedValue(response({ ...AGG_WITHHELD, excluded_count: 278 }, 0, 278) as any);
    renderTab();
    const row = await aggregateRow();
    expect(within(row).getByText('278 of 278 without data')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: CHIP_LABEL })).toBeNull();
  });
});

describe('PostTab driver columns', () => {
  it('expanded, each summed driver area also carries the note (Dominant Driver does not)', async () => {
    vi.mocked(getDriversExpanded).mockReturnValue(true);
    vi.mocked(getPost2020).mockResolvedValue(response(AGG_SUBSET, 0, 8) as any);
    renderPost();
    const row = await aggregateRow();
    expect(within(row).getAllByRole('button', { name: CHIP_LABEL })).toHaveLength(3 + 7);
  });
});

describe('the note in every locale', () => {
  it('en/es/fr/id/pt carry info.aggregateExcluded with {{n}}, {{m}} and {{k}}', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt'] as const) {
      const entry = i18n.getResourceBundle(lng, 'common').info.aggregateExcluded;
      expect(entry.title, lng).toBeTruthy();
      for (const ph of ['{{n}}', '{{m}}', '{{k}}']) expect(entry.body_0, `${lng} ${ph}`).toContain(ph);
    }
  });

  it('interpolates the counts in Spanish', async () => {
    await i18n.changeLanguage('es');
    vi.mocked(getAlerts).mockResolvedValue(response(AGG_SUBSET, 0, 8) as any);
    renderAlerts();
    const title = i18n.getResourceBundle('es', 'common').info.aggregateExcluded.title as string;
    fireEvent.click((await screen.findAllByRole('button', { name: title }))[0]);
    expect(screen.getByRole('dialog').textContent).toContain(
      'Totales de 270 de 278 ubicaciones: no se incluyen las ubicaciones con errores (8).',
    );
  });
});
