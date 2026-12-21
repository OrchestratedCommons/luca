// SPDX-License-Identifier: Apache-2.0
//
// An EF-measured location shows its EF map (drawer + PDF) even when post2020 is not measured. The map
// mounts under one predicate shared with the header; F-1 holds (no map for an unfinished EF analysis).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { AppMeta } from '../types/results';

const boundaryProps = vi.hoisted(() => ({ current: null as any }));
vi.mock('./LocationBoundaryMap', async () => {
  const React_ = await import('react');
  return {
    default: React_.forwardRef((props: any) => {
      boundaryProps.current = props;
      React_.useEffect(() => {
        props.onZoomChange?.(12);
        props.onViewChange?.([-74.18, 4.52, -74.02, 4.68]);
      }, [props.onZoomChange, props.onViewChange]);
      return React_.createElement('div', { 'data-testid': 'boundary-map-mock' });
    }),
  };
});
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [{ id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 }],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));
vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div>{children}</div>,
  TileLayer: () => null,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Circle: () => null,
  Rectangle: () => null,
}));
// jsdom has no tile layer to settle, so the readiness WAIT is stubbed as permitted; the drawer's own readiness source
// (the switch observation) and its map group are real.
vi.mock('../lib/captureWait', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/captureWait')>();
  return {
    ...actual,
    // On the EF map the stub waits until the drawer has asked for the EF cells (what the real wait would gate on).
    waitForCaptureReadiness: vi.fn(async () => {
      if (boundaryProps.current?.mapGroup === 'ef') {
        const { getVizCells: cells } = await import('../api/endpoints');
        await vi.waitFor(() => expect(vi.mocked(cells).mock.calls.some((c) => c[1].ef_tcl_years != null)).toBe(true));
      }
      return {} as never;
    }),
    captureIsPermitted: () => true,
  };
});
vi.mock('../lib/pdfCapture', () => ({ captureReportPanels: vi.fn(), setZarrVeil: vi.fn(() => () => {}) }));
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});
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
    getEfLocationYears: vi.fn(),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getCaptureReadinessConfig: vi.fn(async () => ({ budgetMs: 10_000 })),
  };
});

import { getLocationDetail, getEfLocationYears, getExportPermission, getVizCells, postVizEnsure, downloadPdfReport } from '../api/endpoints';
import { captureReportPanels } from '../lib/pdfCapture';
import { composePdfReport } from '../lib/pdfReport';
import { footprintB } from '../lib/renderBands';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

const BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];
function readinessLayers() {
  const B = footprintB(...BOUNDS);
  const r0 = B.row0 / 64; const c0 = B.col0 / 64;
  const R = Math.floor(r0 / 512); const C = Math.floor(c0 / 512);
  const h = B.row1 / 64 - R * 512; const w = B.col1 / 64 - C * 512;
  const words = Array.from({ length: h * w }, () => wireWord(2, 100));
  return (['tcl', 'eftcl'] as const).map((id) => syntheticLayer({ id, chunks: [syntheticChunkAt(64, R, C, h, w, words)] }));
}

const META: AppMeta = {
  loss_years: [2018], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {}, viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
  ef_lookback: { years: [2001, 2002, 2003], window_years: 2 },
};
const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.18, 4.52], [-74.02, 4.52], [-74.02, 4.68], [-74.18, 4.68], [-74.18, 4.52]]],
};
const detail = (id: number, post = 'Complete') => ({
  location_id: id, name: `Loc ${id}`, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
  post2020_wire_state: post, alerts_wire_state: post, loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 }, drivers: {}, alert_area_ha: 12, sbtn_alert_area_ha: 8, jrc_alert_area_ha: 4,
  window_start: '2025-01-01', window_end: '2025-12-31', dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
});
const efRow = (status: string) => ({ year: 2003, row: { location_id: 7, status, factor_kg_ha: 1 } });
const ALL = ['post2020', 'alerts', 'ef'];

const renderDrawer = (analyses: string[], mapGroup: 'ef' | 'post2020_alerts') =>
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META}>
        <LocationDetailDrawer listId="demo" locationId={7} isOpen onClose={() => {}} analyses={analyses} mapGroup={mapGroup} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
const mapMounted = () => screen.queryByTestId('drawer-boundary-map') != null;
const settle = () => waitFor(() => expect(getEfLocationYears).toHaveBeenCalled());

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  boundaryProps.current = null;
  resetCellDetailModeForTests();
  // A real server answers on a later task than the request; instant mocks would batch the pending commit away.
  const later = () => new Promise((r) => setTimeout(r, 30));
  vi.mocked(postVizEnsure).mockImplementation(async () => {
    await later();
    return { job_id: syntheticJobId('ready'), job_state: 'ready' } as never;
  });
  vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
    await later();
    return syntheticResponse({
      requested_factor: q.factor, served_factor: q.factor, job_state: 'ready',
      layers: q.factor === 64 ? readinessLayers() : [syntheticLayer({ id: 'tcl' }), syntheticLayer({ id: 'eftcl' })],
    });
  });
  vi.mocked(getExportPermission).mockImplementation(async () => ({ permitted: true }) as never);
  vi.mocked(getEfLocationYears).mockResolvedValue([efRow('ok')] as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc, 'Processing') as never);
});
afterEach(() => cleanup());

describe.each([['Processing'], ['Failed']])('(a) EF measured, post2020 %s, raised from EF', (post) => {
  it('mounts the map with group ef', async () => {
    vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc, post) as never);
    renderDrawer(ALL, 'ef');
    await waitFor(() => expect(mapMounted()).toBe(true));
    expect(boundaryProps.current.mapGroup).toBe('ef');
  });
});

it('(a) the ef-only list (post2020 not in scope) mounts the EF map', async () => {
  vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc, 'Idle') as never);
  renderDrawer(['ef'], 'ef');
  await waitFor(() => expect(mapMounted()).toBe(true));
  expect(boundaryProps.current.mapGroup).toBe('ef');
});

describe('(b) the PDF of that location', () => {
  it('offers the EF report only: permission is the EF one, composed groups are [ef], no Post permission', async () => {
    vi.mocked(captureReportPanels).mockResolvedValue(
      { left: document.createElement('canvas'), right: document.createElement('canvas'), scale: 1, legend: null } as never);
    renderDrawer(ALL, 'ef');
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false), { timeout: 8000 });
    expect(btn.getAttribute('aria-haspopup')).toBeNull();
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1), { timeout: 15000 });
    expect((vi.mocked(composePdfReport).mock.calls[0][1] as any).reportGroups).toEqual(['ef']);
    const analysesAsked = vi.mocked(getExportPermission).mock.calls.map((c) => c[1]);
    expect(analysesAsked).toContain('ef');
    expect(analysesAsked).not.toContain('post2020');
    expect(downloadPdfReport).toHaveBeenCalledWith('location-7-ef-report.pdf', expect.anything());
  }, 30000);

  it('F-1: an EF refusal is the EF section’s own and no file is made', async () => {
    vi.mocked(getExportPermission).mockImplementation(async (_l, a) =>
      (a === 'ef' ? { permitted: false, reason: 'LOCATION_NOT_FINISHED' } : { permitted: true }) as never);
    renderDrawer(ALL, 'ef');
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(btn);
    await waitFor(() => expect(getExportPermission).toHaveBeenCalled());
    expect(await screen.findByText(i18n.t('report.groupProcessing', { ns: 'map', group: i18n.t('report.groupNameEf', { ns: 'map' }) }))).toBeTruthy();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });
});

it('(c) raised from Post with post2020 not measured: no map (unchanged)', async () => {
  renderDrawer(ALL, 'post2020_alerts');
  await settle();
  await waitFor(() => expect(screen.queryByText('Loc 7')).not.toBeNull());
  expect(mapMounted()).toBe(false);
});

describe.each([
  ['pending', () => vi.mocked(getEfLocationYears).mockResolvedValue([efRow('pending')] as never)],
  ['failed', () => vi.mocked(getEfLocationYears).mockRejectedValue(new Error('x'))],
  ['loading', () => vi.mocked(getEfLocationYears).mockReturnValue(new Promise(() => {}) as never)],
])('(d) EF %s and post2020 not measured, raised from EF', (_n, arrange) => {
  it('mounts no map (F-1)', async () => {
    arrange();
    renderDrawer(ALL, 'ef');
    await settle();
    await waitFor(() => expect(screen.queryByText('Loc 7')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(mapMounted()).toBe(false);
  });
});

it('(e) post2020 measured, raised from EF with EF pending: the map stays mounted as before', async () => {
  vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc, 'Complete') as never);
  vi.mocked(getEfLocationYears).mockResolvedValue([efRow('pending')] as never);
  renderDrawer(ALL, 'ef');
  await waitFor(() => expect(mapMounted()).toBe(true));
  expect(boundaryProps.current.mapGroup).toBe('ef');
});

describe('(f) the map node survives a report’s group switch', () => {
  it.each([['Complete'], ['Processing']])('post2020 %s: same node before, during and after the EF capture', async (post) => {
    vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc, post) as never);
    const nodes: (Element | null)[] = [];
    vi.mocked(captureReportPanels).mockImplementation(async () => {
      nodes.push(screen.queryByTestId('drawer-boundary-map'));
      return { left: document.createElement('canvas'), right: document.createElement('canvas'), scale: 1, legend: null } as never;
    });
    renderDrawer(ALL, 'ef');
    await waitFor(() => expect(mapMounted()).toBe(true));
    const before = screen.getByTestId('drawer-boundary-map');
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false), { timeout: 8000 });
    if (btn.getAttribute('aria-haspopup') === 'menu') {
      fireEvent.click(btn);
      fireEvent.click(screen.getByTestId('pdf-report-choice-integrated'));
    } else {
      fireEvent.click(btn);
    }
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1), { timeout: 15000 });
    expect(nodes.length).toBeGreaterThan(0);
    for (const n of nodes) expect(n).toBe(before);
    expect(screen.getByTestId('drawer-boundary-map')).toBe(before);
  }, 30000);
});
