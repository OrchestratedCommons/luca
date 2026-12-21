// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LocationDetailDrawer from './LocationDetailDrawer';
import i18n from '../lib/i18n';
import {
  getAlerts,
  getLocationDetail,
  getLocationExportUrl,
} from '../api/endpoints';
import type { LocationDetail } from '../types/results';
import { initialScopeOverride, type ScopeOverrideState } from '../lib/scopeOverride';

vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => '/api/export.csv'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getAlerts: vi.fn(),
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const makeDetail = (name: string): LocationDetail => ({
  location_id: 10,
  name,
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

const OVERRIDE_A = { start: '2024-02-01', end: '2024-02-29' };
const OVERRIDE_B = { start: '2024-03-01', end: '2024-03-31' };

describe('LocationDetailDrawer alerts scope (controlled consumer)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('uses override range for detail fetch and export, without touching list-level flow', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue(makeDetail('Scoped detail'));

    const onAlertScopeChange = vi.fn();
    const scoped: ScopeOverrideState = { lossYears: null, alerts: OVERRIDE_A };

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        alertScope={scoped}
        onAlertScopeChange={onAlertScopeChange}
        inheritedAlertRange={{ start: '2024-01-01', end: '2024-12-31' }}
      />,
    );

    await screen.findByRole('heading', { name: 'Scoped detail' });
    expect(vi.mocked(getLocationDetail)).toHaveBeenCalledWith('list-1', 10, OVERRIDE_A);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) }));
    expect(vi.mocked(getLocationExportUrl)).toHaveBeenCalledWith('list-1', 10, OVERRIDE_A);

    expect(onAlertScopeChange).not.toHaveBeenCalled();
    expect(vi.mocked(getAlerts)).not.toHaveBeenCalled();
  });

  it('keeps requests un-ranged when no override is active even if inherited range is present', async () => {
    vi.mocked(getLocationDetail).mockImplementation(async (_id, _loc, range) => {
      if (range) {
        throw new Error('alerts window unavailable for this list');
      }
      return makeDetail('Inherited detail');
    });

    render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        alertScope={initialScopeOverride()}
        inheritedAlertRange={{ start: '2024-01-01', end: '2024-12-31' }}
      />,
    );

    await screen.findByRole('heading', { name: 'Inherited detail' });
    expect(vi.mocked(getLocationDetail)).toHaveBeenCalledWith('list-1', 10, undefined);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('actions.downloadCsv', { ns: 'common' }) }));
    expect(vi.mocked(getLocationExportUrl)).toHaveBeenCalledWith('list-1', 10, undefined);
    expect(screen.queryByText('Failed to load location details')).toBeNull();
  });

  it('re-fetches when override changes and drops stale in-flight responses', async () => {
    const first = deferred<LocationDetail>();
    const second = deferred<LocationDetail>();

    vi.mocked(getLocationDetail)
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never);

    const { rerender } = render(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        alertScope={{ lossYears: null, alerts: OVERRIDE_A }}
        inheritedAlertRange={{ start: '2024-01-01', end: '2024-12-31' }}
      />,
    );

    rerender(
      <LocationDetailDrawer
        listId="list-1"
        locationId={10}
        isOpen={true}
        onClose={() => {}}
        alertScope={{ lossYears: null, alerts: OVERRIDE_B }}
        inheritedAlertRange={{ start: '2024-01-01', end: '2024-12-31' }}
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(getLocationDetail)).toHaveBeenCalledTimes(2);
    });

    second.resolve(makeDetail('Current response'));
    await screen.findByRole('heading', { name: 'Current response' });

    first.resolve(makeDetail('Stale response'));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Current response' })).toBeTruthy();
    });

    expect(screen.queryByRole('heading', { name: 'Stale response' })).toBeNull();
    expect(vi.mocked(getLocationDetail).mock.calls[0]).toEqual(['list-1', 10, OVERRIDE_A]);
    expect(vi.mocked(getLocationDetail).mock.calls[1]).toEqual(['list-1', 10, OVERRIDE_B]);
  });
});
