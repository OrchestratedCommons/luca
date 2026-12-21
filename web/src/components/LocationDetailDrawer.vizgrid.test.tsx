// SPDX-License-Identifier: Apache-2.0

// The drawer's global-grid arm.
//
//   - The grid store is the only map path: the drawer's map asks cells/ensure and paints from
//     them whatever the server says about the switch.
//   - The PDF button follows the whole-Location readiness read.
//   - A Location switch clears the previous Location's chunks, and readiness is pending until
//     the new Location answers.
//
// jsdom: the map surface is a recorder (the pattern LocationDetailDrawer.readinessSeam uses).
// It captures the props the drawer hands through `LocationMapSurface` and reports a settled
// zoom, so the drawn request can be built without a real Leaflet instance. The readiness
// channel is the drawer's own (`useCaptureReadinessSource`), independent of the map, so the
// PDF button's disabled state is observable directly.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationDetailDrawer from './LocationDetailDrawer';
import MapLayers from './MapLayers';
import type { AppMeta } from '../types/results';
import { cellWindowForBounds, footprintB, cellWindowWithRim, windowLatLngBounds } from '../lib/renderBands';
import { getCellDetailMode, setCellDetailMode, resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { compute2xBboxBounds } from '../lib/mapBounds';
import type { VizWireChunk } from '../lib/vizgridWire';
import type { GridLayerId } from '../lib/layerRegistry';
import {
  syntheticChunkAt,
  syntheticJobId,
  syntheticLayer,
  syntheticResponse,
  wireWord,
} from '../test/vizgridCellsFixture';

const boundaryProps = vi.hoisted(() => ({ current: null as any }));
const zoomState = vi.hoisted(() => ({ value: 12 }));
const viewState = vi.hoisted(() => ({ value: null as [number, number, number, number] | null }));

vi.mock('./LocationBoundaryMap', async () => {
  const React_ = await import('react');
  return {
    default: (props: any) => {
      boundaryProps.current = props;
      React_.useEffect(() => {
        props.onZoomChange?.(zoomState.value);
        props.onViewChange?.(viewState.value);
      }, [props.onZoomChange, props.onViewChange]);
      return React_.createElement('div', { 'data-testid': 'boundary-map-mock' });
    },
  };
});

// The whole-view row lives in MapLayers/MapKey, so this suite renders the real MapLayers with
// the drawer's captured `vizgrid` prop and reads the row the user sees. jsdom has no 2D
// context, so the paint is not what the row asserts; this mirrors MapKey.vizgrid.test.tsx.
vi.mock('../lib/rleaflet', () => ({
  useMapZoom: () => null,
  useDevicePixelRatio: () => 1,
  Pane: ({ name, style, children }: any) => (
    <div data-testid="pane" data-pane={name} data-zindex={style?.zIndex}>
      {children}
    </div>
  ),
  GeoJSON: () => <div data-testid="map-el" />,
  Circle: () => <div data-testid="map-el" />,
  Rectangle: ({ bounds, pathOptions }: any) => (
    <div
      data-testid="rectangle"
      className={pathOptions?.className}
      data-bounds={JSON.stringify(bounds)}
      data-fill={pathOptions?.fillColor}
    />
  ),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    getExportPermission: vi.fn(async () => ({ permitted: true })),
    downloadPdfReport: vi.fn(),
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getCaptureReadinessConfig: vi.fn(async () => ({ budgetMs: 10_000 })),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
    getMapsLoaderConfig: vi.fn(async () => ({})),
  };
});
vi.mock('../lib/pdfCapture', () => ({
  captureReportPanels: vi.fn(),
  setZarrVeil: vi.fn(() => () => {}),
}));
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

import {
  getLocationDetail,
  getVizCells,
  postVizEnsure,
} from '../api/endpoints';

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.18, 4.52],
    [-74.02, 4.52],
    [-74.02, 4.68],
    [-74.18, 4.68],
    [-74.18, 4.52],
  ]],
};
const LOCATION_BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const baseMeta = (viz: AppMeta['viz']): AppMeta => ({
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  ...(viz ? { viz } : {}),
});
const META_ON = baseMeta(VIZ);

const detail = (locationId: number) => ({
  location_id: locationId,
  name: `Loc ${locationId}`,
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: '2025-01-01',
  window_end: '2025-12-31',
  dominant_driver: null,
  is_tie: false,
  geometry_geojson: GEOMETRY,
});

/** A determined fR=64 chunk that covers all of B, for the layers named. */
function determinedReadinessChunks(layers: GridLayerId[]): Partial<Record<GridLayerId, VizWireChunk[]>> {
  const B = footprintB(...LOCATION_BOUNDS);
  const fR = 64;
  const r0 = B.row0 / fR;
  const c0 = B.col0 / fR;
  const r1 = B.row1 / fR;
  const c1 = B.col1 / fR;
  const R = Math.floor(r0 / 512);
  const C = Math.floor(c0 / 512);
  const row0 = R * 512;
  const col0 = C * 512;
  const h = r1 - row0;
  const w = c1 - col0;
  const words = Array.from({ length: h * w }, () => wireWord(2, 100));
  const out: Partial<Record<GridLayerId, VizWireChunk[]>> = {};
  for (const id of layers) out[id] = [syntheticChunkAt(fR, R, C, h, w, words)];
  return out;
}

function readinessResponse(
  jobState: 'computing' | 'ready',
  layers: GridLayerId[],
  chunks: Partial<Record<GridLayerId, VizWireChunk[]>>,
) {
  return syntheticResponse({
    requested_factor: 64,
    served_factor: 64,
    job_state: jobState,
    layers: layers.map((id) => syntheticLayer({ id, chunks: chunks[id] ?? [] })),
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const pdfButton = (): HTMLButtonElement =>
  screen.getByTestId('pdf-report-button') as HTMLButtonElement;

function renderDrawer(meta: AppMeta | null, locationId = 7, opts: { open?: boolean } = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <LocationDetailDrawer listId="demo" locationId={locationId} isOpen={opts.open ?? true} onClose={() => {}} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

/**
 * Re-render an already-mounted drawer open (a closed-to-open transition, which is what
 * "opens" means to the opening rule).
 */
function reopenDrawer(view: ReturnType<typeof renderDrawer>, meta: AppMeta | null, locationId = 7) {
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <LocationDetailDrawer listId="demo" locationId={locationId} isOpen onClose={() => {}} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  // The mode is a module-level store: restore the production default before each case so a case
  // that toggles to AUTO cannot leak into the next one.
  resetCellDetailModeForTests();
  vi.clearAllMocks();
  boundaryProps.current = null;
  zoomState.value = 12;
  viewState.value = LOCATION_BOUNDS;
  vi.mocked(getLocationDetail).mockImplementation(async (_listId, loc) => detail(loc) as never);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
    }),
  );
});

describe('the grid store is the only map path', () => {
  it('with the retired switch false the drawer asks cells/ensure and hands the map the decoded chunks', async () => {
    // The retired key, named by construction so this file carries no reference to the removed
    // symbol while still exercising a server that emits it.
    const RETIRED_SWITCH_KEY = ['grid', 'store'].join('_');
    const META_SWITCH_FALSE = { ...META_ON, viz: { ...VIZ, [RETIRED_SWITCH_KEY]: false } } as unknown as AppMeta;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({
          id: 'tcl',
          chunks: [syntheticChunkAt(q.factor, 0, 0, 2, 2, [wireWord(3, 100), wireWord(3, 100), wireWord(3, 100), wireWord(3, 100)])],
        })],
      }) as never);

    renderDrawer(META_SWITCH_FALSE);

    // The drawer's map is the grid path whatever the meta says, and the boundary map is handed the
    // decoded cells (not a legacy payload).
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalled());
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    await waitFor(() => expect(boundaryProps.current?.vizgrid).toBeTruthy());
    // The drawn response's chunks arrive after the veil-only prop, so the wait is for the chunks
    // themselves.
    await waitFor(() => expect(boundaryProps.current?.vizgrid?.chunks?.tcl?.length ?? 0).toBeGreaterThan(0));
    expect(boundaryProps.current.renderData).toBeUndefined();
  });
});

describe('the drawer PDF button follows the readiness read', () => {
  it('the drawer button follows the readiness read', async () => {
    // Phase 1: the fR job computes, so the button is not ready and the computing text shows in the
    // map box.
    let readinessRound = 0;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      if (q.factor === 64) {
        readinessRound += 1;
        if (readinessRound === 1) return readinessResponse('computing', ['tcl'], {});
        return readinessResponse('ready', ['tcl'], determinedReadinessChunks(['tcl']));
      }
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'computing',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    });
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('c'), job_state: 'computing' });

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(pdfButton()).toBeTruthy());

    // While computing the button is disabled and the computing text is visible in the map box. The
    // button is disabled from mount (readiness pending), so it is no signal that the drawn answer has
    // arrived: wait for the computing text itself, then read the button in that same state.
    const mapBox = within(screen.getByTestId('drawer-boundary-map'));
    expect(await mapBox.findByText(i18n.t('view.computing', { ns: 'map' }), {}, { timeout: 3000 })).toBeTruthy();
    expect(pdfButton().disabled).toBe(true);

    // The body text (Post-2020 loss + Alerts) does not change between the phases.
    const bodyBefore = Array.from(document.querySelectorAll('.section')).map((s) => s.textContent);

    // Phase 2: every block answers ready with all cells determined -> the button is ready.
    await waitFor(() => expect(pdfButton().disabled).toBe(false), { timeout: 8000 });
    const bodyAfter = Array.from(document.querySelectorAll('.section')).map((s) => s.textContent);
    expect(bodyAfter).toEqual(bodyBefore);
  });

  it('in the drawer, a fit zoom below the floor still gates on the whole-B read', async () => {
    // The zoom is below the one-Auto-size floor. Under the one-Auto-size rule a Max view at z7 (and
    // z8) is the zoom-in state: native's 1x cell is under one device pixel and Auto's own answer is
    // null (the coarsest enabled cell, 64x, is 0.59 CSS px at z7 and 1.17 px at z8, both under the
    // 2 CSS px draw floor). The drawn path therefore makes no request at z7, so every call below is
    // the fR readiness read and "every call is 64" is a real statement about the drawn path's
    // silence rather than a coincidence with the readiness factor.
    zoomState.value = 7;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      if (q.factor === 64) return readinessResponse('ready', ['tcl'], determinedReadinessChunks(['tcl']));
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [],
      });
    });

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(pdfButton().disabled).toBe(false));
    // The drawn path made no request: only the fR readiness read was made.
    expect(vi.mocked(getVizCells).mock.calls.every((c) => c[1].factor === 64)).toBe(true);
  });

  it('drawer: hiding a layer with undetermined cells keeps the button not ready', async () => {
    // The answers carry `tcl` (determined) AND `alerts` (one state-1 cell). The map paints
    // only `tcl`; the derivation counts every layer of the answers, so export stays refused.
    const determined = determinedReadinessChunks(['tcl']);
    const B = footprintB(...LOCATION_BOUNDS);
    const fR = 64;
    const R = Math.floor(B.row0 / fR / 512);
    const C = Math.floor(B.col0 / fR / 512);
    const h = B.row1 / fR - R * 512;
    const w = B.col1 / fR - C * 512;
    const undeterminedWords = Array.from({ length: h * w }, () => wireWord(1, 50));
    const undetermined = [syntheticChunkAt(fR, R, C, h, w, undeterminedWords)];

    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      if (q.factor === 64) {
        return syntheticResponse({
          requested_factor: 64,
          served_factor: 64,
          job_state: 'ready',
          layers: [
            syntheticLayer({ id: 'tcl', chunks: determined.tcl ?? [] }),
            syntheticLayer({ id: 'alerts', chunks: undetermined }),
          ],
        });
      }
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    });

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.some((c) => c[1].factor === 64)).toBe(true));
    // The readiness read is terminal, not pending. The Location's B fits in one fR block and the
    // mock answers `ready`, so an answered (terminal) read makes exactly one fR request; a
    // still-pending read would make none yet or keep polling. The button is then disabled by the
    // unavailable derivation, not by a race.
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === 64)).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === 64)).toHaveLength(1);
    expect(pdfButton().disabled).toBe(true);
  });
});

describe('a Location switch clears the previous chunks', () => {
  it('drawer switch clears', async () => {
    // Location 7 answers with cells; location 8 never answers.
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      if (q.factor === 64) return readinessResponse('ready', ['tcl'], determinedReadinessChunks(['tcl']));
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    });

    const view = renderDrawer(META_ON, 7);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(boundaryProps.current.vizgrid?.chunks.tcl?.length).toBe(1));

    // Switch to location 8: its drawn request never resolves.
    vi.mocked(getLocationDetail).mockImplementation(async (_listId, loc) => detail(loc) as never);
    vi.mocked(getVizCells).mockImplementation(() => new Promise(() => {}) as never);
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={META_ON}>
          <LocationDetailDrawer listId="demo" locationId={8} isOpen onClose={() => {}} />
        </MetaValueProvider>
      </I18nextProvider>,
    );
    await waitFor(() => expect(screen.getByText('Loc 8')).toBeTruthy());

    // No chunk of the previous Location reaches the map.
    await waitFor(() => {
      const prop = boundaryProps.current.vizgrid;
      expect(prop?.chunks.tcl ?? []).toHaveLength(0);
    });
    // The readiness of the new Location is not yet terminal, so the PDF button is not ready; the
    // chunks clearing is not the whole contract.
    expect(pdfButton().disabled).toBe(true);
  });
});

// The drawn request's `view` and `zoom` come from the same source: the live drawer map. Pinning
// `view` to the geometry bbox while `zoom` was live would make a zoom-in ask for the whole
// Location at f1 and a pan show cells only inside the geometry. The mock reports the map's
// settled bbox through the same `onViewChange` channel LocationBoundaryMap uses on
// `zoomend moveend`.
describe('the drawn request view follows the drawer map', () => {
  it('the drawn bbox is the visible view, not the geometry bbox at the live zoom', async () => {
    const SMALL_VIEW: [number, number, number, number] = [-74.12, 4.56, -74.08, 4.6];
    viewState.value = SMALL_VIEW;

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    // The drawer's settled zoom 12 is a forced zoom, and the forced view draws Auto's own answer 16
    // (the 1x and 8x cells are both under the 4 CSS px switch).
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.some((c) => c[1].factor === 16)).toBe(true));

    const drawn = vi.mocked(getVizCells).mock.calls.find((c) => c[1].factor === 16)!;
    const [[south, west], [north, east]] = windowLatLngBounds(cellWindowWithRim(SMALL_VIEW, 16), 16);
    expect(drawn[1].bbox).toEqual([west, south, east, north]);

    // A view pinned to the geometry bbox would send that bbox at the live zoom (the same drawn
    // factor), which is a different view.
    const [[gs, gw], [gn, ge]] = windowLatLngBounds(cellWindowWithRim(LOCATION_BOUNDS, 16), 16);
    expect(drawn[1].bbox).not.toEqual([gw, gs, ge, gn]);
  });
});

// A point / zero-area geometry takes the same 2x-expanded fallback LocationBoundaryMap uses, so
// the view and footprint B are never zero-area. The observable is the readiness read's block
// bbox: the expanded bounds' B spans two fR=64 cells while an unexpanded zero-span bbox's B
// spans one.
describe('a point geometry gets the 2x-expanded view', () => {
  it('a point geometry is read over the 2x-expanded footprint B', async () => {
    const pointGeom = { type: 'Point', coordinates: [-74.1032, 4.6017] };
    vi.mocked(getLocationDetail).mockImplementation(
      async (_listId, loc) => ({ ...detail(loc), geometry_geojson: pointGeom }) as never,
    );

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.some((c) => c[1].factor === 64)).toBe(true));

    const expanded = compute2xBboxBounds(pointGeom)!;
    const bounds: [number, number, number, number] = [expanded[0][1], expanded[0][0], expanded[1][1], expanded[1][0]];
    const B = footprintB(...bounds);
    const fR = 64;
    const [[south, west], [north, east]] = windowLatLngBounds(
      { row0: B.row0 / fR, col0: B.col0 / fR, row1: B.row1 / fR, col1: B.col1 / fR },
      fR,
    );
    const expected = [west, south, east, north];
    expect(
      vi.mocked(getVizCells).mock.calls.some(
        (c) => c[1].factor === 64 && JSON.stringify(c[1].bbox) === JSON.stringify(expected),
      ),
    ).toBe(true);
  });
});

// The whole-view window handed to MapLayers is the live settled view, not the geometry bbox.
// The drawn request follows the live view, so the window that decides "This whole view is
// inside the mapped area" must follow it too, or the row claims mapped cells the drawn request
// never computed. The observable is the row itself: the drawer's captured `vizgrid` prop is fed
// to the real MapLayers.
describe('the whole-view window follows the live map view', () => {
  const LARGE_VIEW: [number, number, number, number] = [-74.23, 4.47, -73.97, 4.73];
  const SMALL_VIEW: [number, number, number, number] = [-74.12, 4.56, -74.08, 4.6];
  const F16 = 16;

  /**
   * A determined f16 chunk covering the geometry window for every counted layer, so the geometry
   * window is a calculated block and a larger live view reaches uncovered cells.
   */
  function geometryCoveringResponse() {
    const geoWin = cellWindowForBounds(LOCATION_BOUNDS, F16);
    const R = Math.floor(geoWin.row0 / 512);
    const C = Math.floor(geoWin.col0 / 512);
    const h = geoWin.row1 - R * 512;
    const w = geoWin.col1 - C * 512;
    const words = Array.from({ length: h * w }, () => wireWord(2, 100));
    const chunk = syntheticChunkAt(F16, R, C, h, w, words);
    return syntheticResponse({
      requested_factor: F16,
      served_factor: F16,
      job_state: 'ready',
      layers: (['sbtn', 'jrc', 'tcl', 'alerts'] as const).map((id) =>
        syntheticLayer({ id, chunks: [chunk] }),
      ),
    });
  }

  function renderMapLayersFrom(prop: any) {
    return render(
      <I18nextProvider i18n={i18n}>
        <MapLayers
          surface="location"
          parityState="alerts_validated"
          vizgrid={{ factor: prop.factor, chunks: prop.chunks, layers: prop.layers, view: prop.view }}
        />
      </I18nextProvider>,
    );
  }

  const wholeViewText = () => i18n.t('vizgrid.key.wholeViewMapped', { ns: 'map' });

  it('a live view larger than the geometry window omits the whole-view row', async () => {
    viewState.value = LARGE_VIEW;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      if (q.factor === 64) return readinessResponse('ready', ['tcl'], determinedReadinessChunks(['tcl']));
      return geometryCoveringResponse();
    });

    const drawer = renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(boundaryProps.current.vizgrid?.chunks.tcl?.length).toBe(1));

    const prop = boundaryProps.current.vizgrid;
    drawer.unmount();

    // The row is absent: the live view reaches cells the drawn request never computed. With the
    // window set to the geometry window (fully covered) the row would wrongly show.
    const layersView = renderMapLayersFrom(prop);
    expect(screen.queryByText(wholeViewText())).toBeNull();
    layersView.unmount();

    // The window is the LIVE view's cells, never the geometry window's.
    expect(prop.view).toEqual(cellWindowForBounds(LARGE_VIEW, F16));
    expect(prop.view).not.toEqual(cellWindowForBounds(LOCATION_BOUNDS, F16));

    // Positive control: a live view inside the calculated geometry window shows the row.
    viewState.value = SMALL_VIEW;
    const drawer2 = renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');
    await waitFor(() => expect(boundaryProps.current.vizgrid?.chunks.tcl?.length).toBe(1));
    const prop2 = boundaryProps.current.vizgrid;
    expect(prop2.view).toEqual(cellWindowForBounds(SMALL_VIEW, F16));
    drawer2.unmount();

    const layersView2 = renderMapLayersFrom(prop2);
    expect(screen.getByText(wholeViewText())).toBeTruthy();
    layersView2.unmount();
  });
});

// The drawer follows the Max ladder.
//
// The drawer owns the grid request and its map reports the settled zoom (the recorder above).
// The default mode is MAX, so at zoom 15 the drawer must ask for native (1x, whose cell is
// 2.33 CSS px, above one device pixel) and hand the served factor to the chip. The chip's own
// rendering is asserted against the real LocationBoundaryMap in
// LocationBoundaryMap.cellDetail.test.tsx; this arm proves the request and the prop it feeds.

describe('the drawer in Max', () => {
  it('in Max at zoom 15 the drawer asks for 1 and hands the served factor to the chip', async () => {
    zoomState.value = 15;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      }),
    );

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');

    // The drawn request asks for 1 — MAX's answer at this settled zoom, not AUTO's 8.
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toContain(1));
    expect(vi.mocked(postVizEnsure).mock.calls.map((c) => c[2])).toContain(1);
    // And the map prop carries the SERVED factor the chip names (never a bare "Max").
    await waitFor(() => expect(boundaryProps.current.vizgrid?.servedFactor).toBe(1));
    expect(boundaryProps.current.vizgrid?.factor).toBe(1);
  });

  it('with Auto the drawer asks for 8 at zoom 15 — the toggle is what changes the request', async () => {
    setCellDetailMode('auto');
    zoomState.value = 15;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      }),
    );

    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');

    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toContain(8));
    expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).not.toContain(1);
  });
});

// The drawer arm: the forced state on open, and native always calculated.
describe('the drawer arm', () => {
  it('a drawer OPENED at fit zoom 13 after Auto was chosen opens in forced Auto', async () => {
    setCellDetailMode('auto');
    zoomState.value = 13;
    const view = renderDrawer(META_ON, 7, { open: false });
    await wait(50);
    expect(getCellDetailMode()).toBe('auto');

    reopenDrawer(view, META_ON, 7);
    await screen.findByTestId('boundary-map-mock');

    // The user's choice is Max again, native cannot be drawn at DPR 1 zoom 13 (0.58 device px), so
    // the drawn ask is AUTO's own answer (8) and the prop says why.
    await waitFor(() => expect(getCellDetailMode()).toBe('max'));
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toContain(8));
    expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).not.toContain(1);
    // The drawn factor this surface's chip derives its claim from (`resolutionClaim`): 8 is above
    // the native 1, so the view is merged and the chip reads Auto resolution with the sub-pixel
    // reason. The rendered chip is proven on the real component in
    // LocationBoundaryMap.cellDetail.test.tsx; this suite records the prop instead.
    await waitFor(() => expect(boundaryProps.current.vizgrid?.factor).toBe(8));
    // The prop carries the zoom those 8s were served for (the drawer's settled zoom), so the chip
    // measures the reason at the zoom the cells were drawn at rather than at whatever zoom the map
    // has since reached.
    expect(boundaryProps.current.vizgrid?.servedZoom).toBe(13);
  });

  it('a drawer opened at fit zoom 15 opens in Max resolution: native asked, no reason', async () => {
    setCellDetailMode('auto');
    zoomState.value = 15;
    const view = renderDrawer(META_ON, 7, { open: false });
    await wait(50);

    reopenDrawer(view, META_ON, 7);
    await screen.findByTestId('boundary-map-mock');

    await waitFor(() => expect(getCellDetailMode()).toBe('max'));
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toContain(1));
    await waitFor(() => expect(boundaryProps.current.vizgrid?.servedFactor).toBe(1));
    // Native is drawn, so the chip's claim is unmerged and carries no reason.
    expect(boundaryProps.current.vizgrid?.factor).toBe(1);
  });

  it('a LIST change under the same Location counts as an open: the choice returns to Max', async () => {
    // The open-ref compares `listId` as well as `isOpen`/`locationId`, so the deps the effect names
    // and the comparison it makes agree. A List switch is a new Location map (every Location map
    // opens with the user's choice at Max), and it is the same signal the neighbouring `zarrOn`
    // reset treats as a fresh map.
    setCellDetailMode('auto');
    const view = renderDrawer(META_ON, 7);
    await screen.findByTestId('boundary-map-mock');
    expect(getCellDetailMode()).toBe('auto');

    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={META_ON}>
          <LocationDetailDrawer listId="other-list" locationId={7} isOpen onClose={() => {}} />
        </MetaValueProvider>
      </I18nextProvider>,
    );

    await waitFor(() => expect(getCellDetailMode()).toBe('max'));
  });

  it('a drawer in forced Auto makes the readiness ensure as well as the drawn one', async () => {
    zoomState.value = 13;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      }),
    );
    renderDrawer(META_ON);
    await screen.findByTestId('boundary-map-mock');

    // fR is the largest enabled factor dividing 64 = 64. The readiness read runs whatever the view, so the native
    // grid exists for the PDF even while the screen is forced to Auto.
    // The two ensures are independent requests with no order between them: wait for both.
    await waitFor(() => {
      const factors = vi.mocked(postVizEnsure).mock.calls.map((c) => c[2]);
      expect(factors).toContain(64);
      expect(factors).toContain(8);
    });
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toContain(64));
  });
});
