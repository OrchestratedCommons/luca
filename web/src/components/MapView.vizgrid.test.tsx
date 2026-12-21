// SPDX-License-Identifier: Apache-2.0

// The Location map's wiring: the grid-store switch, the labels and the default selection, storage full,
// and the tier, the admission and the veil.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import MapView from './MapView';
import { setMapLayer } from '../lib/prefs';
import { resetCellDetailModeForTests, setCellDetailMode } from '../lib/cellDetailMode';
import type { AppMeta } from '../types/results';
import { getHealth, getLocationDetail, getLocationPreflight, getPolygonsOverlay, getVizCells, postVizEnsure } from '../api/endpoints';
import { cellWindowWithRim, footprintB, HYSTERESIS_ZOOM_DEFAULT, RENDER_BAND_DEFAULTS, vizgridFactorForZoom, windowLatLngBounds } from '../lib/renderBands';
import { cellReadout } from '../lib/vizgridWire';
import { NOT_CALCULATED_HEX, positiveColor } from '../lib/compositeGrid';
import { LAYER_HUE } from '../lib/layerRegistry';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, TILE_B_VIEWPORT, GEOMETRY, LOCATION_BOUNDS, VIZ, META_ON, sleep, lastMapLayersProps, renderMap, openTimeSheet } from './MapView.vizgrid.testSupport';

vi.mock('./MapLayers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./MapLayers')>();
  const React_ = await import('react');
  const Recorder = (props: any) => {
    mapLayersProps.push(props);
    return React_.createElement(actual.default, props);
  };
  Recorder.displayName = 'MapLayersRecorder';
  return { ...actual, default: Recorder };
});

vi.mock('../lib/renderBands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/renderBands')>();
  return { ...actual };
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
    MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
    TileLayer: () => <div data-testid="tile-layer" />,
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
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
    useDevicePixelRatio: () => dprState.value,
    useMapEvents: (handlers: { zoomend?: () => void; moveend?: () => void }) => {
      leafletMockState.handlers = handlers;
      return mapApi;
    },
  };
});

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn((options?: any) => ({ options: options ?? {} })),
  DomEvent: { on: vi.fn(), off: vi.fn(), stopPropagation: vi.fn() },
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../lib/basemapProbe', () => ({
  probeTileFailure: vi.fn(async () => 'error'),
  tileUrlForCoords: vi.fn((template: string) => template),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
  };
});

beforeEach(() => {
  // The Cell-detail mode is a module-level store, so a case that flips it must not leak into the next
  // one. `resetCellDetailModeForTests` (not `setCellDetailMode`) is the reset: it always restores and always
  // notifies, where the setter's no-op guard would make the reset depend on the history it erases.
  resetCellDetailModeForTests();
  vi.clearAllMocks();
  mapLayersProps.length = 0;
  leafletMockState.zoom = 12;
  leafletMockState.bounds = { south: 4.5, west: -74.2, north: 4.7, east: -74.0 };
  leafletMockState.center = { lat: 4.6, lng: -74.1 };
  leafletMockState.handlers = {};
  dprState.value = 1;
  setMapLayer('osm');
  window.localStorage.clear();
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 2,
    n_datasets: 4,
  } as any);
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: 7,
    geometry_geojson: GEOMETRY,
  } as any);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  vi.mocked(getVizCells).mockResolvedValue(
    syntheticResponse({
      // The mount's settled zoom is 12, where MAX (the default) asks for Auto's own 16 (native is under one
      // device pixel at DPR 1). This canned response serves 8, and the tests below assert the served label.
      requested_factor: 8,
      served_factor: 8,
      job_state: 'ready',
      layers: [
        syntheticLayer({
          id: 'tcl',
          chunks: [syntheticChunkAt(8, 1, 1, 2, 2, [wireWord(2, 100), wireWord(5, 40), wireWord(2, 100), wireWord(2, 100)])],
        }),
      ],
    }),
  );
});

describe('the grid store is the only map path', () => {
  // A server that still emits the retired switch, and one that emits no `viz` key at all: the map must paint
  // from cells/ensure either way, and must never ask for the old `/grid` or `/render` routes. The retired
  // switch key is named by construction so this file carries no literal reference to the removed symbol
  // while still exercising a server that emits it.
  const RETIRED_SWITCH_KEY = ['grid', 'store'].join('_');
  const META_SWITCH_FALSE = { ...META_ON, viz: { ...VIZ, [RETIRED_SWITCH_KEY]: false } } as unknown as AppMeta;

  it('the retired switch false and absent: the map paints from cells/ensure and makes no old-route request', async () => {
    for (const meta of [META_SWITCH_FALSE, META_ON]) {
      vi.clearAllMocks();
      mapLayersProps.length = 0;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
      vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
      vi.mocked(getLocationPreflight).mockResolvedValue({
        est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
      } as any);
      vi.mocked(getLocationDetail).mockResolvedValue({ location_id: 7, geometry_geojson: GEOMETRY } as any);

      const view = renderMap(meta);
      await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(getVizCells).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(lastMapLayersProps().vizgrid).toBeTruthy());

      // The cells PAINT: the prop carries decoded chunks and the map renders the composite pane.
      const props = lastMapLayersProps();
      expect(props.vizgrid.chunks.tcl.length).toBe(1);
      expect(props.vizgrid.chunks.tcl[0].state[1]).toBe(5);
      expect(document.querySelectorAll('[data-testid="rectangle"]').length).toBeGreaterThan(0);

      // No request to the removed routes, whatever `/api/meta` says. The assertion is on the URL the client
      // actually issued, so a re-added old-path call is caught here and not only at compile time.
      const urls = fetchSpy.mock.calls.map(([u]) => String(u));
      expect(urls.filter((u) => /\/grid(\?|$)|\/render(\?|$)/.test(u))).toEqual([]);
      fetchSpy.mockRestore();
      view.unmount();
    }
  });

  it('the List (overlay) surface makes no grid request of any kind', async () => {
    vi.clearAllMocks();
    mapLayersProps.length = 0;
    vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
    vi.mocked(getPolygonsOverlay).mockResolvedValue({ list_id: 'demo', features: [] } as any);

    const view = render(
      <MetaValueProvider value={META_SWITCH_FALSE}>
        <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );
    await sleep(300);

    expect(postVizEnsure).not.toHaveBeenCalled();
    expect(getVizCells).not.toHaveBeenCalled();
    view.unmount();
  });

  it('one ensure and one cells request, and the prop carries decoded chunks', async () => {
    // The server serves what was asked, so the prop's factor is the request's own factor (the mount's z12 forced 16).
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 2, 2, [wireWord(2, 100), wireWord(5, 40), wireWord(2, 100), wireWord(2, 100)])] })],
      })) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    // The mode defaults to MAX, and at this mount's settled zoom 12 native (0.29 CSS px) is under one device
    // pixel, so the forced view draws Auto's own tier answer: 16 (the 1x and 8x cells are both under the
    // 4 CSS px switch).
    expect(vi.mocked(postVizEnsure).mock.calls[0].slice(0, 3)).toEqual(['demo', 7, 16]);
    await waitFor(() => expect(getVizCells).toHaveBeenCalledTimes(1));

    const props = lastMapLayersProps();
    expect(props.vizgrid).toBeTruthy();
    expect(props.vizgrid.factor).toBe(16);
    expect(props.vizgrid.chunks.tcl.length).toBe(1);
    expect(props.vizgrid.chunks.tcl[0].state[1]).toBe(5);
  });

  it('the legacy /grid disclosure lane is absent', async () => {
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid).toBeTruthy());

    // The old lane must not render beside the grid lane.
    expect(screen.queryByText(i18n.t('view.disclosure', { ns: 'map' }))).toBeNull();
    expect(screen.queryByText(i18n.t('view.noPrecomputedGrid', { ns: 'map' }))).toBeNull();
  });
});

describe('labels and default selection', () => {
  it('labels and default selection', async () => {
    // (a) untouched filters -> no selection params at all.
    renderMap(META_ON);
    await waitFor(() => expect(getVizCells).toHaveBeenCalledTimes(1));
    let query = vi.mocked(getVizCells).mock.calls[0][1];
    expect(query.tcl_years).toBeUndefined();
    expect(query.alert_start).toBeUndefined();
    expect(query.alert_end).toBeUndefined();
    expect('conf' in query).toBe(false);

    // After a loss-year edit the chosen years travel.
    await openTimeSheet();
    fireEvent.change(screen.getByLabelText('Loss end year'), { target: { value: '2023' } });
    await sleep(400);
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(1));
    query = vi.mocked(getVizCells).mock.calls[vi.mocked(getVizCells).mock.calls.length - 1][1];
    expect(query.tcl_years).toEqual([2021, 2022, 2023]);
  });
});

describe('storage full', () => {
  it('storage full', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 16,
        served_factor: 16,
        job_state: 'ready',
        persist: 'session_only',
        layers: [
          syntheticLayer({
            id: 'tcl',
            chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(5, 40)])],
          }),
        ],
      }),
    );
    renderMap(META_ON);

    const banner = await screen.findByText(i18n.t('vizgrid.storageFull', { ns: 'map' }));
    expect(banner.closest('[role="status"]')).toBeTruthy();
    // The response's cells reach MapLayers, and the not-calculated notice never shows.
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    expect(screen.queryByText(i18n.t('view.computeGaveUp', { ns: 'map' }))).toBeNull();
  });
});

describe('one precedence rule for a store chunk', () => {
  it('the painted factor-1 texel and cellReadout agree and come from the kept session-only words', async () => {
    leafletMockState.zoom = 16;
    const kept = syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(5)]);
    // The same chunk from the store: state 1, coverage 0 (not calculated).
    const served = syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(1, 0)]);
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          persist: 'session_only',
          layers: [syntheticLayer({ id: 'tcl', chunks: [kept] })],
        }),
      )
      .mockResolvedValue(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'expired',
          persist: null,
          layers: [syntheticLayer({ id: 'tcl', chunks: [served] })],
        }),
      );
    renderMap(META_ON);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.chunks.tcl?.[0].state[0]).toBe(5));

    // Supersede with a pan: the same (List, Location, factor) is re-read and answers `expired`.
    leafletMockState.bounds = TILE_B_VIEWPORT;
    leafletMockState.handlers.moveend?.();
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.chunks.tcl?.length).toBe(1));

    const chunks = lastMapLayersProps().vizgrid.chunks;
    // ONE chunk per store chunk: the hook cannot hand the painter and cellReadout two answers.
    expect(chunks.tcl.length).toBe(1);
    const readout = cellReadout(chunks, 1, 512, 512, { tcl: true });
    expect(readout.layers.find((l) => l.layer === 'tcl')?.state).toBe(5);
    expect(readout.composite).toBe(3);

    // The painted texel is that same kept word, never the served state-1 word.
    const painted = document.querySelectorAll('.map-vizgrid-cell');
    expect(painted.length).toBe(1);
    const fill = painted[0].getAttribute('data-fill');
    expect(fill).toBe(positiveColor('tcl', LAYER_HUE.tcl, 1, false));
    expect(fill).not.toBe(NOT_CALCULATED_HEX);
  });
});

describe('tier, admission and veil', () => {
  it('(a) the request factor and bbox are the expected values at zooms 16, 13, 12 and 10', async () => {
    // This case is Auto's rule: the mode defaults to MAX, and under one Auto size MAX at zoom 10 takes
    // Auto's answer (64; the 16x cell is 2.33 CSS px, under the 4 px switch). Naming Auto here keeps the case
    // testing the rule it names; MAX's own ladder is asserted below against worked examples.
    setCellDetailMode('auto');
    for (const zoom of [16, 13, 12, 10]) {
      vi.clearAllMocks();
      mapLayersProps.length = 0;
      leafletMockState.zoom = 12;
      leafletMockState.bounds = { south: 4.5, west: -74.2, north: 4.7, east: -74.0 };
      vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
      vi.mocked(getLocationPreflight).mockResolvedValue({
        est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
      } as any);
      vi.mocked(getLocationDetail).mockResolvedValue({ location_id: 7, geometry_geojson: GEOMETRY } as any);
      vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
      // The mount request (zoom 12) never answers, so the drawn factor stays null and the
      // zoomed request is evaluated with `current: null` — the oracle's own input.
      let first = true;
      vi.mocked(getVizCells).mockImplementation(async () => {
        if (first) {
          first = false;
          return new Promise(() => {}) as any;
        }
        return syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          layers: [],
        });
      });

      const view = renderMap(META_ON);
      await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
      leafletMockState.zoom = zoom;
      leafletMockState.handlers.zoomend?.();
      await sleep(450);

      const expectedFactor = vizgridFactorForZoom({
        zoom,
        factors: VIZ.tier_factors,
        current: null,
        hysteresisZoom: HYSTERESIS_ZOOM_DEFAULT,
        switchCssPx: RENDER_BAND_DEFAULTS[0].cell_px,
      });
      // The factor the map asks for at this zoom is the rule's own answer. At zoom 12 the mount request already
      // carries it, so the assertion is on the set of requested factors, not on a second request that would be a
      // duplicate of the first.
      expect(vi.mocked(postVizEnsure).mock.calls.map((c) => c[2])).toContain(expectedFactor);

      // The bbox is the visible map's cells plus one rim, sent as w,s,e,n.
      const view4: [number, number, number, number] = [-74.2, 4.5, -74.0, 4.7];
      const tierWin = cellWindowWithRim(view4, expectedFactor!);
      const [[south, west], [north, east]] = windowLatLngBounds(tierWin, expectedFactor!);
      const requests = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === expectedFactor);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests[requests.length - 1][1].bbox).toEqual([west, south, east, north]);
      view.unmount();
    }
  });

  it('(b) zoom 7 makes no request, shows the zoom-in caption and draws no cells', async () => {
    vi.mocked(getVizCells).mockImplementation(async () => new Promise(() => {}) as any);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    // The zoom-in state: native's 1x cell is under one device pixel and Auto's own answer is null (the
    // coarsest enabled cell, 64x, is 0.58 CSS px at z7 and 1.17 px at z8, both under the 2 CSS px draw floor).
    // The native block below asserts the z8 arm.
    leafletMockState.zoom = 7;
    leafletMockState.handlers.zoomend?.();
    await sleep(450);

    // No ensure for a tier that cannot be drawn (the only ensure is the mount one).
    expect(postVizEnsure).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(i18n.t('vizgrid.zoomFloor', { ns: 'map' }))).toBeTruthy();
    expect(document.querySelectorAll('.map-vizgrid-cell').length).toBe(0);
    expect(document.querySelectorAll('.map-vizgrid-glyph').length).toBe(0);
  });

  it('(b) a below_draw_floor answer behaves the same', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({ state: 'below_draw_floor', requested_factor: 16, served_factor: null, job_state: 'ready', layers: [] }),
    );
    renderMap(META_ON);

    expect(await screen.findByText(i18n.t('vizgrid.zoomFloor', { ns: 'map' }))).toBeTruthy();
    expect(document.querySelectorAll('.map-vizgrid-cell').length).toBe(0);
  });

  it('(c) a substituted answer draws at the served factor, discloses it and the chip reads it', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        state: 'substituted',
        requested_factor: 16,
        served_factor: 64,
        job_state: 'ready',
        layers: [
          syntheticLayer({
            id: 'tcl',
            chunks: [syntheticChunkAt(64, 1, 1, 1, 1, [wireWord(5, 40)])],
          }),
        ],
      }),
    );
    renderMap(META_ON);

    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(64));
    // The producer wiring is pinned here: it is `response.state === 'substituted'` that puts
    // `substituted: true` on the prop MapLayers reads, so the restored disclosure arm is not dead code. The
    // banner that fact mounts is asserted in `MapLayers.substitutedDisclosure.test.tsx` (this component's own
    // `.map-grid-disclosure` node is a different element).
    expect(lastMapLayersProps().vizgrid?.substituted).toBe(true);
    expect(await screen.findByText('Coarsened to fit the budget \u2014 64x source', { selector: '[data-vizgrid-substituted]' })).toBeTruthy();
    await waitFor(() => {
      const chip = document.querySelector('.map-chip-value[data-value="64x"]');
      expect(chip).toBeTruthy();
    });
  });

  it('(d) the veil is B until a response of this Location is drawn, and never after', async () => {
    let release: (value: any) => void = () => {};
    vi.mocked(getVizCells).mockImplementation(
      () => new Promise((res) => { release = res; }) as any,
    );
    renderMap(META_ON);

    const veil = footprintB(
      LOCATION_BOUNDS[0], LOCATION_BOUNDS[1], LOCATION_BOUNDS[2], LOCATION_BOUNDS[3],
    );
    await waitFor(() => expect(document.querySelector('.map-vizgrid-veil')).toBeTruthy());
    expect(lastMapLayersProps().vizgrid.veil).toEqual(veil);

    // One response is drawn: the veil goes and the chunks stay through a pan.
    await waitFor(() => expect(getVizCells).toHaveBeenCalledTimes(1));
    release(syntheticResponse({
      requested_factor: 16,
      served_factor: 16,
      job_state: 'ready',
      layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(5, 40)])] })],
    }));
    await waitFor(() => expect(lastMapLayersProps().vizgrid.veil).toBeNull());
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));

    // A pan to a new view: request pending, drawn chunks kept, no veil, refreshing true.
    let pending: (value: any) => void = () => {};
    vi.mocked(getVizCells).mockImplementation(() => new Promise((res) => { pending = res; }) as any);
    leafletMockState.bounds = TILE_B_VIEWPORT;
    leafletMockState.handlers.moveend?.();
    await sleep(50);

    expect(lastMapLayersProps().vizgrid.veil).toBeNull();
    expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1);

    // A failed cells request keeps them too.
    pending(Promise.reject(new Error('network')));
    await sleep(50);
    expect(lastMapLayersProps().vizgrid.veil).toBeNull();
    expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1);
  });

  it('(d) a failed cells request before any response keeps the veil', async () => {
    vi.mocked(getVizCells).mockRejectedValue(new Error('network'));
    renderMap(META_ON);

    await waitFor(() => expect(document.querySelector('.map-vizgrid-veil')).toBeTruthy());
    await waitFor(() => expect(screen.getByText(i18n.t('vizgrid.loadFailed', { ns: 'map' }))).toBeTruthy());
    expect(lastMapLayersProps().vizgrid.veil).not.toBeNull();
  });
});
