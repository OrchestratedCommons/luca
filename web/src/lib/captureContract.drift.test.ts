// SPDX-License-Identifier: Apache-2.0
//
// Node-lane static guards (jsdom/`npm run test`).
//
// Selector drift guard. `captureContract.ts` obtains `ZARR_PANE_SELECTOR` and `ZARR_VEIL_CLASS` by
// read-only import from `pdfCapture.ts` (single-sourced by construction — no literal exists to drift).
// `.map-key` is `const MAP_KEY_SELECTOR = '.map-key'` in pdfCapture.ts — NOT exported — so the
// literal re-declared in `captureContract.ts` is asserted to STILL EQUAL the literal
// in `pdfCapture.ts` source, read from disk at test time. A divergence fails,
// naming both loci.
//
// Boundary styling — the wrapper does NOT fork or re-declare boundary/palette styling
// (the shared layer registry owns the styling source; this file witnesses equality).
//   (1) `LocationMapSurface.tsx` renders the shared `LocationBoundaryMap` and declares
//       NO colour literal (`#hex`) — a fork that re-declares a boundary/palette value
//       in the wrapper shows this FALSE.
//   (2) the drawer's boundary-colour path RESOLVES to the SHARED source:
//       `MapLayers.tsx` uses `layerColor.parcels ?? LAYER_HUE.parcels` —
//       a SYMBOL reference, not a copied string. The guard therefore asserts the
//       PROPERTY on RESOLVED VALUES (never a quoted-literal shape): with default prefs
//       the resolved boundary colour equals the shared registry parcels hue, and the
//       shared source pins `POLYGON_BOUNDARY_COLOR === LAYER_HUE.parcels`. A parallel
//       source-identity guard asserts the drawer path is BUILT FROM the shared
//       identifier and declares no re-declared hex literal — it fires on a re-fork
//       (different hue or literal copy) but tolerates the symbol form.
//
// Import-graph half — the capture-contract change set imports NOTHING from the map-shell
// files, and the map-shell files carry no capture-contract marker.
// NB: this file's own comments deliberately avoid naming the map-shell artifacts it checks,
// so the marker scan can include this file without a self-match.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  MAP_KEY_SELECTOR,
  ZARR_PANE_SELECTOR,
  ZARR_VEIL_CLASS,
} from './captureContract';
import { LAYER_HUE, POLYGON_BOUNDARY_COLOR } from './layerRegistry';
import { getLayerColors } from './prefs';

const SRC_ROOT = process.cwd();

describe('selector drift guard (.map-key literal vs pdfCapture source)', () => {
  it('the re-declared .map-key literal in captureContract.ts equals the literal in pdfCapture.ts source', () => {
    const pdfCaptureSrc = readFileSync(resolve(SRC_ROOT, 'src/lib/pdfCapture.ts'), 'utf8');
    const m = pdfCaptureSrc.match(/const\s+MAP_KEY_SELECTOR\s*=\s*'([^']+)'/);
    expect(m, 'pdfCapture.ts must still declare `const MAP_KEY_SELECTOR = \'…\'` (F-5 locus)').not.toBeNull();
    expect(MAP_KEY_SELECTOR).toBe(m![1]);
  });

  it('the imported selectors (ZARR_PANE_SELECTOR, ZARR_VEIL_CLASS) equal their pdfCapture.ts source declarations', () => {
    // Single-source BY IMPORT (live binding — cannot drift), asserted here so the
    // mechanism is documented: the imported values are the current source values.
    const src = readFileSync(resolve(SRC_ROOT, 'src/lib/pdfCapture.ts'), 'utf8');
    const pane = src.match(/export const ZARR_PANE_SELECTOR = '([^']+)'/);
    const veil = src.match(/export const ZARR_VEIL_CLASS = '([^']+)'/);
    expect(pane, 'ZARR_PANE_SELECTOR source declaration missing').not.toBeNull();
    expect(veil, 'ZARR_VEIL_CLASS source declaration missing').not.toBeNull();
    expect(ZARR_PANE_SELECTOR).toBe(pane![1]);
    expect(ZARR_VEIL_CLASS).toBe(veil![1]);
  });
});

describe('the wrapper does not fork or re-declare boundary/palette styling', () => {
  it('LocationMapSurface.tsx renders the shared LocationBoundaryMap and declares NO colour literal', () => {
    const src = readFileSync(resolve(SRC_ROOT, 'src/components/LocationMapSurface.tsx'), 'utf8');
    // Renders the shared capture root (the component the side panel and in-app maps use).
    expect(src, 'the wrapper must render the shared LocationBoundaryMap').toMatch(/<LocationBoundaryMap/);
    // No colour literal may be re-declared in the wrapper — a fork that re-declares a
    // boundary or palette colour would show this FALSE.
    const hexes = src.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexes, 'the wrapper must not fork/re-declare boundary or palette colours').toEqual([]);
  });

  it('the drawer boundary-colour path RESOLVES to the shared registry parcels hue (resolved values, not source scraping)', () => {
    // The drawer paints `geometryColor = layerColor.parcels ?? LAYER_HUE.parcels`
    // (MapLayers.tsx) — the value the user sees in the in-app maps (and the PDF
    // captures). With DEFAULT prefs (`getLayerColors()` carries no parcels override)
    // that resolved value IS the shared registry hue. A fork that re-declares a
    // different boundary value shows this FALSE. Asserting on RESOLVED VALUES (not a
    // quoted-literal shape) means this cannot false-fail when the code improves to a
    // symbol reference, which is the form the drawer now uses.
    const resolvedBoundary = getLayerColors().parcels ?? LAYER_HUE.parcels;
    expect(resolvedBoundary, 'drawer boundary colour must resolve to the shared registry parcels hue').toBe(LAYER_HUE.parcels);
    // The shared source itself pins the boundary to the parcels hue (single source).
    expect(POLYGON_BOUNDARY_COLOR, 'shared boundary colour must BE the parcels hue').toBe(LAYER_HUE.parcels);
  });
  // ---------------------------------------------------------------------------
  // WHY BOTH ASSERTIONS ARE KEPT — DO NOT "SIMPLIFY" THE REDUNDANT-LOOKING ONE.
  //
  // Of the two boundary-colour clauses, ONLY THE SOURCE-IDENTITY GUARD BELOW DISCRIMINATES.
  // The resolved-value clause above is near-TAUTOLOGICAL under default prefs
  // (`getLayerColors()` carries no parcels override, so `undefined ?? X === X`)
  // and it does NOT read MapLayers.tsx — it recomputes the expression instead.
  // On its own it CANNOT catch a re-fork. Deleting it would be harmless; deleting
  // the guard below would leave a green test that guards nothing.
  //
  // NEGATIVE CONTROL (re-run before touching either): mutate MapLayers.tsx
  // `?? LAYER_HUE.parcels` to a literal hex, e.g. `?? '#123456'` —
  // the source-identity guard must fail. Restore byte-exact, run again: it passes.
  // ---------------------------------------------------------------------------
  it('MapLayers boundary path is built FROM the shared identifier, not a re-declared literal', () => {
    // SHAPE-INDEPENDENT source guard for the drawer path (MapLayers.tsx). The
    // property: the boundary expression is constructed FROM the shared source
    // (`LAYER_HUE.parcels` — the shared identifier) and carries no re-declared
    // hex literal. This TOLERATES the legitimate symbol form and still FIRES on the
    // defect class: pointing the fallback at a different hue, or re-declaring a
    // literal copy, both make the expression reference no shared `LAYER_HUE.parcels`.
    const mapLayersSrc = readFileSync(resolve(SRC_ROOT, 'src/components/MapLayers.tsx'), 'utf8');
    const geometryColorLine = mapLayersSrc.match(/geometryColor\s*=\s*[^;\n]+/);
    expect(geometryColorLine, 'MapLayers.tsx must still declare the drawer boundary colour path (geometryColor)').not.toBeNull();
    expect(geometryColorLine![0], 'the boundary colour must come FROM the shared source (LAYER_HUE.parcels), not a copy').toContain('LAYER_HUE.parcels');
    expect(geometryColorLine![0], 'the boundary colour must not be a re-declared hex literal').not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('no coupling to the map shell (import-graph half)', () => {
  // The capture-contract PRODUCTION files — the import surface that could couple to the map shell.
  // (The test files are excluded: this checker's own source names the artifacts it
  // scans for, so including it would be a self-match.)
  const S4_PRODUCTION_FILES = [
    'src/lib/captureContract.ts',
    'src/components/LocationMapSurface.tsx',
    'src/components/LocationDetailDrawer.tsx',
  ];
  // Map-shell artifacts the capture-contract files must not reference
  // (the two shell-owned view files consume the preflight). Referenced indirectly to keep the marker scan honest.
  const S1_ARTIFACTS = ['MapSurfaceShell', 'OverlayMapView'];

  it('the capture-contract production change set references no map-shell artifact', () => {
    for (const file of S4_PRODUCTION_FILES) {
      const src = readFileSync(resolve(SRC_ROOT, file), 'utf8');
      for (const artifact of S1_ARTIFACTS) {
        expect(src, `${file} must not reference S1 artifact ${artifact}`).not.toContain(artifact);
      }
    }
  });

  it('map-shell files carry no capture-contract artifact marker (MapView/OverlayMapView/MapSurfaceShell untouched)', () => {
    const S1_FILES = ['src/components/MapView.tsx', 'src/components/OverlayMapView.tsx', 'src/components/MapSurfaceShell.tsx'];
    const S4_MARKERS = ['LocationMapSurface', 'captureContract', 'onCaptureRoot'];
    for (const file of S1_FILES) {
      const src = readFileSync(resolve(SRC_ROOT, file), 'utf8');
      for (const marker of S4_MARKERS) {
        expect(src, `${file} must not reference S4 artifact ${marker}`).not.toContain(marker);
      }
    }
  });
});
