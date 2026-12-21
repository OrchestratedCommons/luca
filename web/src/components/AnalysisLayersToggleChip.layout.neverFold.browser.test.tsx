// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { page } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import { NEVER_FOLD } from './mapChips/foldPolicy.testSupport';
import { stateOverride, waitFor, clickAt, mountMapView, zoomChip, assertDeclaredLaneGaps } from './AnalysisLayersToggleChip.layout.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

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
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    })),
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

// Desktop-width limb. The wrapped width alone (viewport 414 -> .map-content capped at 90vw
// ~372px -> 2-row chip row) would leave the lowest lane's clearance rule unasserted at an
// unwrapped/desktop width. This describe sets the viewport (not the container, which is inert:
// .map-content resolves max-width:90vw against the viewport) to >= 1280, asserts the row is
// actually unwrapped (distinct child-top count == 1; a desktop test that silently still wraps
// proves nothing), then asserts all four declared lanes clear. Measured at viewport 1280 with the
// earlier five-lane layout: 63.6 / 111.6 / 159.6 / 207.6 / 255.6, all clear. A failure here is a
// real layout defect.
describe('desktop-width: every declared lane >= one stack gap clear at an UNWRAPPED width', () => {
  it('at a >=1280 viewport the chip row is unwrapped and every declared BL lane is >= one stack gap clear of the open panel', async () => {
    // Set the viewport (the container argument is inert for .map-content's 90vw cap). The prior
    // viewport is captured so the finally can restore it: this is the only viewport call in the
    // suite, and leaving it unrestored would make any later describe silently inherit 1280x900
    // instead of the lane's 414 default.
    // Everything that can throw is inside the try (page.viewport() and mountMapView() included), and
    // the restore has a finally of its own so a cleanup throw cannot jump over it.
    const priorViewport = { width: window.innerWidth, height: window.innerHeight };
    let h: Awaited<ReturnType<typeof mountMapView>> | null = null;
    try {
      await page.viewport(1280, 900);
      h = await mountMapView(1200);
      const mounted = h;
      const chip = zoomChip(mounted.container);
      clickAt(chip);
      const opened = await waitFor(() => !!mounted.container.querySelector('.map-live-zoom-panel'));
      expect(opened, 'the panel must open to assert the desktop lane geometry').toBe(true);

      // First assert the row is actually unwrapped (distinct child-top count == 1).
      const zone = mounted.container.querySelector<HTMLElement>('.map-chip-zone--bl');
      expect(zone, 'the BL chip zone must be present at the desktop viewport').not.toBeNull();
      const childTops = new Set(Array.from(zone!.querySelectorAll('button')).map((b) => Math.round(b.getBoundingClientRect().top)));
      expect(childTops.size,
        `AC-B11 desktop positive control: the chip row must be UNWRAPPED at the desktop viewport (distinct child-top rows = ${childTops.size}, expected 1)`)
        .toBe(1);

      const mc = mounted.container.querySelector<HTMLElement>('.map-content');
      expect(mc, 'the .map-content ancestor must be present at the desktop viewport').not.toBeNull();
      const panelRect = mounted.container.querySelector<HTMLElement>('.map-live-zoom-panel')!.getBoundingClientRect();

      // All declared lanes asserted >= one stack gap via the shared predicate.
      const smallest = assertDeclaredLaneGaps(mc!, panelRect, 'unwrapped');
      console.log(`[F4b AC-B11] desktop: smallest declared-slot gap ${smallest.toFixed(1)}px (>= the stack gap required)`);
      expect(smallest, 'AC-B11 desktop: the smallest declared-lane gap must be >= the 8px stack gap').toBeGreaterThanOrEqual(7.5);
    } finally {
      try {
        h?.cleanup();
      } finally {
        // The restore has a finally of its own: a cleanup throw must not jump over it.
        await page.viewport(priorViewport.width, priorViewport.height);
      }
    }
  }, 40000);
});

// NEVER_FOLD elements survive every crowding width.
//
// This is the only enforcement of the fold policy: foldPolicy.testSupport.ts is data not consumed by
// rendering, so asserting on the declaration would check the declaration and not the DOM. The
// sweep below asks the DOM.
//
// The widths come from existing browser tests: 1200 and 420 are this file's own wrapping loop;
// 340 is the attribution zone's forced-wrap width. 420 and 340 sit below the codebase's
// `@media (max-width: 480px)` breakpoint, which already exists in both MapView.css and
// MapLayers.css, the block a future crowding fix would land in.
describe('every NEVER_FOLD element survives every crowding width', () => {
  const CROWDING_WIDTHS = [1200, 420, 340];
  // Three populations, named, because collapsing them hides defects:
  //   ALWAYS       - must be present at every width; absent is a failure.
  //   CONDITIONAL  - present only in a data state this fixture does not create; absent is a
  //                  reported fact, never a pass, and it is swept wherever it is mounted.
  //   UNGROUNDED   - no selector at all; named in the denominator, swept by nothing.
  //
  // The negative controls call the same oracle (`notFoldedVerdict`) as the sweep. If they
  // re-derived their own inline verdict they would prove only that a copy of the predicate is
  // width-sensitive; weakening the real sweep (dropping the `closest('.sheet-host')` limb, say)
  // would leave them green while the sweep goes blind.
  const notFoldedVerdict = (root: HTMLElement, selector: string): { ok: boolean; why: string } => {
    const el = root.querySelector<HTMLElement>(selector);
    if (el === null) return { ok: false, why: 'ABSENT' };
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return { ok: false, why: `DEGENERATE ${r.width}x${r.height}` };
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return { ok: false, why: 'display:none' };
    if (cs.visibility === 'hidden') return { ok: false, why: 'visibility:hidden' };
    if (el.closest('.sheet-host') !== null) return { ok: false, why: 'INSIDE A SHEET' };
    return { ok: true, why: 'present, non-degenerate, visible, outside every sheet' };
  };

  const ALWAYS = NEVER_FOLD.filter((e) => e.selector !== null && e.presence === 'always');
  const CONDITIONAL = NEVER_FOLD.filter((e) => e.selector !== null && e.presence === 'state-conditional');
  const UNGROUNDED = NEVER_FOLD.filter((e) => e.selector === null);

  it('DENOMINATOR + POSITIVE CONTROL: every swept NEVER_FOLD selector matches a real element at 1200px', async () => {
    const priorViewport = { width: window.innerWidth, height: window.innerHeight };
    let h: Awaited<ReturnType<typeof mountMapView>> | null = null;
    try {
      await page.viewport(1200, 900);
      h = await mountMapView(1200);
      const mounted = h;
      await waitFor(() => !!mounted.container.querySelector('.map-chip-zone--bl'));
      // The control that makes every green below mean something: a selector that matches nothing
      // sweeps clean at every width, which would report the strongest protection for an element with
      // none.
      const missingAlways = ALWAYS.filter((e) => !mounted.container.querySelector(e.selector!)).map((e) => e.what);
      const absentConditional = CONDITIONAL.filter((e) => !mounted.container.querySelector(e.selector!)).map((e) => e.what);
      // eslint-disable-next-line no-console
      console.log(`[F6 AC-F6.3] NEVER_FOLD DENOMINATOR at 1200px — ${NEVER_FOLD.length} declared = ` +
        `${ALWAYS.length} always / ${CONDITIONAL.length} state-conditional / ${UNGROUNDED.length} ungrounded. ` +
        `ABSENT-BY-STATE (reported, NOT asserted): ${JSON.stringify(absentConditional)}. ` +
        `UNGROUNDED (swept by nothing): ${JSON.stringify(UNGROUNDED.map((e) => e.what))}`);
      // An 'always' element that does not match is either folded or its selector is wrong, and both
      // are defects this check must catch. It is the only limb that may demand presence.
      expect(missingAlways,
        'every ALWAYS NEVER_FOLD selector must match a real element — an unmatched selector is a check that cannot fail')
        .toEqual([]);
      expect(ALWAYS.length, 'at least one ALWAYS row must exist, else the sweep demands nothing of anything')
        .toBeGreaterThan(0);
    } finally {
      try { h?.cleanup(); } finally { await page.viewport(priorViewport.width, priorViewport.height); }
    }
  }, 40000);

  for (const width of CROWDING_WIDTHS) {
    it(`at ${width}px every NEVER_FOLD element is present, non-degenerate, visible and NOT inside a sheet`, async () => {
      const priorViewport = { width: window.innerWidth, height: window.innerHeight };
      let h: Awaited<ReturnType<typeof mountMapView>> | null = null;
      try {
        await page.viewport(width, 900);
        h = await mountMapView(width);
        const mounted = h;
        await waitFor(() => !!mounted.container.querySelector('.map-chip-zone--bl'));
        for (const entry of [...ALWAYS, ...CONDITIONAL]) {
          const el = mounted.container.querySelector<HTMLElement>(entry.selector!);
          if (el === null) {
            // Absent is not satisfied. An ALWAYS element that is missing fails here; a state-conditional one
            // is reported and skipped, because this fixture never creates the state that mounts it and
            // demanding it would go red on correct code.
            expect(entry.presence,
              `${entry.what} is declared ALWAYS but is ABSENT at ${width}px (${entry.reason})`).toBe('state-conditional');
            // eslint-disable-next-line no-console
            console.log(`[F6 AC-F6.3] ${width}px: ${entry.what} ABSENT BY STATE — reported, not asserted`);
            continue;
          }
          // The same oracle the negative controls exercise: non-degenerate, visible, and not inside a
          // sheet, because an element can be perfectly visible and still folded away by being moved into
          // one.
          const v = notFoldedVerdict(mounted.container, entry.selector!);
          expect(v.ok,
            `${entry.what} must be UNFOLDED at ${width}px but was ${v.why} (${entry.reason})`).toBe(true);
        }
      } finally {
        try { h?.cleanup(); } finally { await page.viewport(priorViewport.width, priorViewport.height); }
      }
    }, 40000);
  }

  // The two negative controls. The asymmetry is the assertion: passing at 1200 and failing narrow
  // is what proves the sweep is width-sensitive rather than catching the regression by accident. A
  // control that merely went red somewhere would not distinguish this check from an unconditional
  // one.
  const TOGGLE = NEVER_FOLD.find((e) => e.what === 'analysis-layers toggle chip')!.selector!;

  it('display:none below 480px: GREEN at 1200, RED at 420 AND 340 — width-conditional, both ends asserted', async () => {
    const priorViewport = { width: window.innerWidth, height: window.innerHeight };
    const style = document.createElement('style');
    style.textContent = `@media (max-width: 480px) { ${TOGGLE} { display: none } }`;
    document.head.appendChild(style);
    const verdicts: Record<number, boolean> = {};
    try {
      for (const width of CROWDING_WIDTHS) {
        let h: Awaited<ReturnType<typeof mountMapView>> | null = null;
        try {
          await page.viewport(width, 900);
          h = await mountMapView(width);
          const mounted = h;
          await waitFor(() => !!mounted.container.querySelector('.map-chip-zone--bl'));
          verdicts[width] = notFoldedVerdict(mounted.container, TOGGLE).ok;
        } finally {
          try { h?.cleanup(); } finally { /* viewport restored after the loop */ }
        }
      }
    } finally {
      style.remove();
      await page.viewport(priorViewport.width, priorViewport.height);
    }
    // eslint-disable-next-line no-console
    console.log('[F6 NC-1] width -> sweep passes:', verdicts);
    expect(verdicts[1200], 'NC-1 must be GREEN at 1200 — otherwise the sweep is not width-sensitive').toBe(true);
    expect(verdicts[420], 'NC-1 must be RED at 420').toBe(false);
    expect(verdicts[340], 'NC-1 must be RED at 340').toBe(false);
  }, 90000);

  it('width-conditional relocation into a sheet: GREEN at 1200, RED at 420 AND 340 — visible, and still folded', async () => {
    // NC-2 exists because NC-1 is insufficient: a display:none check cannot see an element that is
    // perfectly visible inside a sheet.
    const priorViewport = { width: window.innerWidth, height: window.innerHeight };
    const verdicts: Record<number, boolean> = {};
    try {
      for (const width of CROWDING_WIDTHS) {
        let h: Awaited<ReturnType<typeof mountMapView>> | null = null;
        try {
          await page.viewport(width, 900);
          h = await mountMapView(width);
          const mounted = h;
          await waitFor(() => !!mounted.container.querySelector('.map-chip-zone--bl'));
          const el = mounted.container.querySelector<HTMLElement>(TOGGLE);
          if (el && width <= 480) {
            // The injected regression: relocate the toggle into a sheet host at narrow widths.
            let host = mounted.container.querySelector<HTMLElement>('.sheet-host');
            if (!host) {
              host = document.createElement('div');
              host.className = 'sheet-host';
              // Laid out explicitly: the control's claim is that the element is visible and still folded, so a
              // host with no geometry would prove the wrong thing.
              host.style.cssText = 'display:block;position:relative;width:300px;height:80px;';
              mounted.container.appendChild(host);
            }
            host.appendChild(el);
          }
          const now = mounted.container.querySelector<HTMLElement>(TOGGLE);
          if (width <= 480) {
            // The claim NC-2 makes is that the element is visible and still folded, so its visibility is
            // asserted directly; if the relocation merely hid it, NC-2 would be repeating NC-1's point.
            const r = now?.getBoundingClientRect();
            expect(!!now && getComputedStyle(now).display !== 'none' && !!r && r.width > 0 && r.height > 0,
              `NC-2 at ${width}px must leave the toggle VISIBLE — the point is that visibility is not enough`).toBe(true);
          }
          verdicts[width] = notFoldedVerdict(mounted.container, TOGGLE).ok;
        } finally {
          try { h?.cleanup(); } finally { /* viewport restored after the loop */ }
        }
      }
    } finally {
      await page.viewport(priorViewport.width, priorViewport.height);
    }
    // eslint-disable-next-line no-console
    console.log('[F6 NC-2] width -> sweep passes:', verdicts);
    expect(verdicts[1200], 'NC-2 must be GREEN at 1200').toBe(true);
    expect(verdicts[420], 'NC-2 must be RED at 420 — visible but inside a sheet is still folded').toBe(false);
    expect(verdicts[340], 'NC-2 must be RED at 340 — visible but inside a sheet is still folded').toBe(false);
  }, 90000);
});
