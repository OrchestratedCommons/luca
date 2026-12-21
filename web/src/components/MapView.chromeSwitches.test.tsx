// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MAP_CHIP_ORDER } from './mapChips/mapChipOrder';
import { getHealth, getLocationDetail, getLocationPreflight, getPolygonsOverlay, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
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

describe('chrome switches individually conditional', () => {
  it('switch 1 (AnalysisLayersToggleChip): the standalone chip is the single map-surface control; the in-sheet toggle is gone; absent on overlay', async () => {
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    // The in-sheet AnalysisLayersToggle is removed from MapView; the map-view control is the standalone chip in
    // the BL zone. No `.zarr-master-toggle` anywhere, neither on the surface nor in the sheet.
    expect(container.querySelector('.map-container .zarr-master-toggle')).toBeNull();
    // The single map-surface mount is the chip, in the BL zone.
    expect(container.querySelector('.map-chip-zone--bl .zarr-master-chip')).not.toBeNull();
    // Open the layers sheet -> it renders NO in-sheet control (the not-populated note).
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.layers', { ns: 'map' }) }));
    const panel = screen.getByRole('tabpanel');
    await waitFor(() => expect(panel.querySelector('.sheet-host__note')).toBeTruthy());
    expect(panel.querySelector('.zarr-master-toggle')).toBeNull();
    unmount();

    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    expect(document.querySelector('.zarr-master-toggle')).toBeNull();
    expect(document.querySelector('.zarr-master-chip')).toBeNull();
  });

  it('readout absent from the map surface with no sheet open, present when the live-zoom chip panel opens; absent on overlay', async () => {
    // Fixture constraint (§2.2): the present-state fixture supplies a valid band
    // (RENDER_BAND_DEFAULTS covers the initial committedZoom 12) and a finite zoom
    // (mapZoom initial 12), so present/absent is discriminating.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    // With no sheet open and the live-zoom chip closed the readout is not on the map surface: it lives
    // inside the chip's panel.
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    expect(container.querySelector('.map-pixel-scale-readout')).toBeNull();
    // Opening the live-zoom chip mounts the readout (valid band + finite zoom).
    const chip = container.querySelector<HTMLButtonElement>('.map-live-zoom-chip');
    expect(chip, 'the live-zoom chip must exist').not.toBeNull();
    fireEvent.click(chip!);
    await waitFor(() => expect(container.querySelector('.map-pixel-scale-readout')).toBeTruthy());
    unmount();

    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    expect(document.querySelector('.map-pixel-scale-readout')).toBeNull();
  });

  it('the View chip is GONE and the Live-zoom chip alone opens and closes the panel', async () => {
    // The live-zoom chip is the only control for the panel (there is no separate View chip).
    // The assertion that matters is an absence, so it is made against the chip order as well as the DOM: a
    // tab that is gone from the tablist but still a member of MAP_CHIP_ORDER would leave aria-owns pointing
    // at nothing, which is a worse defect than the one being fixed.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());

    expect(MAP_CHIP_ORDER as readonly string[], 'status must not survive in the canonical order').not.toContain('status');
    expect(
      screen.queryByRole('tab', { name: /^(View|Status)$/i }),
      'no View/Status tab may remain in the tablist',
    ).toBeNull();

    // And the surviving control does the whole job on its own: open, then close.
    const chip = container.querySelector('.map-live-zoom-chip') as HTMLElement;
    expect(chip, 'the Live-zoom chip is now the sole control and must be present').toBeTruthy();
    expect(container.querySelector('.map-live-zoom-panel')).toBeNull();
    fireEvent.click(chip);
    expect(container.querySelector('.map-live-zoom-panel'), 'the chip opens the panel').toBeTruthy();
    expect(container.querySelectorAll('.map-live-zoom-panel'), 'exactly one panel, always').toHaveLength(1);
    fireEvent.click(chip);
    expect(container.querySelector('.map-live-zoom-panel'), 'and the same chip closes it').toBeNull();
    unmount();
  });

  // Removed tests that targeted the former View chip are not retargeted at the surviving chip: a test whose
  // subject has been deleted is not evidence of anything. What survives below: Escape, and the same-flush
  // test; both are properties of the Live-zoom chip itself, which is the sole control.

  it('Escape closes the panel — the behaviour the sheet used to provide for free', async () => {
    // Moving a feature between hosts silently drops whatever the old host provided for free. SheetHost handled
    // Escape; the chip panel never has. With one opener there is exactly one path to test.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    fireEvent.click(container.querySelector('.map-live-zoom-chip') as HTMLElement);
    expect(container.querySelector('.map-live-zoom-panel')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.map-live-zoom-panel'), 'Escape must close it').toBeNull();
    unmount();
  });

  it('NEGATIVE CONTROL for the Escape handler: a NON-Escape key closes nothing', async () => {
    // Without this, the test above passes for a handler that closes the panel on ANY keystroke.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    fireEvent.click(container.querySelector('.map-live-zoom-chip') as HTMLElement);
    expect(container.querySelector('.map-live-zoom-panel')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'a' });
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(container.querySelector('.map-live-zoom-panel'), 'only Escape may close it').toBeTruthy();
    unmount();
  });

  it('data-bl-panel-open and --luc-zone-bl-panel-top land in the SAME flush — no negative-shift frame', async () => {
    // setAttribute is synchronous and the first publish was inside setTimeout(0), so for one frame the selector
    // matched with the top unset. Its fallback is 0px, and the shift then computes 0 + 48 - attribution - 56, a
    // negative shift: the whole BL stack drops down, lane 0 landing over the attribution bar and under the open
    // panel. A fallback is part of a formula's contract, so the absent-input case must stay harmlessly positive.
    //
    // Asserted without advancing timers on purpose. jsdom gives no layout, so the value is 0px here and is not
    // the point; the point is that the property is present in the same flush as the attribute. If it is absent,
    // the CSS fallback runs, and that is the whole defect.
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    const mapContent = container.querySelector('.map-content') as HTMLElement;
    expect(mapContent, 'the carrier element must exist or this test proves nothing').toBeTruthy();
    expect(mapContent.hasAttribute('data-bl-panel-open'), 'closed: no attribute').toBe(false);

    fireEvent.click(container.querySelector('.map-live-zoom-chip') as HTMLElement);

    expect(mapContent.hasAttribute('data-bl-panel-open'), 'opening sets the attribute').toBe(true);
    expect(
      mapContent.style.getPropertyValue('--luc-zone-bl-panel-top'),
      'the TOP must be published in the same flush as the attribute — an unset top makes the shift NEGATIVE',
    ).not.toBe('');

    // And both properties leave together, or the next open computes against a panel that is gone.
    fireEvent.click(container.querySelector('.map-live-zoom-chip') as HTMLElement);
    expect(mapContent.hasAttribute('data-bl-panel-open')).toBe(false);
    expect(mapContent.style.getPropertyValue('--luc-zone-bl-panel-top'), 'stale top must not survive the close').toBe('');
    expect(mapContent.style.getPropertyValue('--luc-zone-bl-panel-height')).toBe('');
    unmount();
  });

  it('the REAL publisher emits 0px on one row and the difference on a wrap', async () => {
    // This drives the real publisher effect and reads the real published property off .map-content. (Asserting
    // arithmetic on detached zero-height elements would test nothing: the subject has to be invoked.)
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    const mapContent = container.querySelector('.map-content') as HTMLElement;
    const block = container.querySelector('.map-chip-zone--bl') as HTMLElement;
    expect(mapContent && block, 'both carriers must exist or this test proves nothing').toBeTruthy();

    // Presence first: the property must be set, which proves the effect ran at all. An absent value would
    // fall back to 0px in CSS and look identical to a correct single row.
    await waitFor(() => expect(mapContent.style.getPropertyValue('--luc-zone-bl-block-extra')).not.toBe(''));
    expect(
      mapContent.style.getPropertyValue('--luc-zone-bl-block-extra'),
      'a single-row block must publish exactly 0px — this is the guarantee that the accepted desktop geometry cannot move',
    ).toBe('0px');

    unmount();
  });

  it('NEGATIVE CONTROL: a WRAPPED block publishes its extra height — the publisher is not clamped to zero', async () => {
    // Without this, the test above passes for a publisher that emits '0px' unconditionally, which would satisfy
    // the one-row guarantee and leave the wrap fix dead.
    //
    // It drives the publisher through its mount-time path, not a synthetic re-publish: the re-publish path is
    // the ResizeObserver, which jsdom does not drive, and a control that fails because it poked a path the
    // environment does not run is evidence about the harness, not the subject. So the geometry is in place
    // before mount, and the initial publish computes the difference.
    const realRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function patched(this: Element) {
      if (this.classList?.contains('map-chip-zone--bl')) return { height: 54 } as DOMRect;
      if (this.parentElement?.classList?.contains('map-chip-zone--bl')
        && !this.classList?.contains('map-live-zoom-panel')) return { height: 24 } as DOMRect;
      return realRect.call(this);
    };
    try {
      const { container, unmount } = render(
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
      );
      await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
      const mapContent = container.querySelector('.map-content') as HTMLElement;
      await waitFor(() => {
        expect(
          mapContent.style.getPropertyValue('--luc-zone-bl-block-extra'),
          'a wrapped block (54px) over a 24px chip must publish 30px',
        ).toBe('30px');
      });
      unmount();
    } finally {
      Element.prototype.getBoundingClientRect = realRect;
    }
  });

  it('switch 3 (ZoomLevelIndicator/live-zoom chip): present on location surface, absent on overlay', async () => {
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-live-zoom-chip')).toBeTruthy());
    unmount();

    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    expect(document.querySelector('.map-live-zoom-chip')).toBeNull();
  });

  it('switch 4 (MapTimeFilterBar): folded into the time sheet on the location surface, absent on overlay', async () => {
    const { container, unmount } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    // No surface mount: the bar lives in the time sheet.
    expect(container.querySelector('.map-time-filter-bar')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
    await waitFor(() => expect(container.querySelector('.map-time-filter-bar')).toBeTruthy());
    unmount();

    render(<MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    expect(document.querySelector('.map-time-filter-bar')).toBeNull();
  });

  it('switch 4 retains the `beyond` suppression: MapTimeFilterBar absent from the time sheet when preflight.state === beyond', async () => {
    vi.mocked(getLocationPreflight).mockResolvedValue({
      est_bytes: 1,
      budget_bytes: 10,
      state: 'beyond',
      cell_count: 0,
      n_datasets: 4,
    } as any);
    const { container } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    await waitFor(() => expect(vi.mocked(getLocationPreflight)).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
    expect(container.querySelector('.map-time-filter-bar')).toBeNull();
  });
});

// Overlay data source: overlay mode issues no location-scoped request; getPolygonsOverlay is called with listId.

describe('overlay data source', () => {
  const square = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
    [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];

  const ovFeature = (
    location_id: number,
    load_order: number | null,
    name: string | null,
    coords: number[][],
  ) => ({
    location_id,
    load_order,
    name,
    status: 'ok',
    centroid_lat: null,
    centroid_lon: null,
    total_area_ha: 0,
    geometry_geojson: { type: 'Polygon', coordinates: [coords] } as any,
  });

  it('under surface=overlay, location-scoped endpoints are called ZERO times and getPolygonsOverlay is called with listId', async () => {
    // Positive control first: prove the spies actually record calls.
    vi.mocked(getLocationPreflight)('demo', 1);
    vi.mocked(getLocationDetail)('demo', 1);
    vi.mocked(getVizCells)('demo', {} as never);
    expect(getLocationPreflight).toHaveBeenCalledWith('demo', 1);
    expect(getLocationDetail).toHaveBeenCalledWith('demo', 1);
    expect(getVizCells).toHaveBeenCalledWith('demo', {} as never);
    vi.clearAllMocks();

    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [ovFeature(1, 1, 'A', square(0, 0, 10, 10))],
    } as any);

    const { unmount } = render(
      <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalledWith('demo'));

    // The overlay data source surfaces the list-surface MapLayers pane.
    await waitFor(() => expect(document.querySelectorAll('[data-testid="map-container"]').length).toBeGreaterThan(0));
    expect(document.querySelector('.map-legend')).toBeTruthy();

    unmount();

    expect(getLocationPreflight).toHaveBeenCalledTimes(0);
    expect(getLocationDetail).toHaveBeenCalledTimes(0);
    expect(getVizCells).toHaveBeenCalledTimes(0);
  });

  it('the same overlay surface renders with features and no analysis chrome', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [
        ovFeature(1, 1, 'A', square(0, 0, 10, 10)),
        ovFeature(2, 2, 'B', square(4, 4, 6, 6)),
      ],
    } as any);

    const { unmount } = render(
      <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(document.querySelectorAll('[data-testid="map-container"]').length).toBeGreaterThan(0));
    expect(document.querySelectorAll('.map-legend-item')).toHaveLength(2);
    // Overlay surface mounts NO analysis chrome (the four switches are absent).
    expect(document.querySelector('.zarr-master-toggle')).toBeNull();
    expect(document.querySelector('.map-pixel-scale-readout')).toBeNull();
    expect(document.querySelector('.map-live-zoom-chip')).toBeNull();
    expect(document.querySelector('.map-time-filter-bar')).toBeNull();
    unmount();
  });
});

// Overlay style scope: the three overlay-only rules live in MapOverlaySurface.css, scoped by
// [data-surface="overlay"]. MapView sets the attribute unconditionally on all three .map-overlay returns,
// the overlay dialog gets an accessible name mirroring the location pattern with a distinct id
// map-overlay-title, and the location surface receives none of the overlay-only rules; the negative
// control is rendered and matched, not asserted via an import absence.

