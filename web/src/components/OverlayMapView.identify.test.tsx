// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import OverlayMapView from './OverlayMapView';
import i18n from '../lib/i18n';
import {
  getHealth,
  getListPreflight,
  getPolygonsOverlay,
  getExportPermission,
  getVizCells,
  postVizEnsure,
} from '../api/endpoints';
import type { PolygonsOverlayItem } from '../types/results';

// rleaflet mock with a CAPTURABLE click seam
// `useMapEvents` stores the handlers the identify subscriber registers, so a
// test can literally fire a Leaflet map click. The GeoJSON mock exposes class
// and geometry so we can assert WHICH polygon is the ACTIVE highlight.
const clickRef: { fn: ((e: any) => void) | null } = { fn: null };

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  GeoJSON: ({ data, style }: any) => {
    const cls = style?.className ?? '';
    const role = cls.includes('map-identify-highlight')
      ? 'identify-highlight'
      : cls.includes('map-selection-halo')
        ? 'selection'
        : cls.includes('map-aoi-boundary')
          ? 'aoi'
          : 'geojson';
    return (
      <div data-testid="map-el" data-role={role} data-class={cls} data-geo={JSON.stringify(data)} />
    );
  },
  Pane: ({ name, style, children }: any) => (
    // data-z surfaces the Leaflet pane z-index (paint order) so tests can assert
    // which layer paints above which. The identify highlight's pane must sit ABOVE
    // the parcels pane for the ACTIVE-in-popup to read as "on top".
    <div data-testid="pane" data-pane={name} data-z={style?.zIndex}>{children}</div>
  ),
  Rectangle: () => <div />,
  useMap: () => ({ fitBounds: vi.fn(), on: vi.fn(), off: vi.fn(), getZoom: () => 12 }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  useMapEvents: (handlers: any) => {
    clickRef.fn = handlers?.click ?? null;
    return { getZoom: () => 12 };
  },
}));

vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    configured: false,
    key: null,
    message: null,
    providers: [],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getListPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
    getExportPermission: vi.fn(),
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});

// Fixtures
const square = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
  [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];

function feature(
  location_id: number,
  load_order: number | null,
  name: string | null,
  coords: number[][],
): PolygonsOverlayItem {
  return {
    location_id,
    load_order,
    name,
    status: 'ok',
    centroid_lat: null,
    centroid_lon: null,
    total_area_ha: 0,
    geometry_geojson: { type: 'Polygon', coordinates: [coords] } as any,
  };
}

const A_LG = feature(1, 1, 'A', square(0, 0, 10, 10));   // large
const B_SM = feature(2, 2, 'B', square(4, 4, 6, 6));     // small, overlaps A

beforeEach(() => {
  clickRef.fn = null;
  vi.clearAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getListPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 1,
    n_datasets: 1,
  });
});

/** Fire a raw Leaflet map click at lng/lat. */
function fireMapClick(lng: number, lat: number) {
  act(() => {
    if (!clickRef.fn) throw new Error('identify click handler was never registered');
    clickRef.fn({ latlng: { lat, lng } });
  });
}

/** Render the overlay with the given features, resolve the overlay fetch, and
 *  wait until the map pane (identify click seam) is live. */
async function mountOverlay(
  features: PolygonsOverlayItem[],
  props: { listId?: string; selectedLocationId?: number | null } = {},
) {
  vi.mocked(getPolygonsOverlay).mockResolvedValue({
    list_id: props.listId ?? 'demo',
    features,
  } as any);

  const utils = render(
    <OverlayMapView
      listId={props.listId ?? 'demo'}
      kind="polygons"
      isOpen
      onClose={() => {}}
      selectedLocationId={props.selectedLocationId ?? null}
    />,
  );

  await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
  expect(clickRef.fn).not.toBeNull();
  return utils;
}

describe('OverlayMapView · click-to-identify (mounted)', () => {
  it('click inside a single polygon → its name, NO position indicator, NO cycle control', async () => {
    await mountOverlay([A_LG]);
    expect(screen.queryByTestId('map-identify-card')).toBeNull();

    fireMapClick(2, 2); // inside A only

    expect(screen.getByTestId('map-identify-card')).toBeTruthy();
    expect(screen.getByTestId('map-identify-name').textContent).toBe('A');
    expect(screen.queryByTestId('map-identify-position')).toBeNull();
    expect(screen.queryByTestId('map-identify-next')).toBeNull();
  });

  it('click outside every polygon → no card', async () => {
    await mountOverlay([A_LG]);
    fireMapClick(50, 50);
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });

  it('click inside a hole → the holed polygon is not identified, no card', async () => {
    const holed = feature(1, 1, 'Holey', square(0, 0, 10, 10));
    (holed.geometry_geojson as any).coordinates = [square(0, 0, 10, 10), square(4, 4, 6, 6)];
    await mountOverlay([holed]);
    fireMapClick(5, 5); // inside the hole
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });

  it('click inside overlapping A(large)+B(small) → set of 2, B leads, indicator "1 of 2"', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5); // inside both
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();
    expect(screen.getByTestId('map-identify-name').textContent).toBe('B'); // smallest bbox first
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 2');
  });
});

describe('OverlayMapView · CYCLE-ALL', () => {
  it('two overlapping polygons — BOTH names reachable by cycling, wrapping, indicator, exact name set', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);

    // step 1: B, 1 of 2
    expect(screen.getByTestId('map-identify-name').textContent).toBe('B');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 2');

    // step 2: A, 2 of 2
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-name').textContent).toBe('A');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('2 of 2');

    // step 3: wraps back to B, 1 of 2
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-name').textContent).toBe('B');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 2');

    // Across a full cycle the SET of names is exactly {A,B}
    fireMapClick(5, 5);
    const seen = new Set<string>();
    seen.add(screen.getByTestId('map-identify-name').textContent as string);
    act(() => { screen.getByTestId('map-identify-next').click(); });
    seen.add(screen.getByTestId('map-identify-name').textContent as string);
    expect([...seen].sort()).toEqual(['A', 'B']);
  });

  it('three overlapping polygons — all three reachable, indicator 1 of 3 … 3 of 3 (not hard-wired to two)', async () => {
    const mid = feature(3, 3, 'Mid', square(3, 3, 7, 7)); // between A and B sizes
    await mountOverlay([A_LG, B_SM, mid]);
    fireMapClick(5, 5); // inside all three

    const order: string[] = [];
    order.push(screen.getByTestId('map-identify-name').textContent as string);
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 3');
    act(() => { screen.getByTestId('map-identify-next').click(); });
    order.push(screen.getByTestId('map-identify-name').textContent as string);
    expect(screen.getByTestId('map-identify-position').textContent).toBe('2 of 3');
    act(() => { screen.getByTestId('map-identify-next').click(); });
    order.push(screen.getByTestId('map-identify-name').textContent as string);
    expect(screen.getByTestId('map-identify-position').textContent).toBe('3 of 3');
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 3');

    expect([...new Set(order)].sort()).toEqual(['A', 'B', 'Mid']);
  });

  it('negative control: position indicator and next control ABSENT for a single-hit click', async () => {
    await mountOverlay([A_LG]);
    fireMapClick(2, 2);
    expect(screen.getByTestId('map-identify-name').textContent).toBe('A');
    expect(screen.queryByTestId('map-identify-position')).toBeNull();
    expect(screen.queryByTestId('map-identify-next')).toBeNull();
  });
});

describe('OverlayMapView · ACTIVE-in-popup highlight', () => {
  const highlightGeoJSON = () => {
    const els = screen.queryAllByTestId('map-el').filter((el) =>
      (el.getAttribute('data-role') || '') === 'identify-highlight',
    );
    return els;
  };

  it('RED witness: with two overlapping polygons, active highlight follows the cycle so #2 is highlighted — not #1', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5); // set = [B(smallest, idx 0), A(idx 1)]

    // Before cycling, index 0 = B is highlighted.
    let hl = highlightGeoJSON();
    expect(hl).toHaveLength(1);
    expect(hl[0].getAttribute('data-geo')).toBe(JSON.stringify(B_SM.geometry_geojson));

    // Cycle to #2 (index 1 = A). The highlight MUST move to A atomically with the name.
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-name').textContent).toBe('A');
    hl = highlightGeoJSON();
    expect(hl).toHaveLength(1);
    expect(hl[0].getAttribute('data-geo')).toBe(JSON.stringify(A_LG.geometry_geojson));
  });

  it('dismissing the popup clears the active highlight (no orphaned highlight)', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);
    expect(highlightGeoJSON()).toHaveLength(1);
    act(() => { screen.getByLabelText(i18n.t('overlay.closeIdentify', { ns: 'map' })).click(); });
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
    expect(highlightGeoJSON()).toHaveLength(0);
  });

  it('paint-order: the ACTIVE-in-popup highlight pane paints ABOVE the normal boundaries and above the selection halo', async () => {
    await mountOverlay([A_LG, B_SM], { selectedLocationId: 1 });
    fireMapClick(5, 5); // active = B

    const paneZ = (name: string) => {
      const el = screen.queryAllByTestId('pane').find((p) => p.getAttribute('data-pane') === name);
      return el ? Number(el.getAttribute('data-z')) : null;
    };

    const parcelsZ = paneZ('luc-parcels');
    const selectionZ = paneZ('luc-selection');
    const highlightZ = paneZ('luc-identify-highlight');

    // The identify highlight MUST paint strictly above the parcels (normal
    // boundary) and above the selection halo, or the user cannot tell WHICH
    // boundary the card is naming. This assertion goes RED if the highlight is
    // rendered in a lower/equal pane — it is not a cosmetic check.
    expect(parcelsZ).not.toBeNull();
    expect(highlightZ).not.toBeNull();
    expect(highlightZ as number).toBeGreaterThan(parcelsZ as number);
    expect(highlightZ as number).toBeGreaterThan(selectionZ as number);
  });

  it('the identify highlight is distinct from the selection halo (no collision of the three states)', async () => {
    await mountOverlay([A_LG, B_SM], { selectedLocationId: 1 });
    fireMapClick(5, 5);

    // selectedLocationId=1 → one selection halo for A; index 0 = B → identify highlight for B.
    const halos = screen.queryAllByTestId('map-el').filter((el) =>
      (el.getAttribute('data-role') || '') === 'selection');
    expect(halos).toHaveLength(1);
    expect(halos[0].getAttribute('data-class')).toContain('map-selection-halo');

    const highlights = highlightGeoJSON();
    expect(highlights).toHaveLength(1);
    expect(highlights[0].getAttribute('data-class')).toContain('map-identify-highlight');

    // Distinct classNames prove the two boundary states are separate visuals.
    expect(highlights[0].getAttribute('data-class')).not.toContain('map-selection-halo');
    // Paint order is asserted separately in the paint-order test above,
    // which does NOT depend on this class-name check to fail on wrong stacking.
  });
});

describe('OverlayMapView · stale card & cycle position', () => {
  it('clicking empty space clears the card', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();
    fireMapClick(50, 50);
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });

  it('a new click resets the cycle position to "1 of n" for the new set (no stale 3 of 3)', async () => {
    const mid = feature(3, 3, 'Mid', square(3, 3, 7, 7));
    // Two distinct overlap regions: one with 3 polygons, one with a single polygon.
    const C = feature(4, 4, 'C', square(20, 20, 30, 30));
    await mountOverlay([A_LG, B_SM, mid, C]);

    // Point in the 3-polygon cluster.
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 3');
    act(() => { screen.getByTestId('map-identify-next').click(); });
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-position').textContent).toBe('3 of 3');

    // New click on a single polygon → fresh set, reset to 1 of 1 (no indicator).
    fireMapClick(25, 25);
    expect(screen.getByTestId('map-identify-name').textContent).toBe('C');
    expect(screen.queryByTestId('map-identify-position')).toBeNull();
  });

  it('changing listId clears the card', async () => {
    vi.mocked(getPolygonsOverlay)
      .mockResolvedValueOnce({ list_id: 'A', features: [A_LG, B_SM] } as any)
      .mockResolvedValueOnce({ list_id: 'B', features: [C_ALT] } as any);

    const { rerender } = render(
      <OverlayMapView listId="list-a" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();

    rerender(<OverlayMapView listId="list-b" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });

  it('closing and reopening the overlay shows no card', async () => {
    const { rerender } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();

    rerender(<OverlayMapView listId="demo" kind="polygons" isOpen={false} onClose={() => {}} />);
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
    expect(screen.queryByTestId('map-container')).toBeNull();

    vi.mocked(getPolygonsOverlay).mockResolvedValue({ list_id: 'demo', features: [A_LG, B_SM] } as any);
    rerender(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });
});

describe('OverlayMapView · absence checks', () => {
  it('NO zarr request over the whole open→click→close lifecycle, with a positive control', async () => {
    // Positive control first: prove the spies actually record a computing-surface
    // call. Without this, a zero proves only that the spy never worked. BOTH spies are exercised:
    // the postVizEnsure zero below needs its OWN positive control, not the cells spy's.
    vi.mocked(getVizCells)('demo', {} as never);
    vi.mocked(postVizEnsure)('demo', 5, 8);
    expect(getVizCells).toHaveBeenCalledWith('demo', {} as never);
    expect(postVizEnsure).toHaveBeenCalledWith('demo', 5, 8);
    vi.clearAllMocks();

    const { rerender } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();
    rerender(<OverlayMapView listId="demo" kind="polygons" isOpen={false} onClose={() => {}} />);

    // The perusal surface triggers zero grid-store calls.
    expect(getVizCells).toHaveBeenCalledTimes(0);
    expect(postVizEnsure).toHaveBeenCalledTimes(0);
  });

  it('getExportPermission is never called by this surface', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);
    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(vi.mocked(getExportPermission)).toHaveBeenCalledTimes(0);
  });

  it('unnamed location renders the (unnamed) i18n fallback', async () => {
    const noName = feature(1, 1, null, square(0, 0, 10, 10));
    await mountOverlay([noName]);
    fireMapClick(2, 2);
    expect(screen.getByTestId('map-identify-name').textContent).toBe(
      i18n.t('overlay.unnamedLocation', { ns: 'map' }),
    );
  });
});

// standalone helper fixture referenced above
const C_ALT = feature(7, 7, 'C-alt', square(20, 20, 30, 30));
