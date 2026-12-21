// SPDX-License-Identifier: Apache-2.0

/**
 * Grouped legend + canonical palette source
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
import { DRIVER_KEYS } from '../../lib/drivers';
import * as lossChart from '../../lib/lossChart';
import type { LocationDetail } from '../../types/results';

const mkDetail = (): LocationDetail => ({
  location_id: 1,
  name: 'Gamma',
  annotation: null,
  total_area_ha: 200,
  centroid_lat: 0,
  centroid_lon: 0,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  loss_by_year_jrc: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  drivers: {
    perm_agric: 7,
    hard_commod: 6,
    shift_cult: 5,
    logging: 4,
    wildfire: 3,
    settle_infra: 2,
    other_nat: 1,
  },
  dominant_driver: 'Permanent agriculture · 25%',
  alert_area_ha: 0,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: '2026-01-01',
  window_end: '2026-06-30',
});

describe('grouped legend + canonical source', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('lucanalytics.driversExpanded', 'true');
  });

  afterEach(() => {
    localStorage.removeItem('lucanalytics.driversExpanded');
  });

  it('GNW groups partition all 7 driver keys (RED former-state: no grouped source exported)', () => {
    const groups = ((lossChart as unknown as { GNW_DRIVER_GROUPS?: Array<{ keys: string[] }> }).GNW_DRIVER_GROUPS ?? []);
    expect(groups).toHaveLength(2);
    const grouped = new Set(groups.flatMap(g => g.keys));
    expect(grouped).toEqual(new Set(DRIVER_KEYS));
  });

  it('group memberships match GNW split (RED former-state: no GNW grouping)', () => {
    // The group heading is a catalog key, not English (the English title
    // would duplicate `lists:drawer.driverGroup.*`). Group lookup uses `titleKey`
    // rather than `title`: the same exact-value discriminator,
    // and still not `groupKey`, so a titleKey/groupKey mismatch is still caught.
    const groups = ((lossChart as unknown as { GNW_DRIVER_GROUPS?: Array<{ titleKey: string; keys: string[] }> }).GNW_DRIVER_GROUPS ?? []);

    const temporary = groups.find(g => g.titleKey === 'drawer.driverGroup.temporary');
    const deforestation = groups.find(g => g.titleKey === 'drawer.driverGroup.deforestation');

    expect(temporary?.keys).toEqual(['logging', 'shift_cult', 'wildfire', 'other_nat']);
    expect(deforestation?.keys).toEqual(['settle_infra', 'hard_commod', 'perm_agric']);
  });

  it('drawer renders two GNW legend group headers (RED former-state: flat legend)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(mkDetail());

    render(
      <LocationDetailDrawer
        listId="test"
        locationId={1}
        isOpen
        analyses={[]}
        onClose={() => {}}
      />,
    );

    await screen.findByText('Drivers of Tree Cover Loss 2001–2025');
    expect(screen.getByText('Drivers of temporary disturbances')).toBeTruthy();
    expect(screen.getByText('Drivers of deforestation')).toBeTruthy();
  });

  it.todo('awaiting GNW canonical hex values from design pack');
});

export {};
