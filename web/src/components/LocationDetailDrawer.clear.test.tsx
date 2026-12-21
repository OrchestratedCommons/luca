// SPDX-License-Identifier: Apache-2.0
//
// The drawer's clear actions, its done/unconfirmed status line and its Hard clear consent dialog, driven through the
// real `LocationDetailDrawer`.
//
// The two actions live in the Clear chip's panel, and the chip is rendered by `LocationBoundaryMap`'s chip block. A
// mock of that component could not show a chip at all, so the real boundary map is mounted here (the route
// `LocationBoundaryMap.cellDetail.test.tsx` takes: jsdom plus a mocked `../lib/rleaflet`). The chip's placement is
// covered by the zone tests, so the chip is found by its accessible name, never by an index or a corner.
//
// The node handed to `onCaptureRoot` (the PDF capture root) is a real DOM node, so this file can check that it does
// not contain the panel: the drawer portals its sheets into the slot below the map box.
//
// In jsdom, `postVizClear` answers the discriminated `VizClearOutcome` (`endpoints.ts`), which is what lets a 409
// re-warn with the names the refusal carries and what keeps a partial clear from being reported as "nothing was
// removed".

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import LocationDetailDrawer from './LocationDetailDrawer';
import type { AppMeta } from '../types/results';
import { syntheticJobId, syntheticLayer, syntheticResponse } from '../test/vizgridCellsFixture';

const VIEW: [number, number, number, number] = [67.32, 48.02, 67.48, 48.18];

/** A Leaflet double the real `LocationBoundaryMap` can drive: `onMapReady` hands it up, `whenReady` reports a
 *  settled zoom and view (so the drawer's grid request is issued, exactly as on the real surface), and the rest is
 *  the shape `useMapLiveView` / the view reporter / `FitBounds` call. Nothing here is the subject of a test. */
vi.mock('../lib/rleaflet', async () => {
  const React_ = await import('react');
  const fakeLeafletMap = () => ({
    on: vi.fn(),
    off: vi.fn(),
    whenReady: (cb: () => void) => cb(),
    getZoom: () => 12,
    getCenter: () => ({ lat: 48.1, lng: 67.4 }),
    getBounds: () => ({
      getWest: () => VIEW[0], getSouth: () => VIEW[1], getEast: () => VIEW[2], getNorth: () => VIEW[3],
    }),
    fitBounds: vi.fn(),
  });
  return {
    MapContainer: ({ children, onMapReady }: any) => {
      React_.useEffect(() => { onMapReady?.(fakeLeafletMap()); }, [onMapReady]);
      return React_.createElement('div', { 'data-testid': 'boundary-map' }, children);
    },
    TileLayer: ({ url }: any) => React_.createElement('div', { 'data-testid': 'boundary-tile', 'data-url': url }),
    useMap: () => ({ fitBounds: () => {} }),
    useMapZoom: () => 12,
    useDevicePixelRatio: () => 1,
    Pane: ({ name, style, children }: any) => React_.createElement(
      'div', { 'data-testid': 'pane', 'data-pane': name, 'data-zindex': style?.zIndex }, children,
    ),
    GeoJSON: () => React_.createElement('div', { 'data-testid': 'map-el' }),
    Circle: () => React_.createElement('div', { 'data-testid': 'map-el' }),
    Rectangle: ({ bounds, pathOptions }: any) => React_.createElement('div', {
      'data-testid': 'rectangle',
      className: pathOptions?.className,
      'data-bounds': JSON.stringify(bounds),
      'data-fill': pathOptions?.fillColor,
    }),
  };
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
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getCaptureReadinessConfig: vi.fn(async () => ({ budgetMs: 10_000 })),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
    getVizClearOverlap: vi.fn(),
    postVizClear: vi.fn(),
    getBasemapCapabilities: vi.fn(async () => ({})),
    getMapsLoaderConfig: vi.fn(async () => ({})),
  };
});
// Spread `importOriginal`, as mapClear.states.browser.test.tsx does. The real boundary map renders `MapLayers`, which
// reaches more of `pdfCapture` than a hand-listed mock would carry. A partial mock fails the import with a
// missing-export SyntaxError, which is louder than the silent gap it would otherwise leave.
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
  getVizCells,
  getVizClearOverlap,
  postVizClear,
  postVizEnsure,
} from '../api/endpoints';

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

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const baseMeta = (viz: AppMeta['viz']): AppMeta => ({
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  ...(viz ? { viz } : {}),
});
const META_ON = baseMeta(VIZ);

const detail = (locationId: number) => ({
  location_id: locationId,
  name: `Loc ${locationId}`,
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

function renderDrawer(meta: AppMeta | null, locationId = 7, onClose: () => void = () => {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MetaValueProvider value={meta}>
        <LocationDetailDrawer listId="demo" locationId={locationId} isOpen onClose={onClose} />
      </MetaValueProvider>
    </I18nextProvider>,
  );
}

/** The Clear chip, found by its accessible name, never by index or corner: a corner-based lookup would make a
 *  placement change look like a change in clear behaviour. */
function clearChip(): HTMLElement {
  const label = mapT('chips.clear');
  const chip = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
    .find((el) => el.getAttribute('aria-label') === label);
  if (!chip) throw new Error(`no Clear chip named "${label}" on the drawer map`);
  return chip;
}

/** Open the Clear chip's panel (the sheet host) and return it. */
async function openClearPanel(): Promise<HTMLElement> {
  fireEvent.click(clearChip());
  return waitFor(() => {
    const panel = screen.queryByTestId('drawer-vizgrid-panel');
    expect(panel, 'the Clear chip must open its panel').toBeTruthy();
    return panel as HTMLElement;
  });
}

/** The node handed to `onCaptureRoot` — the PDF capture root (`.map-container`). */
function captureRoot(): HTMLElement {
  const root = screen.getByTestId('drawer-boundary-map').querySelector('.map-container');
  if (!root) throw new Error('the boundary map did not hand a capture root to onCaptureRoot');
  return root as HTMLElement;
}

/** Mount the drawer with the grid store on (the only map path) and wait until the map has answered once. */
async function mountDrawer(meta: AppMeta | null = META_ON) {
  const view = renderDrawer(meta);
  await screen.findByTestId('boundary-map');
  await waitFor(() => expect(getVizCells).toHaveBeenCalled());
  return view;
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getLocationDetail).mockImplementation(async (_listId, loc) => detail(loc) as never);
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
});

describe('the drawer Clear chip and its panel', () => {
  it('the chip replaces the <details> menu; its panel opens in the sheet slot, outside the capture root', async () => {
    await mountDrawer(META_ON);

    // The old menu is gone: no `<details>`, no `summary`, and no element carrying the retired testid.
    expect(document.querySelector('details[data-testid="drawer-vizgrid-clear-menu"]')).toBeNull();
    expect(document.querySelector('summary')).toBeNull();
    expect(screen.queryByTestId('drawer-vizgrid-clear-menu')).toBeNull();

    const mapBox = screen.getByTestId('drawer-boundary-map');
    const chip = clearChip();
    expect(mapBox.contains(chip), 'the Clear chip belongs to the map box').toBe(true);
    expect(chip.getAttribute('aria-label')).toBe(mapT('chips.clear'));

    // The panel offers exactly two actions, each with its own explanation, plus the two shared clauses.
    const panel = await openClearPanel();
    const actions = Array.from(panel.querySelectorAll('button')).map((button) => button.textContent);
    expect(actions).toEqual([mapT('vizgridClear.clear'), mapT('vizgridClear.hardClearOpen')]);
    expect(screen.getByTestId('drawer-vizgrid-clear-explain').textContent).toBe(mapT('vizgridClear.clearExplain'));
    expect(screen.getByTestId('drawer-vizgrid-hard-explain').textContent).toBe(mapT('vizgridClear.hardClearExplain'));
    expect(screen.getByTestId('drawer-vizgrid-keep').textContent).toBe(mapT('vizgridClear.keepExplain'));

    // The panel opens in the drawer's sheet slot below the map, so the capture root (the node handed to
    // `onCaptureRoot`) does not contain it. The status line is a sibling of the root.
    const root = captureRoot();
    expect(panel.closest('.location-map-sheet-slot'), 'the panel is in the slot the sheets use').toBeTruthy();
    expect(root.contains(panel)).toBe(false);
    expect(root.contains(screen.getByTestId('drawer-vizgrid-status'))).toBe(false);
    expect(mapBox.contains(screen.getByTestId('drawer-vizgrid-status'))).toBe(true);
  });

  it('a clear reports the freed size and the kept sentence, then re-reads', async () => {
    vi.mocked(postVizClear).mockResolvedValue(
      cleared({ kept_cells: 3, kept_lists: [{ list_id: 'list-b', name: 'B copy' }] }) as never,
    );
    await mountDrawer(META_ON);
    await openClearPanel();
    const readsBefore = vi.mocked(getVizCells).mock.calls.length;

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear'));

    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postVizClear).mock.calls[0].slice(0, 3)).toEqual([
      'demo',
      7,
      { hard: false, acknowledged: [] },
    ]);

    // The done sentence plus the kept sentence (kept_cells > 0).
    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.done', { size: '1.2 MB' })} ${mapT('vizgridClear.kept', {
          count: '3',
          names: "'B copy'",
        })}`,
      ),
    );

    // The map re-reads: a new cells request after the clear.
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(readsBefore));
  });

  it('without shared cells drops the kept sentence', async () => {
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    await mountDrawer(META_ON);
    await openClearPanel();

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.done', { size: '1.2 MB' })}`,
      ),
    );
    expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).not.toContain('were kept');
  });

  it('freed unmeasured notice', async () => {
    // A Location clear answered with `freed_bytes: null` states that the space freed could not be measured: never a
    // figure, and never "0 MB".
    vi.mocked(postVizClear).mockResolvedValue(cleared({ freed_bytes: null }) as never);
    await mountDrawer(META_ON);
    // The drawer's clear actions live in the Clear chip's panel, so the panel is opened first, as in the cases
    // above.
    await openClearPanel();

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.doneUnmeasured')}`,
      ),
    );
    const unmeasured = screen.getByTestId('drawer-vizgrid-clear-message').textContent as string;
    expect(unmeasured).not.toMatch(/\d/);
    expect(unmeasured).not.toContain('0 MB');

    // With kept cells the kept sentence follows it (the same order as for a measured figure).
    vi.mocked(postVizClear).mockResolvedValue(
      cleared({ freed_bytes: null, kept_cells: 3, kept_lists: [{ list_id: 'list-b', name: 'B copy' }] }) as never,
    );
    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.doneUnmeasured')} ${mapT('vizgridClear.kept', {
          count: '3',
          names: "'B copy'",
        })}`,
      ),
    );
    expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).not.toContain('0 MB');
  });

  it('an unconfirmed clear (network error) says so and re-reads', async () => {
    vi.mocked(postVizClear).mockRejectedValue(new Error('network'));
    await mountDrawer(META_ON);
    await openClearPanel();
    const readsBefore = vi.mocked(getVizCells).mock.calls.length;

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('vizgridClear.unconfirmed')}`,
      ),
    );
    // The unconfirmed case also re-reads: the map must show what is really stored.
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(readsBefore));
  });

  it('the hard clear consent dialog names the overlapping Lists; Cancel sends nothing and Confirm sends the acknowledged ids', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }, { list_id: 'list-v', name: 'Q3 sites v2' }],
    } as never);
    await mountDrawer(META_ON);
    await openClearPanel();

    // The consent dialog names the Lists the overlap route answered, Cancel focused on open.
    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
    const dialog = await screen.findByTestId('drawer-vizgrid-hard-dialog');
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(getVizClearOverlap).toHaveBeenCalledWith('demo', 7);
    expect(screen.getByTestId('drawer-vizgrid-hard-dialog-message').textContent).toBe(
      mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites', 'Q3 sites v2'" }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('drawer-vizgrid-hard-dialog-cancel')),
    );

    // Cancel sends nothing.
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-cancel'));
    expect(postVizClear).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('drawer-vizgrid-hard-dialog')).toBeNull());

    // Confirm sends the acknowledged ids.
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
    await screen.findByTestId('drawer-vizgrid-hard-dialog');
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-confirm'));
    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(vi.mocked(postVizClear).mock.calls[0][2]).toEqual({
      hard: true,
      acknowledged: ['list-y', 'list-v'],
    });

    // A 409 re-shows the warning with the new names the refusal carries; nothing more is sent.
    vi.mocked(postVizClear).mockResolvedValue({
      body: null,
      code: 'overlap_changed',
      freed_bytes: 0,
      files_removed: 0,
      rows_cleared: 0,
      overlap: [{ list_id: 'list-v', name: 'Q3 sites v2' }, { list_id: 'list-w', name: 'Q3 sites v3' }],
      message: null,
    } as never);
    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
    await screen.findByTestId('drawer-vizgrid-hard-dialog');
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-hard-dialog-message').textContent).toBe(
        mapT('vizgridClear.hardWarn', { count: '2', names: "'Q3 sites v2', 'Q3 sites v3'" }),
      ),
    );
    expect(postVizClear).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('drawer-vizgrid-hard-dialog')).toBeTruthy();

    // A cancelled consent sends nothing and leaves no clear message: the message region must be absent.
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-cancel'));
    expect(screen.queryByTestId('drawer-vizgrid-clear-message')).toBeNull();
  });

  it('a click inside the Hard clear dialog never closes the drawer', async () => {
    // The single `MapClearDialog` renders inside `.drawer-overlay`, whose onClick closes the drawer. React
    // synthetic clicks bubble to it from the dialog unless the dialog's subtree stops propagation, so Cancel,
    // Confirm and even the dialog body must be shown to leave the drawer open. Every other test passes
    // `onClose={() => {}}`, so only a spy can catch this.
    const onClose = vi.fn();
    vi.mocked(getVizClearOverlap).mockResolvedValue({
      lists: [{ list_id: 'list-y', name: 'Q3 sites' }],
    } as never);
    renderDrawer(META_ON, 7, onClose);
    await screen.findByTestId('boundary-map');
    await waitFor(() => expect(getVizCells).toHaveBeenCalled());
    await openClearPanel();

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
    await screen.findByTestId('drawer-vizgrid-hard-dialog');

    // The dialog body.
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-message'));
    expect(onClose).not.toHaveBeenCalled();

    // Cancel.
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-cancel'));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('drawer-vizgrid-hard-dialog')).toBeNull());

    // Confirm.
    vi.mocked(postVizClear).mockResolvedValue(cleared() as never);
    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));
    await screen.findByTestId('drawer-vizgrid-hard-dialog');
    fireEvent.click(screen.getByTestId('drawer-vizgrid-hard-dialog-confirm'));
    await waitFor(() => expect(postVizClear).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a failed consent preview names the failed read and re-reads', async () => {
    // A failed overlap preview attempted nothing, so the "could not be confirmed / reloading the map" line would be
    // the wrong sentence; the right one names the failed Lists read, and the map still re-reads like every other
    // clear attempt.
    vi.mocked(getVizClearOverlap).mockRejectedValue(new Error('network'));
    await mountDrawer(META_ON);
    await openClearPanel();
    const readsBefore = vi.mocked(getVizCells).mock.calls.length;

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-clear-message').textContent).toBe(
        ` ${mapT('mapData.listsLoadError')}`,
      ),
    );
    expect(screen.queryByTestId('drawer-vizgrid-hard-dialog')).toBeNull();
    await waitFor(() => expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(readsBefore));
  });

  it('hard clear with no overlap uses the no-overlap sentence', async () => {
    vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [] } as never);
    await mountDrawer(META_ON);
    await openClearPanel();

    fireEvent.click(screen.getByTestId('drawer-vizgrid-clear-hard'));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-vizgrid-hard-dialog-message').textContent).toBe(
        mapT('vizgridClear.hardWarnNone'),
      ),
    );
  });
});
