// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import OverlayMapView from '../../components/OverlayMapView';
import ListsTable from '../../components/ListsTable';
import { getMapsLoaderConfig, getListPreflight, getPolygonsOverlay, getLists } from '../../api/endpoints';
import { loadGoogleMapsScript, __resetGoogleLoaderForTest, __resetMapsConfigForTest } from '../../lib/googleMaps';
import type { ListMeta } from '../../types/results';

const fitBoundsMock = vi.fn();

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children, zoom }: any) => <div data-testid="map-container" data-zoom={zoom}>{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Circle: ({ center }: any) => <div data-testid="circle" data-center={JSON.stringify(center)} />,
  GeoJSON: ({ data }: any) => <div data-testid="geojson" data-geo={JSON.stringify(data)} />,
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  useMap: () => ({ fitBounds: fitBoundsMock }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  // Inert stub so the identify subscriber is inert-safe (never fires,
  // never crashes) under a discarded handlers seam.
  useMapEvents: () => ({ getZoom: () => 12, whenReady: (cb: () => void) => cb() }),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getMapsLoaderConfig: vi.fn(),
    getListPreflight: vi.fn(() => Promise.resolve({
      est_bytes: 1024,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    })),
    getPolygonsOverlay: vi.fn(),
    getLists: vi.fn(),
  };
});

vi.mock('../../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/googleMaps')>();
  return {
    ...actual,
    loadGoogleMapsScript: vi.fn(),
  };
});

const FAKE_KEY = 'FAKE-KEY-FOR-CONTROLS';

beforeEach(() => {
  vi.clearAllMocks();
  __resetGoogleLoaderForTest();
  __resetMapsConfigForTest();
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(loadGoogleMapsScript).mockResolvedValue(undefined);
  vi.mocked(getListPreflight).mockResolvedValue({
    est_bytes: 1024,
    budget_bytes: 1.5 * 1024 ** 3,
    state: 'within',
    cell_count: 1,
    n_datasets: 6,
  });
});

describe('Overlay Map Component Tests', () => {
  it('renders polygon features w/ geojson testids', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Polygon A',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Polygon', coordinates: [[[ -74.1, 4.6 ], [ -74.1, 4.7 ], [ -74.0, 4.7 ], [ -74.1, 4.6 ]]] },
        },
        {
          location_id: 2,
          load_order: 2,
          name: 'Polygon B',
          status: 'ok',
          centroid_lat: 4.8,
          centroid_lon: -74.2,
          total_area_ha: 200,
          geometry_geojson: { type: 'Polygon', coordinates: [[[ -74.2, 4.8 ], [ -74.2, 4.9 ], [ -74.1, 4.9 ], [ -74.2, 4.8 ]]] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    // Wait for data load
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    const geojsons = screen.getAllByTestId('geojson');
    // The parcel boundary halo was removed, so each of the 2
    // polygons renders one boundary GeoJSON.
    expect(geojsons.length).toBe(2);
    expect(screen.getByText(/Polygon A — ok/)).toBeTruthy();
    expect(screen.getByText(/Polygon B — ok/)).toBeTruthy();
  });

  it('OSM default when no key configured', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Poly A',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    const googleBtn = screen.queryByRole('button', { name: /Google Maps/i });
    expect(googleBtn).toBeNull();
    expect(screen.getByTestId('tile-layer')).toBeTruthy();
  });

  it('Google toggle button present when configured', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: true, key: FAKE_KEY, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Poly 1',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    const disclosure = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosure);
    });

    const googleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    expect(googleBtn).toBeTruthy();
  });

  it('switches layer and persists to preferences', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: true, key: FAKE_KEY, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Poly 1',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    const disclosure = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosure);
    });

    const googleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    await act(async () => {
      fireEvent.click(googleBtn);
    });

    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('google');
    expect(loadGoogleMapsScript).not.toHaveBeenCalled();

    const disclosureAgain = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosureAgain);
    });

    const osmBtn = screen.getByRole('button', { name: /OpenStreetMap/i });
    await act(async () => {
      fireEvent.click(osmBtn);
    });
    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('osm');
  });

  it('crafted feature name is rendered as text, not HTML', async () => {
    const alertSpy = vi.spyOn(window, 'alert');
    const XSS = '<img src=x onerror=alert(1)>';
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-001',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: XSS,
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-001" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(document.querySelector('img[onerror]')).toBeNull();
    expect(document.body.textContent).toContain(XSS);
  });

  it('XSS escaping holds when configured with Google Maps key', async () => {
    const alertSpy = vi.spyOn(window, 'alert');
    const XSS = '<img src=x onerror=alert(2)>';
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: true, key: FAKE_KEY, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-001',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: XSS,
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-001" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    const disclosure = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosure);
    });

    const googleBtn = screen.getByRole('button', { name: /Google Maps/i });
    await act(async () => {
      fireEvent.click(googleBtn);
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(document.querySelector('img[onerror]')).toBeNull();
    expect(document.body.textContent).toContain(XSS);
  });

  it('rejects overlay fetch with crafted error message', async () => {
    const alertSpy = vi.spyOn(window, 'alert');
    const XSS_ERR = '<script>alert(3)</script>';
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockRejectedValue(new Error(XSS_ERR));

    render(<OverlayMapView listId="demo-001" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain(XSS_ERR);
  });

  it('fake key is never stored in localStorage or sessionStorage', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: true, key: FAKE_KEY, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Poly',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    const disclosure = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosure);
    });

    const googleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    await act(async () => {
      fireEvent.click(googleBtn);
    });

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        expect(localStorage.getItem(key)).not.toContain(FAKE_KEY);
      }
    }

    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key) {
        expect(sessionStorage.getItem(key)).not.toContain(FAKE_KEY);
      }
    }
  });

  it('storage scan negative control re-run', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: true, key: FAKE_KEY, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Poly',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    const disclosure = await screen.findByRole('button', { name: /Expand basemap menu/i });
    await act(async () => {
      fireEvent.click(disclosure);
    });

    const googleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    await act(async () => {
      fireEvent.click(googleBtn);
    });

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        expect(localStorage.getItem(key)).not.toContain(FAKE_KEY);
      }
    }

    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key) {
        expect(sessionStorage.getItem(key)).not.toContain(FAKE_KEY);
      }
    }

    // Ensure key is not printed or logged in console
    for (const call of consoleSpy.mock.calls) {
      const str = JSON.stringify(call);
      expect(str).not.toContain(FAKE_KEY);
    }
  });

  it('empty features list renders empty state banner, no crash', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({ list_id: 'demo-list', features: [] });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(screen.getByText(/No mappable locations in this list\./i)).toBeTruthy();
  });

  it('fetch rejection shows error banner', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockRejectedValue(new Error('Network Failure 404'));

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(screen.getByText(/Network Failure 404/i)).toBeTruthy();
  });

  it('skips features with null geometry from rendering', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 1,
          load_order: 1,
          name: 'Mappable Poly',
          status: 'ok',
          centroid_lat: 4.6,
          centroid_lon: -74.1,
          total_area_ha: 100,
          geometry_geojson: { type: 'Point', coordinates: [ -74.1, 4.6 ] },
        },
        {
          location_id: 2,
          load_order: 2,
          name: 'Null Poly',
          status: 'ok',
          centroid_lat: null,
          centroid_lon: null,
          total_area_ha: 120,
          geometry_geojson: null,
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    const geojsons = screen.getAllByTestId('geojson');
    // Boundary halo removed: the single mappable polygon renders
    // one boundary GeoJSON; the null-geometry feature is
    // skipped, so the count reflects only the mappable polygon.
    expect(geojsons.length).toBe(1);
    expect(screen.getByText(/Mappable Poly — ok/)).toBeTruthy();
    expect(screen.getByText(/Null Poly — ok/)).toBeTruthy();
  });

  it('all-null overlay keeps legend + terminal empty-state copy (no world-view fallback)', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo-list',
      features: [
        {
          location_id: 2,
          load_order: 2,
          name: 'Null Poly',
          status: 'ok',
          centroid_lat: null,
          centroid_lon: null,
          total_area_ha: 120,
          geometry_geojson: null,
        },
      ],
    });

    render(<OverlayMapView listId="demo-list" kind="polygons" isOpen onClose={() => {}} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(screen.getByText(/Null Poly — ok/)).toBeTruthy();
    expect(screen.getByTestId('map-terminal-empty')).toBeTruthy();
    expect(screen.getByText(/No mappable locations in this list\./i)).toBeTruthy();
    expect(screen.queryByTestId('map-extent-pending')).toBeNull();
    expect(screen.queryByTestId('map-container')).toBeNull();
    expect(screen.queryByTestId('tile-layer')).toBeNull();
  });

  describe('S4 list-name XSS', () => {
    it('does not execute a script and renders a crafted list name as text', async () => {
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      const payload = '<script>alert(2)</script>Acme';
      const fakeList: ListMeta = {
        list_id: 'xss-list-123',
        name: payload,
        location_count: 0,
        commodity: null,
        analyses: [],
        last_run: '2026-07-07T00:00:00',
        created_at: '2026-07-07T00:00:00',
      };
      vi.mocked(getLists).mockResolvedValue([fakeList]);
      
      render(<ListsTable />);
      
      // Wait for table to load lists
      expect(await screen.findByText(payload)).toBeTruthy();
      
      expect(alertSpy).not.toHaveBeenCalled();
      expect(document.querySelector('script')).toBeNull();         // not script[data-xss]
      expect(document.body.textContent).toContain(payload);        // rendered as text
      alertSpy.mockRestore();
    });

    it('negative control: the probe can catch the probe can catch injection', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      try {
        host.innerHTML = '<script>alert(2)</script>Acme';  // live innerHTML sink
        expect(host.querySelector('script')).not.toBeNull();
      } finally {
        host.remove();
      }
    });
  });
});

