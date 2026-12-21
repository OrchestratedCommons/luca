// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Post2020Row } from '../types/results';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { getLossYears } from '../lib/lossConfig';
import { getPostTclRange } from '../lib/dateRangePresets';
import { fmtISODate } from '../lib/format';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MapView, TILE_A, TILE_B, TILE_A_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc, alertsWindow, sleep } from './MapView.testSupport';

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

// In-map time filters: the localAlertRange/localLossYears seed effect, the detailAlertsWindow fallback,
// the `Alert dates: ...` badge text, MapTimeFilterBar, the time sheet and the `void onLossYearsChange` /
// `void onAlertRangeChange` contract. The requests are read from the one request the map makes
// (`getVizCells`), whose query carries the `tcl_years`/`alert_start`/`alert_end` fields.
//
// The vizgrid path sends no selection params until a user or a template made a choice for the open
// Location (`vizgridSelection` returns null otherwise), so a parent-supplied `lossYears`/`alertRange`
// seeds the controls (the badge) but never reaches the request. Each such assertion below pins that
// current behaviour and says so in its name.
describe('in-map time filters', () => {
  // The time-filter controls live in the time sheet. Each test opens it to reach them; sheet state
  // persists across rerenders, so one open at the start is enough.
  const openTimeSheet = () =>
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
  // The one request reader: the vizgrid request carries the date params.
  const lastDateParams = () => vi.mocked(getVizCells).mock.calls.at(-1)?.[1] as any;
  const alertBadge = () => screen.getByRole('button', { name: /Map alert date range filter/i });
  const lossEndYear = () => screen.getByLabelText('Loss end year') as HTMLSelectElement;
  const alertDatesText = (range: { start: string; end: string }) =>
    `Alert dates: ${fmtISODate(range.start)} → ${fmtISODate(range.end)}`;

  it('T1 seeds the map range from alertsWindow when table alertRange is null at open (race fallback)', async () => {
    const fallbackRange = getPostTclRange(alertsWindow);
    expect(fallbackRange).toBeTruthy();

    render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={null}
        alertsWindow={alertsWindow}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    openTimeSheet();
    // The SEED reaches the badge.
    expect(alertBadge().textContent).toContain(alertDatesText(fallbackRange!));
    // The seed does not reach the request on the vizgrid path (no user/template choice yet).
    expect(lastDateParams().alert_start).toBeUndefined();
    expect(lastDateParams().alert_end).toBeUndefined();
  });

  it('seeds the map range from the location-detail window when parent alert defaults are absent (tab-order independent)', async () => {
    vi.mocked(getLocationDetail).mockResolvedValue({
      location_id: postLoc.location_id,
      // The request's window is the geometry, so the fixture needs a real polygon.
      geometry_geojson: { type: 'Polygon', coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]] },
      window_start: '2020-01-01',
      window_end: '2020-12-31',
    } as any);

    render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={null}
        alertsWindow={null}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    openTimeSheet();
    expect(alertBadge().textContent).toContain(alertDatesText({ start: '2020-01-01', end: '2020-12-31' }));
    // The detail-window fallback seeds the badge, not the request.
    expect(lastDateParams().alert_start).toBeUndefined();
    expect(lastDateParams().alert_end).toBeUndefined();
  });

  it('T2 inherits the narrowed table range on reopen after the race-default open (badge; the seed does not reach the request)', async () => {
    const fallbackRange = getPostTclRange(alertsWindow)!;
    const narrowed = { start: '2020-02-01', end: '2020-03-01' };

    const { rerender } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={null}
        alertsWindow={alertsWindow}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    openTimeSheet();
    expect(alertBadge().textContent).toContain(alertDatesText(fallbackRange));

    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen={false}
        onClose={() => {}}
        alertRange={narrowed}
        alertsWindow={alertsWindow}
      />,
    );

    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={narrowed}
        alertsWindow={alertsWindow}
      />,
    );

    await waitFor(() => expect(alertBadge().textContent).toContain(alertDatesText(narrowed)));
    // Reopening reseeds the controls from the narrowed prop; the request still carries no selection.
    expect(lastDateParams().alert_start).toBeUndefined();
    expect(lastDateParams().alert_end).toBeUndefined();
  });

  it('T3 keeps map overrides local (they DO reach the request) and leaves the table alertRange unchanged', async () => {
    const fallbackRange = getPostTclRange(alertsWindow)!;
    const localOverride = { start: '2020-02-10', end: '2020-03-11' };
    const onAlertRangeChange = vi.fn();

    const { rerender } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={null}
        alertsWindow={alertsWindow}
        onAlertRangeChange={onAlertRangeChange}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    openTimeSheet();
    expect(alertBadge().textContent).toContain(alertDatesText(fallbackRange));

    fireEvent.click(alertBadge());
    fireEvent.change(screen.getByLabelText(/Start Date/i), { target: { value: localOverride.start } });
    fireEvent.change(screen.getByLabelText(/End Date/i), { target: { value: localOverride.end } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply range' }));

    // A user choice is the one thing that does reach the request (`userTouchedRef`).
    await waitFor(() => {
      expect(lastDateParams().alert_start).toBe(localOverride.start);
      expect(lastDateParams().alert_end).toBe(localOverride.end);
    });
    expect(alertBadge().textContent).toContain(alertDatesText(localOverride));

    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        alertRange={null}
        alertsWindow={alertsWindow}
        onAlertRangeChange={onAlertRangeChange}
      />,
    );

    expect(alertBadge().textContent).toContain(alertDatesText(localOverride));
    expect(lastDateParams().alert_start).toBe(localOverride.start);
    expect(onAlertRangeChange).not.toHaveBeenCalled();
  });

  it('keeps the map-owned selection after a touch on the same location', async () => {
    const years = getLossYears();
    const touched = years.slice(0, 3);

    const { rerender } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    openTimeSheet();
    fireEvent.change(lossEndYear(), { target: { value: String(touched[touched.length - 1]) } });
    await waitFor(() => expect(lastDateParams().tcl_years).toEqual(touched));

    const baseline = vi.mocked(getVizCells).mock.calls.length;
    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={[years[0], years[years.length - 1]]}
      />,
    );

    await sleep(320);
    expect(vi.mocked(getVizCells).mock.calls.length).toBe(baseline);
    expect(lastDateParams().tcl_years).toEqual(touched);
  });

  it('treats a location change while open as fresh context: the request moves to the new Location and sends no selection (the seed reaches the controls, not the request)', async () => {
    const years = getLossYears();
    const touched = years.slice(0, 3);
    const nextLoc: Post2020Row = {
      ...postLoc,
      location_id: 99,
      centroid_lat: 4.65,
      centroid_lon: -74.15,
    };

    const { rerender } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    openTimeSheet();
    fireEvent.change(lossEndYear(), { target: { value: String(touched[touched.length - 1]) } });
    await waitFor(() => expect(lastDateParams().tcl_years).toEqual(touched));

    rerender(
      <MapView
        listId="demo"
        location={nextLoc}
        isOpen
        onClose={() => {}}
        lossYears={[years[years.length - 1]]}
      />,
    );

    await waitFor(() => {
      const last = vi.mocked(getVizCells).mock.calls.at(-1)!;
      expect(last[1].factor).toBeTruthy();
      expect(last[0]).toBe('demo');
    });
    // The request is the new Location's (the location id rides the ensure/cells key, not the query) and the
    // fresh-context reset means it carries no selection params; the controls carry the new seed.
    await waitFor(() => expect(vi.mocked(postVizEnsure).mock.calls.at(-1)?.[1]).toBe(99));
    expect(lastDateParams().tcl_years).toBeUndefined();
    expect(lossEndYear().value).toBe(String(years[years.length - 1]));
  });

  it('adds no additional vizgrid fetch on a stable open rerender (delta assertion)', async () => {
    const years = getLossYears();
    const props = {
      listId: 'demo',
      location: postLoc,
      isOpen: true,
      onClose: () => {},
      lossYears: years,
      alertRange: { start: '2020-01-01', end: '2020-12-31' } as const,
    };

    const { rerender } = render(<MapView {...props} />);

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    await sleep(320);
    const baseline = vi.mocked(getVizCells).mock.calls.length;

    rerender(<MapView {...props} />);

    await sleep(320);
    expect(vi.mocked(getVizCells).mock.calls.length).toBe(baseline);
  });

  it('preserves the touched value on close, then reseeds on reopen (the reseeded value is the control value, not a request param)', async () => {
    const years = getLossYears();
    const touched = years.slice(0, 3);

    const { rerender } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    openTimeSheet();
    fireEvent.change(lossEndYear(), { target: { value: String(touched[touched.length - 1]) } });
    await waitFor(() => expect(lastDateParams().tcl_years).toEqual(touched));

    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen={false}
        onClose={() => {}}
        lossYears={years}
      />,
    );

    // The touched value survives the close: a close does not reseed, so the request the hook re-issues for
    // the close transition still carries the user's selection.
    await sleep(320);
    expect(lastDateParams().tcl_years).toEqual(touched);

    rerender(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
      />,
    );

    // The reopen reseeds the control from the props (the touched value is not carried across the close)...
    await waitFor(() => expect(lossEndYear().value).toBe(String(years[years.length - 1])));
    // ...and, because the reseed clears `userTouchedRef`, the request carries no selection at all.
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(lastDateParams().tcl_years).toBeUndefined();
  });

  it('keeps an empty loss-year seed as no tcl_years on the request (no-filter)', async () => {
    const first = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={[]}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(lastDateParams().tcl_years).toBeUndefined();

    first.unmount();
    vi.mocked(getVizCells).mockClear();

    render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(lastDateParams().tcl_years).toBeUndefined();
  });

  it('does not call parent callbacks from in-map controls', async () => {
    const years = getLossYears();
    const onLossYearsChange = vi.fn();
    const onAlertRangeChange = vi.fn();

    render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
        onLossYearsChange={onLossYearsChange}
        alertsWindow={alertsWindow}
        onAlertRangeChange={onAlertRangeChange}
      />,
    );

    // Waits on the vizgrid request this map makes; the subject is the callback contract.
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    openTimeSheet();
    fireEvent.change(screen.getByLabelText('Loss end year'), { target: { value: String(years[2]) } });
    fireEvent.click(screen.getByRole('button', { name: /Map alert date range filter/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Post TCL' }));

    await sleep(320);
    expect(onLossYearsChange).not.toHaveBeenCalled();
    expect(onAlertRangeChange).not.toHaveBeenCalled();
  });

  it('renders time-filter bar in the S4 time sheet and toggles between body and summary', async () => {
    const years = getLossYears();
    const { container } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen
        onClose={() => {}}
        lossYears={years}
      />,
    );

    // the bar lives in the time sheet: open it first
    openTimeSheet();
    expect(container.querySelector('.map-time-filter-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Collapse time filters/i }));
    expect(container.querySelector('.map-time-filter-summary')).toBeTruthy();
    expect(container.querySelector('.map-time-filter-body')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Expand time filters/i }));
    expect(container.querySelector('.map-time-filter-body')).toBeTruthy();
  });

  it('failing-negative-control: time-filter bar absent when isOpen is false, and no stray surface mount when open', () => {
    const { container, unmount } = render(
      <MapView
        listId="demo"
        location={postLoc}
        isOpen={false}
        onClose={() => {}}
        lossYears={getLossYears()}
      />,
    );

    expect(container.querySelector('.map-time-filter-bar')).toBeNull();
    unmount();
    // With the map open but the time sheet closed the bar must still be absent: it has no mount outside the
    // sheet (exactly one mount, in the time sheet).
    const { container: openContainer } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={getLossYears()} />,
    );
    expect(openContainer.querySelector('.map-time-filter-bar')).toBeNull();
  });

  it('time-filter bar has no position:absolute and no z-index', () => {
    const css = readFileSync(resolve(__dirname, '../styles/MapView.css'), 'utf8');
    const rule = css.match(/\.map-time-filter-bar\s*\{([^}]+)\}/);
    expect(rule).toBeTruthy();
    expect(rule![1]).not.toMatch(/position\s*:\s*absolute/);
    expect(rule![1]).not.toMatch(/z-index/);
  });
});

