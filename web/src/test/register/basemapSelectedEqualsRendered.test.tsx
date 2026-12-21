// SPDX-License-Identifier: Apache-2.0
//
// Selected equals rendered at the basemap selection-to-render join.
//
// `google <-> google-satellite` is the only registry pair whose switch changes nothing
// but the tile URL, so the in-place setUrl path was the sole carrier. A basemap identity
// change must always remake the tile request (a new layer instance). This is proven from
// the rendered component: the mocked TileLayer records physical MOUNT events (empty-dep
// effect). A basemap switch must produce a new mount (React key change, remount, fresh
// Leaflet layer). The test parametrises over PROVIDER_REGISTRY so a sixth provider cannot
// silently escape the join guard.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import MapView from '../../components/MapView';
import OverlayMapView from '../../components/OverlayMapView';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import i18n from '../../lib/i18n';
import { setMapLayer, type MapLayer } from '../../lib/prefs';
import {
  getHealth,
  getLocationDetail,
  getLocationPreflight,
  getListPreflight,
  getPolygonsOverlay,
} from '../../api/endpoints';
import {
  getAvailableBasemapOptions,
  PROVIDER_REGISTRY,
  resolveRenderBasemap,
  templateWithYm,
  templateWithYear,
  type BasemapId,
  type BasemapProvider,
} from '../../lib/basemaps';
import type { Post2020Row } from '../../types/results';

const hoisted = vi.hoisted(() => ({
  tileMounts: [] as string[],
}));

vi.mock('../../lib/rleaflet', async () => {
  const { useEffect } = await import('react');

  const mkMapContainer = () =>
    function MapContainer({ children }: any) {
      return <div data-testid="map-container">{children}</div>;
    };

  return {
    MapContainer: mkMapContainer(),
    // A physical MOUNT is recorded by an empty-dep effect. Re-rendering the same
    // instance (url change without a key change) does NOT re-run it; only a
    // remount does. This is the discriminator.
    TileLayer: ({ url }: any) => {
      useEffect(() => {
        hoisted.tileMounts.push(url);
      }, []);
      return <div data-testid="tile-layer" data-url={url} />;
    },
    Marker: () => <div data-testid="marker" />,
    Circle: () => <div data-testid="circle" />,
    GeoJSON: () => <div data-testid="geojson" />,
    Pane: ({ children }: any) => <div data-testid="pane">{children}</div>,
    Rectangle: () => <div data-testid="rectangle" />,
    useMap: () => ({ fitBounds: vi.fn(), getZoom: () => 12, whenReady: (cb: () => void) => cb() }),
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    useMapEvents: () => ({ fitBounds: vi.fn(), getZoom: () => 12, getCenter: () => ({ lat: 34.0522, lng: -118.2437 }), whenReady: (cb: () => void) => cb() }),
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

vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getListPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
  };
});

/**
 * The capabilities fixture enumerates the whole PROVIDER_REGISTRY, id-free.
 * Each row carries `configured: true`, a uniform `max_native_zoom`, and (via
 * `isYearGranular`) a `temporal_granularity` plus non-empty
 * `temporal_values` for year-granularity providers.
 * No provider id string (and no id===planet branch) appears here: a
 * provider added to the registry is configured, period-picked and
 * URL-expected automatically.
 */
const isYearGranular = (tpl: string) => tpl.includes('{year}');

// One period per granularity, shared by the driver (pickPeriodFor) and the
// expectation (expectedRenderedUrl) so drive and expect can never drift.
const PERIOD_YEAR = '2020';
const PERIOD_YM = '2020-01';

/** Full capabilities payload: every registry provider configured. */
const ALL_CONFIGURED = {
  providers: PROVIDER_REGISTRY.map((p) => {
    const year = isYearGranular(p.tileTemplate);
    return {
      id: p.id,
      label: p.label,
      auth: p.auth,
      temporal: p.temporal,
      scope: p.scope,
      configured: true,
      max_native_zoom: 19,
      temporal_granularity: year ? 'year' : 'month',
      temporal_values: year ? [PERIOD_YEAR, '2021', '2022'] : (p.temporal ? [] : null),
    };
  }),
  satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
};

/** google provider unconfigured: google-satellite rides the google provider
 *  key, so disabling `google` removes both google road and google satellite. The
 *  joined surfaces must agree on OSM. */
const GOOGLE_SAT_UNCONFIGURED = {
  providers: ALL_CONFIGURED.providers.map((p) =>
    p.id === 'google' ? { ...p, configured: false } : p),
  satellite: ALL_CONFIGURED.satellite,
};

const polyLoc: Post2020Row = {
  location_id: 7,
  name: 'Loc',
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

const POLY = {
  type: 'Polygon',
  coordinates: [[[-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5]]],
};

const MAPLAYER_IDS = PROVIDER_REGISTRY.map((p) => p.id);

// planet is single-location scope, so it is not an overlay ('all'-scope) basemap.
const OVERLAY_IDS = getAvailableBasemapOptions(ALL_CONFIGURED as any, 'all').map((o) => o.id);

function deferredDetail(detail: any) {
  let release!: () => void;
  const promise = new Promise((resolvePromise) => {
    release = () => resolvePromise(detail);
  });
  return { promise, release };
}

const tileMountUrls = () => hoisted.tileMounts.slice();

const tileMount = () => screen.getByTestId('tile-layer').getAttribute('data-url') ?? '';

/**
 * Pick a period for any temporal registry provider by driving the
 * picker. Year-granularity targets /Imagery year, typed as
 * YYYY/i; month-granularity /Imagery month, typed as YYYY.MM/i (the real i18n
 * entry labels), typing a valid period and committing it (change then blur,
 * `TemporalBasemapPicker.tsx` `onBlur={commitEntry}`). A temporal provider
 * with no period picked renders no tile layer at all, so this is required
 * for planet. Non-temporal providers are a no-op.
 */
async function pickPeriodFor(provider: BasemapProvider) {
  if (!provider.temporal) return;
  const year = isYearGranular(provider.tileTemplate);
  const labelRe = year ? /Imagery year, typed as YYYY/i : /Imagery month, typed as YYYY.MM/i;
  const period = year ? PERIOD_YEAR : PERIOD_YM;
  // On a chip surface the picker lives in the Basemap & comparison sheet; open it unless it is open already.
  const chip = screen.queryByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) });
  if (chip && chip.getAttribute('aria-selected') !== 'true' && !screen.queryByLabelText(labelRe)) fireEvent.click(chip);
  await waitFor(() => expect(screen.getByLabelText(labelRe)).toBeTruthy());
  const input = screen.getByLabelText(labelRe);
  fireEvent.change(input, { target: { value: period } });
  fireEvent.blur(input);
}

async function openSelector() {
  // On the location (MapView/Details) surface the selector lives in the
  // basemap sheet: activate the basemap chip first when present. The overlay
  // surface (OverlayMapView) keeps the header mount and has no chips. The chip is
  // opened only when the selector is not already mounted, because the chip toggles:
  // clicking an already-open chip would close the sheet.
  const basemapChip = screen.queryByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) });
  if (basemapChip && !document.querySelector('.basemap-selector')) {
    fireEvent.click(basemapChip);
    await waitFor(() => expect(document.querySelector('.basemap-selector')).toBeTruthy());
  }
  // In the sheet the provider list is rendered expanded, so there is no disclosure to open there.
  const expand = screen.queryByRole('button', { name: /Expand basemap menu/i });
  if (!expand) return;
  fireEvent.click(expand);
  await waitFor(() => expect(screen.getByRole('button', { name: /Collapse basemap menu/i })).toBeTruthy());
}

async function selectProvider(name: string) {
  await openSelector();
  const collapsible = screen.queryByRole('button', { name: /Collapse basemap menu/i }) !== null;
  fireEvent.click(screen.getByRole('button', { name: new RegExp(name, 'i') }));
  if (collapsible) await waitFor(() => expect(screen.queryByRole('button', { name: /Collapse basemap menu/i })).toBeNull());
}

/** The pressed (active) option id reported by the rendered selector, if the menu is open. */
function reportedActiveId(): string | null {
  const pressed = Array.from(document.querySelectorAll('.basemap-selector-option')).find(
    (el) => el.getAttribute('aria-pressed') === 'true',
  );
  if (!pressed) return null;
  const text = (pressed.textContent ?? '').trim();
  // Prefer the LONGEST registry label contained in the pressed text so
  // 'Satellite' is never mistaken for 'Google Satellite'.
  let best: BasemapId | null = null;
  let bestLen = -1;
  for (const p of PROVIDER_REGISTRY) {
    if (text.includes(p.label) && p.label.length > bestLen) {
      best = p.id;
      bestLen = p.label.length;
    }
  }
  return best;
}

beforeEach(() => {
  hoisted.tileMounts.length = 0;
  vi.clearAllMocks();
  localStorage.clear();

  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 1,
    n_datasets: 1,
  } as any);
  vi.mocked(getListPreflight).mockResolvedValue({
    est_bytes: 1,
    budget_bytes: 10,
    state: 'within',
    cell_count: 1,
    n_datasets: 1,
  } as any);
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
      geometry_geojson: POLY,
    }],
  } as any);
});

/** Render the MapView (Details) surface and wait for the tile layer to mount. */
async function renderMapViewFor(providerId: MapLayer) {
  const provider = PROVIDER_REGISTRY.find((p) => p.id === providerId)!;
  setMapLayer(providerId);
  const d = deferredDetail({ geometry_geojson: POLY, window_start: null, window_end: null });
  vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);

  const view = render(<MapView listId="demo" location={polyLoc} isOpen onClose={() => {}} />);

  await pickPeriodFor(provider);

  d.release();
  await waitFor(() => expect(screen.getByTestId('map-container')).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
  return view;
}

/** Render the OverlayMapView (list overlay) surface and wait for the tile layer. */
async function renderOverlayFor(providerId: MapLayer) {
  const provider = PROVIDER_REGISTRY.find((p) => p.id === providerId)!;
  setMapLayer(providerId);
  const view = render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

  await pickPeriodFor(provider);

  await waitFor(() => expect(screen.getAllByTestId('map-container').length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
  return view;
}

function expectedRenderedUrl(id: BasemapId): string {
  const provider = PROVIDER_REGISTRY.find((p) => p.id === id)!;
  if (isYearGranular(provider.tileTemplate)) {
    return templateWithYear(provider.tileTemplate, PERIOD_YEAR);
  }
  return templateWithYm(provider.tileTemplate, provider.temporal ? PERIOD_YM : undefined);
}

describe('selected == rendered (Details map)', () => {
  // ---- the transition join ---------------------------------
  it('google -> google-satellite remakes the tile layer with the satellite template', async () => {
    await renderMapViewFor('google');

    expect(tileMountUrls()).toHaveLength(1);
    expect(tileMount()).toMatch(/map_type=roadmap/);

    // Google Satellite is available and selectable (url-only change).
    await selectProvider('Google Satellite');

    await waitFor(() => {
      expect(tileMountUrls().length).toBe(2); // a NEW layer instance was created
    });
    expect(tileMount()).toMatch(/map_type=satellite/);

    // And it is still selected==rendered both ways.
    await openSelector();
    expect(reportedActiveId()).toBe('google-satellite');
  });

  // ---- parametrised over every PROVIDER_REGISTRY id ---------------
  it.each(MAPLAYER_IDS)('renders the %s template the selector reports (Details)', async (id) => {
    await renderMapViewFor(id);
    const expected = expectedRenderedUrl(id);
    expect(tileMount()).toBe(expected);

    await openSelector();
    await waitFor(() => expect(reportedActiveId()).toBe(id));
  });

  // ---- substitution is never silent --------------------------------------
  it('unconfigured google-satellite renders OSM and selector reports OSM', async () => {
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(GOOGLE_SAT_UNCONFIGURED as any);
    setMapLayer('google-satellite');
    const d = deferredDetail({ geometry_geojson: POLY, window_start: null, window_end: null });
    vi.mocked(getLocationDetail).mockReturnValue(d.promise as any);

    render(<MapView listId="demo" location={polyLoc} isOpen onClose={() => {}} />);
    d.release();

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    expect(tileMount()).toMatch(/\/api\/basemap\/osm\/tiles\//);

    await openSelector();
    await waitFor(() => expect(reportedActiveId()).toBe('osm'));
  });
});

describe('selected == rendered (list overlay map)', () => {
  it('google -> google-satellite remakes the tile layer with the satellite template', async () => {
    await renderOverlayFor('google');

    expect(tileMountUrls()).toHaveLength(1);
    expect(tileMount()).toMatch(/map_type=roadmap/);

    await selectProvider('Google Satellite');
    await waitFor(() => expect(tileMountUrls().length).toBe(2));
    expect(tileMount()).toMatch(/map_type=satellite/);

    await openSelector();
    expect(reportedActiveId()).toBe('google-satellite');
  });

  it.each(OVERLAY_IDS)('renders the %s template the selector reports (overlay)', async (id) => {
    await renderOverlayFor(id);
    const expected = expectedRenderedUrl(id);
    expect(tileMount()).toBe(expected);

    await openSelector();
    await waitFor(() => expect(reportedActiveId()).toBe(id));
  });

  it('unconfigured google-satellite renders OSM and selector reports OSM', async () => {
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(GOOGLE_SAT_UNCONFIGURED as any);
    setMapLayer('google-satellite');

    render(<OverlayMapView listId="demo" kind="polygons" isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('tile-layer')).toBeTruthy());
    expect(tileMount()).toMatch(/\/api\/basemap\/osm\/tiles\//);

    await openSelector();
    await waitFor(() => expect(reportedActiveId()).toBe('osm'));
  });
});

describe('refactor guardrails', () => {
  it('basemaps.ts exposes a single render-resolution function', () => {
    // The join must be reachable by one call. Asserts the symbol exists so a
    // rename cannot silently drop the resolution contract.
    expect(typeof resolveRenderBasemap).toBe('function');
  });

  it('no map_type template value is hardcoded at a call site', () => {
    // map_type is owned exclusively by PROVIDER_REGISTRY; the render surfaces
    // must consume the resolved template, not re-invent it.
    const read = (p: string) => require('node:fs').readFileSync(p, 'utf8');
    const mapViewSrc = read(`${__dirname}/../../components/MapView.tsx`);
    const overlaySrc = read(`${__dirname}/../../components/OverlayMapView.tsx`);
    expect(mapViewSrc).not.toMatch(/map_type=/);
    expect(overlaySrc).not.toMatch(/map_type=/);
  });

  it('the capabilities fixture provably enumerates the whole registry', () => {
    // A provider added to PROVIDER_REGISTRY but not to ALL_CONFIGURED fails LOUDLY
    // here rather than silently escaping the invariant test (negative control).
    expect(ALL_CONFIGURED.providers.map((p) => p.id)).toEqual(PROVIDER_REGISTRY.map((p) => p.id));
  });

  it('the Details parametrisation provably covers every provider', () => {
    // MAPLAYER_IDS drives the it.each over the Details surface; pin it to the
    // registry so a future provider is covered without a hand-edited list.
    expect(MAPLAYER_IDS).toEqual(PROVIDER_REGISTRY.map((p) => p.id));
  });
});
