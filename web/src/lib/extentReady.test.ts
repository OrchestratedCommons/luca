// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  FALLBACK_CENTER,
  boundsCenter,
  isValidBounds,
  isValidCentroid,
  resolveExtent,
} from './extentReady';

describe('extentReady helpers', () => {
  const BOUNDS: [[number, number], [number, number]] = [[4.5, -74.2], [4.7, -74.0]];

  it('is not ready while unsettled (even when bounds + centroid are present)', () => {
    expect(resolveExtent({ bounds: BOUNDS, centroid: [4.6, -74.1], settled: false })).toEqual({
      ready: false,
      source: null,
      center: null,
    });
  });

  it('prefers bounds over centroid when settled', () => {
    expect(resolveExtent({ bounds: BOUNDS, centroid: [1, 2], settled: true })).toEqual({
      ready: true,
      source: 'bounds',
      center: [4.6, -74.1],
    });
  });

  it('uses centroid when settled and bounds are absent', () => {
    expect(resolveExtent({ bounds: null, centroid: [4.6, -74.1], settled: true })).toEqual({
      ready: true,
      source: 'centroid',
      center: [4.6, -74.1],
    });
  });

  it('uses fallback when settled and neither bounds nor centroid are usable', () => {
    expect(resolveExtent({ bounds: null, centroid: null, settled: true })).toEqual({
      ready: true,
      source: 'fallback',
      center: FALLBACK_CENTER,
    });
  });

  it('falls through malformed bounds to centroid', () => {
    const malformed = [[Number.NaN, -74.2], [4.7, -74.0]] as any;
    expect(resolveExtent({ bounds: malformed, centroid: [4.6, -74.1], settled: true })).toEqual({
      ready: true,
      source: 'centroid',
      center: [4.6, -74.1],
    });
  });

  it('rejects out-of-range bounds and falls through to centroid', () => {
    const outOfRange = [[200, -74.2], [201, -74.0]] as any;
    expect(resolveExtent({ bounds: outOfRange, centroid: [4.6, -74.1], settled: true })).toEqual({
      ready: true,
      source: 'centroid',
      center: [4.6, -74.1],
    });
  });

  it('negative-control: pre-fix finite-only bounds check would accept out-of-range bounds', () => {
    const outOfRange = [[200, -74.2], [201, -74.0]] as any;

    // Mirrors the earlier finite-only check: shape + Number.isFinite only.
    const oldFiniteOnlyAcceptsBounds = (bounds: any): boolean => {
      if (!bounds || !Array.isArray(bounds) || bounds.length !== 2) return false;
      const [sw, ne] = bounds;
      if (!Array.isArray(sw) || !Array.isArray(ne) || sw.length !== 2 || ne.length !== 2) return false;
      return [sw[0], sw[1], ne[0], ne[1]].every((n) => Number.isFinite(n));
    };

    expect(oldFiniteOnlyAcceptsBounds(outOfRange)).toBe(true);
    expect(isValidBounds(outOfRange)).toBe(false);

    expect(resolveExtent({ bounds: outOfRange, centroid: [4.6, -74.1], settled: true })).toMatchObject({
      ready: true,
      source: 'centroid',
      center: [4.6, -74.1],
    });

    expect(resolveExtent({ bounds: outOfRange, centroid: [999, 0], settled: true })).toMatchObject({
      ready: true,
      source: 'fallback',
      center: FALLBACK_CENTER,
    });
  });

  it('regression: finite but out-of-range bounds do not open readiness and then fall through safely', () => {
    const outOfRange = [[200, 45], [201, 46]] as any; // finite but invalid lat values

    // Before settlement, readiness must remain closed (no mount gate open).
    expect(resolveExtent({ bounds: outOfRange, centroid: [4.6, -74.1], settled: false })).toEqual({
      ready: false,
      source: null,
      center: null,
    });

    // After settlement, invalid bounds must take existing non-throw fallback flow.
    expect(resolveExtent({ bounds: outOfRange, centroid: [999, 0], settled: true })).toEqual({
      ready: true,
      source: 'fallback',
      center: FALLBACK_CENTER,
    });

    // Control: valid bounds still report ready from bounds path (mount gate open).
    expect(resolveExtent({ bounds: BOUNDS, centroid: null, settled: true })).toEqual({
      ready: true,
      source: 'bounds',
      center: [4.6, -74.1],
    });
  });

  it('rejects out-of-range centroid and falls back', () => {
    expect(resolveExtent({ bounds: null, centroid: [999, 0], settled: true })).toEqual({
      ready: true,
      source: 'fallback',
      center: FALLBACK_CENTER,
    });
  });

  it('accepts [0, 0] as a valid centroid', () => {
    expect(resolveExtent({ bounds: null, centroid: [0, 0], settled: true })).toEqual({
      ready: true,
      source: 'centroid',
      center: [0, 0],
    });
  });

  it('computes bounds center', () => {
    expect(boundsCenter(BOUNDS)).toEqual([4.6, -74.1]);
  });

  it('validates bounds and centroid guards', () => {
    expect(isValidBounds(null)).toBe(false);
    expect(isValidBounds(undefined as any)).toBe(false);
    expect(isValidBounds([[1, 2]] as any)).toBe(false);
    expect(isValidBounds([[200, 0], [201, 1]] as any)).toBe(false);
    expect(isValidBounds([[0, 200], [1, 201]] as any)).toBe(false);
    expect(isValidBounds(BOUNDS)).toBe(true);

    expect(isValidCentroid(null)).toBe(false);
    expect(isValidCentroid([Number.NaN, 1] as any)).toBe(false);
    expect(isValidCentroid([91, 0] as any)).toBe(false);
    expect(isValidCentroid([4.6, -74.1])).toBe(true);
  });
});
