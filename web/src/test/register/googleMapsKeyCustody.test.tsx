// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import i18n from '../../lib/i18n';
import { googleApiKey, keyPatterns } from '../fakeKeys';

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
    useMap: () => ({
      fitBounds: fitBoundsMock,
    }),
    useMapEvents: () => ({ getZoom: () => 12, getCenter: () => ({ lat: 34.0522, lng: -118.2437 }), whenReady: (cb: () => void) => cb() }),
    // MapView reads the display ratio (`useDevicePixelRatio`) as a request input, so every rleaflet mock that
    // renders it must carry the hook. A ratio of 1 is the neutral value.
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

import MapView from '../../components/MapView';
import {
  fetchMapsLoaderConfig,
  loadGoogleMapsScript,
  __resetGoogleLoaderForTest,
  __resetMapsConfigForTest,
} from '../../lib/googleMaps';
import { getMapsLoaderConfig, getBasemapCapabilities, getLocationPreflight } from '../../api/endpoints';
import type { Post2020Row } from '../../types/results';

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getMapsLoaderConfig: vi.fn(),
    getBasemapCapabilities: vi.fn(),
    getLocationPreflight: vi.fn(() => Promise.resolve({
      est_bytes: 1024,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    })),
    getLocationDetail: vi.fn(() => Promise.resolve({
      location_id: 42,
      centroid_lat: 35.0,
      centroid_lon: 15.0,
      total_area_ha: 120,
    })),
  };
});

vi.mock('../../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/googleMaps')>();
  return {
    ...actual,
    loadGoogleMapsScript: vi.fn(),
  };
});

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

const __filename = fileURLToPath(import.meta.url);
const __dirname = resolve(__filename, '..');

describe('Transient Google Maps JS API Key Custody & Delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetGoogleLoaderForTest();
    __resetMapsConfigForTest();
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(loadGoogleMapsScript).mockResolvedValue(undefined);
    // These tests exercise the LEGACY loader-config path, so `/capabilities` is down by
    // default: a capabilities answer is the only AUTHORITATIVE one, and a failing one is DEGRADED (never final).
    vi.mocked(getBasemapCapabilities).mockRejectedValue(new Error('capabilities unavailable in this test'));
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 1024,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'within',
      cell_count: 1,
      n_datasets: 6,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('source reads no env and contains no Google key literals', () => {
    const libPath = resolve(__dirname, '../../lib/googleMaps.ts');
    const libSource = readFileSync(libPath, 'utf-8');

    expect(libSource).not.toContain('import.meta.env.VITE_GOOGLE_MAPS_JS_API_KEY');

    const { googleKey } = keyPatterns();
    expect(libSource.match(googleKey)).toBeNull();
    // negative control: the same pattern fires on a fake key built at run time
    expect(`const k = "${googleApiKey('lib')}";`.match(googleKey)).not.toBeNull();

    expect(libSource).toContain('getBasemapCapabilities');
    expect(libSource).toContain('getMapsLoaderConfig');
  });

  // BasemapSelector lives in the basemap sheet (MapView.tsx activeSheet === 'basemap'). Open the chip first; the
  // expander is only reachable once the sheet mounts the selector.
  const openBasemapSheet = async () => {
    await screen.findByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) });
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
  };

  it('fetches configuration and enables google toggle without SDK loader', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({
      configured: true,
      key: null,
      message: null,
    });

    render(
      <MapView
        listId="test-list"
        location={mockPost2020Location}
        isOpen={true}
        onClose={vi.fn()}
      />,
    );

    await openBasemapSheet();
    // The provider list is expanded inside the Basemap & comparison sheet; a collapsed selector would still open here.
    const disclosure = screen.queryByRole('button', { name: /Expand basemap menu/i });
    if (disclosure) {
      await act(async () => {
        disclosure.click();
      });
    }

    const toggleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    await act(async () => {
      toggleBtn.click();
    });

    expect(loadGoogleMapsScript).not.toHaveBeenCalled();
    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('google');
  });

  it('when unconfigured, Google option is hidden, default OSM remains', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({
      configured: false,
      key: null,
      message: 'Google Maps key not configured',
    });

    render(
      <MapView
        listId="test-list"
        location={mockPost2020Location}
        isOpen={true}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });

    // The selector lives in the basemap sheet: open it so the assertion checks the real selector contents
    // rather than the sheet being closed.
    await openBasemapSheet();
    const collapsedToggle = screen.queryByRole('button', { name: /Expand basemap menu/i });
    if (collapsedToggle) fireEvent.click(collapsedToggle);

    const googleBtn = screen.queryByRole('button', { name: /Google Maps/i });
    expect(googleBtn).toBeNull();

    const map = screen.getByTestId('map-container');
    expect(map).toBeTruthy();
  });

  it('key is never stored in localStorage or sessionStorage', async () => {
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({
      configured: true,
      key: null,
      message: null,
    });

    render(
      <MapView
        listId="test-list"
        location={mockPost2020Location}
        isOpen={true}
        onClose={vi.fn()}
      />,
    );

    await openBasemapSheet();
    // The provider list is expanded inside the Basemap & comparison sheet; a collapsed selector would still open here.
    const disclosure = screen.queryByRole('button', { name: /Expand basemap menu/i });
    if (disclosure) {
      await act(async () => {
        disclosure.click();
      });
    }

    const toggleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    await act(async () => {
      toggleBtn.click();
    });

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        const val = localStorage.getItem(key);
        expect(val).not.toContain('FAKE-KEY-FOR-CONTROLS');
      }
    }

    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key) {
        const val = sessionStorage.getItem(key);
        expect(val).not.toContain('FAKE-KEY-FOR-CONTROLS');
      }
    }
  });

  it('a failed fetch is retryable, an AUTHORITATIVE answer is memoized', async () => {
    // Both sources down: the empty degraded answer is returned but NOT cached as final.
    vi.mocked(getMapsLoaderConfig).mockRejectedValueOnce(new Error('Network error'));

    const res1 = await fetchMapsLoaderConfig();
    expect(res1).toEqual({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
      degraded: true,
    });

    // `/capabilities` recovers: the authoritative answer is memoized.
    vi.mocked(getBasemapCapabilities).mockResolvedValue({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const res2 = await fetchMapsLoaderConfig();
    expect(res2.providers.find((p) => p.id === 'google')?.configured).toBe(true);

    const res3 = await fetchMapsLoaderConfig();
    expect(res3.providers.find((p) => p.id === 'google')?.configured).toBe(true);

    // One failed attempt + one authoritative attempt, then the memo answers without another request.
    expect(getBasemapCapabilities).toHaveBeenCalledTimes(2);
  });
});
