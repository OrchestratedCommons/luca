// SPDX-License-Identifier: Apache-2.0
//
// Keyboard behaviour of an aria-modal overlay (the location drawer, the map overlays, the run-again dialog): focus
// moves into the overlay when it opens, Tab and Shift+Tab stay inside it, Escape closes it, and focus returns to the
// element that opened it when it closes. The same rules as SettingsDialog.tsx, as a hook for overlays that render
// their own markup. Only the topmost open overlay answers a key.
//
// Escape inside an overlay often belongs to something smaller first (a chip sheet, an info chip, a zoom panel).
// Those controls listen on document or window, after this overlay's listener, so the overlay waits until the key
// event has finished dispatching and closes only if none of them called `markEscapeHandled` (or preventDefault).

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
  'textarea:not([disabled])', 'summary', '[tabindex]:not([tabindex="-1"])',
].join(', ');

const handledEscapes = new WeakSet<Event>();

/** Called by a control inside an overlay that closes itself on Escape, so the same press does not also close the
 *  overlay. */
export function markEscapeHandled(e: Event): void {
  handledEscapes.add(e);
}

const openOverlays: object[] = [];
const isTopmost = (token: object) => openOverlays[openOverlays.length - 1] === token;

/** Attach the returned ref to the element with role="dialog" (give it tabIndex={-1}). `active` is the overlay's
 *  open state when the component stays mounted while closed. */
export function useModalFocus<T extends HTMLElement>(onClose: () => void, active = true): RefObject<T> {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!active) return;
    const token = {};
    openOverlays.push(token);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = ref.current;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (!node || !isTopmost(token)) return;
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        setTimeout(() => {
          if (!handledEscapes.has(e) && !e.defaultPrevented && isTopmost(token)) onCloseRef.current();
        }, 0);
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      const current = document.activeElement;
      const inside = node.contains(current);
      if (focusable.length === 0) {
        e.preventDefault();
        node.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && (!inside || current === first || current === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || current === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      openOverlays.splice(openOverlays.indexOf(token), 1);
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [active]);

  return ref;
}
