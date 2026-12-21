// SPDX-License-Identifier: Apache-2.0

// The forbidden-row exclusion gets an EXECUTING assertion. The merged-type widening was permitted only because
// it is a type-only additive edit, but the type system CANNOT hold a cross-field invariant:
//   `{ basemap: 'RESOLVED', basemapId: null }`
// is a shape TypeScript accepts and the contract forbids. And the unwired reader,
// `tileLayerAbsence === 'NONE'` with NO epoch reader, is the same class of runtime-only invariant. A shape the
// types permit and the contract forbids MUST be caught at runtime, and a guard that has never been observed
// FIRING is not yet a guard.
//
// This file drives BOTH pairs through the real drawer seam, the substrate WRITER (`handleReadinessSubstrate`)
// and the ONE publisher (`publishReadinessNow`), and, for each, proves the discriminator FIRES on the
// invalid pair and is SILENT on the LEGAL pair. A guard test that cannot go green-and-silent on a valid input
// proves nothing about the invalid one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { ReadinessSubstrate } from '../lib/captureWait';

// Network + capture/render are browser/DOM-integration seams; mock them so the
// drawer mounts hermetically in jsdom (mirrors LocationDetailDrawer.pdfExport.test.tsx).
vi.mock('../api/endpoints', () => ({
  getLocationDetail: vi.fn(),
  updateLocation: vi.fn(),
  getLocationExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  getExportPermission: vi.fn(),
  downloadPdfReport: vi.fn(),
  getHealth: vi.fn(),
  getBasemapCapabilities: vi.fn(),
  getMapsLoaderConfig: vi.fn(),
  getCaptureReadinessConfig: vi.fn(),
  // The drawer's grid hook is ALWAYS on (`useVizgridMap({ enabled: isOpen, readiness: true })`), and this
  // fixture has geometry, so the drawn and readiness reads fire on mount. Without these two members the mock
  // factory returns `undefined` for them and vitest throws on the access inside a suite whose assertions are about
  // `console.error` content (a stray error would read as the discriminator firing). Same stubs the
  // pdfExport seam lists.
  postVizEnsure: vi.fn(async () => ({ job_id: 'job-1', job_state: 'ready' })),
  getVizCells: vi.fn(async () => ({ layers: [] })),
  // The Clear chip's hooks read these two; they are never called without a user action, but the
  // factory must define them or the import itself is undefined.
  postVizClear: vi.fn(),
  getVizClearOverlap: vi.fn(),
}));
vi.mock('../lib/pdfCapture', () => ({
  captureReportPanels: vi.fn(),
  setZarrVeil: vi.fn(() => () => {}),
}));
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});

// The whole point of this file is to DRIVE `handleReadinessSubstrate` with ARBITRARY
// shapes, including the contract-forbidden pair the real boundary-map writer never
// emits (it only ever publishes LEGAL pairs). So the map is mocked to EXPOSE the
// callback the drawer bound to `onReadinessSubstrate`, letting the test publish any
// shape from outside, exactly as the drawer's writer would receive it. The writer is
// a stable useCallback (empty-deps publisher), so the FIRST bound reference is the live
// one; we hold a single captured reference (re-assigned each render, never duplicated).
let capturedSubstrate: ((s: ReadinessSubstrate) => void) | null = null;
vi.mock('./LocationBoundaryMap', () => ({
  default: ({ onReadinessSubstrate }: any) => {
    capturedSubstrate = onReadinessSubstrate;
    return <div data-testid="boundary-map-mock" />;
  },
}));

// Seam-internal controls.
import { getLocationDetail, getCaptureReadinessConfig, getHealth } from '../api/endpoints';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
const getLocationDetailMock = vi.mocked(getLocationDetail);
const getCaptureReadinessConfigMock = vi.mocked(getCaptureReadinessConfig);

// The epoch is held by the drawer via a CONTROLLED mock so the unwired-reader pair
// (no epoch means no reader) can be set up, and its LEGAL negative control (an epoch WITH a
// reader) as the flip side. A null epochKey gives a null epoch (absent is not empty, see useTileEpoch).
let epochUnderTest: any = null;
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: () => epochUnderTest,
}));

const settledSnapshotFn = (): any => ({
  started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null,
});
const epochWithReader: any = {
  handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
  reader: { snapshot: vi.fn(settledSnapshotFn) },
  snapshot: vi.fn(settledSnapshotFn),
};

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
  geometry_geojson: { type: 'Polygon', coordinates: [[[-74.1, 4.6], [-74.1, 4.7], [-74.0, 4.7], [-74.0, 4.6], [-74.1, 4.6]]] },
};


const RESOLVED_WITHOUT_ID_MSG = 'the substrate says basemap=RESOLVED with basemapId=null';
const NULL_READER_MSG = 'the tile reader is null while a tile layer is mounted';

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  capturedSubstrate = null;
  epochUnderTest = epochWithReader; // default: an epoch WITH a reader (legal)
  getLocationDetailMock.mockResolvedValue(completeDetail as any);
  getCaptureReadinessConfigMock.mockResolvedValue({ budgetMs: 10_000 });
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue({
    providers: [
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  consoleErrorSpy.mockRestore();
});

async function mountDrawer(): Promise<(s: ReadinessSubstrate) => void> {
  render(
    <I18nextProvider i18n={i18n}>
      <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
    </I18nextProvider>,
  );
  await screen.findByTestId('boundary-map-mock');
  // The drawer must have bound a substrate writer onto the map (the map mounts when the
  // location is measured + has geometry).
  if (!capturedSubstrate) throw new Error('drawer did not bind onReadinessSubstrate');
  return capturedSubstrate;
}

const errors = (): string[] => consoleErrorSpy.mock.calls.map((c: any) => String(c[0]));

describe('the seeking discriminators FIRE, and stay SILENT on legal inputs', () => {
  it('forbidden pair (RESOLVED + basemapId:null) is CAUGHT at runtime', async () => {
    const publish = await mountDrawer();
    publish({ basemap: 'RESOLVED', basemapId: null, tileLayerAbsence: 'NONE' });
    // flush microtasks/effects
    await waitFor(() => expect(errors().join('\n')).toContain(RESOLVED_WITHOUT_ID_MSG));
  });

  it('NEGATIVE CONTROL: the LEGAL pair (RESOLVED + non-null basemapId) is SILENT', async () => {
    const publish = await mountDrawer();
    publish({ basemap: 'RESOLVED', basemapId: 'google', tileLayerAbsence: 'NONE' });
    // Give any (wrong-headed) discriminator a chance to fire, then prove silence.
    await new Promise((r) => setTimeout(r, 20));
    expect(errors().join('\n')).not.toContain(RESOLVED_WITHOUT_ID_MSG);
  });

  it('unwired-reader pair (tileLayerAbsence NONE + NO epoch reader) is CAUGHT', async () => {
    epochUnderTest = null; // no epoch ⇒ publishReadinessNow's reader slot is null
    const publish = await mountDrawer();
    publish({ basemap: 'PENDING', basemapId: null, tileLayerAbsence: 'NONE' });
    await waitFor(() => expect(errors().join('\n')).toContain(NULL_READER_MSG));
  });

  it('NEGATIVE CONTROL: tileLayerAbsence NONE WITH a reader is SILENT', async () => {
    const publish = await mountDrawer();
    publish({ basemap: 'RESOLVED', basemapId: 'google', tileLayerAbsence: 'NONE' });
    await new Promise((r) => setTimeout(r, 20));
    expect(errors().join('\n')).not.toContain(NULL_READER_MSG);
  });

  // No state is overloaded. While the epoch is pending the drawer
  // publishes TRANSIENT_EPOCH_PENDING (the surface is RESOLVED but is withholding the
  // <TileLayer> mount until the epoch handlers for the resolved basemap arrive). That is
  // a LEGAL, transient state, NOT the NONE+null-reader wiring error the diagnostic
  // exists to detect. Publishing TRANSIENT_EPOCH_PENDING with a NULL reader (the epoch
  // has not been built yet because basemapId just arrived) must stay SILENT: if this fired, the
  // detector would lie about the very thing it was built to detect, and the
  // deliberate one-commit wait would read as "this is broken".
  it('TRANSIENT_EPOCH_PENDING with a null reader does NOT fire the unwired-reader wiring-error diagnostic', async () => {
    epochUnderTest = null; // epoch pending: reader slot is null, exactly the one-commit window
    const publish = await mountDrawer();
    publish({ basemap: 'RESOLVED', basemapId: 'osm', tileLayerAbsence: 'TRANSIENT_EPOCH_PENDING' });
    // Give any (wrong-headed) discriminator a chance to fire, then prove silence.
    await new Promise((r) => setTimeout(r, 20));
    expect(errors().join('\n')).not.toContain(NULL_READER_MSG);
  });

  it('NEGATIVE CONTROL: the SAME null-reader mount publishing NONE still fires the wiring-error diagnostic — the assertion above can see it', async () => {
    // Without this control, the silence above could be the silence of a broken spy or a
    // discriminator that fires on nothing. Publishing NONE (a mounted tile layer) with no
    // reader IS the wiring error, and it MUST fire on this exact harness.
    epochUnderTest = null;
    const publish = await mountDrawer();
    publish({ basemap: 'RESOLVED', basemapId: 'osm', tileLayerAbsence: 'NONE' });
    await waitFor(() => expect(errors().join('\n')).toContain(NULL_READER_MSG));
  });
});
