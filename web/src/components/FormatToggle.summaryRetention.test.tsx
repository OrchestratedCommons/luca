// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getListVizStatus: vi.fn(),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getMeta: vi.fn(() => Promise.resolve({
    loss_years: [2021, 2022, 2023, 2024, 2025],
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

// Force parent format state to "summary" through the existing onChange seam.
vi.mock('./FormatToggle', async () => {
  const React = await import('react');

  const ForcedSummaryToggle = ({
    value,
    onChange,
  }: {
    value: 'summary' | 'hectares' | 'pct';
    onChange: (next: 'summary' | 'hectares' | 'pct') => void;
  }) => {
    React.useEffect(() => {
      onChange('summary');
    }, [onChange]);

    return (
      <div className="format-toggle">
        <div className="format-toggle-buttons">
          <button className={`toggle-button ${value === 'hectares' ? 'active' : ''}`}>HECTARES</button>
          <button className={`toggle-button ${value === 'pct' ? 'active' : ''}`}>% OF LOCATION</button>
        </div>
      </div>
    );
  };

  return { default: ForcedSummaryToggle };
});

import PostTab from './PostTab';
import AlertsTab from './AlertsTab';
import i18n from '../lib/i18n';
import { getAlerts, getListVizStatus, getPost2020 } from '../api/endpoints';
import { getDriversExpanded } from '../lib/prefs';

const HERE = dirname(fileURLToPath(import.meta.url));
const srcPath = (relativeFromComponentsDir: string) => resolve(HERE, relativeFromComponentsDir);

const SHARED_LOSS_YEARS = [2021, 2022, 2023, 2024, 2025];

const mkPostRow = (overrides: Record<string, unknown>) => ({
  location_id: 1,
  name: 'Post Row',
  load_order: 0,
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
  sbtn_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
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
  ...overrides,
});

describe('FormatToggle summary retention', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getDriversExpanded).mockReturnValue(false);
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
  });

  it('preserves summary machinery census and durable retention marker', () => {
    const postTabSrc = readFileSync(srcPath('./PostTab.tsx'), 'utf-8');
    const alertsTabSrc = readFileSync(srcPath('./AlertsTab.tsx'), 'utf-8');
    const formatSrc = readFileSync(srcPath('../lib/format.ts'), 'utf-8');
    const resultsTypesSrc = readFileSync(srcPath('../types/results.ts'), 'utf-8');
    const toggleSrc = readFileSync(srcPath('./FormatToggle.tsx'), 'utf-8');

    expect((postTabSrc.match(/format === 'summary'/g) ?? []).length).toBe(2);
    expect((alertsTabSrc.match(/format === 'summary'/g) ?? []).length).toBe(3);
    expect((postTabSrc.match(/yesNo\(/g) ?? []).length).toBe(2);
    expect((alertsTabSrc.match(/yesNo\(/g) ?? []).length).toBe(3);
    expect(formatSrc).toContain('export const yesNo = (v: number) => (v > 0 ? "Yes" : "No");');
    expect(resultsTypesSrc).toContain('export type FormatMode = "summary" | "hectares" | "pct";');

    for (const loc of ['en', 'es', 'fr', 'id', 'pt']) {
      const localeSrc = readFileSync(srcPath(`../locales/${loc}/common.json`), 'utf-8');
      expect((localeSrc.match(/"summary"/g) ?? []).length).toBeGreaterThanOrEqual(1);
    }

    expect(toggleSrc).toContain('OPERATOR-RULINGS-20260803-morning-drain');
    expect(toggleSrc).toContain('64a22f80ae4e61a2');
    expect(toggleSrc).toContain('summaryRetention');
    expect(toggleSrc).toMatch(/risk/i);
  });

  it('PostTab summary branches still render Yes/No when format is forced to summary', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'test-list',
      aggregate: null,
      rows: [
        mkPostRow({ location_id: 101, name: 'Post Positive', sbtn_loss_ha: 5, jrc_loss_ha: 2 }),
        mkPostRow({ location_id: 102, name: 'Post Zero', sbtn_loss_ha: 0, jrc_loss_ha: 0 }),
      ],
    } as any);

    render(
      <PostTab
        listId="test-list"
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await screen.findByText('Post Positive');

    await waitFor(() => {
      const positiveRow = screen.getByText('Post Positive').closest('tr');
      const zeroRow = screen.getByText('Post Zero').closest('tr');
      expect(positiveRow).toBeTruthy();
      expect(zeroRow).toBeTruthy();

      const posCells = positiveRow!.querySelectorAll('td');
      const zeroCells = zeroRow!.querySelectorAll('td');
      expect(posCells[3].textContent?.trim()).toBe('Yes');
      expect(posCells[4].textContent?.trim()).toBe('Yes');
      expect(zeroCells[3].textContent?.trim()).toBe('No');
      expect(zeroCells[4].textContent?.trim()).toBe('No');
    });
  });

  it('AlertsTab summary branches still render Yes/No when format is forced to summary', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        {
          location_id: 201,
          name: 'Alerts Positive',
          load_order: 0,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 4,
          sbtn_alert_area_ha: 3,
          jrc_alert_area_ha: 2,
          window_start: null,
        },
        {
          location_id: 202,
          name: 'Alerts Zero',
          load_order: 1,
          status: 'ok',
          error: null,
          wire_state: 'Complete',
          total_area_ha: 100,
          alert_area_ha: 0,
          sbtn_alert_area_ha: 0,
          jrc_alert_area_ha: 0,
          window_start: null,
        },
      ],
    } as any);

    render(
      <AlertsTab
        listId="list-1"
        lossYears={SHARED_LOSS_YEARS}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await screen.findByText('Alerts Positive');

    await waitFor(() => {
      const positiveRow = screen.getByText('Alerts Positive').closest('tr');
      const zeroRow = screen.getByText('Alerts Zero').closest('tr');
      expect(positiveRow).toBeTruthy();
      expect(zeroRow).toBeTruthy();

      const posCells = positiveRow!.querySelectorAll('td');
      const zeroCells = zeroRow!.querySelectorAll('td');
      expect(posCells[3].textContent?.trim()).toBe('Yes');
      expect(posCells[4].textContent?.trim()).toBe('Yes');
      expect(posCells[5].textContent?.trim()).toBe('Yes');
      expect(zeroCells[3].textContent?.trim()).toBe('No');
      expect(zeroCells[4].textContent?.trim()).toBe('No');
      expect(zeroCells[5].textContent?.trim()).toBe('No');
    });
  });

  it('real FormatToggle accepts value="summary" without crashing and shows two non-active buttons', async () => {
    const { default: RealFormatToggle } = await vi.importActual<typeof import('./FormatToggle')>('./FormatToggle');

    render(<RealFormatToggle value="summary" onChange={vi.fn()} />);

    const toggleButtons = screen.getAllByRole('button').filter((el) => el.classList.contains('toggle-button'));
    expect(toggleButtons).toHaveLength(2);
    expect(toggleButtons.some((el) => el.classList.contains('active'))).toBe(false);
    expect(toggleButtons[0]?.textContent?.trim()).toBe(i18n.t('format.hectares', { ns: 'common' }));
    expect(toggleButtons[1]?.textContent?.trim()).toBe(i18n.t('format.pctOfLocation', { ns: 'common' }));
    expect(
      screen
        .queryAllByRole('button', { name: i18n.t('format.summary', { ns: 'common' }) })
        .filter((el) => el.classList.contains('toggle-button')),
    ).toHaveLength(0);
  });
});
