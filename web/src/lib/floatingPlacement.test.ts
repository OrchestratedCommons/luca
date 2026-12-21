// SPDX-License-Identifier: Apache-2.0
//
// The shared floating placement rule, as a pure function: ONE rule behind the row menu (RowMenu.tsx)
// and the map's floating hints (FloatingHint.tsx). jsdom reports zero-sized rects and applies no
// CSS, so the rule is asserted directly here and the portalled render is asserted in
// FloatingHint.test.tsx.

import { describe, expect, it } from 'vitest';
import {
  FLOATING_EDGE_PX,
  FLOATING_GAP_PX,
  FLOATING_MIN_WIDTH_REM,
  FLOATING_ROOT_FONT_PX,
  floatingMinWidth,
  placeFloating,
} from './floatingPlacement';

const viewport = { width: 1280, height: 800 };
const hint = { width: 240, height: 60 };
const minWidth = floatingMinWidth(viewport.width);

describe('floatingMinWidth', () => {
  it('is the readable 18rem on a desktop viewport', () => {
    expect(FLOATING_MIN_WIDTH_REM * FLOATING_ROOT_FONT_PX).toBe(288);
    expect(minWidth).toBe(288);
  });

  it('never exceeds the viewport minus both edge gutters (390 px phone)', () => {
    // 18rem (288) still fits a 390 px phone with the gutter on both sides...
    expect(floatingMinWidth(390)).toBe(288);
    // ...and only a viewport narrower than 288 + 16 falls back to the viewport-minus-gutters width.
    expect(floatingMinWidth(300)).toBe(284);
  });
});

describe('placeFloating', () => {
  it('opens below a mid-screen anchor, left-aligned, at the readable minimum width', () => {
    const anchor = { top: 100, bottom: 124, left: 400, right: 428 };
    const placed = placeFloating(anchor, { width: 120, height: 60 }, viewport, { minWidth });
    expect(placed.placement).toBe('below');
    expect(placed.top).toBe(124 + FLOATING_GAP_PX);
    expect(placed.left).toBe(400);
    // narrower than the minimum: the width is raised to it, never squeezed
    expect(placed.width).toBe(minWidth);
  });

  it('stays inside the viewport for an anchor at the RIGHT edge (shifted, not shrunk)', () => {
    const anchor = { top: 200, bottom: 224, left: 1250, right: 1276 };
    const placed = placeFloating(anchor, { width: 300, height: 60 }, viewport, { minWidth });
    expect(placed.left + placed.width).toBeLessThanOrEqual(viewport.width - FLOATING_EDGE_PX);
    expect(placed.left).toBeGreaterThanOrEqual(FLOATING_EDGE_PX);
    expect(placed.width).toBeGreaterThanOrEqual(minWidth);
  });

  it('flips above an anchor at the BOTTOM edge', () => {
    const anchor = { top: 770, bottom: 794, left: 600, right: 628 };
    const placed = placeFloating(anchor, hint, viewport, { minWidth });
    expect(placed.placement).toBe('above');
    expect(placed.top).toBe(anchor.top - FLOATING_GAP_PX - hint.height);
    expect(placed.top).toBeGreaterThanOrEqual(FLOATING_EDGE_PX);
    expect(placed.top + hint.height).toBeLessThanOrEqual(viewport.height - FLOATING_EDGE_PX);
  });

  it('keeps a readable width and the 8 px gutter on a 390 px phone with an edge anchor', () => {
    const phone = { width: 390, height: 844 };
    const phoneMin = floatingMinWidth(phone.width);
    const anchor = { top: 300, bottom: 324, left: 360, right: 388 };
    const placed = placeFloating(anchor, { width: 240, height: 60 }, phone, { minWidth: phoneMin });
    expect(placed.width).toBeGreaterThanOrEqual(phoneMin);
    expect(placed.left).toBeGreaterThanOrEqual(FLOATING_EDGE_PX);
    expect(placed.left + placed.width).toBeLessThanOrEqual(phone.width - FLOATING_EDGE_PX);
  });

  it('clamps a panel taller than the room above and below into the viewport', () => {
    const anchor = { top: 20, bottom: 44, left: 400, right: 428 };
    const placed = placeFloating(anchor, { width: 240, height: 900 }, viewport, { minWidth });
    expect(placed.top).toBe(FLOATING_EDGE_PX);
  });

  it('right-aligns when asked (the row menu keeps its own alignment)', () => {
    const anchor = { top: 100, bottom: 124, left: 800, right: 828 };
    const placed = placeFloating(anchor, hint, viewport, { align: 'end', minWidth: 0 });
    expect(placed.left).toBe(anchor.right - hint.width);
    expect(placed.width).toBe(hint.width);
  });
});
