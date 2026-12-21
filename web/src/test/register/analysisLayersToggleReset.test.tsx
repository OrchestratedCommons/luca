// SPDX-License-Identifier: Apache-2.0
//
// The zarr toggle is a view veil, not a settings edit. Its state must reset to the
// documented default (ON) on every drawer open and on every location change. Persisting it
// would be wrong.
//
// Guarded defect: LocationDetailDrawer stays mounted while `isOpen` toggles (PostTab /
// AlertsTab render it under `{showDetailDrawer && selectedRow && ...}`), so `zarrOn`
// (useState(true)) would survive a close/reopen and carry across a location change. On
// screen a carried-over zarr-OFF is indistinguishable from a location with no data, a
// false negative.
//
// The test opens the drawer, toggles OFF, closes and reopens (and separately switches
// Location), and asserts the toggle is back to its default ON.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import { getHealth, getLocationDetail, getExportPermission } from '../../api/endpoints';

vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div>{children}</div>,
  TileLayer: () => null,
  useMap: () => ({ fitBounds: vi.fn() }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
  useMapEvents: () => {},
}));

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
  getCaptureReadinessConfig: vi.fn(() => Promise.reject(new Error('unmocked getCaptureReadinessConfig'))),
}));

vi.mock('../../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});

const ALL_CONFIGURED = {
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
    { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
  ],
  satellite: { configured: true, tile_url: 'https://example.test/sat/{z}/{x}/{y}.png', attribution: '© Sat' },
};

const completeDetail = (id: number, name: string) => ({
  location_id: id,
  name,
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
});

function mockDetail(id: number, name: string) {
  vi.mocked(getLocationDetail).mockResolvedValue(completeDetail(id, name) as any);
}

/** Harness that keeps the drawer MOUNTED across isOpen toggles / location changes —
 *  exactly how PostTab/AlertsTab use it — so the state-reset behaviour is observable. */
function Harness({ initialOpen }: { initialOpen: boolean }) {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [locationId, setLocationId] = useState(42);
  mockDetail(locationId, `Parcel ${locationId}`);

  return (
    <I18nextProvider i18n={i18n}>
      <div>
        <LocationDetailDrawer listId="list-1" locationId={locationId} isOpen={isOpen} onClose={() => setIsOpen(false)} />
        {/* test controls — not part of the real tree */}
        <button data-testid="ctrl-close" onClick={() => setIsOpen(false)}>close</button>
        <button data-testid="ctrl-reopen" onClick={() => setIsOpen(true)}>reopen</button>
        <button data-testid="ctrl-switch-location" onClick={() => setLocationId((p) => (p === 42 ? 7 : 42))}>switch</button>
      </div>
    </I18nextProvider>
  );
}

// The drawer's control is the one-tap Analysis layers chip; ON is aria-pressed.
function toggle(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Analysis layers' }) as HTMLButtonElement;
}

const pressed = (): boolean => toggle().getAttribute('aria-pressed') === 'true';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getExportPermission).mockResolvedValue({
    permitted: true,
    reason: null,
    list_status: 'INCOMPLETE',
    computed: 37,
    total: 100,
    counts_trustworthy: true,
  } as any);
});

describe('the toggle resets on drawer open / location change (view veil, not a setting)', () => {
  it('RED/GREEN: reopen after toggling OFF returns the toggle to its default ON', async () => {
    render(<Harness initialOpen />);
    // wait for detail resolve so the map + toggle mount
    await screen.findByText('Parcel 42');
    expect(pressed()).toBe(true); // default ON

    fireEvent.click(toggle()); // user turns analysis layers OFF
    expect(pressed()).toBe(false);

    // close, then reopen the SAME mounted drawer
    fireEvent.click(screen.getByTestId('ctrl-close'));
    fireEvent.click(screen.getByTestId('ctrl-reopen'));

    await screen.findByText('Parcel 42');
    expect(pressed()).toBe(true); // back to default ON
  });

  it('RED/GREEN: switching Location resets the toggle to default ON (no carried-over state)', async () => {
    render(<Harness initialOpen />);
    await screen.findByText('Parcel 42');
    expect(pressed()).toBe(true);

    fireEvent.click(toggle()); // turn OFF
    expect(pressed()).toBe(false);

    fireEvent.click(screen.getByTestId('ctrl-switch-location')); // a DIFFERENT location

    await screen.findByText('Parcel 7');
    expect(pressed()).toBe(true); // the new location must start default ON
  });
});
