// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// Mock getLocationDetail
vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(() => Promise.resolve({
      est_bytes: 1024,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    })),
    getMapsLoaderConfig: vi.fn(() => Promise.resolve({ configured: false, key: null, message: null })),
  };
});

import { getLocationDetail, getLocationPreflight } from '../../api/endpoints';

// Capture fitBounds and create leaflet mock
const fitBoundsMock = vi.fn();

vi.mock('../../lib/rleaflet', () => {
  return {
    MapContainer: ({ children, zoom }: any) => (
      <div data-testid="map-container" data-zoom={zoom}>
        {children}
      </div>
    ),
    TileLayer: () => <div data-testid="tile-layer" />,
    Marker: ({ position }: any) => <div data-testid="marker" data-pos={JSON.stringify(position)} />,
    Circle: ({ center }: any) => <div data-testid="circle" data-center={JSON.stringify(center)} />,
    GeoJSON: ({ data }: any) => <div data-testid="geojson" data-geo={JSON.stringify(data)} />,
    Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
    // The composite pane paints Rectangles (the grid's own cells and its veil).
    Rectangle: () => <div data-testid="rectangle" />,
    useMap: () => ({
      fitBounds: fitBoundsMock,
    }),
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => ({ getZoom: () => 12, getCenter: () => ({ lat: 34.0522, lng: -118.2437 }), whenReady: (cb: () => void) => cb() }),
  };
});

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn((options?: any) => ({ options: options ?? {} })),
  DomEvent: {
    on: vi.fn(),
    off: vi.fn(),
    stopPropagation: vi.fn(),
  },
}));

import MapView from '../../components/MapView';
import { compute2xBboxBounds } from '../../lib/mapBounds';
import type { Post2020Row } from '../../types/results';

const mockPolygonGeo = {
  type: 'Polygon',
  coordinates: [
    [[10, 40], [20, 30], [10, 40]],
  ],
};

const mockPost2020Location: Post2020Row = {
  location_id: 42,
  name: 'Test Area',
  load_order: 1,
  status: 'COMPLETED',
  error: null,
  total_area_ha: 120,
  centroid_lat: 35.0,
  centroid_lon: 15.0,
  sbtn_area_ha: 0,
  jrc_area_ha: 0,
  sbtn_loss_ha: 0,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: {},
  jrc_loss_by_year: {},
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'logging',
  dominant_share: 0,
  is_mixed: false,
  is_none: false,
  sbtn_flag: false,
  jrc_flag: false,
};

describe('2x Feature Bbox Viewport (Register Test)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 1024,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });
  });

  it('viewport bounds math is correct and centers correctly with asymmetric boundaries', () => {
    // Asserting targeting pure-math compute2xBboxBounds with asymmetric coordinates
    // lon [100, 110] (span 10), lat [-40, -30] (span 10)
    // expanded 2x centered means width and height becomes 20, center (105, -35)
    // SW lat -45, lon 95; NE lat -25, lon 115
    const geo = {
      type: 'Polygon',
      coordinates: [
        [[100, -40], [110, -30], [100, -40]],
      ],
    };
    const bounds = compute2xBboxBounds(geo);
    expect(bounds).toEqual([
      [-45, 95],
      [-25, 115],
    ]);
  });

  it('component fits bounds exactly once (one-fit, no zoom loop)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      location_id: 42,
      geometry_geojson: mockPolygonGeo,
    } as any);

    const { rerender } = render(
      <MapView
        listId="test-list"
        location={mockPost2020Location}
        isOpen={true}
        onClose={vi.fn()}
      />
    );

    // Wait for the async getLocationDetail payload to resolve and trigger state update
    await screen.findAllByTestId('geojson');

    // Expected that fitBounds on useMap was called once when the FitBounds was mounted
    await waitFor(() => {
      expect(fitBoundsMock).toHaveBeenCalledTimes(1);
    });
    fitBoundsMock.mockClear();

    // Rerender MapView with same geometry / props to assert it is not called repeatedly
    rerender(
      <MapView
        listId="test-list"
        location={{ ...mockPost2020Location }}
        isOpen={true}
        onClose={vi.fn()}
      />
    );

    expect(fitBoundsMock).not.toHaveBeenCalled();
  });
});
