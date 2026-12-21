// SPDX-License-Identifier: Apache-2.0

// Map bounds helpers.

/** [south, west] and [north, east] as [lat, lon] pairs — Leaflet LatLngBoundsExpression. */
export type LatLngBounds = [[number, number], [number, number]];

/** Raw [minLon, minLat, maxLon, maxLat] — GeoJSON axis order (lon,lat). */
export type BBox = [number, number, number, number];

/**
 * Bounds epsilon pad (approx 1.1km) to handle single-point / degenerate polygons
 */
const DEG_EPSILON = 0.01;

function clampLat(lat: number): number {
  return Math.max(-90, Math.min(90, lat));
}

function clampLon(lon: number): number {
  return Math.max(-180, Math.min(180, lon));
}

/**
 * Extract all [lon, lat] coordinates from any GeoJSON geometry object (recursively).
 */
export function extractCoords(geometry: any): Array<[number, number]> {
  if (!geometry || typeof geometry !== 'object') return [];
  const coords: Array<[number, number]> = [];

  function recurse(val: any) {
    if (Array.isArray(val)) {
      if (val.length === 2 && typeof val[0] === 'number' && typeof val[1] === 'number') {
        coords.push([val[0], val[1]]);
      } else {
        for (const item of val) {
          recurse(item);
        }
      }
    } else if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) {
        recurse(val[k]);
      }
    }
  }

  recurse(geometry);
  return coords;
}

/**
 * Compute the raw bounding box [minLon, minLat, maxLon, maxLat] of a geometry.
 */
export function computeBbox(geometry: any): BBox | null {
  const coords = extractCoords(geometry);
  if (coords.length === 0) return null;

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }

  return [minLon, minLat, maxLon, maxLat];
}

/**
 * Expand a bbox 2x centered.
 * dLon = maxLon - minLon. If zero, pad with DEG_EPSILON.
 * minLon -= dLon / 2, maxLon += dLon / 2.
 */
export function expand2x(bbox: BBox): BBox {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  let dLon = maxLon - minLon;
  let dLat = maxLat - minLat;

  if (dLon === 0) dLon = DEG_EPSILON;
  if (dLat === 0) dLat = DEG_EPSILON;

  return [
    minLon - dLon / 2,
    minLat - dLat / 2,
    maxLon + dLon / 2,
    maxLat + dLat / 2,
  ];
}

/**
 * Compute 2x-expanded LatLngBounds for a GeoJSON geometry.
 */
export function compute2xBboxBounds(geometry: any): LatLngBounds | null {
  const bbox = computeBbox(geometry);
  if (!bbox) return null;
  const [minLon, minLat, maxLon, maxLat] = expand2x(bbox);
  return [
    [clampLat(minLat), clampLon(minLon)], // south-west [lat, lon]
    [clampLat(maxLat), clampLon(maxLon)], // north-east [lat, lon]
  ];
}
