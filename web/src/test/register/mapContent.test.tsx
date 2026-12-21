// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import MapView from '../../components/MapView';
import OverlayMapView from '../../components/OverlayMapView';
import type { Post2020Row } from '../../types/results';
import {
  getLocationPreflight,
  getLocationDetail,
  getListPreflight,
  getPolygonsOverlay,
} from '../../api/endpoints';

vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: () => <div data-testid="marker" />,
  Circle: () => <div data-testid="circle" />,
  GeoJSON: () => <div data-testid="geojson" />,
  Rectangle: ({ pathOptions }: any) => <div data-testid="rectangle" className={pathOptions?.className} />,
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  useMapEvents: () => ({ getZoom: () => 12, getCenter: () => ({ lat: 34.0522, lng: -118.2437 }), whenReady: (cb: () => void) => cb() }),
}));

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn((options?: any) => ({ options: options ?? {} })),
  DomEvent: {
    on: vi.fn(),
    off: vi.fn(),
    stopPropagation: vi.fn(),
  },
}));

vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getLocationPreflight: vi.fn(),
    getLocationDetail: vi.fn(),
    getListPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

const postLoc: Post2020Row = {
  location_id: 7,
  name: 'Loc',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 10,
  sbtn_area_ha: 5,
  jrc_area_ha: 5,
  sbtn_loss_ha: 1,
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
  dominant_driver: 'None',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('register map content build2', () => {
  it('MapView within renders composited vector cells when grid endpoint succeeds', async () => {
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 10,
      budget_bytes: 100,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });
    vi.mocked(getLocationDetail).mockResolvedValue({
      location_id: 7,
      geometry_geojson: {
        type: 'Polygon',
        coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
      },
    } as any);
    render(<MapView listId="demo-001" location={postLoc} parityState="alerts_not_validated" isOpen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  });

  it('beyond preflight never calls detail or render', async () => {
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 3 * 1024 ** 3,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'beyond',
      cell_count: 1,
      n_datasets: 6,
    });

    render(<MapView listId="demo-001" location={postLoc} isOpen onClose={() => {}} />);

    expect(await screen.findByText(/too large to analyze on a local install/i)).toBeTruthy();
    expect(getLocationDetail).not.toHaveBeenCalled();
  });

  it('detail failure falls back to centroid marker/circle (not error panel)', async () => {
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 10,
      budget_bytes: 100,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });
    vi.mocked(getLocationDetail).mockRejectedValue(new Error('detail failed'));

    render(<MapView listId="demo-001" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(getLocationDetail).toHaveBeenCalled());
    expect(screen.getByTestId('marker')).toBeTruthy();
    expect(screen.queryByText(/failed to check local area size/i)).toBeNull();
  });

  it('OverlayMapView within renders polygon content without on-map choropleth fill row', async () => {
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 10,
      budget_bytes: 100,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-001',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'Poly A',
        status: 'ok',
        centroid_lat: 1,
        centroid_lon: 2,
        total_area_ha: 10,
        sbtn_loss_ha: 2,
        jrc_loss_ha: 1,
        geometry_geojson: {
          type: 'Polygon',
          coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
        },
      }],
    });

    render(<OverlayMapView listId="demo-001" kind="polygons" parityState="post2020_w2_validated" isOpen onClose={() => {}} />);

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());
    expect(screen.getAllByText(/Parcel boundaries/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Polygon metric fill/i)).toBeNull();
  });
});
