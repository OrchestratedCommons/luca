// SPDX-License-Identifier: Apache-2.0
//
// THE chip hint rule, in one place. Every chip on the map shows the haloed floating hint
// (`FloatingHint` with `map-control-hint`, `styles/FloatingHint.css`) instead of the native
// `title` box: hover and keyboard focus open it, leave and blur close it.
//
// The rule that is easy to get wrong is WHEN the hint is worth showing. In text mode the chip's
// label is already on screen, so a hint repeating it is noise; in glyph mode (the text span
// clipped to a sliver at phone width) or when the label is ellipsis-truncated, the hint is the
// only place the name appears. `chipTextHidden` is that one predicate.
//
// Extracted from `MapChipTab.tsx` (which re-exports `chipTextHidden`) so the three lower-left
// chips and the Cell detail warning triangle use the SAME rule rather than a second copy: a
// parallel implementation would drift the moment one of them changed, and the drift would be
// invisible until a user hovered the odd one out.

import React, { useLayoutEffect, useRef } from 'react';
import FloatingHint, { useFloatingHintAnchor } from '../FloatingHint';

/**
 * True when the chip's text label is not readable, so the hint is the only place the name appears:
 * the span is missing, clipped to a sliver (glyph mode), or ellipsis-truncated. In text mode the
 * label is already on screen, so a hint repeating it is redundant.
 */
export function chipTextHidden(span: HTMLElement | null): boolean {
  if (!span) return true;
  if (span.getBoundingClientRect().width <= 1) return true;
  return span.scrollWidth > span.clientWidth + 1;
}

export interface ChipHintHandlers {
  onPointerEnter: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerLeave: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onFocus: (e: React.FocusEvent<HTMLElement>) => void;
  onBlur: (e: React.FocusEvent<HTMLElement>) => void;
}

export interface ChipHint {
  /** Attach to the chip's `.map-chip-text` span: the predicate measures THIS element. */
  textRef: React.RefObject<HTMLSpanElement>;
  /** Spread onto the chip's button, composing with any handler it already owns. */
  hintHandlers: ChipHintHandlers;
  /** The hint itself — render it as a SIBLING of the button (never inside it: a button's content is its name). */
  hintNode: React.ReactNode;
}

/**
 * The chip hint: `{ textRef, hintHandlers, hintNode }`.
 *
 * Enter and focus open the hint only when the label is hidden (`chipTextHidden`) — or always, for
 * an icon-only control whose text span does not exist, which is what `opts.always` is for. Leave
 * and blur always close it, so a chip whose text collapses while the hint is open cannot leave the
 * hint stranded on screen.
 *
 * The hint reads the hook's CURRENT `label` on every render, and closes when that label is empty (or
 * the anchor element leaves the document): an open hint describes what the chip shows NOW, and it
 * must not outlive the control it points at.
 */
export function useChipHint(label?: string | null, opts?: { always?: boolean }): ChipHint {
  const { hint, hintProps, setHint } = useFloatingHintAnchor();
  const hp = hintProps(label ?? '');
  const textRef = useRef<HTMLSpanElement>(null);

  // Read at EVENT time, not at render time: the text span's measurements change with the surface's
  // chip mode (a resize re-renders nothing here), so a value captured in the render closure would be
  // the mode the chip had when it last rendered, not the mode the user is hovering in now.
  const open = () => opts?.always === true || chipTextHidden(textRef.current);

  // The shared trigger closes by comparing `e.currentTarget` inside a state UPDATER
  // (`setHint((h) => h.el === e.currentTarget ? null : h)`), and React runs a deferred updater after
  // the event has been dispatched — by then React has reset `currentTarget` to null. A chip that also
  // updates its own state in the same handler (a chip that opens its own popup on
  // hover) defers that updater, so the comparison fails and the hint is left stranded on screen. Hand
  // the trigger a snapshot carrying the element itself, which stays valid however late it runs.
  const withCurrentTarget = <E extends React.SyntheticEvent<HTMLElement>>(e: E) =>
    ({ currentTarget: e.currentTarget } as unknown as E);

  const hintHandlers: ChipHintHandlers = {
    onPointerEnter: (e) => { if (open()) hp.onPointerEnter(e); },
    onPointerLeave: (e) => hp.onPointerLeave(withCurrentTarget(e)),
    onPointerDown: (e) => hp.onPointerDown(e),
    onFocus: (e) => { if (open()) hp.onFocus(e); },
    onBlur: (e) => hp.onBlur(withCurrentTarget(e)),
  };

  // No stranded hint: the captured element is only the ANCHOR. If the anchor unmounts while the hint
  // is open (the Cell detail triangle disappears when its forced reason clears), no leave/blur event
  // ever reaches it, so the hint would stay on screen. A layout effect runs on every render while the
  // hint is open and closes it the moment the anchor is no longer connected; an empty label means the
  // control has nothing left to say, so the hint closes for the same reason.
  useLayoutEffect(() => {
    if (!hint) return;
    if (!label || !hint.el.isConnected) setHint(null);
  });

  // The label is rendered from the CURRENT argument, not from the one captured when the hint opened:
  // hover "Live zoom 16" and wheel-zoom to 17 and the open hint follows the number.
  const hintNode = (
    <FloatingHint anchor={hint?.el ?? null} className="map-control-hint" role="tooltip">
      {label}
    </FloatingHint>
  );

  return { textRef, hintHandlers, hintNode };
}
