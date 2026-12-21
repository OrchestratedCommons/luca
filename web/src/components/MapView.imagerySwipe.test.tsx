// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';
import { MapView, openBasemapSheet, TILE_A, TILE_B, TILE_A_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc } from './MapView.testSupport';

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

describe('imagery dates and the A/B swipe', () => {
  // A basemap has a single date, or two dates for swipe comparison of the basemap across two time periods;
  // there are no date ranges. The swipe divider stays closed until two dates are selected, for those
  // basemaps that support date selection (Planet and Sentinel). The divider is drawn with zero width and a
  // grip at the bottom edge that tracks it; Compare A / B live in the Basemap & comparison sheet, greyed when
  // the provider has no dates.
  const swipeCapabilities = {
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, temporal_granularity: null, temporal_values: null },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any;
  const mt = (key: string) => i18n.t(key, { ns: 'map' });

  async function openSheetOn(layer: Parameters<typeof setMapLayer>[0]) {
    setMapLayer(layer);
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(swipeCapabilities);
    const view = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    await openBasemapSheet();
    const panel = await screen.findByRole('tabpanel');
    return { ...view, panel };
  }

  function typeMonth(scope: HTMLElement, value: string) {
    const entry = within(scope).getByLabelText(mt('picker.entryLabel'));
    fireEvent.change(entry, { target: { value } });
    fireEvent.keyDown(entry, { key: 'Enter' });
  }

  it('a single basemap has ONE date control, labelled Imagery as of, with no Time A/B and no range wording', async () => {
    const { panel } = await openSheetOn('planet');
    expect(mt('picker.label')).toBe('Imagery as of');
    expect(mt('pickerYear.label')).toBe('Imagery as of');
    expect(within(panel).getAllByRole('group', { name: mt('picker.label') })).toHaveLength(1);
    expect(within(panel).queryByRole('group', { name: mt('compare.timeA') })).toBeNull();
    expect(within(panel).queryByRole('group', { name: mt('compare.timeB') })).toBeNull();
    expect(panel.textContent ?? '').not.toMatch(/\brange\b/i);
  });

  it('a date-capable basemap offers Compare A / B; the divider stays CLOSED with no date and with one date', async () => {
    const { panel, container } = await openSheetOn('planet');
    const compare = within(panel).getByRole('button', { name: mt('compare.button') });
    expect((compare as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(compare);
    const groupA = within(panel).getByRole('group', { name: mt('compare.timeA') });
    const groupB = within(panel).getByRole('group', { name: mt('compare.timeB') });
    expect(container.querySelector('.map-swipe-seam'), 'closed with no date').toBeNull();
    typeMonth(groupA, '2023-06');
    // Entry edits the pending pair: the map does not change until Apply, so no imagery layer is drawn yet.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryAllByTestId('tile-layer'), 'a pending Time A draws nothing until Apply').toHaveLength(0);
    expect(container.querySelector('.map-swipe-seam'), 'closed with one date').toBeNull();
    expect(container.querySelector('[data-pane="luc-swipe-b"]'), 'no B imagery with one date').toBeNull();
    expect(groupB).toBeTruthy();
  });

  it('two dates on a date-capable basemap open the divider and mount the B imagery in its own pane', async () => {
    const { panel, container } = await openSheetOn('planet');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06');
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeB') }), '2024-06');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
    expect(screen.getAllByTestId('tile-layer')).toHaveLength(2);
    expect(container.querySelector('[data-pane="luc-swipe-b"] [data-testid="tile-layer"]'), 'B imagery inside the clipped pane').toBeTruthy();
    const grip = container.querySelector('.map-swipe-grip') as HTMLElement;
    expect(grip).toBeTruthy();
    expect(grip.getAttribute('role')).toBe('slider');
    expect(grip.getAttribute('aria-label')).toBe(mt('compare.grip'));
    expect(grip.getAttribute('aria-valuenow')).toBe('50');
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(grip.getAttribute('aria-valuenow')).toBe('55');
    expect(grip.closest('.sheet-host'), 'the grip is map chrome, not sheet content').toBeNull();
  });

  it('negative control: with two dates set, switching to a basemap WITHOUT dates removes the second picker, the divider and the B imagery', async () => {
    const { panel, container } = await openSheetOn('planet');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06');
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeB') }), '2024-06');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
    fireEvent.click(within(panel).getByRole('button', { name: 'Google Maps' }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeNull());
    const after = await screen.findByRole('tabpanel');
    expect(within(after).queryByRole('group', { name: mt('compare.timeB') })).toBeNull();
    expect(container.querySelector('[data-pane="luc-swipe-b"]')).toBeNull();
    expect((within(after).getByRole('button', { name: mt('compare.button') }) as HTMLButtonElement).disabled).toBe(true);
    expect(after.textContent).toContain(mt('compare.unavailable'));
  });
});

describe('the A/B comparison holds on a DAY provider and across a basemap switch', () => {
  // A day provider seeds Time A with today, so the divider must not open on one picked date (Time B) on
  // Sentinel. Switching to a basemap without dates and back must not reopen the divider on the old dates.
  const dayCapabilities = {
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, temporal_granularity: null, temporal_values: null },
      { id: 'cdse', label: 'Sentinel-2', auth: 'key', temporal: true, scope: 'all', configured: true, temporal_granularity: 'day' },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any;
  const mt = (key: string) => i18n.t(key, { ns: 'map' });

  async function openSheetOn(layer: Parameters<typeof setMapLayer>[0]) {
    setMapLayer(layer);
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(dayCapabilities);
    const view = render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />);
    await openBasemapSheet();
    const panel = await screen.findByRole('tabpanel');
    return { ...view, panel };
  }
  function typeMonth(scope: HTMLElement, value: string) {
    const entry = within(scope).getByLabelText(mt('picker.entryLabel'));
    fireEvent.change(entry, { target: { value } });
    fireEvent.keyDown(entry, { key: 'Enter' });
  }
  function pickDay(scope: HTMLElement, value: string) {
    fireEvent.change(within(scope).getByLabelText(mt('picker.asOfLabel')), { target: { value } });
  }

  // The Basemap chip's accessible name carries the imagery date, so it is matched by prefix here: an exact-name
  // query would pass only while no date is picked, which is the opposite of the state this witness needs.
  const byChipPrefix = (key: string) => (name: string) => name.startsWith(mt(key));

  async function openConfigSheetIn(container: HTMLElement) {
    fireEvent.click(await screen.findByRole('tab', { name: byChipPrefix('chips.config') }));
    await waitFor(() => expect(container.querySelector('.map-key-sheet--config')).toBeTruthy());
  }

  it('on a day provider the divider stays CLOSED with only Time B set, and opens on Apply with Time A at its default (today)', async () => {
    const { panel, container } = await openSheetOn('cdse');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    const groupB = within(panel).getByRole('group', { name: mt('compare.timeB') });
    pickDay(groupB, '2024-06-01');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('.map-swipe-seam'), 'a date entered in B must not open the divider').toBeNull();
    expect(container.querySelector('[data-pane="luc-swipe-b"]'), 'no B imagery before Apply').toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam'), 'Apply opens it').toBeTruthy());
    expect(container.querySelector('[data-pane="luc-swipe-b"] [data-testid="tile-layer"]')).toBeTruthy();
  });

  it('month provider: with both Time A and Time B set the divider stays closed until Apply', async () => {
    const { panel, container } = await openSheetOn('planet');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeB') }), '2024-06');
    expect(container.querySelector('.map-swipe-seam')).toBeNull();
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('.map-swipe-seam'), 'both set, not applied').toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
  });

  it('an applied pair on a day provider does not survive a basemap switch; back on it, a new Time B without Apply keeps the divider closed', async () => {
    const { panel, container } = await openSheetOn('cdse');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    pickDay(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06-01');
    pickDay(within(panel).getByRole('group', { name: mt('compare.timeB') }), '2024-06-01');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
    fireEvent.click(within(panel).getByRole('button', { name: 'Google Maps' }));
    await waitFor(() => expect(within(screen.getByRole('tabpanel')).queryByRole('group', { name: mt('compare.timeA') })).toBeNull());
    fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Sentinel-2 (Copernicus Data Space)' }));
    const back = await screen.findByRole('tabpanel');
    await waitFor(() => expect((within(back).getByRole('button', { name: mt('compare.button') }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(back).getByRole('button', { name: mt('compare.button') }));
    pickDay(within(back).getByRole('group', { name: mt('compare.timeB') }), '2024-06-01');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('.map-swipe-seam'), 'the pair applied on an earlier visit is gone; B alone, not applied, keeps it closed').toBeNull();
  });

  // A configuration that keeps the current day basemap and carries non-day imagery must not open the divider on a Time B
  // entered afterwards: only Apply does.
  it('a configuration that keeps the day basemap but carries non-day imagery: Time B entered afterwards still needs Apply', async () => {
    const { panel, container } = await openSheetOn('cdse');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    pickDay(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06-01');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openConfigSheetIn(container);
    const file = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'same-basemap-month',
      savedAt: '2026-09-11T00:00:00.000Z',
      visible: {},
      opacity: {},
      showPixelBoundaries: false,
      basemap: 'cdse',
      imagery: { granularity: 'month', value: '2023-06' },
    };
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    expect(input, 'the configuration sheet offers a template file input').toBeTruthy();
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(file)], 'same.mpky', { type: 'application/json' })] } });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    fireEvent.click(await screen.findByRole('tab', { name: byChipPrefix('chips.basemap') }));
    const back = await screen.findByRole('tabpanel');
    // The configuration kept the basemap, so comparison is still on here: clicking the button again would turn it off and the witness
    // would go red for a missing Time B rather than for the defect. Click only if the load turned it off.
    const compareBack = within(back).getByRole('button', { name: mt('compare.button') }) as HTMLButtonElement;
    if (compareBack.getAttribute('aria-pressed') !== 'true') fireEvent.click(compareBack);
    pickDay(await within(back).findByRole('group', { name: mt('compare.timeB') }), '2024-06-01');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('.map-swipe-seam'),
      'a Time B entered after the load is pending until Apply').toBeNull();
  });

  it('after a switch to a basemap without dates and back, the comparison is OFF and the divider closed until a new Apply', async () => {
    const { panel, container } = await openSheetOn('planet');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.button') }));
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeA') }), '2023-06');
    typeMonth(within(panel).getByRole('group', { name: mt('compare.timeB') }), '2024-06');
    fireEvent.click(within(panel).getByRole('button', { name: mt('compare.apply') }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
    fireEvent.click(within(panel).getByRole('button', { name: 'Google Maps' }));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeNull());
    const mid = await screen.findByRole('tabpanel');
    fireEvent.click(within(mid).getByRole('button', { name: 'Planet' }));
    const back = await screen.findByRole('tabpanel');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('.map-swipe-seam'), 'the old Time B must not reopen the divider').toBeNull();
    expect(within(back).queryByRole('group', { name: mt('compare.timeB') }), 'comparison is off after the switch').toBeNull();
    expect(within(back).getByRole('button', { name: mt('compare.button') }).getAttribute('aria-pressed')).toBe('false');
  });
  describe('Apply commits the pending pair', () => {
    const chipHas = (date: string) => screen.queryByRole('tab', { name: (name) => name.startsWith(mt('chips.basemap')) && name.includes(date) });
    const applyBtn = (scope: HTMLElement) => within(scope).getByRole('button', { name: mt('compare.apply') }) as HTMLButtonElement;
    const compareBtn = (scope: HTMLElement) => within(scope).getByRole('button', { name: mt('compare.button') });
    const group = (scope: HTMLElement, key: string) => within(scope).getByRole('group', { name: mt(key) });
    async function applied(panel: HTMLElement, container: HTMLElement) {
      fireEvent.click(compareBtn(panel));
      pickDay(group(panel, 'compare.timeA'), '2023-06-01');
      pickDay(group(panel, 'compare.timeB'), '2024-06-01');
      fireEvent.click(applyBtn(panel));
      await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
    }

    it('(c) editing Time B after Apply keeps the applied B until Apply is pressed again', async () => {
      const { panel, container } = await openSheetOn('cdse');
      await applied(panel, container);
      expect(chipHas('2024-06-01')).toBeTruthy();
      expect(applyBtn(panel).disabled, 'nothing new to apply').toBe(true);
      pickDay(group(panel, 'compare.timeB'), '2024-07-01');
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(chipHas('2024-06-01'), 'the map keeps the applied B').toBeTruthy();
      expect(chipHas('2024-07-01')).toBeNull();
      expect(applyBtn(panel).disabled).toBe(false);
      fireEvent.click(applyBtn(panel));
      await waitFor(() => expect(chipHas('2024-07-01')).toBeTruthy());
    });

    it('(d) a loaded configuration carrying imageryB reopens the comparison already applied, without Apply', async () => {
      const { panel, container } = await openSheetOn('cdse');
      await openConfigSheetIn(container);
      const file = {
        kind: MAP_KEY_TEMPLATE_KIND, version: 1, name: 'pair', savedAt: '2026-09-11T00:00:00.000Z',
        visible: {}, opacity: {}, showPixelBoundaries: false, basemap: 'cdse',
        imagery: { granularity: 'day', value: '2023-06-01' }, imageryB: { granularity: 'day', value: '2024-06-01' },
      };
      const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
      fireEvent.change(input, { target: { files: [new File([JSON.stringify(file)], 'pair.mpky', { type: 'application/json' })] } });
      await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeTruthy());
      expect(chipHas('2023-06-01')).toBeTruthy();
      expect(panel).toBeTruthy();
    });

    it('(e) after a basemap switch and back the divider is closed and Apply stays disabled until a new Time B', async () => {
      const { panel, container } = await openSheetOn('cdse');
      await applied(panel, container);
      fireEvent.click(within(panel).getByRole('button', { name: 'Google Maps' }));
      await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeNull());
      fireEvent.click(within(await screen.findByRole('tabpanel')).getByRole('button', { name: 'Sentinel-2 (Copernicus Data Space)' }));
      const back = await screen.findByRole('tabpanel');
      await waitFor(() => expect((compareBtn(back) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(compareBtn(back));
      expect(applyBtn(back).disabled, 'no B yet').toBe(true);
      pickDay(group(back, 'compare.timeB'), '2024-06-01');
      expect(applyBtn(back).disabled).toBe(false);
      expect(container.querySelector('.map-swipe-seam')).toBeNull();
    });

    it('(f) with Compare off, the single date updates the map at once', async () => {
      const { panel } = await openSheetOn('cdse');
      expect(within(panel).queryByRole('button', { name: mt('compare.apply') })).toBeNull();
      pickDay(panel, '2023-06-01');
      await waitFor(() => expect(chipHas('2023-06-01')).toBeTruthy());
    });

    it('(g) before Apply, editing Time A leaves the base A imagery unchanged', async () => {
      const { panel } = await openSheetOn('cdse');
      fireEvent.click(compareBtn(panel));
      const before = screen.getAllByRole('tab', { name: (n) => n.startsWith(mt('chips.basemap')) })[0].getAttribute('aria-label');
      pickDay(group(panel, 'compare.timeA'), '2023-06-01');
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(chipHas('2023-06-01'), 'the applied A is still today').toBeNull();
      expect(screen.getAllByRole('tab', { name: (n) => n.startsWith(mt('chips.basemap')) })[0].getAttribute('aria-label')).toBe(before);
      expect(within(panel).getByText(mt('compare.applyHint'))).toBeTruthy();
    });

    it('(h) Compare off then on after an applied pair: closed until Apply', async () => {
      const { panel, container } = await openSheetOn('cdse');
      await applied(panel, container);
      fireEvent.click(compareBtn(panel));
      await waitFor(() => expect(container.querySelector('.map-swipe-seam')).toBeNull());
      fireEvent.click(compareBtn(panel));
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(container.querySelector('.map-swipe-seam'), 'B was forgotten').toBeNull();
      expect(applyBtn(panel).disabled).toBe(true);
    });
  });
});

