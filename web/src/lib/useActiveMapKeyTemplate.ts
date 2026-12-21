// SPDX-License-Identifier: Apache-2.0
//
// THE CONFIGURATION CHIP'S "IN USE" DETAIL, ONE SOURCE FOR BOTH SURFACES.
//
// WHY THIS FILE EXISTS. The Configuration chip must say WHICH configuration is in use after a saved
// configuration has been applied, not just its bare name. The pointer that records the choice already exists
// (`prefs.ts` active-template record) and the chip framework already carries a per-chip detail
// (`MapChipBlock.chipDetail`, used by the Basemap chip); what is needed is a live read of the pointer.
//
// WHY A HOOK OVER A STORE AND NOT TWO `useState` READS. The dialog and the drawer both mount the chip. As with
// `useSavedTemplates.ts` and `useCellDetailMode.ts`: A HOOK THAT OWNS
// `useState` GIVES EVERY CALLER ITS OWN SNAPSHOT, so a configuration applied on one surface would leave the other
// reading the previous name — looking exactly like one shared control. `useSyncExternalStore` over the module-level
// store is what makes "updates at once" true rather than intended.
//
// THE DETAIL IS WITHHELD, NOT GUESSED. The chip reads the name only when the active
// record names a configuration that is still IN THE SAVED LIST. A pointer naming a config that was removed (or a
// record written by an older build) reads the bare name rather than asserting a configuration the registry no
// longer holds — the same "an active pointer naming a config no longer in the registry selects nothing" rule the
// Configuration panel's own selector follows (MapKeyTemplateBar `activeIsKnown`).

import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { configurationDrift, prefsDriftReader, type DriftPart } from './configurationDrift';
import { getPrefsChangeVersion, subscribePrefsChange } from './prefsChange';
import type { SavedMapKeyTemplate } from './savedMapKeyTemplates';
import type { MapGroupId } from './mapGroups';
import {
  getActiveMapKeyTemplateSnapshot,
  subscribeActiveMapKeyTemplate,
  type ActiveMapKeyTemplate,
} from './prefs';
import { useSavedTemplates } from './useSavedTemplates';

/** The active configuration pointer, live. Every mount reads the same value; nobody refreshes, because there is
 *  nothing left to refresh. */
export function useActiveMapKeyTemplate(group?: MapGroupId): ActiveMapKeyTemplate | null {
  const getSnapshot = useCallback(() => getActiveMapKeyTemplateSnapshot(group), [group]);
  // The third argument is the server snapshot. This app does not server-render, but passing the same cached getter
  // costs nothing and keeps the hook from throwing in a non-browser pass — the same reasoning as the sibling hooks.
  return useSyncExternalStore(
    subscribeActiveMapKeyTemplate,
    getSnapshot,
    getSnapshot,
  );
}

const DEFAULT_PARITY_STATE = 'post2020_w2_validated';

/** The active saved configuration of a group (null when the pointer names none that is saved) and the parts of it the
 *  map no longer matches. Re-derived whenever the saved list, the pointer or a remembered preference changes. */
export function useConfigurationDrift(
  group?: MapGroupId,
  parityState: string = DEFAULT_PARITY_STATE,
): { entry: SavedMapKeyTemplate | null; drift: DriftPart[] } {
  const active = useActiveMapKeyTemplate(group);
  const saved = useSavedTemplates();
  // The notification carries no state: it only makes this render read the prefs again.
  useSyncExternalStore(subscribePrefsChange, getPrefsChangeVersion, getPrefsChangeVersion);
  const entry = active === null ? null : (saved.find((e) => e.name === active.name) ?? null);
  return { entry, drift: entry === null ? [] : configurationDrift(entry, prefsDriftReader(parityState), parityState) };
}

/** The Configuration chip's detail — the active configuration's name (with "unsaved changes" when the map has moved
 *  off it), or `undefined` when there is none to name. */
export function useConfigChipDetail(group?: MapGroupId): string | undefined {
  const { t } = useTranslation('map');
  const { entry, drift } = useConfigurationDrift(group);
  if (entry === null) return undefined;
  return drift.length > 0 ? t('key.template.unsavedChip', { name: entry.name }) : entry.name;
}
