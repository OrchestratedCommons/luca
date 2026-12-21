// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import { stateOverride, vizState, waitFor, clickAt, assertNonDegenerate, captureFailure, mountMapView, zoomChip, intersectsRect, edgeGap, stackGapPx, assertDeclaredLaneGaps } from './AnalysisLayersToggleChip.layout.browser.testSupport';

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

// The two "× source" figures (the Overview banner and the panel ratio) must not read as one:
// they must not overlap, and each must sit in its own container with a clear strip between them.
// This is asserted against the banner and every other displaced lane. The panel opens upward from
// the 8px chip lane, so it crosses the banner's lane (56px, the lowest disclosure lane) first. A
// panel over or adjacent to the banner would be a data-integrity defect. Requires a
// state:'substituted' fixture so both figures render.

describe('the two "× source" figures do not read as one (not overlapping, distinguishable)', () => {
  it('the open panel is disjoint from AND >= one stack gap from every displaced BL disclosure lane; each figure has its own bordered container; the red-first witnesses discriminate', async () => {
    // The substituted state is staged: it is what mounts the notice (`.map-composite-downsampled`),
    // the second "× source" figure. Without it the positive control below cannot be met on this
    // surface.
    const h = await mountMapView(1200, vizState(true));
    try {
      // Positive control: the panel and the substituted banner (the two "× source" figures) must both
      // be present and non-degenerate.
      const chip = zoomChip(h.container);
      clickAt(chip);
      const opened = await waitFor(() => {
        const panel = h.container.querySelector('.map-live-zoom-panel');
        const banner = h.container.querySelector('.map-composite-downsampled');
        return !!panel && !!banner;
      });
      expect(opened,
        'AC-B11 positive control: the panel AND the substituted banner (both × source figures) must be present')
        .toBe(true);
      const panelRect = h.container.querySelector<HTMLElement>('.map-live-zoom-panel')!.getBoundingClientRect();
      const bannerRect = h.container.querySelector<HTMLElement>('.map-composite-downsampled')!.getBoundingClientRect();
      assertNonDegenerate(panelRect, 'panel');
      assertNonDegenerate(bannerRect, 'substituted banner');
      // Lane integrity: the banner stays in its own --luc-zone-bl-downsampled lane.
      expect(h.container.querySelector<HTMLElement>('.map-composite-downsampled')!.style.bottom,
        'the banner must not be re-laned (stays on the downsampled lane)').toBe('');

      // The two "× source" figures must each sit in their own container with a visible boundary and a
      // text line of their own, separated by a clear strip of at least one stack gap. Distinguishability
      // is the property; distance is only the mechanism.
      const gapPx = stackGapPx(h.container.querySelector<HTMLElement>('.map-content')!);
      const assertNotAdjacent = (subject: DOMRect, what: string) => {
        // Limb (a): not overlapping.
        expect(intersectsRect(panelRect, subject),
          `AC-B11 overlap limb: the panel must not overlap the ${what}`).toBe(false);
        // Limb (b), distance half: a clear strip of at least one stack gap.
        const gap = edgeGap(panelRect, subject);
        expect(gap, `AC-B11 clear-strip limb: the panel must be >= ${gapPx}px from the ${what} (edge-to-edge gap ${gap.toFixed(1)}px)`)
          .toBeGreaterThanOrEqual(gapPx - 0.5);
      };

      // Limb (b), container half: each figure in its own bordered, painted, rounded box with its own
      // text. The containers asserted here are already styled and this test adds no CSS:
      // `.map-composite-downsampled` also carries `.map-layers-empty` (MapLayers.css: background
      // var(--luc-surface), border 1px solid var(--luc-border), border-radius var(--luc-radius)), and
      // `.map-pixel-scale-readout` declares the same three. The bare-box check below proves the
      // assertion can fail when they are absent.
      const boundaryOf = (el: HTMLElement, what: string) => {
        const cs = getComputedStyle(el);
        expect(parseFloat(cs.borderTopWidth), `AC-B11 (b): the ${what} container must draw a border`).toBeGreaterThan(0);
        expect(['transparent', 'rgba(0, 0, 0, 0)'].includes(cs.backgroundColor),
          `AC-B11 (b): the ${what} container must paint its own background (got ${cs.backgroundColor})`).toBe(false);
        expect(parseFloat(cs.borderTopLeftRadius), `AC-B11 (b): the ${what} container must be rounded`).toBeGreaterThan(0);
        expect((el.textContent || '').trim().length, `AC-B11 (b): the ${what} container must carry its own text line`).toBeGreaterThan(0);
      };
      const readoutBox = h.container.querySelector<HTMLElement>('.map-live-zoom-panel .map-pixel-scale-readout');
      const bannerBox = h.container.querySelector<HTMLElement>('.map-composite-downsampled');
      expect(readoutBox, 'AC-B11 (b) positive control: the panel readout container must be mounted').not.toBeNull();
      expect(bannerBox !== null && !readoutBox!.contains(bannerBox) && !bannerBox.contains(readoutBox!),
        'AC-B11 (b): the two figures must be DISTINCT container elements, neither inside the other').toBe(true);
      boundaryOf(readoutBox!, 'panel readout');
      boundaryOf(bannerBox!, 'Overview banner');
      // Red-first for (b): a bare box with no border and no background must fail the boundary check.
      const bare = document.createElement('div');
      bare.textContent = 'bare witness';
      bare.style.border = 'none';
      bare.style.background = 'transparent';
      h.container.appendChild(bare);
      const bareMsg = captureFailure(() => boundaryOf(bare, 'bare witness'));
      bare.remove();
      expect(bareMsg, 'AC-B11 (b) red-first: a borderless, backgroundless box must FAIL the boundary check').not.toBe('');

      // Every displaced lane is an operand, not only the banner: a check pointed only at the banner
      // would miss the toast (bottom 571 inside the panel span 556-652) or the google-error lane (33px
      // above the panel top). The disclosure lanes above the chip lane all displace by the panel
      // height; each rendered lane is asserted against the panel here.
      const laneCandidates: Array<{ sel: string; what: string; mandatory: boolean }> = [
        { sel: '.map-composite-downsampled', what: 'Overview banner', mandatory: true },
        { sel: '.map-grid-error', what: 'grid toast', mandatory: false },
        { sel: '.map-grid-status', what: 'grid status toast', mandatory: false },
        { sel: '.map-google-error', what: 'google error', mandatory: false },
        { sel: '.basemap-tile-error', what: 'tile error', mandatory: false },
      ];
      const measured: Array<{ what: string; top: number; bottom: number; height: number }> = [];
      for (const c of laneCandidates) {
        const el = h.container.querySelector<HTMLElement>(c.sel);
        if (!el) {
          if (c.mandatory) {
            throw new Error(`AC-B11: mandatory operand ${c.what} (${c.sel}) is not mounted`);
          }
          console.log(`[F4b AC-B11] ${c.what} (${c.sel}) not mounted in this fixture — operand reported absent, not asserted`);
          continue;
        }
        const r = el.getBoundingClientRect();
        measured.push({ what: c.what, top: r.top, bottom: r.bottom, height: r.height });
        assertNonDegenerate(r, c.what);
        assertNotAdjacent(r, c.what);
      }
      console.log('[F4b AC-B11] panel:', { top: panelRect.top, bottom: panelRect.bottom, height: panelRect.height });
      console.log('[F4b AC-B11] all measured displaced lanes:', measured);

      // The declared-lane-slot check. The disclosure lanes above the chip lane are declared as
      // --luc-zone-bl-* tokens on .map-content regardless of whether any element for that lane ever
      // renders, and the fixture mounts .map-content. A never-mounted lane can therefore fail this
      // check, which the per-element assertions above cannot catch. The lane's resolved bottom offset
      // is read by forcing the token through a real property (bottom) on a 1x1 throwaway probe div,
      // never getComputedStyle's substituted token string (unregistered custom properties compute to
      // the token string, not a length). The probe is appended and removed, so it never disturbs the
      // real layout or the census. --luc-zone-bl-chip is excluded: it is the panel's own row
      // (position:absolute bottom:100% anchors the panel directly above it, gap = the panel's
      // margin-bottom 8px < 48 by design, and its invariance is asserted separately). The toast lane is
      // included as a declared slot even though the fixture does not mount a toast element.
      const mc = h.container.querySelector<HTMLElement>('.map-content');
      expect(mc, 'AC-B11: the .map-content ancestor must be present for the declared-lane check').not.toBeNull();
      // The declared-lane-slot check is the shared reusable predicate (positive control, sentinel,
      // two-probe-height stability and denominator all inside). This wrapped-width describe runs it in
      // wrapped mode over the four declared lanes.
      assertDeclaredLaneGaps(mc!, panelRect, 'wrapped');

      // Red-first witness for the adjacency limb: a placement that is disjoint but adjacent must fail
      // the adjacency limb while the overlap limb still passes. Move the panel down until its top edge
      // sits 4px below the banner's bottom edge (no overlap; gap 4px < 48px).
      //
      // Injection method: the panel is anchored `position:absolute; bottom:100%`
      // (MapView.css .map-live-zoom-panel), so its containing-block anchor is the bottom, not the top.
      // Setting inline `style.top` alongside the CSS `bottom:100%` over-constrains the
      // absolutely-positioned box (top and bottom both specified), so the used height is re-resolved
      // and the panel lands somewhere unintended (a measured gap of 108px instead of 4px). A
      // `transform: translateY()` shifts the rendered box without touching the anchor, which is the
      // intended "inject a placement".
      const panel = h.container.querySelector<HTMLElement>('.map-live-zoom-panel') as HTMLElement;
      const adjTop = bannerRect.bottom + 4;
      const delta = adjTop - panelRect.top;
      panel.style.transform = `translateY(${delta}px)`;
      const adjRect = panel.getBoundingClientRect();
      // disjoint but adjacent: gap 4px.
      expect(intersectsRect(adjRect, bannerRect), 'red-first: the injected placement must be DISJOINT (no overlap)').toBe(false);
      const adjGap = edgeGap(adjRect, bannerRect);
      expect(adjGap, `red-first: the injected placement must be inside the clear strip (gap 4px < ${gapPx}px)`).toBeLessThan(gapPx);

      // Now assert: the adjacency limb must fail (gap < 48) while the overlap limb still passes.
      const overlapMsg = captureFailure(() => {
        expect(intersectsRect(adjRect, bannerRect),
          'overlap limb must still pass (no overlap)').toBe(false);
      });
      const adjacencyMsg = captureFailure(() => {
        expect(edgeGap(adjRect, bannerRect),
          `clear-strip limb must be RED (gap 4px < ${gapPx}px)`).toBeGreaterThanOrEqual(gapPx - 0.5);
      });
      console.log('[F4b AC-B11] red-first adjacency witness — overlap limb msg:', overlapMsg, '| adjacency limb msg:', adjacencyMsg);
      expect(overlapMsg, 'red-first: the overlap limb must STILL PASS on the adjacent placement').toBe('');
      expect(adjacencyMsg, 'red-first: the adjacency limb must FAIL on the adjacent placement').not.toBe('');

      // Second red-first witness, the toast overlap. The toast (--luc-zone-bl-toast, +152) rendered at
      // bottom 571, inside the measured panel span 556-652, a second overlap that the banner check
      // never asked about. Inject the panel to overlap the toast's measured position: the overlap limb
      // must catch it.
      const toastEl = h.container.querySelector<HTMLElement>('.map-grid-error');
      if (toastEl) {
        const toastRect = toastEl.getBoundingClientRect();
        // translateY to centre the panel over the toast (same anchor-safe method as the adjacency witness
        // above; inline top would over-constrain the bottom-anchored box).
        panel.style.transform = `translateY(${(toastRect.top + toastRect.height / 2 - panelRect.height / 2) - panelRect.top}px)`;
        const ovRect = panel.getBoundingClientRect();
        expect(intersectsRect(ovRect, toastRect),
          'toast red-first: the injected placement must actually overlap the toast').toBe(true);
        const toastOverlapMsg = captureFailure(() => {
          expect(intersectsRect(ovRect, toastRect),
            'toast overlap limb must be RED (the panel overlaps the toast)').toBe(false);
        });
        console.log('[F4b AC-B11] toast red-first overlap witness — overlap limb msg:', toastOverlapMsg);
        expect(toastOverlapMsg, 'toast red-first: the overlap limb must FAIL when the panel overlaps the toast').not.toBe('');
      } else {
        console.log('[F4b AC-B11] toast not mounted in this fixture — toast red-first overlap witness reported absent, not asserted');
      }

      // Restore: the panel returns to its anchored position and both limbs pass again.
      panel.style.transform = '';
      const restored = panel.getBoundingClientRect();
      expect(intersectsRect(restored, bannerRect), 'restored panel must not overlap the banner').toBe(false);
      expect(edgeGap(restored, bannerRect),
        `restored panel must be >= ${gapPx}px from the banner`).toBeGreaterThanOrEqual(gapPx - 0.5);
    } finally {
      h.cleanup();
    }
  }, 40000);
});
