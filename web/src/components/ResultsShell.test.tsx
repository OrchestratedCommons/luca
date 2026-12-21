// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResultsShell from './ResultsShell';
import { setLossYears } from '../lib/lossConfig';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLists: vi.fn(),
    getPost2020: vi.fn(),
    getAlerts: vi.fn(),
    getExportUrl: vi.fn(() => '/api/lists/list-1/export?analysis=alerts'),
    downloadCsv: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getAlerts, getLists, getPost2020, getExportUrl } from '../api/endpoints';
import MapView from './MapView';
import i18n from '../lib/i18n';

/**
 * MapViewProps is a `surface`-discriminated union. ResultsShell always mounts the location arm (no
 * `surface` prop, so the default), so narrow before reading location-arm-only members off the mocked
 * call record.
 */
const locationArmProps = (props: unknown): any =>
  props != null && typeof props === 'object' && 'location' in props ? props : undefined;

const postRow = {
  location_id: 101,
  name: 'Fixture Loc',
  load_order: 0,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 2,
  jrc_loss_ha: 1,
  sbtn_loss_by_year: { 2021: 1, 2022: 1 },
  jrc_loss_by_year: { 2021: 1, 2022: 0 },
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: true,
  jrc_flag: true,
};

const alertsRow = {
  location_id: 101,
  name: 'Fixture Loc',
  load_order: 0,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 100,
  alert_area_ha: 3,
  sbtn_alert_area_ha: 2,
  jrc_alert_area_ha: 1,
  window_start: '2024-01-01',
  window_start_mode: 'auto',
  window_end: '2024-06-30',
  window_end_mode: 'auto',
};

const renderShell = (entry = '/lists/list-1?tab=post2020') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/lists/:listId" element={<ResultsShell />} />
      </Routes>
    </MemoryRouter>,
  );

describe('ResultsShell map temporal lift', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setLossYears([2021, 2022]);

    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'List 1',
        location_count: 1,
        commodity: null,
        analyses: ['post2020', 'alerts'],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: 1,
        total: 1,
      },
    ] as any);

    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'list-1',
      rows: [postRow],
      aggregate: null,
    } as any);

    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      rows: [alertsRow],
      aggregate: null,
      window: {
        start_date: '2024-01-01',
        start_mode: 'auto',
        end_date: '2024-06-30',
        end_mode: 'auto',
        floor: '2024-01-01',
        stamp: '2024-06-30',
      },
    } as any);
  });

  it('value-locks and renders the localized alerts tab label', async () => {
    expect(i18n.t('tab.recentDisturbanceAlerts', { ns: 'alerts' })).toBe('RECENT DISTURBANCE ALERTS');

    renderShell();

    expect(
      await screen.findByRole('button', {
        name: i18n.t('tab.recentDisturbanceAlerts', { ns: 'alerts' }),
      }),
    ).toBeTruthy();
  });

  it('renders translated metadata copy in es locale', async () => {
    const prev = i18n.language;
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'List 1',
        location_count: 1,
        commodity: 'coffee',
        analyses: ['post2020', 'alerts'],
        last_run: '2025-01-20T00:00:00Z',
        created_at: null,
        status: 'COMPLETE',
        computed: 1,
        total: 1,
      },
    ] as any);

    await i18n.changeLanguage('es');
    try {
      renderShell();

      expect(await screen.findByRole('button', { name: i18n.t('results.postTab', { ns: 'alerts', lng: 'es' }) })).toBeTruthy();
      expect(screen.getByText(i18n.t('results.locationsCount', { ns: 'alerts', lng: 'es', n: 1 }))).toBeTruthy();
      expect(screen.getByText(`${i18n.t('results.commodityLabel', { ns: 'alerts', lng: 'es' })} coffee`)).toBeTruthy();
      expect(screen.getByText((text) => text.startsWith(i18n.t('results.analysisUpdated', { ns: 'alerts', lng: 'es' })))).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it.each(['es', 'pt', 'fr', 'id'])('switches alerts tab label when locale changes to %s', async (lng) => {
    const prev = i18n.language;
    const trAlertsTab = i18n.t('tab.recentDisturbanceAlerts', { ns: 'alerts', lng });

    expect(trAlertsTab).not.toBe('RECENT DISTURBANCE ALERTS');

    await i18n.changeLanguage('en');
    try {
      renderShell();
      expect(await screen.findByRole('button', { name: 'RECENT DISTURBANCE ALERTS' })).toBeTruthy();

      await i18n.changeLanguage(lng);
      expect(await screen.findByRole('button', { name: trAlertsTab })).toBeTruthy();
    } finally {
      await i18n.changeLanguage(prev || 'en');
    }
  });

  it('renders incomplete note with counts and percent for partial list', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'List 1',
        location_count: 5,
        commodity: null,
        analyses: ['post2020', 'alerts'],
        last_run: null,
        created_at: null,
        status: 'INCOMPLETE',
        computed: 3,
        total: 5,
      },
    ] as any);

    renderShell();

    const note = await screen.findByTestId('list-incomplete-note');
    expect(note.textContent).toContain('3');
    expect(note.textContent).toContain('5');
    expect(note.textContent).toContain('60%');
  });

  it('uses countless incomplete note when INCOMPLETE counts contradict full completion', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'List 1',
        location_count: 5,
        commodity: null,
        analyses: ['post2020', 'alerts'],
        last_run: null,
        created_at: null,
        status: 'INCOMPLETE',
        computed: 5,
        total: 5,
      },
    ] as any);

    renderShell();

    const note = await screen.findByTestId('list-incomplete-note');
    expect(note.textContent).toMatch(/could not confirm/i);
    expect(note.textContent).not.toMatch(/\d/);
  });

  it('seeds the data-driven default alert range from the server window', async () => {
    renderShell();

    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalledWith('list-1', undefined, undefined);
    });

    fireEvent.click(await screen.findByRole('button', { name: /RECENT DISTURBANCE ALERTS/i }));
    await screen.findByText('Fixture Loc');

    await waitFor(() => {
      const calls = vi.mocked(getAlerts).mock.calls;
      expect(calls.some((c) => c[0] === 'list-1' && c[1] === '2024-01-01' && c[2] === '2024-06-30')).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
    await waitFor(() => {
      expect(vi.mocked(getExportUrl)).toHaveBeenLastCalledWith('list-1', 'alerts', '2024-01-01', '2024-06-30');
    });
  });

  it('failing-negative-control: does NOT seed a range when the server window is null', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      rows: [alertsRow],
      aggregate: null,
      window: null,
    } as any);

    renderShell();

    fireEvent.click(await screen.findByRole('button', { name: /RECENT DISTURBANCE ALERTS/i }));
    await screen.findByText('Fixture Loc');

    await waitFor(() => {
      const calls = vi.mocked(getAlerts).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((c) => c[1] === undefined && c[2] === undefined)).toBe(true);
    });
  });

  it('seeds shared alertRange before Alerts tab is visited, so Post-tab map inherits default', async () => {
    renderShell('/lists/list-1?tab=post2020');

    await screen.findByText('Fixture Loc');
    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalledWith('list-1', undefined, undefined);
    });

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    await waitFor(() => {
      const calls = vi.mocked(MapView).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(
        calls.some(
          ([props]) => {
            const arm = locationArmProps(props);
            return (
              arm?.alertRange?.start === '2024-01-01' &&
              arm?.alertRange?.end === '2024-06-30' &&
              arm?.alertsWindow?.floor === '2024-01-01' &&
              arm?.alertsWindow?.stamp === '2024-06-30'
            );
          },
        ),
      ).toBe(true);
    });
  });

  it('propagates loss-years set on Post-2020 into Alerts map entry', async () => {
    renderShell();

    await screen.findByText('Fixture Loc');
    fireEvent.click(screen.getByRole('button', { name: '2021' }));

    fireEvent.click(screen.getByRole('button', { name: /RECENT DISTURBANCE ALERTS/i }));
    await screen.findByText('Fixture Loc');

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(props).toEqual(expect.objectContaining({ lossYears: [2022] }));
  });

  it('propagates alert range set on Alerts into Post-2020 map entry', async () => {
    renderShell('/lists/list-1?tab=alerts');

    await screen.findByText('Fixture Loc');

    // Wait for seed fetch #2 to settle before user edits.
    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenLastCalledWith('list-1', '2024-01-01', '2024-06-30');
    });

    fireEvent.click(screen.getByRole('button', { name: /Alerts .*→.*ⓘ/i }));
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: '2024-02-01' } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: '2024-05-31' } });
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('actions.applyRange', { ns: 'common' }) }),
    );

    fireEvent.click(screen.getByRole('button', { name: /POST-2020 RISK ASSESSMENT/i }));
    await screen.findByText('Fixture Loc');

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0];
    expect(props).toEqual(
      expect.objectContaining({
        alertRange: { start: '2024-02-01', end: '2024-05-31' },
      }),
    );
  });

  it('does not re-seed default alert range after it is manually cleared (set to null) by the user', async () => {
    renderShell('/lists/list-1?tab=post2020');

    await screen.findByText('Fixture Loc');
    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalledWith('list-1', undefined, undefined);
    });

    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));

    let lastProps: any = null;
    await waitFor(() => {
      const calls = vi.mocked(MapView).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      lastProps = calls.at(-1)?.[0];
      expect(lastProps?.alertRange?.start).toBe('2024-01-01');
    });

    // Simulate clearing the date range filter
    lastProps.onAlertRangeChange(null);

    await new Promise((resolve) => setTimeout(resolve, 50));

    await waitFor(() => {
      const calls = vi.mocked(MapView).mock.calls;
      const finalProps = locationArmProps(calls.at(-1)?.[0]);
      expect(finalProps?.alertRange).toBeNull();
    });
  });

  it('preserves user clear of alertRange across tab switches and prevents remount re-seeding', async () => {
    renderShell('/lists/list-1?tab=post2020');

    await screen.findByText('Fixture Loc');
    await waitFor(() => {
      expect(vi.mocked(getAlerts)).toHaveBeenCalledWith('list-1', undefined, undefined);
    });

    // 1. Fire MAP, fetch and verify pre-seeded default is resolved on MapView
    fireEvent.click(screen.getByRole('button', { name: /^map$/i }));
    let lastProps: any = null;
    await waitFor(() => {
      const calls = vi.mocked(MapView).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      lastProps = calls.at(-1)?.[0];
      expect(lastProps?.alertRange?.start).toBe('2024-01-01');
    });

    // 2. Clear filters
    lastProps.onAlertRangeChange(null);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // 3. Switch to Alerts tab (unmounting PostTab and mounting AlertsTab for the first time)
    fireEvent.click(screen.getByRole('button', { name: /RECENT DISTURBANCE ALERTS/i }));
    await screen.findByText('Fixture Loc');

    // 4. Wait for any micro-tasks & verify AlertsTab renders with the cleared 'null' selection,
    // rather than re-triggering parent state updates to push the standard dates back to default.
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Open map overlay from Alerts tab and verify map receives null (cleared filter)
    fireEvent.click(screen.getAllByRole('button', { name: /map/i })[0]);
    await waitFor(() => {
      const calls = vi.mocked(MapView).mock.calls;
      const finalProps = locationArmProps(calls.at(-1)?.[0]);
      expect(finalProps?.alertRange).toBeNull();
    });
  });
});
