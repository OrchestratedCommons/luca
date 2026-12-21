// SPDX-License-Identifier: Apache-2.0

import type { FieldMapProposal, FieldMapTarget, UploadError } from '../types/results';

export interface CoordinateColumns {
  readonly latitude: string;
  readonly longitude: string;
  readonly geometry: string;
}

export type CrsPolicy =
  | { kind: 'not_applicable' }
  | { kind: 'unknown' }
  | { kind: 'not_refuted' }
  | { kind: 'required'; maxAbsCoordinate: number | null; locations: number | null };

export type CrsChoices =
  | { known: false }
  | { known: true; values: readonly string[] };

export type CrsHint =
  | { known: false }
  | { known: true; value: string | null };

export interface PairCandidate {
  readonly latitude: string;
  readonly longitude: string;
}

export type PairCandidates =
  | { kind: 'no_proposal' }
  | { kind: 'none' }
  | { kind: 'one'; value: PairCandidate };

export const CRS_REFUSAL_CODES = ['SOURCE_CRS_REQUIRED', 'SOURCE_CRS_INVALID', 'SHAPEFILE_PRJ_MISSING'] as const;
const [SOURCE_CRS_REQUIRED, SOURCE_CRS_INVALID, SHAPEFILE_PRJ_MISSING] = CRS_REFUSAL_CODES;

const hasOwn = (detail: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(detail, key);

const stringsOrEmpty = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.every((entry) => typeof entry === 'string') ? value : [];
};

const strOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const numOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const detailOf = (err: UploadError): Record<string, unknown> =>
  err.detail && typeof err.detail === 'object' ? err.detail : {};

const isCrsRefusalCode = (code: string): code is (typeof CRS_REFUSAL_CODES)[number] =>
  code === SOURCE_CRS_REQUIRED || code === SOURCE_CRS_INVALID || code === SHAPEFILE_PRJ_MISSING;

const firstTarget = (proposal: FieldMapProposal, target: string): FieldMapTarget | null =>
  proposal.targets.find((row) => row.target === target) ?? null;

export const crsQuestionApplies = (
  columns: CoordinateColumns,
  proposal: FieldMapProposal | null,
): boolean => {
  if (proposal?.geometry_source === 'file') return true;
  if (columns.geometry !== '') return true;
  if (columns.latitude === '' || columns.longitude === '') return false;
  return true;
};

export const crsPolicyFrom = (
  err: UploadError | null,
  columns: CoordinateColumns,
  proposal: FieldMapProposal | null,
): CrsPolicy => {
  if (!crsQuestionApplies(columns, proposal)) {
    return { kind: 'not_applicable' };
  }

  if (err === null) {
    return { kind: 'unknown' };
  }

  if (err.code === SOURCE_CRS_REQUIRED) {
    const detail = detailOf(err);
    return {
      kind: 'required',
      maxAbsCoordinate: numOrNull(detail.max_abs_coordinate),
      locations: numOrNull(detail.locations),
    };
  }

  if (err.code === SOURCE_CRS_INVALID || err.code === SHAPEFILE_PRJ_MISSING) {
    return {
      kind: 'required',
      maxAbsCoordinate: null,
      locations: null,
    };
  }

  return { kind: 'not_refuted' };
};

export const crsPolicyAccepted = (
  columns: CoordinateColumns,
  proposal: FieldMapProposal | null,
): CrsPolicy => {
  if (!crsQuestionApplies(columns, proposal)) {
    return { kind: 'not_applicable' };
  }

  return { kind: 'not_refuted' };
};

export const crsChoicesFrom = (err: UploadError | null): CrsChoices => {
  if (!err || !isCrsRefusalCode(err.code)) {
    return { known: false };
  }

  const detail = detailOf(err);
  return { known: true, values: stringsOrEmpty(detail.choices) };
};

export const crsHintFrom = (err: UploadError | null): CrsHint => {
  if (!err || !isCrsRefusalCode(err.code)) {
    return { known: false };
  }

  if (err.code === SOURCE_CRS_INVALID) {
    return { known: false };
  }

  const detail = detailOf(err);
  return {
    known: true,
    value: hasOwn(detail, 'hint') ? strOrNull(detail.hint) : null,
  };
};

export const pairCandidatesFrom = (proposal: FieldMapProposal | null): PairCandidates => {
  if (proposal === null) {
    return { kind: 'no_proposal' };
  }

  if (proposal.geometry_source === 'file') {
    return { kind: 'none' };
  }

  const latitude = firstTarget(proposal, 'latitude');
  const longitude = firstTarget(proposal, 'longitude');
  if (!latitude || !longitude) {
    return { kind: 'none' };
  }

  const latitudeColumn = latitude.column;
  const longitudeColumn = longitude.column;
  if (!latitudeColumn || !longitudeColumn) {
    return { kind: 'none' };
  }

  if (latitudeColumn === longitudeColumn) {
    return { kind: 'none' };
  }

  return {
    kind: 'one',
    value: {
      latitude: latitudeColumn,
      longitude: longitudeColumn,
    },
  };
};
