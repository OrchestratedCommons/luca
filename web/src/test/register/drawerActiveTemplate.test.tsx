// SPDX-License-Identifier: Apache-2.0
//
// The Location Details drawer map consumes the active map-key template (basemap) from the
// shared prefs store and loader config, exactly like the standard Map View (MapView.tsx)
// and the list overlay (OverlayMapView.tsx).
//
// Guarded defect: LocationBoundaryMap.tsx resolved its basemap at module scope from a
// literal 'osm' and an empty loader config stub, so no user action could change what the
// drawer paints: it painted OSM/road while the active template selected Google Satellite.
//
// - Set the shared basemap state to google-satellite, mock the loader config with Google
//   Satellite configured, render the drawer with geometry, and assert the drawer's
//   TileLayer url carries `map_type=satellite`.
// - Parametrised over every PROVIDER_REGISTRY id: the drawer's rendered tile
//   url/attribution/maxNativeZoom equal `resolveRenderBasemap(<active>, cfg,
//   'single-location')`, and an unavailable provider substitutes to osm exactly as the
//   standard view does.
// - The PDF map-pair inherits the same state: the node handed to `captureReportPanels` is
//   the drawer `.map-container` carrying the satellite tile, and the fail-closed
//   no-geometry refusal still holds.
//
// The tile layer is mounted through the rleaflet stub (same pattern as
// LocationDetailDrawer.pdfExport.test.tsx): the stub records the resolved
// url/attribution/maxNativeZoom so the test can assert on the actual render.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import { setMapLayer, type MapLayer } from '../../lib/prefs';
import {
  getHealth,
  getLocationDetail,
  getExportPermission,
  downloadPdfReport,
  getVizCells,
  postVizEnsure,
} from '../../api/endpoints';
import {
  PROVIDER_REGISTRY,
  resolveRenderBasemap,
  normalizeMapsLoaderConfig,
  type BasemapId,
} from '../../lib/basemaps';
import { composePdfReport } from '../../lib/pdfReport';
import { captureReportPanels } from '../../lib/pdfCapture';

// --- rleaflet stub: the drawer tile layer records the resolved url/attribution/maxNativeZoom.
vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url, attribution, maxNativeZoom }: any) => (
    <div
      data-testid="boundary-tile"
      data-url={url}
      data-attribution={attribution}
      data-maxnativezoom={String(maxNativeZoom)}
    />
  ),
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
  useMapEvents: () => {},
}));

// --- the shared capabilities fetch, mocked (both other mounts use the same seam).
vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
  __resetMapsConfigForTest: vi.fn(),
}));

// --- drawer network seam (extended factory).
vi.mock('../../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
  getHealth: vi.fn(),
  getCaptureReadinessConfig: vi.fn(async () => undefined),
  // The grid store is the only map path.
  getVizCells: vi.fn(),
  postVizEnsure: vi.fn(),
}));

// This suite is about the basemap the drawer paints, not the readiness derivation (its own
// suites are `captureAnalysisInput.vizgrid.test.ts` and `LocationDetailDrawer.vizgrid.test.tsx`), so the
// derivation is pinned to READY here and the map's own routes are stubbed.
vi.mock('../../lib/captureAnalysisInput', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/captureAnalysisInput')>();
  return { ...actual, vizgridAnalysisStateFor: vi.fn(() => 'READY') };
});



// --- capture path is stubbed; the fail-closed null contract is mirrored here.
vi.mock('../../lib/pdfCapture', () => ({
  captureReportPanels: vi.fn(),
  setZarrVeil: vi.fn(() => () => {}),
}));

vi.mock('../../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/pdfReport')>();
  return {
    ...actual,
    composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })),
  };
});

// The epoch is held by the drawer via useTileEpoch. The export tests
// need the readiness gate to settle READY (the real epoch's TileLayer is mocked and
// fires no tile events), so mount a controlled settled epoch and drive the analysis arm
// to READY via the grid mock.
const settledSnapshotFn = (): any => ({
  started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null,
});
const epochFake: any = {
  handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
  reader: { snapshot: vi.fn(settledSnapshotFn) },
  snapshot: vi.fn(settledSnapshotFn),
};
vi.mock('../../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) => (key == null ? null : epochFake),
}));

/** Full capabilities payload: every registry provider configured. */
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

/** google provider unconfigured ⇒ google-satellite (and google road) unavailable ⇒ OSM. */
const GOOGLE_SAT_UNCONFIGURED = {
  providers: ALL_CONFIGURED.providers.map((p) =>
    p.id === 'google' ? { ...p, configured: false } : p),
  satellite: ALL_CONFIGURED.satellite,
};

/** A Complete location detail with a polygon on the wire (so the drawer is measured
 *  and the boundary map + PDF action are offered, per the no-metrics-until-finished gate). */
const completeDetail = {
  location_id: 42,
  name: 'Parcel 42',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 },
  drivers: {},
  alert_area_ha: null,
  sbtn_alert_area_ha: null,
  jrc_alert_area_ha: null,
  window_start: null,
  window_end: null,
  dominant_driver: null,
  is_tie: false,
  geometry_geojson: {
    type: 'Polygon',
    coordinates: [[[-74.1, 4.6], [-74.1, 4.7], [-74.0, 4.7], [-74.0, 4.6], [-74.1, 4.6]]],
  },
};

const DRAWER_IDS = PROVIDER_REGISTRY.map((p) => p.id);

/** Assert on the actual resolved basemap the standard view would render for `id`. */
function expectedBasemap(id: BasemapId) {
  return resolveRenderBasemap(id, normalizeMapsLoaderConfig(ALL_CONFIGURED as any), 'single-location');
}

function boundaryTile() {
  const el = screen.queryByTestId('boundary-tile');
  if (!el) return null;
  return {
    url: el.getAttribute('data-url') ?? '',
    attribution: el.getAttribute('data-attribution') ?? '',
    maxNativeZoom: Number(el.getAttribute('data-maxnativezoom')),
  };
}

async function renderDrawerWithBasemap(id: MapLayer, cfg = ALL_CONFIGURED) {
  setMapLayer(id);
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(cfg as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationDetail).mockResolvedValue(completeDetail as any);

  render(
    <I18nextProvider i18n={i18n}>
      <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
    </I18nextProvider>,
  );

  // drawer resolves detail → boundary map mounts with geometry.
  await screen.findByText('Parcel 42');
}

/**
 * Waiting for one async result and then reading a different one is a race with no failure mode
 * of its own: it passes whenever the second thing happens to have landed already.
 *
 * `renderDrawerWithBasemap` awaits the drawer's text ('Parcel 42'), which resolves on the
 * location-detail path. The boundary tile mounts on a different path (the maps-loader config),
 * and the presence assertions then read it with a synchronous `queryByTestId`, which returns null
 * without retrying. The two awaits are not the same event, so the presence assertions wait for
 * the tile themselves.
 *
 * The helper itself must not hard-wait for the tile: the 'planet' case asserts the tile is absent
 * by design (no resolvable imagery month, so no tile layer), and a wait there would hang on a
 * correct absence. So only the presence assertions wait.
 */
async function boundaryTilePresent() {
  await screen.findByTestId('boundary-tile');
  return boundaryTile();
}

function canvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // The grid store is the only map path: the drawer's map always asks.
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: 'job-1', job_state: 'ready' } as never);
  vi.mocked(getVizCells).mockResolvedValue({ layers: [] } as never);
  // Drive the analysis arm to READY so the readiness gate lets capture proceed.
  // The no-metrics-until-finished gate must permit the export, otherwise the capture-path assertion
  // can never be reached (a refused export refuses before capture).
  vi.mocked(getExportPermission).mockResolvedValue({
    permitted: true,
    reason: null,
    list_status: 'INCOMPLETE',
    computed: 37,
    total: 100,
    counts_trustworthy: true,
  } as any);
  // Mirror the real captureReportPanels contract so a non-null root yields a capture
  // (composePdfReport is then exercised) while a null root still refuses, which keeps the
  // fail-closed control honest.
  vi.mocked(captureReportPanels).mockImplementation(async (node) => {
    if (!node) return null;
    return { left: canvas(), right: canvas(), scale: 1, legend: null };
  });
});

describe('the Details-drawer map CONSUMES the active template', () => {
  // ---- google-satellite follows prefs ----
  it('with google-satellite active, the drawer tile carries map_type=satellite', async () => {
    await renderDrawerWithBasemap('google-satellite');

    // The drawer mount must have read the shared store → satellite template renders.
    const tile = await boundaryTilePresent();
    expect(tile).not.toBeNull();
    expect(tile!.url).toMatch(/map_type=satellite/);
  });

  // ---- parametrised over every PROVIDER_REGISTRY id ----
  for (const id of DRAWER_IDS) {
    it(`drawer tile equals the standard-view resolution for ${id}`, async () => {
      await renderDrawerWithBasemap(id);
      const expected = expectedBasemap(id);

      if (id === 'planet') {
        // The drawer has no resolvable imagery month, so a temporal provider
        // renders no tile layer (matching MapView.tsx no-ym behaviour). It never
        // emits a {ym}-unsubstituted or empty-ym URL.
        expect(boundaryTile()).toBeNull();
        return;
      }

      const tile = await boundaryTilePresent();
      expect(tile).not.toBeNull();
      expect(tile!.url).toBe(expected.url);
      expect(tile!.attribution).toBe(expected.attribution);
      expect(tile!.maxNativeZoom).toBe(expected.maxNativeZoom);
    });
  }

  // ---- substitution: unavailable google-satellite -> OSM, no silent divergence ----
  it('unconfigured google-satellite substitutes to osm exactly as the standard view', async () => {
    await renderDrawerWithBasemap('google-satellite', GOOGLE_SAT_UNCONFIGURED);

    const tile = await boundaryTilePresent();
    expect(tile).not.toBeNull();
    expect(tile!.url).toMatch(/\/api\/basemap\/osm\/tiles\//);
    // must equal the standard view's own resolution for the same substitution
    const expected = resolveRenderBasemap(
      'google-satellite',
      normalizeMapsLoaderConfig(GOOGLE_SAT_UNCONFIGURED as any),
      'single-location',
    );
    expect(tile!.url).toBe(expected.url);
    expect(tile!.attribution).toBe(expected.attribution);
  });

  // ---- the PDF map-pair inherits the same state, verified not assumed ----
  it('the node handed to captureReportPanels is the drawer .map-container with the satellite tile', async () => {
    await renderDrawerWithBasemap('google-satellite');

    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());

    const capturedNode = vi.mocked(captureReportPanels).mock.calls[0][0] as HTMLElement | null;
    expect(capturedNode).toBeTruthy();
    expect(capturedNode!.className).toContain('map-container');
    // The live tile inside that capture root carries the satellite template.
    expect(capturedNode!.querySelector('[data-testid="boundary-tile"]')).not.toBeNull();
    expect(
      capturedNode!.querySelector('[data-testid="boundary-tile"]')!.getAttribute('data-url'),
    ).toMatch(/map_type=satellite/);
    expect(downloadPdfReport).toHaveBeenCalledWith('location-42-report.pdf', expect.any(Blob));
  });

  // ---- fail-closed control: no geometry => capture refuses with null root ----
  it('no geometry ⇒ capture(null) refusal holds (fail-closed unchanged)', async () => {
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
    vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...completeDetail,
      geometry_geojson: null,
    } as any);
    vi.mocked(getExportPermission).mockResolvedValue({
      permitted: true,
      reason: null,
      list_status: 'INCOMPLETE',
      computed: 37,
      total: 100,
      counts_trustworthy: true,
    } as any);

    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );

    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(vi.mocked(captureReportPanels).mock.calls[0][0]).toBeNull();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});
