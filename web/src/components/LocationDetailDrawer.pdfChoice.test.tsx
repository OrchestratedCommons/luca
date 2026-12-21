// SPDX-License-Identifier: Apache-2.0
//
// The drawer's PDF control is today's single button for a non-EF list and a three-entry choice menu for a
// list with EF results; EF pending disables the integrated and EF entries and leaves the Post entry enabled.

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

import { getLocationDetail, getEfLocationYears, getVizCells, postVizEnsure, downloadPdfReport } from '../api/endpoints';
import { captureReportPanels } from '../lib/pdfCapture';
import { composePdfReport } from '../lib/pdfReport';
import { footprintB } from '../lib/renderBands';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';
import { syntheticChunkAt, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

const META: AppMeta = {
  loss_years: [2018], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {}, viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
  ef_lookback: { years: [2001, 2002, 2003], window_years: 2 },
};
// No geometry: the drawer has no map to wait for, so the button is enabled once post2020 is measured.
const detail = (id: number) => ({
  location_id: id, name: `Loc ${id}`, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
  post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 }, drivers: {}, alert_area_ha: 12, sbtn_alert_area_ha: 8, jrc_alert_area_ha: 4,
  window_start: '2025-01-01', window_end: '2025-12-31', dominant_driver: null, is_tie: false, geometry_geojson: null,
});
const efRow = (status: string) => ({ year: 2003, row: { location_id: 7, status, factor_kg_ha: 1 } });

const renderDrawer = (analyses: string[], meta: AppMeta = META) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <LocationDetailDrawer listId="demo" locationId={7} isOpen onClose={() => {}} analyses={analyses} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
// The single button becomes the menu's trigger once the EF years arrive (a different node): always re-query it.
const trigger = () => screen.getByTestId('pdf-report-button') as HTMLButtonElement;
const entry = (c: string) => screen.getByTestId(`pdf-report-choice-${c}`) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => detail(loc) as never);
  vi.mocked(getEfLocationYears).mockResolvedValue([efRow('ok')] as never);
});
afterEach(() => cleanup());

describe('the drawer’s PDF choice', () => {
  it('a non-EF list renders today’s single button, no menu', async () => {
    renderDrawer(['post2020', 'alerts']);
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect(btn.getAttribute('aria-haspopup')).toBeNull();
    fireEvent.click(btn);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('an EF list with the map meta renders the three entries, the integrated report first', async () => {
    renderDrawer(['post2020', 'alerts', 'ef']);
    await screen.findByTestId('pdf-report-button');
    await waitFor(() => expect(trigger().getAttribute('aria-haspopup')).toBe('menu'));
    await waitFor(() => expect(trigger().disabled).toBe(false));
    fireEvent.click(trigger());
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      i18n.t('report.choiceIntegrated', { ns: 'map' }),
      i18n.t('report.choicePost', { ns: 'map' }),
      i18n.t('report.choiceEf', { ns: 'map' }),
    ]);
    expect(items.some((i) => i.textContent?.startsWith('report.'))).toBe(false);
    expect(items.every((i) => !(i as HTMLButtonElement).disabled)).toBe(true);
  });

  it('an EF list with no ef_lookback meta keeps today’s single button', async () => {
    renderDrawer(['post2020', 'alerts', 'ef'], { ...META, ef_lookback: null });
    const btn = (await screen.findByTestId('pdf-report-button')) as HTMLButtonElement;
    await waitFor(() => expect(getEfLocationYears).toHaveBeenCalled());
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect(btn.getAttribute('aria-haspopup')).toBeNull();
  });

  it('EF pending disables the integrated and EF entries and leaves the Post entry enabled', async () => {
    vi.mocked(getEfLocationYears).mockResolvedValue([efRow('pending')] as never);
    renderDrawer(['post2020', 'alerts', 'ef']);
    await screen.findByTestId('pdf-report-button');
    await waitFor(() => expect(trigger().getAttribute('aria-haspopup')).toBe('menu'));
    await waitFor(() => expect(trigger().disabled).toBe(false));
    fireEvent.click(trigger());
    expect(entry('integrated').disabled).toBe(true);
    expect(entry('ef').disabled).toBe(true);
    expect(entry('post2020_alerts').disabled).toBe(false);
  });
});


// The whole drawer: a Post-raised drawer with geometry, driven through an integrated export. The map pair of each
// group comes from the live sidebar map in turn; the sidebar returns to the group it showed.
const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.18, 4.52], [-74.02, 4.52], [-74.02, 4.68], [-74.18, 4.68], [-74.18, 4.52]]],
};
const BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];
function readinessLayers() {
  const B = footprintB(...BOUNDS);
  const r0 = B.row0 / 64; const c0 = B.col0 / 64;
  const R = Math.floor(r0 / 512); const C = Math.floor(c0 / 512);
  const h = B.row1 / 64 - R * 512; const w = B.col1 / 64 - C * 512;
  const words = Array.from({ length: h * w }, () => wireWord(2, 100));
  return (['tcl', 'eftcl'] as const).map((id) => syntheticLayer({ id, chunks: [syntheticChunkAt(64, R, C, h, w, words)] }));
}

describe('the drawer drives its own map through each group for an integrated export', () => {
  beforeEach(() => {
    resetCellDetailModeForTests();
    localStorage.clear();
    boundaryProps.current = null;
    vi.mocked(getLocationDetail).mockImplementation(async (_l, loc) => ({ ...detail(loc), geometry_geojson: GEOMETRY }) as never);
    // A real server answers on a later task than the request; instant mocks would batch the pending commit away.
    const later = () => new Promise((r) => setTimeout(r, 30));
    vi.mocked(postVizEnsure).mockImplementation(async () => {
      await later();
      return { job_id: syntheticJobId('ready'), job_state: 'ready' } as never;
    });
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      await later();
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: q.factor === 64 ? readinessLayers() : [syntheticLayer({ id: 'tcl' }), syntheticLayer({ id: 'eftcl' })],
      });
    });
  });

  it('captures Post then EF (EF request built from the meta), shows the overlay meanwhile, restores Post and composes both groups', async () => {
    const shownAtCapture: string[] = [];
    let overlayAtCapture = false;
    vi.mocked(captureReportPanels).mockImplementation(async () => {
      shownAtCapture.push(boundaryProps.current.mapGroup);
      overlayAtCapture = overlayAtCapture || screen.queryByTestId('drawer-capture-overlay') != null;
      return { left: document.createElement('canvas'), right: document.createElement('canvas'), scale: 1, legend: null } as never;
    });
    renderDrawer(['post2020', 'alerts', 'ef']);
    await waitFor(() => expect(trigger().getAttribute('aria-haspopup')).toBe('menu'), { timeout: 8000 });
    await waitFor(() => expect(trigger().disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(trigger());
    fireEvent.click(entry('integrated'));
    await waitFor(() => expect(composePdfReport).toHaveBeenCalledTimes(1), { timeout: 15000 });
    expect(shownAtCapture).toEqual(['post2020_alerts', 'ef']);
    expect(overlayAtCapture).toBe(true);
    // The EF map asked for the default range of the first fetched year (2003, window 2): 2002-2003.
    expect(vi.mocked(getVizCells).mock.calls.some((c) => c[1].ef_tcl_years?.join() === '2002,2003')).toBe(true);
    await waitFor(() => expect(boundaryProps.current.mapGroup).toBe('post2020_alerts'));
    expect(screen.queryByTestId('drawer-capture-overlay')).toBeNull();
    expect((vi.mocked(composePdfReport).mock.calls[0][1] as any).reportGroups).toEqual(['post2020_alerts', 'ef']);
    expect(downloadPdfReport).toHaveBeenCalledWith('location-7-report.pdf', expect.anything());
  }, 30000);
});
