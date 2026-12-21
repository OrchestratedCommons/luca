// SPDX-License-Identifier: Apache-2.0

// The Details drawer's map follows the raising tab's group: the group and its EF request reach the
// map and the hook, the basemap follows the group, the PDF is held while the EF group shows, and the readiness
// read carries the EF request. The map surface is a recorder (LocationDetailDrawer.vizgrid.test.tsx's pattern);
// the basemap case renders the real LocationBoundaryMap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { AppMeta } from '../types/results';
import { footprintB } from '../lib/renderBands';
import { groupRegistry } from '../lib/mapGroups';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

const boundaryProps = vi.hoisted(() => ({ current: null as any }));
const REAL = vi.hoisted(() => ({ useReal: false }));

vi.mock('./LocationBoundaryMap', async (importOriginal) => {
  const React_ = await import('react');
  const actual = await importOriginal<typeof import('./LocationBoundaryMap')>();
  return {
    default: React_.forwardRef((props: any, ref: any) => {
      boundaryProps.current = props;
      React_.useEffect(() => {
        props.onZoomChange?.(12);
        props.onViewChange?.([-74.18, 4.52, -74.02, 4.68]);
      }, [props.onZoomChange, props.onViewChange]);
      if (REAL.useReal) return React_.createElement(actual.default, { ...props, ref });
      return React_.createElement('div', { 'data-testid': 'boundary-map-mock' });
    }),
  };
});

vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url }: any) => <div data-testid="boundary-tile" data-url={url} />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Circle: () => null,
  Rectangle: () => null,
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLocationDetail: vi.fn(),
    updateLocation: vi.fn(),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    getExportPermission: vi.fn(async () => ({ permitted: true })),
    downloadPdfReport: vi.fn(),
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getCaptureReadinessConfig: vi.fn(async () => ({ budgetMs: 10_000 })),
    getEfLocationYears: vi.fn(async () => []),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
  };
});
vi.mock('../lib/pdfCapture', () => ({ captureReportPanels: vi.fn(), setZarrVeil: vi.fn(() => () => {}) }));
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'light', label: 'Light', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

import { getLocationDetail, getVizCells, postVizEnsure } from '../api/endpoints';

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.18, 4.52], [-74.02, 4.52], [-74.02, 4.68], [-74.18, 4.68], [-74.18, 4.52]]],
};
const LOCATION_BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];
const META: AppMeta = {
  loss_years: [2018], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {}, viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};
const EF = { years: [2002, 2003], pool: [2001, 2002, 2003, 2004] };

const detail = (locationId: number) => ({
  location_id: locationId, name: `Loc ${locationId}`, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
  post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 }, drivers: {}, alert_area_ha: 12, sbtn_alert_area_ha: 8, jrc_alert_area_ha: 4,
  window_start: '2025-01-01', window_end: '2025-12-31', dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
});

/** Every readiness cell determined, for both layers the drawn answer names. */
function readinessLayers() {
  const B = footprintB(...LOCATION_BOUNDS);
  const r0 = B.row0 / 64; const c0 = B.col0 / 64;
  const R = Math.floor(r0 / 512); const C = Math.floor(c0 / 512);
  const h = B.row1 / 64 - R * 512; const w = B.col1 / 64 - C * 512;
  const words = Array.from({ length: h * w }, () => wireWord(2, 100));
  return (['tcl', 'eftcl'] as const).map((id) => syntheticLayer({ id, chunks: [syntheticChunkAt(64, R, C, h, w, words)] }));
}

const renderDrawer = (props: Record<string, unknown> = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META}>
        <LocationDetailDrawer listId="demo" locationId={7} isOpen onClose={() => {}} analyses={['post2020', 'alerts', 'ef']} {...props} />
      </MetaValueProvider>
    </I18nextProvider>,
  );

const cellCalls = () => vi.mocked(getVizCells).mock.calls.map((c) => c[1]);

beforeEach(() => {
  resetCellDetailModeForTests();
  vi.clearAllMocks();
  localStorage.clear();
  boundaryProps.current = null;
  REAL.useReal = false;
  vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc) as never);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: q.factor === 64 ? readinessLayers() : [syntheticLayer({ id: 'tcl' }), syntheticLayer({ id: 'eftcl' })],
    }),
  );
});
afterEach(() => cleanup());

describe('the drawer carries the raising tab’s map group', () => {
  it('EF-raised: the map gets group ef (an eftcl row, no JRC/SBTN row, tcl/alerts off); Post and Alerts keep the default', async () => {
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    await waitFor(() => expect(boundaryProps.current?.mapGroup).toBe('ef'));
    const ids = groupRegistry('ef', 'production').map((l) => l.id);
    expect(ids).toContain('pixel-eftcl');
    expect(ids).not.toContain('pixel-jrc');
    expect(ids).not.toContain('pixel-sbtn');
    cleanup();
    boundaryProps.current = null;
    renderDrawer({ mapGroup: 'post2020_alerts' });
    await waitFor(() => expect(boundaryProps.current?.mapGroup).toBe('post2020_alerts'));
    expect(boundaryProps.current.efShownYears).toBeUndefined();
    cleanup();
    boundaryProps.current = null;
    renderDrawer({});
    await waitFor(() => expect(boundaryProps.current?.mapGroup).toBe('post2020_alerts'));
  });

  it('EF drawer: the drawn cells request carries ef_tcl_years = the tab’s range; Post’s request has none', async () => {
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    await waitFor(() => expect(cellCalls().some((q) => q.factor !== 64)).toBe(true));
    expect(cellCalls().filter((q) => q.factor !== 64).every((q) => q.ef_tcl_years?.join() === '2002,2003')).toBe(true);
    expect(boundaryProps.current.efShownYears).toEqual([2002, 2003]);
    cleanup();
    vi.mocked(getVizCells).mockClear();
    vi.mocked(postVizEnsure).mockClear();
    renderDrawer({ mapGroup: 'post2020_alerts' });
    await waitFor(() => expect(cellCalls().length).toBeGreaterThan(0));
    for (const q of cellCalls()) expect('ef_tcl_years' in q).toBe(false);
    // Both the readiness ensure and the drawn ensure of the Post render must have happened before asserting.
    await waitFor(() => {
      const ensures = vi.mocked(postVizEnsure).mock.calls;
      expect(ensures.some((c) => c[2] === 64)).toBe(true);
      expect(ensures.some((c) => c[2] !== 64)).toBe(true);
    });
    for (const c of vi.mocked(postVizEnsure).mock.calls) expect(c[3]).toBeUndefined();
  });

  it('EF drawer: the readiness read carries the EF request too', async () => {
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    await waitFor(() => expect(cellCalls().some((q) => q.factor === 64)).toBe(true));
    for (const q of cellCalls().filter((c) => c.factor === 64)) expect(q.ef_tcl_years).toEqual([2002, 2003]);
    const readinessEnsures = vi.mocked(postVizEnsure).mock.calls.filter((c) => c[2] === 64);
    expect(readinessEnsures.length).toBeGreaterThan(0);
    expect(readinessEnsures.every((c) => c[3]?.efLookback === true)).toBe(true);
  });
});

describe('the drawer basemap follows the shown group', () => {
  const tileUrl = async () => (await screen.findByTestId('boundary-tile')).getAttribute('data-url');

  it('no stored choice: EF and Post both open on osm; a stored EF choice wins and stays the EF group\'s own', async () => {
    REAL.useReal = true;
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    await waitFor(async () => expect(await tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    cleanup();
    renderDrawer({ mapGroup: 'post2020_alerts' });
    await waitFor(async () => expect(await tileUrl()).toMatch(/\/api\/basemap\/osm\//));
    cleanup();
    localStorage.setItem('lucanalytics.mapLayer.ef', 'light');
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    await waitFor(async () => expect(await tileUrl()).toMatch(/\/api\/basemap\/light\//));
    cleanup();
    renderDrawer({ mapGroup: 'post2020_alerts' });
    await waitFor(async () => expect(await tileUrl()).not.toMatch(/basemap\/light/));
  });
});

describe('the PDF is no longer held for the EF group', () => {
  it('an EF-raised drawer offers the PDF button under the same conditions as a Post-raised one', async () => {
    renderDrawer({ mapGroup: 'ef', efLookback: EF });
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false), { timeout: 8000 });
    expect(screen.queryByText(/not yet available for the emissions-factors map/)).toBeNull();
  });

  it('a Post drawer’s PDF button is enabled once readiness is ready', async () => {
    renderDrawer({ mapGroup: 'post2020_alerts' });
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false), { timeout: 8000 });
  });
});
