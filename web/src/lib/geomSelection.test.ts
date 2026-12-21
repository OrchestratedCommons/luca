// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FieldMapProposal, FieldMapTarget } from '../types/results';
import {
  coordinateColumns,
  effectiveColumn,
  fieldMapPayload,
  fieldMapReducer,
  geometrySource,
  initialFieldMapState,
  isPointSource,
  liveState,
  methodOf,
  sameSubject,
  subjectOf,
  type LiveFieldMapState,
  type RawFieldMapState,
} from './geomSelection';

const proposalOf = (over: Partial<FieldMapProposal> = {}): FieldMapProposal => ({
  format: 'csv',
  supported: true,
  header: ['Name', 'Lat', 'Lon', 'Geom'],
  targets: [
    {
      target: 'latitude',
      column: 'Lat',
      method: 'exact',
      sample_values: ['1.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'longitude',
      column: 'Lon',
      method: 'exact',
      sample_values: ['2.0'],
      suggested_column: null,
      required: true,
      group: 'geometry',
    },
    {
      target: 'geometry',
      column: 'Geom',
      method: 'exact',
      sample_values: ['POINT(1 2)'],
      suggested_column: null,
      required: false,
      group: 'geometry',
    },
    {
      target: 'location_name',
      column: 'Name',
      method: 'exact',
      sample_values: ['A'],
      suggested_column: null,
      required: false,
      group: null,
    },
  ],
  geometry_source: 'wkt',
  notes: [],
  sample_rows: [['A', '1.0', '2.0', 'POINT(1 2)']],
  size_suggestion: null,
  size_entry_enabled: false,
  ...over,
});

const row = (target: string): FieldMapTarget => {
  const found = proposalOf().targets.find((entry) => entry.target === target);
  if (!found) throw new Error(`missing target ${target}`);
  return found;
};

const live = (raw: RawFieldMapState, epoch = raw.subject): LiveFieldMapState => liveState(raw, epoch);

describe('geomSelection', () => {
  it('edits geometry and non-geometry targets without collapsing back to null', () => {
    const initial = initialFieldMapState(1);

    const pickedLat = fieldMapReducer(initial, { type: 'EDIT_TARGET', target: 'latitude', column: 'LatA' });
    expect(pickedLat.arm).toEqual({ kind: 'point_pair', latitude: 'LatA', longitude: '' });
    expect(pickedLat.provenance).toBe('user');

    const clearedLon = fieldMapReducer(pickedLat, { type: 'EDIT_TARGET', target: 'longitude', column: '' });
    expect(clearedLon.arm).toEqual({ kind: 'point_pair', latitude: 'LatA', longitude: '' });

    const switchedWkt = fieldMapReducer(clearedLon, { type: 'EDIT_TARGET', target: 'geometry', column: 'GeomA' });
    expect(switchedWkt.arm).toEqual({ kind: 'wkt', geometry: 'GeomA' });

    const clearedWkt = fieldMapReducer(switchedWkt, { type: 'EDIT_TARGET', target: 'geometry', column: '' });
    expect(clearedWkt.arm).toEqual({ kind: 'wkt', geometry: '' });

    const named = fieldMapReducer(clearedWkt, { type: 'EDIT_TARGET', target: 'location_name', column: '' });
    expect(named.nonGeometry).toEqual({ location_name: '' });
    expect(named.arm).toEqual({ kind: 'wkt', geometry: '' });
  });

  it('only RECOMMEND over provenance none; user selection is never overwritten', () => {
    const initial = initialFieldMapState(1);
    const auto = fieldMapReducer(initial, {
      type: 'RECOMMEND',
      latitude: 'Lat',
      longitude: 'Lon',
    });
    expect(auto.provenance).toBe('automatic');
    expect(auto.arm).toEqual({ kind: 'point_pair', latitude: 'Lat', longitude: 'Lon' });

    const user = fieldMapReducer(auto, { type: 'SELECT_CANDIDATE', latitude: 'UserLat', longitude: 'UserLon' });
    const reRecommended = fieldMapReducer(user, {
      type: 'RECOMMEND',
      latitude: 'OtherLat',
      longitude: 'OtherLon',
    });

    expect(reRecommended).toEqual(user);
  });

  it('effectiveColumn keeps explicit-empty distinct from absent and suppresses opposite geometry arm', () => {
    const proposal = proposalOf();

    const absent = live(initialFieldMapState(1));
    expect(effectiveColumn(absent, proposal, 'latitude')).toBe('Lat');
    expect(effectiveColumn(absent, proposal, 'geometry')).toBe('Geom');

    const point = live({
      subject: 1,
      arm: { kind: 'point_pair', latitude: 'LatUser', longitude: '' },
      provenance: 'user',
      nonGeometry: { location_name: '' },
    });
    expect(effectiveColumn(point, proposal, 'latitude')).toBe('LatUser');
    expect(effectiveColumn(point, proposal, 'longitude')).toBe('');
    expect(effectiveColumn(point, proposal, 'geometry')).toBe('');
    expect(effectiveColumn(point, proposal, 'location_name')).toBe('');

    const wkt = live({
      subject: 1,
      arm: { kind: 'wkt', geometry: 'GeomUser' },
      provenance: 'user',
      nonGeometry: {},
    });
    expect(effectiveColumn(wkt, proposal, 'geometry')).toBe('GeomUser');
    expect(effectiveColumn(wkt, proposal, 'latitude')).toBe('');
    expect(effectiveColumn(wkt, proposal, 'longitude')).toBe('');
  });

  it('fieldMapPayload + geometrySource follow tabular/intrinsic contracts', () => {
    const tabular = proposalOf({ geometry_source: 'point' });
    const intrinsic = proposalOf({
      geometry_source: 'file',
      targets: [
        {
          target: 'location_name',
          column: 'Name',
          method: 'exact',
          sample_values: ['A'],
          suggested_column: null,
          required: false,
          group: null,
        },
      ],
    });

    const none = live(initialFieldMapState(1));
    expect(fieldMapPayload(none, tabular)).toEqual({ location_name: 'Name' });
    expect(geometrySource(none, tabular)).toBeUndefined();

    const pair = live({
      subject: 1,
      arm: { kind: 'point_pair', latitude: 'Lat', longitude: '' },
      provenance: 'user',
      nonGeometry: { location_name: 'NameCol' },
    });
    expect(fieldMapPayload(pair, tabular)).toEqual({ latitude: 'Lat', location_name: 'NameCol' });
    expect(geometrySource(pair, tabular)).toBe('point');

    const intrinsicState = live({
      subject: 1,
      arm: { kind: 'wkt', geometry: 'GeomUser' },
      provenance: 'user',
      nonGeometry: {},
    });
    expect(fieldMapPayload(intrinsicState, intrinsic)).toEqual({ location_name: 'Name' });
    expect(geometrySource(intrinsicState, intrinsic)).toBeUndefined();
  });

  it('liveState expires both carriers together', () => {
    const stale: RawFieldMapState = {
      subject: 1,
      arm: { kind: 'point_pair', latitude: 'Lat', longitude: 'Lon' },
      provenance: 'user',
      nonGeometry: { location_name: 'NameCol' },
    };

    const liveAt1 = liveState(stale, 1);
    expect(liveAt1.arm).toEqual({ kind: 'point_pair', latitude: 'Lat', longitude: 'Lon' });
    expect(liveAt1.nonGeometry).toEqual({ location_name: 'NameCol' });

    const liveAt2 = liveState(stale, 2);
    expect(liveAt2).toEqual({ subject: 2, arm: null, provenance: 'none', nonGeometry: {} });
  });

  it('methodOf is derived from live state and sameSubject compares arm fields', () => {
    const untouched = live(initialFieldMapState(1));
    expect(methodOf(untouched, row('latitude'))).toBe('exact');

    const edited = live(fieldMapReducer(initialFieldMapState(1), {
      type: 'EDIT_TARGET',
      target: 'latitude',
      column: '',
    }));
    expect(methodOf(edited, row('latitude'))).toBe('none');

    const s0 = subjectOf(edited);
    const s1 = subjectOf(live(fieldMapReducer(initialFieldMapState(1), {
      type: 'EDIT_TARGET',
      target: 'latitude',
      column: '',
    })));
    const s2 = subjectOf(live(fieldMapReducer(initialFieldMapState(2), {
      type: 'EDIT_TARGET',
      target: 'latitude',
      column: '',
    })));

    expect(sameSubject(s0, s1)).toBe(true);
    expect(sameSubject(s0, s2)).toBe(false);
  });

  it('isPointSource is sizing-only predicate from effective columns', () => {
    const proposal = proposalOf({ geometry_source: 'point' });
    const start = live(initialFieldMapState(1));
    expect(isPointSource(start, proposal)).toBe(false);

    const withLat = live(fieldMapReducer(initialFieldMapState(1), {
      type: 'EDIT_TARGET', target: 'latitude', column: 'Lat',
    }));
    const withPair = live(fieldMapReducer(withLat, {
      type: 'EDIT_TARGET', target: 'longitude', column: 'Lon',
    }));
    expect(coordinateColumns(withPair, proposal)).toEqual({ latitude: 'Lat', longitude: 'Lon', geometry: '' });
    expect(isPointSource(withPair, proposal)).toBe(true);

    const withWkt = live(fieldMapReducer(withPair, {
      type: 'EDIT_TARGET', target: 'geometry', column: 'Geom',
    }));
    expect(isPointSource(withWkt, proposal)).toBe(false);
  });

  it('keeps duplicate method-derivation expression out of source files', () => {
    const src = [
      readFileSync(resolve(__dirname, '../components/NewListShell.tsx'), 'utf8'),
      readFileSync(resolve(__dirname, '../components/FieldMapSurface.tsx'), 'utf8'),
    ].join('\n');

    expect(src.includes('row.target in overrides')).toBe(false);
  });
});
