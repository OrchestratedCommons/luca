// SPDX-License-Identifier: Apache-2.0
//
// The one "go back to a saved setup / Latest (manifest)" sequence. The Settings profile bar opens Latest by
// reading WRI's list first (readWriListForSwitch, billed, without the advance flag), then resolving the target
// with the server's dry run so the caller can show the plan and take the acknowledgement. Nothing is written
// except the profile apply itself, after the user's button. Shared for the one refusal vocabulary.

import type { TFunction } from 'i18next';

import { applyDatasetProfile, getSourceUpdates, resolveDatasetProfile } from '../api/endpoints';
import type { ProfilePlan } from '../types/results';

/** The built-in profile's machine name: labelled Latest (manifest), never shown raw. */
export const LATEST_PROFILE = '__latest__';

/** The bar's refusal words: the server's code names the translated sentence. */
export const profileRefusalText = (t: TFunction, err: unknown): string => {
  const code = err instanceof Error ? err.message : '';
  return t(`settings.profiles.refused.${code || 'unknown'}`, {
    ns: 'common',
    defaultValue: t('settings.profiles.refused.unknown', { ns: 'common' }),
  });
};

export interface WriListReadResult {
  ok: boolean;
  cause: string | null;
  listReadAt: string | null;
}

/**
 * The one billed WRI-list read that opens the Latest confirmation. It calls the existing check with s3 and
 * WITHOUT the advance flag: opening the dialog must not change Settings before the user confirms. A failed read
 * is returned as a cause (never thrown), so the caller can still build the grid from the saved list.
 */
export const readWriListForSwitch = async (): Promise<WriListReadResult> => {
  try {
    const res = await getSourceUpdates(true, true);
    const ok = res.list_ok !== false;
    return {
      ok,
      cause: ok ? null : (res.list_failure_cause ?? 'unknown'),
      listReadAt: res.list_read_at ?? null,
    };
  } catch (err: unknown) {
    const cause = err instanceof Error && err.message ? err.message : 'unknown';
    return { ok: false, cause, listReadAt: null };
  }
};

export type ProfileSwitchResult =
  | { status: 'applied'; plan: ProfilePlan }
  | { status: 'plan'; plan: ProfilePlan };

/**
 * Dry-run the target. Latest (manifest) with nothing billed or unresolved is applied in the same step (the bar's
 * one-action return); every other case returns the plan so the caller can show it and take the acknowledgement.
 */
export const resolveProfileSwitch = async (target: string): Promise<ProfileSwitchResult> => {
  const plan = await resolveDatasetProfile(target);
  if (target === LATEST_PROFILE && Object.keys(plan.refused).length === 0 && plan.billed.length === 0) {
    await applyDatasetProfile(target, false);
    return { status: 'applied', plan };
  }
  return { status: 'plan', plan };
};
