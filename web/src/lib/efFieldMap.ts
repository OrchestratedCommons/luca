// SPDX-License-Identifier: Apache-2.0
//
// The emissions factors opt-in as it touches the field-map step. The backend resolver proposes every mapping target
// (this file never matches a column name); the opt-in only decides which of the proposed targets the upload
// renders and which of them it requires, because the stateless inspect call cannot know whether the box is ticked.

import type { FieldMapProposal } from '../types/results';

/** The mapping targets that exist only for the emissions factors analysis. */
export const EF_TARGETS = ['crop_yield', 'commodity'] as const;

/** The yield target the upload requires when the opt-in is ticked. */
export const CROP_YIELD_TARGET = 'crop_yield';

/** Recognised commodity names offered as suggestions; each has a locale key `upload.ef.commodityNames.<key>`. */
export const COMMODITY_NAME_KEYS = [
  'cocoa', 'coffee', 'palmOil', 'rubber', 'soy', 'sugarCane',
  'cattle', 'pulpAndPaper', 'other', 'multiple', 'unknown',
] as const;

/**
 * The proposal as the upload shows it: without the opt-in the emissions targets are dropped (so they are neither
 * rendered nor sent as overrides); with it, crop yield becomes required and commodity stays optional.
 */
export function proposalForAnalyses(
  proposal: FieldMapProposal | null,
  efOptIn: boolean,
): FieldMapProposal | null {
  if (!proposal) return proposal;
  const isEf = (target: string) => (EF_TARGETS as readonly string[]).includes(target);
  if (!efOptIn) {
    return proposal.targets.some((row) => isEf(row.target))
      ? { ...proposal, targets: proposal.targets.filter((row) => !isEf(row.target)) }
      : proposal;
  }
  return {
    ...proposal,
    targets: proposal.targets.map((row) => (
      row.target === CROP_YIELD_TARGET ? { ...row, required: true } : row
    )),
  };
}
