// SPDX-License-Identifier: Apache-2.0
//
// One chip. A native <button type="button"> carrying role="tab" and aria-selected, the shape
// MapRail.tsx also uses. Every operand arrives as a PROP: the tab holds no state and mutates the
// pointer ONLY through onSheetChange.
//
// Keyboard: each chip carries its OWN keydown handler, so the ring is a property of the module's own
// data (MAP_CHIP_ORDER) and never of the aria-owns relationship — an unhonoured ownership costs
// grouping semantics and costs no reachability. Focus movement resolves targets from MAP_CHIP_ORDER
// and focuses through `tabRefs` — NEVER through document.getElementById, which is GLOBAL and would
// cause cross-surface focus bugs when two surfaces are mounted.
//
// preventDefault is called on EXACTLY the four focus-movement keys — Left, Right, Home, End.
// Enter/Space are NOT bound here and are never cancelled, so the native <button> click fires for both
// and pointer/keyboard activation align by construction. Escape is not handled by the tab.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MutableRefObject } from 'react';
import { MAP_CHIP_ORDER } from './mapChipOrder';
import { chipTabId } from './chipTabId';
import { ChipIcon } from './chipIcons';
import { chipTextHidden, useChipHint } from './useChipHint';
import type { SheetId } from './types';

// The chip hint rule lives in ONE place (`useChipHint`), shared with the lower-left chips and the
// Cell detail warning triangle. Re-exported here because this module is where the rule was first
// written and where its tests and importers name it.
export { chipTextHidden };

export interface MapChipTabProps {
  /** The sheet this tab opens. */
  sheet: SheetId;
  /** The surface-instance scope — the SAME sanitizeId(useId()) the owner mints. */
  uid: string;
  /** Per-surface ref map the owner holds and passes down — how focus moves. */
  tabRefs: MutableRefObject<Record<SheetId, HTMLButtonElement | null>>;
  /** Which tab is selected, owned by the surface. */
  activeSheet: SheetId | null;
  /** Last-focused tab, owned by the surface — the roving-tabindex memory. */
  focusedSheet: SheetId | undefined;
  /** The ONLY way a tab mutates the pointer. */
  onSheetChange: (next: SheetId | null) => void;
  /** How a chip records focus — set by each chip's own onFocus, never by the key handler. */
  onFocusedSheetChange: (next: SheetId) => void;
  /** The chips the surface renders. The ring and the entry tab run over these only, in MAP_CHIP_ORDER, so
   *  an arrow key never targets a chip that is not there (focus would stay put and the ring would dead-end). Default: all. */
  sheets?: readonly SheetId[];
  /** A value the chip names beside its own name: the Basemap & comparison chip's imagery date. It is
   *  part of the accessible name, so glyph-only mode still speaks it. */
  detail?: string;
  /** A SHORT readout that survives glyph mode, rendered through the existing `.map-chip-value` idiom
   *  (`ZoomLevelIndicator`/`CellDetailChip` also use it: hidden in text mode, shown under
   *  `[data-chip-mode="glyph"]` from `data-value`). The Datasets chip passes "Latest data" so its signal
   *  is still VISIBLE at phone width, where `.map-chip-text` is clipped to a sliver. `aria-hidden`: the
   *  accessible name (`detail`) already carries it, so exposing it twice would let the two drift. */
  mark?: string;
}

const MapChipTab: React.FC<MapChipTabProps> = ({
  sheet,
  uid,
  tabRefs,
  activeSheet,
  focusedSheet,
  onSheetChange,
  onFocusedSheetChange,
  sheets,
  detail,
  mark,
}) => {
  const { t } = useTranslation('map');
  const selected = activeSheet === sheet;

  // The ENTRY TAB (the one tab holding tabindex="0"): last-focused, else selected, else the first tab
  // in MAP_CHIP_ORDER. At all times exactly one tab holds 0 and the others hold -1.
  const ring: readonly SheetId[] = sheets ? MAP_CHIP_ORDER.filter((s) => sheets.includes(s)) : MAP_CHIP_ORDER;
  const entry: SheetId = [focusedSheet, activeSheet].find((s): s is SheetId => s != null && ring.includes(s)) ?? ring[0];
  const tabIndex = entry === sheet ? 0 : -1;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const i = ring.indexOf(sheet);
    let target: SheetId | null = null;
    switch (e.key) {
      case 'ArrowLeft':
        target = ring[(i - 1 + ring.length) % ring.length];
        break;
      case 'ArrowRight':
        target = ring[(i + 1) % ring.length];
        break;
      case 'Home':
        target = ring[0];
        break;
      case 'End':
        target = ring[ring.length - 1];
        break;
      default:
        // Not a focus-movement key. Enter/Space, Up/Down and Escape are left entirely alone —
        // cancelling them would bind behaviour this tab does not own.
        return;
    }
    e.preventDefault();
    tabRefs.current[target]?.focus();
  };

  const handleFocus = () => {
    // The single definition of focusedSheet. The focus event sees every path (Tab, Shift+Tab,
    // pointer, script, AT), so one writer covers all of them.
    onFocusedSheetChange(sheet);
  };

  const handleClick = () => {
    // The toggle rule: next = null when re-activating the active tab, otherwise next = this tab's
    // SheetId.
    onSheetChange(selected ? null : sheet);
  };

  const name = t(`chips.${sheet}`);
  const label = detail ? t('chips.withDetail', { name, detail }) : name;

  // The chip's hint. It used to be the native `title` attribute, which the browser draws itself:
  // beside the right edge of the map its text was squeezed into a one-character column and it was
  // clipped by the map's box. The shared floating hint keeps the same trigger (hover and focus) and
  // the same text, but places itself against the VIEWPORT at a readable minimum width.
  const { textRef, hintHandlers, hintNode } = useChipHint(label);

  return (
    <>
    <button
      type="button"
      ref={(el) => { tabRefs.current[sheet] = el; }}
      id={chipTabId(uid, sheet)}
      role="tab"
      aria-selected={selected}
      aria-label={label}
      tabIndex={tabIndex}
      onKeyDown={handleKeyDown}
      onFocus={(e) => { handleFocus(); hintHandlers.onFocus(e); }}
      onBlur={hintHandlers.onBlur}
      onPointerEnter={hintHandlers.onPointerEnter}
      onPointerLeave={hintHandlers.onPointerLeave}
      onPointerDown={hintHandlers.onPointerDown}
      onClick={handleClick}
    >
      {/* Glyph plus text; where the chips do not fit, the surface's chip mode hides the text span
          visually and the aria-label above still names the chip. */}
      <ChipIcon name={sheet} />
      <span className="map-chip-text" ref={textRef}>{label}</span>
      {mark != null && mark !== '' && (
        <span className="map-chip-value" data-value={mark} aria-hidden="true" />
      )}
    </button>
    {hintNode}
    </>
  );
};

export default MapChipTab;
