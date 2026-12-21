// SPDX-License-Identifier: Apache-2.0

// web/src/lib/identifyPolygon.ts
//
// Pure point-in-polygon resolver for the all-locations map.
//
// The resolver returns the FULL CONTAINING SET, not a winner. There is no
// single-result variant, and none may be added — collapsing to one winner at
// the geometry layer would make the see-which / cycle-which affordance
// structurally unreachable before the UI ever ran. The array carries
// MEMBERSHIP; the ORDER carries PRESENTATION (see the cycle order below).
// Neither may be read as the other.

import {
  computeBbox,
  type BBox,
} from './mapBounds';
import type { PolygonsOverlayItem } from '../types/results';

export interface IdentifyHit {
  locationId: number;
  name: string | null;
}

type Point = { lat: number; lng: number };

/** Even-odd ray-cast: is `point` inside ring `ring` (array of [lon, lat] vertices)?
 *  Half-open edge convention makes exact-boundary / exact-vertex hits
 *  deterministic (a given point always resolves the same way). */
function pointInRing(ring: number[][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Does `geometry` contain the point? Unwraps Feature / GeometryCollection
 *  wrappers. Any malformed / unsupported geometry yields "not contained"
 *  (never a throw). */
function geometryContains(geometry: any, x: number, y: number): boolean {
  if (!geometry || typeof geometry !== 'object') return false;

  const type = geometry.type;
  if (type === 'Feature') {
    return geometryContains(geometry.geometry, x, y);
  }
  if (type === 'GeometryCollection') {
    const geoms = (geometry.geometries ?? []) as unknown[];
    return geoms.some((g) => geometryContains(g, x, y));
  }
  if (type === 'Polygon') {
    const rings = (geometry.coordinates ?? []) as number[][][];
    if (rings.length === 0) return false;
    // Contained iff inside the outer ring AND inside none of the hole rings.
    if (!pointInRing(rings[0], x, y)) return false;
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(rings[h], x, y)) return false;
    }
    return true;
  }
  if (type === 'MultiPolygon') {
    const polys = (geometry.coordinates ?? []) as number[][][][];
    return polys.some((rings) => {
      if (rings.length === 0) return false;
      if (!pointInRing(rings[0], x, y)) return false;
      for (let h = 1; h < rings.length; h++) {
        if (pointInRing(rings[h], x, y)) return false;
      }
      return true;
    });
  }
  return false;
}

function bboxAreaDeg2(bbox: BBox): number {
  return (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]);
}

/**
 * ALL features whose geometry contains `point`, in the deterministic cycle
 * order: smallest bbox area first (sort key only — never treated as a
 * polygon area), then lowest `load_order` (nulls last), then lowest
 * `location_id`. Empty array ⇒ the point is inside no polygon. NEVER
 * truncated, NEVER capped.
 */
export function identifyAt(
  features: PolygonsOverlayItem[],
  point: Point,
): IdentifyHit[] {
  const x = point.lng;
  const y = point.lat;

  const hits: { hit: IdentifyHit; bbox: BBox | null; loadOrder: number | null; locationId: number }[] = [];

  for (const f of features) {
    if (f.geometry_geojson == null) continue;

    // Cheap reject by bounding box.
    const bbox = computeBbox(f.geometry_geojson);
    if (!bbox) continue;
    if (x < bbox[0] || x > bbox[2] || y < bbox[1] || y > bbox[3]) continue;

    if (!geometryContains(f.geometry_geojson, x, y)) continue;

    hits.push({
      hit: { locationId: f.location_id, name: f.name },
      bbox,
      loadOrder: f.load_order,
      locationId: f.location_id,
    });
  }

  hits.sort((a, b) => {
    const areaA = a.bbox ? bboxAreaDeg2(a.bbox) : Infinity;
    const areaB = b.bbox ? bboxAreaDeg2(b.bbox) : Infinity;
    if (areaA !== areaB) return areaA - areaB;
    // Tie → lowest load_order, nulls last.
    const la = a.loadOrder;
    const lb = b.loadOrder;
    if (la == null && lb == null) {
      // fall through to location_id
    } else if (la == null) {
      return 1;
    } else if (lb == null) {
      return -1;
    } else if (la !== lb) {
      return la - lb;
    }
    // Tie → lowest location_id (makes the order TOTAL).
    return a.locationId - b.locationId;
  });

  return hits.map((h) => h.hit);
}
