// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLossYears } from '../lib/lossConfig';

/** Inclusive [start..end] year array (ascending), as a subset of `pool` (never fabricates absent years). */
export function yearsInRange(start: number, end: number, pool: number[]): number[] {
  if (pool.length === 0) return [];
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  return pool.filter((y) => y >= lo && y <= hi); // i18n-ignore
}

/** True iff `value` equals `pool` filtered to [min..max] (i.e. a contiguous band). */
export function isContiguousRange(value: number[], pool: number[]): boolean {
  if (value.length === 0) return true;
  const lo = Math.min(...value);
  const hi = Math.max(...value);
  const expected = pool.filter((y) => y >= lo && y <= hi); // i18n-ignore
  return expected.length === value.length && expected.every((y) => value.includes(y));
}

export interface LossYearRangeSelectorProps {
  value: number[];
  onChange: (years: number[]) => void;
  idPrefix?: string;
  yearsProvider?: () => number[];
}

/**
 * Toggle a single year in the arbitrary-set editor: the new value is the pool-filtered
 * set with `year` flipped, sorted ascending. It never fabricates a year outside the pool.
 */
function toggleYearInSet(year: number, current: number[], pool: number[]): number[] {
  const has = current.includes(year);
  const next = has ? current.filter((y) => y !== year) : [...current, year];
  return pool.filter((y) => next.includes(y)).sort((a, b) => a - b);
}

const LossYearRangeSelector: React.FC<LossYearRangeSelectorProps> = ({
  value,
  onChange,
  idPrefix = 'loss-yr',
  yearsProvider,
}) => {
  const { t } = useTranslation('map');
  const pool = [...(yearsProvider ?? getLossYears)()].sort((a, b) => a - b);
  // The arbitrary-set editor is behind an on-demand disclosure (the rare mode must not
  // tax the common one). `editorOpen` is the disclosure; once the live value IS an
  // arbitrary set, the editor stays the presentation so it can alter the set (the
  // surface must PRODUCE an arbitrary set, not merely render one).
  const [editorOpen, setEditorOpen] = useState(false);

  if (pool.length === 0) {
    return (
      <div className="loss-year-range-selector">
        <span className="loss-year-range-empty" aria-disabled="true">—</span>
      </div>
    );
  }

  const isCustom = value.length > 0 && !isContiguousRange(value, pool);
  const selStart = value.length ? Math.min(...value) : pool[0];
  const selEnd = value.length ? Math.max(...value) : pool[pool.length - 1];

  const isFull = value.length === pool.length && value.every((y, i) => y === pool[i]);

  const editingArbitrary = isCustom || editorOpen;

  if (editingArbitrary) {
    const customStart = pool.includes(selStart) ? selStart : pool[0];
    const customEnd = pool.includes(selEnd) ? selEnd : pool[pool.length - 1];
    return (
      <div className="loss-year-range-selector">
        <select
          id={`${idPrefix}-start`}
          aria-label={t('filters.lossStartYear')}
          value={customStart}
          disabled
          aria-hidden="true"
          tabIndex={-1}
        >
          {pool.map((year) => (
            <option key={year} value={year}>{year}</option>
          ))}
        </select>
        <span>–</span>
        <select
          id={`${idPrefix}-end`}
          aria-label={t('filters.lossEndYear')}
          value={customEnd}
          disabled
          aria-hidden="true"
          tabIndex={-1}
        >
          {pool.map((year) => (
            <option key={year} value={year}>{year}</option>
          ))}
        </select>
        {/* The arbitrary-set EDITOR: checkboxes drawn from the available-year pool ONLY,
            so the user can construct an exact set here, not merely view one that
            arrived from a loaded template. */}
        <div
          className="loss-year-custom-editor"
          role="group"
          aria-label={t('filters.customYearsAria')}
        >
          {pool.map((year) => (
            <label key={year} className="loss-year-custom-option">
              <input
                type="checkbox"
                checked={value.includes(year)}
                onChange={() => onChange(toggleYearInSet(year, value, pool))}
              />
              <span>{year}</span>
            </label>
          ))}
        </div>
        <span className="loss-year-range-custom" role="note">
          {t('filters.nonContiguousCustom')}
        </span>
        <button
          type="button"
          className="loss-year-edit-as-range"
          onClick={() => onChange(yearsInRange(Math.min(...value), Math.max(...value), pool))}
        >
          {t('filters.editAsRange')}
        </button>
        {!isCustom && (
          <button
            type="button"
            className="loss-year-range-preset"
            onClick={() => setEditorOpen(false)}
          >
            {t('filters.customYearsClose')}
          </button>
        )}
      </div>
    );
  }

  const endOptions = pool.filter((year) => year >= selStart);

  return (
    <div className="loss-year-range-selector">
      <select
        id={`${idPrefix}-start`}
        aria-label={t('filters.lossStartYear')}
        value={selStart}
        onChange={(event) => {
          const nextStart = Number(event.target.value);
          onChange(yearsInRange(nextStart, Math.max(nextStart, selEnd), pool));
        }}
      >
        {pool.map((year) => (
          <option key={year} value={year}>{year}</option>
        ))}
      </select>
      <span>–</span>
      <select
        id={`${idPrefix}-end`}
        aria-label={t('filters.lossEndYear')}
        value={selEnd}
        onChange={(event) => {
          const nextEnd = Number(event.target.value);
          onChange(yearsInRange(selStart, nextEnd, pool));
        }}
      >
        {endOptions.map((year) => (
          <option key={year} value={year}>{year}</option>
        ))}
      </select>
      <button
        type="button"
        className={`loss-year-range-preset${isFull ? ' active' : ''}`}
        onClick={() => onChange([...pool])}
      >
        {t('filters.fullRange')}
      </button>
      {/* The on-demand disclosure: the arbitrary-set editor is one tap away but NOT
          front-of-panel, so the common range/full-range path is not taxed by the rare mode. */}
      <button
        type="button"
        className="loss-year-range-preset"
        onClick={() => setEditorOpen(true)}
      >
        {t('filters.customYears')}
      </button>
    </div>
  );
};

export default LossYearRangeSelector;
