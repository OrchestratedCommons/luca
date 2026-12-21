// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

// The module mock on './MapView' is the same idiom used in AlertsTab.test.tsx and PostTab.test.tsx.
// Vitest module mocking is transitive, so MainMapView's own import of './MapView' is
// intercepted here and vi.mocked(MapView).mock.calls records the WRAPPER's output.
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));

import MapView from './MapView';
import MainMapView, { type MainMapViewProps } from './MainMapView';
import type { AlertsRow, AlertsWindowMeta } from '../types/results';

const LOCATION: AlertsRow = {
  location_id: 7,
  name: 'Test Location',
  load_order: 1,
  status: 'OK',
  error: null,
  total_area_ha: 100,
  alert_area_ha: 50,
  sbtn_alert_area_ha: 0,
  jrc_alert_area_ha: 0,
  window_start: null,
};

const ALERT_RANGE = { start: '2021-01-01', end: '2023-12-31' };

const ALERTS_WINDOW: AlertsWindowMeta = {
  start_date: '2021-01-01',
  start_mode: 'auto',
  end_date: '2023-12-31',
  end_mode: 'auto',
  floor: null,
  stamp: 't0',
};

describe('MainMapView', () => {
  beforeEach(() => {
    vi.mocked(MapView).mockClear();
  });

  it('thin wrapper — a single render is exactly one MapView call, no extra chrome', () => {
    render(
      <MainMapView
        listId="list-1"
        location={LOCATION}
        isOpen
        onClose={vi.fn()}
      />
    );
    expect(vi.mocked(MapView)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(MapView).mock.calls.at(-1)?.[0]).toBeDefined();
  });

  it('forwards all nine props unmodified, referential identity for object/function props', () => {
    const onClose = vi.fn();
    const onLossYearsChange = vi.fn();
    const onAlertRangeChange = vi.fn();
    const lossYears = [2021, 2022, 2024];

    render(
      <MainMapView
        listId="list-1"
        location={LOCATION}
        isOpen
        onClose={onClose}
        lossYears={lossYears}
        onLossYearsChange={onLossYearsChange}
        alertRange={ALERT_RANGE}
        onAlertRangeChange={onAlertRangeChange}
        alertsWindow={ALERTS_WINDOW}
      />
    );

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0] as MainMapViewProps | undefined;
    expect(props).toBeDefined();
    expect(props!.listId).toBe('list-1');
    expect(props!.location).toBe(LOCATION);
    expect(props!.isOpen).toBe(true);
    expect(props!.onClose).toBe(onClose);
    expect(props!.lossYears).toBe(lossYears);
    expect(props!.onLossYearsChange).toBe(onLossYearsChange);
    expect(props!.alertRange).toBe(ALERT_RANGE);
    expect(props!.onAlertRangeChange).toBe(onAlertRangeChange);
    expect(props!.alertsWindow).toBe(ALERTS_WINDOW);
  });

  it('parityState and initialLayerVisibility forward UNMODIFIED when supplied', () => {
    const initialLayerVisibility = { zarr: true, planet: false };

    render(
      <MainMapView
        listId="list-1"
        location={LOCATION}
        isOpen
        onClose={vi.fn()}
        parityState="ok"
        initialLayerVisibility={initialLayerVisibility}
      />
    );

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0] as MainMapViewProps | undefined;
    expect(props).toBeDefined();
    expect(props!.parityState).toBe('ok');
    expect(props!.initialLayerVisibility).toBe(initialLayerVisibility);
  });

  it('parityState and initialLayerVisibility are ABSENT from the record when not supplied', () => {
    render(
      <MainMapView
        listId="list-1"
        location={LOCATION}
        isOpen
        onClose={vi.fn()}
        lossYears={[2021, 2022]}
        onLossYearsChange={vi.fn()}
        alertRange={ALERT_RANGE}
        onAlertRangeChange={vi.fn()}
        alertsWindow={ALERTS_WINDOW}
      />
    );

    const props = vi.mocked(MapView).mock.calls.at(-1)?.[0] as MainMapViewProps | undefined;
    expect(props).toBeDefined();
    expect(props).not.toHaveProperty('parityState');
    expect(props).not.toHaveProperty('initialLayerVisibility');
  });
});
