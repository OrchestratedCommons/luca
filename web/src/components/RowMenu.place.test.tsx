// SPDX-License-Identifier: Apache-2.0
//
// The placement rule behind the row menu, as a pure function: a menu anchored to a "..." in a table
// opens BELOW the anchor, flips ABOVE it when it would fall off the bottom of the viewport, and is
// shifted left when right-aligning it to the anchor would run it off the right edge — always keeping
// the edge gap. jsdom reports zero-sized rects, so the rendered placement cannot be asserted there;
// the rule is asserted directly, and the portal/Escape behaviour is asserted in
// ListsTable.rowMenu.test.tsx.

import { describe, expect, it } from 'vitest';
import { placeRowMenu, ROW_MENU_EDGE_PX, ROW_MENU_GAP_PX } from './RowMenu';

const viewport = { width: 1024, height: 768 };
const menu = { width: 160, height: 140 };

describe('placeRowMenu', () => {
  it('opens below the anchor when there is room', () => {
    const anchor = { top: 100, bottom: 124, right: 900 };
    expect(placeRowMenu(anchor, menu, viewport)).toEqual({
      top: 124 + ROW_MENU_GAP_PX,
      left: 900 - menu.width,
      placement: 'below',
    });
  });

  it('flips above the anchor when the menu would overflow the bottom edge', () => {
    // a 1-row table near the bottom of the screen: below would need 768-8 px of room
    const anchor = { top: 700, bottom: 724, right: 900 };
    const placed = placeRowMenu(anchor, menu, viewport);
    expect(placed.placement).toBe('above');
    expect(placed.top).toBe(anchor.top - ROW_MENU_GAP_PX - menu.height);
    expect(placed.top + menu.height).toBeLessThanOrEqual(viewport.height - ROW_MENU_EDGE_PX);
  });

  it('shifts left to stay on screen when the anchor is at the right edge (390 px phone)', () => {
    const phone = { width: 390, height: 844 };
    const anchor = { top: 300, bottom: 324, right: 388 };
    const placed = placeRowMenu(anchor, menu, phone);
    expect(placed.left).toBe(phone.width - ROW_MENU_EDGE_PX - menu.width);
    expect(placed.left).toBeGreaterThanOrEqual(ROW_MENU_EDGE_PX);
    expect(placed.left + menu.width).toBeLessThanOrEqual(phone.width - ROW_MENU_EDGE_PX);
  });

  it('keeps the menu inside the viewport when it is taller than the room below and above', () => {
    const tall = { width: 160, height: 800 };
    const anchor = { top: 20, bottom: 44, right: 900 };
    const placed = placeRowMenu(anchor, tall, viewport);
    expect(placed.top).toBe(ROW_MENU_EDGE_PX);
  });

  it('places from a DOMRect-like anchor whose edges are prototype getters (an object spread copies none)', () => {
    // Mirrors a browser DOMRect: the edges live on the prototype, not on the instance.
    class GetterRect {
      constructor(private x: number, private y: number, private w: number, private h: number) {}
      get top() { return this.y; }
      get bottom() { return this.y + this.h; }
      get left() { return this.x; }
      get right() { return this.x + this.w; }
    }
    const anchor = new GetterRect(700, 100, 35, 24); // right 735, bottom 124
    expect('top' in { ...anchor }).toBe(false); // the trap the placement used to fall into
    const placed = placeRowMenu(anchor, menu, viewport);
    expect(placed).toEqual({ top: 124 + ROW_MENU_GAP_PX, left: 735 - menu.width, placement: 'below' });
  });
});
