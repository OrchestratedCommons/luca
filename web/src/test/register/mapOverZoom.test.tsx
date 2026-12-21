// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import { MetaValueProvider } from '../../lib/meta';
import type { AppMeta } from '../../types/results';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../../test/vizgridCellsFixture';
import type { Post2020Row } from '../../types/results';
import {
  getLocationPreflight,
  getLocationDetail,
  getListPreflight,
  getPolygonsOverlay,
  getVizCells,
  postVizEnsure,
} from '../../api/endpoints';

vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children, maxZoom }: any) => (
    <div data-testid="map-container" data-maxzoom={String(maxZoom)}>{children}</div>
  ),
  TileLayer: ({ maxNativeZoom, maxZoom }: any) => (
    <div
      data-testid="tile-layer"
      data-maxnativezoom={String(maxNativeZoom)}
      data-maxzoom={String(maxZoom)}
      data-magnified={String(Number(maxZoom) > Number(maxNativeZoom))}
    />
  ),
  Marker: () => <div data-testid="marker" />,
  Circle: () => <div data-testid="circle" />,
  GeoJSON: () => <div data-testid="geojson" />,
  Rectangle: ({ pathOptions }: any) => (
    <div data-testid="rectangle" className={pathOptions?.className} data-fill={pathOptions?.fillColor} />
  ),
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  // The grid request's view comes from getBounds on the settled events.
  useMapEvents: () => ({
    getZoom: () => 12,
    getCenter: () => ({ lat: 34.0522, lng: -118.2437 }),
    getBounds: () => ({ getSouth: () => 1, getWest: () => -75, getNorth: () => 5, getEast: () => -74 }),
    whenReady: (cb: () => void) => cb(),
  }),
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
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: false, max_native_zoom: 17 },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: false, max_native_zoom: 18 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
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
    // The grid store is the only map path.
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});

// The grid store is the only map path, so the mount is given the tier ladder and a
// coarse positive response (the forced-Auto tier at z12), which is what makes the composite paint without a canvas.
const TEST_META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0,
  mixed_threshold: 0,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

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

describe('map-over-zoom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('A: getMapMaxOverZoom exceeds native-only map max by configured provider K', async () => {
    const {
      DEFAULT_OVER_ZOOM_LEVELS,
      PROVIDER_OVER_ZOOM_LEVELS,
      getMapMaxOverZoom,
      getMapMaxZoom,
      normalizeMapsLoaderConfig,
    } = await import('../../lib/basemaps');

    expect(DEFAULT_OVER_ZOOM_LEVELS).toBeGreaterThan(0);

    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getMapMaxOverZoom(cfg)).toBe(getMapMaxZoom(cfg) + PROVIDER_OVER_ZOOM_LEVELS.google);
    expect(getMapMaxOverZoom(cfg)).toBeGreaterThan(getMapMaxZoom(cfg));
  });

  it('B: basemaps exports over-zoom config + helper and keeps native helper', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/basemaps.ts'), 'utf-8');
    expect(src).toContain('export const DEFAULT_OVER_ZOOM_LEVELS');
    expect(src).toContain('export const PROVIDER_OVER_ZOOM_LEVELS');
    expect(src).toContain('export function getMapMaxOverZoom');
    expect(src).toContain('export function getMapMaxZoom');
    expect(src).not.toContain('export const MAP_MAX_ZOOM');
  });

  it('C: MapView wires maxZoom to getMapMaxOverZoom', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf-8');
    expect(src).toContain('maxZoom={getMapMaxOverZoom(mapsConfig)}');
    expect(src).not.toMatch(/getMapMaxZoom\(mapsConfig\)\s*\+\s*\d+/);
  });

  it('D: OverlayMapView wires mapMaxZoom to getMapMaxOverZoom', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/OverlayMapView.tsx'), 'utf-8');
    expect(src).toContain('mapMaxZoom={getMapMaxOverZoom(mapsConfig)}');
    expect(src).not.toMatch(/getMapMaxZoom\(mapsConfig\)\s*\+\s*\d+/);
  });

  it('E: MapView TileLayer(s) keep maxNativeZoom and add TileLayer maxZoom over-zoom ceiling', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf-8');
    expect(src).toContain('maxNativeZoom={resolved.maxNativeZoom}');
    expect((src.match(/maxZoom=\{getMapMaxOverZoom\(mapsConfig\)\}/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(src).not.toMatch(/maxNativeZoom:\s*\d+/);
  });

  it('F: mounted MapView zoom-past-native keeps basemap TileLayer renderable (magnified) and grid present', async () => {
    const { PROVIDER_OVER_ZOOM_LEVELS } = await import('../../lib/basemaps');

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
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' } as never);
    vi.mocked(getVizCells).mockImplementation(async (_l: string, q: { factor: number }) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'jrc', chunks: [syntheticChunkAt(q.factor, 0, 0, 2, 2, [wireWord(3, 100), wireWord(3, 100), wireWord(3, 100), wireWord(3, 100)])] })],
      }) as never);
    localStorage.setItem('lucanalytics.mapLayer', 'google');

    const { default: MapViewRaw } = await import('../../components/MapView');
    render(
      <MetaValueProvider value={TEST_META}>
        <MapViewRaw listId="demo-001" location={postLoc} parityState="alerts_not_validated" isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );

    const container = await screen.findByTestId('map-container');
    const maxZoom = Number(container.getAttribute('data-maxzoom'));

    const tileLayer = screen.getByTestId('tile-layer');
    const maxNativeZoom = Number(tileLayer.getAttribute('data-maxnativezoom'));
    const tileLayerMaxZoom = Number(tileLayer.getAttribute('data-maxzoom'));

    expect(maxNativeZoom).toBe(22);
    expect(maxZoom).toBeGreaterThan(maxNativeZoom);
    expect(maxZoom - maxNativeZoom).toBe(PROVIDER_OVER_ZOOM_LEVELS.google);
    expect(Number.isFinite(tileLayerMaxZoom)).toBe(true);
    expect(tileLayerMaxZoom).toBe(maxZoom);
    expect(tileLayerMaxZoom).toBeGreaterThan(maxNativeZoom);
    expect(tileLayer.getAttribute('data-magnified')).toBe('true');

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    // The pane also carries the footprint veil, so the wait is for a drawn cell (the coarse tier paints a density
    // glyph per positive cell), not for any rectangle.
    const cells = await waitFor(() => {
      const found = screen.getAllByTestId('rectangle').filter((el) => (el.className ?? '').includes('map-vizgrid-')
        && !(el.className ?? '').includes('veil'));
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    expect(cells[0].getAttribute('data-fill')).toBeTruthy();

    expect(screen.queryByText(/coarsened for large area/i)).toBeNull();
  });

  it('G: mounted OverlayMapView sets TileLayer maxZoom to over-zoom ceiling (negative-control for blank-past-native)', async () => {
    const { PROVIDER_OVER_ZOOM_LEVELS } = await import('../../lib/basemaps');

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
        name: 'Overlay A',
        status: 'ok',
        centroid_lat: 1,
        centroid_lon: 2,
        total_area_ha: 1,
        geometry_geojson: { type: 'Point', coordinates: [2, 1] },
      }],
    });

    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' } as never);
    vi.mocked(getVizCells).mockImplementation(async (_l: string, q: { factor: number }) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'jrc', chunks: [syntheticChunkAt(q.factor, 0, 0, 2, 2, [wireWord(3, 100), wireWord(3, 100), wireWord(3, 100), wireWord(3, 100)])] })],
      }) as never);
    localStorage.setItem('lucanalytics.mapLayer', 'google');

    const { default: OverlayMapView } = await import('../../components/OverlayMapView');
    render(<OverlayMapView listId="demo-001" kind="polygons" parityState="post2020_w2_validated" isOpen onClose={() => {}} />);

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());

    const container = await screen.findByTestId('map-container');
    const maxZoom = Number(container.getAttribute('data-maxzoom'));

    const tileLayer = screen.getByTestId('tile-layer');
    const maxNativeZoom = Number(tileLayer.getAttribute('data-maxnativezoom'));
    const tileLayerMaxZoom = Number(tileLayer.getAttribute('data-maxzoom'));

    expect(maxNativeZoom).toBe(22);
    expect(tileLayerMaxZoom).toBe(maxZoom);
    expect(tileLayerMaxZoom - maxNativeZoom).toBe(PROVIDER_OVER_ZOOM_LEVELS.google);
    expect(tileLayer.getAttribute('data-magnified')).toBe('true');

    expect(screen.getByText(/Overlay A — ok/i)).toBeTruthy();
  });
});
