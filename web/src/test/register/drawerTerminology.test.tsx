// SPDX-License-Identifier: Apache-2.0

/**
 * Terminology + percentage semantics in detail drawer
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

import { getLocationDetail } from '../../api/endpoints';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { HA, pct } from '../../lib/format';
import type { LocationDetail } from '../../types/results';

const mkDetail = (overrides: Partial<LocationDetail> = {}): LocationDetail => ({
  location_id: 1,
  name: 'Alpha',
  annotation: null,
  total_area_ha: 100,
  centroid_lat: 0,
  centroid_lon: 0,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 5, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  loss_by_year_jrc: { 2021: 2, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  drivers: {
    perm_agric: 10,
    hard_commod: 0,
    shift_cult: 0,
    logging: 5,
    wildfire: 0,
    settle_infra: 0,
    other_nat: 0,
  },
  dominant_driver: 'Permanent agriculture · 66.67%',
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: '2026-01-01',
  window_end: '2026-06-30',
  ...overrides,
});

describe('terminology + % semantics (drawer)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('lucanalytics.driversExpanded', 'true');
  });

  afterEach(() => {
    localStorage.removeItem('lucanalytics.driversExpanded');
  });

  it('shows Forest Basemap rows and total-area % values (former state: Baseline/SBTN/JRC and no %)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={['alerts']}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Post-2020 Forest Loss');

    expect(screen.getByText('Forest Basemap')).toBeTruthy();
    expect(screen.getByText(/SBTN Loss in ha/)).toBeTruthy();
    expect(screen.getByText(/JRC Loss in ha/)).toBeTruthy();

    expect(screen.getByTestId('loss-fullperiod-sbtn').textContent).toContain(`${HA(5)} (${pct(5, 100)})`);
    expect(screen.getByTestId('loss-fullperiod-jrc').textContent).toContain(`${HA(2)} (${pct(2, 100)})`);
  });

  it('no rendered baseline token remains (former state: user-facing "baseline" in drawer text)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={['alerts']}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    expect((document.body.textContent ?? '').toLowerCase()).not.toContain('baseline');
  });

  it('legend call-outs are ha + (% of total area) (former state: pie used share-of-driver-sum)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={['alerts']}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    expect(screen.getByText(`${HA(10)} ha (${pct(10, 100)} of total area)`)).toBeTruthy();
  });

  it('dominant-driver backend share text renders as a separate line (former state: "Calculated on backend")', async () => {
    // The drawer composes this line client-side from the enum key + share
    // (the backend string stays on the row as the export/non-display fallback).
    const dominant = 'Permanent agriculture · 67%';
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail({
      dominant_driver: 'Permanent agriculture · 67%',
      dominant_driver_key: 'perm_agric',
      dominant_share: 0.6667,
      is_mixed: false,
      is_tie: false,
    }));

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={['alerts']}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    expect(screen.getByText('Dominant driver:')).toBeTruthy();
    expect(screen.getByText(dominant)).toBeTruthy();
  });
});

export {};
