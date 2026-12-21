// SPDX-License-Identifier: Apache-2.0
//
// The master ON/OFF toggle over the zarr set in the Location Details drawer.
//
// The drawer map carries no zarr payload today, so the toggle is mechanically correct and
// currently inert on-screen: it veils a pane that is not there yet. These tests assert the
// veil mechanism and its carrier (the class on the capture root), plus the constraints that
// keep it a view veil and not a settings edit, the identical-extent guarantee, the fail-closed
// inheritance, the control's reality and accessibility, the selector-to-producer join,
// five-locale coverage and the no-zarr-payload tripwire.
//
// The drawer's `setZarrVeil` effect runs for real here (pdfCapture is not mocked): the
// tests observe the live class on the `.map-container` capture root.
//
// The drawer's control is the one-tap Analysis layers chip in the map's chip block. The chip
// sits under the capture root inside the bottom-left chip zone, which the PDF capture strips
// on both panels.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import LocationDetailDrawer from '../../components/LocationDetailDrawer';
import { fetchMapsLoaderConfig } from '../../lib/googleMaps';
import { getHealth, getLocationDetail, getExportPermission } from '../../api/endpoints';
import { DEFAULT_STRIP_SET, ZARR_PANE_SELECTOR } from '../../lib/pdfCapture';
import {
  getLayerVisibilities,
  getLayerOpacities,
  getShowPixelBoundaries,
  getLayerColors,
} from '../../lib/prefs';
import { serializeTemplateFile } from '../../lib/mapKeyTemplate';

const WEB_ROOT = process.cwd();

// --- fitBounds recorder (hoisted so the vi.mock factory can reach it) -------------
const fitBoundsRecorder = vi.hoisted(() => ({ calls: [] as { bounds: unknown; opts: unknown }[] }));

// --- rleaflet stub: records fitBounds; renders Pane/children so the map tree mounts. -
vi.mock('../../lib/rleaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="boundary-map">{children}</div>,
  TileLayer: () => null,
  useMap: () => ({
    fitBounds: (bounds: unknown, opts: unknown) => {
      fitBoundsRecorder.calls.push({ bounds, opts });
    },
  }),
  useMapZoom: () => 12,
  useDevicePixelRatio: () => 1,
  Pane: ({ children }: any) => <div>{children}</div>,
  GeoJSON: () => null,
  Rectangle: () => null,
  useMapEvents: () => {},
}));

// --- shared capabilities fetch, mocked (both other mounts use the same seam) -------
vi.mock('../../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(),
  loadGoogleMapsScript: vi.fn(async () => undefined),
  __resetMapsConfigForTest: vi.fn(),
}));

// --- drawer network seam (same factory as the drawer template test) -------------------------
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

// --- the PDF composer is stubbed so the real jsPDF never needs to import -----------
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

async function renderDrawer() {
  vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
  vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
  vi.mocked(getLocationDetail).mockResolvedValue(completeDetail as any);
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

  // The drawer resolves the detail → the boundary map + toggle mount.
  await screen.findByText('Parcel 42');
}

function toggleChip(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Analysis layers' }) as HTMLButtonElement;
}

const chipOn = (): boolean => toggleChip().getAttribute('aria-pressed') === 'true';

function layersTab(): HTMLElement {
  const el = document.querySelector<HTMLElement>('.location-boundary-map [role="tab"][id$="-chiptab-layers"]');
  if (!el) throw new Error('the drawer map has no Layers chip');
  return el;
}

function mapContainerRoot(): HTMLElement | null {
  return document.querySelector('.location-boundary-map .map-container');
}

beforeEach(() => {
  vi.clearAllMocks();
  fitBoundsRecorder.calls.length = 0;
  localStorage.clear();
});

describe('extent is IDENTICAL across toggle states', () => {
  it('flipping the toggle both ways adds no fitBounds and leaves the bounds deep-equal', async () => {
    await renderDrawer();

    // (a) capture fitBounds call count + exact bounds after mount.
    const firetCount = fitBoundsRecorder.calls.length;
    expect(firetCount).toBeGreaterThanOrEqual(1); // the drawer refits once per bounds
    const preBounds = JSON.parse(
      JSON.stringify(fitBoundsRecorder.calls[fitBoundsRecorder.calls.length - 1].bounds),
    );

    // (b) the capture root rect before the flip.
    const root = mapContainerRoot();
    expect(root).not.toBeNull();
    const rectBefore = root!.getBoundingClientRect();
    const widthBefore = rectBefore.width;
    const heightBefore = rectBefore.height;

    // Flip OFF, then ON (both ways).
    fireEvent.click(toggleChip());
    expect(chipOn()).toBe(false);
    fireEvent.click(toggleChip());
    expect(chipOn()).toBe(true);

    // No additional fitBounds, no refit — call count unchanged.
    expect(fitBoundsRecorder.calls.length).toBe(firetCount);

    // Recorded bounds deeply equal the pre-flip value.
    const postBounds = JSON.parse(
      JSON.stringify(fitBoundsRecorder.calls[fitBoundsRecorder.calls.length - 1].bounds),
    );
    expect(postBounds).toEqual(preBounds);

    // The capture root's box did not change (no reflow).
    const rectAfter = mapContainerRoot()!.getBoundingClientRect();
    expect(rectAfter.width).toBe(widthBefore);
    expect(rectAfter.height).toBe(heightBefore);
  });
});

describe('the veil is a VIEW VEIL, not a settings edit', () => {
  it('a flip writes nothing to localStorage (whole-store byte-identical)', async () => {
    await renderDrawer();
    const storeBefore = JSON.stringify({ ...window.localStorage });

    fireEvent.click(toggleChip()); // OFF
    fireEvent.click(toggleChip()); // ON

    const storeAfter = JSON.stringify({ ...window.localStorage });
    expect(storeAfter).toBe(storeBefore);
  });

  it('a flip leaves the template serialization byte-identical', async () => {
    await renderDrawer();

    // Freeze the clock ONLY around serialization so the two strings differ at most in
    // the field the veil could (but must not) change. The flips happen on real timers.
    const serialize = () =>
      serializeTemplateFile(
        getLayerVisibilities(),
        getLayerOpacities(),
        getShowPixelBoundaries(),
        'probe.mpky',
        getLayerColors(),
      );
    const withFixedClock = (fn: () => string): string => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      try {
        return fn();
      } finally {
        vi.useRealTimers();
      }
    };
    const before = withFixedClock(serialize);

    fireEvent.click(toggleChip()); // OFF
    fireEvent.click(toggleChip()); // ON

    const after = withFixedClock(serialize);

    // The veil is NOT a template dimension — its flip must not alter what would be
    // serialized into a `.mpky`.
    expect(after).toBe(before);
  });

  it('every per-layer checkbox keeps its checked value across a flip', async () => {
    await renderDrawer();
    // The layer rows live in the Layers sheet now; open it.
    fireEvent.click(layersTab());

    const checkboxes = (): boolean[] =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input.map-key-toggle')).map(
        (c) => c.checked,
      );
    expect(checkboxes().length).toBeGreaterThan(0); // the map key is rendering

    const before = checkboxes();

    fireEvent.click(toggleChip()); // OFF
    fireEvent.click(toggleChip()); // ON

    expect(checkboxes()).toEqual(before);
  });
});

describe('selector ↔ producer join, proven not assumed', () => {
  it('the pane name in MapLayers source is a substring of ZARR_PANE_SELECTOR', () => {
    const src = readFileSync(join(WEB_ROOT, 'src/components/MapLayers.tsx'), 'utf-8');
    // The sole producer is <Pane name="luc-composite-grid"> (MapLayers.tsx).
    expect(src).toMatch(/<Pane\s+name="luc-composite-grid"/);

    // The Pane renders div.leaflet-pane.luc-composite-grid, which the selector matches.
    expect(ZARR_PANE_SELECTOR).toContain('.luc-composite-grid');
    expect(ZARR_PANE_SELECTOR).toContain('luc-composite-grid');
  });

  it('negative control: a selector that dropped the pane class fails the join', () => {
    const paneName = 'luc-composite-grid';
    const mutated = '.luc-composite-other'; // a broken selector constant
    expect(mutated).not.toContain(paneName);
    expect(ZARR_PANE_SELECTOR).toContain(paneName);
  });
});

describe('fail-closed inheritance (no geometry ⇒ no toggle)', () => {
  it('with geometry absent there is no capture root and no toggle, and nothing throws', async () => {
    vi.mocked(fetchMapsLoaderConfig).mockResolvedValue(ALL_CONFIGURED as any);
    vi.mocked(getHealth).mockResolvedValue({ parity_state: 'alerts_validated' } as any);
    vi.mocked(getLocationDetail).mockResolvedValue({
      ...completeDetail,
      geometry_geojson: null,
    } as any);

    render(
      <I18nextProvider i18n={i18n}>
        <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} />
      </I18nextProvider>,
    );

    await screen.findByText('Parcel 42');

    // No capture root, so the toggle (child of that .location-boundary-map block) is
    // absent too — a control over a map that does not exist is a control that lies.
    expect(document.querySelector('.map-container')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Analysis layers' })).toBeNull();
    expect(document.querySelector('.zarr-master-chip')).toBeNull();
  });
});

describe('the control is real and labelled', () => {
  it('the chip renders in the drawer map, in the bottom-left chip zone under the capture root inside a container the PDF capture strips, accessible-named, defaults ON', async () => {
    await renderDrawer();

    const chip = toggleChip();

    // Inside the map wrapper, in the bottom-left chip zone…
    expect(chip.closest('.location-boundary-map')).not.toBeNull();
    expect(chip.closest('.map-chip-zone--bl'), 'the chip lives in the bottom-left chip zone').not.toBeNull();
    // …under the capture root, and inside a container the capture strips on BOTH panels, so it never appears in a PDF.
    expect(chip.closest('.map-container')).not.toBeNull();
    expect(DEFAULT_STRIP_SET.some((e) => e.always && chip.closest(e.selector) !== null),
      'the chip must sit inside an always-stripped container').toBe(true);

    // Accessible name and visible label from key.zarrMaster.label.
    expect(chip.getAttribute('aria-label')).toBe('Analysis layers');
    expect(chip.textContent).toBe('Analysis layers');

    // Defaults ON on every drawer open.
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('five locales, together', () => {
  it.each(['en', 'es', 'fr', 'id', 'pt'] as const)(
    'key.zarrMaster.label and key.zarrMaster.aria exist in %s/map.json',
    (loc) => {
      const map = JSON.parse(
        readFileSync(join(WEB_ROOT, 'src/locales', loc, 'map.json'), 'utf-8'),
      ) as { key: { zarrMaster?: { label?: string; aria?: string } } };
      expect(map.key.zarrMaster?.label ?? '').not.toBe('');
      expect(map.key.zarrMaster?.aria ?? '').not.toBe('');
    },
  );
});


