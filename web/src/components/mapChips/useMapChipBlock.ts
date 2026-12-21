// SPDX-License-Identifier: Apache-2.0
//
// Map chip block state: one hook for every map surface (the Location dialog, the list dialog and
// the drawer). The sheet-bottom token is measured against the sheet's containing block.
//
// The effects bind to the BL zone node the chip block renders and publish onto its token host
// (MAP_TOKEN_HOST_SELECTOR: the dialogs' `.map-content`, the drawer's `.map-token-host`); a surface
// without one publishes nothing (the CSS fallbacks stand).

import { useCallback, useEffect, useId, useState } from 'react';
import { markEscapeHandled } from '../../hooks/useModalFocus';
import type { MutableRefObject } from 'react';
import { sanitizeId } from '../DisclosureToggle';
import { useSheetHost } from '../sheetHost';
import {
  BL_PANEL_SELECTOR,
  BL_STACK_LANES,
  BL_STACK_MEMBER_CLASSES,
  BL_STACK_MOVERS,
  BL_STACK_PANEL_SELECTOR,
  BL_SHEET_BOTTOM_TOKEN,
  BL_SHEET_CEILING_SELECTOR,
  BL_SHEET_MAX_TOKEN,
  BL_STACK_TOP_TOKEN,
  MAP_TOKEN_HOST_SELECTOR,
  RAIL_SELECTOR,
  RAIL_SETTLE_TOKEN,
  RAIL_TOP_TOKEN,
  RAIL_YIELD_SELECTOR,
  SHEET_QUADRANT_ANCHORS,
} from '../../lib/blStack';
import type { SheetId } from './types';
import { useChipMode } from './useChipMode';

/** Everything a surface and its MapChipBlock share. One instance per map surface. */
export interface MapChipBlockState {
  chipUid: string;
  activeSheet: SheetId | null;
  panelId: string;
  tabRefs: MutableRefObject<Record<SheetId, HTMLButtonElement | null>>;
  handleSheetChange: (next: SheetId | null) => void;
  liveZoomOpen: boolean;
  /** True while a bottom-left panel (a sheet or the live-zoom panel) is open. Derived here, once. */
  panelOpen: boolean;
  handleLiveZoomOpenChange: (open: boolean) => void;
  keySheetNode: HTMLDivElement | null;
  setKeySheetNode: (node: HTMLDivElement | null) => void;
  focusedSheet: SheetId | undefined;
  setFocusedSheet: (next: SheetId) => void;
  setBlZoneNode: (node: HTMLDivElement | null) => void;
}

export function useMapChipBlock(): MapChipBlockState {
  // The floating lanes must clear a chip block that wraps.
  // At 390px the BL block can wrap to two rows, while the closed-state lane ladder is a fixed set of
  // offsets that assumes one row, so the Overview notice could land on several chips at once.
  // The panel-open path already derives from a measured panel top, which includes the wrap.
  //
  // So publish the block's extra height (how much taller it is than a single chip row) and feed it
  // to the same shift the lanes already read. One row publishes zero, so the single-row geometry is
  // unchanged; a wrapped block publishes the difference and every lane rises by it.
  // The difference is measured against the first child's own height, not a pixel literal, which
  // would be a second copy of a number that lives elsewhere.
  const [blZoneNode, setBlZoneNode] = useState<HTMLDivElement | null>(null);
  // Text chips where every zone's row fits, glyph-only where one would wrap or collide. Decided on the
  // token host, as an attribute CSS reads, so deciding never re-renders a chip. A glyph-mode shrink resizes the BL zone, which the stack
  // effect below observes, so the lanes re-publish against the narrower block.
  useChipMode(blZoneNode?.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR) ?? null);
  useEffect(() => {
    if (!blZoneNode) return;
    const ancestor = blZoneNode.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR);
    if (!ancestor) return;
    const PROP = '--luc-zone-bl-block-extra';
    const publish = () => {
      const first = Array.from(blZoneNode.children).find(
        (el) => !el.classList.contains('map-live-zoom-panel'),
      ) as HTMLElement | undefined;
      // No chips yet: publish nothing rather than a guess. An absent value falls back to 0px,
      // which is the one-row case and the safe direction.
      if (!first) return;
      const extra = blZoneNode.getBoundingClientRect().height - first.getBoundingClientRect().height;
      ancestor.style.setProperty(PROP, `${Math.max(0, Math.round(extra))}px`);
    };
    publish();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(publish);
      ro.observe(blZoneNode);
      // The block wraps because the container narrowed, and that does not resize the block itself
      // on every path, so observe both.
      ro.observe(ancestor);
    }
    return () => {
      ro?.disconnect();
      ancestor.style.removeProperty(PROP);
    };
  }, [blZoneNode]);

  // The BL stack is measured, and an absent lane reserves nothing.
  // Every visible floating element sits one stack gap above the next visible one, and the two
  // "× source" disclosures are kept apart by distinct containers, not by a fixed pitch.
  // The lane tokens stay the one thing consumers read. This effect only publishes their values,
  // from measured heights, inline on .map-content, so it wins over the stylesheet ladder, which
  // remains the pre-measurement fallback. The gap itself is --luc-bl-stack-gap in MapView.css; if
  // it cannot be read, nothing is published and the fallback stands, rather than a second copy of
  // the number living here.
  // No layout, no measurement: a zero-height .map-content (jsdom) publishes nothing.
  useEffect(() => {
    if (!blZoneNode) return;
    const mc = blZoneNode.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR);
    if (!mc) return;
    // The members and their order live in lib/blStack.ts, where blStack.test.ts holds them to the CSS.
    const LANES = BL_STACK_LANES;
    const WATCHED = [...LANES.map((l) => l.selectors), BL_STACK_PANEL_SELECTOR].join(', ');
    const heightOf = (el: Element): number => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return 0;
      const cs = getComputedStyle(el);
      return cs.visibility === 'hidden' || cs.display === 'none' ? 0 : r.height;
    };
    // The tallest VISIBLE member of a lane, plus its declared offset. One reader for both the lane tokens and the sheet cap.
    const tallestOf = (lane: (typeof LANES)[number]): number => {
      let tallest = 0;
      for (const el of Array.from(mc.querySelectorAll(lane.selectors))) {
        const h = heightOf(el);
        if (h > 0) tallest = Math.max(tallest, h + (lane.extraAbovePx?.(el) ?? 0));
      }
      return tallest;
    };
    let railSize = { w: 0, h: 0 };
    // The rail's kept position (relative to its containing block, whose size it was set at) and what freezes it.
    let railHome: { top: number; w: number; h: number; since: number } | null = null;
    let railHover = false;
    let railClickAt = -Infinity;
    let settleTimer: number | null = null;
    // Unreadable -> 0: no window, never a guessed second copy of the number (the --luc-bl-stack-gap rule above).
    const settleMs = (): number => Math.max(0, parseFloat(getComputedStyle(mc).getPropertyValue(RAIL_SETTLE_TOKEN)) || 0);
    // The pass that ends a freeze. One timer: a later click pushes the end out.
    const armSettle = (ms: number) => {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => { settleTimer = null; schedule(); }, Math.max(0, Math.ceil(ms)) + 1);
    };
    let frame: number | null = null;
    // rAF ids and timer ids are separate counters: cancel with the scheduler that minted the id,
    // or clearTimeout(rafId) can cancel somebody else's timer.
    let frameIsRaf = false;
    const publish = () => {
      frame = null;
      const mcRect = mc.getBoundingClientRect();
      if (mcRect.height <= 0) return;
      const gap = parseFloat(getComputedStyle(mc).getPropertyValue('--luc-bl-stack-gap'));
      if (!Number.isFinite(gap)) return;
      const blockTop = blZoneNode.getBoundingClientRect().top;
      // The sheet host sits one gap above the chip block, in the slot the live-zoom panel uses. Published
      // before the panels are read, so an open sheet is measured at the position this pass gives it.
      // `bottom:` resolves against the sheet's containing block (the chip block's offsetParent, which
      // the sheet host shares), not .map-content. The two coincide on the Location dialog but not on
      // the list dialog, where measuring .map-content puts the sheet below the viewport. Measure the
      // box the value is relative to.
      const hostBottom = (blZoneNode.offsetParent as HTMLElement | null)?.getBoundingClientRect().bottom ?? mcRect.bottom;
      mc.style.setProperty(BL_SHEET_BOTTOM_TOKEN, `${Math.round(hostBottom - blockTop + gap)}px`);
      // The panel opens in its chip's quadrant, so publish that quadrant's measured anchor:
      // the top edge (tl/tr) or bottom edge (br) of the panel, one gap clear of the chip zone. Published for every zone that
      // is laid out, whatever panel is open (the value does not depend on the panel); an absent zone leaves the CSS fallback.
      const hostTop = (blZoneNode.offsetParent as HTMLElement | null)?.getBoundingClientRect().top ?? mcRect.top;
      for (const anchor of SHEET_QUADRANT_ANCHORS) {
        const zone = mc.querySelector<HTMLElement>(anchor.selector);
        if (!zone || heightOf(zone) <= 0) continue;
        const zoneRect = zone.getBoundingClientRect();
        const value = anchor.edge === 'top' ? zoneRect.bottom - hostTop + gap : hostBottom - zoneRect.top + gap;
        mc.style.setProperty(anchor.token, `${Math.round(value)}px`);
      }
      // A tall Layers sheet plus the Overview notice stacked above it would cover the zoom rail.
      // The sheet is capped so the whole stack ends one gap below the rail; the body scrolls, with the cue.
      let lanesAbove = 0;
      for (const lane of LANES) {
        const h = tallestOf(lane);
        if (h > 0) lanesAbove += h + gap;
      }
      // The lowest visible top chip zone; none laid out -> the host's top.
      let ceiling = mcRect.top;
      for (const el of Array.from(mc.querySelectorAll(BL_SHEET_CEILING_SELECTOR))) {
        if (heightOf(el) > 0) ceiling = Math.max(ceiling, el.getBoundingClientRect().bottom);
      }
      mc.style.setProperty(BL_SHEET_MAX_TOKEN, `${Math.max(0, Math.round(blockTop - gap - (ceiling + gap) - lanesAbove))}px`);
      // The stack starts one gap above the TOPMOST of the chip block and whichever BL panel is open. The sheet host is
      // not inside the BL zone, so the panels are looked up on .map-content.
      let anchorTop = blockTop;
      for (const panel of Array.from(mc.querySelectorAll(BL_PANEL_SELECTOR))) {
        if (heightOf(panel) > 0) anchorTop = Math.min(anchorTop, panel.getBoundingClientRect().top);
      }
      // A lane's `bottom:` resolves against its member's containing block, and on the list dialog
      // that is the map box, not .map-content. Each lane is measured from the box its visible member is
      // positioned in; a lane with no visible member uses the chip block's box (its appearance is a mutation, which
      // re-publishes). `rise` is the distance above the anchor, the old cursor wherever the two boxes coincide.
      const baseOf = (lane: (typeof LANES)[number]): number => {
        const member = Array.from(mc.querySelectorAll<HTMLElement>(lane.selectors)).find((el) => heightOf(el) > 0);
        return (member?.offsetParent as HTMLElement | null)?.getBoundingClientRect().bottom ?? hostBottom;
      };
      let rise = gap;
      for (const lane of LANES) {
        mc.style.setProperty(lane.token, `${Math.round(baseOf(lane) - anchorTop + rise)}px`);
        const tallest = tallestOf(lane);
        // An absent lane advances nothing: the next lane lands where this one would have.
        if (tallest > 0) rise += tallest + gap;
      }
      // Where the persistent stack ends: the chip block plus the lanes. `rise` is the lanes' heights
      // plus gaps whatever the anchor. An open sheet or live-zoom panel is not counted: it covers the
      // swipe grip until it closes, rather than pushing the grip up onto the map centre.
      mc.style.setProperty(BL_STACK_TOP_TOKEN, `${Math.round(hostBottom - blockTop + rise)}px`);
      // The rail: centred in the free band [top chip zones + gap, persistent BL stack top - gap] and
      // hidden while any member of the stack it yields to intersects where it sits. Its height is
      // remembered while hidden (a hidden element measures 0), so un-hiding lands it where it was.
      // The rail yields to any member of the stack, not only an open sheet or the Live zoom panel;
      // otherwise the overview notice (a stack lane, never a panel) could sit on the rail's buttons
      // at 390px.
      // The rail is placed, then kept. Re-centring on every pass would move it between two clicks,
      // because a zoom re-renders the BL chips (the Live zoom chip gains a digit and the block can
      // re-wrap at 390), so the band moves; a repeated Zoom in could land on Zoom out. The rail
      // re-centres only while its home is being set (at mount and after its containing block
      // resizes, for one settle window so the chips finish laying out) and otherwise keeps its home,
      // clamped into the band (the minimum move when something now overlaps it; hidden per the
      // rules below). While the pointer is on it, or within the settle window after a rail click,
      // nothing about it changes; the pass that ends the freeze places it.
      const rail = mc.querySelector<HTMLElement>(RAIL_SELECTOR);
      const settle = settleMs();
      const now = performance.now();
      if (rail && (railHover || now - railClickAt < settle)) {
        if (!railHover) armSettle(railClickAt + settle - now);
      } else if (rail) {
        const hiddenBefore = rail.hidden;
        if (!rail.hidden && rail.offsetHeight > 0) railSize = { w: rail.offsetWidth, h: rail.offsetHeight };
        if (railSize.h > 0) {
          const bandTop = ceiling + gap;
          // The rail's band bottom is measured live, not accumulated. `rise` deliberately excludes
          // open panels (correct for the swipe grip), so when a sheet opens the notice rises above it
          // while `blockTop - rise` stays put, and the rail would be placed under the notice.
          // Measuring the topmost visible lane member makes the rail move up instead of vanishing: a
          // control that relocates beats a control that disappears. The yield loop below stays as a backstop.
          let laneTop = blockTop;
          for (const lane of LANES) {
            for (const el of Array.from(mc.querySelectorAll(lane.selectors))) {
              if (heightOf(el) > 0) laneTop = Math.min(laneTop, el.getBoundingClientRect().top);
            }
          }
          const bandBottom = laneTop - gap;
          // A band shorter than the rail has no valid position for it. Clamping only at the top would let the
          // rail run past bandBottom into the persistent BL chip block, and the overlap test below reads panels only, never the chips,
          // so nothing would hide it and its buttons would sit on the Layers and Date chips.
          const fits = bandBottom - bandTop >= railSize.h;
          if (!fits) {
            if (!rail.hidden) rail.hidden = true;
          } else {
            // Place only against a real containing block. While the rail is hidden offsetParent is null, and the
            // parentElement fallback is not guaranteed to be the positioned ancestor, so un-hiding could land it at a wrong origin with
            // nothing scheduled to correct it. Un-hide first (that makes offsetParent real in this same pass), then measure and place.
            if (rail.hidden) rail.hidden = false;
            const cb = rail.offsetParent as HTMLElement | null;
            if (cb) {
              const box = cb.getBoundingClientRect();
              // Home is kept relative to the containing block, so a dialog that moves without resizing carries the rail with it.
              const resized = !railHome || Math.abs(box.width - railHome.w) > 0.5 || Math.abs(box.height - railHome.h) > 0.5;
              if (resized) railHome = { top: 0, w: box.width, h: box.height, since: now };
              if (resized || now - railHome!.since < settle) {
                railHome!.top = (bandTop + bandBottom) / 2 - railSize.h / 2 - box.top;
              }
              // The placed top is a pure function of home and the band, so it cannot drift: a band that shrinks and recovers (a notice
              // coming and going, the transient measured while a sheet closes) returns the rail to its home rather than leaving it
              // wherever the narrowest band pushed it.
              const top = Math.min(Math.max(bandTop, box.top + railHome!.top), bandBottom - railSize.h);
              mc.style.setProperty(RAIL_TOP_TOKEN, `${Math.round(top - box.top)}px`);
              const right = parseFloat(getComputedStyle(mc).getPropertyValue('--luc-zone-rail-right')) || 8;
              const r = { left: box.right - right - railSize.w, right: box.right - right, top, bottom: top + railSize.h };
              let covered = false;
              // Yield to the whole watched stack, not only the two panels. RAIL_YIELD_SELECTOR is exactly the set this effect
              // already observes, so nothing can come to cover the rail without also having triggered the pass that hides it.
              for (const member of Array.from(mc.querySelectorAll(RAIL_YIELD_SELECTOR))) {
                if (heightOf(member) <= 0) continue;
                const pr = member.getBoundingClientRect();
                if (!(pr.right <= r.left || pr.left >= r.right || pr.bottom <= r.top || pr.top >= r.bottom)) covered = true;
              }
              if (rail.hidden !== covered) rail.hidden = covered;
            }
          }
        }
        // The pass that un-hides the rail runs while the closing sheet is still in layout, so the band
        // it measures is not the band that ends up on screen, and nothing else would schedule another
        // pass. A hidden-state change requests one.
        // It cannot oscillate: the band comes from the chip zones and the BL block and never from the rail, so hiding or showing the rail
        // does not move the band that decides it; the second pass either agrees (and schedules nothing) or corrects once.
        if (rail.hidden !== hiddenBefore) schedule();
      }
    };
    const schedule = () => {
      if (frame !== null) return;
      frameIsRaf = typeof requestAnimationFrame === 'function';
      frame = frameIsRaf ? requestAnimationFrame(publish) : window.setTimeout(publish, 0);
    };
    let ro: ResizeObserver | null = null;
    const observeAll = () => {
      if (!ro) return;
      ro.disconnect();
      ro.observe(mc);
      ro.observe(blZoneNode);
      for (const el of Array.from(mc.querySelectorAll(WATCHED))) ro.observe(el);
      for (const el of Array.from(mc.querySelectorAll(BL_STACK_MOVERS))) ro.observe(el);
    };
    publish();
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(schedule);
      observeAll();
    }
    // Mount/unmount of a stack member re-measures. Tile churn does not: a record is acted on only
    // when a node it adds or removes is or contains a stack member.
    // So does a node gaining or losing a member class in place (a class toggle is not a
    // childList record). The old value is read, because an element that just lost the class no
    // longer matches the selector that would have noticed it.
    // A mover (the Leaflet attribution bar) is a node too: Leaflet creates it after this effect first observes, and
    // `observeAll` only ever binds the movers present at that moment. Its arrival must therefore re-run `observeAll`,
    // or its first height publish (the lanes and the chip block move by it, with no resize of anything else watched)
    // is never seen and the rail stays centred on the pre-attribution band.
    const TOUCHING = `${WATCHED}, ${BL_STACK_MOVERS}`;
    const touches = (n: Node): boolean => n instanceof Element && (n.matches(TOUCHING) || n.querySelector(TOUCHING) !== null);
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver((records) => {
        const classChange = (r: MutationRecord): boolean => r.type === 'attributes' && r.target instanceof Element && (
          r.target.matches(WATCHED)
          || (r.oldValue ?? '').split(/\s+/).some((c) => BL_STACK_MEMBER_CLASSES.has(c))
        );
        // A chip mounting or unmounting in the BL zone (the Live zoom chip, once the map reports a
        // zoom) can wrap the block to another row and lift its first row into the lane above. That is a child-list change
        // inside the zone, not a stack member, so a ResizeObserver alone would catch it a frame later.
        const chipChange = (r: MutationRecord): boolean => r.type === 'childList' && blZoneNode.contains(r.target);
        if (!records.some((r) => classChange(r) || chipChange(r) || Array.from(r.addedNodes).some(touches) || Array.from(r.removedNodes).some(touches))) return;
        observeAll();
        // Publish now, not on the next frame. Mutation records arrive as a microtask, so every later task (a hit-test, a
        // real click) sees tokens that match the new layout. Waiting for the next frame leaves a window in which the lowest stack
        // lane's member sits on the Analysis layers chip. Writing
        // the tokens does not re-trigger this observer: it watches `class`, and the tokens are inline style.
        if (frame !== null) {
          if (frameIsRaf) cancelAnimationFrame(frame);
          else window.clearTimeout(frame);
          frame = null;
        }
        publish();
      });
      mo.observe(mc, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    }
    // The freeze's inputs, delegated on the host in the capture phase so a control that stops propagation cannot hide them
    // (and a remounted rail needs no re-binding). A touch tap ends its hover at pointerup; the click's settle window covers it from there.
    const inRail = (t: EventTarget | null): boolean => t instanceof Element && t.closest(RAIL_SELECTOR) !== null;
    const onOver = (e: PointerEvent) => { if (inRail(e.target)) railHover = true; };
    const onOut = (e: PointerEvent) => {
      if (!railHover || !inRail(e.target) || inRail(e.relatedTarget)) return;
      railHover = false;
      schedule();
    };
    const onClick = (e: MouseEvent) => {
      if (!inRail(e.target)) return;
      railClickAt = performance.now();
      armSettle(settleMs());
    };
    mc.addEventListener('pointerover', onOver, true);
    mc.addEventListener('pointerout', onOut, true);
    mc.addEventListener('click', onClick, true);
    return () => {
      if (frame !== null) {
        if (frameIsRaf) cancelAnimationFrame(frame);
        else window.clearTimeout(frame);
      }
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      mc.removeEventListener('pointerover', onOver, true);
      mc.removeEventListener('pointerout', onOut, true);
      mc.removeEventListener('click', onClick, true);
      ro?.disconnect();
      mo?.disconnect();
      for (const lane of LANES) mc.style.removeProperty(lane.token);
      mc.style.removeProperty(BL_SHEET_BOTTOM_TOKEN);
      mc.style.removeProperty(BL_SHEET_MAX_TOKEN);
      for (const anchor of SHEET_QUADRANT_ANCHORS) mc.style.removeProperty(anchor.token);
      mc.style.removeProperty(BL_STACK_TOP_TOKEN);
      mc.style.removeProperty(RAIL_TOP_TOKEN);
      const rail = mc.querySelector<HTMLElement>(RAIL_SELECTOR);
      if (rail) rail.hidden = false;
    };
  }, [blZoneNode]);

  // The owning-surface state. `uid` is the one sanitizeId(useId()) per surface;
  // `useSheetHost` returns { activeSheet, panelId, onSheetChange, tabRefs };
  // `focusedSheet` / `onFocusedSheetChange` (the roving-tabindex memory) are held here.
  const chipUid = sanitizeId(useId());
  const { activeSheet, panelId, onSheetChange, tabRefs } = useSheetHost();
  // One bottom-left panel slot, shared by the sheet host and the live-zoom panel, one open at a time.
  // Opening either closes the other; both states stay where they were owned, and only the coupling lives here.
  const [liveZoomOpen, setLiveZoomOpen] = useState(false);
  const handleSheetChange = useCallback((next: SheetId | null) => {
    if (next !== null) setLiveZoomOpen(false);
    onSheetChange(next);
  }, [onSheetChange]);
  const handleLiveZoomOpenChange = useCallback((open: boolean) => {
    setLiveZoomOpen(open);
    if (open) onSheetChange(null);
  }, [onSheetChange]);
  // The node the Layers / Style / Configuration sheet body offers; MapLayers portals the key's section into it.
  const [keySheetNode, setKeySheetNode] = useState<HTMLDivElement | null>(null);
  // Escape closes the open sheet. On window, bubble phase: a control inside the sheet that owns Escape
  // (by stopping propagation at document) keeps it, so Escape closes that control first and the sheet on the next
  // press. A handler that already prevented default is respected too.
  useEffect(() => {
    if (activeSheet === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) { markEscapeHandled(e); handleSheetChange(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSheet, handleSheetChange]);
  const [focusedSheet, setFocusedSheet] = useState<SheetId | undefined>(undefined);

  return {
    chipUid,
    activeSheet,
    panelId,
    tabRefs,
    handleSheetChange,
    liveZoomOpen,
    panelOpen: activeSheet !== null || liveZoomOpen,
    handleLiveZoomOpenChange,
    keySheetNode,
    setKeySheetNode,
    focusedSheet,
    setFocusedSheet,
    setBlZoneNode,
  };
}
