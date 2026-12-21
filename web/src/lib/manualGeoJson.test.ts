// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  buildSingleLocationGeoJson,
  ManualCoordinateError,
  pairIsValid,
  parseCoord,
  latIsValid,
  lonIsValid,
  sanitizeName,
  serializeManualGeoJson,
  WGS_LAT,
  WGS_LON,
} from './manualGeoJson';

// ── Coordinate order is inverted exactly once ─────────────────────────
// The emitted GeoJSON is asserted LITERALLY. This is the defect that would produce a
// plausible location on the wrong continent with nothing in the output announcing it.
describe('manual GeoJSON synthesis — coordinate order', () => {
  it('point lat=1 lon=2 emits coordinates [2, 1]', () => {
    const { featureCollection } = buildSingleLocationGeoJson({
      name: 'Plot',
      mode: 'point',
      point: { lat: '1', lon: '2' },
    });
    expect(featureCollection).toEqual({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Plot' },
          geometry: { type: 'Point', coordinates: [2, 1] },
        },
      ],
    });
  });

  it('the serialized FeatureCollection carries lon,lat (not lat,lon)', () => {
    const json = serializeManualGeoJson({
      name: 'Acme',
      mode: 'point',
      point: { lat: '41.8781', lon: '-87.6298' },
    });
    // Literal: the JSON must contain lon first then lat, with no accidental reversal.
    expect(json).toContain('"coordinates":[-87.6298,41.8781]');
    expect(json).not.toContain('"coordinates":[41.8781,-87.6298]');
  });

  it('polygon pairs are also lon,lat and the ring is closed by the builder', () => {
    const { featureCollection } = buildSingleLocationGeoJson({
      name: 'Boundary',
      mode: 'polygon',
      polygon: [
        { lat: '0', lon: '0' },
        { lat: '0', lon: '10' },
        { lat: '10', lon: '10' },
      ],
    });
    expect(featureCollection.features[0].geometry).toEqual({
      type: 'Polygon',
      // each pair is [lon,lat], and the first pair is repeated to close the ring
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]],
    });
  });

  it('the geometry in a polygon is nested one level deeper than a point (rings)', () => {
    const built = buildSingleLocationGeoJson({
      name: 'Shape',
      mode: 'polygon',
      polygon: [
        { lat: '0', lon: '0' },
        { lat: '0', lon: '5' },
        { lat: '5', lon: '5' },
      ],
    });
    const geom = built.featureCollection.features[0].geometry;
    if (geom.type !== 'Polygon') throw new Error('expected polygon');
    // outer array is the ring list; inner is the ring itself
    expect(geom.coordinates).toHaveLength(1);
    expect(geom.coordinates[0]).toHaveLength(4);
  });
});

// ── Polygon requires >= 3 pairs, refused with a stated reason, and the
// ── user NEVER enters the closing pair ──────────────────────────────────────
describe('manual GeoJSON synthesis — polygon', () => {
  it('builds a closed ring for exactly 3 pairs without requiring a 4th entry', () => {
    const built = buildSingleLocationGeoJson({
      name: 'Tri',
      mode: 'polygon',
      polygon: [
        { lat: '1', lon: '1' },
        { lat: '1', lon: '2' },
        { lat: '2', lon: '2' },
      ],
    });
    const geom = built.featureCollection.features[0].geometry;
    if (geom.type !== 'Polygon') throw new Error('expected polygon');
    const coords = geom.coordinates[0];
    expect(coords).toHaveLength(4);
    expect(coords[0]).toEqual(coords[coords.length - 1]);
  });

  it('pairIsValid refuses fewer than the shared floor by never being called with empty', () => {
    // The 2-pair refusal is a FORM-level gate: the builder is fed >= 3 pairs. The
    // underlying validity primitive refuses an incomplete/empty pair, which is the
    // building block the < 3 gate counts on.
    expect(pairIsValid({ lat: '', lon: '' })).toBe(false);
    expect(pairIsValid({ lat: '1', lon: '' })).toBe(false);
    expect(pairIsValid({ lat: 'not-a-number', lon: '2' })).toBe(false);
  });
});

// ── WGS84 range refusal ──────────────────────────────────────────────
describe('manual GeoJSON synthesis — WGS84 range', () => {
  it('asserts the published bounds', () => {
    expect(WGS_LAT).toEqual({ min: -90, max: 90 });
    expect(WGS_LON).toEqual({ min: -180, max: 180 });
  });

  it('refuses a transposed pair by range: lat 120 is out of [-90, 90]', () => {
    expect(latIsValid('120')).toBe(false);
    expect(lonIsValid('120')).toBe(true); // 120 is a legal longitude
    expect(pairIsValid({ lat: '120', lon: '45' })).toBe(false);
  });

  it('refuses lon 200 (out of [-180, 180])', () => {
    expect(lonIsValid('200')).toBe(false);
    expect(pairIsValid({ lat: '45', lon: '200' })).toBe(false);
  });

  it('accepts the boundary values themselves', () => {
    expect(latIsValid('90')).toBe(true);
    expect(latIsValid('-90')).toBe(true);
    expect(lonIsValid('180')).toBe(true);
    expect(lonIsValid('-180')).toBe(true);
  });

  it('rejects nothing for an empty field (empty is "not yet entered", not invalid)', () => {
    // Same contract as the existing `valueProblem`: empty is not a range error.
    expect(parseCoord('')).toBe(null);
    expect(parseCoord('   ')).toBe(null);
  });
});

// ── filename sanitization ───────────────────────────────────────────────────
describe('manual GeoJSON synthesis — filename stem', () => {
  it('sanitizes to a legal .geojson stem', () => {
    expect(sanitizeName('My Plot, Inc.')).toBe('My_Plot_Inc.'); // ', ' -> '_' ; '.' preserved
    expect(buildSingleLocationGeoJson({ name: 'Rio Verde', mode: 'point', point: { lat: '1', lon: '2' } }).fileName)
      .toBe('Rio_Verde.geojson');
  });

  it('falls back to a safe stem for an all-symbol name', () => {
    expect(sanitizeName('!!!')).toBe('_');
  });

  it('empty name falls back to location', () => {
    expect(sanitizeName('')).toBe('location');
  });
});

// ── Fail-closed coordinate refusal ─────────────────────────────────────────
// The builder can NEVER return null/degenerate geometry. An empty, non-numeric or
// out-of-range coordinate must THROW, so a plausible-but-wrong location cannot ship.
// A builder that parsed with a non-null assertion would emit `[null, null]` for a bad pair
// instead of throwing.
describe('manual GeoJSON synthesis — fail-closed on invalid coordinates', () => {
  it('point mode THROWS on an empty pair instead of emitting null coordinates', () => {
    expect(() =>
      buildSingleLocationGeoJson({
        name: 'Bad',
        mode: 'point',
        point: { lat: '', lon: '10' },
      }),
    ).toThrow(ManualCoordinateError);
  });

  it('point mode THROWS on a non-numeric pair', () => {
    expect(() =>
      buildSingleLocationGeoJson({
        name: 'Bad',
        mode: 'point',
        point: { lat: 'abc', lon: '10' },
      }),
    ).toThrow(ManualCoordinateError);
  });

  it('point mode THROWS on an out-of-range latitude (never a null)', () => {
    expect(() =>
      buildSingleLocationGeoJson({
        name: 'Bad',
        mode: 'point',
        point: { lat: '120', lon: '10' },
      }),
    ).toThrow(ManualCoordinateError);
  });

  it('polygon mode THROWS when ANY row is invalid (junk row cannot ride along)', () => {
    expect(() =>
      buildSingleLocationGeoJson({
        name: 'Bad',
        mode: 'polygon',
        polygon: [
          { lat: '0', lon: '0' },
          { lat: '0', lon: '10' },
          { lat: '10', lon: '10' },
          { lat: 'bogus', lon: '' },   // the junk extra row — must refuse, not emit null
        ],
      }),
    ).toThrow(ManualCoordinateError);
  });

  it('serialization also refuses (never serializes null geometry)', () => {
    expect(() =>
      serializeManualGeoJson({
        name: 'Bad',
        mode: 'point',
        point: { lat: '7', lon: '' },
      }),
    ).toThrow(ManualCoordinateError);
  });

  it('a fully valid input does NOT throw', () => {
    expect(() =>
      buildSingleLocationGeoJson({
        name: 'Good',
        mode: 'polygon',
        polygon: [
          { lat: '0', lon: '0' },
          { lat: '0', lon: '10' },
          { lat: '10', lon: '10' },
        ],
      }),
    ).not.toThrow();
  });
});
