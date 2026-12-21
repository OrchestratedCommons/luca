// SPDX-License-Identifier: Apache-2.0

// The UNMOCKED overlay integration assertion.
//
// This lives in its own file, not inside AllLocationsMapButton.test.tsx. That file carries a top-level
// `vi.mock('./MapView', …)`, and `vi.mock` is HOISTED to the top of its file and applies to the whole
// module graph, so a co-located "unmocked" describe would render the MOCK and assert *no chrome* against a
// component that renders nothing at all: a green tautology on the safety property. This file has NO
// `vi.mock('./MapView')` anywhere.
//
// It mocks only the external/Leaflet/network seams that jsdom cannot exercise
// (the same seam set MapView.test.tsx uses to render the real MapView overlay), then renders the
// REAL AllLocationsMapButton and REAL MapView surface="overlay", clicks the button, and asserts the core
// safety property of the map UI: no analysis chrome on the overlay surface. Both limbs are required:
//   (a) Positive control: `.map-overlay` is non-null, so the overlay actually rendered. A zero without a
//       positive control is an opinion.
//   (b) Each of `.zarr-master-toggle`, `.map-pixel-scale-readout`, `.map-zoom-indicator` and
//       `.map-time-filter-bar` is ABSENT, asserted PER SELECTOR, never aggregated.
// Bound: the pixel-scale readout and zoom indicator self-suppress on a null band / non-finite zoom, so
// under this fixture their absence is NOT discriminating; `.zarr-master-toggle` and `.map-time-filter-bar`
// DO discriminate here. The discriminating per-switch proof is in MapView.test.tsx (valid-band fixture).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AllLocationsMapButton from './AllLocationsMapButton';
import { getPolygonsOverlay, getHealth } from '../api/endpoints';

// vi.hoisted: state shared by the rleaflet mock factory. The factory runs
// lazily at import time; hoisting avoids any TDZ hazard from referencing these
// in the (hoisted) vi.mock call.
const hoisted = vi.hoisted(() => {
  const leafletMockState: {
    zoom: number;
    bounds: { south: number; west: number; north: number; east: number };
  } = {
    zoom: 12,
    bounds: { south: 4.59, west: -74.11, north: 4.61, east: -74.09 },
  };
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => leafletMockState.zoom,
    getBounds: () => ({
      getSouth: () => leafletMockState.bounds.south,
      getWest: () => leafletMockState.bounds.west,
      getNorth: () => leafletMockState.bounds.north,
      getEast: () => leafletMockState.bounds.east,
    }),
    whenReady: (cb: () => void) => cb(),
  };
  return { leafletMockState, mapApi };
});

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ center, zoom, children }: any) => (
    <div data-testid="map-container" data-center={JSON.stringify(center)} data-zoom={String(zoom)}>{children}</div>
  ),
  TileLayer: ({ url }: any) => <div data-testid="tile-layer" data-url={url} />,
  Marker: () => <div data-testid="marker" />,
  Circle: ({ center }: any) => <div data-testid="circle" data-center={JSON.stringify(center)} />,
  GeoJSON: () => <div data-testid="geojson" />,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>{children}</div>
  ),
  Rectangle: ({ bounds, pathOptions }: any) => (
    <div
      data-testid="rectangle"
      data-bounds={JSON.stringify(bounds)}
      className={pathOptions?.className}
      data-fill={pathOptions?.fillColor}
    />
  ),
  useMap: () => hoisted.mapApi,
  useMapZoom: () => hoisted.leafletMockState.zoom,
  useDevicePixelRatio: () => 1,
  useMapEvents: () => hoisted.mapApi,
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

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../lib/basemapProbe', () => ({
  probeTileFailure: vi.fn(async () => 'error'),
  tileUrlForCoords: vi.fn((template: string, coords: { z: number; x: number; y: number }) => template
    .replace('{z}', String(coords.z))
    .replace('{x}', String(coords.x))
    .replace('{y}', String(coords.y))),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

const square = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
  [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];

const ovFeature = (
  location_id: number,
  load_order: number | null,
  name: string | null,
  coords: number[][],
) => ({
  location_id,
  load_order,
  name,
  status: 'ok',
  centroid_lat: null,
  centroid_lon: null,
  total_area_ha: 0,
  geometry_geojson: { type: 'Polygon', coordinates: [coords] } as any,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getPolygonsOverlay).mockResolvedValue({
    list_id: 'demo-list',
    features: [
      ovFeature(1, 1, 'Alpha', square(0, 0, 10, 10)),
      ovFeature(2, 2, 'Beta', square(4, 4, 6, 6)),
    ],
  } as any);
});

describe('no analysis chrome on the overlay surface, unmocked (positive control + absent, per selector)', () => {
  it('positive control: clicking the button mounts the REAL MapView overlay (`.map-overlay` non-null)', async () => {
    render(<AllLocationsMapButton listId="demo-list" selectedLocationId={null} />);
    // Not mounted before the click.
    expect(document.querySelector('.map-overlay')).toBeNull();
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    await waitFor(() => expect(document.querySelector('.map-overlay')).not.toBeNull());
    // The overlay data source resolved and rendered the map container.
    await waitFor(() =>
      expect(document.querySelectorAll('[data-testid="map-container"]').length).toBeGreaterThan(0),
    );
  });

  it('`.zarr-master-toggle` (analysis-layers switch) is ABSENT on the overlay', async () => {
    render(<AllLocationsMapButton listId="demo-list" selectedLocationId={null} />);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    await waitFor(() => expect(document.querySelector('.map-overlay')).not.toBeNull());
    expect(document.querySelector('.zarr-master-toggle')).toBeNull();
  });

  it('`.map-pixel-scale-readout` is ABSENT on the overlay', async () => {
    render(<AllLocationsMapButton listId="demo-list" selectedLocationId={null} />);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    await waitFor(() => expect(document.querySelector('.map-overlay')).not.toBeNull());
    expect(document.querySelector('.map-pixel-scale-readout')).toBeNull();
  });

  it('`.map-zoom-indicator` is ABSENT on the overlay', async () => {
    render(<AllLocationsMapButton listId="demo-list" selectedLocationId={null} />);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    await waitFor(() => expect(document.querySelector('.map-overlay')).not.toBeNull());
    expect(document.querySelector('.map-zoom-indicator')).toBeNull();
  });

  it('`.map-time-filter-bar` is ABSENT on the overlay', async () => {
    render(<AllLocationsMapButton listId="demo-list" selectedLocationId={null} />);
    fireEvent.click(screen.getByTestId('all-locations-map-button'));
    await waitFor(() => expect(document.querySelector('.map-overlay')).not.toBeNull());
    expect(document.querySelector('.map-time-filter-bar')).toBeNull();
  });
});
