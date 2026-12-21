// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { dataTableCss, listsTableCss, mapLayersCss, mapLayersTsx, mapViewCss, selectorBlocks } from './MapLayers.css.testSupport';

describe('map-key label wrap CSS', () => {
  const labelBlocks = selectorBlocks(mapLayersCss, '.map-key-label');
  const baseLabelBlock = labelBlocks.find((block) => /flex:\s*0\s+0\s+140px/.test(block));

  it('base .map-key-label keeps fixed basis and adds wrapping guards', () => {
    expect(labelBlocks.length).toBeGreaterThanOrEqual(2);
    expect(baseLabelBlock, 'base .map-key-label block not found').toBeTruthy();
    expect(baseLabelBlock!).toMatch(/min-width:\s*0/);
    expect(baseLabelBlock!).toMatch(/overflow-wrap:\s*anywhere/);
    expect(baseLabelBlock!).toMatch(/word-break:\s*break-word/);
  });

  it('width contract unchanged — 140px flex basis is still present', () => {
    expect(baseLabelBlock).toMatch(/flex:\s*0\s+0\s+140px/);
  });

  it('base .map-key panel rule still declares min-width: 280px', () => {
    const panelBlocks = selectorBlocks(mapLayersCss, '.map-key');
    expect(panelBlocks.length).toBeGreaterThan(0);
    expect(panelBlocks[0]).toMatch(/min-width:\s*280px/);
    // The width contract is preserved as the first declaration and,
    // load-bearing, the clamped second declaration is also present. Asserting only
    // min-width:280px would go green on a superseded declaration while the effective
    // value is something else, a green that says nothing about the live layout.
    expect(panelBlocks[0]).toMatch(
      /min-width:\s*min\(280px,\s*calc\(100%\s*-\s*var\(--map-key-control-gutter\)\)\)/,
    );
  });
});

// The Map Key panel is right-pinned inside .map-container and must never reach the
// Leaflet zoom control column at the map's top-left. The fix is a container-relative
// clamp. jsdom computes no layout, so the automated witness is an arithmetic
// geometry invariant computed from the declared CSS values; the pixel-level
// check is a measured visual check at named widths.
describe('map-key/zoom-control overlap clamp', () => {
  const panelBlock = selectorBlocks(mapLayersCss, '.map-key')[0];

  it('positive control — the matched block is the real .map-key rule', () => {
    expect(selectorBlocks(mapLayersCss, '.map-key').length).toBeGreaterThan(0);
    expect(panelBlock).toBeTruthy();
    expect(panelBlock).toMatch(/right:\s*8px/);
  });

  it('base .map-key declares max-width clamped by the gutter', () => {
    expect(panelBlock).toMatch(
      /max-width:\s*calc\(100%\s*-\s*var\(--map-key-control-gutter\)\)/,
    );
  });

  it('a second min-width is clamped by the same calc(100% - var(--map-key-control-gutter))', () => {
    const minWidthDecls = panelBlock.match(/min-width:\s*[^;]+;/g) ?? [];
    // one preserved 280px contract + one clamped declaration
    expect(minWidthDecls.length).toBe(2);
    expect(panelBlock).toMatch(
      /min-width:\s*min\(280px,\s*calc\(100%\s*-\s*var\(--map-key-control-gutter\)\)\)/,
    );
  });

  it('gutter − right ≥ 40 + 16 — the leftmost left edge clears the zoom column at any width', () => {
    const gutter = Number(panelBlock.match(/--map-key-control-gutter:\s*(\d+)px/)?.[1]);
    const right = Number(panelBlock.match(/right:\s*(\d+)px/)?.[1]);
    expect(Number.isFinite(gutter)).toBe(true);
    expect(Number.isFinite(right)).toBe(true);
    // zoom-control right edge ≈40px (leaflet.css margin-left:10px + 26/30px width) + clearance
    expect(gutter - right).toBeGreaterThanOrEqual(40 + 16);
  });

  it('the mobile hole is closed — no 100vw in any .map-key width declaration', () => {
    const blocks = selectorBlocks(mapLayersCss, '.map-key');
    for (const block of blocks) {
      for (const line of block.split('\n')) {
        if (/min-width|max-width/.test(line)) {
          expect(line).not.toMatch(/100vw/);
        }
      }
    }
    // and the viewport-relative mobile rule itself is gone
    expect(mapLayersCss).not.toMatch(
      /@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*\.map-key\s*\{/,
    );
  });
});

// The panel must not be stretched by any bare text block's intrinsic width. The
// width:0 + min-width:100% pair is what achieves that; overflow-wrap alone does not,
// because .map-key has no width constraint above the 480px media query.
describe('map-key text blocks are removed from the panel intrinsic width', () => {
  for (const selector of ['.map-key-confidence-disclosure']) {
    it(`${selector} declares width:0 + min-width:100% + overflow-wrap`, () => {
      const blocks = selectorBlocks(mapLayersCss, selector);
      expect(blocks.length, `${selector} has no rule in MapLayers.css`).toBeGreaterThan(0);
      const body = blocks.join('\n');
      expect(body).toMatch(/width:\s*0\s*;/);
      expect(body).toMatch(/min-width:\s*100%\s*;/);
      expect(body).toMatch(/overflow-wrap:\s*anywhere\s*;/);
    });
  }

  it('overflow-wrap alone would not satisfy the requirement - the width pair is present', () => {
    const body = selectorBlocks(mapLayersCss, '.map-key-confidence-disclosure').join('\n');
    expect(body).toMatch(/min-width:\s*100%/);
  });
});

function expectTierValue(block: string | undefined, token: string): number {
  expect(block, '.map-content block not found').toBeTruthy();
  const match = block!.match(new RegExp(`${token}:\\s*(\\d+)`));
  expect(match, `missing ${token} tier token`).toBeTruthy();
  return Number(match![1]);
}

describe('mobile batch CSS witnesses', () => {
  it('map header controls can wrap below desktop and reset at 720px+', () => {
    const controlsBlocks = selectorBlocks(mapViewCss, '.map-header-controls');
    expect(controlsBlocks.length).toBeGreaterThan(0);
    expect(controlsBlocks.join('\n')).toMatch(/flex-wrap:\s*wrap\s*;/);
    expect(controlsBlocks.join('\n')).toMatch(/width:\s*100%\s*;/);

    expect(mapViewCss).toMatch(
      /@media\s*\(min-width:\s*720px\)\s*\{[\s\S]*\.map-header-controls\s*\{[\s\S]*width:\s*auto\s*;/,
    );
  });

  it('modal tier scale keeps map key + statuses above modal-scoped leaflet controls and above the map pane floor', () => {
    const mapContentBlock = selectorBlocks(mapViewCss, '.map-content')[0];
    const surfaceTier = expectTierValue(mapContentBlock, '--mapview-z-surface');
    const controlsTier = expectTierValue(mapContentBlock, '--mapview-z-controls');
    const statusTier = expectTierValue(mapContentBlock, '--mapview-z-status');
    const panelsTier = expectTierValue(mapContentBlock, '--mapview-z-overlay-panels');
    const chromeTier = expectTierValue(mapContentBlock, '--mapview-z-modal-chrome');

    expect(controlsTier).toBeGreaterThan(surfaceTier);
    expect(statusTier).toBeGreaterThan(controlsTier);
    expect(panelsTier).toBeGreaterThan(controlsTier);
    expect(chromeTier).toBeGreaterThan(panelsTier);

    expect(mapViewCss).toMatch(
      /\.map-content\s+\.leaflet-map-pane[\s\S]*z-index:\s*var\(--mapview-z-surface\)\s*;/,
    );
    expect(mapViewCss).toMatch(
      /\.map-content\s+\.leaflet-control[\s\S]*z-index:\s*var\(--mapview-z-controls\)\s*;/,
    );

    const mapKeyBlock = selectorBlocks(mapLayersCss, '.map-key')[0];
    expect(mapKeyBlock).toMatch(/z-index:\s*900\s*;/);
    expect(mapKeyBlock).toMatch(/z-index:\s*var\(--mapview-z-overlay-panels,\s*900\)\s*;/);

    const statusBlock = selectorBlocks(mapViewCss, '.map-grid-status')[0];
    expect(statusBlock).toMatch(/z-index:\s*var\(--mapview-z-status\)\s*;/);
  });

  it('close button hit area reaches 44x44 at narrow widths', () => {
    expect(mapViewCss).toMatch(
      /@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*\.close-button\s*\{[\s\S]*min-width:\s*44px\s*;[\s\S]*min-height:\s*44px\s*;/,
    );
  });

  it('ListsTable adds horizontal scroll and both table containers record one shared pattern decision', () => {
    const listsContainer = selectorBlocks(listsTableCss, '.lists-table-container')[0];
    expect(listsContainer).toMatch(/overflow-x:\s*auto\s*;/);

    expect(listsTableCss).toContain('Mobile table pattern');
    expect(dataTableCss).toContain('Mobile table pattern');
  });
});

// The boundary halo render and its CSS are removed.
// The selection halo glow is kept, fed by var(--luc-halo-color).
describe('boundary halo removal + selection glow var', () => {
  it('.map-aoi-boundary-halo no longer exists in MapLayers.css', () => {
    expect(mapLayersCss).not.toContain('.map-aoi-boundary-halo');
  });

  it('selection halo glow still uses drop-shadow, now via the inline hue var', () => {
    expect(mapLayersCss).toContain('.map-selection-halo--option-a');
    expect(mapLayersCss).toContain('.map-selection-halo--option-b');
    expect(mapLayersCss).toContain('.map-selection-halo--option-c');
    for (const block of [
      '.map-selection-halo--option-a',
      '.map-selection-halo--option-b',
      '.map-selection-halo--option-c',
    ]) {
      const css = selectorBlocks(mapLayersCss, block).join('\n');
      expect(css).toMatch(/drop-shadow/);
      expect(css).toMatch(/var\(--luc-halo-color\)/);
      expect(css).not.toMatch(/#ffd400|#c6ec6a|#ffffff/); // no hardcoded hex in the glow
    }
  });

  it('the Style sheet control rules exist, and the retired pop-up palette rules are gone', () => {
    expect(mapLayersCss).toContain('.map-style-controls');
    expect(mapLayersCss).toContain('.map-style-pick');
    expect(mapLayersCss).toContain('.map-style-picks-edit');
    expect(mapLayersCss).not.toContain('.map-key-palette');
  });
});

// ── .map-layers-empty's literal bottom:8px is dead only while the pair holds ──
// MapLayers.css:535 gives .map-layers-empty a literal `bottom: 8px`; .map-composite-downsampled
// declares the lane later (:572) and wins on equal specificity. That is why the literal is dead.
// It is dead only because MapLayers.tsx renders the two classes together. If .map-layers-empty is
// ever used alone it paints at 8px, which is the chip lane's fallback offset, so it would collide
// with that lane. The token oracle above cannot see this: it reads token
// declarations, and this is a selector-level collision. So pin the invariant the safety rests on.
describe('.map-layers-empty never renders without its lane-owning sibling', () => {
  it('every .map-layers-empty usage also carries .map-composite-downsampled', () => {
    const uses = [...mapLayersTsx.matchAll(/className\s*=\s*"([^"]*\bmap-layers-empty\b[^"]*)"/g)];
    expect(uses.length, '.map-layers-empty must be used at least once, or this guard is vacuous').toBeGreaterThan(0);
    for (const [, cls] of uses) {
      expect(cls, `"${cls}" carries .map-layers-empty without .map-composite-downsampled, so it paints at the dead literal 8px`)
        .toMatch(/\bmap-composite-downsampled\b/);
    }
  });

  it('NEGATIVE CONTROL — the matcher would catch an unpaired usage', () => {
    const bad = [...'<div className="map-layers-empty other">'.matchAll(/className\s*=\s*"([^"]*\bmap-layers-empty\b[^"]*)"/g)];
    expect(bad.length).toBe(1);
    expect(bad[0][1]).not.toMatch(/\bmap-composite-downsampled\b/);
  });
});

describe('the map-key scroll cue is declared with EXACT-MATCH selectors', () => {
  // Comment-stripped: the prose explaining a selector
  // contains the selector, and the `~=` assertion below would otherwise match its own rationale.
  const css = mapLayersCss.replace(/\/\*[\s\S]*?\*\//g, ' ');
  // `data-scroll` takes exactly four values: '', 'top', 'bottom', 'top bottom'. The two-ended case
  // needs its own rule.
  // With `~=` the two single-edge rules would both match 'top bottom' and the cascade would
  // silently drop one end: no error, no warning, just a panel that stops cueing one of its edges
  // in the one state where both are true. This pins the shape, not the intent.
  const EXACT = [
    '.map-key-body[data-scroll="bottom"]',
    '.map-key-body[data-scroll="top"]',
    '.map-key-body[data-scroll="top bottom"]',
  ];
  for (const sel of EXACT) {
    it(`${sel} is declared, with a mask`, () => {
      const i = css.indexOf(sel);
      expect(i, `${sel} must be declared`).toBeGreaterThan(-1);
      const block = css.slice(i, css.indexOf('}', i));
      expect(block, `${sel} must carry a mask-image`).toMatch(/mask-image:[\s]*linear-gradient/);
    });
  }

  it('no ~= attribute selector is used on data-scroll — that is the cascade trap this avoids', () => {
    expect(css).not.toMatch(/\[data-scroll~=/);
  });

  it('the scroll lives on the BODY, and the panel does not scroll', () => {
    // The header carries the collapse control; a scrolling panel takes it out of reach exactly when
    // the key is most cramped.
    const i = css.indexOf('.map-container--reserved-bottom-lane .map-key .map-key-body');
    expect(i, 'the body scroller rule must be declared').toBeGreaterThan(-1);
    const block = css.slice(i, css.indexOf('}', i));
    expect(block).toMatch(/overflow-y:\s*auto/);
    // min-height:0 is load-bearing: without it a grid item refuses to shrink below its content and
    // the box NEVER scrolls, so the cue would be permanently absent and every rule above inert.
    expect(block, 'min-height:0 is what allows the grid item to shrink and therefore to scroll')
      .toMatch(/min-height:\s*0/);
  });
});

describe('Phase 2 Teal chrome focus rings in MapLayers.css', () => {
  function firstBlock(selector: string): string {
    const blocks = selectorBlocks(mapLayersCss, selector);
    expect(blocks.length, `${selector} has no rule`).toBeGreaterThan(0);
    return blocks[0];
  }

  function expectRing(block: string): void {
    expect(block).toMatch(/outline:\s*none\s*;/);
    expect(block).toMatch(/box-shadow:\s*0 0 0 2px #fff,\s*0 0 0 4px var\(--luc-chrome\)/);
  }

  it('listed focus rings use the two-layer chrome ring', () => {
    expectRing(firstBlock('.basemap-selector-toggle:focus-visible'));
    expectRing(firstBlock('.map-style-picks-edit:focus-visible'));
    expectRing(firstBlock('.map-key-template-filename-input:focus-visible'));
    expectRing(firstBlock('.map-composite-downsampled-dismiss:focus-visible'));
    expectRing(firstBlock('.map-composite-downsampled-restore:focus-visible'));
  });

  it('unlisted grouped controls keep their original focus outline (negative control)', () => {
    for (const selector of [
      '.map-key-collapse-btn:focus-visible',
      '.map-key-subkey-toggle:focus-visible',
      '.map-style-pick:focus-visible',
      '.map-key-template-row button:focus-visible',
    ]) {
      const block = firstBlock(selector);
      expect(block, selector).toMatch(/outline:\s*2px solid var\(--luc-chrome\)\s*;/);
      expect(block, selector).not.toMatch(/box-shadow/);
    }
  });

  it('the listed rings keep a visible outline in forced-colors mode', () => {
    const at = mapLayersCss.indexOf('@media (forced-colors: active)');
    expect(at).toBeGreaterThan(-1);
    const block = mapLayersCss.slice(at);
    for (const selector of [
      '.basemap-selector-toggle:focus-visible',
      '.map-style-picks-edit:focus-visible',
      '.map-key-template-filename-input:focus-visible',
      '.map-composite-downsampled-dismiss:focus-visible',
      '.map-composite-downsampled-restore:focus-visible',
    ]) {
      expect(block, selector).toContain(selector);
    }
    expect(block).toMatch(/outline:\s*2px solid CanvasText\s*;/);
  });
});
