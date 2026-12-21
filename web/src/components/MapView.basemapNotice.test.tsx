// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MapView, openBasemapSheet, expandBasemapMenuIfCollapsed, TILE_A, TILE_B, TILE_A_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc } from './MapView.testSupport';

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

describe('MapView basemap tile-error notice', () => {
  const keyedCapabilities = {
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: false },
      { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, temporal_granularity: null, temporal_values: null },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any;

  it('shows tiles-unavailable notice on keyed-basemap tileerror', async () => {
    setMapLayer('google');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror'));

    await waitFor(() => {
      expect(screen.getByText('Basemap tiles unavailable — check the provider key.')).toBeTruthy();
    });
  });

  it('clears notice on subsequent tileload', async () => {
    setMapLayer('google');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror-coords'));
    await waitFor(() => expect(screen.getByText('Basemap tiles unavailable — check the provider key.')).toBeTruthy());

    fireEvent.click(screen.getByTestId('fire-tileload'));
    await waitFor(() => {
      expect(screen.queryByText('Basemap tiles unavailable — check the provider key.')).toBeNull();
    });
  });

  it('resets notice on provider switch', async () => {
    setMapLayer('google');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror'));
    await waitFor(() => expect(screen.getByText('Basemap tiles unavailable — check the provider key.')).toBeTruthy());

    // the selector lives in the basemap sheet: open it first
    await openBasemapSheet();
    expandBasemapMenuIfCollapsed();
    fireEvent.click(screen.getByRole('button', { name: 'OpenStreetMap' }));

    await waitFor(() => {
      expect(screen.queryByText('Basemap tiles unavailable — check the provider key.')).toBeNull();
    });
  });

  it('does not show key notice for osm tileerror', async () => {
    setMapLayer('osm');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror'));

    expect(screen.queryByText('Basemap tiles unavailable — check the provider key.')).toBeNull();
  });

  it('shows period-aware copy for temporal provider tileerror', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await openBasemapSheet();
    await waitFor(() => expect(screen.getByLabelText('Imagery month, typed as YYYY.MM')).toBeTruthy());
    const entry = screen.getByLabelText('Imagery month, typed as YYYY.MM');
    fireEvent.change(entry, { target: { value: '2020-01' } });
    fireEvent.keyDown(entry, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror'));

    await waitFor(() => {
      expect(screen.getByText('Basemap tiles unavailable — check the provider key or selected period.')).toBeTruthy();
    });
  });

  it('does not probe any provider on tileerror', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);

    await openBasemapSheet();
    await waitFor(() => expect(screen.getByLabelText('Imagery month, typed as YYYY.MM')).toBeTruthy());
    const entry = screen.getByLabelText('Imagery month, typed as YYYY.MM');
    fireEvent.change(entry, { target: { value: '2020-01' } });
    fireEvent.keyDown(entry, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    fireEvent.click(screen.getByTestId('fire-tileerror-coords'));

    await waitFor(() => {
      expect(screen.getByText('Basemap tiles unavailable — check the provider key or selected period.')).toBeTruthy();
    });
    expect(probeTileFailure).not.toHaveBeenCalled();
  });

  it('the imagery picker is not in the dialog header; the Basemap & comparison sheet hosts it beside the expanded provider list', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    // Positive control: the provider is temporal once config lands (its prompt renders), so an absent header picker is not a config race.
    await waitFor(() => expect(container.querySelector('.map-imagery-prompt')).toBeTruthy());
    expect(container.querySelector('.map-header .temporal-basemap-picker'), 'no imagery control in the dialog header').toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
    const panel = await screen.findByRole('tabpanel');
    expect(panel.querySelector('.basemap-selector--expanded'), 'the provider list is expanded in the sheet').toBeTruthy();
    expect(within(panel).queryByRole('button', { name: /Expand basemap menu/i }), 'no disclosure to open inside the sheet').toBeNull();
    expect(within(panel).getByLabelText('Imagery month, typed as YYYY.MM'), 'the imagery picker sits in the same sheet').toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Planet' })).toBeTruthy();
  });

  it('a temporal basemap with no period shows a never-fold prompt; Choose date opens the sheet; the prompt hides while the sheet is open and is gone once a period is set', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    const prompt = await waitFor(() => {
      const el = container.querySelector('.map-imagery-prompt');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(prompt.getAttribute('role')).toBe('status');
    expect(prompt.closest('.sheet-host'), 'never folded into a sheet').toBeNull();
    expect(prompt.textContent).toContain(i18n.t('picker.selectPrompt', { ns: 'map' }));
    fireEvent.click(within(prompt).getByRole('button', { name: i18n.t('picker.chooseDate', { ns: 'map' }) }));
    const panel = await screen.findByRole('tabpanel');
    const entry = within(panel).getByLabelText('Imagery month, typed as YYYY.MM');
    expect(container.querySelector('.map-imagery-prompt'), 'hidden while the sheet is open (its picker prompt is the live region)').toBeNull();
    fireEvent.change(entry, { target: { value: '2020-01' } });
    fireEvent.keyDown(entry, { key: 'Enter' });
    fireEvent.click(screen.getByTestId('sheet-close'));
    await waitFor(() => expect(screen.queryByRole('tabpanel')).toBeNull());
    expect(container.querySelector('.map-imagery-prompt'), 'gone once a period is set').toBeNull();
  });

  it('Choose date puts focus ON the sheet\'s date entry (focus scrolls it into view), not on the provider list', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    const prompt = await waitFor(() => {
      const el = container.querySelector('.map-imagery-prompt');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(within(prompt).getByRole('button', { name: i18n.t('picker.chooseDate', { ns: 'map' }) }));
    const panel = await screen.findByRole('tabpanel');
    const entry = within(panel).getByLabelText('Imagery month, typed as YYYY.MM');
    await waitFor(() => expect(document.activeElement, 'focus lands on the date entry').toBe(entry));
  });

  it('negative control: opening the Basemap & comparison chip directly does NOT move focus into the sheet', async () => {
    setMapLayer('planet');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    await waitFor(() => expect(container.querySelector('.map-imagery-prompt')).toBeTruthy());
    const tab = screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) });
    tab.focus();
    fireEvent.click(tab);
    const panel = await screen.findByRole('tabpanel');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(panel.contains(document.activeElement), 'a chip opens its sheet without stealing focus from the tab').toBe(false);
  });

  it('a non-temporal basemap never shows the prompt (negative control)', async () => {
    setMapLayer('google');
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(keyedCapabilities);
    const { container } = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    expect(container.querySelector('.map-imagery-prompt')).toBeNull();
  });

  it('adds a dedicated basemap-tile-error css rule', () => {
    const css = readFileSync(resolve(__dirname, '../styles/MapView.css'), 'utf8');
    expect(css).toMatch(/\.basemap-tile-error\s*\{/);
  });
});

