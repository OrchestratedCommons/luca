// SPDX-License-Identifier: Apache-2.0

export const SEE_VERSIONS_EVENT = 'gnw:see-versions';

export interface SeeVersionsDetail { cfgKey: string; handled: boolean }

/** Ask the version home to expand and focus the section of this dataset; false when no section is mounted for it. */
export const expandVersionSection = (cfgKey: string): boolean => {
  const detail: SeeVersionsDetail = { cfgKey, handled: false };
  window.dispatchEvent(new CustomEvent<SeeVersionsDetail>(SEE_VERSIONS_EVENT, { detail }));
  return detail.handled;
};
