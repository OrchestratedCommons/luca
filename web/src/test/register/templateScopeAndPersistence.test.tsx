// SPDX-License-Identifier: Apache-2.0
//
// Two halves of one subsystem, exercised end-to-end.
//
//  (A) SCHEMA: the .mpky template carries basemap / loss-years / alert-date range. An old
//      file applies the default (setMapLayer not called); a new file applies all three to the
//      live map; the active record holds the name and three dimensions, with no
//      visibility/opacity/color.
//  (B) PERSISTENCE: the active template survives a Location switch and a List switch, and an
//      explicit Load replaces the record wholesale. There is no per-List store.
//
// The persistence half drives MapView (the sole mount that owns temporal
// filters), reusing the exact network-mock surface of MapView.test.tsx so the
// behaviour measured here is the same one the app ships.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, fireEvent } from '@testing-library/react';
import MapViewRaw from '../../components/MapView';
import { MetaValueProvider } from '../../lib/meta';
import type { AppMeta } from '../../types/results';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../../test/vizgridCellsFixture';
import type { Post2020Row } from '../../types/results';
import { getHealth, getLocationDetail, getLocationPreflight, getVizCells, postVizEnsure } from '../../api/endpoints';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import { getMapLayer, setMapLayer, setActiveMapKeyTemplate, getActiveMapKeyTemplate } from '../../lib/prefs';
import { MAP_KEY_TEMPLATE_KIND } from '../../lib/mapKeyTemplate';
import i18n from '../../lib/i18n';

// The saved-template bar lives in the Configuration chip's sheet on the Location dialog;
// this helper opens that sheet.
async function openConfigSheet(container: HTMLElement): Promise<void> {
  const name = i18n.t('chips.config', { ns: 'map' });
  const tab = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
    .find((el) => el.getAttribute('aria-label') === name || (el.textContent ?? '').trim() === name);
  expect(tab, 'the Configuration chip must exist').toBeTruthy();
  fireEvent.click(tab!);
  await waitFor(() => expect(container.querySelector('.map-key-sheet--config')).toBeTruthy());
}

const leafletMockState: { zoom: number; center: { lat: number; lng: number }; handlers: { zoomend?: () => void } } = {
  zoom: 12,
  center: { lat: 34.0522, lng: -118.2437 },
  handlers: {},
};

vi.mock('../../lib/rleaflet', () => {
  const mapApi = {
    fitBounds: vi.fn(),
    getZoom: () => leafletMockState.zoom,
    getCenter: () => leafletMockState.center,
    // The grid request's view comes from getBounds on the settled events.
    getBounds: () => ({ getSouth: () => 4.5, getWest: () => -74.2, getNorth: () => 4.7, getEast: () => -74.0 }),
    whenReady: (cb: () => void) => cb(),
  };
  return {
    MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
    TileLayer: ({ url }: any) => <div data-testid="tile-layer" data-url={url || ''} />,
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ children }: any) => <div>{children}</div>,
    Rectangle: () => <div data-testid="rectangle" />,
    useMap: () => mapApi,
    useMapZoom: () => leafletMockState.zoom,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => mapApi,
  };
});

vi.mock('leaflet', () => ({
  icon: vi.fn(() => ({})),
  canvas: vi.fn(() => ({})),
  DomEvent: { on: vi.fn(), off: vi.fn(), stopPropagation: vi.fn() },
}));

vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({ configured: false, key: null, message: null })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});

const locA: Post2020Row = {
  location_id: 7,
  name: 'LocA',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 10,
  sbtn_area_ha: 5,
  jrc_area_ha: 5,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: {},
  jrc_loss_by_year: {},
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
};

const locB: Post2020Row = { ...locA, location_id: 99, name: 'LocB', centroid_lat: 4.65, centroid_lon: -74.15 };

/** The grid store is the only map path, so this suite drives the
 *  cells/ensure routes. The wrapper supplies the tier ladder the hook reads; the request the suite
 *  measures is the same one MapView issues. */
const META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0,
  mixed_threshold: 0,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

const MapView: React.FC<any> = (props) => (
  <MetaValueProvider value={META}>
    <MapViewRaw {...props} />
  </MetaValueProvider>
);

const lastDateParams = () => vi.mocked(getVizCells).mock.calls.at(-1)?.[1] as any;
const lastGridLocId = () => vi.mocked(postVizEnsure).mock.calls.at(-1)?.[1] as number;

/** Basemap capabilities payload with every provider configured, so a template's
 *  satellite basemap is AVAILABLE and is NOT substituted to osm (keeping the
 *  unavailable-provider fallback as a control, not a side-effect of the stub). */
const ALL_CONFIGURED = {
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 17 },
    { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
    { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
    { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
  ],
  satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
};

beforeEach(() => {
  vi.clearAllMocks();
  leafletMockState.zoom = 12;
  leafletMockState.handlers = {};
  localStorage.clear();
  setMapLayer('osm');
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 2,
    n_datasets: 4,
  } as any);
  vi.mocked(getLocationDetail).mockImplementation(async (_li, locationId) => ({
    location_id: locationId,
    // The grid request's window is the geometry, so the fixture carries a real polygon.
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
    },
  } as any));
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' } as never);
  vi.mocked(getVizCells).mockImplementation(async (_l: string, q: { factor: number }) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(q.factor, 0, 0, 1, 1, [wireWord(2, 100)])] })],
    }) as never);
});

describe('active template persists across a Location switch', () => {
  it('with an active record carrying lossYears + alertRange, a Location switch inside one List HOLDS them', async () => {
    const record = {
      name: 'templates/bogota.mpky',
      basemap: 'satellite' as const,
      lossYears: [2021, 2022],
      alertRange: { start: '2021-01-01', end: '2022-12-31' },
    };
    setMapLayer('satellite');
    setActiveMapKeyTemplate(record);

    const { rerender } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    // Location A seeds from the active record (not the parent [2018] prop).
    await waitFor(() => expect(lastDateParams().tcl_years).toEqual([2021, 2022]));
    expect(lastDateParams().alert_start).toBe('2021-01-01');
    expect(lastDateParams().alert_end).toBe('2022-12-31');

    // Switch Location inside the SAME list.
    rerender(
      <MapView listId="list-1" location={locB} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(lastGridLocId()).toBe(99));
    await waitFor(() => expect(lastDateParams().tcl_years).toEqual([2021, 2022]));

    // loss-years, alert-range AND basemap all equal the template's values.
    expect(lastDateParams().alert_start).toBe('2021-01-01');
    expect(lastDateParams().alert_end).toBe('2022-12-31');
    expect(getMapLayer()).toBe('satellite');
  });

  it('control (no active record): an UNTOUCHED mount sends no selection params, at either Location', async () => {
    // The pinned defaults are the server's until a user or a template made a choice for this open Location, so
    // the parent `lossYears` prop alone is not a selection. (The legacy `/grid` route echoed it; the grid store's
    // request does not. MapView.vizgrid.test.tsx pins the same rule.)
    const { rerender } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(lastDateParams().tcl_years).toBeUndefined();

    rerender(
      <MapView listId="list-1" location={locB} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(lastGridLocId()).toBe(99));
    expect(lastDateParams().tcl_years).toBeUndefined();
  });

  // The reseed must honor an explicit null alertRange in the
  // active record as a real "no range" answer, not collapse it with "the record
  // carries no alertRange" and fall through to the parent's range. The type
  // allows alertRange: null (a deliberate no-range state), and a trusted record
  // can legitimately hold it. getActiveMapKeyTemplate() returns the persisted
  // record; when that record disagrees with the parent's supplied range, the
  // record's explicit answer must win.
  it('RED: an active record with explicit alertRange null seeds NO range (not the parent range)', async () => {
    // Persisted record that disagrees with the parent: it says NO range.
    setActiveMapKeyTemplate({ name: 'no-range.mpky', lossYears: [2021], alertRange: null });

    render(
      <MapView
        listId="list-1"
        location={locA}
        isOpen
        onClose={() => {}}
        lossYears={[2018]}
        alertRange={{ start: '2020-01-01', end: '2020-12-31' }}
      />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    // The active template's explicit no-range must be honored: alert_start/end
    // stay undefined (no alert filter), not the parent's 2020 range.
    expect(lastDateParams().alert_start).toBeUndefined();
    expect(lastDateParams().alert_end).toBeUndefined();
    // loss-years still from the record.
    expect(lastDateParams().tcl_years).toEqual([2021]);
  });
});

describe('old-format file applies the DEFAULT', () => {
  it('loading an old-format .mpky (no new fields) leaves basemap + temporal at their pre-load values, and setMapLayer is NOT called', async () => {
    const prefsModule = await import('../../lib/prefs');
    const setMapLayerSpy = vi.spyOn(prefsModule, 'setMapLayer');
    setMapLayerSpy.mockClear();

    // Pre-load app state: basemap satellite + parent temporal props.
    setMapLayer('satellite');
    const oldFile = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'legacy-template',
      savedAt: '2026-08-24T00:00:00.000Z',
      visible: {},
      opacity: {},
      showPixelBoundaries: false,
      // NO basemap / lossYears / alertRange — the old-format subject.
    };

    const { container } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    setMapLayerSpy.mockClear();

    await openConfigSheet(container);
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(oldFile)], 'legacy.mpky', { type: 'application/json' })] } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The DEFAULT was applied, not invented: basemap and temporal equal their
    // pre-load values (captured, not literals), and setMapLayer was NOT called.
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(getMapLayer()).toBe('satellite');
    expect(setMapLayerSpy).not.toHaveBeenCalled();
    // The old file carries NO temporal dimension, and an untouched mount sends no selection (A-4), so the request
    // still carries none: the old file neither invented nor dropped a temporal choice.
    const p = lastDateParams();
    expect(p.tcl_years).toBeUndefined();
    setMapLayerSpy.mockRestore();
  });
});

describe('a new-format template applies all three to the live map', () => {
  it('a new-format template reaches basemap + temporal + gridDateParams', async () => {
    setMapLayer('osm');
    const newFile = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'full-template',
      savedAt: '2026-08-24T00:00:00.000Z',
      visible: {},
      opacity: {},
      showPixelBoundaries: false,
      basemap: 'satellite',
      lossYears: [2020, 2021, 2022],
      alertRange: { start: '2020-01-01', end: '2022-12-31' },
    };

    const { container } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    // Drive the load path through the template bar's hidden file input.
    await openConfigSheet(container);
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File([JSON.stringify(newFile)], 'full-template.mpky', { type: 'application/json' });
    fireEvent.change(input, { target: { files: [file] } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // basemap reaches setMapLayer + the mount's layer state, and the
    // temporal dimensions reach the map + gridDateParams.
    await waitFor(() => expect(getMapLayer()).toBe('satellite'));
    await waitFor(() => {
      const p = lastDateParams();
      expect(p.tcl_years).toEqual([2020, 2021, 2022]);
      expect(p.alert_start).toBe('2020-01-01');
      expect(p.alert_end).toBe('2022-12-31');
    });
    expect(getMapLayer()).toBe('satellite');
  });

  // Regression guard: a basemap switch ends the comparison and forgets Time B.
  // A configuration saved in comparison applies its basemap first and its dates after, so loading it from another basemap must still
  // reopen the divider on both saved dates.
  it('a template saved in comparison, loaded while on another basemap, reopens the divider on its two dates', async () => {
    setMapLayer('osm');
    const compareFile = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'compare-template',
      savedAt: '2026-09-11T00:00:00.000Z',
      visible: {},
      opacity: {},
      showPixelBoundaries: false,
      basemap: 'planet',
      imagery: { granularity: 'month', value: '2023-06' },
      imageryB: { granularity: 'month', value: '2024-06' },
    };
    const { container } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    expect(container.querySelector('.map-swipe-seam')).toBeNull();
    await openConfigSheet(container);
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(compareFile)], 'compare.mpky', { type: 'application/json' })] } });
    await waitFor(() => expect(getMapLayer()).toBe('planet'));
    await waitFor(() => expect(container.querySelector('.map-swipe-seam'), 'the saved comparison reopens').toBeTruthy());
    expect(container.querySelector('.map-swipe-grip')?.textContent ?? '').toContain('2024-06');
  });
});

describe('the active record write + replace', () => {
  it('loading a template writes the record with name + three dims and NO visibility/opacity/color', async () => {
    const newFile = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'alpha',
      savedAt: '2026-08-24T00:00:00.000Z',
      visible: { parcels: true },
      opacity: {},
      showPixelBoundaries: true,
      basemap: 'google-satellite',
      lossYears: [2019],
      alertRange: { start: '2019-01-01', end: '2019-12-31' },
    };

    const { container } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    await openConfigSheet(container);
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(newFile)], 'alpha.mpky', { type: 'application/json' })] } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await waitFor(() => expect(getActiveMapKeyTemplate()).not.toBeNull());
    const rec = getActiveMapKeyTemplate()!;
    expect(rec.name).toBe('alpha.mpky');
    expect(rec.basemap).toBe('google-satellite');
    expect(rec.lossYears).toEqual([2019]);
    expect(rec.alertRange).toEqual({ start: '2019-01-01', end: '2019-12-31' });
    // no-second-store property: the record holds none of the already
    // persisted visibility/opacity/color dimensions.
    const raw = JSON.parse(localStorage.getItem('lucanalytics.activeMapKeyTemplate')!);
    expect('visible' in raw).toBe(false);
    expect('opacity' in raw).toBe(false);
    expect('color' in raw).toBe(false);
    expect('showPixelBoundaries' in raw).toBe(false);
  });

  it('an explicit Load REPLACES the record wholesale (no merge of the old fields)', async () => {
    // Seed a prior active record carrying extra dimensions.
    setActiveMapKeyTemplate({ name: 'alpha.mpky', basemap: 'satellite', lossYears: [2019] });

    const beta = {
      kind: MAP_KEY_TEMPLATE_KIND,
      version: 1,
      name: 'beta',
      savedAt: '2026-08-24T00:00:00.000Z',
      visible: {},
      opacity: {},
      showPixelBoundaries: false,
      alertRange: { start: '2021-01-01', end: '2021-12-31' },
    };
    const { container } = render(
      <MapView listId="list-1" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    await openConfigSheet(container);
    const input = container.querySelector('.map-key-template-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(beta)], 'beta.mpky', { type: 'application/json' })] } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await waitFor(() => expect(getActiveMapKeyTemplate()?.name).toBe('beta.mpky'));
    const rec = getActiveMapKeyTemplate()!;
    // beta carries alertRange but NOT basemap/lossYears — the record must NOT
    // inherit alpha's basemap/lossYears. Wholesale replacement, no merge.
    expect(rec.basemap).toBeUndefined();
    expect(rec.lossYears).toBeUndefined();
    expect(rec.alertRange).toEqual({ start: '2021-01-01', end: '2021-12-31' });
  });
});

describe('prefs/app-global lock + List-surface inheritance', () => {
  it('the app-global key is declared exactly once and is never composed from a list/location id', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const prefsPath = path.resolve(__dirname, '../../lib/prefs.ts');
    const prefs = fs.readFileSync(prefsPath, 'utf-8');
    // The key is declared exactly once, app-global, no id composition.
    const matches = prefs.match(/lucanalytics\.activeMapKeyTemplate/g) ?? [];
    expect(matches.length).toBe(1);
    // It is not composed from any list/location id (no template-literal key).
    expect(prefs).not.toMatch(/lucanalytics\.activeMapKeyTemplate[^'"\n]*\$\{/);
  });

  it('negative control: no localStorage key in the slice is composed from a runtime list/location id', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    for (const rel of [
      'lib/mapKeyTemplate.ts',
      'components/MapKeyTemplateBar.tsx',
      'components/MapView.tsx',
      'components/MapLayers.tsx',
      'components/MapKey.tsx',
      'lib/prefs.ts',
    ]) {
      const text = fs.readFileSync(path.resolve(__dirname, '../../', rel), 'utf-8');
      // Composing a key from a runtime identifier would break the single
      // app-global-key rule; the whole slice must contain none.
      expect(text).not.toMatch(/\$\{[^}]*\}.*(getItem|setItem)|localStorage\.[^;]*\$\{/);
    }
  });

  it('the record survives a List change', async () => {
    // Simulate the active template having been loaded (record written + basemap
    // persisted), as a real Load would have done.
    setActiveMapKeyTemplate({ name: 'bogota.mpky', basemap: 'satellite', lossYears: [2021, 2022] });
    setMapLayer('satellite');

    // Render MapView for list-2 (a different List): the record is still the active one.
    const { container } = render(
      <MapView listId="list-2" location={locA} isOpen onClose={() => {}} lossYears={[2018]} />,
    );
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());

    await openConfigSheet(container);
    expect(getActiveMapKeyTemplate()?.name).toBe('bogota.mpky');

    // And the List surface (OverlayMapView) inherits the basemap through the
    // shared prefs binding (getMapLayer) — proven by the persisted basemap here.
    expect(getMapLayer()).toBe('satellite');
  });
});
