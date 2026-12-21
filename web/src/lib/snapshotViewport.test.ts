// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compute2xBboxBounds } from './mapBounds';
import { makeSnapshotViewport, viewportKey, viewportsIdentical } from './snapshotViewport';
import type { LatLngBounds } from './mapBounds';

function buildFromBounds(bounds: LatLngBounds, widthPx = 800, heightPx = 600) {
  return makeSnapshotViewport({ bounds, widthPx, heightPx });
}

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  return '';
}

describe('snapshotViewport', () => {
  it('reuses extentReady range validation instead of introducing a second bounds range validator', () => {
    const sourcePath = join(process.cwd(), 'src/lib/snapshotViewport.ts');
    const src = readFileSync(sourcePath, 'utf8');

    expect(src.includes("from './extentReady'"), 'imports extentReady').toBe(true);
    expect(src.includes('isValidBounds'), 'uses isValidBounds').toBe(true);

    const forbiddenRangeChecks = [
      />=\s*-90/,
      /<=\s*90/,
      />=\s*-180/,
      /<=\s*180/,
    ];

    for (const pattern of forbiddenRangeChecks) {
      expect(pattern.test(src), `forbidden range-check pattern ${String(pattern)}`).toBe(false);
    }
  });

  it('stays pure and contains no readiness-domain tokens', () => {
    const sourcePath = join(process.cwd(), 'src/lib/snapshotViewport.ts');
    const src = readFileSync(sourcePath, 'utf8');

    const forbidden = [
      "from 'react'",
      'from "react"',
      "from 'leaflet'",
      'from "leaflet"',
      'fetch(',
      'document.',
      'window.',
      'tile',
      'pending',
      'settled',
      'payload',
      'READY',
    ];

    for (const token of forbidden) {
      expect(src.includes(token), `forbidden token ${token}`).toBe(false);
    }
  });

  it('negative control: deep-freezes viewport and nested bounds; mutation attempts throw and key is stable', () => {
    const viewport = buildFromBounds([[0, 0], [10, 10]], 640, 480);
    const before = viewportKey(viewport);

    const mutableViewport = viewport as unknown as { bounds: LatLngBounds; widthPx: number };

    expect(() => {
      mutableViewport.bounds = [[1, 1], [2, 2]];
    }).toThrow(TypeError);

    expect(() => {
      (viewport.bounds as unknown as Array<[number, number]>)[0] = [2, 2];
    }).toThrow(TypeError);

    expect(() => {
      (viewport.bounds[0] as unknown as number[])[0] = 9;
    }).toThrow(TypeError);

    expect(() => {
      mutableViewport.widthPx = 1;
    }).toThrow(TypeError);

    expect(viewport.bounds).toEqual([[0, 0], [10, 10]]);
    expect(viewport.widthPx).toBe(640);
    expect(viewportKey(viewport)).toBe(before);

    expect(Object.isFrozen(viewport)).toBe(true);
    expect(Object.isFrozen(viewport.bounds)).toBe(true);
    expect(Object.isFrozen(viewport.bounds[0])).toBe(true);
    expect(Object.isFrozen(viewport.bounds[1])).toBe(true);
  });

  it('negative control: copies caller bounds at construction (post-construction caller mutation has no effect)', () => {
    const callerBounds: LatLngBounds = [[1, 2], [3, 4]];
    const viewport = buildFromBounds(callerBounds);

    callerBounds[0][0] = 99;
    callerBounds[0][1] = 98;
    callerBounds[1][0] = 97;
    callerBounds[1][1] = 96;

    expect(viewport.bounds).toEqual([[1, 2], [3, 4]]);
  });

  it('negative control: registration comparison is exact (1e-9 coordinate shift or one-pixel delta is not identical)', () => {
    const base = buildFromBounds([[0, 0], [10, 10]], 800, 600);
    const tinyShift = buildFromBounds([[0, 0], [10, 10 + 1e-9]], 800, 600);
    const widthShift = buildFromBounds([[0, 0], [10, 10]], 801, 600);

    expect(viewportsIdentical(base, tinyShift)).toBe(false);
    expect(viewportsIdentical(base, widthShift)).toBe(false);
  });

  it('default radiusMeters is 1000 and derived bounds contain the provided center', () => {
    const center: [number, number] = [4.6, -74.1];
    const viewport = makeSnapshotViewport({ center, widthPx: 900, heightPx: 700 });
    const [sw, ne] = viewport.bounds;

    expect(sw[0]).toBeLessThan(center[0]);
    expect(ne[0]).toBeGreaterThan(center[0]);
    expect(sw[1]).toBeLessThan(center[1]);
    expect(ne[1]).toBeGreaterThan(center[1]);
  });

  it('negative control: reversed and zero-height latitude bounds are rejected', () => {
    const badBounds: LatLngBounds[] = [
      [[10, 10], [0, 0]],
      [[10, 0], [0, 10]],
      [[5, 5], [5, 5]],
    ];

    for (const bounds of badBounds) {
      expect(() => buildFromBounds(bounds)).toThrow(/south < north/i);
    }
  });

  it('negative control: invalid widthPx/heightPx values throw and name the field', () => {
    const invalidValues = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];

    for (const badWidth of invalidValues) {
      expect(() => {
        makeSnapshotViewport({ bounds: [[0, 0], [10, 10]], widthPx: badWidth, heightPx: 200 });
      }).toThrow(/widthPx/);
    }

    for (const badHeight of invalidValues) {
      expect(() => {
        makeSnapshotViewport({ bounds: [[0, 0], [10, 10]], widthPx: 200, heightPx: badHeight });
      }).toThrow(/heightPx/);
    }
  });

  it('negative control: invalid radiusMeters values throw and name radiusMeters', () => {
    const invalidRadiusValues = [0, -1, Number.NaN, Number.POSITIVE_INFINITY];

    for (const radiusMeters of invalidRadiusValues) {
      expect(() => {
        makeSnapshotViewport({
          center: [0, 0],
          radiusMeters,
          widthPx: 640,
          heightPx: 480,
        });
      }).toThrow(/radiusMeters/);
    }
  });

  it('negative control: pole-degenerate windows are refused with named pole/zero-area message distinct from generic ordering', () => {
    const genericMessage = thrownMessage(() => buildFromBounds([[5, 10], [5, 20]]));
    const northPoleMessage = thrownMessage(() => buildFromBounds([[90, 10], [90, 20]]));
    const southPoleMessage = thrownMessage(() => buildFromBounds([[-90, 10], [-90, 20]]));

    expect(genericMessage).toMatch(/south < north/i);
    expect(genericMessage).not.toMatch(/pole/i);

    expect(northPoleMessage).toMatch(/pole|zero-area/i);
    expect(southPoleMessage).toMatch(/pole|zero-area/i);

    expect(() => buildFromBounds([[89.9, 10], [90, 20]])).not.toThrow();
  });

  it('negative control: antimeridian-crossing windows are refused with a named antimeridian message', () => {
    const genericMessage = thrownMessage(() => buildFromBounds([[10, 0], [0, 10]]));
    const antimeridianMessage = thrownMessage(() => buildFromBounds([[0, 170], [10, -170]]));

    expect(genericMessage).toMatch(/south < north/i);
    expect(genericMessage).not.toMatch(/antimeridian/i);

    expect(antimeridianMessage).toMatch(/antimeridian/i);
    expect(antimeridianMessage).not.toMatch(/south < north/i);

    expect(() => buildFromBounds([[0, 170], [10, 175]])).not.toThrow();
  });

  it('negative control: unsatisfiable radius throws message naming radiusMeters', () => {
    expect(() => {
      makeSnapshotViewport({
        center: [89.9, 0],
        radiusMeters: 5_000_000,
        widthPx: 700,
        heightPx: 500,
      });
    }).toThrow(/radiusMeters/);
  });

  it('point geometry touching the pole does not collapse both latitudes to 90 in current producer path', () => {
    const bounds = compute2xBboxBounds({ type: 'Point', coordinates: [0, 90] });
    expect(bounds).not.toBeNull();

    const [sw, ne] = bounds!;
    expect(sw[0]).not.toBe(90);
    expect(ne[0]).toBe(90);
  });
});
