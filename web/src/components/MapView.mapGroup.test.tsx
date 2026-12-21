// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within, render, fireEvent } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import MapView from './MapView';
import { getLayerVisibilities } from '../lib/prefs';
import i18n from '../lib/i18n';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure } from '../api/endpoints';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';
import { mapLayersProps, dprState, leafletMockState, GEOMETRY, META_ON, lastMapLayersProps, openLayersSheet, postLoc } from './MapView.vizgrid.testSupport';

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
    TileLayer: ({ url }: any) => <div data-testid="tile-layer" data-url={url} />,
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


const layersWith = () => [
  syntheticLayer({ id: 'jrc', disclosure: 'not_captured', chunks: [] }),
  syntheticLayer({ id: 'sbtn', chunks: [] }),
  syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(8, 1, 1, 2, 2, [wireWord(2, 100), wireWord(5, 40), wireWord(2, 100), wireWord(2, 100)])] }),
  syntheticLayer({ id: 'eftcl', chunks: [] }),
];

const mountMap = (group?: 'ef' | 'post2020_alerts') => {
  vi.mocked(getVizCells).mockResolvedValue(
    syntheticResponse({ requested_factor: 8, served_factor: 8, job_state: 'ready', layers: layersWith() }),
  );
  return render(
    <MetaValueProvider value={META_ON}>
      <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={[2021]} {...(group ? { mapGroup: group } : {})} />
    </MetaValueProvider>,
  );
};
const NOT_CAPTURED_JRC = () => i18n.t('vizgrid.notCapturedLabel', { ns: 'map', layer: i18n.t('vizgrid.layer.jrc', { ns: 'map' }) });
const rowNames = (panel: HTMLElement) => within(panel).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label') ?? c.closest('label')?.textContent ?? '');

describe('MapView mapGroup', () => {
  it('EF map: no JRC/SBTN/TCL/Alerts row, no JRC label; eftcl on', async () => {
    mountMap('ef');
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    const panel = await openLayersSheet();
    const names = rowNames(panel).join('|');
    expect(names).not.toMatch(/JRC|SBTN|Alerts/);
    expect(lastMapLayersProps().mapGroup).toBe('ef');
    expect(screen.queryByText(NOT_CAPTURED_JRC())).toBeNull();
    const eftcl = within(panel).getByRole('checkbox', { name: (n) => n.includes('EF') || n.includes('emissions') }) as HTMLInputElement;
    expect(eftcl.checked).toBe(true);
    const others = within(panel).getAllByRole('checkbox').filter((c) => /TCL|Alerts/.test(c.getAttribute('aria-label') ?? c.closest('label')?.textContent ?? '') && c !== eftcl);
    expect(others).toEqual([]);
  });

  it('no mapGroup: today\'s registry, JRC row and label present', async () => {
    mountMap();
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    const panel = await openLayersSheet();
    expect(rowNames(panel).join('|')).toMatch(/JRC/);
    expect(screen.getAllByText(NOT_CAPTURED_JRC()).length).toBeGreaterThan(0);
  });

  it('a toggle in EF writes only the .ef key and the next EF open shows it; a Post toggle leaves .ef alone', async () => {
    const v = mountMap('ef');
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    let panel = await openLayersSheet();
    const eftcl = () => within(panel).getByRole('checkbox', { name: (n) => n.includes('EF') || n.includes('emissions') }) as HTMLInputElement;
    userEventClick(eftcl());
    expect(window.localStorage.getItem('lucanalytics.layerVisible')).toBeNull();
    expect(JSON.parse(window.localStorage.getItem('lucanalytics.layerVisible.ef')!)['pixel-eftcl']).toBe(false);
    v.unmount();
    const v2 = mountMap('ef');
    const v2Unmount = () => v2.unmount();
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    panel = await openLayersSheet();
    expect(eftcl().checked).toBe(false);
    // A Post toggle leaves the .ef key alone.
    const before = window.localStorage.getItem('lucanalytics.layerVisible.ef');
    v2Unmount();
    mountMap('post2020_alerts');
    await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
    panel = await openLayersSheet();
    const jrc = within(panel).getAllByRole('checkbox').find((c) => /JRC/.test(c.closest('label')?.textContent ?? c.getAttribute('aria-label') ?? '') && !(c as HTMLInputElement).disabled) as HTMLInputElement | undefined;
    const any = jrc ?? (within(panel).getAllByRole('checkbox').find((c) => !(c as HTMLInputElement).disabled) as HTMLInputElement);
    userEventClick(any);
    expect(window.localStorage.getItem('lucanalytics.layerVisible.ef')).toBe(before);
    expect(Object.keys(getLayerVisibilities()).length).toBe(1);
    expect(getLayerVisibilities('ef')['pixel-eftcl']).toBe(false);
  });
});

const PROVIDERS = (lightConfigured: boolean) => ({
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    { id: 'light', label: 'Light', auth: 'keyless', temporal: false, scope: 'all', configured: lightConfigured, max_native_zoom: 19 },
  ],
  satellite: { configured: false, tile_url: null, attribution: null },
});
const EF_KEY = 'lucanalytics.mapLayer.ef';
const POST_KEY = 'lucanalytics.mapLayer';
const tileUrl = () => screen.getAllByTestId('tile-layer')[0]?.getAttribute('data-url') ?? '';
const mountWithProviders = async (group: 'ef' | 'post2020_alerts', lightConfigured = true) => {
  vi.mocked(fetchMapsLoaderConfig).mockClear();
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(PROVIDERS(lightConfigured) as any);
  const v = mountMap(group);
  await waitFor(() => expect(fetchMapsLoaderConfig).toHaveBeenCalled());
  await waitFor(() => expect(lastMapLayersProps().vizgrid.chunks.tcl?.length).toBe(1));
  return v;
};

describe('MapView default basemap per group (regression pins except (a), (e), (f))', () => {
  it('(a) EF, nothing stored, light available: opens on osm (the EF default), nothing written', async () => {
    await mountWithProviders('ef');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(window.localStorage.getItem(EF_KEY)).toBeNull();
    expect(window.localStorage.getItem(POST_KEY)).toBeNull();
  });

  it('(b) EF, nothing stored, light unavailable: osm, nothing written (pin; osm is also the seed)', async () => {
    await mountWithProviders('ef', false);
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(tileUrl()).not.toMatch(/basemap\/light/);
    expect(window.localStorage.getItem(EF_KEY)).toBeNull();
  });

  it('(c) Post, nothing stored: osm, nothing written (pin; osm is also the seed)', async () => {
    await mountWithProviders('post2020_alerts');
    fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
    await screen.findByRole('button', { name: /Light/ });
    expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//);
    expect(window.localStorage.getItem(POST_KEY)).toBeNull();
    expect(window.localStorage.getItem(EF_KEY)).toBeNull();
  });

  it('(d) a stored value wins in each group and is not rewritten', async () => {
    window.localStorage.setItem(EF_KEY, 'osm');
    const v = await mountWithProviders('ef');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(window.localStorage.getItem(EF_KEY)).toBe('osm');
    v.unmount();
    window.localStorage.clear();
    window.localStorage.setItem(POST_KEY, 'light');
    await mountWithProviders('post2020_alerts');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/light\//));
    expect(window.localStorage.getItem(POST_KEY)).toBe('light');
    expect(window.localStorage.getItem(EF_KEY)).toBeNull();
  });

  it('(e) EF stored osm + Post stored light: EF shows osm, Post shows light, neither key rewritten', async () => {
    window.localStorage.setItem(EF_KEY, 'osm');
    window.localStorage.setItem(POST_KEY, 'light');
    const v = await mountWithProviders('ef');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(getLocationPreflight).toHaveBeenCalled();
    expect(window.localStorage.getItem(EF_KEY)).toBe('osm');
    expect(window.localStorage.getItem(POST_KEY)).toBe('light');
    v.unmount();
    await mountWithProviders('post2020_alerts');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/light\//));
    expect(window.localStorage.getItem(EF_KEY)).toBe('osm');
    expect(window.localStorage.getItem(POST_KEY)).toBe('light');
  });

  it('(f) EF, nothing stored, light configured: osm, and still osm after a second location load; key never written', async () => {
    const v = await mountWithProviders('ef');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(getLocationPreflight).toHaveBeenCalledTimes(1);
    v.rerender(
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" location={{ ...postLoc, location_id: postLoc.location_id + 1 }} isOpen onClose={() => {}} lossYears={[2021]} mapGroup="ef" />
      </MetaValueProvider>,
    );
    await waitFor(() => expect(getLocationPreflight).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getLocationDetail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(window.localStorage.getItem(EF_KEY)).toBeNull();
    expect(window.localStorage.getItem(POST_KEY)).toBeNull();
  });

  it('(g) the mounted mapGroup prop changes post -> ef -> post: the basemap follows each group, nothing written', async () => {
    window.localStorage.setItem(POST_KEY, 'osm');
    window.localStorage.setItem(EF_KEY, 'light');
    const v = await mountWithProviders('post2020_alerts');
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    const as = (g: 'ef' | 'post2020_alerts') => (
      <MetaValueProvider value={META_ON}>
        <MapView listId="demo" location={postLoc} isOpen onClose={() => {}} lossYears={[2021]} mapGroup={g} />
      </MetaValueProvider>
    );
    v.rerender(as('ef'));
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/light\//));
    v.rerender(as('post2020_alerts'));
    await waitFor(() => expect(tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    expect(window.localStorage.getItem(EF_KEY)).toBe('light');
    expect(window.localStorage.getItem(POST_KEY)).toBe('osm');
  });
});

function userEventClick(el: HTMLElement) {
  el.click();
}
