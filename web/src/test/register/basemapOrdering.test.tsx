// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import MapView from '../../components/MapView';
import i18n from '../../lib/i18n';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import * as mapBoundsLib from '../../lib/mapBounds';
import { setMapLayer, type MapLayer } from '../../lib/prefs';
import { getHealth, getLocationDetail, getLocationPreflight } from '../../api/endpoints';
import type { Post2020Row } from '../../types/results';

/**
 * The ordered mount log of TileLayer (recorded in a useEffect,
 * i.e. a real commit-phase mount with its resolved url prop) contains zero entries
 * before the extent-resolution event, and the extent-resolution event precedes the
 * first entry in the shared timeline array.
 */
const timeline: string[] = [];
const hoisted = vi.hoisted(() => ({
  fitBoundsSpy: vi.fn(),
}));

vi.mock('../../lib/rleaflet', async () => {
  const { useEffect } = await import('react');
  const mapApi = {
    fitBounds: hoisted.fitBoundsSpy,
    getZoom: () => 12,
    getCenter: () => ({ lat: 34.0522, lng: -118.2437 }),
    whenReady: (cb: () => void) => cb(),
  };

  const MapContainer = ({ center, zoom, children }: any) => {
    useEffect(() => {
      timeline.push('map:mount');
    }, []);
    return (
      <div data-testid="map-container" data-center={JSON.stringify(center)} data-zoom={String(zoom)}>
        {children}
      </div>
    );
  };

  const TileLayer = ({ url }: any) => {
    useEffect(() => {
      timeline.push(`tile:${url}`);
    }, [url]);
    return <div data-testid="tile-layer" data-url={url} />;
  };

  return {
    MapContainer,
    TileLayer,
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
    Rectangle: () => <div data-testid="rectangle" />,
    useMap: () => mapApi,
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => mapApi,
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
      { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 17 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
    ],
    satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationPreflight: vi.fn(),
    getLocationDetail: vi.fn(),
  };
});

const polyLoc: Post2020Row = {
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

const centroidLoc: Post2020Row = {
  ...polyLoc,
  location_id: 8,
  centroid_lat: 4.61,
  centroid_lon: -74.11,
};

const POLY = {
  type: 'Polygon',
  coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
};

const POLY_B = {
  type: 'Polygon',
  coordinates: [[[-74.4, 4.2], [-74.3, 4.2], [-74.3, 4.3], [-74.4, 4.3], [-74.4, 4.2]]],
};

const PROVIDERS: MapLayer[] = ['osm', 'satellite', 'google', 'google-satellite', 'planet'];
const TEMPORAL = new Set(['planet']);

const tileMounts = () => timeline.filter((e) => e.startsWith('tile:'));
const mapMounts = () => timeline.filter((e) => e === 'map:mount');
const extentIdx = () => timeline.indexOf('extent:resolved');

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

beforeEach(() => {
  timeline.length = 0;
  vi.clearAllMocks();
  localStorage.clear();
  hoisted.fitBoundsSpy.mockReset();

  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 17 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
    ],
    satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
  } as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 1,
    n_datasets: 1,
  } as any);
});

function boundsCenter(bounds: [[number, number], [number, number]]): [number, number] {
  return [
    (bounds[0][0] + bounds[1][0]) / 2,
    (bounds[0][1] + bounds[1][1]) / 2,
  ];
}

const expectedUrlChunk: Record<MapLayer, string> = {
  osm: '/api/basemap/osm/tiles',
  satellite: '/api/basemap/satellite/tiles',
  google: '/api/basemap/google/tiles',
  'google-satellite': '/api/basemap/google/tiles',
  planet: '/api/basemap/planet/tiles',
  cdse: '/api/basemap/cdse/tiles',
  light: '/api/basemap/light/tiles',
};

// The imagery picker lives in the Basemap & comparison sheet (not in the dialog header). Opens the sheet only when the
// picker is not already on screen, because the chip toggles.
async function openImageryPicker(label: string): Promise<void> {
  if (!screen.queryByLabelText(label)) {
    fireEvent.click(await screen.findByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
  }
  await waitFor(() => expect(screen.getByLabelText(label)).toBeTruthy());
}

describe.each(PROVIDERS)('ordering (provider=%s)', (provider) => {
  it('no tile before extent; neutral pending; one mount; polygon center', async () => {
    setMapLayer(provider);
    const d = deferredDetail({ geometry_geojson: POLY, window_start: null, window_end: null });
    vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);

    render(<MapView listId="demo" location={polyLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('map-extent-pending')).toBeTruthy());
    expect(screen.getByTestId('map-extent-pending').textContent).toBe(i18n.t('surface.locating', { ns: 'map' }));
    expect(screen.queryByTestId('map-container')).toBeNull();
    expect(screen.queryByTestId('tile-layer')).toBeNull();
    expect(tileMounts()).toHaveLength(0);

    if (provider === 'planet') {
      await openImageryPicker('Imagery month, typed as YYYY.MM');
      const entry = screen.getByLabelText('Imagery month, typed as YYYY.MM');
      fireEvent.change(entry, { target: { value: '2020-01' } });
      fireEvent.keyDown(entry, { key: 'Enter' });
    }

    d.release();
    await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
    await waitFor(() => expect(mapMounts()).toHaveLength(1));
    expect(screen.getAllByTestId('map-container')).toHaveLength(1);
    expect(mapMounts()).toHaveLength(1);

    const firstTileIndex = timeline.findIndex((entry) => entry.startsWith('tile:'));
    expect(firstTileIndex).toBeGreaterThanOrEqual(0);
    expect(extentIdx()).toBeGreaterThanOrEqual(0);
    expect(firstTileIndex).toBeGreaterThan(extentIdx());

    const tile = screen.getByTestId('tile-layer');
    expect(tile.getAttribute('data-url') ?? '').toContain(expectedUrlChunk[provider]);

    const expectedCenter = JSON.stringify(boundsCenter(mapBoundsLib.compute2xBboxBounds(POLY)!));
    expect(screen.getByTestId('map-container').getAttribute('data-center')).toBe(expectedCenter);

    if (TEMPORAL.has(provider)) {
      expect(tileMounts().length).toBeLessThanOrEqual(1);
    } else {
      expect(tileMounts()).toHaveLength(1);
    }
  });

  it('centroid-only path also delays map mount until settled', async () => {
    setMapLayer(provider);
    const d = deferredDetail({ geometry_geojson: null, window_start: null, window_end: null });
    vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);

    render(<MapView listId="demo" location={centroidLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('map-extent-pending')).toBeTruthy());
    expect(tileMounts()).toHaveLength(0);

    if (provider === 'planet') {
      await openImageryPicker('Imagery month, typed as YYYY.MM');
      const entry = screen.getByLabelText('Imagery month, typed as YYYY.MM');
      fireEvent.change(entry, { target: { value: '2020-01' } });
      fireEvent.keyDown(entry, { key: 'Enter' });
    }

    d.release();
    await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
    await waitFor(() => expect(mapMounts()).toHaveLength(1));
    expect(screen.getByTestId('map-container').getAttribute('data-center')).toBe(JSON.stringify([4.61, -74.11]));
    const firstTileIndex = timeline.findIndex((entry) => entry.startsWith('tile:'));
    expect(firstTileIndex).toBeGreaterThan(extentIdx());
  });
});

it('failed detail fetch still settles extent and does not hang pending backdrop', async () => {
  setMapLayer('osm');
  vi.mocked(getLocationDetail).mockRejectedValue(new Error('boom'));

  render(<MapView listId="demo" location={centroidLoc} isOpen onClose={() => {}} />);
  await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  expect(mapMounts()).toHaveLength(1);
});

it('consumer control: location->location transition does not mount map/tile before next extent resolves', async () => {
  setMapLayer('osm');
  const dA = deferredDetail({ geometry_geojson: POLY, window_start: null, window_end: null });
  const dB = deferredDetail({ geometry_geojson: POLY_B, window_start: null, window_end: null });
  vi.mocked(getLocationDetail)
    .mockReturnValueOnce(dA.promise as any)
    .mockReturnValueOnce(dB.promise as any);

  const { rerender } = render(<MapView listId="demo" location={polyLoc} isOpen onClose={() => {}} />);

  await waitFor(() => expect(screen.getByTestId('map-extent-pending')).toBeTruthy());
  expect(tileMounts()).toHaveLength(0);

  dA.release();
  await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  await waitFor(() => expect(tileMounts()).toHaveLength(1));

  rerender(<MapView listId="demo" location={centroidLoc} isOpen onClose={() => {}} />);

  await waitFor(() => expect(screen.getByTestId('map-extent-pending')).toBeTruthy());
  expect(screen.queryByTestId('map-container')).toBeNull();
  expect(tileMounts()).toHaveLength(1);

  dB.release();
  await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  await waitFor(() => expect(tileMounts()).toHaveLength(2));
});

it('consumer control: finite out-of-range bounds never drive FitBounds; fallback center+zoom are used', async () => {
  setMapLayer('osm');
  const d = deferredDetail({ geometry_geojson: POLY, window_start: null, window_end: null });
  vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);
  const boundsSpy = vi
    .spyOn(mapBoundsLib, 'compute2xBboxBounds')
    .mockReturnValue([[95, 181], [96, 182]] as unknown as [[number, number], [number, number]]);

  render(<MapView listId="demo" location={polyLoc} isOpen onClose={() => {}} />);

  // not ready before settlement
  await waitFor(() => expect(screen.getByTestId('map-extent-pending')).toBeTruthy());

  d.release();

  await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  expect(screen.getByTestId('map-container').getAttribute('data-center')).toBe(JSON.stringify([4.6, -74.1]));
  expect(screen.getByTestId('map-container').getAttribute('data-zoom')).toBe('12');
  expect(hoisted.fitBoundsSpy).not.toHaveBeenCalled();
  boundsSpy.mockRestore();
});

describe('source guards', () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), `src/${path}`), 'utf8');
  const PROVIDER_IDS = /'osm'|'satellite'|'google'|'google-satellite'|'planet'|Satellite/;

  it('shared extent helper is provider-agnostic', () => {
    expect(PROVIDER_IDS.test(read('lib/extentReady.ts'))).toBe(false);
  });

  it.each(['components/MapView.tsx', 'components/OverlayMapView.tsx'])(
    'no gate line mentions provider ids (%s)',
    (file) => {
      const gateLines = read(file)
        .split('\n')
        .filter((line) => /extent\.ready|overlayExtentReady|resolveExtent\(/.test(line));
      expect(gateLines.length).toBeGreaterThan(0);
      gateLines.forEach((line) => expect(PROVIDER_IDS.test(line)).toBe(false));
    },
  );

  it('boundsKey remount key is removed', () => {
    expect(read('components/MapView.tsx')).not.toMatch(/boundsKey/);
    expect(read('components/OverlayMapView.tsx')).not.toMatch(/boundsKey/);
  });
});
