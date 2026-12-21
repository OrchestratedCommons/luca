// SPDX-License-Identifier: Apache-2.0

import type { GeometrySubject, RawFieldMapState } from './geomSelection';
import type { RequestSubject } from './requestSubject';

type Assert<T extends true> = T;
type Assignable<From, To> = From extends To ? true : false;

export type _good0 = Assert<Assignable<
  { subject: 0; arm: null; provenance: 'none'; nonGeometry: {} },
  RawFieldMapState
>>;

export type _good1 = Assert<Assignable<
  {
    subject: 1;
    arm: { kind: 'wkt'; geometry: 'Geom' };
    provenance: 'user';
    nonGeometry: {};
  },
  RawFieldMapState
>>;

// @ts-expect-error arm:null must pair with provenance:'none'
export type _bad0 = Assert<Assignable<
  { subject: 0; arm: null; provenance: 'user'; nonGeometry: {} },
  RawFieldMapState
>>;

// @ts-expect-error non-null arm cannot pair with provenance:'none'
export type _bad1 = Assert<Assignable<
  {
    subject: 1;
    arm: { kind: 'point_pair'; latitude: 'Lat'; longitude: 'Lon' };
    provenance: 'none';
    nonGeometry: {};
  },
  RawFieldMapState
>>;

type ForgedSubject = {
  issuedFor: GeometrySubject;
  __issued: 'issued';
};

// @ts-expect-error RequestSubject is branded by a private unique symbol and is not forgeable
export type _forged = Assert<Assignable<ForgedSubject, RequestSubject>>;

declare const _subject: GeometrySubject;

// @ts-expect-error Plain object-literal stamping cannot forge RequestSubject
export const _forged_literal: RequestSubject = { issuedFor: _subject, __issued: 'issued' };
