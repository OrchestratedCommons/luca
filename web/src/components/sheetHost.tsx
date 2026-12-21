// SPDX-License-Identifier: Apache-2.0

// The sheet host: the panel that shows one map-chip sheet at a time.
//
// This module owns:
//   - the keyboard-operable, labelled close control
//   - focus disposition (three paths, one rule)
//   - the `activeSheet` contract the chip tabs consume
//
// It also exports the two symbols the chip tabs import:
//   - `SheetId`  - the union of the sheet ids
//   - `tabIdFor` - the single producer of tab element ids
//
// The host is presentation over handlers that already exist. It implements no sheet content
// behaviour.

import React, { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sanitizeId } from './DisclosureToggle';
import { useEdgeScrollCue } from '../lib/useEdgeScrollCue';
import type { ChipZone } from './mapChips/MapChipBlock';

/** The exported union of the sheet ids. */
// The union is defined once, in `mapChips/types`, and re-exported here. Two hand-synced copies
// would drift silently: nothing fails while they match, and a drift surfaces only as a type error
// downstream that names neither copy as the cause.
import type { SheetId } from './mapChips/types';
export type { SheetId };

/** The seven ids in canonical order. Frozen; carries no state. */
export const SHEET_IDS: readonly SheetId[] = [
  'layers',
  'style',
  'basemap',
  'time',
  'config',
  'datasets',
  'clear',
];

/** The single producer of tab element ids.
 *
 *  The seed (`panelId`) is minted exactly once by the owning surface and this pure derivation is a
 *  function of that one seed, so the two call sites (the host writes the panel's `aria-labelledby`;
 *  the chip tabs write each tab's `id`) cannot disagree unless they call different functions, which
 *  the shared import prevents. The `SheetId` union members are already id-safe, so no further
 *  sanitisation is applied to the second operand.
 */
export const tabIdFor = (panelId: string, id: SheetId): string => `${panelId}-tab-${id}`;

/** Sheet title keys live in the `map` namespace. A sheet's title is its chip's name, so the title
 *  reads the chip key and the two can never disagree. */
const SHEET_TITLE_KEY: Record<SheetId, string> = {
  layers: 'chips.layers',
  style: 'chips.style',
  basemap: 'chips.basemap',
  time: 'chips.time',
  config: 'chips.config',
  datasets: 'chips.datasets',
  clear: 'chips.clear',
};

/** The owning-surface state as produced by `useSheetHost`.
 *
 *  Every value flows downward from the owner. `tabRefs` goes to the chip tabs only and is not
 *  passed to the host; `prevSheet` is owner-internal and is not in the interface.
 */
export interface SheetHostState {
  /** A single pointer, `SheetId | null`. `null` (no sheet open) is legal. */
  activeSheet: SheetId | null;
  /** The panel element id, minted once by the owner. */
  panelId: string;
  /** The only way the host or the chip tabs mutate the pointer. */
  onSheetChange: (next: SheetId | null) => void;
  /** A stable map keyed by SheetId. The chip tabs attach to it. */
  tabRefs: React.MutableRefObject<Record<SheetId, HTMLButtonElement | null>>;
}

/** The whole owning-surface mechanism.
 *
 *  `activeSheet` lives here, on the owning surface; the host never holds it. The focus return runs
 *  in a `useLayoutEffect` keyed on the committed `activeSheet`, never inside a state updater (an
 *  updater must be pure and React may invoke it more than once).
 *
 *  `prevSheet` is the previous committed value, written only inside the layout effect.
 *  `onSheetChange` is pure, argument-only and has a stable identity: it reads nothing and
 *  remembers nothing.
 */
export function useSheetHost(initialSheet?: SheetId | null): SheetHostState {
  const [activeSheet, setActiveSheet] = useState<SheetId | null>(initialSheet ?? null);
  // Mint `panelId` once, in the owning surface. `useId` returns a stable string and `sanitizeId`
  // is pure, so this yields one stable, id-safe seed (the same idiom as MapKey).
  const panelId = sanitizeId(useId());
  const tabRefs = useRef<Record<SheetId, HTMLButtonElement | null>>({} as never);
  const prevSheet = useRef<SheetId | null>(null);

  const onSheetChange = useCallback((next: SheetId | null) => setActiveSheet(next), []);

  // The focus return. A layout effect runs only on a committed render, which is the once-only
  // guarantee an updater does not have. The one condition `prev !== null && activeSheet === null`
  // serves all five paths:
  //   close-inside / close-by-chip -> focus the owning tab
  //   switch                       -> nothing
  //   open / first-mount-open      -> nothing
  useLayoutEffect(() => {
    const prev = prevSheet.current;
    prevSheet.current = activeSheet;
    if (prev !== null && activeSheet === null) {
      tabRefs.current[prev]?.focus();
    }
  }, [activeSheet]);

  return { activeSheet, panelId, onSheetChange, tabRefs };
}

/** Props the SheetHost receives from its owning surface. */
export interface SheetHostProps {
  /** The active pointer. `null` unmounts the panel. */
  activeSheet: SheetId | null;
  /** The panel element id (also the chip tabs' `aria-controls` target). */
  panelId: string;
  /** Invoked with `null` by the close control. */
  onSheetChange: (next: SheetId | null) => void;
  /** The content slot: a `React.ReactNode`. The host renders the chrome (panel, title, close
   *  control); the sheet body is supplied by the mount point. For the Style sheet that body is
   *  built by `MapLayers` so its callbacks close over `MapLayers`-local setters. The host never
   *  owns, copies, caches or defaults any content value. */
  children: React.ReactNode;
  /** Shown beside the title whatever the chip mode: the imagery date, one date or A │ B. */
  titleDetail?: string;
  /** The quadrant of the chip that opened this panel. The panel is anchored to that quadrant
   *  (`data-quadrant`, read by MapView.css); `bl` (bottom-left) is the fallback. */
  quadrant?: ChipZone;
}

/** The ARIA host. Mounted only while a sheet is active.
 *
 *  `role="tabpanel"` with `aria-labelledby` pointing at the active tab, exactly one native
 *  `<button type="button">` close control whose accessible name is the localized
 *  `common.actions.close` value, and the sheet title in the `map` namespace.
 */
export const SheetHost: React.FC<SheetHostProps> = ({
  activeSheet,
  panelId,
  onSheetChange,
  children,
  titleDetail,
  quadrant = 'bl',
}) => {
  const { t } = useTranslation('map');
  // The body is a scroller (the Layers sheet can outgrow a phone-height slot), so it carries the
  // same measured edge cue the key has. Presentation only: it reads scroll metrics and writes one attribute.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEdgeScrollCue(bodyRef, [activeSheet]);
  if (activeSheet === null) return null;

  return (
    <div
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabIdFor(panelId, activeSheet)}
      data-sheet={activeSheet}
      data-quadrant={quadrant}
      className="sheet-host"
    >
      <h3 className="sheet-host__title">
        {t(SHEET_TITLE_KEY[activeSheet])}
        {titleDetail && <>{' '}<span className="sheet-host__title-detail">{titleDetail}</span></>}
      </h3>
      <button
        type="button"
        className="sheet-host__close"
        data-close
        data-testid="sheet-close"
        aria-label={t('actions.close', { ns: 'common' })}
        onClick={() => onSheetChange(null)}
      >
        {'\u00d7'}
      </button>
      <div className="sheet-host__body" ref={bodyRef}>{children}</div>
    </div>
  );
};

export default SheetHost;
