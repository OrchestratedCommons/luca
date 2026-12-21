// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import MapView from '../../components/MapView';
import OverlayMapView from '../../components/OverlayMapView';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import { setMapLayer } from '../../lib/prefs';
import {
  getHealth,
  getLocationDetail,
  getLocationPreflight,
  getListPreflight,
  getPolygonsOverlay,
} from '../../api/endpoints';
import type { Post2020Row } from '../../types/results';

const timeline: string[] = [];

vi.mock('../../lib/rleaflet', async () => {
  const { useEffect } = await import('react');
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => 12,
    getCenter: () => ({ lat: 34.0522, lng: -118.2437 }),
    whenReady: (cb: () => void) => cb(),
  };

  return {
    MapContainer: ({ children }: any) => {
      useEffect(() => {
        timeline.push('map:mount');
      }, []);
      return <div data-testid="map-container">{children}</div>;
    },
    TileLayer: ({ url }: any) => {
      useEffect(() => {
        timeline.push(`tile:${url}`);
      }, [url]);
      return <div data-testid="tile-layer" data-url={url} />;
    },
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
    Rectangle: () => <div data-testid="rectangle" />,
    useMap: () => mapApi,
    useMapEvents: () => mapApi,
    // MapView reads the display ratio (`useDevicePixelRatio`) as a request input, so every
    // rleaflet mock that renders it must carry the hook. DPR 1 is the baseline behaviour.
    useDevicePixelRatio: () => 1,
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

vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../lib/extentReady', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/extentReady')>();
  return {
    ...actual,
    // Gate removed: always "ready" (the behaviour without the extent gate).
    resolveExtent: () => ({ ready: true, source: 'bounds', center: [4.6, -74.1] as [number, number] }),
  };
});

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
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

function deferredDetail(detail: any) {
  let release!: () => void;
  const promise = new Promise((resolvePromise) => {
    release = () => {
      timeline.push('extent:resolved');
      resolvePromise(detail);
    };
  });
  return { promise, release };
}

describe('basemap ordering negative control', () => {
  beforeEach(() => {
    timeline.length = 0;
    vi.clearAllMocks();
    localStorage.clear();

    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
        { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    } as any);
    vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 1,
      budget_bytes: 10,
      state: 'within',
      cell_count: 1,
      n_datasets: 1,
    } as any);
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 1,
      budget_bytes: 10,
      state: 'within',
      cell_count: 1,
      n_datasets: 1,
    } as any);
  });

  it('with gate removed, tile mounts before extent resolution', async () => {
    setMapLayer('google');
    const d = deferredDetail({
      geometry_geojson: {
        type: 'Polygon',
        coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
      },
      window_start: null,
      window_end: null,
    });
    vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    expect(timeline.some((entry) => entry.startsWith('tile:'))).toBe(true);
    expect(timeline.includes('extent:resolved')).toBe(false);
    expect(screen.queryByTestId('map-extent-pending')).toBeNull();

    d.release();
  });

  it('all-null overlay remains terminal-empty (no world-view) even with gate removed', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Null Poly',
          status: 'ok',
          centroid_lat: null,
          centroid_lon: null,
          total_area_ha: 1,
          geometry_geojson: null,
        },
      ],
    } as any);

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('map-terminal-empty')).toBeTruthy());
    expect(screen.getByText(/No mappable locations in this list\./i)).toBeTruthy();
    expect(screen.queryByTestId('tile-layer')).toBeNull();
    expect(screen.queryByTestId('map-extent-pending')).toBeNull();
  });
});
