// SPDX-License-Identifier: Apache-2.0

import type { LatLngBounds } from './mapBounds';

export type ExtentSource = 'bounds' | 'centroid' | 'fallback';

export interface ExtentInput {
  bounds: LatLngBounds | null;
  centroid: [number, number] | null;
  settled: boolean;
}

export interface ExtentResolution {
  ready: boolean;
  source: ExtentSource | null;
  center: [number, number] | null;
}

export const FALLBACK_CENTER: [number, number] = [4.6, -74.1];

function isValidLat(lat: number): boolean {
  return Number.isFinite(lat) && lat >= -90 && lat <= 90;
}

function isValidLon(lon: number): boolean {
  return Number.isFinite(lon) && lon >= -180 && lon <= 180;
}

export function isValidBounds(bounds: LatLngBounds | null): bounds is LatLngBounds {
  if (!bounds || !Array.isArray(bounds) || bounds.length !== 2) return false;
  const [sw, ne] = bounds;
  if (!Array.isArray(sw) || !Array.isArray(ne) || sw.length !== 2 || ne.length !== 2) return false;

  return (
    isValidLat(sw[0]) &&
    isValidLon(sw[1]) &&
    isValidLat(ne[0]) &&
    isValidLon(ne[1])
  );
}

export function isValidCentroid(centroid: [number, number] | null): centroid is [number, number] {
  if (!centroid) return false;
  const [lat, lon] = centroid;
  return isValidLat(lat) && isValidLon(lon);
}

export function boundsCenter(bounds: LatLngBounds): [number, number] {
  return [
    (bounds[0][0] + bounds[1][0]) / 2,
    (bounds[0][1] + bounds[1][1]) / 2,
  ];
}

export function resolveExtent(input: ExtentInput): ExtentResolution {
  if (!input.settled) return { ready: false, source: null, center: null };

  if (isValidBounds(input.bounds)) {
    return {
      ready: true,
      source: 'bounds',
      center: boundsCenter(input.bounds),
    };
  }

  if (isValidCentroid(input.centroid)) {
    return {
      ready: true,
      source: 'centroid',
      center: input.centroid,
    };
  }

  return {
    ready: true,
    source: 'fallback',
    center: FALLBACK_CENTER,
  };
}
