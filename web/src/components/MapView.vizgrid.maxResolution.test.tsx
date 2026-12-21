// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import MapView from './MapView';
import { setMapLayer } from '../lib/prefs';
import { ApiError } from '../api/client';
import { resetCellDetailModeForTests, setCellDetailMode } from '../lib/cellDetailMode';
import { getHealth, getLocationDetail, getLocationPreflight, getPolygonsOverlay, getVizCells, postVizEnsure } from '../api/endpoints';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, GEOMETRY, baseMeta, META_ON, lastMapLayersProps, renderMap, requestedFactors, cellsFactors, settleZoom, servedAtRequested, chipLabelFor, SUB_PIXEL_REASON, ENVELOPE_REASON } from './MapView.vizgrid.testSupport';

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

describe('the Datasets chip', () => {
  it('the chip is offered where the grid draws, sits in the TL zone right after Configuration, and its strings exist in all five locales', async () => {
    // The strings: a missing catalog entry is a failure here rather than a silent key echoed into the DOM.
    for (const lng of ['en', 'es', 'fr', 'id', 'pt']) {
      for (const key of ['chips.datasets', 'vizgrid.datasets.line', 'vizgrid.datasets.noDate']) {
        expect(i18n.exists(key, { ns: 'map', lng }), `${lng} is missing ${key}`).toBe(true);
      }
    }

    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    // (b) The TL zone reads layers -> time -> datasets -> clear, and all four are real tabs: the four
    // working controls sit in the top-left zone.
    const tl = document.querySelector('.map-chip-zone--tl') as HTMLElement;
    expect(tl, 'the TL chip zone must render or the order below proves nothing').toBeTruthy();
    const ids = Array.from(tl.querySelectorAll('[role="tab"]'))
      .map((el) => (el.getAttribute('id') ?? '').split('-chiptab-')[1] ?? '');
    expect(ids).toEqual(['layers', 'time', 'datasets', 'clear']);

    const chip = screen.getByRole('tab', { name: i18n.t('chips.datasets', { ns: 'map' }) });
    // (c) A glyph, and the accessible name is the localized chip name.
    expect(chip.querySelector('svg.map-chip-icon'), 'the chip carries a glyph').toBeTruthy();
    expect(chip.getAttribute('aria-label')).toBe(i18n.t('chips.datasets', { ns: 'map' }));

    // (d) The retired line is gone from the map surface.
    expect(screen.queryByText(/^Data:/)).toBeNull();
  });

  it('the chip is offered on the location surface and never on the List map', async () => {
    for (const meta of [null, META_ON]) {
      vi.clearAllMocks();
      mapLayersProps.length = 0;
      vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
      vi.mocked(getLocationPreflight).mockResolvedValue({
        est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
      } as any);
      vi.mocked(getLocationDetail).mockResolvedValue({ location_id: 7, geometry_geojson: GEOMETRY } as any);
      const view = renderMap(meta);
      // The grid store is the only map path, so the Datasets chip is offered wherever the grid draws (the sheet
      // lists the served versions; it is empty when none are unrecorded).
      await waitFor(() => expect(screen.getByRole('tab', { name: i18n.t('chips.config', { ns: 'map' }) })).toBeTruthy());
      expect(screen.getByRole('tab', { name: i18n.t('chips.datasets', { ns: 'map' }) })).toBeTruthy();
      view.unmount();
    }

    // The List (overlay) surface never draws the global grid, so it never offers the chip.
    vi.clearAllMocks();
    vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
    const box = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
      [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [{
        location_id: 1, load_order: 1, name: 'A', status: 'ok', centroid_lat: null, centroid_lon: null,
        total_area_ha: 0, geometry_geojson: { type: 'Polygon', coordinates: [box(0, 0, 10, 10)] } as any,
      }],
    } as any);
    const view = render(
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: i18n.t('chips.config', { ns: 'map' }) })).toBeTruthy());
    expect(screen.queryByRole('tab', { name: i18n.t('chips.datasets', { ns: 'map' }) })).toBeNull();
    view.unmount();
  });
});

describe('Max asks Auto’s own tier answer wherever native cannot be drawn', () => {
  // Zoom 14 Max asks 1: a screen pixel is a physical device pixel, and at DPR 1 the z14 1x cell (1.17 CSS px)
  // is a screen pixel wide. (An earlier rule had Max ask 8 there because the 1x cell was under the 2 CSS px
  // draw floor.) The case asserts the current rule, and the native block below asserts it end to end (ask,
  // draw, label).
  it('at zoom 15 Max asks for 1, at zoom 14 for 1, and zooming out to 13 asks for 8', async () => {
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(15);
    await waitFor(() => expect(requestedFactors()).toContain(1));
    // The 1x cell at zoom 15 is 2.33 CSS px: above one device pixel, so MAX asks for it.
    expect(requestedFactors()[requestedFactors().length - 1]).toBe(1);

    // At zoom 14 the 1x cell is 1.17 CSS px = 1.17 device px at DPR 1, so MAX still asks native.
    await settleZoom(14);
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(1));

    // And at 13 the 1x cell is 0.58 device px, under one screen pixel, so MAX takes Auto's own tier answer
    // there, 8 (held by the hysteresis from the z14/z15 answer), rather than a second, forced size.
    await settleZoom(13);
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(8));
    expect(cellsFactors()).toContain(8);
  });

  it('with Auto the requests are today\'s: zoom 15 asks for 8', async () => {
    setCellDetailMode('auto');
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(15);
    await waitFor(() => expect(requestedFactors().length).toBeGreaterThan(1));
    // Auto's rule is the 4 px switch, not the 2 px floor: the 1x cell (2.33 px) is drawable but under the
    // switch, so Auto holds 8. Auto's rule does not change.
    expect(requestedFactors()[requestedFactors().length - 1]).toBe(8);
    expect(requestedFactors()).not.toContain(1);
  });
});

describe('the chip names what was served, and a refusal falls back honestly', () => {
  // A substituted answer to a request for 1 is a merged view, so the label may not claim Max resolution:
  // it reads Auto resolution, 8x and carries the envelope reason. The z15 substituted case has the same scene
  // and served factor, so no stale z15 "Max" expectation survives beside the z14 case in the native block.
  it('a substituted response serving 8 to a request for 1 reads "Auto resolution, 8x"', async () => {
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) =>
      syntheticResponse({
        state: q.factor === 1 ? 'substituted' : 'served',
        requested_factor: q.factor,
        served_factor: q.factor === 1 ? 8 : q.factor,
        job_state: 'ready',
        layers: [
          syntheticLayer({
            id: 'tcl',
            chunks: [syntheticChunkAt(q.factor === 1 ? 8 : q.factor, 1, 1, 1, 1, [wireWord(5, 40)])],
          }),
        ],
      })) as never);

    await settleZoom(15);
    await waitFor(() => expect(requestedFactors()).toContain(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));

    // The chip's one composed name states the served factor and the resolution it is: merged cells are Auto.
    const expectedLabel = i18n.t('chips.withDetail', {
      ns: 'map',
      name: i18n.t('chips.cellDetail', { ns: 'map' }),
      detail: i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: 8 }),
    });
    await waitFor(() => expect(screen.getByLabelText(expectedLabel)).toBeTruthy());
    expect(document.querySelector('.map-chip-value[data-value="8x"]')).toBeTruthy();
    // The substituted fact is disclosed too (no metrics or exports claim more than was computed), never only in
    // the chip. Scoped to MapView's own disclosure element (MapLayers also shows the notice for a substituted
    // response in the BL downsampled lane, so the bare sentence has two homes on this surface and this assertion
    // names the one it is about).
    expect(await screen.findByText(i18n.t('surface.substituted', { ns: 'map', ratio: '8' }), { selector: '[data-vizgrid-substituted]' })).toBeTruthy();
  });

  it('a too-large refusal at 1 asks again at 8 and draws the map — never an empty or "nothing positive" state', async () => {
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) => {
      if (q.factor === 1) throw new ApiError(400, 'the bbox meets more than 16 store chunks at factor 1');
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [
          syntheticLayer({
            id: 'tcl',
            chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])],
          }),
        ],
      });
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(15);
    // The refused request happened, and the fallback asked again at 8 (Auto's own factor at this zoom).
    await waitFor(() => expect(cellsFactors()).toContain(1));
    await waitFor(() => expect(requestedFactors()).toContain(8));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));

    // The chip names what was served.
    expect(document.querySelector('.map-chip-value[data-value="8x"]')).toBeTruthy();
    // A refusal is never shown as the empty / nothing-positive state, and never as a load failure.
    expect(screen.queryByText(i18n.t('vizgrid.emptyCalculated', { ns: 'map' }))).toBeNull();
    expect(screen.queryByText(i18n.t('vizgrid.loadFailed', { ns: 'map' }))).toBeNull();
    // The served cells are drawn: at a coarse factor with density ON a positive cell is a glyph square, not a
    // filled cell; either way the map is not empty.
    expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1);
    expect(document.querySelectorAll('.map-vizgrid-glyph, .map-vizgrid-cell').length).toBeGreaterThan(0);
  });

  it('a refusal at every allowed factor stops at Auto\'s choice and shows the existing failed state', async () => {
    vi.mocked(getVizCells).mockImplementation((async () => {
      throw new ApiError(400, 'the bbox meets more than 16 store chunks at this factor');
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(15);
    await waitFor(() => expect(screen.getByText(i18n.t('vizgrid.loadFailed', { ns: 'map' }))).toBeTruthy());

    // The ladder at zoom 15 is [1, 8]: the fallback stops at Auto's choice and never asks coarser than it
    // (16 and 64 are enabled and would have been reachable if the bound were absent).
    const factors = cellsFactors();
    expect(factors).toContain(1);
    expect(factors).toContain(8);
    // The bound is Auto's choice at the settled zoom, which is why it is read from the zoom-15 request onward:
    // Auto's answer at the mount's zoom 12 is 16 (the 8x cell is 2.33 px, under the 4 px switch), so the mount's
    // own ladder legitimately reaches 16. At zoom 15 Auto's choice is 8, and the ladder must stop there.
    const fromOne = factors.slice(factors.indexOf(1));
    expect(fromOne).not.toContain(16);
    expect(fromOne).not.toContain(64);
    // 64 is never Auto's answer at either zoom, so it is never asked at all.
    expect(factors).not.toContain(64);
    // And the terminal state is the failure, not the empty / nothing-positive caption.
    expect(screen.queryByText(i18n.t('vizgrid.emptyCalculated', { ns: 'map' }))).toBeNull();
  });
});

describe('Max resolution draws native exactly where one native cell is one screen pixel', () => {
  it('at DPR 1 zooms 14 and 15 ask for and draw factor 1 and read "Max resolution, 1x"', async () => {
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    for (const zoom of [14, 15]) {
      await settleZoom(zoom);
      await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(1));
      await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(1));
      // The ask reaches the wire (ensure and cells), not just the label.
      expect(cellsFactors()).toContain(1);
      // And the control claims Max resolution with the served factor.
      await waitFor(() => expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 })))).toBeTruthy());
      // A native view shows no reason statement: nothing is forced.
      expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
      expect(screen.queryByText(ENVELOPE_REASON())).toBeNull();
      expect(document.querySelector('.cell-detail-chip--unavailable')).toBeNull();
    }
  });

  it('at DPR 2 zoom 13 asks for and draws factor 1 and reads "Max resolution, 1x"', async () => {
    dprState.value = 2;
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    // 1.17 device px at DPR 2: the same zoom that is forced Auto at DPR 1 is native here, which is the whole
    // point of reading a device pixel rather than a CSS one.
    await settleZoom(13);
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(1));
    await waitFor(() => expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 })))).toBeTruthy());
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
  });

  it('a ladder whose finest factor is not 1 treats its finest factor as NATIVE (regression guard)', async () => {
    // Nothing in the client knows the literal 1: `nativeFactorOf` reads the served ladder, so a deployment
    // starting at 8 has native 8 and Max resolution reads 8x with no reason statement.
    const meta8 = baseMeta({ tier_factors: [8, 16, 64], draw_floor_css_px: 2 });
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(meta8);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(8));
    expect(requestedFactors()).not.toContain(1);
    await waitFor(() => expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 8 })))).toBeTruthy());
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
    expect(screen.queryByText(ENVELOPE_REASON())).toBeNull();
  });
});
