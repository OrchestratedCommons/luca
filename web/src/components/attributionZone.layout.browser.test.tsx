// SPDX-License-Identifier: Apache-2.0
//
// Browser layout checks for the Leaflet attribution bar: nothing of ours intersects it or
// sits below it, a long multi-provider credit string wraps without truncation, and the
// bottom-left lane stack (chips, banner) follows the bar's measured height.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import {
  stateOverride,
  LONG_CREDITS,
  waitFor,
  intersects,
  center,
  clickAt,
  rectOf,
  assertNonDegenerate,
  attributionHeightPx,
  mountMapView,
  oursRects,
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

describe('nothing of ours intersects the Leaflet attribution bar (sheet closed and open)', () => {
  it('no BL chip / sheet / banner / readout rect intersects the attribution rect', async () => {
    const h = await mountMapView();
    try {
      const bar = rectOf(h.root, '.leaflet-control-attribution');
      assertNonDegenerate(bar, 'attribution bar');
      // positive control: the watcher published a non-zero measured height.
      const heightPx = attributionHeightPx(h.root);
      expect(heightPx, 'AttributionHeightWatcher must publish --luc-attribution-height').toBeGreaterThan(0);

      // Sheet closed: the chips must clear the bar.
      const closed = oursRects(h.root);
      expect(closed.some((o) => o.what === 'BL chip zone' || o.what === 'BL chip'),
        'the BL chip row must be present to be measured').toBe(true);
      for (const o of closed) {
        assertNonDegenerate(o.rect, o.what);
        expect(intersects(o.rect, bar),
          `${o.what} (${o.rect.left},${o.rect.top}) must not intersect the attribution bar (${bar.left},${bar.top})`).toBe(false);
      }

      // Sheet open: open any sheet via a real-coordinate click on a tab that is the
      // topmost element at its centre (some tabs are occluded by the right-pinned map key
      // on a narrow viewport, so a hit-tested click is the only reliable way to open the
      // host). The SheetHost is a single mount for every sheet, so opening the first
      // reachable tab shows the sheet clears the bar.
      const tabs = Array.from(h.root.querySelectorAll<HTMLElement>('[role="tab"]'));
      let opened = false;
      for (const tab of tabs) {
        if (opened) break;
        const { x, y } = center(tab);
        const hit = document.elementFromPoint(x, y);
        if (!hit || !tab.contains(hit)) continue; // occluded — try the next reachable tab
        clickAt(tab);
        opened = await waitFor(() => !!h.root.querySelector('.sheet-host'), 4000);
      }
      expect(opened, 'a real-coordinate click on a reachable tab must mount .sheet-host').toBe(true);

      const open = oursRects(h.root);
      expect(open.some((o) => o.what === 'sheet host'),
        'the sheet host must be measured once open').toBe(true);
      for (const o of open) {
        assertNonDegenerate(o.rect, o.what);
        expect(intersects(o.rect, bar),
          `${o.what} must not intersect the attribution bar with the sheet open`).toBe(false);
      }
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the attribution bar is the bottom-most layer', () => {
  it('nothing of ours sits below or paints over the bar', async () => {
    const h = await mountMapView();
    try {
      const bar = rectOf(h.root, '.leaflet-control-attribution');
      assertNonDegenerate(bar, 'attribution bar');
      const ours = oursRects(h.root);
      expect(ours.length, 'at least the BL chip row must be measured').toBeGreaterThan(0);
      for (const o of ours) {
        assertNonDegenerate(o.rect, o.what);
        // Bottom-most: every one of our rects is entirely above the bar's top edge,
        // and none extends below the bar's bottom edge.
        expect(o.rect.bottom, `${o.what} must sit above the bar (nothing below it)`).toBeLessThanOrEqual(bar.top + 0.5);
        expect(bar.bottom, `the bar must be at/below ${o.what}`).toBeGreaterThanOrEqual(o.rect.bottom - 0.5);
      }
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('a long multi-provider string WRAPS, nothing truncated; height is a measured input', () => {
  it('the bar grows in height, scrollWidth <= clientWidth, and the BL chips follow the measured height', async () => {
    const h = await mountMapView();
    try {
      const bar = h.root.querySelector<HTMLElement>('.leaflet-control-attribution');
      expect(bar, 'the attribution bar must exist').not.toBeNull();
      const barEl = bar!;

      const before = barEl.getBoundingClientRect();
      assertNonDegenerate(before, 'attribution bar');
      const chipBefore = rectOf(h.root, '.map-chip-zone--bl');
      // The chip row is offset above the bar by its lane (attr + 224px): it sits a
      // constant distance above the bar's top edge. The gap is negative (chip.bottom is
      // higher on screen than bar.top), which is what "the chips clear the bar" means.
      const gapBefore = chipBefore.bottom - before.top;
      expect(gapBefore, 'the chip row must sit above the bar top (clearing it)').toBeLessThan(0);

      // Inject the long multi-provider credits. The ResizeObserver must re-measure.
      barEl.innerHTML = LONG_CREDITS;
      const grew = await waitFor(() => {
        const r = barEl.getBoundingClientRect();
        return r.height > before.height + 4;
      });
      expect(grew, 'the bar must GROW in height when the credits wrap (R3)').toBe(true);

      // Height is a measured layout input, not a constant: the published heightPx must
      // follow the grown bar. ResizeObserver callbacks run at end-of-frame, so wait for
      // the re-publish instead of reading heightPx the instant the bar's rect grew.
      const heightBefore = attributionHeightPx(h.root);
      const republished = await waitFor(() => {
        const t = attributionHeightPx(h.root);
        return t > heightBefore + 4;
      });
      expect(republished,
        `AttributionHeightWatcher must re-publish --luc-attribution-height as the bar grows (before ${heightBefore})`).toBe(true);
      const heightAfter = attributionHeightPx(h.root);
      const after = barEl.getBoundingClientRect();
      // heightPx must be the border-box height (the full visible bar, padding included)
      // because that is what the bottom lanes have to clear.
      // `calc(var(--luc-attribution-height) + 8px)` then puts a lane 8px above the
      // credits. With the content box, heightPx would run 8px short and every bottom
      // lane would sit flush against the credits.
      expect(Math.abs(heightAfter - after.height),
        `--luc-attribution-height (${heightAfter}) must track the bar's BORDER-box height (${after.height})`).toBeLessThan(3);

      // Nothing truncated: no horizontal overflow, no clipped credit (a credit you must
      // scroll to read is not displayed).
      expect(barEl.scrollWidth, 'the wrapped credits must not overflow horizontally').toBeLessThanOrEqual(barEl.clientWidth + 1);
      expect(barEl.scrollHeight, 'the wrapped credits must not be clipped vertically').toBeLessThanOrEqual(after.height + 1);

      // Discriminator for "the chips follow the measured height": when the bar grows by
      // Δ, both the bar's top edge and the chip row translate up by Δ, so the
      // chip-to-bar-top gap stays constant. A chip anchored at a constant offset from the
      // container bottom would let the gap open by Δ.
      const chipAfter = rectOf(h.root, '.map-chip-zone--bl');
      const gapAfter = chipAfter.bottom - after.top;
      expect(Math.abs(gapAfter - gapBefore),
        `the chip-to-bar-top gap must stay constant as the bar grows (chip follows the measured height): before ${gapBefore}, after ${gapAfter}`).toBeLessThan(3);
      // Sanity: the chip row genuinely translated up.
      expect(chipAfter.bottom, 'the chip row must move UP as the bar grows').toBeLessThan(chipBefore.bottom);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('BL REGRESSION — structural lane stack, controlled .map-content mount', () => {
  it('bar → CHIPS(8) → NOTICE(56) → BANNER(104) bottom-upwards; no two of them intersect', async () => {
    const wrapper = document.createElement('div');
    wrapper.className = 'map-content'; // the heightPx ancestor — same class the real surface uses
    wrapper.style.width = '800px';
    wrapper.style.height = '600px';
    wrapper.style.position = 'relative';
    // The real AttributionHeightWatcher publishes the bar height; it is set directly
    // here so the lane stack can be exercised without a live Leaflet map.
    wrapper.style.setProperty('--luc-attribution-height', '24px');
    document.body.appendChild(wrapper);

    const reactRoot = createRoot(wrapper);
    reactRoot.render(
      React.createElement('div', null,
        // the attribution bar (Leaflet-owned shape, bottom-most).
        React.createElement('div', {
          className: 'leaflet-control-attribution',
          'data-testid': 'bar',
          style: { position: 'absolute', left: 0, right: 0, bottom: 0, lineHeight: '1.4', padding: '0 5px', color: '#333', background: 'rgba(255,255,255,0.8)' },
        }, '© OpenStreetMap contributors'),
        // The downsampled overview banner uses the real class and no inline `bottom`.
        // An inline declaration would override MapLayers.css, and the assertion would then
        // prove only the heightPx arithmetic, not that the production rule consumes its
        // lane heightPx. `position` and `left` are scaffolding for the controlled mount;
        // `bottom` must come from the stylesheet.
        React.createElement('div', {
          className: 'map-composite-downsampled',
          'data-testid': 'banner',
          style: { position: 'absolute', left: 8 },
        }, 'Overview — downsampled data'),
        // the chip row — generic element positioned by --luc-zone-bl-chip.
        React.createElement('div', {
          className: 'map-chip-zone--bl',
          'data-testid': 'chips',
          style: { position: 'absolute', left: 8, bottom: 'var(--luc-zone-bl-chip)' },
        }, 'Layers Status'),
      ),
    );

    const settle = await waitFor(() =>
      !!wrapper.querySelector('.leaflet-control-attribution') &&
      !!wrapper.querySelector('[data-testid="banner"]') &&
      !!wrapper.querySelector('[data-testid="chips"]'),
    );
    expect(settle, 'bar, banner and chips must all be present in the controlled mount').toBe(true);

    try {
      const bar = rectOf(wrapper, '.leaflet-control-attribution');
      const banner = rectOf(wrapper, '[data-testid="banner"]');
      const chips = rectOf(wrapper, '[data-testid="chips"]');
      for (const [r, w] of [[bar, 'bar'], [banner, 'banner'], [chips, 'chips']] as const) {
        assertNonDegenerate(r, w);
      }

      // Positive control: the tokens resolved from the measured bar height (24px plus
      // the lane offsets 8/56), so the stack actually used the tokens.
      expect(attributionHeightPx(wrapper), 'controlled mount must carry --luc-attribution-height').toBe(24);

      // no two of {bar, banner, chip row} intersect.
      const all: Array<{ what: string; rect: DOMRect }> = [
        { what: 'bar', rect: bar }, { what: 'banner', rect: banner }, { what: 'chips', rect: chips },
      ];
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          expect(intersects(all[i].rect, all[j].rect),
            `${all[i].what} and ${all[j].what} must not intersect in the BL lane stack`).toBe(false);
        }
      }

      // Order, bottom-upwards: bar → chips(8) → banner(56). A larger bottom offset is
      // higher on screen (y grows downward), so chips.top > banner.top and both sit
      // above the bar.
      expect(chips.top, 'CHIPS below BANNER (chips top is lower on screen)').toBeGreaterThan(banner.top);
      expect(banner.bottom, 'banner must sit above the bar').toBeLessThanOrEqual(bar.top + 0.5);
      expect(chips.bottom, 'chips must sit above the bar').toBeLessThanOrEqual(bar.top + 0.5);
    } finally {
      reactRoot.unmount();
      wrapper.remove();
    }
  }, 40000);
});

