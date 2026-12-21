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
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  useMapEvents: () => ({ getZoom: () => 12, whenReady: (cb: () => void) => cb() }),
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

const loc: Post2020Row = {
  location_id: 7,
  name: 'Loc 7',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 10,
  sbtn_area_ha: 5,
  jrc_area_ha: 5,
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
  dominant_driver: 'None detected',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('register area cutoff shell — analysis gated, polygon-collection exempt', () => {
  it('MapView beyond preflight shows panel and never calls detail fetch', async () => {
    // Positive control: the analysis map must still gate.
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 3 * 1024 ** 3,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'beyond',
      cell_count: 1,
      n_datasets: 6,
    });

    render(<MapView listId="demo-001" location={loc} isOpen onClose={() => {}} />);

    expect(await screen.findByText(/too large to analyze on a local install/i)).toBeTruthy();
    expect(getLocationDetail).not.toHaveBeenCalled();
  });

  it('Overlay beyond preflight renders content and never calls getListPreflight', async () => {
    // The polygon-collection view is not an analysis view: it must render content and
    // never consult the analysis memory gate.
    // A stale beyond preflight is mocked to prove the exemption holds even when the
    // backend would have refused.
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 3 * 1024 ** 3,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'beyond',
      cell_count: 1,
      n_datasets: 6,
    });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-001',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'A',
        status: 'ok',
        centroid_lat: 1,
        centroid_lon: 2,
        total_area_ha: 1,
        geometry_geojson: { type: 'Point', coordinates: [2, 1] },
      }],
    });

    render(<OverlayMapView listId="demo-001" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());
    expect(getListPreflight).not.toHaveBeenCalled();
    expect(screen.queryByText(/too large to analyze/i)).toBeNull();
  });

  it('Overlay within state proceeds to content path', async () => {
    // Within the cutoff: content renders, getPolygonsOverlay is called once, A - ok present.
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-001',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'A',
        status: 'ok',
        centroid_lat: 1,
        centroid_lon: 2,
        total_area_ha: 1,
        geometry_geojson: { type: 'Point', coordinates: [2, 1] },
      }],
    });

    vi.mocked(getListPreflight).mockResolvedValueOnce({
      est_bytes: 100,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });

    render(<OverlayMapView listId="demo-001" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/A — ok/i)).toBeTruthy();
  });
});
