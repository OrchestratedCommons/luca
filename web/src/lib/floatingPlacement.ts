// SPDX-License-Identifier: Apache-2.0
//
// Idea source: the placement rule ROWMENU1 (78d0cb5) wrote for the per-row "..." menu in
// `components/RowMenu.tsx` (portal + `position: fixed` + flip above the anchor + clamp to the
// viewport). This module EXTRACTS that rule so there is ONE placement mechanism, not a second one
// beside it: `RowMenu` now delegates its `placeRowMenu` here, and the map's floating hints
// (`components/FloatingHint.tsx`) call the same function.
//
// Why it had to be shared: the map's pop-ups were absolutely positioned INSIDE the map container,
// so the shrink-to-fit width was `container width - left`. An anchor near the right edge left a few
// pixels of room, and the browser then broke the text mid-word into a one-to-three-character column.
// Placing against the VIEWPORT (fixed) removes the clipping box; a stated minimum width removes the
// squeeze; `overflow-wrap: normal` / `word-break: normal` stop the mid-word breaks.
//
// The rule: below the anchor normally, flipped above it when it would fall off the bottom edge,
// left-aligned to the anchor (or right-aligned, as the row menu wants), shifted horizontally to stay
// on screen, never narrower than the minimum readable width, always `edge` px from the viewport edge.

/** Gap kept between a floating panel and the viewport edge (also the phone gutter). */
export const FLOATING_EDGE_PX = 8;
/** Gap kept between the anchor and the floating panel. */
export const FLOATING_GAP_PX = 4;
/** The readable minimum width, in rem, that a pop-up may never go below. */
export const FLOATING_MIN_WIDTH_REM = 18;
/** The root font size the rem minimum resolves against (the CSS default; jsdom has no layout). */
export const FLOATING_ROOT_FONT_PX = 16;

/** The anchor rect fields placement reads (a `DOMRect` satisfies this). */
export interface FloatingRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The floating panel's measured size. */
export interface FloatingSize {
  width: number;
  height: number;
}

/** The viewport the panel must stay inside. */
export interface FloatingViewport {
  width: number;
  height: number;
}

export interface FloatingOptions {
  /** Vertical gap between anchor and panel. */
  gap?: number;
  /** Gap kept from the viewport edge. */
  edge?: number;
  /** Horizontal alignment preference: `start` left-aligns to the anchor, `end` right-aligns. */
  align?: 'start' | 'end';
  /** Minimum width in px. Zero means "the panel's own width", never widened. */
  minWidth?: number;
}

export interface FloatingPlacement {
  top: number;
  left: number;
  /** The width the panel must be given (`>= minWidth`, and inside the viewport). */
  width: number;
  /** `above` when the panel was flipped over the anchor to stay on screen. */
  placement: 'below' | 'above';
}

/**
 * The readable minimum width for a viewport: 18rem, but never wider than the viewport allows with
 * the edge gutter on both sides. A phone at 390 px gets `min(288, 374) = 288` px.
 */
export function floatingMinWidth(viewportWidth: number, minWidthRem = FLOATING_MIN_WIDTH_REM): number {
  return Math.max(0, Math.min(minWidthRem * FLOATING_ROOT_FONT_PX, viewportWidth - 2 * FLOATING_EDGE_PX));
}

/**
 * Place a floating panel against the viewport. Every value returned is a viewport pixel, matching
 * `position: fixed`. Pure: no DOM access, so the rule is asserted directly in tests (jsdom reports
 * zero-sized rects).
 */
export function placeFloating(
  anchor: FloatingRect,
  size: FloatingSize,
  viewport: FloatingViewport,
  options: FloatingOptions = {},
): FloatingPlacement {
  const gap = options.gap ?? FLOATING_GAP_PX;
  const edge = options.edge ?? FLOATING_EDGE_PX;
  const align = options.align ?? 'start';

  // The width is stated, not inherited: a shrink-to-fit box would collapse to the room left of the
  // anchor and break words. Clamped to the viewport so a wide panel still fits a phone.
  const maxWidth = Math.max(edge, viewport.width - 2 * edge);
  const width = Math.max(options.minWidth ?? 0, Math.min(size.width, maxWidth));

  const below = anchor.bottom + gap;
  const above = anchor.top - gap - size.height;
  const flip = below + size.height > viewport.height - edge && above >= edge;
  // the last-resort clamp: a panel taller than the viewport still starts inside it
  const maxTop = Math.max(edge, viewport.height - edge - size.height);
  const top = flip ? above : Math.min(below, maxTop);

  const preferredLeft = align === 'end' ? anchor.right - width : anchor.left;
  const maxLeft = Math.max(edge, viewport.width - edge - width);
  // Shifted, never shrunk: an anchor near the right edge slides the panel left.
  const left = Math.min(Math.max(edge, preferredLeft), maxLeft);

  return { top, left, width, placement: flip ? 'above' : 'below' };
}
