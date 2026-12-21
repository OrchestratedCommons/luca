// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import MapView from './MapView';
import { setMapLayer } from '../lib/prefs';
import { ApiError } from '../api/client';
import { getCellDetailMode, resetCellDetailModeForTests, setCellDetailMode } from '../lib/cellDetailMode';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure } from '../api/endpoints';
import { HYSTERESIS_ZOOM_DEFAULT, RENDER_BAND_DEFAULTS, vizgridFactorForZoom } from '../lib/renderBands';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, postLoc, GEOMETRY, VIZ, META_ON, sleep, lastMapLayersProps, renderMap, requestedFactors, cellsFactors, settleZoom, servedAtRequested, chipLabelFor, SUB_PIXEL_REASON, ENVELOPE_REASON } from './MapView.vizgrid.testSupport';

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

describe('the forced state: Auto\u2019s own answer, its reason, and self-recovery', () => {
  it('the forced view asks and draws Auto\u2019s factor: the (zoom, DPR, factor) table, z8 null', async () => {
    // The (zoom, DPR, expected factor) table. This map's committed zoom starts at 12 (the fixture), where the
    // forced view draws Auto's own 16; the hysteresis hold then carries 16 to z13, z10 is Auto's 64, and z8 is
    // the zoom-in state (null and no cells request). The cold-open table (z13 8, z12 16, z10 64, DPR 3 z12 16)
    // is asserted at the hook level, where the initial settled zoom is the test's own input.
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16)); // the z12 mount's own forced 16

    for (const [zoom, dpr, factor] of [[13, 1, 16], [10, 1, 64], [8, 1, null]] as Array<[number, number, number | null]>) {
      expect(dprState.value, `the table row at z${zoom} is a DPR ${dpr} row`).toBe(dpr);
      const before = cellsFactors().length;
      await settleZoom(zoom);
      if (factor === null) {
        // z8: neither native nor Auto's answer is drawable, so the existing zoom-in state shows and NO cells request
        // is made for a tier that cannot be drawn.
        await waitFor(() => expect(screen.getByText(i18n.t('vizgrid.zoomFloor', { ns: 'map' }))).toBeTruthy());
        expect(cellsFactors().length, 'the z8 row requests NO cells').toBe(before);
        expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
        continue;
      }
      await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(factor));
      await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(factor));
      // The label is Auto resolution with the served factor, and it is not Max.
      const label = chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: factor }));
      await waitFor(() => expect(screen.getByLabelText(label)).toBeTruthy());
      // The statement is on the map, and the Max choice is shown unavailable: `aria-disabled`, never `disabled`
      // (a `disabled` button could not be focused or clicked, so the reason would be unreachable).
      const chip = screen.getByLabelText(label);
      expect(chip.getAttribute('aria-disabled')).toBe('true');
      expect((chip as HTMLButtonElement).disabled).toBe(false);
      expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();
      expect(chip.getAttribute('aria-describedby')).toBeTruthy();
    }
  });

  it('the table\u2019s DPR-3 row: z12 at DPR 3 forces Auto\u2019s 16 (native is under one device pixel)', async () => {
    dprState.value = 3;
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
    // At DPR 3 one device pixel is 0.33 CSS px and the 1x cell at z12 is 0.29 CSS px, so Max cannot draw native and
    // asks Auto's own 16.
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(16));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    expect(requestedFactors()).not.toContain(1);
  });

  it('activating the unavailable Max sends no new request and leaves the reason visible', async () => {
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
    await settleZoom(13);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));

    const label = chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: 16 }));
    const chip = await waitFor(() => screen.getByLabelText(label));
    const cellsBefore = cellsFactors().length;
    const ensuresBefore = requestedFactors().length;

    fireEvent.click(chip);
    await sleep(500);

    expect(cellsFactors().length).toBe(cellsBefore);
    expect(requestedFactors().length).toBe(ensuresBefore);
    expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();
    expect(getCellDetailMode()).toBe('max');
  });

  it('zooming from 13 to 14 returns to Max resolution, 1x with no user action', async () => {
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await waitFor(() => expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy());
    await settleZoom(14);
    await waitFor(() => expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 })))).toBeTruthy());
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
    // The user never touched the control: the recovery is the rule's.
    expect(getCellDetailMode()).toBe('max');
  });

  it('a user-chosen Auto stays Auto when the zoom crosses the threshold', async () => {
    setCellDetailMode('auto');
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await settleZoom(14);
    // Auto's own rule (the 4 CSS px switch with hysteresis) answers at 14, and the label stays Auto.
    const autoAt14 = vizgridFactorForZoom({
      zoom: 14,
      factors: VIZ.tier_factors,
      current: null,
      hysteresisZoom: HYSTERESIS_ZOOM_DEFAULT,
      switchCssPx: RENDER_BAND_DEFAULTS[0].cell_px,
    });
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(autoAt14));
    expect(requestedFactors()).not.toContain(1);
    await waitFor(() =>
      expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: autoAt14! })))).toBeTruthy(),
    );
    expect(getCellDetailMode()).toBe('auto');
  });

  it('a user-chosen Auto at a merged zoom reads Auto resolution with NO reason', async () => {
    // The user chose Auto, so the view is merged (never Max) but nothing was forced on the reader: no reason
    // statement, and the control stays usable.
    setCellDetailMode('auto');
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    // Auto's own rule (the 4 CSS px switch, with its hysteresis hold) answers here; the suite reads the factor
    // the page was actually served rather than restating that rule, and asserts the label rule about it.
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.servedFactor).toBeTruthy());
    const served = lastMapLayersProps().vizgrid.servedFactor as number;
    expect(served).toBeGreaterThan(1);
    const chip = screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: served })));
    // Merged means Auto resolution (never Max), and, because the user chose Auto, no reason statement and a
    // usable control.
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
    expect(screen.queryByText(ENVELOPE_REASON())).toBeNull();
    expect(chip.getAttribute('aria-disabled')).toBeNull();
  });

  it('a map OPENED at fit zoom 13 after Auto was chosen opens in forced Auto', async () => {
    setCellDetailMode('auto');
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    // A closed MapView renders no map (`if (!isOpen) return null`), so nothing publishes a zoom and
    // `committedZoom` is still the fixture default 12. `leafletMockState.zoom = 13` is what the open map's
    // `whenReady` publishes as the fit zoom.
    leafletMockState.zoom = 13;
    const closed = renderMap(META_ON, { open: false });
    await sleep(50);
    expect(getCellDetailMode()).toBe('auto');

    // The open: the map mounts at that fit zoom 13, where native cannot be drawn at DPR 1.
    closed.rerender(
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );
    await waitFor(() => expect(getCellDetailMode()).toBe('max'));
    // The first forced draw happens at committed zoom 12 (the fixture default, before `whenReady` publishes
    // 13), so it asks Auto's own 16; the hysteresis hold then carries 16 to the fit zoom 13. The point of the
    // case is that it opens in forced Auto, and the factor is Auto's, never a separate forced size.
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();
    expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: 16 })))).toBeTruthy();
  });

  it('a map opened at fit zoom 15 opens in Max resolution, 1x', async () => {
    setCellDetailMode('auto');
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    const closed = renderMap(META_ON, { open: false });
    await sleep(50);

    leafletMockState.zoom = 15;
    closed.rerender(
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );
    await waitFor(() => expect(getCellDetailMode()).toBe('max'));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(1));
    expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 })))).toBeTruthy();
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
  });
});

describe('the client sends its ratio on every cells request', () => {
  it('the drawn and readiness cells requests carry the display ratio', async () => {
    dprState.value = 2;
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    // Every cells request the dialog makes carries the ratio the surface read (this surface makes no readiness
    // request; the drawer's readiness read is asserted in LocationDetailDrawer.vizgrid.test.tsx).
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    for (const call of vi.mocked(getVizCells).mock.calls) {
      expect(call[1].dpr, 'every cells request carries the ratio').toBe(2);
    }
    expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(0);
  });

  it('at DPR 2 z12 then z13, a server refusing every factor under 16 ends the native ladder at 16 (Auto\u2019s held answer) with envelope', async () => {
    // The ladder's ceiling is Auto's history-held answer, never a stateless re-derivation. At DPR 2 the
    // mount's z12 is forced (the 1x cell is 0.58 device px), so it asks Auto's own 16 and that served factor
    // advances Auto's history. At z13 native is drawable (1.17 device px), so Max asks 1; the server refuses
    // every factor under 16, and the ladder retries coarser only as far as Auto's held answer 16.
    dprState.value = 2;
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) => {
      if (q.factor < 16) throw new ApiError(400, `the bbox meets more than 16 store chunks at factor ${q.factor}`);
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(requestedFactors()[requestedFactors().length - 1]).toBe(16));

    await settleZoom(13);
    await waitFor(() => expect(cellsFactors()).toContain(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    expect(cellsFactors(), 'the ladder walks coarser than native').toContain(8);
    expect(cellsFactors(), 'but never past Auto\u2019s held answer').not.toContain(64);
    // Native is drawable at z13 / DPR 2, so the merge came from the request's size: the envelope reason, not sub_pixel.
    await waitFor(() => expect(screen.getByText(ENVELOPE_REASON())).toBeTruthy());
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
  });
});
