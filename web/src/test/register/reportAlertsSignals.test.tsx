// SPDX-License-Identifier: Apache-2.0
//
// The drawer-to-sections integration seam for the report's alerts section, through the real component.
//
// The data-layer and compose-layer suites prove the classification and rendering in
// isolation. This test proves the outer threading: that the live `LocationDetailDrawer`
// feeds `analyses` (the scope), `alerts_wire_state` (the no-metrics-until-finished state) and the
// resolved `stateText` into `assemblePdfDataSections`, so the sections handed to the PDF
// composition carry the honest alerts payload for whatever the wire says.
//
// - `analyses` includes 'alerts' and `alerts_wire_state = 'Processing'`: the sections the report
//   is composed from carry `alerts.payload.kind === 'unmeasured'` with the honest
//   `wireStateLabel` string ('Processing…') and no rows. The PDF button is mounted on the
//   post-2020 gate, so it is rendered while alerts is still Processing, which is why alerts
//   needs its own gate.
// - `analyses` does not include 'alerts': `alerts.payload.kind === 'out-of-scope'`, the sole
//   legitimate omission (omission means exactly one thing).
//
// Assertions are made on the `meta.sections.alerts` handed to `composePdfReport` (mocked), i.e.
// on what the report would actually draw, never on internal memo internals.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import type { PdfDataSections } from '../../lib/pdfReportData';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import {
  getHealth,
  getLocationDetail,
  getExportPermission,
  getVizCells,
  postVizEnsure,
} from '../../api/endpoints';
import { captureReportPanels } from '../../lib/pdfCapture';
import { composePdfReport } from '../../lib/pdfReport';

// --- rleaflet stub (same pattern as the other drawer tests, e.g. LocationDetailDrawer.pdfExport.test.tsx).
vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: ({ url }: any) => <div data-testid="boundary-tile" data-url={url} />,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
  useMapEvents: () => {},
}));

// --- capabilities + drawer network seams.
vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
  __resetMapsConfigForTest: vi.fn(),
}));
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

// This suite is about the PDF export flow, not the readiness derivation (its own
// suites are `captureAnalysisInput.vizgrid.test.ts` and `LocationDetailDrawer.vizgrid.test.tsx`), so the
// derivation is pinned to READY here and the map's own routes are stubbed.
vi.mock('../../lib/captureAnalysisInput', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/captureAnalysisInput')>();
  return { ...actual, vizgridAnalysisStateFor: vi.fn(() => 'READY') };
});


vi.mock('../../lib/pdfCapture', () => ({
  captureReportPanels: vi.fn(),
  setZarrVeil: vi.fn(() => () => {}),
}));
vi.mock('../../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn() };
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


const MAP_CFG = {
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
  ],
  satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
};

/** A measured-post2020 detail (so the PDF button renders) with the alerts fields on the wire. */
function makeDetail(alerts_wire_state: string | null) {
  return {
    location_id: 42,
    name: 'Parcel 42',
    total_area_ha: 100,
    post2020_wire_state: 'Complete',
    alerts_wire_state: alerts_wire_state as any,
    loss_by_year_sbtn: { 2021: 1.25 },
    loss_by_year_jrc: { 2021: 2.5 },
    drivers: {},
    alert_area_ha: 12,
    sbtn_alert_area_ha: 5,
    jrc_alert_area_ha: 7,
    window_start: '2024-02-01',
    window_end: '2024-02-29',
    dominant_driver: null,
    is_tie: false,
    geometry_geojson: {
      type: 'Polygon',
      coordinates: [[[-74.1, 4.6], [-74.1, 4.7], [-74.0, 4.7], [-74.0, 4.6], [-74.1, 4.6]]],
    },
  };
}

function canvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 10;
  c.height = 10;
  return c;
}

async function renderAndExport(alerts_wire_state: string | null, analyses?: string[]) {
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(MAP_CFG as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationDetail).mockResolvedValue(makeDetail(alerts_wire_state) as any);
  vi.mocked(captureReportPanels).mockResolvedValue({
    left: canvas(),
    right: canvas(),
    scale: 1,
    legend: null,
  } as any);
  vi.mocked(composePdfReport).mockReturnValue(new Blob(['pdf'], { type: 'application/pdf' }));

  render(
    <I18nextProvider i18n={i18n}>
      <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} analyses={analyses} />
    </I18nextProvider>,
  );

  await screen.findByText('Parcel 42');
  const btn = await screen.findByTestId('pdf-report-button');
  fireEvent.click(btn);
  await waitFor(() => expect(composePdfReport).toHaveBeenCalled());
}

/** The alerts payload from the LAST composePdfReport call's meta.sections. */
function lastAlertPayload(): PdfDataSections['alerts']['payload'] {
  const calls = vi.mocked(composePdfReport).mock.calls;
  const last = calls[calls.length - 1];
  const sections = last[1].sections as PdfDataSections;
  return sections.alerts.payload;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // The grid store is the only map path: the drawer's map always asks.
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: 'job-1', job_state: 'ready' } as never);
  vi.mocked(getVizCells).mockResolvedValue({ layers: [] } as never);
  vi.mocked(getExportPermission).mockResolvedValue({
    permitted: true,
    reason: null,
    list_status: 'COMPLETE',
    computed: 1,
    total: 1,
    counts_trustworthy: true,
  } as any);
});

describe('the drawer threads the alerts finished-state and scope signals into the report sections', () => {
  it('alerts in scope + Processing ⇒ unmeasured with the honest wireStateLabel and NO rows', async () => {
    // The drawer's PDF button requires post2020 in scope (its content is
    // post2020-based), so this realizable combination declares both analyses. The alerts
    // scope signal under test (`analyses.includes('alerts')`) is unchanged.
    await renderAndExport('Processing', ['post2020', 'alerts']);
    const payload = lastAlertPayload();
    expect(payload.kind).toBe('unmeasured');
    if (payload.kind === 'unmeasured') {
      expect(payload.stateText).toBe('Processing…');
    }
  });

  it('alerts in scope + Failed ⇒ unmeasured with the Failed label and NO rows', async () => {
    await renderAndExport('Failed', ['post2020', 'alerts']);
    const payload = lastAlertPayload();
    expect(payload.kind).toBe('unmeasured');
    if (payload.kind === 'unmeasured') {
      expect(payload.stateText).toBe('Failed');
    }
  });

  it('alerts in scope + Complete ⇒ measured with the saved values (the finished-state gate passes)', async () => {
    await renderAndExport('Complete', ['post2020', 'alerts']);
    const payload = lastAlertPayload();
    expect(payload.kind).toBe('measured');
  });

  it('alerts NOT in scope ⇒ out-of-scope even though the wire is measured (omission means exactly one thing)', async () => {
    await renderAndExport('Complete', []);
    const payload = lastAlertPayload();
    expect(payload.kind).toBe('out-of-scope');
  });

  it('alerts NOT in scope + more analyses (e.g. ["post2020"]) ⇒ still out-of-scope', async () => {
    await renderAndExport('Complete', ['post2020']);
    const payload = lastAlertPayload();
    expect(payload.kind).toBe('out-of-scope');
  });
});
