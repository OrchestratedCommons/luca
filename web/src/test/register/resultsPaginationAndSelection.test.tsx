// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getLists: vi.fn(),
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

vi.mock('../../components/MapView', () => ({ default: () => null }));
vi.mock('../../components/OverlayMapView', () => ({ default: () => null }));

import PostTab from '../../components/PostTab';
import ResultsShell from '../../components/ResultsShell';
import AppShell from '../../components/AppShell';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import {
  getPost2020,
  getLists,
  getLocationDetail,
} from '../../api/endpoints';

const __dirname = dirname(fileURLToPath(import.meta.url));

const mkPostRow = (overrides: Record<string, any> = {}) => ({
  location_id: 1,
  name: 'Location 1',
  load_order: 1,
  status: 'ok',
  error: null,
  wire_state: 'Complete' as const,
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
  dominant_driver: 'None',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
  ...overrides,
});

describe('register conformance', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('Post-2020 pagination coexists with aggregate row using >50 rows (non-vacuous)', async () => {
    const rows = Array.from({ length: 51 }, (_, i) => mkPostRow({
      location_id: i + 1,
      name: `Location ${i + 1}`,
      load_order: i + 1,
      total_area_ha: 100 + i,
    }));
    const aggregate = mkPostRow({
      location_id: -1,
      name: 'Aggregate',
      total_area_ha: 999,
    });

    vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', rows, aggregate });

    render(<PostTab
        listId="list-1"
        analyses={['post2020']}
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />);

    await screen.findByText('Location 1');
    expect(screen.getByText('All locations')).toBeTruthy();
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    const nextBtn = screen.getByRole('button', { name: 'Next' });
    expect(nextBtn.hasAttribute('disabled')).toBe(false);
  });

  it('row click applies selected class in PostTab table', async () => {
    const rows = [mkPostRow({ location_id: 11, name: 'Alpha' }), mkPostRow({ location_id: 12, name: 'Beta' })];
    vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', rows, aggregate: null });

    render(<PostTab
        listId="list-1"
        analyses={['post2020']}
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />);

    const betaCell = await screen.findByText('Beta');
    const betaRow = betaCell.closest('tr')!;
    fireEvent.click(betaRow);

    expect(betaRow.classList.contains('selected')).toBe(true);
  });

  it('whole-number % renders through component path (and 2-dp does not)', async () => {
    const rows = [mkPostRow({
      location_id: 21,
      name: 'Pct Row',
      total_area_ha: 100,
      sbtn_loss_ha: 31.7,
      sbtn_loss_by_year: { 2021: 31.7, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true,
      is_none: false,
    })];
    vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', rows, aggregate: null });

    render(<PostTab
        listId="list-1"
        analyses={['post2020']}
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />);

    await screen.findByText('Pct Row');
    const pctButtons = screen.getAllByRole('button', { name: '% OF LOCATION' });
    fireEvent.click(pctButtons[0]);

    expect(await screen.findByText('32%')).toBeTruthy();
    expect(screen.queryByText('31.70%')).toBeNull();
  });

  it('Product header Option B: nav brand is a link with fixed English text; ResultsShell h1 remains list.name', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'Focus List',
        location_count: 3,
        commodity: null,
        analyses: [],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: 3,
        total: 3,
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/lists/list-1?tab=post2020']}>
        <AppShell>
          <Routes>
            <Route path="/lists/:listId" element={<ResultsShell />} />
          </Routes>
        </AppShell>
      </MemoryRouter>
    );

    // The brand wordmark is a link with a fixed English accessible name.
    const brand = screen.getByLabelText('LUC Analytics');
    expect(brand.tagName).toBe('A');
    expect(brand.getAttribute('href')).toBe('/');
    const line1 = screen.getByText('LUC');
    const line2 = screen.getByText('Analytics');
    expect(line1).toBeTruthy();
    expect(line2).toBeTruthy();
    expect(screen.queryByText('& Alerts')).toBeNull();
    expect(line1.getAttribute('aria-hidden')).toBe('true');
    expect(line2.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByText('Site Locations')).toBeNull();
    // The Map nav item is intentionally removed; this fails if it is reintroduced.
    expect(screen.queryByText('Map')).toBeNull();
    // Coverage of the remaining top-nav items.
    expect(screen.getByText('Lists')).toBeTruthy();
    expect(screen.getByText('⚙ Settings')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'Focus List' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'LUC Analytics' })).toBeNull();
  });

  it('.error-text rule exists in base.css and uses var(--luc-err) (CSS-file-text golden)', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/base.css'), 'utf-8');
    expect(css).toMatch(/\.error-text\s*\{[^}]*color:\s*var\(--luc-err\);?/s);
  });

  it('LocationDetailDrawer loss headers are relabeled to "in ha" and old labels are absent', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      location_id: 77,
      name: 'Detail Test',
      annotation: null,
      total_area_ha: 100,
      centroid_lat: 0,
      centroid_lon: 0,
      post2020_wire_state: 'Complete',
      alerts_wire_state: 'Complete',
      loss_by_year_sbtn: { 2021: 1, 2022: 2, 2023: 0, 2024: 0, 2025: 0 },
      loss_by_year_jrc: { 2021: 1, 2022: 1, 2023: 0, 2024: 0, 2025: 0 },
      drivers: { perm_agric: 1, hard_commod: 0, shift_cult: 0, logging: 0, wildfire: 0, settle_infra: 0, other_nat: 0 },
      alert_area_ha: null,
      sbtn_alert_area_ha: null,
      jrc_alert_area_ha: null,
      window_start: null,
      window_end: null,
    });

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={77}
        isOpen={true}
        onClose={() => {}}
        analyses={['post2020']}
      />
    );

    expect(await screen.findByText(/SBTN Loss in ha/)).toBeTruthy();
    expect(screen.getByText(/JRC Loss in ha/)).toBeTruthy();
    expect(screen.queryByText(/SBTN Loss \(ha\)/)).toBeNull();
    expect(screen.queryByText(/JRC Loss \(ha\)/)).toBeNull();
  });
});
