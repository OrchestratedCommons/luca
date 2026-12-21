// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import OverlayMapView from './OverlayMapView';
import i18n from '../lib/i18n';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { setMapLayer } from '../lib/prefs';
import { getHealth, getListPreflight, getPolygonsOverlay, getVizCells, postVizEnsure } from '../api/endpoints';

const timeline: string[] = [];

vi.mock('../lib/rleaflet', async () => {
  const { useEffect } = await import('react');

  return {
    MapContainer: ({ children }: any) => {
      useEffect(() => {
        timeline.push('map:mount');
      }, []);
      return <div data-testid="map-container">{children}</div>;
    },
    TileLayer: ({ url }: any) => {
      useEffect(() => {
        timeline.push(`tile:${url}`);
      }, [url]);
      return <div data-testid="tile-layer" data-url={url} />;
    },
    GeoJSON: () => <div data-testid="geojson" />,
    Circle: () => <div data-testid="circle" />,
    Pane: ({ name, children }: any) => <div data-testid="pane" data-pane={name}>{children}</div>,
    Rectangle: () => <div data-testid="rectangle" className="map-composite-cell" />,
    useMap: () => ({ fitBounds: vi.fn() }),
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    // Inert stub: the identify subscriber subscribes via useMapEvents but must stay inert
    // (never fires, never crashes) when the seam is discarded, as it is here under the
    // register/component mocks that ignore handlers.
    useMapEvents: () => ({ getZoom: () => 12 }),
  };
});

vi.mock('leaflet', () => ({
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

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getListPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});

const tileMounts = () => timeline.filter((entry) => entry.startsWith('tile:'));

function deferredOverlay(features: any[]) {
  let release!: () => void;
  const promise = new Promise((resolve) => {
    release = () => resolve({ list_id: 'demo', features });
  });
  return { promise, release };
}

beforeEach(() => {
  timeline.length = 0;
  vi.clearAllMocks();
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getListPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 1,
    n_datasets: 1,
  });
  vi.mocked(getPolygonsOverlay).mockResolvedValue({
    list_id: 'demo',
    features: [{
      location_id: 1,
      load_order: 1,
      name: 'Poly',
      status: 'ok',
      centroid_lat: 1,
      centroid_lon: 2,
      total_area_ha: 10,
      sbtn_loss_ha: 1,
      jrc_loss_ha: 0,
      geometry_geojson: {
        type: 'Polygon',
        coordinates: [[[67.2, 48.0], [67.4, 48.0], [67.4, 48.2], [67.2, 48.2], [67.2, 48.0]]],
      },
    }],
  } as any);
});

describe('OverlayMapView', () => {
  it('does not call the grid-store routes and mounts no composite-grid pane', async () => {
    const { container } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());
    expect(getVizCells).toHaveBeenCalledTimes(0);
    expect(postVizEnsure).toHaveBeenCalledTimes(0);
    expect(container.querySelector('[data-pane="luc-composite-grid"]')).toBeNull();
    expect(container.querySelector('.map-composite-cell')).toBeNull();
  });

  it('names the overlay surface INDIVIDUALLY and asserts its rail inside its own .map-container', async () => {
    const { container } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(container.querySelector('.map-rail')).not.toBeNull());
    const mapContainer = container.querySelector('.map-container');
    expect(mapContainer, 'overlay surface must render a .map-container').not.toBeNull();
    // Scoped to this surface's own mount, never document-wide.
    expect(mapContainer!.querySelector('.map-rail'), 'overlay .map-container must contain the rail').not.toBeNull();
  });

  it('value-locks extracted overlay localization strings', () => {
    expect(i18n.t('overlay.polygonsTitle', { ns: 'map' })).toBe('Polygons — all locations');
    expect(i18n.t('overlay.closeMap', { ns: 'map' })).toBe('Close map');
    expect(i18n.t('overlay.loadingOverlay', { ns: 'map' })).toBe('Loading overlay…');
    expect(i18n.t('overlay.noMappable', { ns: 'map' })).toBe('No mappable locations in this list.');
    expect(i18n.t('overlay.invalidBounds', { ns: 'map' })).toBe('Locations found, but map bounds are invalid and cannot be displayed.');
  });

  it('renders localized overlay title and close button labels', async () => {
    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());
    expect(screen.getByText(i18n.t('overlay.polygonsTitle', { ns: 'map' }))).toBeTruthy();
    expect(screen.getByLabelText(i18n.t('overlay.closeMap', { ns: 'map' }))).toBeTruthy();
  });

  it('renders localized loading message while overlay fetch is in flight', async () => {
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 1,
      budget_bytes: 10,
      state: 'within',
      cell_count: 1,
      n_datasets: 1,
    });
    vi.mocked(getPolygonsOverlay).mockReturnValue(new Promise(() => {}) as any);

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText(i18n.t('overlay.loadingOverlay', { ns: 'map' }))).toBeTruthy();
    });
  });

  it('renders localized empty-state message when overlay has no mappable features', async () => {
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 1,
      budget_bytes: 10,
      state: 'within',
      cell_count: 1,
      n_datasets: 1,
    });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [],
    } as any);

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText(i18n.t('overlay.noMappable', { ns: 'map' }))).toBeTruthy();
    });
  });

  it('all-null geometry renders terminal empty-state copy (no world-view fallback)', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'Null Poly',
        status: 'ok',
        centroid_lat: null,
        centroid_lon: null,
        total_area_ha: 1,
        geometry_geojson: null,
      }],
    } as any);

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByText('Null Poly — ok')).toBeTruthy());
    expect(screen.getByTestId('map-terminal-empty')).toBeTruthy();
    expect(screen.getByText(i18n.t('overlay.noMappable', { ns: 'map' }))).toBeTruthy();
    expect(screen.queryByTestId('map-extent-pending')).toBeNull();
    expect(screen.queryByTestId('map-container')).toBeNull();
    expect(screen.queryByTestId('tile-layer')).toBeNull();
  });

  it('while overlay detail is loading there is no tile layer mount', async () => {
    vi.mocked(getPolygonsOverlay).mockReturnValue(new Promise(() => {}) as any);
    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByText(i18n.t('overlay.loadingOverlay', { ns: 'map' }))).toBeTruthy());
    expect(screen.queryByTestId('tile-layer')).toBeNull();
  });

  it('overlay consumer control: mappable out-of-range bounds render terminal invalid-bounds state (not pending)', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [{
        location_id: 1,
        load_order: 1,
        name: 'Out of range',
        status: 'ok',
        centroid_lat: null,
        centroid_lon: null,
        total_area_ha: 1,
        geometry_geojson: {
          type: 'Polygon',
          coordinates: [[[181, 95], [182, 95], [182, 96], [181, 96], [181, 95]]],
        },
      }],
    } as any);

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('map-terminal-invalid-bounds')).toBeTruthy());
    expect(screen.getByText(i18n.t('overlay.invalidBounds', { ns: 'map' }))).toBeTruthy();
    expect(screen.queryByTestId('map-extent-pending')).toBeNull();
    expect(screen.queryByTestId('map-container')).toBeNull();

    const terminal = screen.getByTestId('map-terminal-invalid-bounds');
    expect(terminal.getAttribute('role')).toBeNull();
    expect(terminal.getAttribute('aria-live')).toBeNull();
  });

  it('consumer control: list switch does not mount overlay pane/tile before next list extent resolves', async () => {
    const polyA = {
      type: 'Polygon',
      coordinates: [[[67.2, 48.0], [67.4, 48.0], [67.4, 48.2], [67.2, 48.2], [67.2, 48.0]]],
    };
    const polyB = {
      type: 'Polygon',
      coordinates: [[[67.0, 47.7], [67.1, 47.7], [67.1, 47.8], [67.0, 47.8], [67.0, 47.7]]],
    };

    const dA = deferredOverlay([{ location_id: 1, load_order: 1, name: 'A', status: 'ok', geometry_geojson: polyA }]);
    const dB = deferredOverlay([{ location_id: 2, load_order: 2, name: 'B', status: 'ok', geometry_geojson: polyB }]);

    vi.mocked(getPolygonsOverlay)
      .mockReturnValueOnce(dA.promise as any)
      .mockReturnValueOnce(dB.promise as any);

    const { rerender } = render(
      <OverlayMapView listId="list-a" kind="polygons" isOpen onClose={() => {}} />,
    );

    dA.release();
    await waitFor(() => expect(screen.getAllByTestId('map-container')).toHaveLength(1));
    expect(screen.getAllByTestId('tile-layer')).toHaveLength(1);
    expect(tileMounts()).toHaveLength(1);

    rerender(<OverlayMapView listId="list-a" kind="polygons" isOpen={false} onClose={() => {}} />);
    expect(screen.queryByTestId('map-container')).toBeNull();
    expect(screen.queryByTestId('tile-layer')).toBeNull();

    rerender(<OverlayMapView listId="list-b" kind="polygons" isOpen onClose={() => {}} />);

    expect(tileMounts()).toHaveLength(1);
    expect(screen.queryByTestId('map-container')).toBeNull();
    expect(screen.queryByTestId('tile-layer')).toBeNull();

    dB.release();
    await waitFor(() => expect(screen.getAllByTestId('map-container')).toHaveLength(1));
    expect(screen.getAllByTestId('tile-layer')).toHaveLength(1);
    expect(tileMounts()).toHaveLength(2);
  });

  it('mappable overlays mount one map + one tile layer', async () => {
    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getAllByTestId('map-container')).toHaveLength(1));
    expect(screen.getAllByTestId('tile-layer')).toHaveLength(1);
  });

  // A 278-location list. The preflight reads "beyond" (est 124.3 GB vs 1.5 GB budget), yet this is a
  // polygon-collection view, not an analysis view: it must render all 278 boundaries, not refuse.
  // getListPreflight must never be consulted.
  it('beyond preflight does not gate the polygon-collection map (synthetic 278)', async () => {
    const N = 278;
    const features = Array.from({ length: N }, (_, i) => {
      const lon = 67.4 + (i % 20) * 0.01;
      const lat = 48.1 + Math.floor(i / 20) * 0.01;
      return {
        location_id: i + 1,
        load_order: i + 1,
        name: `Plot ${i + 1}`,
        status: 'ok',
        centroid_lat: lat,
        centroid_lon: lon,
        total_area_ha: 1,
        geometry_geojson: {
          type: 'Polygon',
          coordinates: [[
            [lon, lat],
            [lon + 0.01, lat],
            [lon + 0.01, lat + 0.01],
            [lon, lat + 0.01],
            [lon, lat],
          ]],
        },
      };
    });

    // Refusal-sized preflight numbers.
    vi.mocked(getListPreflight).mockResolvedValue({
      est_bytes: 124.3 * 1024 ** 3,
      budget_bytes: 1.5 * 1024 ** 3,
      state: 'beyond',
      cell_count: 1,
      n_datasets: 1,
    });
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features,
    } as any);

    const { container } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );

    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());

    const legend = container.querySelector('.map-legend');
    expect(legend).not.toBeNull();
    expect(legend!.querySelectorAll('.map-legend-item')).toHaveLength(N);

    expect(screen.queryByText(/too large to analyze on a local install/i)).toBeNull();
    expect(getListPreflight).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// OverlayMapView imports the sheet whose overlay-only rules are scoped by
// [data-surface="overlay"]. Its own dialog must set data-surface="overlay" too, or it stops
// matching the rules it imports and renders plain with no test signal. Assert the rendered
// dialog actually matches the scoped selector read from disk.
// ─────────────────────────────────────────────────────────────────────────────

describe('OverlayMapView keeps its overlay styling', () => {
  it('renders the dialog with data-surface="overlay" and the rendered node matches the scoped selector read from disk', async () => {
    const css = readFileSync(resolve(__dirname, '../styles/MapOverlaySurface.css'), 'utf8');
    const match = css.match(/\[data-surface="([^"]+)"\]\s*\.map-legend\s*\{/);
    expect(match).toBeTruthy();
    const token = match![1];

    const { container } = render(
      <OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />,
    );
    await waitFor(() => expect(getPolygonsOverlay).toHaveBeenCalled());

    const dialog = container.querySelector('.map-overlay');
    expect(dialog).toBeTruthy();
    // The attribute must be present or OverlayMapView renders plain.
    expect(dialog!.getAttribute('data-surface')).toBe(token);
    // The rendered dialog actually matches the scoped selector.
    expect((dialog as HTMLElement).matches(`[data-surface="${token}"]`)).toBe(true);
    // The legend node carries the class and matches the scoped rule.
    const legend = container.querySelector('.map-legend');
    expect(legend).not.toBeNull();
    expect((legend as HTMLElement).matches(`[data-surface="${token}"] .map-legend`)).toBe(true);
  });
});
