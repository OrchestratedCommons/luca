// SPDX-License-Identifier: Apache-2.0
//
// TEST FIXTURE — stands in for the owning surface. It mints `uid` (the same sanitizeId(useId()) the
// surface mints for panelId), OWNS the pointer state (activeSheet), the roving-tabindex memory
// (focusedSheet) and the per-surface tabRefs map, and mounts the components into FOUR SIBLING zone
// containers standing in for TL / TR / BL / BR — reproducing the structural condition the tablist
// design must survive (the tablist is an ancestor of none of the tabs). It is not mounted in any
// production surface.
//
// `dataSurface` is the fixture's own stable label so a test can scope DOM queries and assert mount
// order. `remountSignal`, when changed, forces the zone containers (and therefore the chips) to
// remount while the surface — and its focusedSheet/uid/tabRefs — persist.

import { useId, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import MapChipTablistOwner from './MapChipTablistOwner';
import MapChipTab from './MapChipTab';
import type { SheetId } from './types';

export const ZONES: Record<'tl' | 'tr' | 'bl' | 'br', SheetId[]> = {
  // Placement exactly as CHIP_ZONES declares it: the fixture is the second hand-written population of
  // one set, and the foldPolicy test holds the two equal, so a fixture that did not follow would be a
  // NAMED failure rather than a silent divergence.
  // BL is empty and the other three zones carry the whole set. The BL zone's members are SLOTS (the
  // analysis-layers toggle, the resolution chip, the zoom chip), not `SheetId`s, so they are not this
  // fixture's population to carry.
  tl: ['layers', 'time', 'datasets', 'clear'],
  tr: ['basemap'],
  br: ['style', 'config'],
  bl: [],
};

export const ZONE_KEYS = ['tl', 'tr', 'bl', 'br'] as const;

export function sanitizeUid(value: string): string {
  return value.replace(/:/g, '-');
}

export interface ChipSurfaceHarnessProps {
  /** The fixture's own stable label, used for DOM scoping (data-surface). */
  dataSurface: string;
  /** Test-supplied initial selection (activeSheet arrives as a prop). */
  initialActiveSheet?: SheetId | null;
  /** Change to force the zone containers (chips) to remount without the surface unmounting. */
  remountSignal?: number;
  /** Override the tablist's aria-owns string (negative control / stranding). */
  ariaOwnsOverride?: string | null;
}

/**
 * A per-surface harness reproducing the owning surface's ROLE: mint uid, own the
 * pointer state, own focusedSheet and the tabRefs map, render the tablist owner
 * and the zone containers with their tabs. All shared operands flow owner -> down;
 * nothing flows upward except through the passed-down callbacks.
 */
export function ChipSurfaceHarness({
  dataSurface,
  initialActiveSheet = null,
  remountSignal = 0,
  ariaOwnsOverride,
}: ChipSurfaceHarnessProps) {
  const [activeSheet, setActiveSheet] = useState<SheetId | null>(initialActiveSheet);
  const [focusedSheet, setFocusedSheet] = useState<SheetId | undefined>(undefined);
  const uid = sanitizeUid(useId());
  const tabRefs = useRef<Record<SheetId, HTMLButtonElement | null>>({
    config: null,
    datasets: null,
    style: null,
    basemap: null,
    time: null,
    layers: null,
    clear: null,

  });

  const shared = {
    uid,
    activeSheet,
    focusedSheet,
    tabRefs: tabRefs as MutableRefObject<Record<SheetId, HTMLButtonElement | null>>,
    onSheetChange: (next: SheetId | null) => setActiveSheet(next),
    onFocusedSheetChange: (next: SheetId) => setFocusedSheet(next),
  };

  return (
    <div data-surface={dataSurface}>
      <MapChipTablistOwner uid={uid} ariaOwnsOverride={ariaOwnsOverride} />
      {ZONE_KEYS.map((zone) => (
        <div key={`${zone}-${remountSignal}`} data-zone={zone}>
          {ZONES[zone].map((sheet) => (
            <MapChipTab key={sheet} sheet={sheet} {...shared} />
          ))}
        </div>
      ))}
    </div>
  );
}
