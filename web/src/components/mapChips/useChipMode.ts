// SPDX-License-Identifier: Apache-2.0
//
// Text chips where the measured chip block fits without wrapping, glyph-only where a zone would wrap,
// overflow or collide with its neighbour on the same row. The decision is only ever TAKEN IN TEXT
// MODE, and glyph mode remembers the host width it was chosen at: at that width or narrower it never
// flips back (no flicker from its own smaller footprint), a wider host re-tries text (rotate, resize).
// Content changes (a Live zoom number, the Basemap chip's date, a locale switch) re-decide only while in
// text mode. The mode is an ATTRIBUTE on the token host, not React state: CSS hides the text span in
// glyph mode, so deciding never re-renders the chips.
// Known limitation: a locale switch to shorter strings while in glyph mode stays glyph until the width
// grows (accept, or clear the memory on i18n languageChanged).

import { useEffect } from 'react';

export const CHIP_MODE_ATTR = 'data-chip-mode';
const MIN_ZONE_GAP_PX = 8;

/** True when the TEXT-mode chip zones inside `host` cannot sit on their rows: a zone wraps, overflows, or touches another zone in its band. */
export function chipZonesNeedGlyphs(host: Element): boolean {
  const zones = Array.from(host.querySelectorAll<HTMLElement>('.map-chip-zone'));
  const rects: DOMRect[] = [];
  for (const zone of zones) {
    // Absolutely positioned children (the live-zoom panel) are not chips and never form a row.
    // A display:none chip reports offsetTop 0 and would fake a second row; only laid-out chips form rows.
    const chips = Array.from(zone.children).filter((el): el is HTMLElement => {
      if (!(el instanceof HTMLElement)) return false;
      const cs = getComputedStyle(el);
      return cs.position !== 'absolute' && cs.display !== 'none';
    });
    if (chips.length === 0) continue;
    const firstTop = chips[0].offsetTop;
    if (chips.some((c) => c.offsetTop > firstTop + 2)) return true;
    if (zone.scrollWidth > zone.clientWidth + 1) return true;
    rects.push(zone.getBoundingClientRect());
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const sameBand = !(a.bottom <= b.top || b.bottom <= a.top);
      const apart = a.right + MIN_ZONE_GAP_PX <= b.left || b.right + MIN_ZONE_GAP_PX <= a.left;
      if (sameBand && !apart) return true;
    }
  }
  return false;
}

export function useChipMode(host: HTMLElement | null): void {
  useEffect(() => {
    if (!host) return undefined;
    let glyphAtWidth: number | null = null;
    let frame: number | null = null;
    const decide = () => {
      frame = null;
      const width = host.getBoundingClientRect().width;
      if (width <= 0) return; // jsdom / not laid out: publish nothing, the CSS default (text) stands
      if (glyphAtWidth !== null && width <= glyphAtWidth) return;
      host.setAttribute(CHIP_MODE_ATTR, 'text');
      if (chipZonesNeedGlyphs(host)) {
        host.setAttribute(CHIP_MODE_ATTR, 'glyph');
        glyphAtWidth = width;
      } else {
        glyphAtWidth = null;
      }
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(decide);
    };
    decide();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(host);
    // Watch the HOST, so a zone that mounts after the effect (the list dialog's Basemap chip once capabilities load)
    // is decided on; records outside chip zones (map tiles) are ignored.
    const touchesChips = (n: Node | null): boolean => {
      const el = n instanceof Element ? n : n?.parentElement ?? null;
      return !!el && (el.closest('.map-chip-zone') !== null || el.querySelector('.map-chip-zone') !== null);
    };
    const mo = typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
        if (host.getAttribute(CHIP_MODE_ATTR) === 'glyph') return;
        if (records.some((r) => touchesChips(r.target) || Array.from(r.addedNodes).some(touchesChips))) schedule();
      })
      : null;
    mo?.observe(host, { childList: true, subtree: true, characterData: true });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      host.removeAttribute(CHIP_MODE_ATTR);
    };
  }, [host]);
}
