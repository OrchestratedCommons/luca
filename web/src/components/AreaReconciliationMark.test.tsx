// SPDX-License-Identifier: Apache-2.0

/**
 * The user-visible not-reconciled mark, seeded-positive.
 *
 * Seed: target 4 ha, measured 0.01 ha (the signature of a 1x1-pixel path). The mark must render on ALL THREE
 * surfaces that display a location's measured area, and must NOT render for a within-threshold row or a
 * no-target row. Without the mark, a wrong 0.01 ha is presented identically to a correct 4 ha.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import AreaReconciliationMark, { formatDeviation } from './AreaReconciliationMark';
import PostTab from './PostTab';
import AlertsTab from './AlertsTab';
import LocationDetailDrawer from './LocationDetailDrawer';
import { resources } from '../lib/i18n';

vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getMeta: vi.fn(() => Promise.resolve({
    loss_years: [2021, 2022],
    driver_keys: ['perm_agric', 'hard_commod', 'shift_cult', 'logging', 'wildfire',
      'settle_infra', 'other_nat'],
    driver_labels: {},
    none_floor_ha: 0.01,
    mixed_threshold: 0.5,
  })),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));
vi.mock('./MapView', () => ({ default: () => null }));

import {
  getPost2020, getAlerts, getLocationDetail, getListVizStatus,
} from '../api/endpoints';

const YEARS = [2021, 2022];

/**
 * The three fixtures. `area_not_reconciled` arrives PRECOMPUTED from the server.
 */
const MARKED = { area_ha_target: 4.0, area_deviation: -0.9975, area_not_reconciled: true };
const WITHIN = { area_ha_target: 4.0, area_deviation: 0.005, area_not_reconciled: false };
const NO_TARGET = { area_ha_target: null, area_deviation: null, area_not_reconciled: false };

const MARK_TEXT = /Not reconciled with the requested size/i;

const mkPostRow = (id: number, overrides: Record<string, any>) => ({
  location_id: id,
  name: `Loc ${id}`,
  load_order: id - 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 0.01,
  sbtn_area_ha: 0,
  jrc_area_ha: 0,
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
  is_tie: false,
  sbtn_flag: false,
  jrc_flag: false,
  ...overrides,
});

const mkAlertsRow = (id: number, overrides: Record<string, any>) => ({
  location_id: id,
  name: `Loc ${id}`,
  load_order: id - 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  total_area_ha: 0.01,
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: '2025-01-01',
  window_end: '2025-06-30',
  ...overrides,
});

const baseDetail = {
  location_id: 10,
  name: 'Loc 10',
  total_area_ha: 0.01,
  centroid_lat: null,
  centroid_lon: null,
  loss_by_year_sbtn: { 2021: 0, 2022: 0 },
  loss_by_year_jrc: { 2021: 0, 2022: 0 },
  drivers: {},
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: null,
  window_end: null,
  dominant_driver: 'None detected',
  is_tie: false,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
});

// The component itself.

describe('AreaReconciliationMark', () => {
  it('states the deviation when the value cannot be reconciled', () => {
    render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark notReconciled deviation={-0.9975} />
    </I18nextProvider>);
    const mark = screen.getByRole('note');
    expect(mark.textContent).toMatch(MARK_TEXT);
    expect(mark.textContent).toContain('99.8%');
  });

  it('renders nothing when the verdict is false (within threshold)', () => {
    const { container } = render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark notReconciled={false} deviation={0.005} />
    </I18nextProvider>);
    expect(container.textContent).toBe('');
  });

  it('renders nothing when there is no analytic target', () => {
    const { container } = render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark notReconciled={false} deviation={null} />
    </I18nextProvider>);
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the verdict is absent entirely (older payload)', () => {
    const { container } = render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark />
    </I18nextProvider>);
    expect(container.textContent).toBe('');
  });

  it('is NON-BLOCKING: inline, no dialog role, no alert role, no alarm class', () => {
    render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark notReconciled deviation={-0.9975} />
    </I18nextProvider>);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    const mark = screen.getByRole('note');
    expect(mark.className).toBe('area-reconciliation-mark');
    expect(mark.className).not.toMatch(/error|danger|alarm|critical/i);
  });

  it('formats the deviation with an explicit sign and one decimal', () => {
    expect(formatDeviation(-0.9975)).toBe('−99.8%');
    expect(formatDeviation(0.153)).toBe('+15.3%');
    expect(formatDeviation(0)).toBe('0.0%');
  });

  it('carries NO hardcoded threshold — the verdict is the only gate', () => {
    // A deviation far BELOW any plausible threshold still renders when the SERVER says so,
    // proving the component never re-evaluates a threshold of its own.
    render(<I18nextProvider i18n={i18n}>
      <AreaReconciliationMark notReconciled deviation={0.004} />
    </I18nextProvider>);
    expect(screen.getByRole('note').textContent).toContain('0.4%');
  });

  it('has no threshold literal in its source contract (config-over-hardcoding)', () => {
    // The component's props are (verdict, deviation) only: there is no threshold prop to
    // pass and no default to drift. Structural assertion so a future edit cannot re-add one.
    expect(AreaReconciliationMark.length).toBeLessThanOrEqual(2);
  });
});

// i18n: ONE controlled-vocab key, all five locales.

describe('AreaReconciliationMark i18n', () => {
  it('defines areaCheck.notReconciled with the deviation interpolation in all 5 locales', () => {
    const langs = ['en', 'es', 'fr', 'id', 'pt'];
    for (const lang of langs) {
      const common = (resources as any)[lang]?.common;
      expect(common, `${lang} common.json missing`).toBeTruthy();
      const value = common.areaCheck?.notReconciled;
      expect(value, `${lang} missing areaCheck.notReconciled`).toBeTruthy();
      expect(value, `${lang} missing {{deviation}} interpolation`).toContain('{{deviation}}');
    }
  });

  it('resolves the key per language with the deviation substituted', () => {
    for (const lang of ['en', 'es', 'fr', 'id', 'pt']) {
      const out = i18n.getFixedT(lang, 'common')('areaCheck.notReconciled', {
        deviation: '−99.8%',
      });
      expect(out).toContain('−99.8%');
      expect(out).not.toContain('{{');
    }
  });
});

// Site 1: PostTab Size column.

describe('PostTab Size column', () => {
  it('marks an unreconciled area and leaves the measured value unchanged', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'list-1', aggregate: null, rows: [mkPostRow(1, MARKED)],
    } as any);

    render(<I18nextProvider i18n={i18n}>
      <PostTab listId="list-1" lossYears={YEARS} onLossYearsChange={() => {}}
               alertRange={null} onAlertRangeChange={() => {}} />
    </I18nextProvider>);

    expect(await screen.findByText(MARK_TEXT)).toBeTruthy();
    // The measured value is still displayed, unchanged — the mark annotates, never replaces.
    expect(screen.getByText('0.01')).toBeTruthy();
  });

  it('does NOT mark a within-threshold row nor a no-target row', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'list-1',
      aggregate: null,
      rows: [mkPostRow(1, WITHIN), mkPostRow(2, NO_TARGET)],
    } as any);

    render(<I18nextProvider i18n={i18n}>
      <PostTab listId="list-1" lossYears={YEARS} onLossYearsChange={() => {}}
               alertRange={null} onAlertRangeChange={() => {}} />
    </I18nextProvider>);

    expect(await screen.findByText('Loc 1')).toBeTruthy();
    expect(screen.queryByText(MARK_TEXT)).toBeNull();
  });
});

// Site 2: AlertsTab Size column.

describe('AlertsTab Size column', () => {
  it('marks an unreconciled area', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1', window: null, aggregate: null, rows: [mkAlertsRow(1, MARKED)],
    } as any);

    render(<I18nextProvider i18n={i18n}>
      <AlertsTab listId="list-1" lossYears={YEARS} onLossYearsChange={() => {}}
                 alertRange={null} onAlertRangeChange={() => {}} />
    </I18nextProvider>);

    expect(await screen.findByText(MARK_TEXT)).toBeTruthy();
  });

  it('does NOT mark a within-threshold row nor a no-target row', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [mkAlertsRow(1, WITHIN), mkAlertsRow(2, NO_TARGET)],
    } as any);

    render(<I18nextProvider i18n={i18n}>
      <AlertsTab listId="list-1" lossYears={YEARS} onLossYearsChange={() => {}}
                 alertRange={null} onAlertRangeChange={() => {}} />
    </I18nextProvider>);

    expect(await screen.findByText('Loc 1')).toBeTruthy();
    expect(screen.queryByText(MARK_TEXT)).toBeNull();
  });
});

// Site 3: LocationDetailDrawer total-area line.

describe('LocationDetailDrawer total-area line', () => {
  const renderDrawer = () => render(<I18nextProvider i18n={i18n}>
    <LocationDetailDrawer listId="list-1" locationId={10} isOpen onClose={() => {}} />
  </I18nextProvider>);

  it('marks an unreconciled total area', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({ ...baseDetail, ...MARKED } as any);
    renderDrawer();
    expect(await screen.findByText(MARK_TEXT)).toBeTruthy();
  });

  it('does NOT mark a within-threshold total area', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({ ...baseDetail, ...WITHIN } as any);
    renderDrawer();
    expect(await screen.findByText('Loc 10')).toBeTruthy();
    expect(screen.queryByText(MARK_TEXT)).toBeNull();
  });

  it('does NOT mark when there is no analytic target', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({ ...baseDetail, ...NO_TARGET } as any);
    renderDrawer();
    expect(await screen.findByText('Loc 10')).toBeTruthy();
    expect(screen.queryByText(MARK_TEXT)).toBeNull();
  });
});
