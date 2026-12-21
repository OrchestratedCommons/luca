// SPDX-License-Identifier: Apache-2.0

/**
 * Browser-only panel capture for the PDF report.
 *
 * Both panels derive from ONE shared live map root, so identical extent is guaranteed
 * by construction (a single node, a single bounds/zoom/basemap) rather than by two
 * independent `fitBounds` calls. The LEFT panel is the same node captured
 * with the zarr composite overlay hidden; the RIGHT panel is the same node as-is
 * with the live (visible, layerOpacity, showPixelBoundaries) triple intact.
 *
 * PRECONDITION: the RIGHT panel carries the zarr composite ONLY when the
 * captured root actually RENDERS it — a property of the caller's subtree (the drawer
 * must thread `renderData` so `MapLayers` emits `luc-composite-grid`), never of this
 * module. This file can hide a pane that exists, but it cannot conjure one into a
 * subtree that has none. Calibrate any rendering claim against produced image content,
 * not against a class or `display` value.
 *
 * Rasterizing the live Leaflet canvas with html2canvas is browser-only and
 * not unit-testable in jsdom, so this module is exercised only through the injectable
 * seam in PdfReportButton. Fail-closed: if either panel cannot be produced we return
 * null, so we NEVER emit a single-panel figure pretending to be a pair (never a blank cell).
 *
 * ---------------------------------------------------------------------------------
 * ONE veil mechanism, TWO consumers.
 * The zarr composite set is hidden through a single named primitive (`setZarrVeil`)
 * carrying `ZARR_VEIL_CLASS` on the capture root. BOTH the drawer's master ON/OFF
 * toggle and the PDF export participate. The export deliberately OVERRIDES the user's
 * veil for the duration of the capture and then restores it to-prior.
 *
 * `captureReportPanels` serializes the two captures: run under `Promise.all`, the LEFT
 * capture's synchronous hide was still in effect when the RIGHT capture rasterized, so
 * both panels were identical. They are captured under DIFFERENT veil states —
 * `[true, false]` in that order.
 *
 * The MapKey panel (`.map-key`) comes OFF both captured panels (restored in `finally`),
 * and a `PdfLegendSnapshot` is read EXACTLY ONCE here and rides `PdfCaptureResult.legend`
 * (the identity join). `captureMapPanel` keeps its `{ hideZarr }` option.
 *
 * The two panels are captured through `captureMapPanel` (inline map-key + zarr hide with
 * try/finally), SERIALIZED, and the root's `ZARR_VEIL_CLASS` (the toggle's marker class)
 * is force-CLEARED for the duration so inline `display` fully controls the pair —
 * guaranteeing the RIGHT panel shows zarr (and the LEFT hides it) even when the user has
 * toggled the live map OFF; the class is then restored to-prior.
 *
 * PRECONDITION: the force-clear of `ZARR_VEIL_CLASS` guarantees that INLINE `display`
 * ALONE decides the pair — it does not, and cannot, put a pane into a subtree that has
 * none. The `[LEFT hidden / RIGHT shown]` pair therefore assumes the caller rendered the
 * pane; a caller subtree with no `luc-composite-grid` yields two identical boundary-map
 * panels.
 * ---------------------------------------------------------------------------------
 */

import type { PdfLegendSnapshot } from './pdfLegend';

/**
 * The pane(s) that carry the zarr composite overlay (the in-house `lib/rleaflet` binding renders a Pane as
 * `div.leaflet-pane.<name>`; `MapLayers.tsx:234` is the sole producer).
 * Exported so the selector-to-producer join can be checked at source.
 *
 * Leaflet's `createPane('luc-composite-grid')` transforms the name into the real CSS class
 * `leaflet-luc-composite-grid-pane` (Leaflet 1.9 `createPane`:
 * `'leaflet-' + name.replace('Pane','') + '-pane'`). The bare `.luc-composite-grid` class is
 * never emitted by the render path, so on its own it would match nothing. The first two
 * selectors are retained as backward-compatible fallbacks; the third is the live join.
 */
export const ZARR_PANE_SELECTOR = '.luc-composite-grid, .leaflet-pane.luc-composite-grid, .leaflet-luc-composite-grid-pane';

/** The class on the MapKey panel, which the capture must always remove. */
const MAP_KEY_SELECTOR = '.map-key';

/**
 * The rail's DOM root. Declared alongside the other strip selectors. Exported so a browser
 * test can prove the node exists and build a call-local strip set WITHOUT the rail, and so
 * the selector is single-sourced rather than re-declared per call.
 */
export const RAIL_SELECTOR = '.map-rail';

/**
 * The chip block. The drawer's map is a chip surface: its chip zones
 * (the chips, the one-tap Analysis layers chip, the Live zoom chip and its panel) and the sheet host sit UNDER the capture root,
 * like the rail, and like the rail they must never paint into the PDF. Stripped on both panels, always.
 */
export const CHIP_ZONE_SELECTOR = '.map-chip-zone';
export const SHEET_HOST_SELECTOR = '.sheet-host';

/**
 * The ONE injectable strip set: a single loop over this list hides the map key, rail and
 * zarr pane. `always: true` => hidden on BOTH panels unconditionally (map-key, rail);
 * `always: false` => hidden only when `opts.hideZarr` (the zarr composite pane). Exported
 * READ-ONLY so a test can derive a call-local override — the shipped list itself is never
 * mutated; each capture call receives its own strip set, matching the call-local restore
 * contract.
 *
 * The READ-ONLY claim is ENFORCED, not just stated — the array AND each entry are
 * Object.freeze'd and the type is `readonly`, so a caller cannot `.push`/`.splice`/reassign
 * an entry and permanently corrupt every subsequent PDF capture for the process (a corrupted
 * artifact that looks plausible). The browser test derives its call-local override via
 * `.filter` (a read, returns a fresh array) and is unaffected.
 */
export type StripEntry = { selector: string; always: boolean };
export const DEFAULT_STRIP_SET: readonly StripEntry[] = Object.freeze([
  Object.freeze({ selector: MAP_KEY_SELECTOR, always: true }),
  Object.freeze({ selector: ZARR_PANE_SELECTOR, always: false }),
  Object.freeze({ selector: RAIL_SELECTOR, always: true }),
  Object.freeze({ selector: CHIP_ZONE_SELECTOR, always: true }),
  Object.freeze({ selector: SHEET_HOST_SELECTOR, always: true }),
]);

/**
 * The caller-supplied `opts.stripSet` is VALIDATED AT THE ENTRY POINT, not trusted. A
 * malformed override — a non-array, an entry
 * without a non-empty string `selector`, or an entry without a boolean `always` — would make
 * `captureMapPanel` hide the wrong selectors (or none) and produce a PLAUSIBLE-LOOKING WRONG
 * ARTIFACT that is only detectable by eye. That is a data-integrity risk, so the guard
 * FAILS LOUDLY (throws a descriptive TypeError) instead of letting a bad override quietly
 * corrupt an export. The shipped `DEFAULT_STRIP_SET` is itself frozen (array + every entry)
 * and always passes; this validates an override before it is read.
 */
function assertValidStripSet(stripSet: readonly StripEntry[]): void {
  if (!Array.isArray(stripSet)) {
    throw new TypeError(
      `captureMapPanel: opts.stripSet must be an array of {selector: string, always: boolean}, got ${typeof stripSet}`,
    );
  }
  for (let i = 0; i < stripSet.length; i++) {
    const e = stripSet[i];
    if (!e || typeof e !== 'object' || typeof e.selector !== 'string' || e.selector.length === 0 || typeof e.always !== 'boolean') {
      throw new TypeError(
        `captureMapPanel: opts.stripSet[${i}] must be {selector: string, always: boolean}, got ${JSON.stringify(e)}`,
      );
    }
  }
}

/**
 * THE ONE DECLARATION OF THE CAPTURE SCALE'S CAP.
 *
 * The PDF's map images are rasterised at `min(devicePixelRatio, PDF_CAPTURE_MAX_SCALE)`, so the
 * sub-pixel disclosure's predicate compares the PRINTED pitch (cell pitch in CSS px x this scale),
 * not the on-screen DPR. The two agree while the capture is uncapped (DPR <= 2) and diverge above it,
 * which is exactly the case the predicate must get right: a 3x display prints a 2x raster.
 */
export const PDF_CAPTURE_MAX_SCALE = 2;

/** The scale `captureMapPanel` rasterises at, for the given display's device pixel ratio. */
export function pdfCaptureScale(devicePixelRatio: number): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, PDF_CAPTURE_MAX_SCALE);
}

/**
 * The one marker class for the veil, placed on the capture root by `setZarrVeil`.
 * Both the drawer's master toggle and the export pass through it / clear it.
 */
export const ZARR_VEIL_CLASS = 'luc-zarr-veiled';

/**
 * Set the zarr veil on a capture root.
 *
 * Puts (or removes) ZARR_VEIL_CLASS on `root`; the CSS rule in MapLayers.css
 * (`.map-container.luc-zarr-veiled .luc-composite-grid { display: none; }`, shared by both
 * mounting surfaces) does the
 * hiding declaratively. Returns a RESTORE closure that puts the root back to EXACTLY its
 * prior veil state (restore-to-prior, never restore-to-visible). Idempotent. A null or
 * non-element root is a no-op returning a no-op — never throws.
 */
export function setZarrVeil(root: HTMLElement | null, veiled: boolean): () => void {
  if (!root || typeof root.classList?.contains !== 'function') return () => {};
  const wasVeiled = root.classList.contains(ZARR_VEIL_CLASS);
  if (veiled) {
    root.classList.add(ZARR_VEIL_CLASS);
  } else {
    root.classList.remove(ZARR_VEIL_CLASS);
  }
  // Restore-to-prior: undo only what THIS call changed (a no-op when it already matched).
  return () => {
    if (wasVeiled) {
      root.classList.add(ZARR_VEIL_CLASS);
    } else {
      root.classList.remove(ZARR_VEIL_CLASS);
    }
  };
}

export interface PdfCaptureResult {
  left: HTMLCanvasElement;
  right: HTMLCanvasElement;
  /** scale = captured width / css width; >1 when html2canvas up-scaled. */
  scale: number;
  /** The map-key state at the instant of capture — the identity join. */
  legend: PdfLegendSnapshot | null;
}

/**
 * Capture a single-panel PNG from a live Leaflet map root.
 * @param node the map container (the `.map-container` wrapping the Leaflet instance).
 * @param hideZarr when true, the zarr composite overlay is hidden for this capture
 *   (produces the LEFT "boundary on basemap" panel).
 *
 * The MapKey panel (`.map-key`) is temporarily hidden on BOTH panels — the right /
 *   right-pinned panel covered the polygon boundary the comparison exists to show. It is
 *   restored in `finally` exactly like the zarr pane (same try/finally contract).
 *
 * The rail (`.map-rail`)
 *   is stripped UNCONDITIONALLY on BOTH panels exactly like the MapKey panel, restored in
 *   the same `finally`. The push-and-hide blocks are ONE loop over a
 *   `{selector, always}` strip set; `opts.stripSet` is a CALL-LOCAL override
 *   of that list for tests only — absent => the shipped `DEFAULT_STRIP_SET`.
 */
export async function captureMapPanel(
  node: HTMLElement,
  opts: { hideZarr?: boolean; stripSet?: readonly StripEntry[] } = {},
): Promise<{ canvas: HTMLCanvasElement; scale: number } | null> {
  if (!node || typeof node.getBoundingClientRect !== 'function') return null;

  // The restore state is stashed CALL-LOCALLY, never on the shared DOM element. Two
  // concurrent captures of the SAME node would each stash `__restoreDisplay` on the element,
  // so the second call would overwrite the first's prev and both `finally` blocks would
  // restore to `'none'` — permanently hiding the map key / leaving the right panel's zarr
  // pane hidden. A call-local list of {el, prev} pairs makes each call restore what IT
  // changed, regardless of concurrency, and avoids a mutable expando on the shared DOM.
  // Each capture call passes its own strip set and restores what IT hid.
  const hidden: { el: HTMLElement; prev: string }[] = [];
  // The ONE strip loop (exactly one querySelectorAll(...).forEach push-and-hide construct
  // in this file). map-key always, zarr pane conditional on hideZarr, rail always.
  // `opts.stripSet` is the call-local override; absent => shipped. An override is VALIDATED
  // at the entry point (fail loudly on a malformed set rather than trust the caller and
  // risk a plausible-looking wrong artifact).
  if (opts.stripSet !== undefined) assertValidStripSet(opts.stripSet);
  const stripSet = opts.stripSet ?? DEFAULT_STRIP_SET;
  for (const { selector, always } of stripSet) {
    if (!always && !opts.hideZarr) continue;
    node.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      hidden.push({ el, prev: el.style.display });
      el.style.display = 'none';
    });
  }

  const rect = node.getBoundingClientRect();
  const cssWidth = Math.max(rect.width, 1);

  try {
    // Loaded on first use: the rasteriser is needed only when a PDF is made, so it stays out of the main bundle.
    const { default: html2canvas } = await import('html2canvas');
    const canvas = await html2canvas(node, {
      backgroundColor: '#ffffff',
      scale: pdfCaptureScale(window.devicePixelRatio || 1),
      useCORS: true,
      allowTaint: false,
      logging: false,
    });
    const scale = canvas.width / cssWidth;
    return { canvas, scale };
  } catch (err) {
    // Bind the thrown value so the cause reaches the console instead of
    // being discarded. The contract is unchanged — HTML2Canvas failure returns null.
    console.error('pdfCapture: captureMapPanel threw', err);
    return null;
  } finally {
    // Always restore, each call to ITS OWN stashed prev, regardless of success.
    for (const { el, prev } of hidden) {
      el.style.display = prev;
    }
  }
}

/**
 * Produce the two-panel pair from a single live map root (identical extent by
 * construction). Fail-closed: returns null unless BOTH panels are captured.
 *
 * The identity join: `readLegend` is called EXACTLY ONCE, here, and its
 * result rides the returned `PdfCaptureResult.legend`. The only legend value that ever
 * reaches composition is that returned object — never a live re-read.
 *
 * The two captures are SERIALIZED —
 * the LEFT capture fully completes (including its `finally` restore) before the RIGHT
 * begins, so the pane's veil state between the two rasters is DIFFERENT (`[true, false]`),
 * not identical. The root's `ZARR_VEIL_CLASS` (the toggle's marker class) is force-cleared
 * for the duration so inline `display` fully controls which panel shows the zarr set — even
 * when the user has toggled the live map OFF — then restored to-prior.
 * The capture-readiness record guarantee is scoped to a single panel evaluation.
 * Capture-level work performed before either wait — including the legend read — is
 */
export async function captureReportPanels(
  node: HTMLElement | null,
  opts: { readLegend?: () => PdfLegendSnapshot | null } = {},
): Promise<PdfCaptureResult | null> {
  if (!node) return null;

  // THE ONE READ — the map-key state at the instant of capture. Must remain EXACTLY ONE
  // call, before both captures (identity join).
  const legend = opts.readLegend ? opts.readLegend() : null;

  // The pair is captured SEQUENTIALLY in the try below (NOT via Promise.all — concurrency
  // lets the LEFT panel's hide leak into the RIGHT, and stashed restores clobber each
  // other). The MAP-KEY veil hides+restores inside captureMapPanel's own finally
  // (call-local stash), unconditional even on a throw.
  //
  // ZARR toggle veil: clear the user's class veil for the duration so inline display
  // (captureMapPanel's hideZarr) fully controls the pair. The restore is UNCONDITIONAL BY
  // CONSTRUCTION (this function's finally below) — even if a panel capture THROWS out, the
  // zarr veil is still restored to-prior.
  //
  // TWO veils, TWO finally paths — map-key (captureMapPanel.finally) and zarr toggle (this
  // function's finally) — never a single restore path; both contracts must hold together.
  const restoreToggleVeil = setZarrVeil(node, false);

  try {
    // Serialized (await LEFT fully, THEN RIGHT) — never Promise.all.
    const left = await captureMapPanel(node, { hideZarr: true });
    const right = await captureMapPanel(node, { hideZarr: false });

    // Fail-closed: never emit a single-panel figure pretending to be a pair.
    if (!left || !right) return null;

    return {
      left: left.canvas,
      right: right.canvas,
      scale: Math.max(left.scale, right.scale),
      legend,
    };
  } finally {
    // Unconditional restore-to-prior, whether we returned or threw.
    restoreToggleVeil();
  }
}
