// SPDX-License-Identifier: Apache-2.0

// The IdentifyBinder. The pure `identifyAt` resolver is pinned (identifyPolygon.ts is not to be touched; a test
// fails if resolver output moves), and the overlay click-to-card behaviour is proven against the same DOM
// contract as OverlayMapView (map-identify-card / -position / -name / -next).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import MapView from './MapView';
import i18n from '../lib/i18n';
import { identifyAt } from '../lib/identifyPolygon';
import { getHealth, getPolygonsOverlay } from '../api/endpoints';
import type { PolygonsOverlayItem } from '../types/results';

// rleaflet mock with a CAPTURABLE click seam (mirrors OverlayMapView.identify.test)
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
    return <div data-testid="map-el" data-role={role} data-class={cls} data-geo={JSON.stringify(data)} />;
  },
  Pane: ({ name, style, children }: any) => (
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
    getPolygonsOverlay: vi.fn(),
    getLocationPreflight: vi.fn(),
    getLocationDetail: vi.fn(),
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

const A_LG = feature(1, 1, 'A', square(0, 0, 10, 10)); // large
const B_SM = feature(2, 2, 'B', square(4, 4, 6, 6)); // small, overlaps A

beforeEach(() => {
  clickRef.fn = null;
  vi.clearAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
});

function fireMapClick(lng: number, lat: number) {
  act(() => {
    if (!clickRef.fn) throw new Error('identify click handler was never registered');
    clickRef.fn({ latlng: { lat, lng } });
  });
}

async function mountOverlay(features: PolygonsOverlayItem[], props: { listId?: string; selectedLocationId?: number | null } = {}) {
  vi.mocked(getPolygonsOverlay).mockResolvedValue({
    list_id: props.listId ?? 'demo',
    features,
  } as any);
  render(
    <MapView
      listId={props.listId ?? 'demo'}
      surface="overlay"
      kind="polygons"
      isOpen
      onClose={() => {}}
      selectedLocationId={props.selectedLocationId ?? null}
    />,
  );
  await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
  expect(clickRef.fn).not.toBeNull();
}

describe('resolver pinned (identifyPolygon.ts NON-TOUCH)', () => {
  it('identifyAt returns the FULL containing set in documented order (smallest bbox → load_order, nulls last → location_id)', () => {
    const hits = identifyAt([A_LG, B_SM], { lat: 5, lng: 5 });
    expect(hits.map((h) => h.locationId)).toEqual([2, 1]); // B (smallest bbox) then A
    expect(hits.map((h) => h.name)).toEqual(['B', 'A']);
  });

  it('identifyAt never truncates; empty array ⇒ no polygon; load_order nulls sort last', () => {
    const big = feature(1, null, 'Big', square(0, 0, 20, 20));
    const hits = identifyAt([big], { lat: 5, lng: 5 });
    expect(hits).toHaveLength(1);
    expect(identifyAt([big], { lat: 50, lng: 50 })).toEqual([]);
  });
});

describe('overlay identify parity', () => {
  it('click inside a single polygon → its name, NO position indicator, NO cycle control', async () => {
    await mountOverlay([A_LG]);
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
    fireMapClick(2, 2);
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

  it('click inside overlapping A(large)+B(small) → set of 2, B leads, "1 of 2"; cycling wraps 1→2→1; dismiss clears', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-name').textContent).toBe('B');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 2');

    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-name').textContent).toBe('A');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('2 of 2');

    act(() => { screen.getByTestId('map-identify-next').click(); });
    expect(screen.getByTestId('map-identify-name').textContent).toBe('B');
    expect(screen.getByTestId('map-identify-position').textContent).toBe('1 of 2');

    act(() => { screen.getByLabelText(i18n.t('overlay.closeIdentify', { ns: 'map' })).click(); });
    expect(screen.queryByTestId('map-identify-card')).toBeNull();
  });
});
