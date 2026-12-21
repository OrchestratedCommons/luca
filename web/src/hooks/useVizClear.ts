// SPDX-License-Identifier: Apache-2.0
//
// The clear flow, written once.
//
// The map has a Clear chip while the drawer keeps its own clear control; both drive the
// same two routes, the same consent dialog and the same outcome sentences. This module is
// where that lives: in `web/src/components` and `web/src/hooks`, `postVizClear` and
// `getVizClearOverlap` are each called from exactly ONE module, and this is it. Two copies
// of the flow would be two owners of one behaviour — each consulted alone, so a later
// change to the consent rule (a new refusal code, a re-warn) would land in one and
// silently not the other.
//
// The flow behaves as it did in `LocationDetailDrawer.tsx`: the re-read key, the 409
// re-warn with the names the refusal carries, the "could not be confirmed" sentence, and
// the failed-preview read naming itself rather than promising a reload.
//
// What the caller owns: the List and Location ids, and the decision to re-read the map.
// `reloadKey` is the one signal for that: every attempt — confirmed, refused or
// unconfirmed — bumps it, so no chunk served before a clear can be drawn after it. It is
// returned rather than applied here because the map belongs to the caller's request hook.

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getVizClearOverlap, postVizClear, type VizClearOutcome } from '../api/endpoints';
import { getLocale } from '../lib/i18n';
import { countOptions } from '../components/MapClearDialog';
import { storedSizeText } from '../lib/sourceCard';
import type { VizListRef } from '../types/results';

/** One List that shares cells with this Location — the ONE wire shape both routes carry (`VizListRef`), never a second
 *  declaration of the same two fields. */
export type VizClearListRef = VizListRef;

/** The clear state AND the Location that owns it, in ONE value, so a write can be dropped when its request's
 *  Location is no longer the state's owner. Keeping them apart (a reset plus a separate `locationId` ref) would let
 *  an in-flight result land on the wrong Location. */
interface ScopedClearState {
  locationId: number;
  notice: string;
  warnOpen: boolean;
  warnLists: VizClearListRef[];
}

export interface VizClearController {
  /** True while a request is in flight: the actions are disabled, never removed. */
  busy: boolean;
  /** The outcome sentence, or '' before any attempt. */
  notice: string;
  /** True while the Hard clear consent dialog is open. */
  warnOpen: boolean;
  /** The Lists the overlap route (or the refusal) just named. */
  warnLists: readonly VizClearListRef[];
  /** The consent paragraph, built from `warnLists`. */
  warnText: string;
  /** Bump on every attempt; the caller feeds it to its map request hook. */
  reloadKey: number;
  /** Clear (hard=false) or the Hard clear's confirm (hard=true) with the acknowledged List ids. */
  clear: (hard: boolean, acknowledged: string[]) => Promise<void>;
  /** Read the overlap FIRST, then open the consent dialog naming it. */
  openHardClear: () => Promise<void>;
  /** Close the consent dialog without sending anything. */
  cancelWarn: () => void;
  /** Confirm the open consent dialog, acknowledging the Lists it names. */
  confirmWarn: () => void;
}

export function useVizClear(listId: string, locationId: number): VizClearController {
  const { t } = useTranslation('map');
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);

  // The hook's state is scoped to one Location, and the Location is part of the state.
  // `MapView` calls this hook across Location switches. Without a reset, Location A's done
  // sentence would show on Location B, and a Hard clear consent opened for A and confirmed
  // after the switch would post `hard: true` to B with A's acknowledged List ids: a
  // destructive request against the wrong Location. The reset is the React "adjust state
  // when a prop changes" pattern (state set during render) rather than an effect, so no
  // render ever shows the previous Location's sentence: an effect would let one commit
  // paint A's outcome beside B's map before clearing it.
  //
  // The reset alone is not enough, because it covers only state, never a request already
  // in flight. A promise resolving after the switch still holds A's id in its closure and
  // would write its result anyway (reopening A's consent on B, which a confirm would turn
  // into `hard: true` posted to B with A's ids). So the state carries its owner, every
  // request records the Location it started for, and every write is dropped unless that
  // Location is still the state's owner (see `writeFor`). A stale result is discarded,
  // not merely delayed.
  //
  // `busy` and `reloadKey` are deliberately NOT reset or scoped: an in-flight request is a
  // fact about the wire, not about the Location, and the re-read signal must never be
  // rolled back.
  const [scoped, setScoped] = useState<ScopedClearState>({ locationId, notice: '', warnOpen: false, warnLists: [] });
  if (scoped.locationId !== locationId) {
    setScoped({ locationId, notice: '', warnOpen: false, warnLists: [] });
  }
  const { notice, warnOpen, warnLists } = scoped;

  /** Write the state ONLY while the Location that owns it is still the one the request started for; a write
   *  whose request belongs to a Location we have left is a no-op, so it can never name, warn about or clear the
   *  wrong Location. The functional updater reads the LATEST state, so the guard holds however the writes interleave. */
  const writeFor = useCallback(
    (forLocationId: number, patch: Partial<Omit<ScopedClearState, 'locationId'>>): void => {
      setScoped((prev) => (prev.locationId === forLocationId ? { ...prev, ...patch } : prev));
    },
    [],
  );

  // A refusal is NEVER reported as "Nothing was removed": the sentence says only what the client knows ("could not be
  // confirmed"), and the re-read shows the store's true figures. The refusal's own numbers are what the card shows
  // (`SettingsMapData` reads `VizClearOutcome`); these surfaces have no text that claims a removal count, so they need
  // none.
  const namesText = (refs: { name: string }[]): string => refs.map((ref) => `'${ref.name}'`).join(', ');

  const warnText = warnLists.length > 0
    ? t('vizgridClear.hardWarn', {
        ...countOptions({
          count: warnLists.length.toLocaleString(getLocale()),
          names: namesText(warnLists),
        }),
      })
    : t('vizgridClear.hardWarnNone');

  const doneText = (outcome: VizClearOutcome): string => {
    if (!outcome.body) return t('vizgridClear.unconfirmed');
    // A freed figure the core could not measure reads the honest words, never a
    // partial number, and every measured figure goes through the ONE formatter `storedSizeText`.
    const done = outcome.body.freed_bytes === null
      ? t('vizgridClear.doneUnmeasured')
      : t('vizgridClear.done', { size: storedSizeText(t, outcome.body.freed_bytes) });
    return outcome.body.kept_cells > 0
      ? `${done} ${t('vizgridClear.kept', {
          ...countOptions({
            count: outcome.body.kept_cells.toLocaleString(getLocale()),
            names: namesText(outcome.body.kept_lists),
          }),
        })}`
      : done;
  };

  const clear = useCallback(async (hard: boolean, acknowledged: string[]): Promise<void> => {
    // `locationId` here is the Location this request STARTED for (the closure's own), which is exactly the key
    // `writeFor` guards on: every write below is dropped if the user has since moved to another Location.
    setBusy(true);
    try {
      const outcome = await postVizClear(listId, locationId, { hard, acknowledged });
      if (!outcome.body && hard && outcome.code === 'overlap_changed') {
        // The warning reappears with the NEW names (the refusal carries the current
        // overlap); nothing is sent until the user confirms again.
        writeFor(locationId, { warnLists: outcome.overlap, warnOpen: true });
        return;
      }
      writeFor(locationId, { warnOpen: false, notice: doneText(outcome) });
    } catch {
      writeFor(locationId, { warnOpen: false, notice: t('vizgridClear.unconfirmed') });
    } finally {
      setBusy(false);
      setReloadKey((key) => key + 1);
    }
  }, [listId, locationId, t, writeFor]);

  const openHardClear = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      const overlap = await getVizClearOverlap(listId, locationId);
      writeFor(locationId, { warnLists: overlap.lists, notice: '', warnOpen: true });
    } catch {
      // The consent preview could not be read: nothing was attempted, so the "could not
      // be confirmed / reloading the map" line would be the wrong sentence and would
      // promise a reload that never happens. Name the failed read instead, and re-read
      // the map like every other clear attempt so it shows the store's true figures.
      writeFor(locationId, { notice: t('mapData.listsLoadError') });
      setReloadKey((key) => key + 1);
    } finally {
      setBusy(false);
    }
  }, [listId, locationId, t, writeFor]);

  const cancelWarn = useCallback((): void => { writeFor(locationId, { warnOpen: false }); }, [locationId, writeFor]);
  const confirmWarn = useCallback((): void => {
    // A closed consent sends nothing. The Location reset above closes the consent when the
    // user switches Location; this guard makes the destructive request impossible rather
    // than merely unlikely for a stale click landing in the same tick as the switch. It is
    // a no-op for every legitimate confirm (the dialog's button exists only while
    // `warnOpen`), including the re-warn, which reopens the dialog before the user can
    // confirm again.
    if (!warnOpen) return;
    void clear(true, warnLists.map((ref) => ref.list_id));
  }, [clear, warnLists, warnOpen]);

  return { busy, notice, warnOpen, warnLists, warnText, reloadKey, clear, openHardClear, cancelWarn, confirmWarn };
}
