// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach, type MockedFunction } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('../../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

import { getLocationDetail } from '../../api/endpoints';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { HA, pct } from '../../lib/format';
import type { LocationDetail } from '../../types/results';

const mkDetail = (overrides: Partial<LocationDetail> = {}): LocationDetail => ({
  location_id: 7,
  name: 'Gamma',
  annotation: null,
  total_area_ha: 100,
  centroid_lat: 0,
  centroid_lon: 0,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 4, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  loss_by_year_jrc: { 2021: 3, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  drivers: {
    perm_agric: 1,
    hard_commod: 0,
    shift_cult: 0,
    logging: 0,
    wildfire: 0,
    settle_infra: 0,
    other_nat: 0,
  },
  dominant_driver: 'Permanent agriculture · 100%',
  alert_area_ha: 5,
  sbtn_alert_area_ha: 4,
  jrc_alert_area_ha: 3,
  window_start: '2026-01-01',
  window_end: '2026-06-30',
  ...overrides,
});

describe('drawer alerts % of total area', () => {
  const mockGetLocationDetail = getLocationDetail as MockedFunction<typeof getLocationDetail>;
  const compact = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('lucanalytics.driversExpanded', 'true');
  });

  afterEach(() => {
    localStorage.removeItem('lucanalytics.driversExpanded');
  });

  it('shows % on SBTN/JRC rows and on the All Alerts row (row-scoped)', async () => {
    mockGetLocationDetail.mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="demo-001"
        locationId={7}
        isOpen
        analyses={['alerts', 'post2020']}
        onClose={() => {}}
      />,
    );

    const sbtnRow = (await screen.findByText('Alerts in Natural Forest (SBTN)')).closest('.alerts-hbar-row');
    const jrcRow = screen.getByText('Alerts in JRC Forest').closest('.alerts-hbar-row');
    const allRow = screen.getByText('All Alerts').closest('.alerts-hbar-row');

    expect(sbtnRow).toBeTruthy();
    expect(jrcRow).toBeTruthy();
    expect(allRow).toBeTruthy();

    expect(within(sbtnRow as HTMLElement).getByText(`${HA(4)} ha (${pct(4, 100)})`)).toBeTruthy();
    expect(within(jrcRow as HTMLElement).getByText(`${HA(3)} ha (${pct(3, 100)})`)).toBeTruthy();

    const allValue = within(allRow as HTMLElement).getByText((_, node) =>
      node?.classList?.contains('alerts-hbar-value') ?? false,
    );
    expect(compact(allValue.textContent)).toContain(`${HA(5)} ha (${pct(5, 100)})`);
  });

  it('uses pct() guard for zero total area (renders —, not NaN/Infinity)', async () => {
    mockGetLocationDetail.mockResolvedValue(mkDetail({ total_area_ha: 0 }));

    render(
      <LocationDetailDrawer
        listId="demo-001"
        locationId={7}
        isOpen
        analyses={['alerts', 'post2020']}
        onClose={() => {}}
      />,
    );

    const sbtnRow = (await screen.findByText('Alerts in Natural Forest (SBTN)')).closest('.alerts-hbar-row');
    expect(within(sbtnRow as HTMLElement).getByText(`${HA(4)} ha (—)`)).toBeTruthy();
  });

  it('regression guard: S3a/S3b/S4 loss table remains in ha + whole-% format', async () => {
    mockGetLocationDetail.mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="demo-001"
        locationId={7}
        isOpen
        analyses={['alerts', 'post2020']}
        onClose={() => {}}
      />,
    );

    await screen.findByText(/SBTN Loss in ha/);
    expect(screen.getByText(/JRC Loss in ha/)).toBeTruthy();
    expect(screen.getByTestId('loss-fullperiod-sbtn').textContent).toContain(`${HA(4)} (${pct(4, 100)})`);
    expect(screen.queryByText(`${HA(4)} (4.00%)`)).toBeNull();
  });
});
