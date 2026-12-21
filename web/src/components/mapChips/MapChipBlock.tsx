// SPDX-License-Identifier: Apache-2.0
//
// The map chip block, one component for every map surface: the tablist owner, the per-zone chip
// containers, the leading one-tap chip and live-zoom slots in the bottom-left zone, and the sheet host.
// A surface declares WHICH chips it can fill (`sheets`); a chip with nothing to host is not rendered,
// never an empty sheet. The ring, the entry tab and aria-owns follow the same subset, so a hidden
// chip can neither strand focus nor leave aria-owns naming an element that does not exist.

import React, { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import MapChipTab from './MapChipTab';
import MapChipTablistOwner from './MapChipTablistOwner';
import { MAP_CHIP_ORDER, inCanonicalOrder } from './mapChipOrder';
import { SheetHost } from '../sheetHost';
import type { SheetId } from './types';
import type { MapChipBlockState } from './useMapChipBlock';

export type ChipZone = 'tl' | 'tr' | 'br' | 'bl';
// BR stays a KEY with possibly-empty membership: the zone names are fixed vocabulary. An empty zone is
// not rendered, because an empty flex box is invisible but still a box in the lane it no longer
// occupies. BL always renders: it carries the leading chip, the live-zoom slot and the stack measurement.
export const CHIP_ZONE_KEYS: readonly ChipZone[] = ['tl', 'tr', 'br', 'bl'];

export interface MapChipBlockProps {
  /** The surface's state, from useMapChipBlock(). */
  block: MapChipBlockState;
  /** Zone membership (placement); order within a zone is MAP_CHIP_ORDER. */
  zones: Readonly<Record<ChipZone, readonly SheetId[]>>;
  /** The chips this surface can fill. Default: every chip. */
  sheets?: readonly SheetId[];
  /** Rendered first in the BL zone (the one-tap analysis-layers chip). */
  leading?: ReactNode;
  /** Rendered after `leading` in the BL zone (the live-zoom chip and its panel). */
  liveZoom?: ReactNode;
  /** Non-chip content, by zone. `zones` can only carry `SheetId`s, so anything that is not a chip
   *  (e.g. a subject strip) cannot be expressed through it. `leading` and `liveZoom` are the same idea
   *  hard-coded to BL; this is their general form. Both mechanisms currently coexist; `leading` and
   *  `liveZoom` should be refactored onto `slots` so there is one. */
  slots?: Partial<Record<ChipZone, ReactNode>>;
  /** The body of the open sheet. Called only for a sheet in `sheets`. */
  renderSheet: (sheet: SheetId) => ReactNode;
  /** Where the sheet host renders. Omitted: in place, over the map (the dialogs). A node: portalled
   *  there — the drawer's 320px map passes a slot BELOW its box, because a sheet over a map that small
   *  hides the map its toggles are compared against. `null`: that slot has not mounted yet, so no
   *  sheet renders until it does. */
  sheetContainer?: Element | null;
  /** Per-chip detail (the Basemap & comparison chip's imagery date), shown on the chip and beside its sheet title. */
  chipDetail?: Partial<Record<SheetId, string>>;
  /** Per-chip GLYPH-MODE mark (the Datasets chip's "Latest data" readout). The generic
   *  `.map-chip-value` idiom, so a signal stated in the accessible name is also VISIBLE where the chip
   *  text is clipped. Only chips that pass a value render it; every other chip is unchanged. */
  chipMark?: Partial<Record<SheetId, string>>;
}

const MapChipBlock: React.FC<MapChipBlockProps> = ({ block, zones, sheets = MAP_CHIP_ORDER, leading, liveZoom, slots, renderSheet, sheetContainer, chipDetail, chipMark }) => {
  const { chipUid, tabRefs, activeSheet, focusedSheet, setFocusedSheet, handleSheetChange, panelId, setBlZoneNode } = block;
  const offered = (sheet: SheetId) => sheets.includes(sheet);
  // A pointer at a sheet this surface does not offer has no host here.
  const shown = activeSheet !== null && offered(activeSheet) ? activeSheet : null;
  // The panel opens in its chip's quadrant. The quadrant is derived from the SAME `zones` membership that
  // placed the chip, so a chip moved between zones moves its panel with it and the two can never
  // disagree. A sheet in no zone (never rendered) falls back to the bottom-left slot.
  const shownQuadrant: ChipZone = shown !== null
    ? CHIP_ZONE_KEYS.find((zone) => zones[zone].includes(shown)) ?? 'bl'
    : 'bl';
  // A pointer at a chip the surface stopped offering is CLOSED, not only hidden. Hidden, it would keep
  // focus return aimed at an unmounted tab, keep the window Escape listener live, and reopen the sheet
  // by itself when the chip came back. `shown` still hides it for the one render before this effect closes it.
  useEffect(() => {
    if (activeSheet !== null && !sheets.includes(activeSheet)) handleSheetChange(null);
  }, [activeSheet, sheets, handleSheetChange]);
  const sheetHost = (
    <SheetHost activeSheet={shown} panelId={panelId} onSheetChange={handleSheetChange} titleDetail={shown !== null ? chipDetail?.[shown] : undefined} quadrant={shownQuadrant}>
      {shown !== null && renderSheet(shown)}
    </SheetHost>
  );
  return (
    <>
      <MapChipTablistOwner uid={chipUid} sheets={sheets} />
      {CHIP_ZONE_KEYS
        .map((zone) => ({ zone, members: inCanonicalOrder(zones[zone].filter(offered)) }))
        // A zone that holds a slot is not empty. This filter drops a zone with no chip members (BL
        // excepted), so without the `slots?.[zone] != null` limb a top-left strip would vanish WITH ITS
        // ZONE on any surface that does not offer the `config` chip.
        .filter(({ zone, members }) => zone === 'bl' || members.length > 0 || slots?.[zone] != null)
        .map(({ zone, members }) => (
          <div
            key={zone}
            className={`map-chip-zone map-chip-zone--${zone}`}
            ref={zone === 'bl' ? setBlZoneNode : undefined}
            // BL-zone bundle marker on the chip-zone container.
            {...(zone === 'bl' ? { 'data-zone4-f1': 'bl-zone' } : {})}
          >
            {zone === 'bl' && leading}
            {zone === 'bl' && liveZoom}
            {/* Non-chip zone content renders BEFORE the chips, the same position `leading` holds in BL. */}
            {slots?.[zone]}
            {members.map((sheet) => (
              <MapChipTab
                key={sheet}
                sheet={sheet}
                sheets={sheets}
                uid={chipUid}
                tabRefs={tabRefs}
                activeSheet={activeSheet}
                focusedSheet={focusedSheet}
                onSheetChange={handleSheetChange}
                onFocusedSheetChange={setFocusedSheet}
                detail={chipDetail?.[sheet]}
                mark={chipMark?.[sheet]}
              />
            ))}
          </div>
        ))}
      {sheetContainer === undefined
        ? sheetHost
        : sheetContainer !== null && createPortal(sheetHost, sheetContainer)}
    </>
  );
};

export default MapChipBlock;
