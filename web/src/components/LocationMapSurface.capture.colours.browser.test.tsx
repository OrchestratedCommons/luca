// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import { captureMapPanel, DEFAULT_STRIP_SET, CHIP_ZONE_SELECTOR, SHEET_HOST_SELECTOR } from '../lib/pdfCapture';
import { assertCaptureContract } from '../lib/captureContract';
import { sourceRgbForValue, parseHexColor } from '../lib/compositeGrid';
import { buildLayerRegistry, LAYER_HUE } from '../lib/layerRegistry';
import { getLayerColors, setLayerColor, setStrokeStyle } from '../lib/prefs';
import { DEFAULT_STROKE_STYLE } from '../lib/mapStrokeStyles';
import { stateOverride, exactRgbCount, dominantMatchingRgbInMap, firstMatchingRgbInCanvasOnly, pixelsEqual, clickAndCapture, mountDrawer } from './LocationMapSurface.capture.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

// Drawer network seam (same shape as the existing browser lane; the tile/config path is not under
// test). `getExportPermission` returns the real shape the button reads (`permitted`), so the click
// can reach capture.
vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getExportPermission: vi.fn(async () => ({
      permitted: true, reason: null, list_status: 'INCOMPLETE', computed: 37, total: 100, counts_trustworthy: true,
    })),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    updateLocation: vi.fn(async (_id: unknown, _loc: unknown, body: Record<string, unknown>) => body),
    downloadPdfReport: vi.fn(() => Promise.resolve()),
    exportErrorMessage: vi.fn(() => 'export error'),
    getCaptureReadinessConfig: vi.fn(async () => null),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

// Module spy: the drawer threads no `capture` prop, so the only way to observe the node handed to
// the capture path at capture time is to spy the module export. The default parameter in
// PdfReportButton.tsx resolves this binding, so the real drawer's real button invokes the spy.
// The spy delegates to the real implementation, so the one-wrapper, image and colour checks share
// one mount and one click.
vi.mock('../lib/pdfCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pdfCapture')>();
  return {
    ...actual,
    captureReportPanels: vi.fn(
      async (node: HTMLElement | null, opts: { readLegend?: () => unknown } = {}) =>
        actual.captureReportPanels(node, opts as never),
    ),
  };
});

// The readiness gate needs to settle READY for the button click to reach capture. The real
// epoch's TileLayer fires tile events in real Chromium against the network, so a controlled
// settled epoch drives the gate deterministically. The captured DOM/image content is unaffected
// by this mock.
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

// pdfReport is spied, not replaced, so the real compose runs after capture; the capture itself
// (html2canvas on the real node) is the thing under test.
vi.mock('../lib/pdfReport', { spy: true });

// One wrapper, shared path at capture time, contract, image and colour equality.

describe('ONE wrapper; shared path at capture time; contract holds; image unchanged; boundary+zarr colours exactly match in-app', () => {
  it('the node handed to the capture path AT CAPTURE TIME is the drawer .map-container', async () => {
    const h = await mountDrawer();
    try {
      const { arg0 } = await clickAndCapture(h.container);
      expect(arg0, 'AC-1: capture must receive a non-null node (geometry present)').not.toBeNull();
      expect(arg0, 'AC-1: the capture node === the drawer .map-container (node identity)').toBe(h.container.querySelector('.map-container'));
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('the capture contract holds on the live drawer node (all six clauses)', async () => {
    const h = await mountDrawer();
    try {
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      const failing = report.clauses.filter((c) => !c.ok);
      expect(failing, `AC-3: no clause may fail — got ${JSON.stringify(failing)}`).toEqual([]);
      expect(report.ok, 'AC-3: report.ok must be true').toBe(true);
      // Every clause is present and asserted per limb.
      const clauses = report.clauses.map((c) => c.clause);
      expect(clauses).toContain('C1');
      expect(clauses).toContain('C2');
      expect(clauses).toContain('C3');
      expect(clauses).toContain('C4');
      expect(clauses).toContain('C5');
      expect(clauses).toContain('C6');
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('the produced image is unchanged by the wrap (real capture pair property)', async () => {
    const h = await mountDrawer();
    try {
      const { result } = await clickAndCapture(h.container);
      expect(result, 'AC-5: capture must return a pair').not.toBeNull();
      expect(firstMatchingRgbInCanvasOnly(result!.right, (r, g, b) => r > 200 && g < 100 && b < 100),
        'AC-5: RIGHT carries the composite colour').not.toBeNull();
      expect(firstMatchingRgbInCanvasOnly(result!.left, (r, g, b) => r > 200 && g < 100 && b < 100),
        'AC-5: LEFT carries NO composite colour').toBeNull();
      expect(pixelsEqual(result!.left, result!.right), 'AC-5: the pair must DIFFER').toBe(false);
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('captured boundary and zarr colours EXACTLY equal the live in-app render (shared-source anchored)', async () => {
    const h = await mountDrawer();
    try {
      // Live in-app colours, measured at runtime: what the user sees.
      const liveBoundary = dominantMatchingRgbInMap(h.container, (r, g, b) => r < 200 && g > 150 && b < 120);
      const liveZarr = dominantMatchingRgbInMap(h.container, (r, g, b) => r > 200 && g < 100 && b < 100);
      expect(liveBoundary, 'AC-9b: the live boundary colour must be measurable').not.toBeNull();
      expect(liveZarr, 'AC-9b: the live zarr colour must be measurable').not.toBeNull();

      // Anchor to the shared source (the MapLayers.tsx derivation: getLayerColors().parcels ?? registry
      // hue; the zarr fill is the served layer's hue through the same `positiveColor` the compositor
      // uses).
      const layerColor = getLayerColors();
      const parcelsHue = buildLayerRegistry('post2020_w2_validated').find((l) => l.id === 'parcels')!.hue;
      expect(liveBoundary!, 'AC-9b: live boundary must equal the shared registry parcels hue').toEqual(parseHexColor(layerColor.parcels ?? parcelsHue));
      expect(liveZarr!, 'AC-9b: live zarr must equal the shared compositor').toEqual(sourceRgbForValue(layerColor['pixel-jrc'] ?? LAYER_HUE.jrc, 1, false));

      // Capture through the real path (the spy delegates).
      const { result } = await clickAndCapture(h.container);
      expect(result, 'AC-9b: capture must return a pair').not.toBeNull();

      // The captured right panel carries exactly the colours the user saw live.
      expect(exactRgbCount(result!.right, liveBoundary!), `AC-9b: captured boundary rgb ${liveBoundary} must be present in the RIGHT panel`).toBeGreaterThan(0);
      expect(exactRgbCount(result!.right, liveZarr!), `AC-9b: captured zarr rgb ${liveZarr} must be present in the RIGHT panel`).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  }, 60000);

  // The PDF must carry the polygon boundary and zarr layer colour palette exactly as the user sees
  // them in the in-app maps. That now includes a free colour and a user-chosen width. Both are set
  // through the same prefs the Style controls write. Width 1 is the residual a flat-width boundary
  // would never measure.
  it('a FREE boundary colour at a chosen width reaches the PDF capture wherever the user sees it live', async () => {
    const FREE = '#1e90ff'; // a free colour, far from the red zarr fixture predicate
    const target = parseHexColor(FREE);
    const liveCount = (container: HTMLElement): number =>
      Array.from(container.querySelectorAll('.map-container canvas')).reduce((n, c) => n + exactRgbCount(c as HTMLCanvasElement, target), 0);
    const counts: Record<number, { live: number; captured: number }> = {};
    try {
      for (const width of [3, 1]) {
        localStorage.clear();
        setLayerColor('parcels', FREE);
        setStrokeStyle({ ...DEFAULT_STROKE_STYLE, boundaryWidth: width });
        const h = await mountDrawer();
        try {
          const live = liveCount(h.container);
          const { result } = await clickAndCapture(h.container);
          expect(result, `AC-9c width ${width}: capture must return a pair`).not.toBeNull();
          counts[width] = { live, captured: exactRgbCount(result!.right, target) };
        } finally {
          h.cleanup();
        }
      }
    } finally {
      localStorage.clear();
    }
    expect(counts[3].live, `AC-9c: positive control, the free colour is drawn live at width 3 (${JSON.stringify(counts)})`).toBeGreaterThan(0);
    expect(counts[3].captured, `AC-9c: the free colour is in the captured panel at width 3 (${JSON.stringify(counts)})`).toBeGreaterThan(0);
    // Consistency: whatever the user sees live at width 1 is in the PDF too.
    if (counts[1].live > 0) {
      expect(counts[1].captured, `AC-9c: width 1 is drawn live, so it must be in the PDF (${JSON.stringify(counts)})`).toBeGreaterThan(0);
    }
    // The chosen width reaches the PDF: a wider boundary captures more boundary pixels.
    expect(counts[3].captured, `AC-9c: width 3 must capture more boundary pixels than width 1 (${JSON.stringify(counts)})`).toBeGreaterThan(counts[1].captured);
  }, 150000);
});

/** The exact rgb a live element paints as its background (the pressed chip's fill). */
function backgroundRgb(el: Element): [number, number, number] {
  const m = getComputedStyle(el).backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) throw new Error(`no rgb background on ${el.className}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

describe('the export keeps its legend and never paints a chip', () => {
  it('on the live drawer: no .map-key renders, the chip block does, the contract holds with the key limb skipped, and the export carries the layer legend', async () => {
    const h = await mountDrawer();
    try {
      expect(h.container.querySelector('.map-key'), 'the drawer renders no floating Map key').toBeNull();
      expect(h.root.querySelector('.map-chip-zone'), 'the chip block renders under the capture root').not.toBeNull();
      const report = assertCaptureContract(h.root, h.scope, { compositePayload: true });
      expect(report.clauses.filter((c) => !c.ok), JSON.stringify(report.clauses.filter((c) => !c.ok))).toEqual([]);
      expect(report.clauses.some((c) => c.clause === 'C2' && c.limb === 'skipped'), 'the key limb is skipped, never a silent ok').toBe(true);
      // The legend is buildLegendSnapshot over the state MapLayers publishes, read at capture time — not a key element.
      const { result } = await clickAndCapture(h.container);
      expect(result, 'capture must return a pair').not.toBeNull();
      expect(result!.legend, 'the export must carry a legend with no key element in the DOM').not.toBeNull();
      expect(result!.legend!.rows.length, `the legend must list the visible data layers: ${JSON.stringify(result!.legend)}`).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('the chips never paint into the raster (GREEN), and do when their selectors leave the strip set (RED — the witness can fire)', async () => {
    const h = await mountDrawer();
    try {
      const chip = h.root.querySelector('.map-chip-zone .zarr-master-chip');
      expect(chip, 'positive control: the pressed Analysis layers chip is under the capture root').not.toBeNull();
      expect(chip!.getAttribute('aria-pressed')).toBe('true');
      const fill = backgroundRgb(chip!);
      const withoutChips = DEFAULT_STRIP_SET.filter((e) => e.selector !== CHIP_ZONE_SELECTOR && e.selector !== SHEET_HOST_SELECTOR);
      expect(withoutChips.length, 'the call-local set must actually drop the two entries').toBe(DEFAULT_STRIP_SET.length - 2);
      const shipped = await captureMapPanel(h.root, { hideZarr: false });
      const leaky = await captureMapPanel(h.root, { hideZarr: false, stripSet: withoutChips });
      expect(shipped && leaky, 'both captures must succeed').toBeTruthy();
      expect(exactRgbCount(leaky!.canvas, fill), `RED: chips left out of the strip set paint their fill ${fill}`).toBeGreaterThan(0);
      expect(exactRgbCount(shipped!.canvas, fill), `GREEN: the shipped strip set leaves no chip fill ${fill} in the raster`).toBe(0);
    } finally {
      h.cleanup();
    }
  }, 60000);
});
