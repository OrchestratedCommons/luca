// SPDX-License-Identifier: Apache-2.0
//
// Browser layout checks that need real rects: the bottom-left chip block publishes
// --luc-zone-bl-block-extra (0px for a single row, the measured extra height when the
// block wraps), and the Layers sheet's scroller shows an edge cue only while content
// continues past that edge, with its header kept outside the scroller.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { page } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import {
  stateOverride,
  waitFor,
  mountMapView,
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

// --luc-zone-bl-block-extra, measured where the rects are real. A jsdom test cannot check
// the claim "a single row publishes exactly 0px": getBoundingClientRect returns 0 for
// everything there, so it would pass for a correct publisher, for one hardcoded to '0px',
// and for one measuring the wrong element.
//
// Viewport, not wrapper width, is the constraint: `.map-content` is
// `width: 800px; max-width: 90vw`, and the browser lane runs at a phone viewport, so
// mounting in a wider container changes nothing. The knob is `page.viewport`.
//
// The two cases point in opposite directions: one viewport must publish zero, the other
// must publish non-zero. A publisher hardcoded to '0px' fails the second; one reporting
// the block's full height fails the first.
describe('the BL block-extra publisher, measured in a real browser', () => {
  // Restore the lane's default viewport after each case so later tests do not inherit it.
  let restore: { w: number; h: number } | null = null;
  afterEach(async () => {
    if (restore) {
      await page.viewport(restore.w, restore.h);
      restore = null;
    }
  });

  async function atViewport(w: number, h: number) {
    restore = { w: window.innerWidth, h: window.innerHeight };
    await page.viewport(w, h);
  }

  function blockAndFirstChip(root: HTMLElement) {
    const block = root.querySelector('.map-chip-zone--bl') as HTMLElement;
    expect(block, 'the BL block must exist or this test measures nothing').toBeTruthy();
    const first = Array.from(block.children).find(
      (el) => !el.classList.contains('map-live-zoom-panel'),
    ) as HTMLElement | undefined;
    expect(first, 'the block must have a non-panel first child — that is what the publisher measures')
      .toBeTruthy();
    return { block, first: first as HTMLElement };
  }

  function published(root: HTMLElement): string {
    // Read the inline property off the element the effect writes to. A computed-style read
    // would also be satisfied by a stylesheet default.
    return root.style.getPropertyValue('--luc-zone-bl-block-extra');
  }

  it('desktop viewport: a single-row block publishes EXACTLY 0px, over non-degenerate rects', async () => {
    await atViewport(1400, 900);
    const h = await mountMapView();
    try {
      const { block, first } = blockAndFirstChip(h.root);
      const br = block.getBoundingClientRect();
      const fr = first.getBoundingClientRect();
      // Positive control first: 0px is the right answer here and it is also what two
      // collapsed boxes give. Without this, a layout that failed to lay out reads as a pass.
      expect(br.height, 'the block must have real height').toBeGreaterThan(0);
      expect(fr.height, 'the first chip must have real height').toBeGreaterThan(0);
      expect(Math.round(br.height),
        'at a desktop viewport the BL block must be ONE ROW — if this fails the premise is wrong, not the publisher')
        .toBe(Math.round(fr.height));

      await waitFor(() => published(h.root) !== '');
      expect(published(h.root), 'a single-row block must publish exactly 0px').toBe('0px');
    } finally {
      h.cleanup();
    }
  });

  it('phone viewport: a WRAPPED block publishes its real, measured extra height', async () => {
    await atViewport(390, 844);
    // At 390px the chips go glyph-only precisely so the block does not wrap. This case is
    // about the publisher on a wrapped block, so it shows the chip names again for its own
    // mount; the wrap guard below stays.
    const showNames = document.createElement('style');
    showNames.textContent = '[data-chip-mode] .map-chip-zone > button .map-chip-text { position: static !important; width: auto !important; '
      + 'height: auto !important; margin: 0 !important; clip-path: none !important; overflow: visible !important; }';
    document.head.appendChild(showNames);
    const h = await mountMapView();
    try {
      const { block, first } = blockAndFirstChip(h.root);
      const br = block.getBoundingClientRect();
      const fr = first.getBoundingClientRect();
      // If the block did not wrap at 390px this fails loudly rather than passing quietly.
      expect(Math.round(br.height),
        'the BL block must WRAP at a 390px viewport, or this limb proves nothing about the wrap case')
        .toBeGreaterThan(Math.round(fr.height));

      await waitFor(() => published(h.root) !== '');
      const value = published(h.root);
      expect(value, 'the published value must be the MEASURED difference, not a constant')
        .toBe(`${Math.max(0, Math.round(br.height - fr.height))}px`);
      expect(parseFloat(value), 'a wrapped block must publish a positive extra').toBeGreaterThan(0);
    } finally {
      h.cleanup();
      showNames.remove();
    }
  });
});

// The map key's scroll cue, and a header that does not scroll away. With the panel open
// at 390px the key was cut mid-row with no cue (clientHeight 113px against scrollHeight
// 434px). A clean cut reads as "that is all there is"; a thin sliver reads as a rendering
// bug. The cue must therefore be present exactly when content continues past an edge.
describe('the Layers sheet says when it has more to show', () => {
  // The key's rows live in the Layers chip's sheet, and the sheet body is the scroller
  // carrying the measured cue (lib/useEdgeScrollCue.ts, shared with MapKey). The close
  // control stays out of the scroller, and the cue is present exactly when content
  // continues past an edge.
  // The scroller is constrained here: the sheet's height is measured per viewport (capped
  // below the zoom rail), so whether it overflows naturally depends on the harness
  // viewport, not on the cue. Constraining the body isolates the cue.
  async function parts(root: HTMLElement) {
    // The Layers chip's label (locales/en/map.json chips.layers).
    const tab = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]')).find((el) => (el.textContent ?? '').trim() === 'Layers');
    expect(tab, 'the Layers chip must exist or this suite measures nothing').toBeTruthy();
    tab!.click();
    const opened = await waitFor(() => !!root.querySelector('.sheet-host .map-key-sheet--layers'), 4000);
    expect(opened, 'the Layers sheet must host the key rows').toBe(true);
    const panel = root.querySelector('.sheet-host') as HTMLElement;
    const body = panel.querySelector('.sheet-host__body') as HTMLElement;
    expect(body, 'the sheet BODY is the scroller — its absence would make every assertion vacuous').toBeTruthy();
    const header = panel.querySelector('.sheet-host__title') as HTMLElement;
    body.style.maxHeight = '80px';
    body.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 80));
    return { panel, body, header };
  }

  it('the header stays out of the scroller, so the collapse control cannot scroll away', async () => {
    const h = await mountMapView();
    try {
      const { panel, body, header } = await parts(h.root);
      // The header carries the only control that collapses the key, so it must not scroll
      // away exactly when the key is most cramped.
      expect(getComputedStyle(panel).overflowY,
        'the panel itself must NOT scroll — that is what used to take the header with it')
        .not.toBe('auto');
      expect(getComputedStyle(body).overflowY, 'the body is the scroller').toBe('auto');
      expect(header.contains(body), 'the header must not be inside the scroller').toBe(false);
      expect(body.contains(header), 'and the scroller must not contain the header').toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it('publishes data-scroll="bottom" while content is hidden below, and DROPS it at the end', async () => {
    const h = await mountMapView();
    try {
      const { body } = await parts(h.root);
      // Positive control: there must be hidden content, or "the cue appears" proves nothing
      // about a cue that is supposed to be conditional.
      expect(body.scrollHeight,
        'the key must genuinely overflow at this viewport or this test cannot discriminate')
        .toBeGreaterThan(body.clientHeight + 1);

      expect(body.getAttribute('data-scroll'),
        'content continues below and nothing is scrolled past above')
        .toBe('bottom');
      expect(getComputedStyle(body).maskImage,
        'the bottom edge must actually be faded, not merely labelled')
        .not.toBe('none');

      // Negative control: scroll to the end and the bottom cue must go away. A fade that
      // survives would promise content that does not exist.
      body.scrollTop = body.scrollHeight;
      body.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 60));
      expect(body.getAttribute('data-scroll'),
        'at the end there is nothing below and everything above')
        .toBe('top');

      // And back to the start.
      body.scrollTop = 0;
      body.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 60));
      expect(body.getAttribute('data-scroll'), 'returning to the top restores the bottom-only cue')
        .toBe('bottom');
    } finally {
      h.cleanup();
    }
  });

  it('a child that ARRIVES updates the cue — not only one that resizes', async () => {
    const h = await mountMapView();
    try {
      const { panel, body } = await parts(h.root);

      // Give the body room so the cue is legitimately absent first. Asserting "the cue is
      // present" after a change would pass on an observer that never fired, because it was
      // already present. Only a transition discriminates.
      body.style.maxHeight = 'none';
      // The sheet host is a height-capped flex column, so a body that may shrink never gets
      // its room; release the host cap and the body's shrink so 'room to spare' is real
      // before the transition.
      panel.style.maxHeight = 'none';
      body.style.flex = '0 0 auto';
      body.style.height = `${body.scrollHeight + 40}px`;
      body.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 80));
      expect(body.getAttribute('data-scroll'),
        'with room to spare there is nothing beyond either edge — the cue MUST be absent here or '
        + 'the transition below proves nothing')
        .toBe('');

      // Now a new child arrives. The effect enumerates children once, and its deps
      // ([collapsed, sorted.length]) do not move for conditional content like the
      // confidence sub-key. Only a MutationObserver sees this.
      const tall = document.createElement('div');
      tall.style.height = '300px';
      // The sheet body is a flex column, and a flex item with no content of its own shrinks
      // to fit, so a bare 300px div would never overflow it. Real sheet content cannot
      // shrink below its content; this child must not either.
      tall.style.flexShrink = '0';
      tall.textContent = 'late arrival';
      body.appendChild(tall);
      await new Promise((r) => setTimeout(r, 120));

      expect(body.getAttribute('data-scroll'),
        'content now overflows below; a cue fixed at setup time would still read empty')
        .toBe('bottom');

      tall.remove();
      await new Promise((r) => setTimeout(r, 120));
      expect(body.getAttribute('data-scroll'),
        'and removing it must take the cue away again — the observer works in both directions')
        .toBe('');
    } finally {
      h.cleanup();
    }
  });

  it('midway through, BOTH edges are cued', async () => {
    const h = await mountMapView();
    try {
      const { body } = await parts(h.root);
      body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) / 2);
      body.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 60));
      expect(body.getAttribute('data-scroll'),
        'content above AND below must cue both edges')
        .toBe('top bottom');
      // The combined selector is a separate exact-match rule; if it were written with ~=
      // the two single-edge rules would both match here and the cascade would silently
      // drop one end.
      expect(getComputedStyle(body).maskImage, 'the two-ended mask must resolve').not.toBe('none');
    } finally {
      h.cleanup();
    }
  });
});

