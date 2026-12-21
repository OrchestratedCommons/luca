// SPDX-License-Identifier: Apache-2.0

// The list (overlay) map's Configuration bar saves the basemap that map SHOWS. Observed on the
// serialized .mpky contents (pattern of LocationBoundaryMap.savedBasemap.test.tsx) on the real MapView overlay surface.
// (a) is the RED case on base; (b) and (c) are pins that hold on base by construction.

import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getHealth, getPolygonsOverlay } from '../api/endpoints';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer, setActiveMapKeyTemplate } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MAP_KEY_TEMPLATE_KIND, MAP_KEY_TEMPLATE_VERSION } from '../lib/mapKeyTemplate';
import { saveNew, loadFile } from './MapKey.template.testSupport';
import { MapView, TILE_A, TILE_B, leafletMockState, overlayClickRef, selectBandOverride } from './MapView.testSupport';

vi.mock('../lib/renderBands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/renderBands')>();
  return {
    ...actual,
    selectBand: (zoom: number, bands: any[], currentBandId: number | null, hysteresisZoom: number) =>
      selectBandOverride.impl ? selectBandOverride.impl() : actual.selectBand(zoom, bands, currentBandId, hysteresisZoom),
  };
});

vi.mock('../lib/rleaflet', () => {
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => leafletMockState.zoom,
    getCenter: () => leafletMockState.center,
    getBounds: () => ({
      getSouth: () => leafletMockState.bounds.south,
      getWest: () => leafletMockState.bounds.west,
      getNorth: () => leafletMockState.bounds.north,
      getEast: () => leafletMockState.bounds.east,
    }),
    whenReady: (cb: () => void) => cb(),
  };

  return {
    MapContainer: ({ center, zoom, children }: any) => (
      <div data-testid="map-container" data-center={JSON.stringify(center)} data-zoom={String(zoom)}>{children}</div>
    ),
    TileLayer: ({ eventHandlers }: any) => {
      useLayoutEffect(() => {
        if (leafletMockState.autofireTileloadOnNextHandlerCommit) {
          leafletMockState.autofireTileloadOnNextHandlerCommit = false;
          eventHandlers?.tileload?.({ coords: TILE_A });
        }
        if (leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit) {
          leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit = false;
          eventHandlers?.tileerror?.({ coords: TILE_A });
        }
        if (leafletMockState.onNextHandlerCommit) {
          const callback = leafletMockState.onNextHandlerCommit;
          leafletMockState.onNextHandlerCommit = undefined;
          callback();
        }
      }, [eventHandlers]);

      return (
        <div data-testid="tile-layer">
          <button data-testid="fire-tileerror" onClick={() => eventHandlers?.tileerror?.()}>tileerror</button>
          <button data-testid="fire-tileerror-coords" onClick={() => eventHandlers?.tileerror?.({ coords: TILE_A })}>tileerror-with-coords</button>
          <button data-testid="fire-tileerror-coords-b" onClick={() => eventHandlers?.tileerror?.({ coords: TILE_B })}>tileerror-with-coords-b</button>
          <button data-testid="fire-tileload" onClick={() => eventHandlers?.tileload?.({ coords: TILE_A })}>tileload</button>
          <button data-testid="fire-tileload-b" onClick={() => eventHandlers?.tileload?.({ coords: TILE_B })}>tileload-b</button>
          <button data-testid="fire-tileload-noevent" onClick={() => eventHandlers?.tileload?.()}>tileload-noevent</button>
        </div>
      );
    },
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
    useMap: () => mapApi,
    useMapZoom: () => leafletMockState.zoom,
    useDevicePixelRatio: () => 1,
    useMapEvents: (handlers: { zoomend?: () => void; click?: (e: any) => void }) => {
      leafletMockState.handlers = handlers;
      if (typeof handlers?.click === 'function') {
        overlayClickRef.fn = handlers.click;
      }
      return mapApi;
    },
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
    getVizCells: vi.fn(),
    // Every location mount drives `useVizgridMap` (ensure + cells) and `useVizClear` (clear + clear-overlap),
    // so the whole vizgrid endpoint set is stubbed here. A missing stub falls through to the real import and
    // the hook's outcome then depends on the environment (jsdom has no server), which is what makes a test
    // pass or hang for the wrong reason.
    postVizEnsure: vi.fn(),
    postVizClear: vi.fn(),
    getVizClearOverlap: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

const MAPS = {
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    { id: 'light', label: 'Light', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
  ],
  satellite: { configured: false, tile_url: null, attribution: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(MAPS as any);
  vi.mocked(probeTileFailure).mockResolvedValue('error');
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getPolygonsOverlay).mockResolvedValue({
    list_id: 'demo',
    features: [{
      location_id: 1, load_order: 1, name: 'A', status: 'ok', centroid_lat: null, centroid_lon: null, total_area_ha: 0,
      geometry_geojson: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] } as any,
    }],
  } as any);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const tab = (key: string) => screen.findByRole('tab', { name: new RegExp(`^${i18n.t(key, { ns: 'map' })}`) });

async function openOverlay() {
  const view = render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
  await waitFor(() => expect(document.querySelector('.map-legend')).toBeTruthy());
  return view;
}

async function pick(label: string) {
  fireEvent.click(await tab('chips.basemap'));
  fireEvent.click(await screen.findByRole('button', { name: label }));
}

async function saveAndRead(): Promise<string | undefined> {
  // Open the Configuration sheet unless it is already open (a second click on the active chip would close it).
  if (!document.querySelector('[data-sheet="config"]')) fireEvent.click(await tab('chips.config'));
  await waitFor(() => expect(document.querySelector('[data-sheet="config"]')).toBeTruthy());
  await new Promise((r) => setTimeout(r, 20));
  return (await saveNew()).doc.basemap;
}

describe('the list map Configuration bar saves the shown basemap', () => {
  it('(a) RED on base: an active Post record with basemap osm, pick light on the sheet, save -> the file says light', async () => {
    setActiveMapKeyTemplate({ name: 'rec.mpky', basemap: 'osm' });
    await openOverlay();
    await pick('Light map');
    expect(await saveAndRead()).toBe('light');
  });

  it('(b) PIN (passes on base by construction): no active record, stored osm, pick light, save -> light', async () => {
    await openOverlay();
    await pick('Light map');
    expect(await saveAndRead()).toBe('light');
  });

  it('(c) PIN: load a template carrying basemap light on the overlay, then save -> light', async () => {
    await openOverlay();
    fireEvent.click(await tab('chips.config'));
    await waitFor(() => expect(document.querySelector('[data-sheet="config"]')).toBeTruthy());
    await waitFor(() => expect(document.querySelector('.map-key-template-file-input')).toBeTruthy());
    await loadFile(document.body, JSON.stringify({
      kind: MAP_KEY_TEMPLATE_KIND, version: MAP_KEY_TEMPLATE_VERSION, name: 'z', savedAt: '2026-10-01T00:00:00.000Z',
      visible: {}, opacity: {}, showPixelBoundaries: false, color: {}, basemap: 'light',
    }), 'z.mpky');
    await new Promise((r) => setTimeout(r, 20));
    expect(await saveAndRead()).toBe('light');
  });
});
