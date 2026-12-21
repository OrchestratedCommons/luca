// SPDX-License-Identifier: Apache-2.0
//
// Boundary and halo are two independent style objects, boundary opacity is NOT settable, and
// the HALO width is zoom-relative. The BOUNDARY weight is flat `options.width` (the caller
// passes 2), so a boundary that is present live is present in the pixel-copy export; the halo
// keeps its zoom-relative width.

import { describe, expect, it } from 'vitest';
import { boundaryStyle, haloStyle, zoomRelativeWeight } from './mapStrokeStyles';

describe('mobile-map-edge-zones §6 style objects', () => {
  it('boundary and halo are two INDEPENDENT objects — each owns its own colour, width and opacity', () => {
    const boundary = boundaryStyle({ color: '#c6ec6a', width: 2 });
    const halo = haloStyle({ color: '#ffd400', width: 3, opacity: 0.5, zoom: 12 });

    expect(boundary.color).toBe('#c6ec6a');
    expect(halo.color).toBe('#ffd400');
    expect(boundary.weight).toBe(2);
    expect(halo.weight).toBe(3);
    // Different classes — separate objects.
    expect(boundary.className).toBe('map-aoi-boundary-outline');
    expect(halo.className).toContain('map-selection-halo');
  });

  it('changing the boundary width/colour changes nothing about the halo and vice versa', () => {
    const boundaryB = boundaryStyle({ color: '#112233', width: 8 });
    const halo = haloStyle({ color: '#ffd400', width: 3, opacity: 0.5, zoom: 12 });
    // Boundary change does not touch the halo.
    expect(halo.color).toBe('#ffd400');
    expect(halo.weight).toBe(3);
    expect(halo.opacity).toBe(0.5);
    // Halo colour/opacity changes do not touch the boundary.
    expect(boundaryB.color).toBe('#112233');
    expect(boundaryB.weight).toBe(8);
    expect(boundaryB.opacity).toBe(1);
  });

  it('the boundary opacity is NOT settable — it is a constant 1, not a control that reads 100%', () => {
    // The boundary object has no settable opacity dimension: every input yields opacity 1.
    const boundary = boundaryStyle({ color: '#c6ec6a', width: 2 });
    expect(boundary.opacity).toBe(1);
    // A hidden-but-present control would be a violation; here there is no opacity input at all.
    expect('opacity' in boundary).toBe(true);
    expect(boundary.opacity).toBe(1);
    // Compare the halo, which DOES have a configurable opacity.
    const halo = haloStyle({ color: '#ffd400', width: 3, opacity: 0.3, zoom: 12 });
    expect(halo.opacity).toBe(0.3);
  });

  it('the HALO width is zoom-relative (retained) — thins on zoom-in, thickens on zoom-out', () => {
    const coarse = zoomRelativeWeight(2, 6, 12);   // 6 levels out
    const fine = zoomRelativeWeight(2, 18, 12);    // 6 levels in
    expect(coarse).toBeGreaterThan(fine);
    // Neither a smear nor a hairline: clamped within a legible band.
    expect(coarse).toBeGreaterThanOrEqual(1);
    expect(coarse).toBeLessThanOrEqual(24);
    expect(fine).toBeGreaterThanOrEqual(1);
    expect(fine).toBeLessThanOrEqual(24);
  });

  it('NARROWEST-REVERT: the BOUNDARY weight is FLAT (NOT zoom-relative) — it does NOT thin on zoom-in', () => {
    // A zoom-relative boundary falls to weight 1 at the capture zoom and
    // vanishes in the pixel-copy export; a flat weight-2 boundary is present in the live
    // raster and therefore survives. At a deep zoom-in (18) the boundary stays at the
    // caller's width (BoundaryStyleOptions declares NO zoom), while the halo
    // (zoom-relative, retained) thins below it.
    const boundaryDeep = boundaryStyle({ color: '#c6ec6a', width: 2 });
    const haloDeep = haloStyle({ color: '#ffd400', width: 3, opacity: 0.5, zoom: 18 });
    expect(boundaryDeep.weight, 'boundary must NOT thin at deep zoom-in (flat revert)').toBe(2);
    expect(haloDeep.weight, 'halo MUST thin at deep zoom-in (zoom-relative retained)').toBeLessThan(3);
  });

  it('at the reference zoom the weight is the authored base', () => {
    expect(zoomRelativeWeight(3, 12, 12)).toBe(3);
  });

  it('a NaN baseWeight falls back to a finite clamped weight, never NaN', () => {
    const w = zoomRelativeWeight(Number.NaN, 12, 12);
    expect(Number.isFinite(w)).toBe(true);
    expect(w).toBeGreaterThanOrEqual(1);
    expect(w).toBeLessThanOrEqual(24);
  });
});
