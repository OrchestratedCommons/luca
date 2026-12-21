// SPDX-License-Identifier: Apache-2.0

import type {
  FieldMapMethod,
  FieldMapProposal,
  FieldMapTarget,
} from '../types/results';
import type { CoordinateColumns } from './selectionInputs';

export type GeometryArm =
  | { kind: 'point_pair'; latitude: string; longitude: string }
  | { kind: 'wkt'; geometry: string };

export type SelectionProvenance = 'none' | 'automatic' | 'user';

export type RawFieldMapState =
  | {
    subject: number;
    arm: null;
    provenance: 'none';
    nonGeometry: Readonly<Record<string, string>>;
  }
  | {
    subject: number;
    arm: GeometryArm;
    provenance: 'automatic' | 'user';
    nonGeometry: Readonly<Record<string, string>>;
  };

export type LiveFieldMapState = RawFieldMapState & { readonly __live: 'live' };

export interface GeometrySubject {
  epoch: number;
  arm: GeometryArm | null;
}

export const initialFieldMapState = (subject: number): RawFieldMapState => ({
  subject,
  arm: null,
  provenance: 'none',
  nonGeometry: {},
});

export type FieldMapAction =
  | { type: 'RESET'; subject: number }
  | { type: 'EDIT_TARGET'; target: string; column: string }
  | { type: 'SELECT_CANDIDATE'; latitude: string; longitude: string }
  | { type: 'RECOMMEND'; latitude: string; longitude: string };

const GEOMETRY_TARGETS = new Set(['latitude', 'longitude', 'geometry']);

const isGeometryTarget = (target: string): target is 'latitude' | 'longitude' | 'geometry' =>
  GEOMETRY_TARGETS.has(target);

const proposalColumn = (proposal: FieldMapProposal | null, target: string): string => {
  if (!proposal) return '';
  const row = proposal.targets.find((entry) => entry.target === target);
  return row?.column ?? '';
};

const hasOwn = (obj: Readonly<Record<string, string>>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const pointPairFrom = (latitude: string, longitude: string): GeometryArm => ({
  kind: 'point_pair',
  latitude,
  longitude,
});

export const fieldMapReducer = (raw: RawFieldMapState, action: FieldMapAction): RawFieldMapState => {
  switch (action.type) {
    case 'RESET':
      return initialFieldMapState(action.subject);

    case 'EDIT_TARGET': {
      const { target, column } = action;
      if (target === 'latitude') {
        if (raw.arm?.kind === 'point_pair') {
          return { ...raw, arm: pointPairFrom(column, raw.arm.longitude), provenance: 'user' };
        }
        return { ...raw, arm: pointPairFrom(column, ''), provenance: 'user' };
      }

      if (target === 'longitude') {
        if (raw.arm?.kind === 'point_pair') {
          return { ...raw, arm: pointPairFrom(raw.arm.latitude, column), provenance: 'user' };
        }
        return { ...raw, arm: pointPairFrom('', column), provenance: 'user' };
      }

      if (target === 'geometry') {
        return { ...raw, arm: { kind: 'wkt', geometry: column }, provenance: 'user' };
      }

      return {
        ...raw,
        nonGeometry: {
          ...raw.nonGeometry,
          [target]: column,
        },
      };
    }

    case 'SELECT_CANDIDATE':
      return {
        ...raw,
        arm: pointPairFrom(action.latitude, action.longitude),
        provenance: 'user',
      };

    case 'RECOMMEND':
      if (raw.provenance !== 'none') return raw;
      return {
        ...raw,
        arm: pointPairFrom(action.latitude, action.longitude),
        provenance: 'automatic',
      };

    default:
      return raw;
  }
};

export const liveState = (raw: RawFieldMapState, epoch: number): LiveFieldMapState =>
  (raw.subject === epoch ? raw : initialFieldMapState(epoch)) as LiveFieldMapState;

export const armOf = (live: LiveFieldMapState): GeometryArm | null => live.arm;

export const effectiveColumn = (
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
  target: string,
): string => {
  if (isGeometryTarget(target)) {
    if (live.arm === null) return proposalColumn(proposal, target);

    if (live.arm.kind === 'point_pair') {
      if (target === 'latitude') return live.arm.latitude;
      if (target === 'longitude') return live.arm.longitude;
      return '';
    }

    if (target === 'geometry') return live.arm.geometry;
    return '';
  }

  if (hasOwn(live.nonGeometry, target)) {
    return live.nonGeometry[target];
  }

  return proposalColumn(proposal, target);
};

export const geometrySource = (
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
): 'point' | 'wkt' | undefined => {
  if (proposal?.geometry_source === 'file') return undefined;
  if (live.arm === null) return undefined;
  return live.arm.kind === 'point_pair' ? 'point' : 'wkt';
};

export const fieldMapPayload = (
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
): Record<string, string> | null => {
  const out: Record<string, string> = {};

  if (proposal?.geometry_source === 'file') {
    for (const target of proposal.targets) {
      const chosen = effectiveColumn(live, proposal, target.target);
      if (chosen) out[target.target] = chosen;
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  if (live.arm?.kind === 'point_pair') {
    if (live.arm.latitude !== '') out.latitude = live.arm.latitude;
    if (live.arm.longitude !== '') out.longitude = live.arm.longitude;
  } else if (live.arm?.kind === 'wkt') {
    if (live.arm.geometry !== '') out.geometry = live.arm.geometry;
  }

  for (const [target, column] of Object.entries(live.nonGeometry)) {
    if (column !== '') out[target] = column;
  }

  if (proposal) {
    for (const target of proposal.targets) {
      if (isGeometryTarget(target.target)) continue;
      if (hasOwn(live.nonGeometry, target.target)) continue;
      const chosen = effectiveColumn(live, proposal, target.target);
      if (chosen !== '') out[target.target] = chosen;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
};

const chosenFromArm = (arm: GeometryArm, target: string): string => {
  if (arm.kind === 'point_pair') {
    if (target === 'latitude') return arm.latitude;
    if (target === 'longitude') return arm.longitude;
    return '';
  }
  return target === 'geometry' ? arm.geometry : '';
};

export const methodOf = (live: LiveFieldMapState, row: FieldMapTarget): FieldMapMethod => {
  if (isGeometryTarget(row.target)) {
    if (live.arm === null) return row.method;
    return chosenFromArm(live.arm, row.target) ? 'override' : 'none';
  }

  if (hasOwn(live.nonGeometry, row.target)) {
    return live.nonGeometry[row.target] ? 'override' : 'none';
  }

  return row.method;
};

export const coordinateColumns = (
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
): CoordinateColumns => ({
  latitude: effectiveColumn(live, proposal, 'latitude'),
  longitude: effectiveColumn(live, proposal, 'longitude'),
  geometry: effectiveColumn(live, proposal, 'geometry'),
});

export const isPointSource = (
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
): boolean => {
  const columns = coordinateColumns(live, proposal);
  const mappedLatitude = columns.latitude !== '';
  const mappedLongitude = columns.longitude !== '';
  const mappedGeometry = columns.geometry !== '';
  return Boolean(proposal) && !mappedGeometry && mappedLatitude && mappedLongitude;
};

export const subjectOf = (live: LiveFieldMapState): GeometrySubject => ({
  epoch: live.subject,
  arm: live.arm,
});

export const sameSubject = (a: GeometrySubject, b: GeometrySubject): boolean => {
  if (a.epoch !== b.epoch) return false;
  if (a.arm === null || b.arm === null) return a.arm === b.arm;
  if (a.arm.kind !== b.arm.kind) return false;

  if (a.arm.kind === 'point_pair' && b.arm.kind === 'point_pair') {
    return a.arm.latitude === b.arm.latitude && a.arm.longitude === b.arm.longitude;
  }

  if (a.arm.kind === 'wkt' && b.arm.kind === 'wkt') {
    return a.arm.geometry === b.arm.geometry;
  }

  return false;
};
