// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { useTranslation } from 'react-i18next';

// The input floor has ONE home (temporalGranularity.ts), also consumed in basemaps.ts: two declarations
// of one number can drift from the server's `cdse_min_date`, and that fails in the direction nobody tests.
import { DAY_PROVIDER_MIN_DATE, type TemporalGranularity } from '../lib/temporalGranularity';
import {
  clampYearToBounds,
  clampYmToRange,
  compareYm,
  indexToYm,
  normalizeTemporalBounds,
  parseYearEntry,
  parseYmEntry,
  type TemporalRange,
  ymOf,
  ymSpan,
  ymIndex,
  ymToDot,
} from '../lib/basemaps';

export interface TemporalBasemapPickerProps {
  temporal: boolean;
  range: TemporalRange | null;
  value: string | null;
  onChange: (value: string) => void;
  granularity?: TemporalGranularity;
  /** Server-declared input floor. Defaults to the constant only if absent. */
  minDate?: string;
  temporalValues?: string[] | null;
  nowProvider?: () => Date;
  floorYm?: string;
  idPrefix?: string;
}

type EntryVerdict = 'OK' | 'FORMAT' | 'RANGE';
type EntryError = Exclude<EntryVerdict, 'OK'>;

function validateEntry(
  text: string,
  granularity: 'month' | 'year',
  bounds: TemporalRange,
  temporalValues: string[] | null,
): EntryVerdict {
  if (granularity === 'year') {
    const year = parseYearEntry(text);
    if (year === null) return 'FORMAT';
    if (!temporalValues || !temporalValues.includes(year)) return 'RANGE';
    return 'OK';
  }

  const ym = parseYmEntry(text);
  if (ym === null) return 'FORMAT';
  if (compareYm(ym, bounds.min) < 0) return 'RANGE';
  if (compareYm(ym, bounds.max) > 0) return 'RANGE';
  return 'OK';
}

const TemporalBasemapPicker: React.FC<TemporalBasemapPickerProps> = ({
  temporal,
  range,
  value,
  onChange,
  granularity = 'month',
  temporalValues = null,
  nowProvider,
  floorYm,
  minDate,
  idPrefix = 'temporal-basemap',
}) => {
  const { t } = useTranslation('map');
  const now = nowProvider ?? (() => new Date());
  const bounds = normalizeTemporalBounds(range, floorYm ?? '2016-01', now());
  const yearValues = Array.isArray(temporalValues) ? temporalValues : null;
  const safeValue = granularity === 'year'
    ? clampYearToBounds(value, yearValues)
    : clampYmToRange(value, bounds);

  const [entryDraft, setEntryDraft] = React.useState<string | null>(null);
  const [entryError, setEntryError] = React.useState<EntryError | null>(null);

  if (!temporal) {
    return null;
  }

  // Day granularity must not render nothing. A provider you can select that then draws nothing is
  // worse than one you cannot select: with no date the tile URL resolves to `?dates=`, the API
  // answers 400, the layer never mounts, and the user sees an empty map with no error. So this
  // renders one minimal date input as the default, so the choice on the menu is a choice that works.
  // It is deliberately not a richer day-selection surface.
  if (granularity === 'day') {
    return (
      <div className="temporal-picker temporal-picker--day">
        {/* AS OF, not ON. The request is a closed window ENDING on this date, because a single
            day has an acquisition over a given tile only occasionally — six ordinary 2025 dates
            all returned the same empty tile, while every range returned real imagery. Labelling
            this "on" would be a quiet mislabelling of what the control actually does. */}
        <label className="temporal-picker-label" htmlFor={`${idPrefix}-asof`}>
          {t('picker.asOfLabel', 'Imagery as of')}
        </label>
        <input
          id={`${idPrefix}-asof`}
          type="date"
          className="temporal-picker-day-input"
          aria-describedby={`${idPrefix}-asof-hint`}
          value={value ?? ''}
          max={new Date().toISOString().slice(0, 10)}
          min={minDate ?? DAY_PROVIDER_MIN_DATE}
          onChange={(e) => onChange(e.target.value)}
        />
        {/* Day dot form (YYYY.MM.DD) as for the other inputs. A native date input's own display is
            browser-locale and cannot carry a placeholder, so the guide is a hint beside it
            (aria-describedby), which keeps the input's accessible name the "Imagery as of" label
            alone. */}
        <span id={`${idPrefix}-asof-hint`} className="temporal-picker-day-hint">
          {t('picker.dayHint', 'YYYY.MM.DD')}
        </span>
      </div>
    );
  }

  if (granularity === 'year' && (!yearValues || yearValues.length === 0)) {
    return null;
  }

  const i18nScope = granularity === 'year' ? 'pickerYear' : 'picker';
  const selectionState = safeValue == null ? 'absent' : 'selected';
  const sliderPosition = granularity === 'year'
    ? (safeValue == null
      ? yearValues!.length - 1
      : yearValues!.indexOf(safeValue))
    : (safeValue == null
      ? ymSpan(bounds)
      : ymIndex(safeValue) - ymIndex(bounds.min));
  const sliderMax = granularity === 'year' ? yearValues!.length - 1 : ymSpan(bounds);
  const sliderValueText = safeValue == null ? t(`${i18nScope}.unsetValueText`) : ymToDot(safeValue);

  const onSliderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const i = Number(event.target.value);
    if (granularity === 'year') {
      const next = yearValues?.[i];
      if (next) {
        onChange(next);
      }
    } else {
      onChange(indexToYm(i, bounds));
    }
    setEntryDraft(null);
    setEntryError(null);
  };

  const onEntryInput = (text: string) => {
    setEntryDraft(text);
    if (entryError !== null && validateEntry(text, granularity, bounds, yearValues) === 'OK') {
      setEntryError(null);
    }
  };

  const commitEntry = () => {
    if (entryDraft === null) return;
    const verdict = validateEntry(entryDraft, granularity, bounds, yearValues);
    if (verdict !== 'OK') {
      setEntryError(verdict);
      return;
    }

    const parsed = granularity === 'year' ? parseYearEntry(entryDraft) : parseYmEntry(entryDraft);
    if (parsed === null) {
      setEntryError('FORMAT');
      return;
    }

    setEntryError(null);
    setEntryDraft(null);
    onChange(parsed);
  };

  return (
    <div
      className="temporal-basemap-picker"
      role="group"
      aria-label={t(`${i18nScope}.label`)}
      data-selection={selectionState}
    >
      <label className="temporal-basemap-picker-label" htmlFor={`${idPrefix}-slider`}>
        {t(`${i18nScope}.label`)}
      </label>
      <div className="temporal-basemap-picker-row">
        <input
          id={`${idPrefix}-slider`}
          data-testid={`${idPrefix}-slider`}
          className="temporal-basemap-slider"
          type="range"
          min={0}
          max={sliderMax}
          step={1}
          value={sliderPosition}
          aria-label={t(`${i18nScope}.sliderLabel`)}
          aria-valuetext={sliderValueText}
          onChange={onSliderChange}
        />

        <input
          data-testid={`${idPrefix}-entry`}
          className="temporal-basemap-entry"
          type="text"
          inputMode="numeric"
          value={entryDraft ?? (safeValue != null ? ymToDot(safeValue) : '')}
          placeholder={t(`${i18nScope}.entryPlaceholder`)}
          aria-label={t(`${i18nScope}.entryLabel`)}
          aria-describedby={entryError ? `${idPrefix}-entry-error` : undefined}
          aria-invalid={entryError ? 'true' : undefined}
          onChange={(event) => onEntryInput(event.target.value)}
          onBlur={commitEntry}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitEntry();
            }
          }}
        />
      </div>

      {entryError && (
        <div
          id={`${idPrefix}-entry-error`}
          data-testid={`${idPrefix}-entry-error`}
          className="temporal-basemap-entry-error"
          role="status"
          aria-live="polite"
        >
          {entryError === 'FORMAT'
            ? t(`${i18nScope}.entryFormatError`)
            : t(`${i18nScope}.entryRangeError`, {
              min: granularity === 'year' ? yearValues?.[0] : ymToDot(bounds.min),
              max: granularity === 'year' ? yearValues?.[yearValues.length - 1] : ymToDot(bounds.max),
            })}
        </div>
      )}

      {safeValue == null ? (
        <div
          data-testid={`${idPrefix}-prompt`}
          className="temporal-basemap-picker-help"
          role="status"
          aria-live="polite"
        >
          {t(`${i18nScope}.selectPrompt`)}
        </div>
      ) : (
        <div data-testid={`${idPrefix}-current`} className="temporal-basemap-picker-current">
          {ymToDot(safeValue)}
        </div>
      )}
    </div>
  );
};

export default TemporalBasemapPicker;
export { ymOf };
