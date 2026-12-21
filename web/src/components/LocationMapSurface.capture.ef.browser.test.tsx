// SPDX-License-Identifier: Apache-2.0
//
// Produced image: an integrated export of an EF location drives the live sidebar map through each group in
// turn. The EF RIGHT panel holds the EF year palette and no JRC/SBTN hue; the Post RIGHT panel holds no EF colour;
// afterwards the sidebar shows the group it showed before. Same harness as LocationMapSurface.capture.colours.browser.test.tsx.

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MetaValueProvider } from '../lib/meta';
import { setEfLookback } from '../lib/lossConfig';
import { EF_PALETTE } from '../lib/efPalette';
import { LAYER_HUE } from '../lib/layerRegistry';
import { parseHexColor } from '../lib/compositeGrid';
import { setLayerColor, setShowDensity } from '../lib/prefs';
import LocationDetailDrawer from './LocationDetailDrawer';
import { getLocationDetail, getEfLocationYears } from '../api/endpoints';
import { composePdfReport } from '../lib/pdfReport';
import type { AppMeta } from '../types/results';
import {
  completeDetail, exactRgbCount, firstMatchingRgbInCanvasOnly, mountDrawerRoot, waitFor,
} from './LocationMapSurface.capture.browser.testSupport';

// The staged viz state follows the group the drawer asks for: Post = the jrc fixture, EF = an eftcl chunk whose cells carry
// two loss years. A switch reads `pending` for a moment first, as a real server's answer arrives on a later task.
vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  const React_ = await import('react');
  const support = await import('./LocationMapSurface.capture.browser.testSupport');
  const { decodeChunk } = await import('../lib/vizgridWire');
  const { syntheticLayer } = await import('../test/vizgridCellsFixture');
  const efState = () => {
    const base = support.vizState();
    const chunk = support.zarrChunk();
    const decoded = decodeChunk(chunk);
    const yearCodes = new Uint8Array(chunk.h * chunk.w).map((_, i) => (i % 2 === 0 ? 5 : 20));
    const efDecoded = { ...decoded, yearCodes };
    return {
      ...base,
      response: { state: 'served', served_factor: support.F_ZARR, layers: [syntheticLayer({ id: 'eftcl', chunks: [chunk] })] },
      chunks: { eftcl: [efDecoded] },
      readiness: {
        ...base.readiness!,
        layers: [syntheticLayer({ id: 'eftcl', chunks: [] })],
        chunks: { eftcl: [efDecoded] },
      },
    } as never;
  };
  return {
    ...actual,
    useVizgridMap: (input: { efLookback?: unknown }) => {
      void actual;
      const ef = input.efLookback != null;
      const [seen, setSeen] = React_.useState(ef);
      const [settling, setSettling] = React_.useState(false);
      React_.useEffect(() => {
        if (seen === ef) return;
        setSeen(ef);
        setSettling(true);
        const timer = setTimeout(() => setSettling(false), 200);
        return () => clearTimeout(timer);
      }, [ef, seen]);
      const state = ef ? efState() : support.vizState();
      if (seen !== ef || settling) {
        return { ...state, readiness: { ...state.readiness, outcome: 'pending' } } as never;
      }
      return state;
    },
  };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getEfLocationYears: vi.fn(),
    getExportPermission: vi.fn(async () => ({
      permitted: true, reason: null, list_status: 'COMPLETE', computed: 1, total: 1, counts_trustworthy: true,
    })),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    updateLocation: vi.fn(),
    downloadPdfReport: vi.fn(() => Promise.resolve()),
    exportErrorMessage: vi.fn(() => 'export error'),
    getCaptureReadinessConfig: vi.fn(async () => null),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } })),
  };
});
const SETTLED_SNAPSHOT = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null
      ? null
      : {
          handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
          reader: { snapshot: () => SETTLED_SNAPSHOT },
          snapshot: () => SETTLED_SNAPSHOT,
        },
}));
// Compose is mocked so the click flow completes fast; the REAL capture (html2canvas on the live node) is under test.
vi.mock('../lib/pdfReport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfReport')>();
  return { ...actual, composePdfReport: vi.fn(() => new Blob(['pdf'], { type: 'application/pdf' })) };
});

const META: AppMeta = {
  loss_years: [2018], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {}, viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
  ef_lookback: { years: [2001, 2005, 2020, 2025], window_years: 25, palette_anchor: 'absolute' },
};
const efPaletteHexes = Object.values(EF_PALETTE).map((h) => parseHexColor(h));
const paletteColoursIn = (c: HTMLCanvasElement) => efPaletteHexes.filter((rgb) => exactRgbCount(c, rgb) > 0).length;

describe('an integrated export of an EF location', () => {
  it('yields an EF pair with the EF palette (no JRC/SBTN hue) and a Post pair with none, and the sidebar returns to Post', async () => {
    localStorage.clear();
    setLayerColor('pixel-jrc', '#ff0000');
    setShowDensity(false);
    setEfLookback(META.ef_lookback);
    vi.mocked(composePdfReport).mockClear();
    vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
    vi.mocked(getEfLocationYears).mockResolvedValue([{ year: 2025, row: { location_id: 42, status: 'ok' } }] as never);
    const h = mountDrawerRoot();
    h.reactRoot.render(
      <I18nextProvider i18n={i18n}>
        <MetaValueProvider value={META}>
          <LocationDetailDrawer listId="list-1" locationId={42} isOpen onClose={() => {}} analyses={['post2020', 'alerts', 'ef']} />
        </MetaValueProvider>
      </I18nextProvider>,
    );
    try {
      const livePost = () => {
        const c = h.container.querySelector('.leaflet-luc-composite-grid-pane canvas') as HTMLCanvasElement | null;
        return !!c && firstMatchingRgbInCanvasOnly(c, (r, g, b) => r > 200 && g < 100 && b < 100) != null;
      };
      expect(await waitFor(livePost), 'positive control: the Post map paints its fill live').toBe(true);
      const trigger = () => h.container.querySelector('[data-testid="pdf-report-button"]') as HTMLButtonElement | null;
      expect(await waitFor(() => trigger()?.getAttribute('aria-haspopup') === 'menu' && !trigger()!.disabled)).toBe(true);
      trigger()!.click();
      (document.querySelector('[data-testid="pdf-report-choice-integrated"]') as HTMLButtonElement).click();
      expect(await waitFor(() => vi.mocked(composePdfReport).mock.calls.length > 0, 45000, 200), 'the integrated report composed').toBe(true);

      const [panels, meta] = vi.mocked(composePdfReport).mock.calls[0] as unknown as [
        { canvas: HTMLCanvasElement }[],
        { reportGroups: string[]; efMapPair: { panels: { canvas: HTMLCanvasElement }[] } },
      ];
      expect(meta.reportGroups).toEqual(['post2020_alerts', 'ef']);
      const postRight = panels[1].canvas;
      const efRight = meta.efMapPair.panels[1].canvas;
      expect(paletteColoursIn(efRight), 'the EF RIGHT panel holds >= 2 EF palette colours').toBeGreaterThanOrEqual(2);
      expect(exactRgbCount(efRight, parseHexColor(LAYER_HUE.jrc)), 'no JRC hue in the EF panel').toBe(0);
      expect(exactRgbCount(efRight, parseHexColor(LAYER_HUE.sbtn)), 'no SBTN hue in the EF panel').toBe(0);
      expect(paletteColoursIn(postRight), 'the Post RIGHT panel holds no EF colour').toBe(0);
      expect(firstMatchingRgbInCanvasOnly(postRight, (r, g, b) => r > 200 && g < 100 && b < 100), 'the Post panel carries its own fill').not.toBeNull();

      // After the export the sidebar shows the group it showed before.
      expect(await waitFor(livePost), 'the sidebar is back on the Post map').toBe(true);
      const live = h.container.querySelector('.leaflet-luc-composite-grid-pane canvas') as HTMLCanvasElement;
      expect(paletteColoursIn(live), 'no EF colour in the restored sidebar map').toBe(0);
    } finally {
      h.cleanup();
      setEfLookback(null);
      localStorage.clear();
    }
  }, 90000);
});
