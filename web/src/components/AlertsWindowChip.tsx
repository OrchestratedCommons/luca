// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertsWindowMeta } from '../types/results';
import { fmtISODate, validateAndClampRange } from '../lib/format';
import { getPostTclRange, getWindowRange, getYtdRange, windowEnd, type AlertsPresetKey } from '../lib/dateRangePresets';
import InfoChip from './InfoChip';
import '../styles/AlertsTab.css';

interface AlertsWindowChipProps {
  window: AlertsWindowMeta | null;
  onChange?: (start: string, end: string) => void;
  nowProvider?: () => Date;
  editionDate?: string | null;
}

const AlertsWindowChip: React.FC<AlertsWindowChipProps> = ({ window, onChange, nowProvider, editionDate }) => {
  const { t } = useTranslation('alerts');
  const [isOpen, setIsOpen] = useState(false);
  const [startDate, setStartDate] = useState(window?.start_date || '');
  const [endDate, setEndDate] = useState(window?.end_date || '');
  const [activePreset, setActivePreset] = useState<AlertsPresetKey | null>('post_tcl');

  const now = useMemo(() => (nowProvider ? nowProvider() : new Date()), [nowProvider, isOpen]);

  useEffect(() => {
    setStartDate(window?.start_date || '');
    setEndDate(window?.end_date || '');
  }, [window?.start_date, window?.end_date, window?.start_mode, window?.end_mode]);

  useEffect(() => {
    if (window?.start_mode === 'auto' && window?.end_mode === 'auto') {
      setActivePreset('post_tcl');
    }
  }, [window?.start_mode, window?.end_mode]);

  if (!window) {
    return (
      <div className="window-chip-container">
        <div className="window-chip-badge">
          {t('chip.alertsPrefix')} <InfoChip id="alerts_columns" />
        </div>
      </div>
    );
  }

  const postTcl = getPostTclRange(window);
  const ytd = getYtdRange(window, now);
  // The calendar's maximum is the window's resolved END (what the badge shows), the same value the map caps at.
  const maxDate = windowEnd(window);
  // The caption names the range the list actually counts (resolved start/end), not the selectable bounds.
  const captionRange = getWindowRange(window);
  const ytdYear = now.getFullYear();
  const endCaptionKey =
    window.stamp_source === 'declared' ? 'window.dataEndCaption'
      : window.stamp_source === 'config' ? 'window.unconfirmedEndCaption'
        : window.stamp_source === 'custom' ? 'window.customEndCaption'
          : null;

  const applyRange = (start: string, end: string) => {
    if (!onChange) return;
    onChange(start, end);
  };

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    const clamped = validateAndClampRange(startDate, endDate, window.floor, window.stamp);
    if (clamped) {
      setStartDate(clamped.start);
      setEndDate(clamped.end);
      setActivePreset(null);
      applyRange(clamped.start, clamped.end);
    }
  };

  const handlePresetClick = (key: AlertsPresetKey, range: { start: string; end: string } | null) => {
    if (!range) return;
    setStartDate(range.start);
    setEndDate(range.end);
    setActivePreset(key);
    applyRange(range.start, range.end);
  };

  const handleReset = () => {
    if (!postTcl) return;
    setStartDate(postTcl.start);
    setEndDate(postTcl.end);
    setActivePreset('post_tcl');
    applyRange(postTcl.start, postTcl.end);
  };

  return (
    <div className="window-chip-container">
      <button
        type="button"
        className="window-chip-badge"
        onClick={() => setIsOpen(!isOpen)}
      >
        {t('chip.alertsPrefix')} {fmtISODate(startDate || window.start_date)} → {fmtISODate(endDate || window.end_date)}
        {activePreset === null ? <> {t('chip.customSuffix')}</> : ''} ⓘ
      </button>

      {isOpen && (
        <div className="window-picker-popover">
          <div className="info-bubble">
            {endCaptionKey && captionRange && (
              <p>
                {t(endCaptionKey, { floor: fmtISODate(captionRange.start), stamp: fmtISODate(captionRange.end) })}
              </p>
            )}
            {editionDate && <p>{t('window.editionLine', { date: editionDate })}</p>}
            <p>
              {t('window.dateRangeControl')} <InfoChip id="alerts_date_range" />
            </p>
          </div>

          <div className="preset-row" aria-label={t('presets.ariaLabel')}>
            <button
              type="button"
              className={`preset-chip ${activePreset === 'post_tcl' ? 'active' : ''}`}
              onClick={() => handlePresetClick('post_tcl', postTcl)}
            >
              {t('dateRange.postTcl', { ns: 'common' })}
            </button>
            <button
              type="button"
              className={`preset-chip ${activePreset === 'ytd' ? 'active' : ''}`}
              onClick={() => handlePresetClick('ytd', ytd)}
              disabled={!ytd}
              title={!ytd ? t('dateRange.noDataYetFor', { ns: 'common', year: ytdYear }) : undefined}
            >
              {t('dateRange.yearToDate', { ns: 'common' })}
            </button>
          </div>

          <form onSubmit={handleApply} className="window-picker-form">
            <div className="form-row">
              <label>
                {t('chip.startDate')}
                <input
                  type="date"
                  value={startDate}
                  min={window.floor || undefined}
                  max={endDate || maxDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="date-input"
                />
              </label>
              <label>
                {t('chip.endDate')}
                <input
                  type="date"
                  value={endDate}
                  min={startDate || window.floor || undefined}
                  max={maxDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="date-input"
                />
              </label>
            </div>

            <div className="form-actions">
              <button type="button" onClick={handleReset} className="btn-secondary">
                {t('actions.resetToAuto', { ns: 'common' })}
              </button>
              <button
                type="submit"
                disabled={!startDate || !endDate || startDate > endDate}
                className="btn-primary"
              >
                {t('actions.applyRange', { ns: 'common' })}
              </button>
            </div>
          </form>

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

export default AlertsWindowChip;
