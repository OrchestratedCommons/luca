// SPDX-License-Identifier: Apache-2.0

// A finished list's error rows are labelled truthfully on the "All locations" row of both
// results tabs: when every member is in error, "M of M without data", never "M of M pending"; when only some
// are, the totals over the rest are shown (with the excluded-locations note). A list still running keeps "pending" for rows
// that are genuinely unfinished. The withheld/emitted verdict itself is unchanged (no metrics until the analysis
// has finished).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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

const SHARED_LOSS_YEARS = [2021, 2022];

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
  sbtn_loss_ha: 0,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: { 2021: 0, 2022: 0 },
  jrc_loss_by_year: { 2021: 0, 2022: 0 },
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None detected',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: null,
  ...overrides,
});

const AGG = mkRow({ location_id: -1, name: 'All locations' });

const renderPostTab = () => render(
  <PostTab
    listId="test-list"
    lossYears={SHARED_LOSS_YEARS}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

const renderAlertsTab = () => render(
  <AlertsTab
    listId="test-list"
    lossYears={SHARED_LOSS_YEARS}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDriversExpanded).mockReturnValue(false);
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
  void i18n.changeLanguage('en');
});

describe('PostTab "All locations" label', () => {
  // Operator ruling (both tabs work the same): a finished list with 270 ok + 8 error shows the totals over the
  // 270 with a note that they leave out the 8 error locations (ResultsTabs.excludedNote.test.tsx); the served
  // pending no longer counts error rows, so no withheld label is rendered.
  it('a COMPLETE list with 270 ok + 8 error emits the totals, so no withheld label is rendered', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      aggregate: { ...AGG, excluded_count: 8, aggregate_scope: 'disclosed_subset' },
      rows: [mkRow({ location_id: 10 })],
      pending: 0,
      total: 278,
      locations_error: 8,
    } as any);

    renderPostTab();
    await screen.findByText('All locations');
    expect(screen.queryByText('8 of 278 without data')).toBeNull();
    expect(screen.queryByText('8 of 278 pending')).toBeNull();
    expect(screen.queryByText('0 of 278 pending')).toBeNull();
  });

  it('an all-error list with no unfinished row reads "278 of 278 without data"', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 0,
      total: 278,
      locations_error: 278,
    } as any);

    renderPostTab();
    await screen.findByText('All locations');
    expect(screen.getByText('278 of 278 without data')).toBeTruthy();
    expect(screen.queryByText('278 of 278 pending')).toBeNull();
  });

  it('a list still running keeps "N of M pending" for genuinely unfinished rows', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 9,
      total: 278,
      locations_error: 8,
    } as any);

    renderPostTab();
    await screen.findByText('All locations');
    expect(screen.getByText('9 of 278 pending')).toBeTruthy();
    expect(screen.queryByText('9 of 278 without data')).toBeNull();
  });

  it('control: a withheld aggregate with NO error rows still reads "pending"', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 3,
      total: 278,
      locations_error: 0,
    } as any);

    renderPostTab();
    await screen.findByText('All locations');
    expect(screen.getByText('3 of 278 pending')).toBeTruthy();
  });
});

describe('AlertsTab "All locations" label', () => {
  it('a RUNNING list with 2 unfinished rows and 8 errors reads "2 of 278 pending", never "without data"', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 2,
      total: 278,
      locations_error: 8,
    } as any);

    renderAlertsTab();
    await screen.findByText('All locations');
    expect(screen.getByText('2 of 278 pending')).toBeTruthy();
    expect(screen.queryByText('2 of 278 without data')).toBeNull();
  });

  // In the served alerts response `pending` counts only genuinely-unfinished rows:
  // app/results/queries.py classify() puts FAILED members in ALERTS_CLASS_EXCLUDED, never ALERTS_CLASS_PENDING.
  // So the alerts shape (270 ok + 8 error, list COMPLETE) has pending=0 and the backend emits the
  // aggregate (contributors=270); the withheld label is not rendered at all.
  it('the fact-5 alerts shape (270 ok + 8 error) emits the aggregate, so no withheld label is rendered', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 0,
      total: 278,
      locations_error: 8,
    } as any);

    renderAlertsTab();
    await screen.findByText('All locations');
    expect(screen.queryByText('8 of 278 without data')).toBeNull();
    expect(screen.queryByText('8 of 278 pending')).toBeNull();
    expect(screen.queryByText('0 of 278 pending')).toBeNull();
  });

  it('an all-error alerts list with no unfinished row reads "278 of 278 without data"', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 0,
      total: 278,
      locations_error: 278,
    } as any);

    renderAlertsTab();
    await screen.findByText('All locations');
    expect(screen.getByText('278 of 278 without data')).toBeTruthy();
    expect(screen.queryByText('278 of 278 pending')).toBeNull();
  });

  it('a list still running keeps "N of M pending" for genuinely unfinished rows', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'test-list',
      aggregate: AGG,
      rows: [mkRow({ location_id: 10 })],
      pending: 9,
      total: 278,
      locations_error: 8,
    } as any);

    renderAlertsTab();
    await screen.findByText('All locations');
    expect(screen.getByText('9 of 278 pending')).toBeTruthy();
    expect(screen.queryByText('9 of 278 without data')).toBeNull();
  });
});

describe('the label exists in every locale', () => {
  it('en/es/fr/id/pt each carry table.nOfMNoData with the same placeholders', () => {
    for (const lng of ['en', 'es', 'fr', 'id', 'pt'] as const) {
      const value = i18n.getResourceBundle(lng, 'common').table.nOfMNoData as string;
      expect(value, lng).toBeTruthy();
      expect(value, lng).toContain('{{n}}');
      expect(value, lng).toContain('{{m}}');
    }
    expect(i18n.getResourceBundle('es', 'common').table.nOfMNoData).toBe('{{n}} de {{m}} sin datos');
  });
});
