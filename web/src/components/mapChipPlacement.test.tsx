// SPDX-License-Identifier: Apache-2.0
//
// The chip zones as rendered, on all three chip surfaces.
//
// `mapChipOrder.test.ts` checks the declarations (the canonical order, the zone membership) against hand-written
// literals. This file checks the render: a correct declaration that nothing reads is the same defect as no
// declaration. Three mounts, one claim each:
//
//   - the Location dialog: the four zones, the per-zone DOM order, and the bottom-left slot order
//     (analysis-layers toggle, resolution chip, zoom chip), which no `SheetId` list can carry.
//   - the drawer map (`LocationBoundaryMap`) and the list (overlay) dialog read the same membership.
//   - the Clear chip is offered exactly where the map-data switch is on and the surface shows one Location,
//     and opening it shows the panel with both actions and their explanations.
//
// jsdom is sufficient: the assertions are DOM names and order, not pixels. The layout of these chips (no overlap,
// inside the map box) is the subject of `mapChipLayout.browser.test.tsx`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import MapView from './MapView';
import LocationBoundaryMap from './LocationBoundaryMap';
import { MAP_CHIP_ORDER } from './mapChips';
import type { AppMeta, Post2020Row } from '../types/results';
import {
  getLocationDetail,
  getLocationPreflight,
  getPolygonsOverlay,
  getVizCells,
  postVizEnsure,
} from '../api/endpoints';
import { syntheticJobId, syntheticLayer, syntheticResponse } from '../test/vizgridCellsFixture';

vi.mock('../lib/rleaflet', () => {
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => 12,
    getCenter: () => ({ lat: 4.6, lng: -74.1 }),
    getBounds: () => ({
      getSouth: () => 4.5, getWest: () => -74.2, getNorth: () => 4.7, getEast: () => -74.0,
    }),
    whenReady: (cb: () => void) => cb(),
  };
  return {
    MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
    TileLayer: () => <div data-testid="tile-layer" />,
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ name, children }: any) => <div data-testid="pane" data-pane={name}>{children}</div>,
    Rectangle: ({ bounds, pathOptions }: any) => (
      <div data-testid="rectangle" data-bounds={JSON.stringify(bounds)} className={pathOptions?.className} />
    ),
    useMap: () => mapApi,
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => mapApi,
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
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
    getMapsLoaderConfig: vi.fn(async () => ({})),
  };
});

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const META_ON: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: VIZ,
};

const postLoc: Post2020Row = {
  location_id: 7, name: 'Loc', load_order: 1, status: 'ok', error: null,
  centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {},
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0,
  driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None',
  dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
};

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]],
};

const square = (minX: number, minY: number, maxX: number, maxY: number): number[][] =>
  [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];

const ovFeature = (location_id: number, name: string, coords: number[][]) => ({
  location_id, load_order: location_id, name, status: 'ok', centroid_lat: null, centroid_lon: null,
  total_area_ha: 0, geometry_geojson: { type: 'Polygon', coordinates: [coords] },
});


const mapT = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) }) as string;

/** The chip ids of a zone, in DOM order — read from each tab's own `id` (the existing source of truth). */
function zoneIds(scope: ParentNode, zone: string): string[] {
  const el = scope.querySelector(`.map-chip-zone--${zone}`);
  if (!el) return [];
  return Array.from(el.querySelectorAll('[role="tab"]'))
    .map((t) => (t.getAttribute('id') ?? '').split('-chiptab-')[1] ?? '')
    .filter(Boolean);
}

function renderDialog(meta: AppMeta = META_ON) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={[2021]} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

function renderOverlay() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" surface="overlay" kind="polygons" isOpen onClose={() => {}} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

function renderDrawerMap(meta: AppMeta = META_ON) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <LocationBoundaryMap
          geometry={GEOMETRY}
          parityState="post2020_w2_validated"
          vizgrid={{ factor: 1, servedFactor: 1, chunks: {} }}
          zarrOn
          onZarrOnChange={() => {}}
          // The drawer always hands the Clear chip its panel; this surface offers the chip only when one arrives (the
          // no-empty-sheet rule), so the fixture supplies the node the real caller supplies.
          clearPanel={<div data-testid="drawer-clear-panel" />}
        />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_l: unknown, loc: number) => ({
    location_id: loc, name: 'Loc', total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 },
    loss_by_year_jrc: { 2021: 2.5 }, drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null,
    jrc_alert_area_ha: null, window_start: null, window_end: null, dominant_driver: null,
    is_tie: false, geometry_geojson: GEOMETRY,
  }) as never);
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

describe('the Location dialog renders the revised zones and order', () => {
  it('the four zones hold exactly the specified membership, read left to right', async () => {
    const { container } = renderDialog();
    await waitFor(() => expect(container.querySelectorAll('.map-chip-zone [role="tab"]').length).toBeGreaterThan(0));

    expect(zoneIds(container, 'tl'), 'TL: Layers, Date periods, Datasets, Clear').toEqual(['layers', 'time', 'datasets', 'clear']);
    expect(zoneIds(container, 'tr'), 'TR: Basemap & comparison only').toEqual(['basemap']);
    expect(zoneIds(container, 'br'), 'BR: Style, then Configuration').toEqual(['style', 'config']);
    expect(zoneIds(container, 'bl'), 'BL holds NO sheet chips — its controls are slots').toEqual([]);
  });

  it('the per-zone order, flattened in zone order, IS the canonical order — the ring and the eye agree', async () => {
    const { container } = renderDialog();
    await waitFor(() => expect(container.querySelectorAll('.map-chip-zone [role="tab"]').length).toBeGreaterThan(0));
    const flattened = ['tl', 'tr', 'br', 'bl'].flatMap((z) => zoneIds(container, z));
    // The literal, written out here independently of MAP_CHIP_ORDER: a witness that derives its expectation from its
    // subject witnesses nothing.
    expect(flattened).toEqual(['layers', 'time', 'datasets', 'clear', 'basemap', 'style', 'config']);
    // Positive control: the mount really offered every member, so the equality above is not two empty lists.
    expect(flattened.length).toBe(MAP_CHIP_ORDER.length);
  });

  it('the bottom-left zone renders, left to right: the analysis-layers toggle, the resolution chip, the zoom chip', async () => {
    const { container } = renderDialog();
    const bl = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('.map-chip-zone--bl');
      expect(el).toBeTruthy();
      return el!;
    });
    const toggle = bl.querySelector('.zarr-master-chip');
    const resolution = bl.querySelector('.cell-detail-chip');
    const zoom = bl.querySelector('.map-live-zoom-chip');
    expect(toggle, 'the analysis-layers toggle must be in BL').not.toBeNull();
    expect(resolution, 'the resolution (cell-detail) chip must be in BL').not.toBeNull();
    expect(zoom, 'the zoom chip must be in BL').not.toBeNull();

    // Document order, not a class list: `leading` composes the first two and `liveZoom` renders after it, so the
    // order is a property of the render and this is the only way to read it.
    const following = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(following(toggle!, resolution!), 'toggle before the resolution chip').toBe(true);
    expect(following(resolution!, zoom!), 'resolution chip before the zoom chip').toBe(true);
  });
});

describe('the drawer map and the list dialog read the SAME membership', () => {
  it('the drawer map places its offered chips by the same zones: TL Layers/Datasets/Clear, BR Style/Configuration', async () => {
    const { container } = renderDrawerMap();
    await waitFor(() => expect(container.querySelectorAll('.map-chip-zone [role="tab"]').length).toBeGreaterThan(0));
    // The drawer offers what MapLayers hosts (Configuration, Style, Layers) plus Datasets and Clear while the grid
    // draws. `time` and `basemap` are not offered on this surface, so they simply do not appear — the membership is
    // shared, the OFFERING is per surface.
    expect(zoneIds(container, 'tl'), 'the drawer TL: Layers, Datasets, Clear').toEqual(['layers', 'datasets', 'clear']);
    expect(zoneIds(container, 'tr')).toEqual([]);
    expect(zoneIds(container, 'br'), 'the drawer BR: Style, Configuration').toEqual(['style', 'config']);
    expect(zoneIds(container, 'bl')).toEqual([]);
  });

  it('the list (overlay) dialog follows the same zones and offers NO Clear chip', async () => {
    vi.mocked(getPolygonsOverlay).mockResolvedValue({
      list_id: 'demo',
      features: [ovFeature(1, 'A', square(0, 0, 10, 10)), ovFeature(2, 'B', square(4, 4, 6, 6))],
    } as never);
    const { container } = renderOverlay();
    await waitFor(() => expect(container.querySelectorAll('.map-chip-zone [role="tab"]').length).toBeGreaterThan(0));

    const ids = ['tl', 'tr', 'br', 'bl'].flatMap((z) => zoneIds(container, z));
    expect(ids).toContain('layers');
    expect(ids).toContain('style');
    expect(ids).toContain('config');
    // The Clear chip is offered only where the surface shows ONE Location, so the list dialog —
    // which shows many — never offers it.
    expect(ids, 'the list dialog must not offer a Clear chip').not.toContain('clear');
    // And the placement is the SHARED one: the chips it does offer sit in the shared corners. `tr` is empty here
    // because this fixture declares no second basemap provider and no imagery period, so the list dialog does not
    // offer Basemap & comparison at all — membership is shared, the offering is per surface, and an unoffered chip
    // is not rendered (the block's own rule).
    expect(zoneIds(container, 'tl')).toEqual(['layers']);
    expect(zoneIds(container, 'tr')).toEqual([]);
    expect(zoneIds(container, 'br')).toEqual(['style', 'config']);
    expect(zoneIds(container, 'bl')).toEqual([]);
  });
});

describe('the Clear chip is offered exactly where clearing applies', () => {
  it('with the map-data switch ON the dialog offers the Clear chip, and it opens the panel with both actions and their explanations', async () => {
    const { container } = renderDialog(META_ON);
    await waitFor(() => expect(container.querySelectorAll('.map-chip-zone [role="tab"]').length).toBeGreaterThan(0));
    expect(zoneIds(container, 'tl')).toContain('clear');

    fireEvent.click(screen.getByRole('tab', { name: mapT('chips.clear') }));
    const panel = await waitFor(() => {
      const el = screen.queryByTestId('mapview-vizgrid-panel');
      expect(el, 'the Clear chip must open its panel').toBeTruthy();
      return el!;
    });
    const actions = Array.from(panel.querySelectorAll('button')).map((b) => b.textContent);
    expect(actions).toEqual([mapT('vizgridClear.clear'), mapT('vizgridClear.hardClearOpen')]);
    expect(screen.getByTestId('mapview-vizgrid-clear-explain').textContent).toBe(mapT('vizgridClear.clearExplain'));
    expect(screen.getByTestId('mapview-vizgrid-hard-explain').textContent).toBe(mapT('vizgridClear.hardClearExplain'));
    expect(screen.getByTestId('mapview-vizgrid-keep').textContent).toBe(mapT('vizgridClear.keepExplain'));
  });

});
