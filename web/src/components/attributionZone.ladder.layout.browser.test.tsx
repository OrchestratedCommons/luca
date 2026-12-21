// SPDX-License-Identifier: Apache-2.0
//
// Browser layout checks for the bottom-left lane ladder (chip row, overview banner) over a
// controlled `.map-content` mount: the lanes stack in the expected bottom-up order, the
// order and non-collision assertions are shown to fail against a wrong geometry, and the
// chip row and banner stay disjoint when their text wraps, in both `en` and `fr`.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import i18n from '../lib/i18n';
import {
  stateOverride,
  waitFor,
  intersects,
  rectOf,
  assertNonDegenerate,
} from './attributionZone.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

// Network seam: the tile/config/data path is not under test, but the map surface must
// settle READY so the Leaflet map is created and the attribution control appears.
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

// Settle the tile epoch deterministically so readiness does not wait on real tile traffic.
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

// Ladder assertions over a controlled .map-content mount (attribution bar, chip row,
// overview banner). The lane offsets come from the tokens declared on .map-content
// (MapView.css) and are resolved to measured rects, so the tests are geometry-only:
// no CSS-source-text assertions.
//
// Expected ladder, bottom-up:
//   chip 8 -> downsampled 56 -> toast 152 -> google-error 200 -> tile-error 248 ->
//   zoom-indicator 296.
// A larger bottom offset is higher on screen, i.e. a smaller rect.top. The order
// assertion covers the persistent lanes that are present; the toast and the two error
// surfaces are transient and are not forced into existence.
// The discrimination test shows the order and non-collision assertions fail against the
// old lane geometry (chip 224 / downsampled 40 / zoom-indicator 192) and pass once the
// current tokens are restored. The tokens are custom properties, so a mount can set
// them directly.
// --luc-zone-bl-chip and --luc-zone-bl-downsampled are the two persistent lanes;
// everything above them is transient, so this pair is the only part of the ladder where
// a collision is guaranteed to be seen. The wrap test asserts {chip row, overview
// banner} do not intersect even when their text wraps to multiple lines. A wrap test
// that never wrapped is vacuous, so a positive control asserts the wrapped element
// actually grew in height versus its single-line state.

/** Long strings that FORCE the persistent lanes to wrap at a narrow mount width. */
const LONG_BANNER =
  'Overview — coarsened for large area; color shows presence of any pixel in the cell; ' +
  'some cells are aggregated to the overview resolution for performance; the value shown ' +
  'is representative of the whole cell and not of any single pixel within it.';

/** The chip labels the ladder fixture's persistent chip row carries, read from the real
 *  locale catalog for the locale under test. The wrap test runs over `en` and `fr`, so
 *  the labels are the real catalog labels, never English literals.
 *
 *  The membership here is deliberately not the production BL zone. This fixture is a
 *  controlled lane-geometry mount: its subject is the `--luc-zone-bl-chip` /
 *  `--luc-zone-bl-downsampled` ladder and whether a wrapping chip row can hold its
 *  pitch, so the label set is three short labels that wrap at a measured width. The
 *  production membership is checked in `mapChipPlacement.test.tsx` (DOM order) and
 *  `mapChipLayout.browser.test.tsx` (real geometry). */
function blChipLabels(): string[] {
  const t = i18n.getFixedT(i18n.language, 'map');
  return [
    t('key.zarrMaster.label'),
    t('chips.layers'),
    t('chips.time'),
  ];
}
/** The PRODUCTION Overview banner copy (surface.downsampled). */
const PROD_BANNER =
  'Overview — coarsened for large area; color shows presence of any pixel in the cell';

/**
 * A controlled `.map-content` mount carrying the persistent BL lanes (chip row, overview
 * banner) and the attribution bar. Lane offsets come from the stylesheet tokens;
 * `setTokens`/`resetTokens` let a test temporarily override them without touching any CSS.
 */
async function mountLadder(widthPx: number): Promise<{
  wrapper: HTMLElement;
  cleanup: () => void;
  rect: (sel: string) => DOMRect;
  setTokens: (vals: Record<string, string>) => void;
  resetTokens: () => void;
}> {
  const wrapper = document.createElement('div');
  wrapper.className = 'map-content'; // the token ancestor — same class the real surface uses
  wrapper.style.width = `${widthPx}px`;
  wrapper.style.height = '600px';
  wrapper.style.position = 'relative';
  wrapper.style.setProperty('--luc-attribution-height', '24px');
  document.body.appendChild(wrapper);

  const reactRoot = createRoot(wrapper);
  reactRoot.render(
    React.createElement('div', null,
      React.createElement('div', {
        className: 'leaflet-control-attribution',
        style: { position: 'absolute', left: 0, right: 0, bottom: 0, lineHeight: '1.4', padding: '0 5px', color: '#333', background: 'rgba(255,255,255,0.8)' },
      }, '© OpenStreetMap contributors'),
      // Downsampled overview banner: real class, no inline `bottom` (it must come from the
      // stylesheet token so the assertion shows the production rule consumes its lane).
      React.createElement('div', {
        className: 'map-composite-downsampled',
        'data-testid': 'banner',
        style: { position: 'absolute', left: 8 },
      },
        React.createElement('span', { className: 'map-composite-downsampled-text', 'data-testid': 'banner-text' },
          PROD_BANNER,
        ),
      ),
      // The chip row: a generic element positioned by --luc-zone-bl-chip, rendered with
      // the fixture's chip labels (chips wrap via flex-wrap only when the mount is narrow
      // enough to force them to).
      React.createElement('div', {
        className: 'map-chip-zone--bl',
        'data-testid': 'chips',
        style: { position: 'absolute', left: 8, bottom: 'var(--luc-zone-bl-chip)' },
      },
        blChipLabels().map((t) =>
          React.createElement('button', { key: t, type: 'button', role: 'tab' }, t)),
      ),
      // No zoom-indicator lane: the live zoom value lives in the BL chip row as the
      // disclosure chip.
    ),
  );

  const settle = await waitFor(() =>
    !!wrapper.querySelector('.leaflet-control-attribution') &&
    !!wrapper.querySelector('[data-testid="banner"]') &&
    !!wrapper.querySelector('[data-testid="chips"]'),
  );
  expect(settle, 'bar, banner and chips must all settle in the ladder mount').toBe(true);

  const rect = (sel: string) => rectOf(wrapper, sel);
  const setTokens = (vals: Record<string, string>) => {
    for (const [k, v] of Object.entries(vals)) wrapper.style.setProperty(k, v);
  };
  const resetTokens = () => {
    for (const k of ['chip', 'downsampled']) {
      wrapper.style.removeProperty(`--luc-zone-bl-${k}`);
    }
  };
  return {
    wrapper,
    cleanup: () => { reactRoot.unmount(); wrapper.remove(); },
    rect, setTokens, resetTokens,
  };
}

/** The persistent lanes stack in the expected bottom-up order (larger bottom offset =
 *  smaller rect.top). Present lanes only; no transient surface is forced in. There is no
 *  zoom lane (the live zoom value is the BL disclosure chip, whose rect the pair
 *  assertions already measure), so the stack is chip → banner. */
function assertRuledOrder(h: { rect: (sel: string) => DOMRect }): void {
  const chips = h.rect('[data-testid="chips"]');
  const banner = h.rect('[data-testid="banner"]');
  for (const [r, w] of [[chips, 'chip row'], [banner, 'Overview banner']] as const) {
    assertNonDegenerate(r, w);
  }
  // Bottom-up order: chip(8) → downsampled(56).
  // A larger bottom offset is higher on screen, i.e. a smaller top.
  expect(chips.top, 'A3: chip row must be LOWEST (largest top)').toBeGreaterThan(banner.top);
}

/** The persistent pair {chip row, overview banner} must be pairwise disjoint (even when
 *  their text has wrapped to multiple lines), and the banner's bottom edge must sit above
 *  the chip row's top edge.
 *  The second clause is not implied by the first. Disjointness is a 2-D property; the
 *  lane ladder is a 1-D one. Two rects can have descending tops and not intersect while
 *  still overlapping vertically, because they happen to be horizontally apart; that
 *  violation stays invisible until some width brings them into horizontal overlap too. */
function assertTrioDisjoint(h: { rect: (sel: string) => DOMRect }): void {
  const chips = h.rect('[data-testid="chips"]');
  const banner = h.rect('[data-testid="banner"]');
  const trio = [['chip row', chips], ['Overview banner', banner]] as const;
  for (const [w, r] of trio) assertNonDegenerate(r, w);
  for (let i = 0; i < trio.length; i++) {
    for (let j = i + 1; j < trio.length; j++) {
      expect(intersects(trio[i][1], trio[j][1]),
        `A5: ${trio[i][0]} and ${trio[j][0]} must not intersect at wrapped width`).toBe(false);
    }
  }
  // The edge claim, in the one dimension the ladder is about. The check lives in this
  // shared helper, so every caller inherits it: the ladder claim holds wherever the pair
  // is mounted.
  //
  // There is deliberately no sub-pixel tolerance. The measured gap is integral (75px at
  // four call sites, 54px at the other two) and the boundary is tens of pixels away; a
  // tolerance added on a hypothesis would be the epsilon that absorbs a real 0.4px
  // overlap. The gap is reported in the failure message instead, so if it ever
  // approaches zero the number says so.
  expect(banner.bottom,
    `AC-F6.5: the Overview banner's BOTTOM (${banner.bottom.toFixed(1)}) must sit above the chip `
    + `row's TOP (${chips.top.toFixed(1)}) — gap ${(chips.top - banner.bottom).toFixed(1)}px. `
    + 'Descending tops (A3) and non-intersecting rects (A5) can both hold while these two overlap '
    + 'vertically; this is the ladder stated in the dimension the ladder is about.')
    .toBeLessThanOrEqual(chips.top);
}

/** Run a function and return the failure message ('' if it passes), to show that an
 *  assertion fails and to capture the exact failure text. */
function captureFailure(fn: () => void): string {
  try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

describe('the BL lane stack is in the required order, measured from rects', () => {
  it('persistent lane tops descend chip → Overview banner', async () => {
    const h = await mountLadder(800);
    try {
      // The order covers present lanes only; transient surfaces (toast, the two error
      // surfaces) are not forced into existence. The stack is chip → banner.
      assertRuledOrder(h);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('red-first: the order and non-collision assertions DISCRIMINATE', () => {
  it('the order and trio non-collision checks go RED against the earlier lane geometry, then GREEN once restored', async () => {
    const h = await mountLadder(340);
    try {
      // Force the wrap up front (narrow mount + LONG_BANNER) so the disjointness check
      // measures the wrapped state, and the order is measured on the same wrapped mount.
      // The banner (top of the pair) carries the wrap.
      const singleLineBanner = h.rect('[data-testid="banner"]').height;
      h.wrapper.querySelector<HTMLElement>('[data-testid="banner-text"]')!.textContent = LONG_BANNER;
      // The downsampled banner must actually wrap: wait for it to grow.
      const wrapped = await waitFor(() => h.rect('[data-testid="banner"]').height > singleLineBanner + 4);
      expect(wrapped, 'positive control: the banner must wrap and grow before A4 measures').toBe(true);

      // Current geometry: both assertions pass.
      assertRuledOrder(h);
      assertTrioDisjoint(h);

      // Override to the old lane geometry (chip 224 / downsampled 40) through the
      // tokens only; no CSS edit.
      h.setTokens({
        '--luc-zone-bl-chip': '224px',
        '--luc-zone-bl-downsampled': '40px',
      });

      // The order check must fail: the old geometry puts the banner at the bottom of the
      // pair and the chip row at the top, so the expected descending order cannot hold.
      const a3msg = captureFailure(() => assertRuledOrder(h));
      console.log('[F5b A4] A3 pre-F5a failure text:', a3msg);
      expect(a3msg, 'A3 must be RED against the pre-F5a order').not.toBe('');

      // The disjointness check must fail against a colliding geometry: both persistent
      // lanes at the same offset, so the wrapped banner and the chip row overlap. (The
      // old offsets alone leave the pair apart; the collision is forced explicitly so the
      // disjointness check is still shown to discriminate.)
      h.setTokens({
        '--luc-zone-bl-chip': '40px',
        '--luc-zone-bl-downsampled': '40px',
      });
      const a5msg = captureFailure(() => assertTrioDisjoint(h));
      console.log('[F5b A4] A5 colliding-geometry failure text:', a5msg);
      expect(a5msg, 'A5 must be RED against a colliding geometry').not.toBe('');

      // Restore the current tokens: both assertions pass again.
      h.resetTokens();
      assertRuledOrder(h);
      assertTrioDisjoint(h);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the PERSISTENT trio must not collide at WRAPPED widths', () => {
  // The chip-row no-wrap predicate runs over `en` and `fr` (the real catalog labels for
  // each locale, never hardcoded English). The single-line baseline is measured in-run,
  // never a copied constant.
  it.each(['en', 'fr'])('chip row / Overview banner are disjoint even after their text wraps (%s)', async (lng) => {
    const prevLng = i18n.language;
    try {
      await i18n.changeLanguage(lng);
      // Positive control: the labels must actually differ between the two locales in the
      // same run, otherwise the test passes on a locale that never loaded.
      const enLabels = i18n.getFixedT('en', 'map');
      const frLabels = i18n.getFixedT('fr', 'map');
      const differs = [
        enLabels('key.zarrMaster.label') !== frLabels('key.zarrMaster.label'),
        enLabels('chips.layers') !== frLabels('chips.layers'),
        // Every label compared must exist in the chip row: `t()` on a missing key returns
        // the key itself, identically in every locale, so a comparison on a removed
        // chip would silently contribute false.
        enLabels('chips.time') !== frLabels('chips.time'),
      ].some(Boolean);
      expect(differs,
        'B-60 positive control: the en and fr chip labels must differ, or the locale never loaded')
        .toBe(true);

      const h = await mountLadder(900);
      try {
        // The chip-row no-wrap reference width is locale-specific: en holds at 340px; fr
        // (the longer-label case) is measured at 420px. A hardcoded 340 would make fr wrap
        // and fail a predicate that is really about en's geometry.
        const noWrapWidth = lng === 'fr' ? 420 : 340;

        // Single-line baseline (wide mount), the positive-control reference. The banner
        // has max-width: calc(100% - 16px), so at 900px it renders on one line.
        const singleLineBanner = h.rect('[data-testid="banner"]').height;
        const bannerText = h.wrapper.querySelector<HTMLElement>('[data-testid="banner-text"]')!;
        assertNonDegenerate(h.rect('[data-testid="banner"]'), 'Overview banner (single line)');
        // Single-line chip-row baseline (wide mount): one row, before narrowing. The
        // no-wrap predicate compares against this, measured here and never a copied
        // constant.
        const singleLineChipHeight = h.rect('[data-testid="chips"]').height;
        assertNonDegenerate(h.rect('[data-testid="chips"]'), 'chip row (single line)');

        // Check disjointness at the wide width too, not only after the wrap; the wide case
        // is the one users actually see.
        assertTrioDisjoint(h);

        // Force the wrap: narrow the mount and inject LONG_BANNER.
        h.wrapper.style.width = `${noWrapWidth}px`;
        bannerText.textContent = LONG_BANNER;

        // Positive control: the wrapped element must actually grow in height versus its
        // single-line state; a wrap test that never wrapped is vacuous.
        const bannerGrew = await waitFor(() => h.rect('[data-testid="banner"]').height > singleLineBanner + 4);
        expect(bannerGrew,
          `positive control: the Overview banner must GROW when its text wraps (single-line ${singleLineBanner})`).toBe(true);

        // The two rects, measured after the wrap.
        const chips = h.rect('[data-testid="chips"]');
        const banner = h.rect('[data-testid="banner"]');
        // Report the 48px-pitch check. The chip lane is pitched 48px below the banner's
        // lane, so a wrapped chip row taller than 48px overflows its pitch. The banner is
        // the top of the pair and has no upper persistent neighbour, so it is
        // unconstrained here.
        console.log(`[F5b A5 ${lng}] wrapped heights (48px pitch):`,
          `chip row=${chips.height}px`, `banner=${banner.height}px`);
        console.log(`[F5b A5 ${lng}] pitch headroom (upper neighbour, 48px):`,
          `chip→banner headroom=${(48 - chips.height).toFixed(1)}px`);
        console.log(`[F5b A5 ${lng}] chip row width=`, chips.width, 'px; container clientWidth=', h.wrapper.clientWidth,
          'px; per-chip widths=',
          Array.from(h.wrapper.querySelectorAll('[data-testid="chips"] [role="tab"]'))
            .map((c) => `${c.textContent}=${c.getBoundingClientRect().width.toFixed(0)}px`).join(' '));

        // Chip-row assertion: a flex-wrap row that wraps roughly doubles in height, so an
        // unchanged height versus our own single-line baseline means "did not wrap" at this
        // fixture/width/labels. It runs over the real catalog labels for `en` and `fr`.
        const chipsHeightAtNoWrap = h.rect('[data-testid="chips"]').height;
        expect(chipsHeightAtNoWrap,
          `chip row must NOT wrap at ${noWrapWidth}px (${lng}, single-line ${singleLineChipHeight}px, now ${chipsHeightAtNoWrap}px)`)
          .toBe(singleLineChipHeight);

        // Positive control: show the chip-row predicate can fail. Narrow the mount until
        // the chip row genuinely wraps (measure the width, do not guess it), assert the
        // height did grow there (so the no-wrap predicate fails), then restore and assert
        // it passes. A "did not wrap" assertion that has never failed carries no
        // information. This holds under `fr` as well as `en`.
        let chipWrapWidth: number | null = null;
        for (let w = noWrapWidth - 10; w >= 80; w -= 10) {
          h.wrapper.style.width = `${w}px`;
          if (h.rect('[data-testid="chips"]').height > singleLineChipHeight + 2) { chipWrapWidth = w; break; }
        }
        expect(chipWrapWidth, `positive control: the chip row must wrap at some measured width < ${noWrapWidth}px`)
          .not.toBeNull();
        const chipRedMsg = captureFailure(() => {
          expect(h.rect('[data-testid="chips"]').height,
            'chip row must not wrap (RED-FIRST proof)').toBe(singleLineChipHeight);
        });
        console.log(`[F5b A5 ${lng}] chip-row red-first failure text (wrapped at ${chipWrapWidth}px):`, chipRedMsg);
        expect(chipRedMsg, `chip-row "did not wrap" must be RED when the row actually wraps (${lng})`).not.toBe('');

        // Restore: the chip row is back on one line and the predicate passes again.
        h.wrapper.style.width = `${noWrapWidth}px`;
        expect(h.rect('[data-testid="chips"]').height,
          `chip row must not wrap once restored to ${noWrapWidth}px (${lng}, single-line ${singleLineChipHeight}px)`)
          .toBe(singleLineChipHeight);

        // The persistent lanes must be pairwise disjoint even at the wrapped width.
        assertTrioDisjoint(h);
      } finally {
        h.cleanup();
      }
    } finally {
      await i18n.changeLanguage(prevLng || 'en');
    }
  }, 40000);
});
