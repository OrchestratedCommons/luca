// SPDX-License-Identifier: Apache-2.0
//
// The analysis-layers toggle as a STANDALONE two-state CHIP on the map (one tap, no sheet).
// It is a plain `<button type="button" aria-pressed={...}>` rendered as a SIBLING inside
// the BL chip zone, LEADING (first child, before the zone's tabs). It is deliberately NOT
// a `role="tab"` and NOT in MAP_CHIP_ORDER: it owns no tabpanel, and `aria-pressed` is not
// valid on `role="tab"`. It carries no other function: it does not open a sheet and mounts
// no panel; it toggles exactly one boolean.
//
// State contract: it drives the SAME `zarrOn` boolean the in-sheet AnalysisLayersToggle
// drives. It owns no state; the mount supplies `checked` / `onChange` exactly like the
// sheet control. The visible label reuses the existing `key.zarrMaster.label` key.

import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChipIcon } from './mapChips/chipIcons';
import { useChipHint } from './mapChips/useChipHint';

interface AnalysisLayersToggleChipProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

const AnalysisLayersToggleChip: React.FC<AnalysisLayersToggleChipProps> = ({ checked, onChange }) => {
  const { t } = useTranslation('map');
  const label = t('key.zarrMaster.label');
  // The same haloed hint rule as the chips beside it (`useChipHint`): open on hover/focus only when
  // the label is hidden, closed on leave/blur. It replaces the native `title` box, which the browser
  // drew itself and clipped against the map's edge.
  const { textRef, hintHandlers, hintNode } = useChipHint(label);
  return (
    <>
      <button
        type="button"
        className="zarr-master-chip"
        aria-pressed={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        onPointerEnter={hintHandlers.onPointerEnter}
        onPointerLeave={hintHandlers.onPointerLeave}
        onPointerDown={hintHandlers.onPointerDown}
        onFocus={hintHandlers.onFocus}
        onBlur={hintHandlers.onBlur}
      >
        <ChipIcon name="analysisLayers" />
        <span className="map-chip-text" ref={textRef}>{label}</span>
      </button>
      {hintNode}
    </>
  );
};

export default AnalysisLayersToggleChip;
