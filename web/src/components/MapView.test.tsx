// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resolveTileStatus, selectTileStatusWriteBaseSlot } from './MapView';
import { screenMetresPerPixel, PROJECTION_M_PER_PX_Z0_DEFAULT } from '../lib/renderBands';
import type { AppMeta } from '../types/results';
import { MetaValueProvider } from '../lib/meta';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap } from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { probeTileFailure } from '../lib/basemapProbe';
import i18n from '../lib/i18n';
import { MapView, TILE_A, TILE_B, TILE_A_VIEWPORT, TILE_B_VIEWPORT, leafletMockState, overlayClickRef, selectBandOverride, postLoc, alertsLoc } from './MapView.testSupport';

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

describe('MapView i18n extraction', () => {
  it('renders extracted map view strings via i18n', () => {
    render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={[2018]} />,
    );

    // postLoc.name === 'Loc', so the banner is the named title.
    expect(screen.getByText(i18n.t('view.titleNamed', { ns: 'map', name: 'Loc' }))).toBeTruthy();
  });
});

describe('MapView location-name banner', () => {
  it('names the selected location for a Post2020Row', () => {
    const loc = { ...postLoc, name: 'Farm 21072' };
    render(
      <MapView listId="demo" location={loc} isOpen onClose={() => {}} lossYears={[2018]} />,
    );

    const h2 = document.getElementById('map-view-title')!;
    expect(h2.textContent).toContain('Farm 21072');
    // The title carries the name and, when the list has one, the row's order number after it
    expect(h2.textContent!.startsWith(i18n.t('view.titleNamed', { ns: 'map', name: 'Farm 21072' }))).toBe(true);
  });

  it('names the selected location for an AlertsRow', () => {
    render(
      <MapView
        listId="demo"
        location={alertsLoc}
        isOpen
        onClose={() => {}}
        alertRange={{ start: '2020-01-01', end: '2020-12-31' }}
      />,
    );

    expect(screen.getByText(i18n.t('view.titleNamed', { ns: 'map', name: 'AlertLoc' }))).toBeTruthy();
  });

  it('absent name preserves the bare title exactly', () => {
    const loc = { ...postLoc, name: null };
    render(
      <MapView listId="demo" location={loc} isOpen onClose={() => {}} lossYears={[2018]} />,
    );

    expect(screen.getByText(i18n.t('view.title', { ns: 'map' }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('view.titleNamed', { ns: 'map', name: 'Loc' }))).toBeNull();
  });

  it('a blank (whitespace-only) name is treated as absent', () => {
    const loc = { ...postLoc, name: '   ' };
    render(
      <MapView listId="demo" location={loc} isOpen onClose={() => {}} lossYears={[2018]} />,
    );

    expect(screen.getByText(i18n.t('view.title', { ns: 'map' }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('view.titleNamed', { ns: 'map', name: 'Loc' }))).toBeNull();
  });
});

describe('MapView modal header and dialog accessibility', () => {
  it('renders the location name inside the map header h2 when present', () => {
    render(
      <MapView
        listId="demo"
        location={{ ...postLoc, name: 'Fazenda São João' }}
        isOpen
        onClose={() => {}}
      />,
    );

    const h2 = screen.getByText(i18n.t('view.titleNamed', { ns: 'map', name: 'Fazenda São João' }));
    expect(h2.tagName).toBe('H2');
    expect(h2.id).toBe('map-view-title');
    expect(h2.textContent).toContain('Fazenda São João');
  });

  it('does not render the header subject for null/blank names and still shows the map title', () => {
    const { rerender } = render(
      <MapView
        listId="demo"
        location={{ ...postLoc, name: null }}
        isOpen
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('map-header-subject')).toBeNull();
    expect(screen.getByText(i18n.t('view.title', { ns: 'map' }))).toBeTruthy();

    rerender(
      <MapView
        listId="demo"
        location={{ ...postLoc, name: '   ' }}
        isOpen
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('map-header-subject')).toBeNull();
    expect(screen.getByText(i18n.t('view.title', { ns: 'map' }))).toBeTruthy();
  });

  it('exposes a named close button and retains close behavior', () => {
    const onClose = vi.fn();
    render(
      <MapView
        listId="demo"
        location={{ ...postLoc, name: 'Fazenda São João' }}
        isOpen
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: i18n.t('overlay.closeMap', { ns: 'map' }) }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('marks the overlay as a named dialog that includes the location name', () => {
    render(
      <MapView
        listId="demo"
        location={{ ...postLoc, name: 'Fazenda São João' }}
        isOpen
        onClose={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('map-view-title');
    expect(dialog.getAttribute('aria-label')).toBeNull();
    expect(dialog.textContent).toContain('Fazenda São João');
    expect(screen.getByRole('dialog', {
      name: /Fazenda São João/i,
    })).toBeTruthy();
    expect(screen.getByRole('dialog', {
      name: new RegExp(i18n.t('view.title', { ns: 'map' }), 'i'),
    })).toBeTruthy();
  });
});

describe('MapView css z-index invariants', () => {
  it('keeps key-box z-index 900 and basemap menu z-index 950 unchanged', () => {
    const layersCss = readFileSync(resolve(__dirname, '../styles/MapLayers.css'), 'utf8');
    const mapKey = layersCss.match(/\.map-key\s*\{([^}]+)\}/);
    expect(mapKey).toBeTruthy();
    expect(mapKey![1]).toMatch(/z-index\s*:\s*900/);

    const mapCss = readFileSync(resolve(__dirname, '../styles/MapView.css'), 'utf8');
    const menu = mapCss.match(/\.basemap-selector-menu\s*\{([^}]+)\}/);
    expect(menu).toBeTruthy();
    const z = parseInt(menu![1].match(/z-index\s*:\s*(\d+)/)![1], 10);
    expect(z).toBe(950);
  });
});

describe('MapView tile-status model boundary', () => {
  it('absence, empty-findings, stale epoch, and viewport filtering resolve correctly', () => {
    const readStatus = resolveTileStatus as unknown as (
      slot: {
        epoch: number;
        findings: Record<string, { coords: { z: number; x: number; y: number } | null; hasLoaded: boolean; hasError: boolean; hasNoCoverage: boolean }>;
      } | undefined,
      epoch: number,
      viewport: { south: number; west: number; north: number; east: number } | null,
    ) => string;

    expect(readStatus(undefined, 4, TILE_A_VIEWPORT)).toBe('unknown');
    expect(readStatus({ epoch: 4, findings: {} }, 4, TILE_A_VIEWPORT)).toBe('unknown');
    expect(readStatus({
      epoch: 3,
      findings: {
        ["10/341/520"]: { coords: TILE_A, hasLoaded: true, hasError: false, hasNoCoverage: false },
      },
    }, 4, TILE_A_VIEWPORT)).toBe('unknown');
    expect(readStatus({
      epoch: 4,
      findings: {
        ["10/341/520"]: { coords: TILE_A, hasLoaded: false, hasError: false, hasNoCoverage: true },
      },
    }, 4, TILE_B_VIEWPORT)).toBe('unknown');
    expect(readStatus({
      epoch: 4,
      findings: {
        ["10/341/520"]: { coords: TILE_A, hasLoaded: true, hasError: false, hasNoCoverage: false },
      },
    }, 4, TILE_A_VIEWPORT)).toBe('ok');
  });

  it('stale write against newer slot is dropped', () => {
    const previous = {
      epoch: 8,
      findings: {
        ["10/341/520"]: { coords: TILE_A, hasLoaded: false, hasError: true, hasNoCoverage: false },
      },
    };
    const slot = selectTileStatusWriteBaseSlot(previous, 7);
    expect(slot).toBeNull();
  });

  it('newer-visit first write on older slot uses a fresh slot', () => {
    const previous = {
      epoch: 4,
      findings: {
        ["10/341/520"]: { coords: TILE_A, hasLoaded: false, hasError: true, hasNoCoverage: false },
      },
    };
    const slot = selectTileStatusWriteBaseSlot(previous, 5);
    expect(slot).toEqual({ epoch: 5, findings: {} });
  });

  it('first write for unseen key lands with empty epoch-tagged slot', () => {
    const slot = selectTileStatusWriteBaseSlot(undefined, 11);
    expect(slot).toEqual({ epoch: 11, findings: {} });
  });

  it('unclassifiable prior epoch does not fall into drop path', () => {
    const slot = selectTileStatusWriteBaseSlot(
      {
        epoch: Number.NaN as unknown as number,
        findings: {
          ["10/341/520"]: { coords: TILE_A, hasLoaded: true, hasError: true, hasNoCoverage: true },
        },
      },
      12,
    );
    expect(slot).toEqual({ epoch: 12, findings: {} });
  });
});

describe('MapView source guards', () => {
  it('contains no mapKind or alert_area_ha row-shape fork expression', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf-8');
    expect(src).toMatch(/<MapTimeFilterBar/);
    expect(src).not.toMatch(/\bmapKind\b/);
    expect(src).not.toMatch(/["']alert_area_ha["']\s*in\s+location/);
  });

});

// Props union and null-safety sweep. These tests are additions only: the assertions above are untouched.

describe('overlay surface renders with no location', () => {
  it('renders surface=overlay, kind=polygons, isOpen, and NO location prop without throwing', () => {
    expect(() =>
      render(
        <MapView
          listId="demo"
          surface="overlay"
          kind="polygons"
          isOpen
          onClose={() => {}}
        />,
      ),
    ).not.toThrow();
    // The map overlay dialog mounts (the null-safe sites did not throw).
    expect(document.querySelector('.map-overlay')).toBeTruthy();
  });

  it('renders surface=overlay with a selectedLocationId without throwing', () => {
    expect(() =>
      render(
        <MapView
          listId="demo"
          surface="overlay"
          kind="polygons"
          selectedLocationId={7}
          isOpen
          onClose={() => {}}
        />,
      ),
    ).not.toThrow();
    expect(document.querySelector('.map-overlay')).toBeTruthy();
  });
});

describe('census hygiene', () => {
  it('the two binding-only dependency arrays are untouched', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf8');
    const bindingOnly = src.match(/\}, \[location\]\);/g);
    expect(bindingOnly).toHaveLength(2);
  });

  it('no bare `in location` site survives without a presence conjunct or null guard', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf8');
    const lines = src.split('\n');
    const bad: string[] = [];
    lines.forEach((line, idx) => {
      if (!/'[^']+' in location/.test(line)) return;
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
      if (!/location\s*!=\s*null\s*&&/.test(line) && !/\|\|\s*location\s*==\s*null/.test(line)) {
        bad.push(`${idx + 1}: ${trimmed}`);
      }
    });
    expect(bad).toEqual([]);
  });

  it('the protected deref forms are present at the census classes', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf8');
    // Dependency arrays: optional chaining at the dereference.
    expect(src).toMatch(/\}, \[isOpen, location\?\.location_id, listId\]\);/);
    expect(src).toMatch(/\}, \[isOpen, location\?\.location_id, lossYears, alertRange, effectiveAlertsWindow\]\);/);
    expect(src).toMatch(/\}, \[listId, location\?\.location_id, isOpen, preflightRetry\]\);/);
    // Render sites: presence conjunct at the first; optional chaining at the next three.
    expect(src).toMatch(/location\s*!=\s*null\s*&& 'centroid_lat' in location && 'centroid_lon' in location/);
    expect(src).toMatch(/extentSettledLocationId === location\?\.location_id/);
    // Optional chaining at the name reads; presence conjunct at the last.
    expect(src).toMatch(/location\?\.name\?\.trim\(\)/);
    expect(src).toMatch(/hasValidCoords && location\s*!=\s*null\s*&& 'centroid_lat' in location/);
    // Head-of-body guards.
    expect(src).toMatch(/if \(surface === 'overlay' \|\| location == null\) return;/);
  });
});

// The four chrome switches are individually conditional, each exercised in both states, per switch and
// never aggregated. The fourth retains its `beyond` suppression (conjoined, never replaced).

describe('THE OPERAND SWEEP: every parameter of screenMetresPerPixel is carried by the real wiring', () => {
  const Z0 = PROJECTION_M_PER_PX_Z0_DEFAULT;

  function screenText(): string {
    const readout = document.querySelector('.map-pixel-scale-readout');
    return readout?.textContent ?? '';
  }

  async function openStatus() {
    const { container } = render(
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-overlay')).toBeTruthy());
    // The readout is a function of the settled grid answer, so wait for the vizgrid request before reading it.
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    // open the live-zoom chip panel (the readout lives in the BL chip).
    const chip = container.querySelector<HTMLButtonElement>('.map-live-zoom-chip');
    expect(chip, 'the live-zoom chip must exist').not.toBeNull();
    fireEvent.click(chip!);
    await waitFor(() => expect(document.querySelector('.map-live-zoom-panel .map-pixel-scale-readout')).toBeTruthy());
    return { container, unmount: () => container.remove() };
  }

  it('the enumeration IS the control: screenMetresPerPixel.length === 3 (a 4th operand cannot be added silently)', () => {
    expect(screenMetresPerPixel.length).toBe(3);
  });

  it('BASELINE — z12, lat 0, default projection renders ~38 m per screen pixel', async () => {
    leafletMockState.zoom = 12;
    leafletMockState.center = { lat: 0, lng: 0 };
    const { unmount } = await openStatus();
    expect(screenText()).toContain('~38 m per screen pixel');
    unmount();
  });

  it('ZOOM ARM — stepping z12→z11 via zoomend DOUBLES the figure (ratio 2 per level decrement), from ~38 to ~76', async () => {
    leafletMockState.zoom = 12;
    leafletMockState.center = { lat: 0, lng: 0 };
    const { unmount } = await openStatus();
    expect(screenText()).toContain('~38 m per screen pixel');
    // Fire zoomend to z11.
    leafletMockState.zoom = 11;
    leafletMockState.handlers.zoomend?.();
    await waitFor(() => expect(screenText()).toContain('~76 m per screen pixel'));
    // Assert the ratio is 2, within the module's tolerance, never the literal only.
    const r = screenMetresPerPixel(11, 0, Z0) / screenMetresPerPixel(12, 0, Z0);
    expect(Math.abs(r - 2)).toBeLessThan(1e-5);
    unmount();
  });

  it('LATITUDE ARM — moving lat 0→60 via moveend halves the figure (tracks cos(60°)), from ~38 to ~19', async () => {
    leafletMockState.zoom = 12;
    leafletMockState.center = { lat: 0, lng: 0 };
    const { unmount } = await openStatus();
    expect(screenText()).toContain('~38 m per screen pixel');
    leafletMockState.center = { lat: 60, lng: 0 };
    leafletMockState.handlers.moveend?.();
    await waitFor(() => expect(screenText()).toContain('~19 m per screen pixel'));
    const r = screenMetresPerPixel(12, 60, Z0) / screenMetresPerPixel(12, 0, Z0);
    // cos(60°) is 0.5000000000000001 in IEEE-754 — ratio within 1e-5, never toBe.
    expect(Math.abs(r - 0.5)).toBeLessThan(1e-5);
    unmount();
  });

  it('PROJECTION ARM — a non-default projection via /api/meta scales the figure at the real mount, ~24 ≠ ~38', async () => {
    // The default-projection baseline: z12, lat 0 gives ~38 m per screen pixel.
    const defaultScreen = screenMetresPerPixel(12, 0, PROJECTION_M_PER_PX_Z0_DEFAULT);
    expect(defaultScreen).toBeCloseTo(38.21851318359375, 10);
    // The /api/meta-projected value (100000) is computed from the same relation, not a copied literal.
    expect(screenMetresPerPixel(12, 0, 100000)).toBeCloseTo(24.4140625, 10);
    // The two are distinct: the projection arm discriminates.
    expect(Math.abs(screenMetresPerPixel(12, 0, 100000) - defaultScreen)).toBeGreaterThan(5);

    // Mount with a non-default projection: the panel reads renderBandsSurface.projectionMPerPxZ0
    // (= meta.projection_m_per_px_z0 ?? DEFAULT), so supplying a meta payload of 100000 drives the figure to
    // ~24 through the real wiring, not the pure function. A build reading the default constant instead
    // renders ~38 and fails this assertion.
    const meta: AppMeta = {
      loss_years: [2018],
      driver_keys: [],
      driver_labels: {},
      none_floor_ha: 0.09,
      mixed_threshold: 0.05,
      show_eudr_badge: false,
      projection_m_per_px_z0: 100000,
      units: {},
    };
    leafletMockState.zoom = 12;
    leafletMockState.center = { lat: 0, lng: 0 };
    render(
      <MetaValueProvider value={meta}>
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} />
      </MetaValueProvider>,
    );
    await waitFor(() => expect(document.querySelector('.map-overlay')).toBeTruthy());
    const chip = document.querySelector<HTMLButtonElement>('.map-live-zoom-chip');
    expect(chip, 'the live-zoom chip must exist').not.toBeNull();
    fireEvent.click(chip!);
    await waitFor(() => expect(document.querySelector('.map-live-zoom-panel .map-pixel-scale-readout')).toBeTruthy());
    const text = document.querySelector('.map-live-zoom-panel .map-pixel-scale-readout')!.textContent ?? '';
    // The projected figure is ~24, not the default ~38 (the discriminator).
    expect(text).toContain('~24 m per screen pixel');
    expect(text).not.toContain('~38 m per screen pixel');
  });
});

