// SPDX-License-Identifier: Apache-2.0

// The Cell-detail chip AS RENDERED, in real Chromium.
//
// What this file is for, and what it deliberately does not do: `useChipMode.browser.test.tsx` already judges
// whether the glyph/text MECHANISM works, measuring `.map-chip-text` rect width over synthetic chips. This file
// does NOT re-judge that mechanism, because a second oracle for one property is worse than a duplicate function:
// two oracles are each consulted alone and so never visibly disagree. What nothing else covers is whether THIS
// chip TAKES UP the shared mechanism.
//
// Why it cannot be answered in jsdom: the rule is `[data-chip-mode="glyph"] .map-chip-zone > button .map-chip-text`
// (MapView.css), a DIRECT-CHILD combinator applying `position:absolute; width:1px`. The property therefore
// depends on the chip's exact DOM depth and on real CSS; jsdom applies no CSS and returns zero rects. The chip is
// composed into `leading` inside a React Fragment, which contributes no DOM, so it should be a direct child; the
// measurement below settles that.
//
// Why the mode is set, not width-driven: mounting at 390 and asserting glyph-only, then mounting at 1440 and
// asserting text, does not work. The bottom-left zone measures 207.5px at both a 1440 and a 1920 container, with
// `data-chip-mode` reading `glyph` at both, so this harness never leaves glyph mode and the 390 assertion would
// pass in a fixture that cannot produce the other state. Glyph is chosen by whether zones wrap/overflow/collide,
// never by an absolute width. `useChipMode` puts the mode in an ATTRIBUTE on the token host and the CSS does the
// rest, so setting the attribute drives BOTH states in ONE mount, and the assertions below have a real failing
// case in each direction.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapView from './MapView';
import CellDetailChip from './CellDetailChip';
import i18n from '../lib/i18n';
import { CHIP_MODE_ATTR } from './mapChips/useChipMode';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import { resetCellDetailModeForTests } from '../lib/cellDetailMode';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    getExportPermission: vi.fn(async () => ({ export_permission: true })),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [], satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

const SETTLED = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null ? null : {
      handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
      reader: { snapshot: () => SETTLED }, snapshot: () => SETTLED,
    },
}));

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]],
};


const LOCATION = {
  location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null,
  centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {},
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null,
  is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
};

function completeDetail(id: number) {
  return {
    location_id: id, name: 'Parcel 42', total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete',
    loss_by_year_sbtn: { 2021: 1.25 }, loss_by_year_jrc: { 2021: 2.5 },
    drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null, jrc_alert_area_ha: null,
    window_start: null, window_end: null, dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (fn()) return true; await wait(interval); }
  return fn();
}

async function mountMapView(width = 1440): Promise<{ container: HTMLElement; cleanup: () => void }> {
  resetCellDetailModeForTests();
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = '1200px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);

  const reactRoot = createRoot(container);
  reactRoot.render(React.createElement(MapView, {
    listId: 'list-1', location: LOCATION, isOpen: true, onClose: () => {},
  } as never));

  const ok = await waitFor(() => !!container.querySelector('.map-chip-zone--bl .cell-detail-chip'));
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error(`MapView did not settle at ${width}px: no .cell-detail-chip in the BL zone`);
  }
  return { container, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

const chip = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('.map-chip-zone--bl .cell-detail-chip')!;
const neighbour = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('.map-chip-zone--bl .zarr-master-chip')!;
const textW = (b: HTMLElement) => b.querySelector<HTMLElement>('.map-chip-text')!.getBoundingClientRect().width;

/**
 * Drive the chip mode directly. The mode is an ATTRIBUTE on the token host and the CSS does the rest, so this is
 * the mechanism's own switch, not a simulation of it. Returns the host so a test can assert it was found.
 */
function setMode(container: HTMLElement, mode: 'text' | 'glyph'): HTMLElement {
  const host = container.querySelector<HTMLElement>(`[${CHIP_MODE_ATTR}]`);
  if (!host) throw new Error(`no [${CHIP_MODE_ATTR}] host in the mount — the mode mechanism did not run`);
  host.setAttribute(CHIP_MODE_ATTR, mode);
  return host;
}

const expectedMaxBareLabel = () =>
  i18n.t('chips.withDetail', {
    ns: 'map',
    name: i18n.t('chips.cellDetail', { ns: 'map' }),
    detail: i18n.t('chips.cellDetailMaxBare', { ns: 'map' }),
  });

describe('the Cell-detail chip as RENDERED', () => {
  it('★★ IT TAKES UP THE SHARED CHIP MODE IN BOTH DIRECTIONS, measured in ONE mount', async () => {
    const h = await mountMapView();
    try {
      const btn = chip(h.container);
      const r = btn.getBoundingClientRect();
      expect(r.width, 'the chip must have width').toBeGreaterThan(0);
      expect(r.height, 'the chip must have height').toBeGreaterThan(0);

      // TEXT MODE: the label is laid out on screen.
      setMode(h.container, 'text');
      const mineText = textW(btn);
      const theirsText = textW(neighbour(h.container));
      expect(mineText, 'in TEXT mode the cell-detail label must be laid out').toBeGreaterThan(20);
      // Positive control, from a REAL neighbouring chip in the SAME mount, never a constant.
      expect(theirsText, 'positive control: the analysis chip is laid out in TEXT mode too').toBeGreaterThan(20);

      // GLYPH MODE: the label leaves the layout, collapsing to the 1px a11y sliver.
      // The observable is 1px, not display:none; asserting 0 would fail on correct code.
      setMode(h.container, 'glyph');
      expect(textW(btn), 'in GLYPH mode the cell-detail label must collapse').toBeLessThanOrEqual(2);
      expect(textW(neighbour(h.container)), 'positive control: the analysis chip collapses too')
        .toBeLessThanOrEqual(2);

      // The two states must actually differ. Without this the pair above could both hold in a fixture
      // stuck in one mode.
      expect(mineText, 'text mode and glyph mode must be DIFFERENT states, or this test proves nothing')
        .toBeGreaterThan(textW(btn) + 10);
    } finally { h.cleanup(); }
  }, 40000);

  it('★ the accessible name SURVIVES glyph mode — that is the whole point of collapsing the text', async () => {
    const h = await mountMapView();
    try {
      const btn = chip(h.container);
      setMode(h.container, 'glyph');
      // The untouched default is MAX; in this fixture the achieved ratio is
      // not yet served, so the label is the BARE Max form (no empty operand: the chip
      // withholds the factor rather than printing a claim missing its number). The
      // property under test is that the accessible name SURVIVES glyph collapse.
      expect(btn.getAttribute('aria-label'), 'the localized name must survive glyph mode').toBe(expectedMaxBareLabel());
      expect(btn.querySelector('.map-chip-text')!.textContent).toBe(expectedMaxBareLabel());
      // The label reaches the user through the haloed hint (`useChipHint`), which in glyph mode opens
      // on hover/focus. There is no native `title` any more: a leftover one would draw a second box.
      expect(btn.hasAttribute('title')).toBe(false);
    } finally { h.cleanup(); }
  }, 40000);

  it('★ THE UPTAKE ASSERTION: the chip is a DIRECT CHILD of the chip zone, which is what the CSS requires', async () => {
    // A wrapper element between the zone and this button would silently restore full text in glyph mode and wrap
    // the block, and every other test would stay green, because none of them measure this chip's depth. Named so
    // the failure says WHAT the parent became rather than leaving a mystified width assertion.
    const h = await mountMapView();
    try {
      const parent = chip(h.container).parentElement!;
      expect(
        parent.classList.contains('map-chip-zone'),
        `the chip's parent must BE the chip zone (the CSS uses ">"); it was <${parent.tagName.toLowerCase()} class="${parent.className}">`,
      ).toBe(true);
    } finally { h.cleanup(); }
  }, 40000);

  it('the chip is REACHABLE — a real hit-tested coordinate click toggles it', async () => {
    // Presence is not reachability: an occluding lane or a zero-area hit box leaves a chip visible and dead.
    // elementFromPoint answers what a finger would actually hit.
    // The untouched default is MAX: on first open with no interaction the chip reads Max and is pressed; one real
    // click engages AUTO.
    const h = await mountMapView();
    try {
      const btn = chip(h.container);
      expect(btn.getAttribute('aria-pressed'), 'MAX is the untouched default (inc15j AC-4)').toBe('true');

      const r = btn.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      expect(hit, `nothing was hit at the chip's centre (${Math.round(x)}, ${Math.round(y)})`).not.toBeNull();
      expect(
        hit === btn || btn.contains(hit!),
        `the chip's centre must hit the chip; it hit <${hit!.tagName.toLowerCase()} class="${(hit as HTMLElement).className}">`,
      ).toBe(true);

      hit!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      await waitFor(() => chip(h.container).getAttribute('aria-pressed') === 'false', 5000);
      expect(chip(h.container).getAttribute('aria-pressed'), 'one real click must engage AUTO').toBe('false');
    } finally { h.cleanup(); }
  }, 40000);
});

// The forced note's ground is readable over a saturated cell.
//
// The note sits over the map's own cells, so its contrast depends on the cells UNDER it, not on a page background.
// The measurement therefore composites the note's own (translucent) ground over each cell colour and computes WCAG
// contrast against that, at both widths, over red and green.

/** WCAG relative luminance of an sRGB triple (0..255). */
function relLum(rgb: number[]): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

/** A CSS colour string as [r, g, b, a]. */
function parseColor(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`not an rgb colour: ${css}`);
  const parts = m[1].split(',').map((p) => Number(p.trim()));
  return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
}

/** Composite a possibly translucent foreground over an opaque background. */
function over(fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

/** WCAG contrast ratio between two opaque colours. */
function contrastRatio(a: number[], b: number[]): number {
  const la = relLum(a);
  const lb = relLum(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

async function mountForcedChip(under: string, width: number): Promise<{ container: HTMLElement; cleanup: () => void }> {
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = '240px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  container.style.background = under; // the saturated cell colour the note sits over
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  // The props are TYPED against the component's own interface (`ComponentProps`), so a renamed or
  // misspelled prop is a COMPILE error rather than a note that silently never renders and fails as "did not render".
  const props: React.ComponentProps<typeof CellDetailChip> = {
    mode: 'max', onChange: () => {}, ratio: 8, merged: true, forcedReason: 'sub_pixel',
  };
  reactRoot.render(React.createElement(CellDetailChip, props));
  // The note is a popup, so it must be opened before it is measured. The reason renders on hover, keyboard focus
  // or tap of the warning triangle. A measurement of the CLOSED state would read a `hidden` element, whose rect is
  // zero on every side, and the insets below would then fail for a reason that has nothing to do with contrast. So
  // this helper opens it by FOCUS (the path a keyboard user takes) and waits for the browser to actually lay it out.
  const opened = await waitFor(() => {
    const warning = container.querySelector<HTMLButtonElement>('[data-cell-detail-warning]');
    if (!warning) return false;
    warning.focus();
    const note = container.querySelector<HTMLElement>('.cell-detail-forced-reason');
    return note != null && !note.hidden && note.getBoundingClientRect().width > 0;
  });
  if (!opened) {
    reactRoot.unmount();
    container.remove();
    throw new Error('the forced note did not open (the warning triangle is missing, or focus did not show the popup)');
  }
  return { container, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

describe('the forced note has a readable ground', () => {
  it('the OPEN POPUP has contrast >= 4.5:1 over red and green, ground alpha >= 0.85, and a >= 2 px inset, at 1280 and 390 px', async () => {
    for (const width of [1280, 390]) {
      for (const under of ['rgb(255, 0, 0)', 'rgb(0, 255, 0)']) {
        const h = await mountForcedChip(under, width);
        try {
          const note = h.container.querySelector<HTMLElement>('.cell-detail-forced-reason')!;
          const cs = getComputedStyle(note);
          const ground = parseColor(cs.backgroundColor);
          const text = parseColor(cs.color);
          const cell = parseColor(under);
          // The ratio is computed against the COMPOSITED colour: the ground is translucent, so
          // its own opaque colour is not what the reader sees over a cell.
          const composited = over(ground, [cell[0], cell[1], cell[2]]);
          expect(ground[3], `ground alpha at ${width}px over ${under}`).toBeGreaterThanOrEqual(0.85);
          expect(
            contrastRatio([text[0], text[1], text[2]], composited),
            `WCAG contrast at ${width}px over ${under}`,
          ).toBeGreaterThanOrEqual(4.5);

          // The text box to the ground's edge, on every side.
          const rect = note.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(note);
          const tr = range.getBoundingClientRect();
          expect(tr.left - rect.left, `left inset at ${width}px`).toBeGreaterThanOrEqual(2);
          expect(rect.right - tr.right, `right inset at ${width}px`).toBeGreaterThanOrEqual(2);
          expect(tr.top - rect.top, `top inset at ${width}px`).toBeGreaterThanOrEqual(2);
          expect(rect.bottom - tr.bottom, `bottom inset at ${width}px`).toBeGreaterThanOrEqual(2);
        } finally {
          h.cleanup();
        }
      }
    }
  }, 60000);
});
