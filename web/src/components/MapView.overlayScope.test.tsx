// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Post2020Row } from '../types/results';
import { getHealth, getLocationDetail, getLocationPreflight, getPolygonsOverlay, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';
import { MapView, TILE_A, TILE_B, TILE_A_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc } from './MapView.testSupport';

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

beforeEach(() => {
  vi.clearAllMocks();
  overlayClickRef.fn = null;
  leafletMockState.zoom = 12;
  leafletMockState.bounds = TILE_A_VIEWPORT;
  leafletMockState.center = { lat: 0, lng: 0 };
  leafletMockState.handlers = {};
  leafletMockState.autofireTileloadOnNextHandlerCommit = false;
  leafletMockState.autofireTileerrorCoordsOnNextHandlerCommit = false;
  leafletMockState.onNextHandlerCommit = undefined;
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  vi.mocked(probeTileFailure).mockResolvedValue('error');
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 2,
    n_datasets: 4,
  });
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: 7,
    // The grid request's window is the geometry, so the fixture carries a real polygon rather than an empty one.
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
    },
  } as any);
  vi.mocked(getVizCells).mockResolvedValue(syntheticResponse({
    // A well-formed served answer (every required field present, decoded-layer array empty), so the hook
    // settles in 'ready' deterministically instead of on whatever an unstubbed path did.
    requested_factor: 8,
    served_factor: 8,
    job_state: 'ready',
    layers: [],
  }));
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  // The Clear pair is stubbed with well-formed answers as well: nothing in this file invokes it today, so a
  // missing stub would only bite a later test, and then as a real-import fallthrough rather than a clear failure.
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] });
  vi.mocked(postVizClear).mockResolvedValue({
    body: { outcome: 'cleared', freed_bytes: 0, kept_cells: 0, kept_lists: [], rows_cleared: 0, files_removed: 0 },
    code: null,
    freed_bytes: 0,
    files_removed: 0,
    rows_cleared: 0,
    overlap: [],
    message: null,
  });
});

describe('overlay style scope', () => {
  const readScopedSheet = () =>
    readFileSync(resolve(__dirname, '../styles/MapOverlaySurface.css'), 'utf8');

  it('the overlay dialog carries data-surface="overlay"', () => {
    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    const dialog = document.querySelector('.map-overlay');
    expect(dialog).toBeTruthy();
    expect(dialog!.getAttribute('data-surface')).toBe('overlay');
    // The token the CSS selector uses must be the token the code sets: read the scoped sheet from disk and
    // assert the rendered node actually matches it.
    const css = readScopedSheet();
    const match = css.match(/\[data-surface="([^"]+)"\]\s*\.map-status\.map-error/);
    expect(match).toBeTruthy();
    const token = match![1];
    expect((dialog as HTMLElement).matches(`[data-surface="${token}"]`)).toBe(true);
  });

  it('both location dialogs carry data-surface="location"', () => {
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    const dialog = container.querySelector('.map-overlay');
    expect(dialog).toBeTruthy();
    expect(dialog!.getAttribute('data-surface')).toBe('location');
    unmount();
  });

  it('the overlay dialog has an accessible name mirroring the location pattern, via the DISTINCT id map-overlay-title', () => {
    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    const dialog = document.querySelector('.map-overlay');
    expect(dialog).toBeTruthy();
    // Mirror the location contract (aria-labelledby points at the heading id).
    expect(dialog!.getAttribute('aria-labelledby')).toBe('map-overlay-title');
    const h3 = document.querySelector('#map-overlay-title');
    expect(h3).toBeTruthy();
    expect(h3!.tagName).toBe('H3');
    expect(h3!.textContent).toBe(i18n.t('overlay.polygonsTitle', { ns: 'map' }));
    // The id is distinct: reusing map-view-title would let an overlay accessible-name assertion pass via
    // the location heading.
    expect(document.querySelector('#map-view-title')).toBeNull();
    // The dialog resolves an accessible name from that heading.
    expect(screen.getByRole('dialog', {
      name: i18n.t('overlay.polygonsTitle', { ns: 'map' }),
    })).toBeTruthy();
  });

  it('the overlay surface renders the scoped rules — the scoped sheet is loaded on the overlay path and its selectors match the rendered nodes', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'A',
        status: 'ok',
        centroid_lat: null,
        centroid_lon: null,
        total_area_ha: 0,
        geometry_geojson: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] } as any,
      }],
    } as any);

    const { unmount } = render(
      <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(document.querySelector('.map-legend')).toBeTruthy());
    // The rendered nodes carry the overlay classes.
    const legend = document.querySelector('.map-legend');
    const legendItem = document.querySelector('.map-legend-item');
    expect(legend).toBeTruthy();
    expect(legendItem).toBeTruthy();
    // The scoped sheet's selector text, read from disk.
    const css = readScopedSheet();
    const legendSel = css.match(/\[data-surface="([^"]+)"\]\s*\.map-legend\s*\{/);
    const itemSel = css.match(/\[data-surface="([^"]+)"\]\s*\.map-legend-item\s*\{/);
    expect(legendSel).toBeTruthy();
    expect(itemSel).toBeTruthy();
    const token = legendSel![1];
    expect(itemSel![1]).toBe(token);
    // The attribute that makes the scope match is on the rendered node: assert the rendered element actually
    // matches the selector from disk.
    expect((legend as HTMLElement).matches(`[data-surface="${token}"] .map-legend`)).toBe(true);
    expect((legendItem as HTMLElement).matches(`[data-surface="${token}"] .map-legend-item`)).toBe(true);
    // The status/error/legend all sit inside the overlay dialog carrying the attribute.
    expect(document.querySelector('.map-overlay')!.getAttribute('data-surface')).toBe('overlay');
    unmount();
  });

  it('the LOCATION surface receives NONE of the overlay-only rules — observed, matched, not import-absent', () => {
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    // The location dialog carries data-surface="location", so the scoped selectors [data-surface="overlay"]
    // cannot match anything inside it.
    const dialog = container.querySelector('.map-overlay');
    expect(dialog).toBeTruthy();
    expect(dialog!.getAttribute('data-surface')).toBe('location');
    // The location surface's .map-status (rendered by MapSurfaceShell) is present and is not matched by the
    // scoped overlay selectors.
    const status = container.querySelector('.map-status');
    expect(status).toBeTruthy();
    const css = readScopedSheet();
    const errSel = css.match(/\[data-surface="([^"]+)"\]\s*\.map-status\.map-error/);
    expect(errSel).toBeTruthy();
    const token = errSel![1];
    // The overlay-only selectors match NOTHING on the location surface.
    expect(container.querySelector(`[data-surface="${token}"]`)).toBeNull();
    expect(container.querySelectorAll(`[data-surface="${token}"] .map-status`).length).toBe(0);
    expect(container.querySelectorAll(`[data-surface="${token}"] .map-legend`).length).toBe(0);
    expect((status as HTMLElement).matches(`[data-surface="${token}"] .map-status`)).toBe(false);
    unmount();
  });

  it('the three overlay-only rules carry the scope prefix; .map-content .map-status still wins position/z-index', () => {
    const scoped = readScopedSheet();
    // Each scoped rule carries the prefix.
    expect(scoped).toMatch(/\[data-surface="[^"]+"\]\s*\.map-status\.map-error\s*\{/);
    expect(scoped).toMatch(/\[data-surface="[^"]+"\]\s*\.map-legend\s*\{/);
    expect(scoped).toMatch(/\[data-surface="[^"]+"\]\s*\.map-legend-item\s*\{/);
    // .map-status (shared) does not rise: it stays unscoped in OverlayMapView.css.
    const overlayCss = readFileSync(resolve(__dirname, '../styles/OverlayMapView.css'), 'utf8');
    expect(overlayCss).toMatch(/^\s*\.map-status\s*\{/m);
    expect(overlayCss).not.toMatch(/^\s*\.map-status\.map-error\s*\{/m);
    expect(overlayCss).not.toMatch(/^\s*\.map-legend\s*\{/m);
    // The competing rule in MapView.css is untouched and still declares position + z-index (disjoint from the
    // overlay half).
    const mapCss = readFileSync(resolve(__dirname, '../styles/MapView.css'), 'utf8');
    expect(mapCss).toMatch(/\.map-content \.map-status\s*\{\s*position:\s*relative;\s*z-index:\s*var\(--mapview-z-status\);/);
  });
});

describe('rail on the MapView surface', () => {
  it('names the MapView surface INDIVIDUALLY and asserts its rail inside its own .map-container', () => {
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    const mapContainer = container.querySelector('.map-container');
    expect(mapContainer, 'MapView must render a .map-container').not.toBeNull();
    // Scoped to this surface's own mount, never document-wide.
    expect(mapContainer!.querySelector('.map-rail'), 'MapView .map-container must contain the rail').not.toBeNull();
  });
});

// The list dialog carries the shared chip block; the floating map key is retired there. The list dialog
// is MapView's surface="overlay" branch (AllLocationsMapButton mounts it). Every absence below is
// asserted only after a positive control shows the chip block and MapLayers are mounted.
describe('list dialog: shared chip block, Map key retired, only chips that have something to host', () => {
  type Chip = 'layers' | 'style' | 'basemap' | 'time' | 'config';
  const box = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
    [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];
  async function mountedList() {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [{
        location_id: 1, load_order: 1, name: 'A', status: 'ok', centroid_lat: null, centroid_lon: null, total_area_ha: 0,
        geometry_geojson: { type: 'Polygon', coordinates: [box(0, 0, 10, 10)] } as any,
      }],
    } as any);
    const utils = render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(document.querySelectorAll('[data-testid="map-container"]').length).toBeGreaterThan(0));
    return utils;
  }
  const tab = (chip: Chip) => screen.queryByRole('tab', { name: i18n.t(`chips.${chip}`, { ns: 'map' }) });

  it('POSITIVE CONTROL then ABSENCE: the Layers chip opens the parcel rows, and no floating .map-key renders on the list dialog', async () => {
    const { container } = await mountedList();
    const layers = tab('layers');
    expect(layers, 'the Layers chip must render on the list dialog').not.toBeNull();
    fireEvent.click(layers!);
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(panel.querySelector('.map-key-sheet--layers'), 'MapLayers portals its rows into the sheet').toBeTruthy());
    expect(panel.querySelectorAll('.map-key-sheet--layers input[type="checkbox"]').length, 'the parcel and selection rows').toBeGreaterThan(0);
    expect(container.querySelector('.map-key'), 'the floating Map key must not render on the list dialog').toBeNull();
    expect(document.querySelector('.map-key'), 'nor anywhere the portal could have put it').toBeNull();
  });

  it('Configuration hosts the saved-template bar, and the header no longer hosts a basemap selector', async () => {
    const { container } = await mountedList();
    fireEvent.click(tab('config')!);
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(within(panel).getByText(i18n.t('key.template.title', { ns: 'map' }))).toBeTruthy());
    expect(container.querySelector('.map-header .basemap-selector'), 'the basemap choice lives in its chip now').toBeNull();
  });

  it('only chips with something to host render, and aria-owns names exactly the rendered tabs', async () => {
    await mountedList();
    expect(tab('config'), 'positive control: Configuration').not.toBeNull();
    expect(tab('layers'), 'positive control: Layers').not.toBeNull();
    expect(tab('style'), 'INCREMENT 13: Style hosts the boundary line and selection halo controls').not.toBeNull();
    expect(tab('time'), 'no time filter on the list surface, so no Date periods chip').toBeNull();
    expect(document.querySelector('.zarr-master-chip')).toBeNull();
    expect(document.querySelector('.map-live-zoom-chip')).toBeNull();
    const owns = (document.querySelector('[role="tablist"]')!.getAttribute('aria-owns') ?? '').split(/\s+/).filter(Boolean);
    const rendered = screen.getAllByRole('tab').map((el) => el.id);
    expect(owns.length, 'aria-owns must not be empty').toBeGreaterThan(0);
    expect([...owns].sort(), 'aria-owns must not name a chip that is not rendered').toEqual([...rendered].sort());
  });

  it('the arrow-key ring skips the chips this surface does not render', async () => {
    await mountedList();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.length, 'the ring needs two chips to move between').toBeGreaterThan(1);
    for (const el of tabs) {
      el.focus();
      fireEvent.keyDown(el, { key: 'ArrowRight' });
      expect(document.activeElement, `ArrowRight from ${el.id} must move focus`).not.toBe(el);
      expect(tabs, `ArrowRight from ${el.id} must land on a rendered chip`).toContain(document.activeElement);
    }
  });

  it('the list dialog gets the map rail, as every other map surface', async () => {
    const { container } = await mountedList();
    expect(container.querySelector('.map-rail')).not.toBeNull();
  });

  // The Style sheet applies to the multi-location map view.
  it('the Style chip opens the boundary line and selection halo controls on the list dialog', async () => {
    await mountedList();
    fireEvent.click(tab('style')!);
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(within(panel).getByRole('group', { name: i18n.t('key.style.boundaryTitle', { ns: 'map' }) })).toBeTruthy());
    expect(within(panel).getByRole('group', { name: i18n.t('key.style.haloTitle', { ns: 'map' }) })).toBeTruthy();
    expect(panel.querySelectorAll('input[type="color"]').length, 'one free colour input per style object').toBe(2);
  });

  it('the Layers sheet keeps a static swatch per row and no colour popover', async () => {
    await mountedList();
    fireEvent.click(tab('layers')!);
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(panel.querySelector('.map-key-sheet--layers')).toBeTruthy());
    expect(panel.querySelectorAll('.map-key-swatch').length, 'positive control: a swatch per parcel and selection row').toBe(2);
    expect(panel.querySelector('button.map-key-swatch')).toBeNull();
    expect(document.querySelector('.map-key-palette')).toBeNull();
  });
});

// The header names the location and its order, and the .mpky selector is only inside the Configuration
// panel. Rendered visibility is the browser lane's job (mapViewTitle.visible.browser.test.tsx); here the
// DOM facts: the header text, and where the selector is (and is not) mounted.
describe('header value and the panel-only .mpky selector', () => {
  async function mountedWith(row: Partial<Post2020Row>) {
    const utils = render(<MapView listId="demo" location={{ ...postLoc, ...row }} isOpen onClose={() => {}} lossYears={[2018]} />);
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    return utils;
  }

  it('the header h2 carries the Location Name and the order number for two rows', async () => {
    const orderWord = i18n.t('table.order', { ns: 'common' });
    // load_order + 1 differs from location_id in both rows: a header rendering the id fails here
    const first = await mountedWith({ name: '243', load_order: 42, location_id: 161 });
    const h2a = document.getElementById('map-view-title')!;
    expect(h2a.textContent).toContain(i18n.t('view.titleNamed', { ns: 'map', name: '243' }));
    expect(h2a.textContent).toContain(orderWord + ' 43');
    expect(h2a.textContent).not.toContain('161');
    first.unmount();
    await mountedWith({ name: '18', load_order: 6, location_id: 90 });
    const h2b = document.getElementById('map-view-title')!;
    expect(h2b.textContent).toContain(i18n.t('view.titleNamed', { ns: 'map', name: '18' }));
    expect(h2b.textContent).toContain(orderWord + ' 7');
    expect(h2b.textContent).not.toContain('90');
    expect(document.querySelectorAll('[data-testid="map-view-order"]').length).toBe(1);
  });

  it('with a saved configuration, no .mpky selector renders on the map surface while the Configuration panel is closed; the panel carries it when open', async () => {
    const { addSavedMapKeyTemplateForTest } = await import('../test/mapConfigurationServer');
    addSavedMapKeyTemplateForTest({
      name: 'mapkey_0005.mpky',
      payload: { kind: MAP_KEY_TEMPLATE_KIND, version: 1, visible: {}, opacity: {}, color: {}, showPixelBoundaries: false } as never,
    });
    const { container } = await mountedWith({ name: '243', load_order: 160 });
    expect(screen.queryByRole('tabpanel'), 'no sheet is open').toBeNull();
    // ABSENCE on the surface: neither the retired strip switch nor the panel selector exists anywhere in the dialog
    expect(container.querySelector('.map-subject-strip-switch')).toBeNull();
    expect(container.querySelector('.map-key-template-list')).toBeNull();
    expect(container.textContent ?? '', 'nothing naming the saved file on the surface').not.toContain('mapkey_0005.mpky');
    // PRESENCE in the panel
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.config', { ns: 'map' }) }));
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(panel.querySelector('.map-key-sheet--config')).toBeTruthy());
    const list = panel.querySelector('.map-key-template-list');
    expect(list, 'the list is inside the Configuration panel').not.toBeNull();
    expect(Array.from(list!.querySelectorAll('.map-key-template-item-name')).map((n) => n.textContent)).toContain('mapkey_0005.mpky');
  });
});

// The Configuration chip names the configuration in use. The Configuration sheet hosts save, load and the
// saved list; the chip's label must also say which configuration is active. This file's wrapper injects
// TEST_META, so the grid store is on at every mount here; this test reads only the chip's label.

