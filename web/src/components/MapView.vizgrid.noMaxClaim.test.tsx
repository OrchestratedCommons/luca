// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import i18n from '../lib/i18n';
import { setMapLayer } from '../lib/prefs';
import { ApiError } from '../api/client';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure } from '../api/endpoints';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, GEOMETRY, META_ON, lastMapLayersProps, renderMap, requestedFactors, cellsFactors, settleZoom, servedAtRequested, chipLabelFor, SUB_PIXEL_REASON, ENVELOPE_REASON, visibleAndAccessibleText } from './MapView.vizgrid.testSupport';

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

describe('no surface claims Max while merged', () => {
  it('a substituted 8 at Max z14 reads Auto resolution, 8x with the envelope reason', async () => {
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) =>
      syntheticResponse({
        state: q.factor === 1 ? 'substituted' : 'served',
        requested_factor: q.factor,
        served_factor: q.factor === 1 ? 8 : q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor === 1 ? 8 : q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      })) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(14);
    await waitFor(() => expect(requestedFactors()).toContain(1));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));

    // At z14 the native cell is drawable at DPR 1 (1.17 device px), so the merge came from the request's
    // size: the envelope reason, never the sub-pixel one.
    await waitFor(() => expect(screen.getByText(ENVELOPE_REASON())).toBeTruthy());
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
    const label = chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: 8 }));
    expect(screen.getByLabelText(label)).toBeTruthy();
    // No visible or accessible text claims Max.
    const text = visibleAndAccessibleText();
    expect(text).not.toContain('Max resolution');
    expect(text).not.toContain('Max,');
  });

  it('a 400 at 1 answered by 8 at Max z14 reads Auto resolution, 8x with the envelope reason', async () => {
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) => {
      if (q.factor === 1) throw new ApiError(400, 'the bbox meets more than 16 store chunks at factor 1');
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(14);
    await waitFor(() => expect(cellsFactors()).toContain(1));
    await waitFor(() => expect(requestedFactors()).toContain(8));
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));

    await waitFor(() => expect(screen.getByText(ENVELOPE_REASON())).toBeTruthy());
    expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio: 8 })))).toBeTruthy();
    const text = visibleAndAccessibleText();
    expect(text).not.toContain('Max resolution');
    expect(text).not.toContain('Max,');
    // The failed/empty captions are still absent: a refusal is not a failure.
    expect(screen.queryByText(i18n.t('vizgrid.loadFailed', { ns: 'map' }))).toBeNull();
  });

});

// No control state asserts Max while merged cells are drawn. At a merged factor the control must not
// render a checked or pressed Max segment, and no view label, key notice or PDF line may assert Max.
//
// The label half reads Auto resolution while merged (the block above). The state half: the chip's
// `aria-pressed={mode === 'max'}` must not report Max as the pressed segment in the forced state, or
// assistive tech is told the drawn resolution is Max while merged cells are on screen. These cases cover
// both halves for every cause of the merge, plus the computing/refresh state whose cells on screen are
// still the merged ones. The drawer arm is on the real component in LocationBoundaryMap.cellDetail.test.tsx.
describe('no control asserts Max while merged (dialog)', () => {
  /**
   * The predicate, applied to the chip the reader meets and to the whole page.
   */
  function expectNoMaxClaim(chip: HTMLElement): void {
    // (1) the accessible name of the control is the merged resolution, never Max.
    expect(chip.getAttribute('aria-label') ?? '').not.toContain('Max resolution');
    // (2) the control's state: Max is not the pressed/selected segment while merged.
    expect(chip.getAttribute('aria-pressed')).not.toBe('true');
    // (3) no view label or key notice anywhere on the page claims Max. The reason statement names Max as the
    // remedy, so `visibleAndAccessibleText` excludes that one element mechanically; a chip, key or legend that
    // actually claimed Max is still caught.
    const text = visibleAndAccessibleText();
    expect(text).not.toContain('Max resolution');
    expect(text).not.toContain('Max,');
  }

  const chipLabel = (ratio: number) =>
    chipLabelFor(i18n.t('chips.cellDetailAutoRatio', { ns: 'map', ratio }));

  it('the FORCED sub-pixel state (Max z13, DPR 1) presses Auto, not Max', async () => {
    vi.mocked(getVizCells).mockImplementation(servedAtRequested() as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    const chip = await waitFor(() => screen.getByLabelText(chipLabel(16)));
    expectNoMaxClaim(chip);
    expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();
  });

  it('a SUBSTITUTED 8 at Max z14 presses Auto, not Max', async () => {
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) =>
      syntheticResponse({
        state: q.factor === 1 ? 'substituted' : 'served',
        requested_factor: q.factor,
        served_factor: q.factor === 1 ? 8 : q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor === 1 ? 8 : q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      })) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(14);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));
    expectNoMaxClaim(await waitFor(() => screen.getByLabelText(chipLabel(8))));
  });

  it('a 400 at 1 answered by 8 at Max z14 presses Auto, not Max', async () => {
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) => {
      if (q.factor === 1) throw new ApiError(400, 'the bbox meets more than 16 store chunks at factor 1');
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(14);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(8));
    expectNoMaxClaim(await waitFor(() => screen.getByLabelText(chipLabel(8))));
  });

  it('a refresh whose cells on screen are still the merged ones presses Auto, not Max', async () => {
    // z13 draws the forced 16; the z14 request for native 1 never answers, so the 16s stay on screen while the
    // request is in flight. This is the computing state the predicate must cover, and the one a
    // `servedFactor`-only reading of the claim would have called Max (the label's factor is withheld while a
    // refresh supersedes it).
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) =>
      q.factor === 1
        ? (new Promise(() => {}) as never)
        : syntheticResponse({
            requested_factor: q.factor,
            served_factor: q.factor,
            job_state: 'ready',
            layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
          })) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    await settleZoom(14);
    await waitFor(() => expect(cellsFactors()).toContain(1));

    // The drawn cells are still the merged 16s, so the control is the merged resolution with no factor named yet.
    expectNoMaxClaim(
      await waitFor(() => screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAuto', { ns: 'map' })))),
    );
  });

  it("a zoom-in whose native request is pending keeps the drawn cells' own reason, never the envelope sentence", async () => {
    // The reason must be measured, not composed. The 16s on screen were served at z13, where the native cell is
    // 0.58 device px: the merge is the zoom's doing. The user then zooms to z14, where native is drawable, and the
    // native request is held in flight. The claim is about the cells still on screen, so it keeps the sub-pixel
    // reason those cells were measured for. Stating the envelope cause here ("Native cells cannot be drawn for a
    // view this large") would be a false statement about why the view is merged, and the `servedFactor`-only
    // reading the label uses cannot tell the two apart.
    const nativeGate: { release: (() => void) | null } = { release: null };
    vi.mocked(getVizCells).mockImplementation((async (_listId: string, q: { factor: number }) => {
      if (q.factor === 1) {
        await new Promise<void>((resolve) => {
          nativeGate.release = resolve;
        });
      }
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])] })],
      });
    }) as never);
    renderMap(META_ON);
    await waitFor(() => expect(postVizEnsure).toHaveBeenCalledTimes(1));

    await settleZoom(13);
    await waitFor(() => expect(lastMapLayersProps().vizgrid?.factor).toBe(16));
    expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();

    await settleZoom(14);
    await waitFor(() => expect(cellsFactors()).toContain(1));
    // The drawn cells are still the z13 16s. Their reason stands, and the envelope sentence is not on the page.
    expect(screen.queryByText(ENVELOPE_REASON())).toBeNull();
    expect(screen.getByText(SUB_PIXEL_REASON())).toBeTruthy();
    expectNoMaxClaim(
      await waitFor(() => screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailAuto', { ns: 'map' })))),
    );

    // Once native commits, the view IS native: Max resolution, 1x, and NO reason at all.
    nativeGate.release?.();
    await waitFor(() =>
      expect(screen.getByLabelText(chipLabelFor(i18n.t('chips.cellDetailMax', { ns: 'map', ratio: 1 })))).toBeTruthy(),
    );
    expect(screen.queryByText(SUB_PIXEL_REASON())).toBeNull();
    expect(screen.queryByText(ENVELOPE_REASON())).toBeNull();
  });

});
