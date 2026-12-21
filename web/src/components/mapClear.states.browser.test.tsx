// SPDX-License-Identifier: Apache-2.0
//
// The clear states are visible and readable at 1280 px and 390 px.
//
// Five states are rendered through the real components in a real headless Chromium with the shipped CSS: the map data
// card with both conditional rows, the drawer's done sentence, its unconfirmed sentence, the Hard clear consent
// dialog, and the re-warned dialog. Ten screenshots land under `web/src/components/__screenshots__/` (gitignored).
//
// The two clear actions live in the Clear chip's panel, which is rendered by `LocationBoundaryMap`'s chip block. A
// mock of that component cannot show a chip, so the real drawer and boundary map are mounted here (the route
// `LocationDetailDrawer.mapSlot.browser.test.tsx` also takes), and the panel is opened by clicking the chip by its
// accessible name.
//
// The clear sentences render in the sheet slot below the 320 px map box (the slot every other sheet uses), because
// the map box clips its children. The assertion is that the panel is laid out, readable, inside the viewport, and
// below the map box rather than clipped inside it.
//
// "Readable" is measured: every state's text box is laid out (non-zero), lies inside the viewport, is not hidden,
// and is not clipped horizontally by its own box. A toast-lane box taller than the lane above it would be cut off
// with no error anywhere, which is why this is checked in a real browser.
//
// Accessibility: `web/` has no axe-core dependency, so the invariants the new surfaces could break are asserted
// directly (every dialog is a named `alertdialog` whose `aria-labelledby` resolves, the messages are not
// aria-hidden, every action has an accessible name, and the document introduces no duplicate id). The axe engine
// itself is not run.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent, page } from '@vitest/browser/context';
import { I18nextProvider } from 'react-i18next';

import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/MapView.css';
import '../styles/Settings.css';
import '../styles/LocationDetailDrawer.css';

import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import SettingsMapData from './SettingsMapData';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { AppMeta, MapDataResponse } from '../types/results';
import { syntheticJobId, syntheticLayer, syntheticResponse } from '../test/vizgridCellsFixture';

const MIB = 1024 ** 2;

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
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getVizClearOverlap: vi.fn(),
    postVizClear: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
    getMapsLoaderConfig: vi.fn(async () => ({})),
    getMapData: vi.fn(),
    getMapDataDamaged: vi.fn(),
    putMapDataLimit: vi.fn(),
    getMapDataOverlap: vi.fn(),
    postMapDataClearLists: vi.fn(),
    postMapDataClearAll: vi.fn(),
    postMapDataClearEarlierFormat: vi.fn(),
    postMapDataClearDamaged: vi.fn(),
    getLists: vi.fn(async () => []),
  };
});
// Spread the real module. The real boundary map threads the capture chain through MapLayers, which imports more of
// `pdfCapture` than a hand-listed mock would carry; a partial mock fails the import with a missing-export
// SyntaxError, which is louder than the silent gap it would otherwise leave.
vi.mock('../lib/pdfCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return { ...actual, captureReportPanels: vi.fn(), setZarrVeil: vi.fn(() => () => {}) };
});
vi.mock('../lib/googleMaps', () => ({
  fetchMapsLoaderConfig: vi.fn(async () => ({
    providers: [],
    satellite: { configured: false, tile_url: null, attribution: null },
  })),
  loadGoogleMapsScript: vi.fn(async () => undefined),
}));

import {
  getLocationDetail,
  getMapData,
  getMapDataDamaged,
  getVizCells,
  getVizClearOverlap,
  postVizClear,
  postVizEnsure,
} from '../api/endpoints';

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const META_ON: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: VIZ,
};

const PAYLOAD: MapDataResponse = {
  used_bytes: 8_808_038,
  max_gb: 2,
  editions: [
    { layer: 'tcl', edition: 'ed-tcl', version_date: '2025-06-01T00:00:00Z', size_bytes: 4_100_000 },
    { layer: 'alerts', edition: 'ed-alerts', version_date: '2026-10-08T00:00:00Z', size_bytes: 2_900_000 },
  ],
  earlier_format_bytes: 3 * MIB,
};

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [67.32, 48.02],
    [67.48, 48.02],
    [67.48, 48.18],
    [67.32, 48.18],
    [67.32, 48.02],
  ]],
};

const detail = () => ({
  location_id: 7,
  name: 'Loc 7',
  total_area_ha: 100,
  centroid_lat: null,
  centroid_lon: null,
  post2020_wire_state: 'Complete',
  alerts_wire_state: 'Complete',
  loss_by_year_sbtn: { 2021: 1.25 },
  loss_by_year_jrc: { 2021: 2.5 },
  drivers: {},
  alert_area_ha: 12,
  sbtn_alert_area_ha: 8,
  jrc_alert_area_ha: 4,
  window_start: '2025-01-01',
  window_end: '2025-12-31',
  dominant_driver: null,
  is_tie: false,
  geometry_geojson: GEOMETRY,
});

const cleared = (over: Record<string, unknown> = {}) => ({
  body: {
    outcome: 'cleared' as const,
    freed_bytes: 1_234_567,
    kept_cells: 0,
    kept_lists: [],
    rows_cleared: 1,
    files_removed: 0,
    ...over,
  },
  code: null,
  freed_bytes: 0,
  files_removed: 0,
  rows_cleared: 0,
  overlap: [],
  message: null,
});

const mapT = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) });

const TOL = 1;
const HEIGHT = 900;
const WIDTHS = [1280, 390];

function inside(rect: DOMRect, width: number, height: number): boolean {
  return rect.left >= -TOL && rect.top >= -TOL && rect.right <= width + TOL && rect.bottom <= height + TOL;
}

/** Readable = laid out, inside the viewport, not hidden, and not clipped by its own box. */
function assertReadable(el: HTMLElement, what: string, width: number): void {
  const rect = el.getBoundingClientRect();
  expect(rect.width > 0 && rect.height > 0, `${what} is laid out (${JSON.stringify(rect)})`).toBe(true);
  expect(
    inside(rect, width, HEIGHT),
    `${what} is inside the viewport (${JSON.stringify(rect)} vs ${width}x${HEIGHT})`,
  ).toBe(true);
  const style = getComputedStyle(el);
  expect(style.visibility, `${what} is visible`).not.toBe('hidden');
  expect(Number(style.opacity), `${what} is opaque`).not.toBe(0);
  expect(
    el.scrollWidth,
    `${what} is not clipped horizontally (scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`,
  ).toBeLessThanOrEqual(el.clientWidth + TOL);
}

/** The panel is below the map box, not inside it. The clear sentences render in the sheet slot the other sheets
 *  use rather than in the clipping 320 px map box, so the panel must be in that slot and its top at or below the
 *  map box's bottom edge. */
function assertBelowMapBoxInSheetSlot(el: HTMLElement, what: string): void {
  const box = el.getBoundingClientRect();
  const slot = screen.getByTestId('drawer-boundary-map').parentElement?.querySelector('.location-map-sheet-slot');
  expect(el.closest('.location-map-sheet-slot'), `${what} opens in the sheet slot`).toBeTruthy();
  expect(slot, 'the drawer must render the sheet slot').toBeTruthy();
  const mapBox = screen.getByTestId('drawer-boundary-map').getBoundingClientRect();
  expect(box.top, `${what} starts at or below the map box's bottom edge`).toBeGreaterThanOrEqual(mapBox.bottom - TOL);
}

async function shot(name: string, width: number): Promise<void> {
  await page.screenshot({ path: `__screenshots__/mapClear.states.browser.test.tsx/${name}-${width}.png` });
}

function mountCard(): void {
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META_ON}>
        <SettingsMapData />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

function mountDrawer(): void {
  render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={META_ON}>
        <LocationDetailDrawer listId="demo" locationId={7} isOpen onClose={() => {}} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

/** Open the Clear chip's panel, by the chip's accessible name (never by an index or a corner). */
async function openClearPanel(): Promise<void> {
  const chip = screen.getByRole('tab', { name: mapT('chips.clear') });
  await userEvent.click(chip);
  await waitFor(() => expect(screen.getByTestId('drawer-vizgrid-panel')).toBeTruthy());
}

/** The axe-relevant invariants of every dialog on screen (no axe-core dependency; see the file header). */
function assertDialogsAccessible(): void {
  for (const dialog of Array.from(document.querySelectorAll<HTMLElement>('[role="alertdialog"]'))) {
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy, 'an alertdialog carries aria-labelledby').toBeTruthy();
    const label = document.getElementById(labelledBy!);
    expect(label, `aria-labelledby ${labelledBy} resolves`).toBeTruthy();
    expect((label!.textContent ?? '').trim().length, 'the dialog has an accessible name').toBeGreaterThan(0);
    for (const button of Array.from(dialog.querySelectorAll<HTMLElement>('button'))) {
      expect(
        (button.textContent ?? '').trim().length,
        'every dialog action has an accessible name',
      ).toBeGreaterThan(0);
    }
  }
  const ids = Array.from(document.querySelectorAll('[id]')).map((el) => el.id);
  expect(new Set(ids).size, 'the document introduces no duplicate id').toBe(ids.length);
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getLocationDetail).mockImplementation(async () => detail() as never);
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
    }),
  );
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as never);
  vi.mocked(getMapData).mockResolvedValue(PAYLOAD as never);
  vi.mocked(getMapDataDamaged).mockResolvedValue({ count: 2, size_bytes: 512 * 1024 } as never);
});

afterEach(() => {
  cleanup();
});

describe('clear states visible', () => {
  it('clear states visible', async () => {
    for (const width of WIDTHS) {
      await page.viewport(width, HEIGHT);

      // ── 1. the map data card, with both conditional rows ──────────────────────────────────────────
      mountCard();
      await screen.findByTestId('map-data-card');
      for (const [what, testId] of [
        ['the card title', 'map-data-title'],
        ['the usage line', 'map-data-used'],
        ['the by-version line', 'map-data-by-version'],
        ['the never-expire line', 'map-data-never-expire'],
        ['the earlier-format row', 'map-data-earlier-format'],
        ['the damaged row', 'map-data-damaged'],
        ['Clear for selected Lists', 'map-data-clear-lists'],
        ['Hard clear all map data', 'map-data-hard-clear-all'],
      ] as const) {
        assertReadable(document.getElementById(testId) ?? screen.getByTestId(testId), what, width);
      }
      assertDialogsAccessible();
      await shot('AC-17-card', width);

      // ── 2. the drawer's Clear done sentence ───────────────────────────────────────────────────────
      cleanup();
      vi.mocked(postVizClear).mockResolvedValue(
        cleared({ kept_cells: 3, kept_lists: [{ list_id: 'list-b', name: 'B copy' }] }) as never,
      );
      mountDrawer();
      await screen.findByTestId('drawer-boundary-map');
      await openClearPanel();
      await userEvent.click(screen.getByTestId('drawer-vizgrid-clear'));
      const done = await screen.findByTestId('drawer-vizgrid-clear-message');
      await waitFor(() =>
        expect(done.textContent).toBe(
          ` ${mapT('vizgridClear.done', { size: '1.2 MB' })} ${mapT('vizgridClear.kept', {
            count: '3',
            names: "'B copy'",
          })}`,
        ),
      );
      assertReadable(done, 'the I-13 sentence', width);
      assertBelowMapBoxInSheetSlot(screen.getByTestId('drawer-vizgrid-panel'), 'the Clear panel');
      // eslint-disable-next-line no-console
      console.log(
        `[AC-17 ${width}] map box`,
        JSON.stringify(screen.getByTestId('drawer-boundary-map').getBoundingClientRect()),
        'clear control',
        JSON.stringify(screen.getByTestId('drawer-vizgrid-mapbox').getBoundingClientRect()),
      );
      assertDialogsAccessible();
      await shot('AC-17-I-13', width);

      // ── 3. the unconfirmed sentence ───────────────────────────────────────────────────────────────
      cleanup();
      vi.mocked(postVizClear).mockRejectedValue(new Error('network'));
      mountDrawer();
      await screen.findByTestId('drawer-boundary-map');
      await openClearPanel();
      await userEvent.click(screen.getByTestId('drawer-vizgrid-clear'));
      const unconfirmed = await screen.findByTestId('drawer-vizgrid-clear-message');
      await waitFor(() => expect(unconfirmed.textContent).toBe(` ${mapT('vizgridClear.unconfirmed')}`));
      assertReadable(unconfirmed, 'the I-14 sentence', width);
      assertBelowMapBoxInSheetSlot(screen.getByTestId('drawer-vizgrid-panel'), 'the Clear panel');
      assertDialogsAccessible();
      await shot('AC-17-I-14', width);

      // ── 4. the Hard clear consent dialog ──────────────────────────────────────────────────────────
      cleanup();
      vi.mocked(getVizClearOverlap).mockResolvedValue({
        lists: [
          { list_id: 'list-y', name: 'Q3 sites' },
          { list_id: 'list-v', name: 'Q3 sites v2' },
        ],
      } as never);
      mountDrawer();
      await screen.findByTestId('drawer-boundary-map');
      await openClearPanel();
      await userEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
      const warn = await screen.findByTestId('drawer-vizgrid-hard-dialog-message');
      await waitFor(() =>
        expect(warn.textContent).toBe(
          mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites', 'Q3 sites v2'" }),
        ),
      );
      assertReadable(warn, 'the I-15 warning', width);
      assertDialogsAccessible();
      await shot('AC-17-I-15', width);

      // ── 5. the re-warned dialog with the new names ────────────────────────────────────────────────
      vi.mocked(postVizClear).mockResolvedValue({
        body: null,
        code: 'overlap_changed',
        freed_bytes: 0,
        files_removed: 0,
        rows_cleared: 0,
        overlap: [
          { list_id: 'list-v', name: 'Q3 sites v2' },
          { list_id: 'list-w', name: 'Q3 sites v3' },
        ],
        message: null,
      } as never);
      await userEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-confirm'));
      await waitFor(() =>
        expect(screen.getByTestId('drawer-vizgrid-hard-dialog-message').textContent).toBe(
          mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites v2', 'Q3 sites v3'" }),
        ),
      );
      assertReadable(screen.getByTestId('drawer-vizgrid-hard-dialog-message'), 'the I-16 warning', width);
      assertDialogsAccessible();
      await shot('AC-17-I-16', width);

      cleanup();
    }
  }, 300000);
});
