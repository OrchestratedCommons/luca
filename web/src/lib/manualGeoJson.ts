// SPDX-License-Identifier: Apache-2.0

/**
 * Client-side GeoJSON synthesis for the "Manually add a single location" block.
 *
 * This module is PURE: every function is deterministic and isolated from React, so the
 * emitted GeoJSON can be unit-tested literally. It does NOT create a second upload
 * pipeline — it only turns typed entries into a single-Feature `.geojson` File that the
 * EXISTING `submitUpload` path consumes, byte-identical in shape to a user-supplied file.
 *
 * This file is an input-surface helper, not a new backend route and
 * not a new ingest branch.
 */

/** WGS84 decimal-degree bounds. A latitude of 120 is the one mechanical signal that a
 *  lat/lon pair was typed transposed, so range is validated here (and re-validated on
 *  submit — the backend's refusals remain authoritative). */
export const WGS_LAT = { min: -90, max: 90 };
export const WGS_LON = { min: -180, max: 180 };

export type GeometryMode = 'point' | 'polygon';

export interface LatLonPair {
  lat: string;
  lon: string;
}

export interface ManualBuildInput {
  name: string;
  mode: GeometryMode;
  /** Point mode input — the order here is "lat then lon" (as the user reads the fields). */
  point?: LatLonPair;
  /** Polygon mode input — >= 3 pairs. The closing pair is appended by the builder. */
  polygon?: LatLonPair[];
}

export interface BuiltGeoJson {
  /** The single-Feature FeatureCollection to serialize into the synthesized `.geojson`. */
  featureCollection: {
    type: 'FeatureCollection';
    features: {
      type: 'Feature';
      properties: { name: string };
      geometry:
        | { type: 'Point'; coordinates: number[] }
        | { type: 'Polygon'; coordinates: number[][][] };
    }[];
  };
  /** Sanitized `<name>.geojson` render of the entered List/Location name. */
  fileName: string;
}

/** Parse a raw decimal-degree string to a finite number, or null when empty/invalid. */
export const parseCoord = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
};

export const inLatRange = (n: number): boolean => n >= WGS_LAT.min && n <= WGS_LAT.max;
export const inLonRange = (n: number): boolean => n >= WGS_LON.min && n <= WGS_LON.max;

/** Is a single lat/lon field a complete, in-range WGS84 value? */
export const pairIsValid = (pair: LatLonPair): boolean => {
  const lat = parseCoord(pair.lat);
  const lon = parseCoord(pair.lon);
  return lat !== null && lon !== null && inLatRange(lat) && inLonRange(lon);
};

/** Is a single lat field a complete, in-range value (used for per-field feedback)? */
export const latIsValid = (raw: string): boolean => {
  const n = parseCoord(raw);
  return n !== null && inLatRange(n);
};

export const lonIsValid = (raw: string): boolean => {
  const n = parseCoord(raw);
  return n !== null && inLonRange(n);
};

/**
 * Derive a safe stem for the synthesized filename. The name also rides as the GeoJSON
 * Feature's `name` and as `list_name` (submitted explicitly), so the filename is never the
 * source of the List/Location name — it only has to be a legal upload filename.
 */
export const sanitizeName = (name: string): string => {
  const sanitized = name
    .trim()
    // preserve letters/digits/._- ; everything else becomes an underscore
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\s+/g, '_')
    // collapse runs (e.g. "My  Plot" -> "My_Plot")
    .replace(/_+/g, '_');
  return sanitized.length === 0 ? 'location' : sanitized;
};

/** Thrown when manual-coordinate synthesis cannot produce valid GeoJSON — the FAIL-CLOSED
 *  gate. An empty or non-numeric coordinate must never become a `null` in the emitted
 *  geometry (that would ship a plausible-looking wrong location); it is a hard refusal whose
 *  caller surfaces a visible error and never submits. */
export class ManualCoordinateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManualCoordinateError';
  }
}

/** Resolve a raw string to an in-range coordinate, THROWING on empty/non-numeric/out-of-range
 *  input. A null is a refusal, never a value. */
const resolveCoord = (raw: string, label: string, rangeOk: (n: number) => boolean): number => {
  const n = parseCoord(raw);
  if (n === null) throw new ManualCoordinateError(`empty or non-numeric ${label}`);
  if (!rangeOk(n)) throw new ManualCoordinateError(`${label} out of WGS84 range`);
  return n;
};

/** The lone place GeoJSON's lon,lat order is applied — the entry fields are labelled lat
 *  then lon, and the order is inverted exactly once, in one place. Throws on invalid
 *  input; it can never return null coordinates. */
const toCoord = (pair: LatLonPair): [number, number] => [
  resolveCoord(pair.lon, 'longitude', inLonRange),
  resolveCoord(pair.lat, 'latitude', inLatRange),
];

/**
 * Build the single-Feature FeatureCollection for a manual submission.
 *
 * - Point mode  -> `{"type":"Point","coordinates":[lon,lat]}`.
 * - Polygon mode -> `{"type":"Polygon","coordinates":[[ [lon,lat], …, <first pair repeated> ]]}`.
 *   The ring is CLOSED here — the user enters >= 3 pairs and is never asked to repeat the
 *   first.
 *
 * FAIL-CLOSED: throws {@link ManualCoordinateError} on ANY empty, non-numeric or
 * out-of-range coordinate — in point mode the single pair, in polygon mode EVERY row. It
 * can never return null/degenerate geometry.
 */
export const buildSingleLocationGeoJson = (input: ManualBuildInput): BuiltGeoJson => {
  const feature =
    input.mode === 'point'
      ? {
          type: 'Feature' as const,
          properties: { name: input.name },
          geometry: {
            type: 'Point' as const,
            coordinates: toCoord(input.point ?? { lat: '', lon: '' }),
          },
        }
      : {
          type: 'Feature' as const,
          properties: { name: input.name },
          geometry: {
            type: 'Polygon' as const,
            coordinates: [
              (() => {
                const pairs = (input.polygon ?? []).map(toCoord);
                // close the ring: repeat the first pair
                return pairs.length > 0 ? [...pairs, pairs[0]] : [];
              })(),
            ],
          },
        };

  return {
    featureCollection: { type: 'FeatureCollection', features: [feature] },
    fileName: `${sanitizeName(input.name)}.geojson`,
  };
};

/** Serialize the built GeoJSON to the exact bytes that go into the synthesized File. */
export const serializeManualGeoJson = (input: ManualBuildInput): string =>
  JSON.stringify(buildSingleLocationGeoJson(input).featureCollection);
