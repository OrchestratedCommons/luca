// SPDX-License-Identifier: Apache-2.0

// The all-locations map's name card: "Zoom to location" and "Location details" act on the location the card shows.
// The mount and the click seam are those of MapView.identify.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import MapView from './MapView';
import i18n from '../lib/i18n';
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

async function mountOverlay(features: PolygonsOverlayItem[], props: { listId?: string; selectedLocationId?: number | null; jump?: Record<string, unknown> } = {}) {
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
      {...(props.jump ?? {})}
    />,
  );
  await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
  expect(clickRef.fn).not.toBeNull();
}

describe('all-locations name card: open the location', () => {
  it('without the jump props the card has neither button', async () => {
    await mountOverlay([A_LG, B_SM]);
    fireMapClick(5, 5);
    expect(screen.getByTestId('map-identify-card')).toBeTruthy();
    expect(screen.queryByTestId('map-identify-open-map')).toBeNull();
    expect(screen.queryByTestId('map-identify-open-details')).toBeNull();
  });

  it('both buttons act on the location the card shows, also after stepping to the next one', async () => {
    const onOpenLocationMap = vi.fn();
    const onOpenLocationDetails = vi.fn();
    await mountOverlay([A_LG, B_SM], { jump: { onOpenLocationMap, onOpenLocationDetails } });
    fireMapClick(5, 5);
    const zoom = screen.getByTestId('map-identify-open-map');
    expect(zoom.textContent).toBe(i18n.t('overlay.openLocationMap', { ns: 'map' }));
    expect(screen.getByTestId('map-identify-open-details').textContent)
      .toBe(i18n.t('overlay.openLocationDetails', { ns: 'map' }));
    fireEvent.click(zoom);
    expect(onOpenLocationMap.mock.calls[0][0]).toBe(2); // B, the smallest at this point
    fireEvent.click(screen.getByTestId('map-identify-next'));
    fireEvent.click(screen.getByTestId('map-identify-open-details'));
    expect(onOpenLocationDetails.mock.calls[0][0]).toBe(1);
  });

  it('only the handler that is passed gets a button', async () => {
    await mountOverlay([A_LG], { jump: { onOpenLocationDetails: vi.fn() } });
    fireMapClick(5, 5);
    expect(screen.queryByTestId('map-identify-open-map')).toBeNull();
    expect(screen.getByTestId('map-identify-open-details')).toBeTruthy();
  });
});
