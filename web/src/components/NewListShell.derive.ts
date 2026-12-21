// SPDX-License-Identifier: Apache-2.0

// Derived state of the new-list form: field-map target status, geometry invariants and the
// source-CRS inputs. Pure functions of the live field-map state and the upload error.

import { isUploadError } from '../api/endpoints';
import { isUploadsDisabledError } from '../lib/uploadErrors';
import { keyOf, parseSourceCrsError } from '../lib/crsDeclaration';
import {
  coordinateColumns,
  effectiveColumn,
  methodOf,
  subjectOf,
  type LiveFieldMapState,
} from '../lib/geomSelection';
import {
  crsChoicesFrom,
  crsHintFrom,
  crsPolicyFrom,
  type CrsPolicy,
} from '../lib/selectionInputs';
import type { FieldMapMethod, FieldMapProposal, UploadError } from '../types/results';

const FIELD_MAP_UI_DISABLED_REASON = 'FIELD_MAP_UI_DISABLED';
const STRUCTURAL_GEOMETRY_TARGETS = new Set(['latitude', 'longitude', 'geometry']);

export const isStructuralGeometryTarget = (target: string): boolean => STRUCTURAL_GEOMETRY_TARGETS.has(target);

const encodeKeyPart = (value: string): string => `${value.length}:${value}`;
const encodeKeyParts = (values: readonly string[]): string => values.map(encodeKeyPart).join('');

export const isFieldMapUiDisabledInspectError = (err: unknown): boolean => {
  if (!isUploadError(err) || err.status !== 503) return false;
  if (err.code === FIELD_MAP_UI_DISABLED_REASON) return true;
  const detailCode = typeof err.detail?.code === 'string' ? err.detail.code : null;
  return detailCode === FIELD_MAP_UI_DISABLED_REASON;
};

/** How a failed header inspection is shown: the field-map kill-switch is silent, uploads disabled in the
 *  server config is the upload error itself (every later step would be refused the same way), anything else
 *  is the retryable inspect-failed hint. */
export const inspectFailureKind = (err: unknown): 'silent' | 'uploadsDisabled' | 'failed' => {
  if (isUploadsDisabledError(err)) return 'uploadsDisabled';
  return isFieldMapUiDisabledInspectError(err) ? 'silent' : 'failed';
};

/** Per-target mapping state and the structural geometry invariants for the live field map. */
export const deriveFieldMap = (live: LiveFieldMapState, proposal: FieldMapProposal | null) => {
  const targetColumnOf = (target: string): string => effectiveColumn(live, proposal, target);

  const resolvedTargets = proposal?.targets.map((row) => {
    const chosen = targetColumnOf(row.target);
    const method: FieldMapMethod = methodOf(live, row);
    return {
      ...row,
      chosen,
      method,
      mapped: Boolean(chosen),
      confident: Boolean(chosen) && (method === 'exact' || method === 'normalized' || method === 'override'),
    };
  }) ?? [];

  const rowByTarget = new Map(resolvedTargets.map((row) => [row.target, row] as const));
  const mappedLatitude = Boolean(targetColumnOf('latitude'));
  const mappedLongitude = Boolean(targetColumnOf('longitude'));
  const mappedGeometry = Boolean(targetColumnOf('geometry'));

  // Structural invariant: a list always needs either a lat/lon pair or a geometry column
  // mapped, even when payload required flags are absent.
  const geometryInvariantSatisfied = !proposal
    || proposal.geometry_source === 'file'
    || ((mappedLatitude && mappedLongitude) || mappedGeometry);

  const geometryInvariantConfident = !proposal
    || proposal.geometry_source === 'file'
    || (
    (
      (rowByTarget.get('latitude')?.confident ?? false)
      && (rowByTarget.get('longitude')?.confident ?? false)
    ) || (rowByTarget.get('geometry')?.confident ?? false)
  );

  const missingPayloadRequiredTargets = resolvedTargets
    .filter((row) => row.required && !isStructuralGeometryTarget(row.target) && !row.mapped)
    .map((row) => row.target);

  const geometryInvariantMissingTargets = !proposal || geometryInvariantSatisfied
    ? []
    : [
      mappedLatitude ? null : 'latitude',
      mappedLongitude ? null : 'longitude',
      mappedGeometry ? null : 'geometry',
    ].filter((target): target is string => target !== null);

  const missingRequiredTargets = Array.from(new Set([
    ...missingPayloadRequiredTargets,
    ...geometryInvariantMissingTargets,
  ]));

  return { resolvedTargets, geometryInvariantConfident, missingRequiredTargets };
};

/** The source-CRS policy, choices, hint and the key that identifies their combination. */
export const deriveCrsInput = (
  uploadError: UploadError | null,
  live: LiveFieldMapState,
  proposal: FieldMapProposal | null,
) => {
  const mappedColumns = coordinateColumns(live, proposal);
  const parsedCrsRefusal = uploadError ? parseSourceCrsError(uploadError) : null;
  const derivedCrsPolicy = crsPolicyFrom(uploadError, mappedColumns, proposal);
  const crsPolicy: CrsPolicy = parsedCrsRefusal && proposal === null
    ? (
      parsedCrsRefusal.kind === 'required'
        ? {
          kind: 'required',
          maxAbsCoordinate: parsedCrsRefusal.maxAbsCoordinate,
          locations: parsedCrsRefusal.locations,
        }
        : {
          kind: 'required',
          maxAbsCoordinate: null,
          locations: null,
        }
    )
    : derivedCrsPolicy;
  const crsChoices = crsChoicesFrom(uploadError);
  const crsHint = crsHintFrom(uploadError);
  const liveSubject = subjectOf(live);

  const freezeCrsDerivation = parsedCrsRefusal !== null && proposal === null;
  const subjectKey = keyOf(liveSubject);
  const policyKey = crsPolicy.kind === 'required'
    ? encodeKeyParts(['required', String(crsPolicy.maxAbsCoordinate), String(crsPolicy.locations)])
    : encodeKeyParts([crsPolicy.kind]);
  const choicesKey = crsChoices.known
    ? encodeKeyParts(['known', ...crsChoices.values])
    : encodeKeyParts(['unknown']);
  const hintKey = crsHint.known
    ? encodeKeyParts(['known', crsHint.value ?? ''])
    : encodeKeyParts(['unknown']);
  const crsInputKey = encodeKeyParts([subjectKey, policyKey, choicesKey, hintKey]);

  return { crsPolicy, crsChoices, crsHint, freezeCrsDerivation, crsInputKey };
};
