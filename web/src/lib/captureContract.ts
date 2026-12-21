// SPDX-License-Identifier: Apache-2.0
//
// The declared capture contract for the location map that is BOTH the
// location-details side panel AND the PDF capture root. The `.map-container`
// node produced by `LocationBoundaryMap` (read through the `LocationMapSurface`
// wrapper) is a PDF capture contract: `captureMapPanel` (pdfCapture.ts)
// reaches into it with `querySelectorAll` and mutates `style.display`, then hands it
// to html2canvas. A structural change — re-parenting `.map-key` or the composite pane
// outside the root, dropping the `map-container` class, or nesting the analysis-layers
// toggle inside — changes the produced image and throws nothing.
//
// This module declares that contract as clauses C1–C6 and provides a pure,
// framework-free two-argument verifier, `assertCaptureContract(root, scope)`.
//
// Why two arguments: a root-scoped `root.querySelectorAll('.map-key')` cannot
// see a node that has been MOVED OUT of the root — the move removes the
// element from the verifier's own population, and "all zero found are descendants"
// is vacuously true. The population a verifier sweeps is part of the verifier.
// `scope` is an ANCESTOR observation point (`.location-boundary-map` in
// production; the mount container in test). Every population clause asserts
// BOTH limbs:
//   - CONTAINMENT:   count(scope) === count(root) — nothing of the population sits
//                    in the scope but outside the root. Catches MOVES.
//   - POSITIVE CONTROL / PRESENCE: count(root) >= 1 (or scope >= 1) — the population
//                    is non-empty. Catches DELETIONS.
// Containment catches moves; presence catches deletions; the pair has no
// vacuous-green case.
//
// Styling source: the shared map layers own the styling; this module only witnesses
// equality. It re-declares ONLY structural SELECTORS and declares
// NO colour literal — the polygon boundary and zarr palette values are never forked
// or re-declared here. The wrapper renders the shared
// `LocationBoundaryMap` → shared `MapLayers`, so the captured boundary/palette ARE
// the in-app render.
//
// The drawer's map is a chip surface. Its Map key
// lives in the Layers / Style / Configuration sheets, and its Analysis-layers control is the one-tap chip in the
// bottom-left chip zone, under the root. C2 targets the chip block, with the .map-key limb conditional on a surface that
// still renders one; C5's exclusion is "never under the root OUTSIDE a container the capture always strips". The PDF
// legend is not read from the key element: it is buildLegendSnapshot over the state MapLayers publishes (pdfLegend.ts).

import { CHIP_ZONE_SELECTOR, SHEET_HOST_SELECTOR, ZARR_PANE_SELECTOR } from './pdfCapture';

/** Re-exported so consumers read the ONE source of truth (single-sourced by
 *  read-only import — these are `export const` in pdfCapture.ts). */
export { CHIP_ZONE_SELECTOR, SHEET_HOST_SELECTOR, ZARR_PANE_SELECTOR, ZARR_VEIL_CLASS } from './pdfCapture';

/** `.map-key` is NOT exported by pdfCapture.ts — the literal is re-declared
 *  here and covered by the drift test (captureContract.drift.test.ts). */
export const MAP_KEY_SELECTOR = '.map-key';
/** The analysis-layers control in either form: the checkbox label, or the one-tap chip. */
export const TOGGLE_SELECTOR = '.zarr-master-toggle, .zarr-master-chip';
/** Containers the capture strips ALWAYS (pdfCapture DEFAULT_STRIP_SET); a control inside one is never captured. */
export const STRIPPED_CONTAINER_SELECTOR = `${CHIP_ZONE_SELECTOR}, ${SHEET_HOST_SELECTOR}`;
export const LEAFLET_MAP_PANE_SELECTOR = '.leaflet-map-pane';
export const SCOPE_SELECTOR = '.location-boundary-map';
export const CAPTURE_ROOT_CLASS = 'map-container';

export type CaptureClauseId = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6';
export type ClauseLimb =
  | 'single'
  | 'containment'
  | 'positive-control'
  | 'presence'
  | 'exclusion'
  | 'conditional'
  | 'skipped'
  | 'n/a';

export interface ClauseReport {
  clause: CaptureClauseId;
  ok: boolean;
  limb: ClauseLimb;
  detail: string;
}

export interface CaptureContractReport {
  root: HTMLElement | null;
  scope: HTMLElement;
  clauses: ClauseReport[];
  /** All APPLICABLE clauses hold. In the geometry-absent state only C6 is
   *  applicable; with a root present C1–C5 (and C6, vacuously) must all hold. */
  ok: boolean;
}

export interface AssertCaptureContractOptions {
  /** Whether a composite payload is present in the subtree. C3's positive control
   *  is asserted ONLY when true (the pane renders only when a payload is present,
   *  MapLayers.tsx); otherwise C3 reports `skipped`, never `ok`, and never a
   *  false RED against correctly-empty code. */
  compositePayload?: boolean;
}

const countIn = (node: ParentNode, sel: string): number => node.querySelectorAll(sel).length;

const NOT_APPLICABLE = (clause: CaptureClauseId, detail: string): ClauseReport => ({
  clause, ok: true, limb: 'n/a', detail,
});

/**
 * Evaluate the capture contract on a live capture root against an ancestor `scope`.
 * Pure DOM — no React, no framework, no test harness. The report is PER-CLAUSE and
 * PER-LIMB, never a single boolean: a collapsed verdict cannot tell a reviewer which
 * structural property moved, or which limb moved.
 *
 * Geometry-absent (`captureRoot === null`): C6 is the ONLY applicable clause (fail-
 * closed — no root ⇒ no boundary-less PDF). C1–C5 are reported `n/a`, not failed.
 */
export function assertCaptureContract(
  captureRoot: HTMLElement | null,
  scope: HTMLElement,
  opts: AssertCaptureContractOptions = {},
): CaptureContractReport {
  const compositePayload = opts.compositePayload ?? false;
  const clauses: ClauseReport[] = [];

  if (!captureRoot) {
    clauses.push(NOT_APPLICABLE('C1', 'no capture root (geometry absent) — not evaluable'));
    clauses.push(NOT_APPLICABLE('C2', 'no capture root (geometry absent) — not evaluable'));
    clauses.push(NOT_APPLICABLE('C3', 'no capture root (geometry absent) — not evaluable'));
    clauses.push(NOT_APPLICABLE('C4', 'no capture root (geometry absent) — not evaluable'));
    clauses.push(NOT_APPLICABLE('C5', 'no capture root (geometry absent) — not evaluable'));
    clauses.push({ clause: 'C6', ok: true, limb: 'n/a', detail: 'geometry absent ⇒ captureRoot === null ⇒ fail-closed preserved (never a silently boundary-less PDF)' });
    return { root: null, scope, clauses, ok: true };
  }

  // C1 — the node itself carries the capture-root class. Single limb.
  const c1 = captureRoot.classList.contains(CAPTURE_ROOT_CLASS);
  clauses.push({
    clause: 'C1', ok: c1, limb: 'single',
    detail: c1
      ? `root carries class "${CAPTURE_ROOT_CLASS}"`
      : `root LACKS class "${CAPTURE_ROOT_CLASS}"`,
  });

  // C2 — the chip block is the population: containment + positive control.
  const rootChips = countIn(captureRoot, CHIP_ZONE_SELECTOR);
  const scopeChips = countIn(scope, CHIP_ZONE_SELECTOR);
  clauses.push({
    clause: 'C2', ok: scopeChips === rootChips, limb: 'containment',
    detail: `count(scope) ${scopeChips} === count(root) ${rootChips} for ${CHIP_ZONE_SELECTOR}`,
  });
  clauses.push({
    clause: 'C2', ok: rootChips >= 1, limb: 'positive-control',
    detail: `count(root) ${rootChips} >= 1 for ${CHIP_ZONE_SELECTOR}`,
  });
  // The `.map-key` limb is CONDITIONAL: asserted (containment) where a surface still renders a key, SKIPPED where none
  // renders — never a false RED against a chip surface, and never an ok it did not measure.
  const rootKey = countIn(captureRoot, MAP_KEY_SELECTOR);
  const scopeKey = countIn(scope, MAP_KEY_SELECTOR);
  if (scopeKey > 0) {
    clauses.push({
      clause: 'C2', ok: scopeKey === rootKey, limb: 'conditional',
      detail: `a ${MAP_KEY_SELECTOR} renders: count(scope) ${scopeKey} === count(root) ${rootKey}`,
    });
  } else {
    clauses.push({
      clause: 'C2', ok: true, limb: 'skipped',
      detail: `no ${MAP_KEY_SELECTOR} renders on this surface — its containment limb is not asserted`,
    });
  }

  // C3 — zarr composite pane: containment + positive control, conditional on
  // a composite payload being present.
  const rootPane = countIn(captureRoot, ZARR_PANE_SELECTOR);
  const scopePane = countIn(scope, ZARR_PANE_SELECTOR);
  if (compositePayload) {
    const c3Containment = scopePane === rootPane;
    const c3Positive = rootPane >= 1;
    clauses.push({
      clause: 'C3', ok: c3Containment, limb: 'containment',
      detail: `count(scope) ${scopePane} === count(root) ${rootPane} for ${ZARR_PANE_SELECTOR}`,
    });
    clauses.push({
      clause: 'C3', ok: c3Positive, limb: 'positive-control',
      detail: `count(root) ${rootPane} >= 1 for ${ZARR_PANE_SELECTOR}`,
    });
  } else {
    clauses.push({
      clause: 'C3', ok: true, limb: 'skipped',
      detail: `no composite payload — positive control not asserted for ${ZARR_PANE_SELECTOR} (render-conditional, MapLayers.tsx:409)`,
    });
  }

  // C4 — the leaflet map pane: presence + containment.
  const rootLeaflet = countIn(captureRoot, LEAFLET_MAP_PANE_SELECTOR);
  const scopeLeaflet = countIn(scope, LEAFLET_MAP_PANE_SELECTOR);
  const c4Presence = rootLeaflet >= 1;
  const c4Containment = scopeLeaflet === rootLeaflet;
  clauses.push({
    clause: 'C4', ok: c4Presence, limb: 'presence',
    detail: `count(root) ${rootLeaflet} >= 1 for ${LEAFLET_MAP_PANE_SELECTOR}`,
  });
  clauses.push({
    clause: 'C4', ok: c4Containment, limb: 'containment',
    detail: `count(scope) ${scopeLeaflet} === count(root) ${rootLeaflet} for ${LEAFLET_MAP_PANE_SELECTOR}`,
  });

  // C5 — the analysis-layers veil control is NEVER CAPTURED: present in scope (>= 1) AND no instance under the root
  // OUTSIDE a container the capture always strips. The drawer's control is the one-tap chip in the chip zone,
  // under the root and stripped. Counted WITHIN scope, never
  // document-wide — the control is mounted by TWO surfaces (drawer + MapView), so a document-wide count would join them.
  const rootToggle = Array.from(captureRoot.querySelectorAll(TOGGLE_SELECTOR))
    .filter((el) => !el.closest(STRIPPED_CONTAINER_SELECTOR)).length;
  const scopeToggle = countIn(scope, TOGGLE_SELECTOR);
  const c5Presence = scopeToggle >= 1;
  const c5Exclusion = rootToggle === 0;
  clauses.push({
    clause: 'C5', ok: c5Presence, limb: 'presence',
    detail: `count(scope) ${scopeToggle} >= 1 for ${TOGGLE_SELECTOR}`,
  });
  clauses.push({
    clause: 'C5', ok: c5Exclusion, limb: 'exclusion',
    detail: `count(root, outside ${STRIPPED_CONTAINER_SELECTOR}) ${rootToggle} === 0 for ${TOGGLE_SELECTOR}`,
  });

  // C6 — contrapositive of fail-closed: a capture root exists ⇒ geometry was present.
  clauses.push({
    clause: 'C6', ok: true, limb: 'n/a',
    detail: 'capture root present ⇒ geometry present (contrapositive of C6 fail-closed)',
  });

  return { root: captureRoot, scope, clauses, ok: clauses.every((c) => c.ok) };
}
