// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { extractCoords, computeBbox, expand2x, compute2xBboxBounds } from './mapBounds';

describe('mapBounds pure math calculations', () => {
  it('extractCoords recursively extracts lat/lons', () => {
    const geo = {
      type: 'Polygon',
      coordinates: [
        [[10, 20], [30, 40], [10, 20]],
      ],
    };
    expect(extractCoords(geo)).toEqual([[10, 20], [30, 40], [10, 20]]);
  });

  it('computeBbox returns correct min/max', () => {
    const geo = {
      type: 'Polygon',
      coordinates: [
        [[10, 40], [20, 30], [10, 40]],
      ],
    };
    expect(computeBbox(geo)).toEqual([10, 30, 20, 40]);
  });

  it('expand2x expands correctly centered (asymmetric coords)', () => {
    // lon [100, 110] (span 10), lat [-40, -30] (span 10)
    // center lon = 105, center lat = -35
    // span * 2 = 20
    // lon range: [105 - 10, 105 + 10] = [95, 115]
    // lat range: [-35 - 10, -35 + 10] = [-45, -25]
    const bbox: [number, number, number, number] = [100, -40, 110, -30];
    const expanded = expand2x(bbox);
    expect(expanded).toEqual([95, -45, 115, -25]);
  });

  it('compute2xBboxBounds returns Leaflet [lat, lon] tuples and clamps', () => {
    const geo = {
      type: 'Polygon',
      coordinates: [
        [[100, -40], [110, -30], [100, -40]],
      ],
    };
    const bounds = compute2xBboxBounds(geo);
    // LatLngBounds = [[south, west], [north, east]]
    // Expected SW: lat -45, lon 95
    // Expected NE: lat -25, lon 115
    expect(bounds).toEqual([
      [-45, 95],
      [-25, 115],
    ]);
  });

  it('handles degenerate / point geometries with DEG_EPSILON pad', () => {
    const geo = {
      type: 'Point',
      coordinates: [100, -40],
    };
    const bounds = compute2xBboxBounds(geo);
    expect(bounds).not.toBeNull();
    const [sw, ne] = bounds!;
    const latSpan = ne[0] - sw[0];
    const lonSpan = ne[1] - sw[1];
    // expand2x pads by DEG_EPSILON (0.01) if zero span.
    // Expands by adding d / 2, subtracting d / 2.
    // Let's verify width/height are precisely equal to 0.01
    expect(latSpan).toBeCloseTo(0.01, 5);
    expect(lonSpan).toBeCloseTo(0.01, 5);
    // Center remains unchanged
    const centerLat = (sw[0] + ne[0]) / 2;
    const centerLon = (sw[1] + ne[1]) / 2;
    expect(centerLat).toBeCloseTo(-40, 5);
    expect(centerLon).toBeCloseTo(100, 5);
  });
});
