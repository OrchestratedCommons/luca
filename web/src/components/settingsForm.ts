// SPDX-License-Identifier: Apache-2.0

import type { SourceConfigItem, SourceKind } from '../types/results';

export type FormState = { api_key: string; username: string };
/** Each kind keeps its own location draft: switching kind carries nothing across, and the other kind's value is
 *  kept (named under the field), never shown in a field that means something else. The wire field stays
 *  `location` (the draft of the kind in use). */
export type SourceFormState = {
  source_kind: SourceKind;
  locations: Record<SourceKind, string>;
  requester_pays: boolean;
};
export const locationOf = (state: SourceFormState): string => state.locations[state.source_kind] ?? '';

/** The field-level refusal for a location of the wrong shape for its kind, or an empty one, named before any
 *  request. Returns the i18n key, or null when the location is usable. */
export const locationProblem = (state: SourceFormState): string | null => {
  const location = locationOf(state).trim();
  if (state.source_kind === 's3') {
    if (!location) return 'settings.locationEmptyS3';
    if (!location.startsWith('s3://')) return 'settings.locationWrongShapeS3';
  } else if (state.source_kind === 'local') {
    if (!location) return 'settings.locationEmptyLocal';
    if (location.includes('://')) return 'settings.locationWrongShapeLocal';
  }
  return null;
};

/** The deployer's own two-step check, copyable (commands, not copy: never translated). */
export const CLI_STS_CHECK = 'aws sts get-caller-identity';
export const CLI_BUCKET_CHECK = 'aws s3 ls s3://gnw-monitoring-data/ --request-payer requester';

/** The instance-id shape (letters, digits, hyphens; 8-64 chars); mirrors app/api/routers/settings.py. */
export const INSTANCE_ID_SHAPE = /^[A-Za-z0-9-]{8,64}$/;


export const sourceFormSeed = (source: SourceConfigItem): SourceFormState => ({
  // a dataset with no source yet (an emissions-factor layer) starts at WRI online, the wizard's first choice
  source_kind: source.source_kind ?? 's3',
  // the persisted location seeds its own kind only; the S3 draft of a non-S3 card starts at the dataset's WRI manifest
  // location when a manifest read has already fetched one (no request is made to get it), else empty
  locations: {
    local: source.source_kind === 'local' ? (source.location ?? '') : '',
    https: source.source_kind === 'https' ? (source.location ?? '') : '',
    s3: source.source_kind === 's3' ? (source.location ?? '') : (source.manifest_location ?? ''),
  },
  requester_pays: Boolean(source.requester_pays),
});
