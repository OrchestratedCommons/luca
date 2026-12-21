// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { identifyAt } from './identifyPolygon';
import type { PolygonsOverlayItem } from '../types/results';

function mk(
  location_id: number,
  load_order: number | null,
  name: string | null,
  coordinates: unknown,
): PolygonsOverlayItem {
  return {
    location_id,
    load_order,
    name,
    status: 'ok',
    centroid_lat: null,
    centroid_lon: null,
    total_area_ha: 0,
    // `coordinates` here is a single ring; wrap it as GeoJSON Polygon
    // coordinates (an array of rings: [outer, holes...]).
    geometry_geojson: { type: 'Polygon', coordinates: [coordinates] } as any,
  };
}

const square = (minX: number, minY: number, maxX: number, maxY: number) =>
  [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];

describe('identifyAt — pure point-in-polygon resolver', () => {
  it('point strictly inside a single polygon returns exactly that polygon', () => {
    const a = mk(1, 1, 'A', square(0, 0, 10, 10));
    const result = identifyAt([a], { lat: 5, lng: 5 });
    expect(result).toEqual([{ locationId: 1, name: 'A' }]);
  });

  it('overlapping polygons — point inside both → set length 2, smallest bbox first (B leads)', () => {
    const a = mk(1, 1, 'A (large)', square(0, 0, 10, 10));
    const b = mk(2, 2, 'B (small)', square(4, 4, 6, 6));
    const result = identifyAt([a, b], { lat: 5, lng: 5 });
    expect(result).toHaveLength(2);
    expect(result[0].locationId).toBe(2); // B leads (smallest bbox)
    expect(result[1].locationId).toBe(1);
  });

  it('nested polygons — point inside inner → both inner and outer, inner first', () => {
    const outer = mk(1, 1, 'Outer', square(0, 0, 10, 10));
    const inner = mk(2, 1, 'Inner', square(4, 4, 6, 6));
    const result = identifyAt([outer, inner], { lat: 5, lng: 5 });
    expect(result).toHaveLength(2);
    expect(result[0].locationId).toBe(2); // inner first (smallest bbox)
    expect(result[1].locationId).toBe(1);
  });

  it('adjacent non-overlapping — point inside A only → set is exactly [A], never the neighbour', () => {
    const a = mk(1, 1, 'A', square(0, 0, 5, 5));
    const b = mk(2, 1, 'B', square(5, 0, 10, 5));
    const result = identifyAt([a, b], { lat: 2, lng: 2 });
    expect(result).toEqual([{ locationId: 1, name: 'A' }]);
  });

  it('point inside a hole → the polygon is NOT in the set', () => {
    const withHole = {
      location_id: 1,
      load_order: 1,
      name: 'Holey',
      status: 'ok',
      centroid_lat: null,
      centroid_lon: null,
      total_area_ha: 0,
      geometry_geojson: {
        type: 'Polygon',
        coordinates: [square(0, 0, 10, 10), square(4, 4, 6, 6)],
      } as any,
    };
    const result = identifyAt([withHole], { lat: 5, lng: 5 });
    expect(result).toEqual([]);
  });

  it('point outside every polygon → empty array', () => {
    const a = mk(1, 1, 'A', square(0, 0, 10, 10));
    const result = identifyAt([a], { lat: 50, lng: 50 });
    expect(result).toEqual([]);
  });

  it('equal bbox areas → load_order / location_id tie-break, and order is byte-identical across a reversed input array', () => {
    // Two OVERLAPPING, equal-area (same bbox) squares; both contain the point.
    const x = mk(10, 2, 'X', square(0, 0, 8, 8)); // load_order 2
    const y = mk(5, 1, 'Y', square(4, 0, 12, 8)); // load_order 1 (same area 64)
    const point = { lat: 4, lng: 6 };

    const forward = identifyAt([x, y], point);
    const reversed = identifyAt([y, x], point);

    expect(forward).toHaveLength(2);
    // lowest load_order first (Y, load_order 1), then X.
    expect(forward.map((h) => h.locationId)).toEqual([5, 10]);

    // Byte-identical regardless of input array order.
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it('null load_order sorts after any numeric load_order (AC §4.4)', () => {
    const a = mk(1, null, 'A', square(0, 0, 8, 8));
    const b = mk(2, 1, 'B', square(4, 0, 12, 8));
    const result = identifyAt([a, b], { lat: 4, lng: 6 });
    expect(result.map((h) => h.locationId)).toEqual([2, 1]);
  });

  it('lower location_id breaks a total tie when bbox area AND load_order are equal', () => {
    const a = mk(20, 1, 'A', square(0, 0, 8, 8));
    const b = mk(10, 1, 'B', square(4, 0, 12, 8));
    const result = identifyAt([a, b], { lat: 4, lng: 6 });
    expect(result.map((h) => h.locationId)).toEqual([10, 20]);
  });

  it('returns empty for features with null geometry', () => {
    const noGeom: PolygonsOverlayItem = {
      location_id: 1,
      load_order: 1,
      name: 'NoGeom',
      status: 'ok',
      centroid_lat: null,
      centroid_lon: null,
      total_area_ha: 0,
      geometry_geojson: null,
    };
    expect(identifyAt([noGeom], { lat: 5, lng: 5 })).toEqual([]);
  });
});
