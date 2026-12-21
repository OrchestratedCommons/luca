// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import i18n from '../../lib/i18n';
import { googleApiKey } from '../fakeKeys';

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
import { loadGoogleMapsScript, __resetGoogleLoaderForTest, __resetMapsConfigForTest } from '../../lib/googleMaps';
import { getMapsLoaderConfig, getLocationPreflight } from '../../api/endpoints';
import type { Post2020Row } from '../../types/results';

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getMapsLoaderConfig: vi.fn(),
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

describe('Selectable Google basemap via server-side proxy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetGoogleLoaderForTest();
    __resetMapsConfigForTest();
    localStorage.removeItem('lucanalytics.mapLayer');
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({
      configured: true,
      key: null,
      message: null,
    });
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
    __resetGoogleLoaderForTest();
    __resetMapsConfigForTest();
  });

  it('google-maps-api-key gitleaks rule exists and detects correctly', () => {
    const tomlPath = resolve(__dirname, '../../../../.gitleaks.toml');
    const toml = readFileSync(tomlPath, 'utf-8');
    expect(toml).toContain('google-maps-api-key');

    // The rule's own regex, read back from the file, fires on a fake key built at run time (negative control)
    // and not on a documented placeholder.
    const rule = toml.split('[[rules]]').find((block) => block.includes('id = "google-maps-api-key"'));
    expect(rule).toBeDefined();
    const ruleRegex = new RegExp(rule!.match(/regex = '''(.+)'''/)![1]);
    expect(ruleRegex.test(googleApiKey('toml'))).toBe(true);
    expect(ruleRegex.test('<your-google-maps-api-key>')).toBe(false);
  });

  // BasemapSelector lives in the basemap sheet (MapView.tsx activeSheet === 'basemap'). Open the chip first; the
  // expander is only reachable once the sheet mounts the selector.
  const openBasemapSheet = async () => {
    await screen.findByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) });
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
  };

  it('selecting Google keeps leaflet path and never loads SDK', async () => {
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

    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('google');
    expect(screen.getByTestId('map-container')).toBeTruthy();
    expect(loadGoogleMapsScript).not.toHaveBeenCalled();
  });

  it('persisted google preference remains active when configured', async () => {
    localStorage.setItem('lucanalytics.mapLayer', 'google');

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

    const googleBtn = await screen.findByRole('button', { name: /Google Maps/i });
    expect(googleBtn.className).toContain('is-active');
    expect(loadGoogleMapsScript).not.toHaveBeenCalled();
  });

  it('persisted google falls back to osm when unconfigured', async () => {
    localStorage.setItem('lucanalytics.mapLayer', 'google');
    vi.mocked(getMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null });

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

    expect(screen.queryByRole('button', { name: /Google Maps/i })).toBeNull();
    expect(screen.getByRole('button', { name: /OpenStreetMap/i })).toBeTruthy();
    expect(localStorage.getItem('lucanalytics.mapLayer')).toBe('osm');
  });
});
