// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { ExportPermission } from '../types/results';

// Network + capture/render are browser/DOM-integration seams; mock them so the
// drawer's PDF action exercises the finished-analysis guard and fail-closed logic in jsdom.
vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
  // The drawer map reads health + basemap capabilities on mount.
  getHealth: vi.fn(),
  getBasemapCapabilities: vi.fn(),
  getMapsLoaderConfig: vi.fn(),
  // The grid fetch (analysis arm) and the runtime budget route.
  getCaptureReadinessConfig: vi.fn(async () => undefined),
  // The grid store is the only map path: the drawer's map reads the cells/ensure routes.
  postVizEnsure: vi.fn(),
  getVizCells: vi.fn(),
}));
// This suite is about the PDF EXPORT flow, not the readiness
// derivation: the derivation's own suites are `captureAnalysisInput.vizgrid.test.ts` and
// `LocationDetailDrawer.vizgrid.test.tsx`. Pinning it to READY here keeps the export guard open
// so the cases below measure what they are named for.
vi.mock('../lib/captureAnalysisInput', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/captureAnalysisInput')>();
  return { ...actual, vizgridAnalysisStateFor: vi.fn(() => 'READY') };
});

vi.mock('../lib/pdfCapture', async (importOriginal) => {
  // The ONE capture-scale declaration is NOT mocked away: `MapLayers` reads it for the
  // printed-pitch predicate, and a mock that dropped it would make the legend thunk throw instead of measuring. The
  // two functions this suite's assertions own stay mocked; the pure scale helper is the REAL one.
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return {
    ...actual,
    captureReportPanels: vi.fn(),
    setZarrVeil: vi.fn(() => () => {}),
  };
});
// The drawer boundary map reads the shared basemap config + health on mount.
// Keep the capabilities fetch and health hermetic so the map mount never issues
// a real network request; no assertion below depends on the basemap resolution.
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));
// buildHaltCommitNote stays real (the note logic is not re-derivable);
// composePdfReport is stubbed to a Blob so the download path is exercisable.
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return {
    ...actual,
    composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })),
  };
});
// Leaflet primitives are DOM-owning; stub them so the map root mounts hermetically.
vi.mock('../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: () => <div data-testid="boundary-tile" />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
  useMapEvents: () => {},
}));

// The epoch is held by the DRAWER via useTileEpoch. To drive the legacy
// capture-success path to READY in jsdom (the real epoch's TileLayer is mocked and fires
// no events), mount a CONTROLLED epoch whose reader reports a SETTLED snapshot and whose
// handlers are captured so the wiring seam can be exercised. A null key means no
// epoch (absent is not empty), matching useTileEpoch's contract.
const settledSnapshotFn = (): any => ({
  started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null,
});
const epochFake: any = {
  handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
  reader: { snapshot: vi.fn(settledSnapshotFn) },
  snapshot: vi.fn(settledSnapshotFn),
};
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) => (key == null ? null : epochFake),
}));

// The drawer's grid request needs a settled zoom, which only the map
// knows. In this jsdom seam the stub MapContainer never fires onMapReady, so useMapLiveView would report
// null forever; mock it to a fixed z16 so the drawn request is drivable.
vi.mock('../lib/useMapLiveView', () => ({
  useMapLiveView: () => ({ zoom: 16, centerLat: 0 }),
}));

import {
  getLocationDetail,
  getExportPermission,
  downloadPdfReport,
  getHealth,
  getVizCells,
  postVizEnsure,
} from '../api/endpoints';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import { composePdfReport } from '../lib/pdfReport';
import { captureReportPanels } from '../lib/pdfCapture';
import { vizgridAnalysisStateFor } from '../lib/captureAnalysisInput';

const getLocationDetailMock = vi.mocked(getLocationDetail);
const getExportPermissionMock = vi.mocked(getExportPermission);

/** A finished (Complete) location detail WITH its polygon geometry on the wire. */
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

function renderDrawer(state: 'Complete' | 'Processing' | 'Failed' | 'Stale' | 'Idle' | 'Requested' | null = 'Complete') {
  getLocationDetailMock.mockResolvedValue({
    ...completeDetail,
    post2020_wire_state: state,
  } as any);
  return render(
    <I18nextProvider i18n={i18n}>
      <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
    </I18nextProvider>,
  );
}

function mkPerm(overrides: Partial<ExportPermission> = {}): ExportPermission {
  return {
    permitted: true,
    reason: null,
    list_status: 'INCOMPLETE',
    computed: 37,
    total: 100,
    counts_trustworthy: true,
    ...overrides,
  };
}

const canvas = (): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
};

beforeEach(() => {
  vi.clearAllMocks();
  getExportPermissionMock.mockResolvedValue(mkPerm());
  // The derivation is pinned READY by the module mock; `clearAllMocks` does NOT restore an
  // implementation, so the one test that drives it NON-ready must be reset here for the next case.
  vi.mocked(vizgridAnalysisStateFor).mockReturnValue('READY');
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: 'job-1', job_state: 'ready' } as never);
  vi.mocked(getVizCells).mockResolvedValue({ layers: [] } as never);
  // Default the analysis arm to READY so the readiness guard lets legacy
  // capture-success tests proceed (the wait settles GATED/READY on the published cell).
  (epochFake.reader.snapshot as ReturnType<typeof vi.fn>).mockImplementation(settledSnapshotFn);
  // Hermetic basemap capabilities + health for the drawer map mount.
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  // Mirror the real captureReportPanels fail-closed contract: a null/absent root returns null,
  // which leads to refusal (pdfCapture.ts `if (!node) return null`). The boundary is a checked
  // precondition, and a null-geometry capture refuses; it does not silently emit a boundary-less figure.
  vi.mocked(captureReportPanels).mockImplementation(async (node) => {
    if (!node) return null;
    return { left: canvas(), right: canvas(), scale: 1, legend: null };
  });
});

describe('LocationDetailDrawer — per-location PDF export', () => {
  it('non-Complete wire state → PDF action present but DISABLED (no compose, no download)', async () => {
    // No exports until the analysis has finished: an unfinished location must never export. The surface is
    // VISIBLE-BUT-DISABLED, so the action stays on screen (next to the CSV action) and still produces nothing,
    // even though the server-permitted mock would have said permitted.
    for (const state of ['Idle', 'Requested', 'Processing', 'Failed', 'Stale', null] as const) {
      const { unmount } = renderDrawer(state);
      await screen.findByText('Parcel 42'); // detail resolved
      const btn = screen.getByTestId('pdf-report-button') as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      fireEvent.click(btn);
      expect(composePdfReport).not.toHaveBeenCalled();
      expect(downloadPdfReport).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('negative control: Complete + geometry → PDF action present and PRODUCES a file', async () => {
    // The negative control proves the assertion can fail: the SAME assertion
    // (no compose/download) would FAIL here because a finished location does export.
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(downloadPdfReport).toHaveBeenCalled();
  });

  it('Complete but server refuses (permitted:false) → refusal copy, NO file', async () => {
    getExportPermissionMock.mockResolvedValue(mkPerm({ permitted: false, reason: 'NOTHING_COMPUTED' }));
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('unexpected server error → REQUEST copy, NO file (the error must not claim an analysis state)', async () => {
    getExportPermissionMock.mockRejectedValue(new Error('network down'));
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    // A transport failure is NOT an unfinished-analysis refusal: it surfaces the request
    // copy, and the refusal string must be absent from the rendered output.
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    expect(
      screen.queryByText(
        'PDF export unavailable — no locations have been analyzed for this list yet.',
      ),
    ).toBeNull();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('smoke: boundary map root is the capture subject; title + filename are location-scoped', async () => {
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    // Title carries THIS location's identity (name + id), not the list's.
    expect(meta.title).toContain('Parcel 42');
    expect(meta.title).toContain('42');
    // The capture subject was the boundary map's `.map-container` root (non-null).
    const capturedNode = vi.mocked(captureReportPanels).mock.calls[0][0];
    expect(capturedNode).toBeTruthy();
    expect((capturedNode as HTMLElement)?.className).toContain('map-container');
    // Filename is location-scoped.
    expect(downloadPdfReport).toHaveBeenCalledWith(
      'location-42-report.pdf',
      expect.any(Blob),
    );
  });

  it('★: caller wiring is LIVE — composePdfReport takes 3 args, meta.sections defined, kind=slices, identity join holds', async () => {
    // The dead-code check: `meta.sections` must be wired, not undefined.
    getLocationDetailMock.mockResolvedValue({
      ...completeDetail,
      drivers: { logging: 5 }, // non-zero drivers ⇒ a `slices` verdict (never re-derived here)
    } as any);
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());

    const call = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call).toHaveLength(3); // arity pin: sections rides INSIDE meta, no 4th arg
    const meta = call[1] as any;
    expect(meta.sections).toBeDefined();
    expect(meta.sections.drivers.payload.kind).toBe('slices');
    // The identity join holds through the wire: name comes from the same `currentDetail`.
    expect(meta.sections.details.name).toBe('Parcel 42');
  });

  it('report is for the REQUESTED location (id 42), not a stale/foreign detail', async () => {
    // A foreign detail for a different location (id 99) must not be offered.
    getLocationDetailMock.mockResolvedValue({
      ...completeDetail,
      location_id: 99,
      name: 'Stranger',
    } as any);
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    // Not current → no export offer (stale/foreign payload is never exported).
    expect(screen.queryByTestId('pdf-report-button')).toBeNull();
  });

  it('boundary presence is a CHECKED precondition — null geometry ⇒ loud CAPTURE refusal, never a silent boundary-less PDF', async () => {
    // A Complete location with NO polygon on the wire must NOT produce a silently
    // incomplete report (a capture path depending on state nobody guaranteed). The
    // button is offered (the location is Complete), but clicking must route through
    // capture(null) and refusal with a message; no file, no compose.
    getLocationDetailMock.mockResolvedValue({
      ...completeDetail,
      geometry_geojson: null,
    } as any);
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    // The capture was attempted with NO boundary root (null) — proving the presence
    // check actually routes to a refusal rather than capturing an empty basemap.
    expect(vi.mocked(captureReportPanels).mock.calls[0][0]).toBeNull();
    // The surfaced copy is the CAPTURE one, not an analysis-state claim.
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the map view could not be captured. Try again once the map has finished drawing.',
    );
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('halt-note passthrough — untrustworthy counts → unquantified note, never a fraction', async () => {
    getExportPermissionMock.mockResolvedValue(
      mkPerm({ permitted: true, computed: 37, total: 100, counts_trustworthy: false }),
    );
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(meta.note).toBeTruthy(); // a halt-committed list always carries a note
    expect(meta.note).not.toMatch(/\d+\/\d+/);
    expect(meta.note).not.toMatch(/\d+%/);
  });

  it('halt-note passthrough — null computed → unquantified note, never a fraction', async () => {
    getExportPermissionMock.mockResolvedValue(
      mkPerm({ permitted: true, computed: null, total: 100, counts_trustworthy: true }),
    );
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);

    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(meta.note).toBeTruthy();
    expect(meta.note).not.toMatch(/\d+\/\d+/);
    expect(meta.note).not.toMatch(/\d+%/);
  });

  it('the drawer passes readLegend into capture; pre-publish it yields null (no block, no error)', async () => {
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());

    // The capture was invoked with the snapshot-reader threaded through opts.
    const call = vi.mocked(captureReportPanels).mock.calls[0];
    expect(typeof call[1]?.readLegend).toBe('function');
    // The reader is LIVE: it returns a snapshot-shaped object (rows always an array; in
    // this environment with no render payload the pixel set is empty).
    const snap = call[1]!.readLegend!();
    expect(snap).not.toBeNull();
    expect(Array.isArray(snap!.rows)).toBe(true);
    // The injected capture returns legend:null, so composition sees a null legend — and a
    // null legend is NOT an error signal (it must never reach `exportCaptureFailed`).
    const meta = (composePdfReport as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as any;
    expect(meta.legend).toBeNull();
    expect(downloadPdfReport).toHaveBeenCalled(); // disclosure surface, not a gate
  });
});

// The readiness guard at the DRAWER seam.
describe('the readiness gate refuses at the DRAWER seam', () => {
  it('a non-ready derivation refuses through the CLICK: refusal copy, NO capture/compose/download, and the placement is drawer-header-message', async () => {
    // The drawer-seam refusal test. It drives a NON-READY derivation (FAILED: the terminal state a failed
    // whole-B read produces) through the real click path to the refusal copy and its placement.
    //
    // Why the fixture has an empty polygon: `vizgridExportReady` follows the derivation, so a FAILED derivation
    // normally disables the button and the click would never fire. The ONE exception is a Location whose geometry
    // yields no readable grid window: its export path is the fail-fast one and never needed the grid read, so the
    // button is OFFERED while the readiness guard is still the thing that refuses. The empty polygon is exactly
    // that shape (`geometry_geojson` is present, so the boundary map, and therefore the guard, is mounted;
    // `computeBbox` finds no coordinate, so `vizgridBounds` is null).
    vi.mocked(vizgridAnalysisStateFor).mockReturnValue('FAILED');
    getLocationDetailMock.mockResolvedValue({
      ...completeDetail,
      geometry_geojson: { type: 'Polygon', coordinates: [] },
    } as any);
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    const btn = await screen.findByTestId('pdf-report-button') as HTMLButtonElement;
    expect(btn.disabled, 'the no-window Location still OFFERS the export').toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('pdf-report-error')).toBeTruthy());
    const node = screen.getByTestId('pdf-report-error');
    // The refusal names WHAT is pending: the analysis arm FAILED, so the map's analysis-layer
    // render did not complete. The list's "Ready" (analysis finished) is never contradicted.
    expect(node.textContent).toContain('still waiting for');
    expect(node.textContent).toContain("the map's analysis layers, whose render did not complete");
    expect(node.getAttribute('data-refusal')).toBe('readiness');
    expect(node.textContent).not.toContain('no locations have been analyzed');
    // Placement: the message sits in the strip directly BELOW the header (the header's next sibling),
    // not inside the header's button row.
    const header = document.querySelector('.drawer-header') as HTMLElement;
    const strip = screen.getByTestId('drawer-header-message');
    expect(header.nextElementSibling).toBe(strip);
    expect(strip.contains(node)).toBe(true);
    expect(header.contains(node)).toBe(false);
    expect(captureReportPanels).not.toHaveBeenCalled();
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  });

  it('ready flows through: the gate settles GATED/READY and the capture proceeds', async () => {
    // Default beforeEach already primes the READY state (settled epoch + READY grid).
    renderDrawer('Complete');
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
    expect(downloadPdfReport).toHaveBeenCalled();
  });
});

// Both geometry shapes
describe('LocationDetailDrawer — the diagnostic surface holds for BOTH polygon and centroid/Point geometry', () => {
  // A 1-location CENTROID list (circle geometry, radius-derived) is the failing specimen, so BOTH
  // shapes are exercised independently through the drawer, boundary map and PdfReportButton path.
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  beforeEach(() => {
    consoleErrorSpy.mockClear();
  });

  async function assertDiagnosticSurface(expectedCause: string) {
    const detail = await screen.findByTestId('pdf-report-error-detail');
    expect(detail.textContent).toContain('Error');
    expect(detail.textContent).toContain(expectedCause);
    // Plain category sentence still leads.
    expect(screen.getByTestId('pdf-report-error').textContent).toBe(
      'PDF export failed — the export request did not complete. Please try again.',
    );
    const prefixed = consoleErrorSpy.mock.calls.filter(
      (c) => c[0] === 'PdfReportButton: PDF export threw',
    );
    expect(prefixed).toHaveLength(1);
    expect((prefixed[0][1] as Error).message).toBe(expectedCause);
    expect(composePdfReport).not.toHaveBeenCalled();
    expect(downloadPdfReport).not.toHaveBeenCalled();
  }

  it('polygon fixture: a throwing capture names its cause', async () => {
    vi.mocked(captureReportPanels).mockRejectedValue(new Error('polygon-boom'));
    getLocationDetailMock.mockResolvedValue({ ...completeDetail } as any); // polygon geometry present
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await assertDiagnosticSurface('polygon-boom');
  });

  it('centroid/Point fixture: a throwing capture names its cause', async () => {
    vi.mocked(captureReportPanels).mockRejectedValue(new Error('point-boom'));
    getLocationDetailMock.mockResolvedValue({
      ...completeDetail,
      geometry_geojson: { type: 'Point', coordinates: [-74.05, 4.65] },
    } as any);
    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );
    const btn = await screen.findByTestId('pdf-report-button');
    fireEvent.click(btn);
    await assertDiagnosticSurface('point-boom');
  });
});

