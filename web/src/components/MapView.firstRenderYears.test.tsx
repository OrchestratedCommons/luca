// SPDX-License-Identifier: Apache-2.0
//
// The FIRST render's loss years.
//
// Review finding (BLOCKING, 2026-10-30): `localLossYears` started from the list props while `configYearsInUse`
// started from the configuration, so on the first render the list's years were labelled as the configuration's, and a
// grid request could leave with the list's years before the seed effect ran. Both temporal states now start from the
// SAME `resolveTemporalSeed` answer (`seedTemporal`), exactly as `localAlertRange` already did.
//
// The assertion is on the props the panel is handed on its FIRST render. The time sheet is forced open from mount
// (below) because opening it later would let the seed effect correct the state first and mask the initial one; a
// post-effect DOM assertion alone cannot see the defect this finding is about.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure, postVizClear, getVizClearOverlap,
} from '../api/endpoints';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { probeTileFailure } from '../lib/basemapProbe';
import { setLossYears } from '../lib/lossConfig';
import { setActiveMapKeyTemplate, setMapLayer } from '../lib/prefs';
import i18n from '../lib/i18n';
import { MapView, TILE_A_VIEWPORT, leafletMockState, postLoc } from './MapView.testSupport';

// The list's own years and the configuration's: disjoint, so "which set is on screen" is never a coincidence.
const LIST_YEARS = [2021, 2022, 2023, 2024, 2025];
const CONFIG_YEARS = [2025];
const CONFIG = 'mapkey_0001.mpky';

/** Every set of props the panel was handed, in render order; `[0]` is the map's first render. */
const handed = vi.hoisted(() => ({ props: [] as any[] }));

// The panel records what it is handed and then renders for real, so the label is asserted on the real control.
vi.mock('./MapTimeFilterBar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./MapTimeFilterBar')>();
  const Recording = (props: any) => {
    handed.props.push(props);
    return <actual.default {...props} />;
  };
  return { ...actual, default: Recording };
});

// The time sheet is open from the first render. This is the only way to observe the map's initial temporal state:
// with the sheet closed the panel is not mounted at all, and opening it by click runs after the seed effect.
vi.mock('./mapChips', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mapChips')>();
  return {
    ...actual,
    useMapChipBlock: () => {
      const state = actual.useMapChipBlock();
      return { ...state, activeSheet: state.activeSheet ?? 'time' };
    },
  };
});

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

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: () => <div data-testid="marker" />,
  Circle: () => <div data-testid="circle" />,
  GeoJSON: () => <div data-testid="geojson" />,
  Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
  Rectangle: () => <div data-testid="rectangle" />,
  useMap: () => mapApi,
  useMapZoom: () => leafletMockState.zoom,
  useDevicePixelRatio: () => 1,
  useMapEvents: () => mapApi,
}));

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
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
    postVizClear: vi.fn(),
    getVizClearOverlap: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  handed.props.length = 0;
  localStorage.clear();
  leafletMockState.zoom = 12;
  leafletMockState.bounds = TILE_A_VIEWPORT;
  leafletMockState.center = { lat: 0, lng: 0 };
  leafletMockState.handlers = {};
  setMapLayer('osm');
  // The year pool the panel's selector offers.
  setLossYears([2020, 2021, 2022, 2023, 2024, 2025]);
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({ configured: false, key: null, message: null } as any);
  vi.mocked(probeTileFailure).mockResolvedValue('error');
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as any);
  vi.mocked(getLocationDetail).mockResolvedValue({
    location_id: postLoc.location_id,
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
    },
  } as any);
  vi.mocked(getVizCells).mockResolvedValue(syntheticResponse({
    requested_factor: 8, served_factor: 8, job_state: 'ready', layers: [],
  }) as any);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' } as any);
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as any);
  vi.mocked(postVizClear).mockResolvedValue({
    body: { outcome: 'cleared', freed_bytes: 0, kept_cells: 0, kept_lists: [], rows_cleared: 0, files_removed: 0 },
    code: null, freed_bytes: 0, files_removed: 0, rows_cleared: 0, overlap: [], message: null,
  } as any);
});

describe('the map\'s first render', () => {
  it('AC-6 draws the configuration\'s loss years and names the configuration on the FIRST render', () => {
    setActiveMapKeyTemplate({ name: CONFIG, lossYears: CONFIG_YEARS });

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={LIST_YEARS} />);

    expect(handed.props.length, 'the panel mounted on the first render').toBeGreaterThan(0);
    const first = handed.props[0];
    // The years the first render drew are the configuration's, not the list's — the two states cannot disagree.
    expect(first.lossYears).toEqual(CONFIG_YEARS);
    expect(first.lossYearsSourceName).toBe(CONFIG);

    // …and the real panel says so, rather than labelling the list's years with the configuration's name.
    expect(screen.getByText(i18n.t('filters.lossYearsFrom', { ns: 'map', name: CONFIG }))).toBeTruthy();
  });

  it('AC-6 negative control: without a configuration carrying years the first render draws the list\'s own set', () => {
    setActiveMapKeyTemplate({ name: CONFIG });

    render(<MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={LIST_YEARS} />);

    expect(handed.props.length).toBeGreaterThan(0);
    const first = handed.props[0];
    expect(first.lossYears).toEqual(LIST_YEARS);
    expect(first.lossYearsSourceName).toBeNull();
  });
});
