// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';
import BasemapSelector from './BasemapSelector';
import type { MapLayer } from '../lib/prefs';
import type { useBasemapResolution } from './MapView.basemap';

interface BasemapSheetBodyProps {
  options: ReturnType<typeof useBasemapResolution>['availableBasemapOptions'];
  activeLayer: MapLayer;
  onSelect: (next: MapLayer) => void;
  compareActive: boolean;
  hasPeriod: boolean;
  onToggleCompare: () => void;
  /** Commits the pending pair of Time A and Time B; the divider opens on it. */
  onApply: () => void;
  canApply: boolean;
  /** An applied pair exists, so the divider is open. */
  applied: boolean;
  pickerA: React.ReactNode;
  pickerB: React.ReactNode;
}

/** The Basemap & comparison sheet: the provider list, and the imagery date (or dates A and B) beside it. */
export const BasemapSheetBody: React.FC<BasemapSheetBodyProps> = ({
  options,
  activeLayer,
  onSelect,
  compareActive,
  hasPeriod,
  onToggleCompare,
  onApply,
  canApply,
  applied,
  pickerA,
  pickerB,
}) => {
  const { t } = useTranslation('map');
  return (
    <div className="basemap-sheet">
      <BasemapSelector expanded options={options} activeLayer={activeLayer} onSelect={onSelect} />
      {compareActive ? (
        // Two dates, A and B, for swipe comparison. No range control anywhere.
        <div className="basemap-compare">
          <div className="basemap-compare-slot" role="group" aria-label={t('compare.timeA')}>
            <span className="basemap-compare-label">{t('compare.timeA')}</span>
            {pickerA}
          </div>
          <div className="basemap-compare-slot" role="group" aria-label={t('compare.timeB')}>
            <span className="basemap-compare-label">{t('compare.timeB')}</span>
            {pickerB}
          </div>
          <button type="button" className="basemap-compare-apply" disabled={!canApply} onClick={onApply}>
            {t('compare.apply')}
          </button>
        </div>
      ) : (
        pickerA
      )}
      <div className="basemap-compare-actions">
        <button
          type="button"
          className="basemap-compare-toggle"
          aria-pressed={compareActive}
          disabled={!hasPeriod}
          onClick={onToggleCompare}
        >
          {t('compare.button')}
        </button>
        <p className="basemap-compare-note">
          {!hasPeriod ? t('compare.unavailable') : compareActive && !applied ? t('compare.applyHint') : t('compare.available')}
        </p>
      </div>
    </div>
  );
};
