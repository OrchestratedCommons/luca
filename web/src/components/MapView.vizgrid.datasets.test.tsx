// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import i18n from '../lib/i18n';
import { GRID_KEY_ORDER } from '../lib/layerRegistry';
import { setMapLayer } from '../lib/prefs';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure } from '../api/endpoints';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, GEOMETRY, META_ON, lastMapLayersProps, renderMap, openLayersSheet } from './MapView.vizgrid.testSupport';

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

describe('labels', () => {
// One chip, one panel: the per-layer "[Showing Latest Data]" labels are not on the map; the existing
// Datasets chip carries the signal (detail + glyph mark) and its panel carries one line per dataset. The
// assertions below would fail if four "[Showing Latest Data]" spans rendered and the panel said "date not
// recorded" for the latest layers.
describe('one chip, one panel', () => {
  const GRID_IDS = ['sbtn', 'jrc', 'tcl', 'alerts'] as const;
  const DATASETS_BARE = () => i18n.t('chips.datasets', { ns: 'map' });
  const DATASETS_LATEST = () => i18n.t('chips.withDetail', {
    ns: 'map',
    name: i18n.t('chips.datasets', { ns: 'map' }),
    detail: i18n.t('vizgrid.latestDetail', { ns: 'map' }),
  });
  const latestLine = (id: string) => i18n.t('vizgrid.datasets.latest', {
    ns: 'map', layer: i18n.t(`vizgrid.layer.${id}`, { ns: 'map' }),
  });

  async function openDatasetsPanel(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByRole('tab', { name: DATASETS_LATEST() }));
    await waitFor(() => expect(screen.getByRole('tabpanel').querySelector('.map-key-datasets')).toBeTruthy());
    return screen.getByRole('tabpanel');
  }

  it('(b) four latest_unrecorded layers: no map label, ONE "Datasets · Latest data" tab, four lines in map key order and the explanation ONCE', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 16,
        served_factor: 16,
        job_state: 'ready',
        layers: GRID_IDS.map((id) => syntheticLayer({ id, disclosure: 'latest_unrecorded', chunks: [] })),
      }),
    );
    renderMap(META_ON);

    // Positive control first: the Datasets chip is offered on this mount, so the absence assertions below are
    // not vacuous (the chip exists but is not the old red label).
    const tab = await screen.findByRole('tab', { name: DATASETS_LATEST() });
    expect(tab).toBeTruthy();
    // The retired label is gone from the whole surface, whatever its text would have been.
    expect(screen.queryByText(i18n.t('vizgrid.latestLabel', { ns: 'map' }))).toBeNull();
    expect(document.querySelectorAll('.map-vizgrid-label')).toHaveLength(0);
    // Exactly one tab carries the detail; the bare "Datasets" tab is a different name and is absent.
    expect(screen.getAllByRole('tab', { name: DATASETS_LATEST() })).toHaveLength(1);
    expect(screen.queryByRole('tab', { name: DATASETS_BARE() })).toBeNull();

    const panel = await openDatasetsPanel();
    const rows = Array.from(panel.querySelectorAll('.map-key-datasets-row')).map((el) => el.textContent);
    expect(rows).toEqual(GRID_KEY_ORDER.filter((id) => (GRID_IDS as readonly string[]).includes(id)).map((id) => latestLine(id)));
    expect(panel.querySelectorAll('.map-key-datasets-info')).toHaveLength(1);
    expect(panel.querySelector('.map-key-datasets-info')?.textContent).toBe(i18n.t('vizgrid.latestInfo', { ns: 'map' }));
  });

  it('(c) a mixed response: one line each with the Q3 texts, the capture-state label stays on the map, the chip still signals', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 8,
        served_factor: 8,
        job_state: 'ready',
        layers: [
          syntheticLayer({ id: 'sbtn', version_date: '2025-06-01T00:00:00Z', disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'jrc', version_date: null, disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'tcl', disclosure: 'latest_unrecorded', chunks: [] }),
          syntheticLayer({ id: 'alerts', version_date: '2026-06-30', disclosure: 'not_captured', chunks: [] }),
        ],
      }),
    );
    renderMap(META_ON);

    const panel = await openDatasetsPanel();
    const rows = Array.from(panel.querySelectorAll('.map-key-datasets-row')).map((el) => el.textContent);
    expect(rows).toEqual([
      latestLine('tcl'),
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }), date: '2026-06-30' }),
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.sbtn', { ns: 'map' }), date: '2025-06-01' }),
      i18n.t('vizgrid.datasets.noDate', { ns: 'map', layer: i18n.t('vizgrid.layer.jrc', { ns: 'map' }) }),
    ]);
    expect(panel.querySelectorAll('.map-key-datasets-info')).toHaveLength(1);
    // The capture-state label is not version info and stays on the map.
    const captureLabel = i18n.t('vizgrid.notCapturedLabel', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }) });
    expect(await screen.findByText(captureLabel)).toBeTruthy();
    expect(screen.queryByText(i18n.t('vizgrid.latestLabel', { ns: 'map' }))).toBeNull();
  });

  it('(d) an undated PINNED layer alone does NOT light the chip (not "any layer with no date")', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 8,
        served_factor: 8,
        job_state: 'ready',
        layers: [
          syntheticLayer({ id: 'sbtn', version_date: '2025-06-01', disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'jrc', version_date: null, disclosure: 'pinned', chunks: [] }),
        ],
      }),
    );
    const view = renderMap(META_ON);

    // The bare tab is the signal's own negative control: it exists, so the latest tab's absence is not vacuous.
    expect(await screen.findByRole('tab', { name: DATASETS_BARE() })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: DATASETS_LATEST() })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: DATASETS_BARE() }));
    await waitFor(() => expect(screen.getByRole('tabpanel').querySelector('.map-key-datasets')).toBeTruthy());
    const panel = screen.getByRole('tabpanel');
    expect(panel.querySelector('.map-key-datasets-info')).toBeNull();
    expect(Array.from(panel.querySelectorAll('.map-key-datasets-row')).map((el) => el.textContent)).toEqual([
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.sbtn', { ns: 'map' }), date: '2025-06-01' }),
      i18n.t('vizgrid.datasets.noDate', { ns: 'map', layer: i18n.t('vizgrid.layer.jrc', { ns: 'map' }) }),
    ]);
    view.unmount();

    // And with every layer dated the tab still reads bare "Datasets" and no explanation shows.
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 8,
        served_factor: 8,
        job_state: 'ready',
        layers: GRID_IDS.map((id) => syntheticLayer({ id, version_date: '2026-01-01', disclosure: 'pinned', chunks: [] })),
      }),
    );
    renderMap(META_ON);
    expect(await screen.findByRole('tab', { name: DATASETS_BARE() })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: DATASETS_LATEST() })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: DATASETS_BARE() }));
    await waitFor(() => expect(screen.getByRole('tabpanel').querySelector('.map-key-datasets')).toBeTruthy());
    expect(screen.getByRole('tabpanel').querySelector('.map-key-datasets-info')).toBeNull();
  });
});

  it('(c) Alerts not_captured (edition null and set) shows the label, keeps the other chunks and disables the key row', async () => {
    for (const edition of [null, 'v3']) {
      vi.clearAllMocks();
      mapLayersProps.length = 0;
      vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
      vi.mocked(getLocationPreflight).mockResolvedValue({
        est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
      } as any);
      vi.mocked(getLocationDetail).mockResolvedValue({ location_id: 7, geometry_geojson: GEOMETRY } as any);
      vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
      vi.mocked(getVizCells).mockResolvedValue(
        syntheticResponse({
          requested_factor: 16,
          served_factor: 16,
          job_state: 'ready',
          layers: [
            syntheticLayer({
              id: 'tcl',
              chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(2, 100)])],
            }),
            syntheticLayer({ id: 'alerts', disclosure: 'not_captured', edition, chunks: [] }),
          ],
        }),
      );

      const view = renderMap(META_ON);
      const expected = i18n.t('vizgrid.notCapturedLabel', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }) });
      await waitFor(() => expect(screen.getAllByText(expected).length).toBeGreaterThan(0));

      // The other layers' chunks still reach MapLayers.
      await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));

      const panel = await openLayersSheet();
      const rowToggle = within(panel).getByRole('checkbox', {
        name: (name) => name.includes(expected),
      }) as HTMLInputElement;
      expect(rowToggle.disabled).toBe(true);
      expect(within(panel).getAllByText(expected).length).toBeGreaterThan(0);
      view.unmount();
    }
  });

  it('(d) partly_captured shows the label, the explanatory sentence with its date and an enabled row', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 16,
        served_factor: 16,
        job_state: 'ready',
        layers: [
          syntheticLayer({
            id: 'alerts',
            disclosure: 'partly_captured',
            version_date: '2026-06-30',
            chunks: [syntheticChunkAt(16, 1, 1, 1, 1, [wireWord(2, 100)])],
          }),
        ],
      }),
    );
    renderMap(META_ON);

    const labelText = i18n.t('vizgrid.notCapturedLabel', {
      ns: 'map',
      layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }),
    });
    await waitFor(() => expect(screen.getAllByText(labelText).length).toBeGreaterThan(0));

    const info = i18n.t('vizgrid.partlyCapturedInfo', {
      ns: 'map',
      layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }),
      date: '2026-06-30',
    });
    expect(info).toContain('(2026-06-30)');
    expect(screen.getByText(info)).toBeTruthy();

    const panel = await openLayersSheet();
    const partly = i18n.t('vizgrid.partlyCaptured', { ns: 'map' });
    const rowToggle = within(panel).getByRole('checkbox', {
      name: (name) => name.includes(partly),
    }) as HTMLInputElement;
    expect(rowToggle.disabled).toBe(false);
    expect(within(panel).getAllByText(partly).length).toBeGreaterThan(0);
  });

  it('(e) THE "Data:" LINE IS GONE and the Datasets chip carries the versions instead', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 8,
        served_factor: 8,
        job_state: 'ready',
        layers: [
          syntheticLayer({ id: 'tcl', version_date: '2025-06', disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'alerts', version_date: '2026-06-30', disclosure: 'pinned', chunks: [] }),
          syntheticLayer({ id: 'jrc', version_date: null, disclosure: 'pinned', chunks: [] }),
        ],
      }),
    );
    renderMap(META_ON);

    // The chip is the positive control: this mount offers it, so the absence below is not vacuous.
    const datasets = await screen.findByRole('tab', { name: i18n.t('chips.datasets', { ns: 'map' }) });
    expect(datasets).toBeTruthy();
    // The line is gone from the map surface, whatever its text would have been.
    expect(screen.queryByText(/^Data:/)).toBeNull();
    expect(screen.queryByText(i18n.t('vizgrid.dataLine', { ns: 'map', layers: 'x' }))).toBeNull();
    // And the sheet it opens lists the versions, date-only, in the map key order (top first), with the undated layer
    // named rather than dropped.
    fireEvent.click(datasets);
    const panel = screen.getByRole('tabpanel');
    // The first row is awaited: the chip is offered from the meta switch alone, so it can be clicked before
    // the served response lands, and the portal would then still show the sheet's own note. The sibling case
    // below waits on the response through its map label; here the row itself is the wait.
    expect(await within(panel).findByText(
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.tcl', { ns: 'map' }), date: '2025-06' }),
    )).toBeTruthy();
    expect(within(panel).getByText(
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }), date: '2026-06-30' }),
    )).toBeTruthy();
    expect(within(panel).getByText(
      i18n.t('vizgrid.datasets.noDate', { ns: 'map', layer: i18n.t('vizgrid.layer.jrc', { ns: 'map' }) }),
    )).toBeTruthy();
    // The sheet's title is the chip's own name (SHEET_TITLE_KEY).
    expect(within(panel).getByText(i18n.t('chips.datasets', { ns: 'map' }))).toBeTruthy();
  });

  it('(e) a latest_unrecorded layer that carries a date lists the LATEST line, never the date line', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        requested_factor: 8,
        served_factor: 8,
        job_state: 'ready',
        layers: [
          syntheticLayer({ id: 'alerts', version_date: '2026-06-30', disclosure: 'latest_unrecorded', chunks: [] }),
        ],
      }),
    );
    renderMap(META_ON);

    fireEvent.click(await screen.findByRole('tab', {
      name: i18n.t('chips.withDetail', {
        ns: 'map',
        name: i18n.t('chips.datasets', { ns: 'map' }),
        detail: i18n.t('vizgrid.latestDetail', { ns: 'map' }),
      }),
    }));
    await waitFor(() => expect(screen.getByRole('tabpanel').querySelector('.map-key-datasets')).toBeTruthy());
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText(
      i18n.t('vizgrid.datasets.latest', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }) }),
    )).toBeTruthy();
    expect(within(panel).queryByText(
      i18n.t('vizgrid.datasets.line', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }), date: '2026-06-30' }),
    )).toBeNull();
  });
});
