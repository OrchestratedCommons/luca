// SPDX-License-Identifier: Apache-2.0

// Manual single-location validation for the new-list form.

import type { TFunction } from 'i18next';
import {
  latIsValid,
  lonIsValid,
  pairIsValid,
  parseCoord,
  type GeometryMode,
  type LatLonPair,
} from '../lib/manualGeoJson';
import type { SizingSpec } from '../types/results';
import type { SizeKind } from './NewListShell.sizing';

export interface ManualValidationInput {
  t: TFunction;
  listName: string;
  manualGeometry: GeometryMode | null;
  manualLat: string;
  manualLon: string;
  manualPairs: LatLonPair[];
  unitsUnavailable: boolean;
  sizing: SizingSpec;
  sizeKind: SizeKind | null;
  sizeValueValid: boolean;
  sizeValueProblem: 'positive' | 'minimum' | null;
  valueProblemReason: (problem: 'positive' | 'minimum' | null, unit: string) => string | null;
}

/**
 * Whether the manual block may submit, and the stated reason when it may not. The checks run in
 * front of the user rather than via a 422 round-trip; the backend's refusals remain
 * authoritative. The name is required and lands on both the list and the single location. A
 * point requires a size; a polygon needs >= 3 WGS84 pairs. Ranges are checked because a
 * transposed pair is the most likely error and a latitude of 120 is its only mechanical signal.
 */
export const computeManualValidation = ({
  t,
  listName,
  manualGeometry,
  manualLat,
  manualLon,
  manualPairs,
  unitsUnavailable,
  sizing,
  sizeKind,
  sizeValueValid,
  sizeValueProblem,
  valueProblemReason,
}: ManualValidationInput): { manualSubmitBlocked: boolean; manualBlockedReason: string | null } => {
  const manualNameOk = listName.trim() !== '';
  const manualPointLatOk = latIsValid(manualLat);
  const manualPointLonOk = lonIsValid(manualLon);
  const manualPointEntered = manualLat.trim() !== '' || manualLon.trim() !== '';
  // The manual point size reuses the same value/kind/unit contract as the two other sizing
  // surfaces: the unit is the API-published one, never the frontend's own list.
  const manualSizeOk = !unitsUnavailable
    && sizing.size_source === 'manual'
    && sizeKind !== null
    && sizeValueValid
    && sizing.size_unit !== '';
  const manualPolygonOutOfRange = manualPairs.some(
    (p) => (parseCoord(p.lat) !== null && !latIsValid(p.lat))
      || (parseCoord(p.lon) !== null && !lonIsValid(p.lon)),
  );
  const manualPolygonValidCount = manualPairs.filter((p) => pairIsValid(p)).length;
  // Fail closed: every rendered polygon row must be a complete, in-range pair. Counting only
  // the valid ones would let junk, empty or non-numeric extra rows ride along into the
  // geometry, so both the floor (>= 3) and the all-rows-valid check are required.
  const manualPolygonAllRowsValid = manualPairs.every((p) => pairIsValid(p));
  const manualSubmitBlocked = !manualNameOk
    || manualGeometry === null
    || (manualGeometry === 'point' && (!manualPointLatOk || !manualPointLonOk))
    || (manualGeometry === 'point' && !manualSizeOk)
    || (manualGeometry === 'polygon'
      && (manualPolygonValidCount < 3 || !manualPolygonAllRowsValid));

  // The stated reason in front of the user. Empty is "not yet entered", not invalid.
  const manualBlockedReason = !manualNameOk
    ? t('upload.manual.nameRequired')
    : manualGeometry === null
      ? t('upload.manual.geometryRequired')
      : manualGeometry === 'point'
        ? (!manualPointLatOk || !manualPointLonOk)
          ? (manualPointEntered ? t('upload.manual.coordsOutOfRange') : t('upload.manual.pointRequired'))
          : (!manualSizeOk
              ? (unitsUnavailable
                  ? t('upload.size.unitsUnavailable')
                  : sizeKind === null
                    ? t('upload.size.kindRequired')
                    : valueProblemReason(sizeValueProblem, sizing.size_unit) ?? t('upload.manual.sizeRequired'))
              : null)
        : manualPolygonValidCount < 3
          ? manualPolygonOutOfRange
            ? t('upload.manual.coordsOutOfRange')
            : t('upload.manual.polygonMinPairs')
          : !manualPolygonAllRowsValid
            ? t('upload.manual.polygonRowInvalid')
            : null;

  return { manualSubmitBlocked, manualBlockedReason };
};
