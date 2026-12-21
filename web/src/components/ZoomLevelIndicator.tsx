// SPDX-License-Identifier: Apache-2.0
//
// The live-zoom chip. It is the disclosure chip in the bottom-left chip row: a
// `<button aria-expanded aria-controls>` that REVEALS the pixel-scale panel
// (`div.map-live-zoom-panel` containing `.map-pixel-scale-readout`).
//
// Structure: the chip is a DIRECT CHILD of `.map-chip-zone--bl`, so
// `.map-chip-zone > [aria-expanded]` styles it and it is a FLEX ITEM of the chip row. The panel is
// ALSO a direct child, but `position: absolute` — under CSS Flexbox an absolutely-positioned child
// of a flex container is NOT a flex item, so it is a SIBLING of the button (which the
// `aria-expanded`/`aria-controls` disclosure pattern requires, since a `<button>` may not contain a
// panel of focusable content) without becoming another chip in the row. Its containing block is
// `.map-chip-zone--bl` (already `position:absolute`), so `bottom:100%` anchors it to the row's top
// edge and it FOLLOWS the row when chips wrap and when the attribution bar grows.
//
// The COLLAPSED chip carries `view.zoomLevelLive` ALONE — no screen figure, no ratio, no cell size
// in the collapsed label. Narrow is exactly what the `fr` at 420px wrapping case measures; a second
// figure in the collapsed label would widen every chip row in every locale.
//
// The chip owns ONLY open/closed state. The panel body is `PixelScaleReadout`; its props are
// supplied by the mount site in MapView.tsx.

import React, { useState, useId, useEffect, useRef } from 'react';
import { markEscapeHandled } from '../hooks/useModalFocus';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChipIcon } from './mapChips/chipIcons';
import { MAP_TOKEN_HOST_SELECTOR } from '../lib/blStack';
import PixelScaleReadout from './PixelScaleReadout';
import { useChipHint } from './mapChips/useChipHint';
import type { AggOnlyBand } from '../lib/renderBands';

/**
 * The panel, extracted so there is ONE PANEL COMPONENT AND TWO MOUNT POINTS: the Live-zoom chip
 * mounts it, and the View sheet mounts the SAME component. The details live under View and the chip
 * opens the same panel rather than a second one, so the two do not read as duplicates.
 */
export const LiveZoomPanel: React.FC<{
  panelId?: string;
  panelRef?: React.Ref<HTMLDivElement>;
  servedBand: AggOnlyBand | null;
  zoom: number | null;
  centerLat: number;
  projectionMPerPxZ0: number;
}> = ({ panelId, panelRef, servedBand, zoom, centerLat, projectionMPerPxZ0 }) => {
  // The guard is part of the contract, not part of the caller. The chip's own guard is
  // `zoom == null || !Number.isFinite(zoom)`; checking only `zoom === null` here would let the
  // sheet mount pass NaN or undefined straight through to PixelScaleReadout where the chip path
  // never could. The narrowing lives HERE, in the one component both mount points share, so the two
  // call sites cannot drift apart.
  if (zoom == null || !Number.isFinite(zoom)) return null;
  return (
    <div className="map-live-zoom-panel" id={panelId} ref={panelRef}>
      <PixelScaleReadout
        servedBand={servedBand}
        zoom={zoom}
        centerLat={centerLat}
        projectionMPerPxZ0={projectionMPerPxZ0}
      />
    </div>
  );
};

interface ZoomLevelIndicatorProps {
  /** Live Leaflet map zoom (gesture-tracked, from ZoomTracker). null ⇒ not rendered. */
  zoom: number | null;
  /** The SERVED band — passed through to the panel unchanged. */
  servedBand: AggOnlyBand | null;
  /** Live map centre latitude (view operand) — passed through unchanged. */
  centerLat: number;
  /** Projection metres-per-pixel at z0 (view operand) — passed through unchanged. */
  projectionMPerPxZ0: number;
  /**
   * Mutual exclusion: this component owns `open` internally and `activeSheet` is separate state, so
   * nothing couples them — sheet-open plus chip-open would mount `.map-live-zoom-panel` TWICE,
   * duplicating an id and publishing the BL displacement from two owners. When the View sheet is
   * hosting the panel, the chip stays a LABEL and mounts nothing.
   */
  panelHostedElsewhere?: boolean;
  /** One BL panel open at a time, across both systems. The sheet host shares this panel's slot, so
   *  the owning surface may CONTROL `open` and hear every change. The chip is still the only control
   *  for its panel; omit both props and the component owns `open`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where the panel renders. Omitted: beside the chip, over the map (the dialogs). A node: portalled
   *  there (the drawer's below-box slot, the one its sheets use). null: that slot is not mounted yet,
   *  so no panel. Outside a token host the panel publishes no lane shift, because nothing over the
   *  map moves for it. */
  panelContainer?: Element | null;
}

const ZoomLevelIndicator: React.FC<ZoomLevelIndicatorProps> = ({
  zoom,
  servedBand,
  centerLat,
  projectionMPerPxZ0,
  panelHostedElsewhere = false,
  open: openProp,
  onOpenChange,
  panelContainer,
}) => {
  const { t } = useTranslation('map');
  const [openInternal, setOpenInternal] = useState<boolean>(false);
  const open = openProp ?? openInternal;
  const setOpen = (next: boolean | ((prev: boolean) => boolean)): void => {
    const value = typeof next === 'function' ? next(open) : next;
    if (openProp === undefined) setOpenInternal(value);
    if (value !== open) onOpenChange?.(value);
  };
  // The EFFECTIVE open state. The chip may be toggled open and then have the View sheet take over
  // hosting; the panel must leave with the host, not linger as a second copy.
  const panelMounted = open && !panelHostedElsewhere;

  // While the sheet hosts the panel the chip's own `open` must not keep toggling invisibly:
  // closing the sheet later would make the chip's panel POP OPEN from a click the user made long ago
  // and saw no response to. Handing hosting over resets it.
  useEffect(() => {
    if (panelHostedElsewhere && open) setOpen(false);
  }, [panelHostedElsewhere, open]);



  // Escape closes the panel. SheetHost's Escape handling does not reach a panel mounted here, so
  // the chip handles it itself; there is exactly one thing to close.
  useEffect(() => {
    if (!panelMounted) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { markEscapeHandled(e); setOpen(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [panelMounted]);
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Publish the panel's MEASURED HEIGHT so the BL disclosure lanes can displace by it (derived,
  // never hardcoded). The panel is the ONLY owner of its own size. Mirror of
  // AttributionHeightWatcher (--luc-attribution-height): set the property while open, remove it while
  // closed so nothing changes when the panel is closed. The pitch count is computed IN CSS
  // (round(up,...)) from this measured height — the component publishes ONLY the measured height,
  // never a literal pitch count and never a shift (no 2/3/96); a literal would go stale when the
  // readout height changes.
  //
  // Open state is carried by a data attribute on the SAME `.map-content` ancestor, set and removed in
  // this same effect beside the height. The lane tokens live on `.map-content`, so the shift rule
  // (.map-content[data-bl-panel-open] in MapView.css) reads .map-content's OWN value of
  // --luc-zone-bl-panel-shift — setting it on the chip row would be a DESCENDANT of the element that
  // already computed the lanes, the shift would never be seen, and every lane would silently take
  // the 0px fallback. One element, one writer: the attribute and the height can never disagree, and
  // there is no :has() selector-support question.
  // Closed: no attribute -> the rule does not match -> the shift property is never set
  // -> lanes fall through to their existing var(--luc-zone-bl-panel-shift, 0px) = 0px.
  // The expression never has to produce zero, because it never runs.
  useEffect(() => {
    const H = '--luc-zone-bl-panel-height';
    const OPEN_ATTR = 'data-bl-panel-open';
    // The close path MUST NOT re-resolve the ancestor through panelRef. The panel div only renders
    // while `open`, so when open goes false React nulls panelRef.current BEFORE this effect's close
    // path can run — re-resolving there would make removeProperty/removeAttribute no-ops and LEAK
    // data-bl-panel-open + --luc-zone-bl-panel-height on .map-content (all five BL disclosure lanes
    // would stay displaced with no panel on screen). The .map-content ancestor is therefore CAPTURED
    // here, at OPEN time, while the panel is mounted; the cleanup clears BOTH the attribute and the
    // property on that captured node. The same cleanup runs on unmount (showAnalysisChrome -> false),
    // clearing the state even when the panel never gets a close click.
    if (!panelMounted) return;
    // `panelRef.current` is read into a narrowed binding rather than through an optional chain and an
    // `as HTMLElement` cast, so the non-null guarantee is visible at the point of use.
    const panelEl = panelRef.current;
    if (!panelEl) return;
    const ancestor = panelEl.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR);
    if (!ancestor) return;
    ancestor.setAttribute(OPEN_ATTR, '');

    const measure = (el: HTMLElement) => el.getBoundingClientRect().height || el.clientHeight;
    // Publish the panel's TOP as a measurement, not as arithmetic. Computing the shift from the
    // HEIGHT alone would force CSS to reconstruct where the panel's top is by adding up the chip lane,
    // the chip row's height and the gap. The chip row wraps, so that reconstruction is right until it
    // is not, and the failure is a silent few-pixel drift. The rect already knows the answer.
    // TOP is published in the lanes' own coordinate system: distance UP from .map-content's bottom
    // edge, which is exactly what a lane's `bottom:` is measured from. Same captured ancestor, same
    // cleanup, ONE WRITER — the two properties can never disagree about which panel they describe.
    const T = '--luc-zone-bl-panel-top';
    const publish = (height: number) => {
      ancestor.style.setProperty(H, `${Math.max(0, height)}px`);
      const el = panelRef.current;
      if (el) {
        const top = ancestor.getBoundingClientRect().bottom - el.getBoundingClientRect().top;
        ancestor.style.setProperty(T, `${Math.max(0, top)}px`);
      }
    };
    // The attribute and the measurement must land in the SAME frame. setAttribute above is
    // SYNCHRONOUS; if the first publish were deferred (e.g. setTimeout(0)), for one frame the selector
    // would match with --luc-zone-bl-panel-top UNSET. Its fallback is 0px, and the shift would then
    // compute 0 + 48 - attribution - 56 = A NEGATIVE SHIFT: the whole BL stack drops DOWN, lane 0
    // landing over the attribution bar and under the open panel. A fallback is part of a formula's
    // contract. Publishing synchronously here closes the window: same frame, same value, no transient.
    publish(measure(panelEl));
    // Then again after layout settles, and live for any reflow (locale change, wrap, or
    // attribution-bar growth that resizes the readout).
    const t0 = window.setTimeout(() => {
      const el = panelRef.current;
      if (!el) return;
      publish(measure(el));
    }, 0);
    let ro: ResizeObserver | null = null;
    if (panelRef.current && typeof ResizeObserver !== 'undefined') {
      // The panel's TOP moves without its height changing. Observing the panel alone would be enough
      // if the published value were the panel's own HEIGHT, but the TOP depends on everything BELOW
      // it: the chip row wrapping on a resize, the attribution bar growing, any reflow of the
      // container. None of those resize the panel, so the observer would not fire and the position
      // would go stale while every input still looked fresh. Observe the container too: it resizes
      // when its contents reflow, which is exactly the population that moves the panel's top without
      // touching its height.
      ro = new ResizeObserver(() => {
        const el = panelRef.current;
        if (el) publish(measure(el));
      });
      ro.observe(panelEl);
      // Observing `.map-content` alone ASSUMES it is content-sized. It is not: it is a laid-out
      // container, so an inner reflow need never change ITS box. The panel's top is pushed by the CHIP
      // ROW wrapping and the ATTRIBUTION BAR growing, so observe those two directly rather than hoping
      // an ancestor proxies them. `.map-content` stays observed as the cheap catch-all for a genuine
      // container resize (window, modal), but it is not the only thing standing in for the named causes.
      ro.observe(ancestor);
      // Both selectors below match real elements. Do not add a selector that matches nothing (e.g. a
      // `.map-attribution` class invented from the token name `--luc-attribution-height`): an observer on
      // a selector that matches nothing never fires and never complains, yet reads as coverage of a
      // cause it fails to watch.
      for (const sel of ['.map-chip-zone--bl', '.leaflet-control-attribution']) {
        const el = ancestor.querySelector<HTMLElement>(sel);
        if (el) ro.observe(el);
      }
    }
    return () => {
      window.clearTimeout(t0);
      ro?.disconnect();
      // Clear BOTH the attribute and the height on the CAPTURED node — never by re-resolving through
      // panelRef (which is null exactly here).
      ancestor.removeAttribute(OPEN_ATTR);
      ancestor.style.removeProperty(H);
      ancestor.style.removeProperty(T);
    };
  }, [panelMounted]);

  // The collapsed chip carries the live-zoom label alone.
  const z = zoom == null || !Number.isFinite(zoom) ? null : Math.round(zoom);
  const label = z == null ? '' : t('view.zoomLevelLive', { z });
  // The same haloed hint rule as the chips beside it (`useChipHint`), replacing the native `title`
  // box: hover/focus open it only when the label is hidden, leave/blur close it. The hook is called
  // BEFORE the guard's early return (hooks run in the same order every render); with no zoom there is
  // no label and nothing is rendered, so the empty label is never shown.
  const { textRef, hintHandlers, hintNode } = useChipHint(label);
  if (z == null) return null;
  const panel = (
    <LiveZoomPanel
      panelId={panelId}
      panelRef={panelRef}
      servedBand={servedBand}
      zoom={zoom}
      centerLat={centerLat}
      projectionMPerPxZ0={projectionMPerPxZ0}
    />
  );

  return (
    <>
      {/* THE LIVE-ZOOM CHIP — a direct child of .map-chip-zone--bl, styled as chip chrome by
          `.map-chip-zone > [aria-expanded]`; `aria-expanded`/`aria-controls` are the disclosure pattern. */}
      <button
        type="button"
        className="map-live-zoom-chip"
        aria-expanded={panelMounted}
        aria-controls={panelId}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        onPointerEnter={hintHandlers.onPointerEnter}
        onPointerLeave={hintHandlers.onPointerLeave}
        onPointerDown={hintHandlers.onPointerDown}
        onFocus={hintHandlers.onFocus}
        onBlur={hintHandlers.onBlur}
      >
        <ChipIcon name="liveZoom" />
        <span className="map-chip-text" ref={textRef}>{label}</span>
        {/* Glyph-only mode shows the zoom number beside the magnifier: the readout, not the name. */}
        <span className="map-chip-value" data-value={z} aria-hidden="true" />
      </button>
      {hintNode}
      {/* THE PANEL — a DIRECT CHILD of the zone (sibling of the button) but
          position:absolute, so it is NOT a flex item and never joins the chip row.
          The containing block is .map-chip-zone--bl; bottom:100% pins it above the
          row, at any wrap height, with no lane token and no measured height. */}
      {panelMounted && (panelContainer === undefined
        ? panel
        : panelContainer !== null && createPortal(panel, panelContainer))}
    </>
  );
};

export default ZoomLevelIndicator;
