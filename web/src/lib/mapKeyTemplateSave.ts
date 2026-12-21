// SPDX-License-Identifier: Apache-2.0
//
// The save side of a multi-group .mpky: which groups have remembered state (so the Save row offers them) and the
// sections a save writes. The mounted group comes from live state, every other group from `readGroupState` (the one
// group-state derivation); the file layout itself is `serializeTemplateFile`'s.

import { readGroupState } from './groupState';
import { DEFAULT_MAP_GROUP, MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import type { GroupSection, TemplateSections } from './mapKeyTemplateSections';
import { getActiveMapKeyTemplate, getLayerOpacities, getLayerVisibilities, getStoredMapLayer } from './prefs';

const PROFILE_ORDER = Object.keys(MAP_GROUP_PROFILES) as MapGroupId[];

/** True iff the group has remembered user state. Presence only: nothing is derived here. */
export function groupHasUserState(group: MapGroupId): boolean {
  return (
    Object.keys(getLayerVisibilities(group)).length > 0 ||
    Object.keys(getLayerOpacities(group)).length > 0 ||
    getStoredMapLayer(group) !== null ||
    getActiveMapKeyTemplate(group) !== null
  );
}

export interface SaveSections {
  /** The groups the file covers, in profile order. */
  covers: MapGroupId[];
  /** The body of every covered group other than the top-level (Post) one. */
  bodies: TemplateSections;
  /** The Post section, when Post is covered. */
  top?: GroupSection;
}

export function buildSaveSections(
  mountedGroup: MapGroupId,
  mountedLive: GroupSection,
  included: readonly MapGroupId[],
  parityState: string,
): SaveSections {
  const covers = PROFILE_ORDER.filter((g) => g === mountedGroup || included.includes(g));
  const bodies: TemplateSections = {};
  let top: GroupSection | undefined;
  for (const g of covers) {
    const section = g === mountedGroup ? mountedLive : readGroupState(g, parityState);
    if (g === DEFAULT_MAP_GROUP) top = section;
    else bodies[g] = section;
  }
  return top ? { covers, bodies, top } : { covers, bodies };
}
