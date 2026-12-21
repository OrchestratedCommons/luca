// SPDX-License-Identifier: Apache-2.0

import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DisclosureToggle, sanitizeId } from './DisclosureToggle';
import LossYearRangeSelector, { isContiguousRange } from './LossYearRangeSelector';
import MapDateRangeChip from './MapDateRangeChip';
import { getLossYears } from '../lib/lossConfig';
import type { AlertsWindowMeta } from '../types/results';

export interface MapTimeFilterBarProps {
  lossYears: number[];
  onLossYearsChange: (years: number[]) => void;
  /** The saved configuration whose `lossYears` this panel is showing, or null/absent while the years are the list's
   *  own set. Named, never guessed: the panel says so, and offers the way back to the list default. */
  lossYearsSourceName?: string | null;
  /** Restore the list's own loss years. Does not change or delete the saved configuration. */
  onUseListDefaultYears?: () => void;
  alertsWindow: AlertsWindowMeta | null;
  alertRange: { start: string; end: string } | null;
  onAlertRangeChange: (range: { start: string; end: string }) => void;
  /** The saved configuration whose `alertRange` this panel is showing, or null/absent while the range is the list's
   *  own default. Named, never guessed: the panel says so, and offers the way back to the list default. */
  alertRangeSourceName?: string | null;
  /** Restore the list default (the range the map opens with). Does not change or delete the saved configuration. */
  onUseListDefault?: () => void;
  /** The EF look-back layer's year range (the EF tab's map only). Given: a second labelled range control over `pool`
   *  (meta's `ef_lookback.years`). Absent: the bar renders exactly as it does for every other tab. */
  efLookback?: { years: number[]; onChange: (years: number[]) => void; pool: number[] };
}

const MapTimeFilterBar: React.FC<MapTimeFilterBarProps> = ({
  lossYears,
  onLossYearsChange,
  lossYearsSourceName,
  onUseListDefaultYears,
  alertsWindow,
  alertRange,
  onAlertRangeChange,
  alertRangeSourceName,
  onUseListDefault,
  efLookback,
}) => {
  const { t } = useTranslation('map');
  const [open, setOpen] = useState(true);
  const uid = sanitizeId(useId());
  const bodyId = `${uid}-time-filters-body`;
  // The label and the reset control exist only while a configuration's range is actually on screen: a name without a
  // range would label nothing.
  const configRangeName = alertRange && alertRangeSourceName ? alertRangeSourceName : null;
  // The loss years always ARE a set (an empty one means all years), so a name alone is enough to label them.
  const configYearsName = lossYearsSourceName ?? null;

  const pool = getLossYears();
  const lossContiguous = isContiguousRange(lossYears, pool);
  const lossSorted = [...lossYears].sort((a, b) => a - b);
  const lossChip =
    lossYears.length === 0
      ? t('filters.summaryLossAll')
      : lossContiguous
        ? t('filters.summaryLossRange', { first: lossSorted[0], last: lossSorted[lossSorted.length - 1] })
        : t('filters.summaryLossYears', { years: lossSorted.join(', ') });

  const efSorted = efLookback ? [...efLookback.years].sort((a, b) => a - b) : [];
  const efChip = efLookback
    ? efSorted.length === 0 || !isContiguousRange(efSorted, efLookback.pool)
      ? efSorted.length === 0
        ? t('filters.summaryEfAll')
        : t('filters.summaryEfYears', { years: efSorted.join(', ') })
      : t('filters.summaryEfRange', { first: efSorted[0], last: efSorted[efSorted.length - 1] })
    : null;

  return (
    <div className="map-time-filter-bar" role="group" aria-label={t('filters.title')}>
      <div className="map-time-filter-header">
        <span className="map-time-filter-title">{t('filters.title')}</span>
        <DisclosureToggle
          open={open}
          onToggle={() => setOpen((current) => !current)}
          controls={bodyId}
          labelOpen={t('filters.collapse')}
          labelClosed={t('filters.expand')}
          className="map-time-filter-toggle"
        />

        {!open && (
          <span className="map-time-filter-summary">
            <span>
              {lossChip}
              {!lossContiguous && lossYears.length > 0 && (
                <span className="loss-year-badge" title={t('filters.nonContiguous')}>{t('filters.custom')}</span>
              )}
              {configYearsName && (
                <span className="map-time-filter-config-tag">{` · ${t('filters.configTag')}`}</span>
              )}
            </span>
            {efChip != null && <span>{efChip}</span>}
            <span>
              {alertRange
                ? t('filters.summaryAlertsRange', { start: alertRange.start, end: alertRange.end })
                : t('filters.summaryAlertsAny')}
              {configRangeName && (
                <span className="map-time-filter-config-tag">{` · ${t('filters.configTag')}`}</span>
              )}
            </span>
          </span>
        )}
      </div>

      {open && (
        <div className="map-time-filter-body" id={bodyId}>
          <label className="map-time-filter-group-label">
            {configYearsName ? t('filters.lossYearsFrom', { name: configYearsName }) : t('filters.lossYears')}
          </label>
          <LossYearRangeSelector
            value={lossYears}
            onChange={onLossYearsChange}
            idPrefix="map-loss-yr"
          />
          {configYearsName && onUseListDefaultYears && (
            <button
              type="button"
              className="window-chip-use-default map-time-filter-years-default"
              onClick={onUseListDefaultYears}
              // Its own accessible name: the alerts control beside it says the same visible words, so an unqualified
              // "Use list default" would name two different buttons.
              aria-label={t('chip.useListDefaultYearsAria')}
              title={t('chip.useListDefaultYearsTitle')}
            >
              {t('chip.useListDefault')}
            </button>
          )}
          {efLookback && (
            <>
              <label className="map-time-filter-group-label">{t('filters.efLookbackYears')}</label>
              <LossYearRangeSelector
                value={efLookback.years}
                onChange={efLookback.onChange}
                idPrefix="map-ef-loss-yr"
                yearsProvider={() => efLookback.pool}
              />
              <p className="map-time-filter-hint">{t('filters.efLookbackInfo')}</p>
            </>
          )}
          <MapDateRangeChip
            window={alertsWindow}
            value={alertRange}
            onChange={onAlertRangeChange}
            sourceName={configRangeName}
            onUseDefault={onUseListDefault}
          />
        </div>
      )}
    </div>
  );
};

export default MapTimeFilterBar;
