// SPDX-License-Identifier: Apache-2.0

import { isValidBounds, isValidCentroid } from './extentReady';
import type { LatLngBounds } from './mapBounds';

const DEFAULT_RADIUS_METERS = 1_000;
const EARTH_RADIUS_METERS = 6_371_008.8;
const POLE_ABS_LATITUDE = 90;

export interface SnapshotViewport {
  readonly bounds: LatLngBounds;
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface SnapshotViewportBoundsInput {
  bounds: LatLngBounds;
  widthPx: number;
  heightPx: number;
}

export interface SnapshotViewportCenterInput {
  center: [number, number];
  radiusMeters?: number;
  widthPx: number;
  heightPx: number;
}

export type SnapshotViewportInput = SnapshotViewportBoundsInput | SnapshotViewportCenterInput;

type BoundsSource = 'bounds' | 'radius';

function assertFinitePositiveInteger(value: number, field: 'widthPx' | 'heightPx'): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`snapshotViewport: ${field} must be a finite positive integer`);
  }
}

function assertFinitePositiveRadius(radiusMeters: number): void {
  if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    throw new RangeError('snapshotViewport: radiusMeters must be a finite number greater than 0');
  }
}

function throwBoundsViolation(source: BoundsSource, boundsMessage: string, radiusReason: string): never {
  if (source === 'radius') {
    throw new RangeError(`snapshotViewport: radiusMeters is unsatisfiable (${radiusReason})`);
  }

  throw new RangeError(boundsMessage);
}

function validateBoundsRanges(bounds: LatLngBounds, source: BoundsSource): void {
  if (!isValidBounds(bounds)) {
    throwBoundsViolation(
      source,
      'snapshotViewport: bounds must contain finite latitude/longitude values within supported ranges',
      'derived bounds are outside supported geographic ranges',
    );
  }
}

function validateBoundsGeometry(bounds: LatLngBounds, source: BoundsSource): void {
  const [sw, ne] = bounds;
  const [swLat, swLon] = sw;
  const [neLat, neLon] = ne;

  if (swLat >= neLat) {
    if (swLat === neLat && Math.abs(swLat) === POLE_ABS_LATITUDE) {
      throwBoundsViolation(
        source,
        'snapshotViewport: bounds collapse at the pole (zero-area latitude span at ±90°)',
        'derived bounds collapse at the pole',
      );
    }

    throwBoundsViolation(
      source,
      'snapshotViewport: bounds latitude must satisfy south < north',
      'derived bounds latitude span is zero or reversed',
    );
  }

  if (swLon > neLon) {
    throwBoundsViolation(
      source,
      'snapshotViewport: bounds cross the antimeridian (sw.lon > ne.lon)',
      'derived bounds cross the antimeridian',
    );
  }

  if (swLon === neLon) {
    throwBoundsViolation(
      source,
      'snapshotViewport: bounds longitude must satisfy west < east',
      'derived bounds longitude span is zero',
    );
  }
}

function validateBounds(bounds: LatLngBounds, source: BoundsSource): void {
  validateBoundsRanges(bounds, source);
  validateBoundsGeometry(bounds, source);
}

function deriveBoundsFromCenter(center: [number, number], radiusMeters: number): LatLngBounds {
  const [lat, lon] = center;
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS;
  const latDeltaDegrees = (angularDistance * 180) / Math.PI;
  const latRadians = (lat * Math.PI) / 180;
  const lonDeltaDegrees = (angularDistance * 180) / (Math.PI * Math.abs(Math.cos(latRadians)));

  return [
    [lat - latDeltaDegrees, lon - lonDeltaDegrees],
    [lat + latDeltaDegrees, lon + lonDeltaDegrees],
  ];
}

function normalizeBounds(input: SnapshotViewportInput): LatLngBounds {
  const hasBounds = 'bounds' in input;
  const hasCenter = 'center' in input;

  if (hasBounds === hasCenter) {
    throw new TypeError('snapshotViewport: provide exactly one of bounds or center');
  }

  if (hasBounds) {
    if ('radiusMeters' in input) {
      throw new TypeError('snapshotViewport: radiusMeters requires center input');
    }

    validateBounds(input.bounds, 'bounds');
    return input.bounds;
  }

  if (!Array.isArray(input.center) || input.center.length !== 2 || !isValidCentroid(input.center)) {
    throw new RangeError('snapshotViewport: center must be a valid [lat, lon] pair');
  }

  const radiusMeters = input.radiusMeters ?? DEFAULT_RADIUS_METERS;
  assertFinitePositiveRadius(radiusMeters);

  const derivedBounds = deriveBoundsFromCenter(input.center, radiusMeters);
  validateBounds(derivedBounds, 'radius');
  return derivedBounds;
}

function copyBounds(bounds: LatLngBounds): LatLngBounds {
  const [sw, ne] = bounds;
  return [
    [sw[0], sw[1]],
    [ne[0], ne[1]],
  ];
}

function deepFreezeViewport(viewport: SnapshotViewport): SnapshotViewport {
  Object.freeze(viewport.bounds[0]);
  Object.freeze(viewport.bounds[1]);
  Object.freeze(viewport.bounds);
  return Object.freeze(viewport);
}

export function makeSnapshotViewport(input: SnapshotViewportInput): SnapshotViewport {
  assertFinitePositiveInteger(input.widthPx, 'widthPx');
  assertFinitePositiveInteger(input.heightPx, 'heightPx');

  const normalizedBounds = normalizeBounds(input);
  const copiedBounds = copyBounds(normalizedBounds);

  return deepFreezeViewport({
    bounds: copiedBounds,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
  });
}

export function viewportKey(viewport: SnapshotViewport): string {
  const [[swLat, swLon], [neLat, neLon]] = viewport.bounds;
  return `${swLat},${swLon}|${neLat},${neLon}|${viewport.widthPx}x${viewport.heightPx}`;
}

export function viewportsIdentical(a: SnapshotViewport, b: SnapshotViewport): boolean {
  return (
    a.widthPx === b.widthPx &&
    a.heightPx === b.heightPx &&
    a.bounds[0][0] === b.bounds[0][0] &&
    a.bounds[0][1] === b.bounds[0][1] &&
    a.bounds[1][0] === b.bounds[1][0] &&
    a.bounds[1][1] === b.bounds[1][1]
  );
}
