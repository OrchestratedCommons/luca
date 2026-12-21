// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import type { UploadError } from '../types/results';
import {
  fieldMapReducer,
  initialFieldMapState,
  liveState,
  sameSubject,
  subjectOf,
  type GeometrySubject,
} from './geomSelection';
import { issueSubject } from './requestSubject';
import {
  crsBlocksSubmit,
  crsDeclarationReducer,
  crsFormValue,
  declarationForSubject,
  initialCrsDeclaration,
  keyOf,
  parseSourceCrsError,
  toCrsEvent,
  type CrsInvalidRefusal,
  type CrsRequiredRefusal,
  type SelectionCrsDeclaration,
} from './crsDeclaration';

const errorOf = (code: string, detail: Record<string, unknown>): UploadError => ({
  status: 422,
  code,
  message: code,
  detail,
});

const subjectA: GeometrySubject = { epoch: 1, arm: null };
const subjectB: GeometrySubject = { epoch: 2, arm: null };

const reqA = issueSubject(subjectA);
const reqB = issueSubject(subjectB);

const requiredPolicy = { kind: 'required', maxAbsCoordinate: 500000, locations: 3 } as const;

const requiredRefusal = {
  kind: 'required' as const,
  choices: ['EPSG:4326', 'EPSG:3857'],
  hint: 'EPSG:3857',
  maxAbsCoordinate: 8435965.739,
  locations: 5,
};

describe('parseSourceCrsError + toCrsEvent', () => {
  it('parses SHAPEFILE_PRJ_MISSING as a required refusal with its choices', () => {
    const parsed = parseSourceCrsError(errorOf('SHAPEFILE_PRJ_MISSING', {
      missing: '.prj',
      format: 'shapefile',
      choices: ['EPSG:4326', 'EPSG:3857'],
    }));

    expect(parsed).toEqual<CrsRequiredRefusal>({
      kind: 'required',
      choices: ['EPSG:4326', 'EPSG:3857'],
      hint: null,
      maxAbsCoordinate: null,
      locations: null,
    });
    expect(toCrsEvent(parsed, reqA)).toEqual({ type: 'CRS_REFUSED', refusal: parsed, issuedFor: reqA });
  });

  it('parses required and invalid refusals and stamps decision-bearing events', () => {
    const required = parseSourceCrsError(errorOf('SOURCE_CRS_REQUIRED', {
      max_abs_coordinate: 8435965.739,
      locations: 5,
      hint: 'EPSG:3857',
      choices: ['EPSG:4326', 'EPSG:3857'],
    }));

    const invalid = parseSourceCrsError(errorOf('SOURCE_CRS_INVALID', {
      source_crs: 'EPSG:32618',
      choices: ['EPSG:4326', 'EPSG:3857'],
    }));

    expect(required).toEqual<CrsRequiredRefusal>({
      kind: 'required',
      choices: ['EPSG:4326', 'EPSG:3857'],
      hint: 'EPSG:3857',
      maxAbsCoordinate: 8435965.739,
      locations: 5,
    });

    expect(invalid).toEqual<CrsInvalidRefusal>({
      kind: 'invalid',
      choices: ['EPSG:4326', 'EPSG:3857'],
      rejected: 'EPSG:32618',
    });

    expect(toCrsEvent(required, reqA)).toEqual({ type: 'CRS_REFUSED', refusal: required, issuedFor: reqA });
    expect(toCrsEvent(invalid, reqA)).toEqual({ type: 'CRS_REJECTED', refusal: invalid, issuedFor: reqA });
    expect(toCrsEvent(null, reqA)).toEqual({ type: 'FAILED_OTHER' });
    expect(toCrsEvent(required)).toEqual({ type: 'FAILED_OTHER' });
  });
});

describe('CRS declaration map frame', () => {
  it('no erase on subject change: unresolved S survives switching to T and back', () => {
    let state = initialCrsDeclaration;

    state = crsDeclarationReducer(state, {
      type: 'CRS_REFUSED',
      refusal: requiredRefusal,
      issuedFor: reqA,
    });

    state = crsDeclarationReducer(state, {
      type: 'GEOMETRY_SUBJECT_CHANGED',
      subject: subjectB,
      policy: requiredPolicy,
      choices: { known: true, values: ['EPSG:4326', 'EPSG:3857'] },
      hint: { known: true, value: 'EPSG:3857' },
    });

    expect(declarationForSubject(state, subjectA).state).toBe('required');
    expect(declarationForSubject(state, subjectB).state).toBe('required');
    expect(crsBlocksSubmit(state, subjectA, { kind: 'unknown' }, { known: false })).toBe(true);
  });

  it('no stuck after remap: requirement for T can be issued and cleared', () => {
    let state = initialCrsDeclaration;

    state = crsDeclarationReducer(state, {
      type: 'CRS_REFUSED',
      refusal: requiredRefusal,
      issuedFor: reqA,
    });

    // Simulate remap: transport state is cleared while S remains unresolved.
    state = crsDeclarationReducer(state, {
      type: 'GEOMETRY_SUBJECT_CHANGED',
      subject: subjectB,
      policy: { kind: 'unknown' },
      choices: { known: false },
      hint: { known: false },
    });

    state = crsDeclarationReducer(state, {
      type: 'CRS_REFUSED',
      refusal: requiredRefusal,
      issuedFor: reqB,
    });

    state = crsDeclarationReducer(state, {
      type: 'PICKED',
      value: 'EPSG:4326',
      issuedFor: reqB,
    });

    expect(crsFormValue(state, subjectB)).toBe('EPSG:4326');
    expect(crsBlocksSubmit(state, subjectB, requiredPolicy, { known: false })).toBe(false);
    expect(crsBlocksSubmit(state, subjectA, requiredPolicy, { known: false })).toBe(true);
  });

  it('stale refusal lands in old key and does not affect new subject', () => {
    let state: SelectionCrsDeclaration = initialCrsDeclaration;

    state = crsDeclarationReducer(state, { type: 'FILE_CHANGED' });
    state = crsDeclarationReducer(state, {
      type: 'CRS_REFUSED',
      refusal: requiredRefusal,
      issuedFor: reqA,
    });

    expect(declarationForSubject(state, subjectA).state).toBe('required');
    expect(declarationForSubject(state, subjectB).state).toBe('unset');
    expect(crsBlocksSubmit(state, subjectB, { kind: 'unknown' }, { known: false })).toBe(false);
  });

  it('key agreement: keyOf(a)===keyOf(b) iff sameSubject(a,b), including nearest-miss pair', () => {
    const nearMissLeft: GeometrySubject = {
      epoch: 1,
      arm: { kind: 'point_pair', latitude: 'a|b', longitude: '' },
    };
    const nearMissRight: GeometrySubject = {
      epoch: 1,
      arm: { kind: 'point_pair', latitude: 'a', longitude: 'b|' },
    };

    const naiveKey = (subject: GeometrySubject): string => (
      subject.arm === null
        ? `${subject.epoch}|none`
        : subject.arm.kind === 'point_pair'
          ? `${subject.epoch}|point|${subject.arm.latitude}|${subject.arm.longitude}`
          : `${subject.epoch}|wkt|${subject.arm.geometry}`
    );

    expect(sameSubject(nearMissLeft, nearMissRight)).toBe(false);
    expect(naiveKey(nearMissLeft)).toBe(naiveKey(nearMissRight));
    expect(keyOf(nearMissLeft)).not.toBe(keyOf(nearMissRight));

    const sample: GeometrySubject[] = [
      subjectA,
      { epoch: 1, arm: null },
      subjectB,
      nearMissLeft,
      nearMissRight,
      { epoch: 1, arm: { kind: 'point_pair', latitude: 'a|b', longitude: '' } },
      { epoch: 1, arm: { kind: 'wkt', geometry: 'POINT (1 2)' } },
      { epoch: 1, arm: { kind: 'wkt', geometry: 'POINT (1 2)' } },
      { epoch: 1, arm: { kind: 'wkt', geometry: 'POINT (1|2)' } },
    ];

    for (let i = 0; i < sample.length; i += 1) {
      for (let j = 0; j < sample.length; j += 1) {
        const a = sample[i];
        const b = sample[j];
        expect(keyOf(a) === keyOf(b), `pair ${i},${j}`).toBe(sameSubject(a, b));
      }
    }
  });

  it('key stability across real subject re-derivation path', () => {
    const derive = (): GeometrySubject => {
      const withLat = fieldMapReducer(initialFieldMapState(7), {
        type: 'EDIT_TARGET',
        target: 'latitude',
        column: 'a|b',
      });
      const withLon = fieldMapReducer(withLat, {
        type: 'EDIT_TARGET',
        target: 'longitude',
        column: '',
      });
      return subjectOf(liveState(withLon, 7));
    };

    const s1 = derive();
    const s2 = derive();

    expect(sameSubject(s1, s2)).toBe(true);
    expect(keyOf(s1)).toBe(keyOf(s2));

    let state = initialCrsDeclaration;
    state = crsDeclarationReducer(state, {
      type: 'GEOMETRY_SUBJECT_CHANGED',
      subject: s1,
      policy: requiredPolicy,
      choices: { known: true, values: ['EPSG:4326'] },
      hint: { known: true, value: null },
    });
    state = crsDeclarationReducer(state, {
      type: 'GEOMETRY_SUBJECT_CHANGED',
      subject: s2,
      policy: requiredPolicy,
      choices: { known: true, values: ['EPSG:4326', 'EPSG:3857'] },
      hint: { known: true, value: 'EPSG:3857' },
    });

    expect(Object.keys(state)).toEqual([keyOf(s1)]);
    expect(declarationForSubject(state, s1)).toEqual({
      state: 'required',
      choices: ['EPSG:4326', 'EPSG:3857'],
      hint: 'EPSG:3857',
    });
  });

  it('refuses stale replay and accepts matching replay (symmetry check)', () => {
    let state = initialCrsDeclaration;

    state = crsDeclarationReducer(state, {
      type: 'CRS_REFUSED',
      refusal: requiredRefusal,
      issuedFor: reqB,
    });

    const stale = crsDeclarationReducer(state, {
      type: 'PICKED',
      value: 'EPSG:4326',
      issuedFor: reqA,
    });
    expect(stale).toEqual(state);

    const matching = crsDeclarationReducer(state, {
      type: 'PICKED',
      value: 'EPSG:4326',
      issuedFor: reqB,
    });

    expect(crsFormValue(matching, subjectB)).toBe('EPSG:4326');
  });
});
