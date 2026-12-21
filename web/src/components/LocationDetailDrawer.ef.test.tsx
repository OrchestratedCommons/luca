// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import LocationDetailDrawer from './LocationDetailDrawer';
import { getEfLocationYears, getLocationDetail } from '../api/endpoints';
import type { EfRow, LocationDetail } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => '/api/export.csv'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getAlerts: vi.fn(),
  getEfLocationYears: vi.fn(),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

const makeDetail = (id: number): LocationDetail => ({
  location_id: id,
  name: `Loc ${id}`,
  annotation: null,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  total_area_ha: 100,
  loss_by_year_sbtn: { 2024: 1 },
  loss_by_year_jrc: { 2024: 2 },
  drivers: {},
  alert_area_ha: 4,
  sbtn_alert_area_ha: 2,
  jrc_alert_area_ha: 2,
  window_start: '2024-01-01',
  window_end: '2024-12-31',
  dominant_driver: 'None detected',
  is_tie: false,
});

const row = (over: Partial<EfRow>): EfRow => ({
  location_id: 10, name: 'Loc', load_order: 0, commodity: 'Cocoa', commodity_code: 'COCO', status: 'ok', error: null,
  total_area_ha: 100, yield_kg_ha: 1500, production_mg: 150, outside_tcl_coverage: false,
  ef: { total: 3.51184, co2: 3.0433, ch4: 0.4446, n2o: 0.0239 }, ...over,
});

const twoYears = [
  { year: 2024, row: row({}) },
  { year: 2023, row: row({ ef: { total: 2.5, co2: 2, ch4: 0.4, n2o: 0.1 } }) },
];

const mount = (locationId = 10, analyses: string[] = ['post2020', 'alerts', 'ef']) =>
  render(
    <LocationDetailDrawer listId="list-1" locationId={locationId} isOpen={true} onClose={() => {}} analyses={analyses} />,
  );

describe('LocationDetailDrawer emissions factors section', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getLocationDetail).mockImplementation(async (_l, id) => makeDetail(id));
  });

  it('renders years newest first with the five columns, (latest) on the newest, 4-decimal cells', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue(twoYears);
    mount();
    const section = await screen.findByTestId('drawer-ef-section');
    await waitFor(() => expect(section.querySelector('table')).toBeTruthy());
    const heads = [...section.querySelectorAll('thead th')].map((e) => e.textContent);
    expect(heads).toEqual(['Reporting year', 'Total (sum of gases)', 'CO2', 'CH4', 'N2O']);
    const rows = [...section.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
    expect(rows).toEqual([
      ['2024 (latest)', '3.5118', '3.0433', '0.4446', '0.0239'],
      ['2023', '2.5000', '2.0000', '0.4000', '0.1000'],
    ]);
    expect(section.textContent).toContain('t CO2e / t');
  });

  it('shows the processing word and no digit when one year is pending', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([
      { year: 2024, row: row({}) },
      { year: 2023, row: row({ status: 'pending', ef: null }) },
    ]);
    mount();
    const section = await screen.findByTestId('drawer-ef-section');
    await waitFor(() => expect(section.querySelector('h3')).toBeTruthy());
    expect(section.textContent).toContain('Processing…');
    expect(section.textContent).not.toMatch(/\d/);
    expect(section.querySelector('table')).toBeNull();
  });

  it('draws no section and makes no call for a list without ef', async () => {
    mount(10, ['post2020', 'alerts']);
    await screen.findByRole('heading', { name: 'Loc 10' });
    expect(screen.queryByTestId('drawer-ef-section')).toBeNull();
    expect(vi.mocked(getEfLocationYears)).not.toHaveBeenCalled();
  });

  it('places the section after the drivers group in DOM order', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue(twoYears);
    mount();
    const section = await screen.findByTestId('drawer-ef-section');
    const drivers = document.querySelector('.drivers-accordion-header') as HTMLElement;
    expect(drivers).toBeTruthy();
    expect(drivers.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the load-failed text when the fetch rejects', async () => {
    vi.mocked(getEfLocationYears).mockRejectedValue(new Error('boom'));
    mount();
    const section = await screen.findByTestId('drawer-ef-section');
    await waitFor(() => expect(section.textContent).toBe('Failed to load location details'));
  });

  it('draws no section for an empty result', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([]);
    mount();
    await waitFor(() => expect(vi.mocked(getEfLocationYears)).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('drawer-ef-section')).toBeNull());
  });

  it('draws a lone yield-needed row as the report does', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([{ year: 2024, row: row({ status: 'yield_needed', ef: null }) }]);
    mount();
    const section = await screen.findByTestId('drawer-ef-section');
    await waitFor(() => expect(section.querySelector('tbody tr')).toBeTruthy());
    expect(section.querySelector('tbody tr')!.textContent).toBe('2024 (latest)Yield needed');
  });

  it('drops a response for a superseded location', async () => {
    let resolveFirst!: (v: { year: number; row: EfRow }[]) => void;
    vi.mocked(getEfLocationYears).mockImplementation((_l, id) =>
      id === 10
        ? new Promise((res) => { resolveFirst = res; })
        : Promise.resolve([{ year: 2022, row: row({ location_id: 11, ef: { total: 9, co2: 8, ch4: 0.5, n2o: 0.5 } }) }]),
    );
    const { rerender } = mount(10);
    await waitFor(() => expect(vi.mocked(getEfLocationYears)).toHaveBeenCalledWith('list-1', 10));
    rerender(<LocationDetailDrawer listId="list-1" locationId={11} isOpen={true} onClose={() => {}} analyses={['post2020', 'alerts', 'ef']} />);
    await waitFor(() => expect(screen.getByTestId('drawer-ef-section').textContent).toContain('9.0000'));
    resolveFirst([{ year: 2024, row: row({}) }]);
    await new Promise((r) => setTimeout(r, 20));
    const text = screen.getByTestId('drawer-ef-section').textContent!;
    expect(text).toContain('9.0000');
    expect(text).not.toContain('3.5118');
  });
});
