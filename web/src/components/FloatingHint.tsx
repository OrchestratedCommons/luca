// SPDX-License-Identifier: Apache-2.0
//
// Idea source: `components/RowMenu.tsx` (ROW/MENU1, 78d0cb5) — a portal to <body> plus
// `position: fixed` placement from the anchor's rect, measured in a layout effect and re-measured on
// scroll/resize. This component reuses that shape for the map's pop-ups through the SAME placement
// rule, now extracted to `lib/floatingPlacement.ts` (no second placement mechanism).
//
// Why the map needed it: every map hint used to be absolutely positioned INSIDE the map container.
// Near the right edge the shrink-to-fit width collapsed to the few pixels left of the anchor, so the
// text wrapped one to three characters per line ("Not / map / ped / : ..."), and the panel was
// clipped by the map's box. Portalled and viewport-placed, a hint may extend over the modal edge,
// never goes below the readable minimum width, and shifts (never shrinks) near a phone's edge.
//
// Wrapping is stated here, not inherited: `overflow-wrap: normal` and `word-break: normal`, so a
// word is never broken inside itself (see `styles/FloatingHint.css`).

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  placeFloating,
  floatingMinWidth,
  type FloatingPlacement,
  type FloatingRect,
} from '../lib/floatingPlacement';
import '../styles/FloatingHint.css';

/** A hint anchor: an element (a map control button) or a viewport point (the pointer). */
export type HintAnchor = Element | { x: number; y: number } | null;

function rectOf(anchor: HintAnchor): FloatingRect | null {
  if (!anchor) return null;
  if (anchor instanceof Element) {
    const r = anchor.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }
  // A point anchor (the pointer over a map cell): a zero-size rect at that viewport position.
  return { top: anchor.y, bottom: anchor.y, left: anchor.x, right: anchor.x };
}

/** The anchor a hint is shown for, with the text it carries (so one hook serves many buttons). */
export interface HintState {
  el: HTMLElement;
  label: string;
  /** Opened by a finger: there is no pointer left hovering to close it, so it closes on a timer. */
  touch?: boolean;
}

/** How long a hint opened by a tap stays up: long enough to read a control's name, then gone. */
export const TOUCH_HINT_MS = 1500;
/** A focus this soon after a press on the same element came from that press, not from the keyboard. */
const PRESS_FOCUS_MS = 700;

/**
 * The one hover/focus trigger for a group of hint buttons. `hintProps(label)` spreads onto the
 * button; pointer-enter/focus opens that button's hint, pointer-leave/blur closes it. Taps keep doing
 * whatever the button already did.
 *
 * Three closes that leave/blur alone do not give, all needed on a phone and the second on a desktop too:
 *  - a press ANYWHERE ELSE closes the hint. After a tap the button keeps focus and no pointer ever
 *    "leaves" it, so dragging the map left the hint ("Zoom in") stranded over the map;
 *  - a mouse press ON the button closes it: the press is the answer to the hint, and a chip that
 *    opens a panel would otherwise keep its hint drawn across that panel;
 *  - a hint opened by a finger closes itself after `TOUCH_HINT_MS`.
 * Focus opens the hint only when it did not come from a press (keyboard focus): the focus a tap or a
 * click leaves behind is what kept the hint open.
 */
export function useFloatingHintAnchor() {
  const [hint, setHint] = useState<HintState | null>(null);
  const lastPress = useRef<{ el: EventTarget | null; at: number }>({ el: null, at: 0 });

  useEffect(() => {
    if (!hint) return undefined;
    const { el, touch } = hint;
    const close = () => setHint((h) => (h && h.el === el ? null : h));
    const onPress = (e: PointerEvent) => {
      const inside = e.target instanceof Node && el.contains(e.target);
      // A finger's press on the button arrives right after the enter that opened the hint: keep it
      // (the timer closes it). Everything else — a press elsewhere, a mouse press on the button — closes.
      if (inside && e.pointerType === 'touch') return;
      close();
    };
    window.addEventListener('pointerdown', onPress, true);
    const timer = touch ? window.setTimeout(close, TOUCH_HINT_MS) : undefined;
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [hint]);

  const hintProps = (label: string) => ({
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) =>
      setHint({ el: e.currentTarget, label, touch: e.pointerType === 'touch' }),
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) =>
      setHint((h) => (h && h.el === e.currentTarget ? null : h)),
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      lastPress.current = { el: e.currentTarget, at: Date.now() };
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      const press = lastPress.current;
      if (press.el === e.currentTarget && Date.now() - press.at < PRESS_FOCUS_MS) return;
      setHint({ el: e.currentTarget, label });
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) =>
      setHint((h) => (h && h.el === e.currentTarget ? null : h)),
  });
  return { hint, hintProps, setHint };
}

export interface FloatingHintProps {
  /** What to sit beside: an element's rect or a viewport point. `null` renders nothing. */
  anchor: HintAnchor;
  /** Presentation class (the caller keeps its own look). `floating-hint` is always applied. */
  className?: string;
  role?: string;
  id?: string;
  'data-vizgrid-tooltip'?: string;
  'data-hint'?: string;
  /** Readable minimum width in rem. Defaults to the shared 18rem rule. */
  minWidthRem?: number;
  children: React.ReactNode;
}

/**
 * A pop-up that floats beside its anchor, outside every clipping box, readable at any width.
 * `pointer-events: none` (set in CSS) keeps it out of the way of the hover that opened it.
 */
const FloatingHint: React.FC<FloatingHintProps> = ({
  anchor,
  className,
  role = 'tooltip',
  id,
  minWidthRem,
  children,
  ...dataProps
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<FloatingPlacement | null>(null);
  const anchorRect = rectOf(anchor);
  // The anchor's numbers, not the object: a point anchor is re-created every render, so keying the
  // measurement on the object's identity would re-place (and re-render) forever.
  const { top: anchorTop, bottom: anchorBottom, left: anchorLeft, right: anchorRight } = anchorRect ?? {};

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el || anchorTop == null || anchorBottom == null || anchorLeft == null || anchorRight == null) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    setPlacement(
      placeFloating(
        { top: anchorTop, bottom: anchorBottom, left: anchorLeft, right: anchorRight },
        { width: el.offsetWidth, height: el.offsetHeight },
        viewport,
        { minWidth: floatingMinWidth(viewport.width, minWidthRem) },
      ),
    );
  }, [anchorTop, anchorBottom, anchorLeft, anchorRight, minWidthRem]);

  // Measure once in the DOM: a layout effect, so the first paint is already placed.
  useLayoutEffect(() => {
    measure();
  }, [measure]);

  // A fixed panel would otherwise stay behind its anchor on scroll/resize (capture phase catches a
  // scrolling map container too, not just the document).
  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);

  if (!anchorRect || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={ref}
      id={id}
      role={role}
      className={className ? `floating-hint ${className}` : 'floating-hint'}
      data-placement={placement?.placement ?? 'below'}
      {...dataProps}
      style={placement ? { top: placement.top, left: placement.left, width: placement.width } : { visibility: 'hidden' }}
    >
      {children}
    </div>,
    document.body,
  );
};

export default FloatingHint;
