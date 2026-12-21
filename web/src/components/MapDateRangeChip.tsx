// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AlertsWindowMeta } from '../types/results';
import { fmtISODate, validateAndClampRange } from '../lib/format';
import { getPostTclRange, getWindowRange, getYtdRange, windowEnd } from '../lib/dateRangePresets';
import '../styles/AlertsTab.css';

export interface MapDateRangeChipProps {
  window: AlertsWindowMeta | null;
  value: { start: string; end: string } | null;
  onChange: (range: { start: string; end: string }) => void;
  /** The saved configuration the shown range came from, when it came from one: the badge names it, so a range a
   *  configuration decided never reads as the list's own default. */
  sourceName?: string | null;
  /** Restore the list default. Does not change or delete the saved configuration. */
  onUseDefault?: () => void;
  nowProvider?: () => Date;
}

const MapDateRangeChip: React.FC<MapDateRangeChipProps> = ({
  window,
  value,
  onChange,
  sourceName,
  onUseDefault,
  nowProvider,
}) => {
  const { t } = useTranslation('map');
  const [isOpen, setIsOpen] = useState(false);
  const [startDate, setStartDate] = useState<string>(value?.start ?? window?.start_date ?? '');
  const [endDate, setEndDate] = useState<string>(value?.end ?? window?.end_date ?? '');
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Inside the map's Date periods panel the editor is IN FLOW (MapView.css) and the panel body can be
  // shorter than the editor at phone width, so opening it must bring the WHOLE editor into view rather
  // than leave Apply below the panel's bottom edge. `block:'nearest'` scrolls the nearest scrollable
  // ancestor (the panel body) by the minimum needed; where the editor already fits (the Alerts tab,
  // desktop) it is a no-op.
  useEffect(() => {
    // `scrollIntoView` is absent in jsdom, so the call is guarded — the real browser is where the scroll matters.
    const popover = popoverRef.current;
    if (isOpen && typeof popover?.scrollIntoView === 'function') popover.scrollIntoView({ block: 'nearest' });
  }, [isOpen]);

  useEffect(() => {
    setStartDate(value?.start ?? window?.start_date ?? '');
    setEndDate(value?.end ?? window?.end_date ?? '');
  }, [value?.start, value?.end, window?.start_date, window?.end_date]);

  const now = nowProvider ?? (() => new Date());
  const postTcl = window ? getPostTclRange(window) : null;
  const ytd = window ? getYtdRange(window, now()) : null;
  // The calendar's maximum is the WINDOW'S END (the same end the alerts tab shows), so a day past it is
  // greyed and cannot be applied; `stamp` remains the clamp bound behind `validateAndClampRange`.
  const maxDate = windowEnd(window);
  // The caption names the range the list actually counts (resolved start/end), not the selectable bounds.
  const captionRange = window ? getWindowRange(window) : null;
  const endCaptionKey =
    window?.stamp_source === 'declared' ? 'window.dataEndCaption'
      : window?.stamp_source === 'config' ? 'window.unconfirmedEndCaption'
        : window?.stamp_source === 'custom' ? 'window.customEndCaption'
          : null;

  const applyDisabled = window
    ? !validateAndClampRange(startDate, endDate, window.floor, window.stamp)
    : !(startDate && endDate && startDate <= endDate);

  const handleApply = () => {
    if (window) {
      const clamped = validateAndClampRange(startDate, endDate, window.floor, window.stamp);
      if (!clamped) return;
      onChange({ start: clamped.start, end: clamped.end });
      setIsOpen(false);
      return;
    }

    if (startDate && endDate && startDate <= endDate) {
      onChange({ start: startDate, end: endDate });
      setIsOpen(false);
    }
  };

  return (
    <div className="window-chip-container">
      <button
        type="button"
        className="window-chip-badge"
        aria-label={t('chip.ariaLabel')}
        title={t('chip.title')}
        onClick={() => setIsOpen((open) => !open)}
      >
        {value
          ? `${sourceName ? t('chip.alertDatesFromConfig', { name: sourceName }) : t('chip.alertDates')} ${fmtISODate(value.start)} → ${fmtISODate(value.end)}`
          : t('chip.alertDatesAny')}
      </button>

      {sourceName && onUseDefault && (
        <button
          type="button"
          className="window-chip-use-default"
          onClick={onUseDefault}
          // Its own accessible name: the loss-years control says the same visible words, so an unqualified
          // "Use list default" would name two different buttons.
          aria-label={t('chip.useListDefaultAlertsAria')}
          title={t('chip.useListDefaultTitle')}
        >
          {t('chip.useListDefault')}
        </button>
      )}

      {isOpen && (
        <div className="window-picker-popover" ref={popoverRef}>
          {window && endCaptionKey && captionRange && (
            <div className="info-bubble">
              <p>
                {t(endCaptionKey, {
                  ns: 'alerts',
                  floor: fmtISODate(captionRange.start),
                  stamp: fmtISODate(captionRange.end),
                })}
              </p>
            </div>
          )}
          {window && (
            <div className="preset-row">
              <button
                type="button"
                className="preset-chip"
                onClick={() => {
                  if (!postTcl) return;
                  onChange({ start: postTcl.start, end: postTcl.end });
                  setIsOpen(false);
                }}
                disabled={!postTcl}
              >
                {t('dateRange.postTcl', { ns: 'common' })}
              </button>
              <button
                type="button"
                className="preset-chip"
                onClick={() => {
                  if (!ytd) return;
                  onChange({ start: ytd.start, end: ytd.end });
                  setIsOpen(false);
                }}
                disabled={!ytd}
              >
                {t('dateRange.yearToDate', { ns: 'common' })}
              </button>
            </div>
          )}

          <div className="window-picker-form">
            <div className="form-row">
              <label>
                {t('chip.startDate')}
                <input
                  type="date"
                  className="date-input"
                  value={startDate}
                  min={window?.floor ?? undefined}
                  max={endDate || maxDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </label>
              <label>
                {t('chip.endDate')}
                <input
                  type="date"
                  className="date-input"
                  value={endDate}
                  min={window?.floor ?? undefined}
                  max={maxDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </label>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={applyDisabled}
                onClick={handleApply}
              >
                {t('actions.applyRange', { ns: 'common' })}
              </button>
            </div>
          </div>

          <button
            type="button"
            className="btn-close-popover"
            onClick={() => setIsOpen(false)}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
};

export default MapDateRangeChip;
