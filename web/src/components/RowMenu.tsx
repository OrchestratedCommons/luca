// SPDX-License-Identifier: Apache-2.0
//
// The ONE per-row "..." action menu surface. A table row's menu used to render INSIDE the table's
// overflow container (`.lists-table-container { overflow-x: auto }`, whose vertical axis computes to
// `auto` as well), so with few rows the menu was clipped by the container's bottom edge and the
// container grew a scrollbar instead of the menu showing.
//
// This module owns the fix in one place:
//   - the menu is PORTALED to <body> (React's `createPortal`, the mechanism MapClearDialog already
//     uses), so no table's overflow container can clip it;
//   - it is placed `position: fixed` from the anchor's rect: below the anchor normally, flipped
//     ABOVE it when it would fall off the bottom edge, and shifted left when it would run off the
//     right one, always keeping `ROW_MENU_EDGE_PX` from the viewport edges (a phone at 390 px).
//
// Keyboard is unchanged: the items are ordinary buttons in a `role="menu"`, so Tab/Enter work as
// they always have, and Escape closes the menu and returns focus to the anchor (the "..." button),
// which is where focus was before opening.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FLOATING_EDGE_PX, FLOATING_GAP_PX, placeFloating } from '../lib/floatingPlacement';

/** Gap kept between the menu and the viewport edge. */
export const ROW_MENU_EDGE_PX = FLOATING_EDGE_PX;
/** Gap kept between the anchor and the menu. */
export const ROW_MENU_GAP_PX = FLOATING_GAP_PX;

/** The anchor's rect fields the placement reads (a `DOMRect` satisfies this). */
export interface RowMenuAnchorRect {
  top: number;
  bottom: number;
  right: number;
}

/** The menu's measured size. */
export interface RowMenuSize {
  width: number;
  height: number;
}

/** The viewport the menu must stay inside. */
export interface RowMenuViewport {
  width: number;
  height: number;
}

export interface RowMenuPlacement {
  top: number;
  left: number;
  /** `above` when the menu was flipped over the anchor to stay on screen. */
  placement: 'below' | 'above';
}

/**
 * The pure placement rule: below the anchor, flipped above when the menu would overflow the bottom
 * edge (and there is room above), right-aligned to the anchor, then clamped into the viewport. Every
 * value is a viewport pixel, matching `position: fixed`.
 */
export function placeRowMenu(anchor: RowMenuAnchorRect, size: RowMenuSize, viewport: RowMenuViewport): RowMenuPlacement {
  // The rule itself lives in `lib/floatingPlacement.ts` and is SHARED with the map's floating
  // hints (components/FloatingHint.tsx). The menu keeps its own two choices: it is right-aligned to
  // the anchor (the "..." sits in the table's last column) and it states no minimum width (its CSS
  // min-width is 110px), so the shared rule reproduces its placement exactly.
  const placed = placeFloating(
    // the menu right-aligns, so it reads only the anchor's right edge; `left` is unused here.
    // Each edge is read by name: a real `DOMRect` keeps its edges as prototype getters, so an object
    // spread (`{ ...anchor }`) copies none of them and the placement came out NaN (menu off screen).
    { top: anchor.top, bottom: anchor.bottom, left: anchor.right, right: anchor.right },
    size,
    viewport,
    { align: 'end', minWidth: 0 },
  );
  return { top: placed.top, left: placed.left, placement: placed.placement };
}

export interface RowMenuProps {
  /** The control the menu is anchored to; also where Escape returns focus. */
  anchor: HTMLElement | null;
  /** Closes the menu. The caller owns the open state; the items' handlers close it themselves. */
  onClose: () => void;
  /** The `role="menuitem"` buttons. Same items and handlers as before the portal. */
  children: React.ReactNode;
}

const RowMenu: React.FC<RowMenuProps> = ({ anchor, onClose, children }) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<RowMenuPlacement | null>(null);

  const measure = useCallback(() => {
    const el = menuRef.current;
    if (!anchor || !el) return;
    setPlacement(
      placeRowMenu(
        anchor.getBoundingClientRect(),
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [anchor]);

  // Measure once the menu is in the DOM (a layout effect: the first paint is already placed).
  useLayoutEffect(() => {
    measure();
  }, [measure]);

  // A scroll or resize while the menu is open would leave a fixed menu behind its anchor: re-place it.
  // Capture-phase scroll catches the table container's own scrolling, not just the document's.
  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);

  // Escape closes and returns focus to the anchor. Focus never left the anchor on open (the items
  // are reached with Tab), so this is the one path that has to move it back.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
      anchor?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [anchor, onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      className="row-menu"
      role="menu"
      data-placement={placement?.placement ?? 'below'}
      // hidden only for the one measuring render; `visibility` keeps it measurable (display:none would not)
      style={placement ? { top: placement.top, left: placement.left } : { visibility: 'hidden' }}
    >
      {children}
    </div>,
    document.body,
  );
};

export default RowMenu;
