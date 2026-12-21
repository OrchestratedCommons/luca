// SPDX-License-Identifier: Apache-2.0

// Sizing building blocks for the new-list form: the sizing constants, the numeric entry contract
// and the controls shared by every sizing surface.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SizeReadback, SizingSpec } from '../types/results';
import { fixed } from '../lib/format';

export const EMPTY_SIZING: SizingSpec = {
  size_source: 'none',
  size_value: '',
  size_column: '',
  size_unit: '',
  buffer_enabled: false,
  buffer_value: '',
  buffer_unit: '',
};

// Choosing one size kind clears the other. The unit is never inferred from a column name or a
// value's magnitude (a bare 0.002 km read as metres is 2 mm).
//
// The frontend does not own the unit domain: it arrives from `/api/meta` (`useUnits()`), whose
// single owner is `IngestConfig.aoi_units`. `SizeKind` is which slice of that published map applies.
export type SizeKind = 'area' | 'radius';

// Numeric entry granularity keyed by UNIT (not by field). Radius in km remains fractional
// to 0.001 km (= 1 m); buffer in m is integer metres. Units absent from the table keep the
// loose `> 0` gate (hectares).
const UNIT_MIN: Record<string, string> = { km: '0.001', m: '1' };
const UNIT_STEP: Record<string, string> = { km: '0.001', m: '1' };
export const minFor = (unit: string): string => UNIT_MIN[unit] ?? '0';
export const stepFor = (unit: string): string => UNIT_STEP[unit] ?? 'any';

export const nextSizingPatchForKind = (
  _sizing: Pick<SizingSpec, 'size_source' | 'size_value' | 'size_column'>,
  nextUnits: string[],
): Pick<SizingSpec, 'size_value' | 'size_column' | 'size_unit'> => ({
  size_value: '',
  size_column: '',
  size_unit: nextUnits.length === 1 ? nextUnits[0] : '',
});

export const shouldConsumeSuggestionMarker = (nextUnits: string[]): boolean => nextUnits.length > 0;

/**
 * Why a value is not acceptable, or null when it is (an empty field is "not yet entered",
 * not invalid). Checked before submit and shown inline: the backend's `value <= 0` refusal
 * stays authoritative, but the user should not need a 422 round-trip to learn that 0 is not a size.
 */
export const valueProblem = (raw: string, unit: string): 'positive' | 'minimum' | null => {
  if (raw.trim() === '') return null;
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n) || n <= 0) return 'positive';
  return n < Number.parseFloat(minFor(unit)) ? 'minimum' : null;
};

/**
 * Wherever a unit is rendered for a kind that has exactly ONE valid unit, it is a static label:
 * a determined fact about the field, not a choice. A select the user must operate to pick the
 * only possible answer protects nothing; it only adds a state in which a value sits next to no
 * unit at all.
 *
 * If a published list ever holds more than one member the control falls back to a select with
 * no pre-selected option. Both arms are driven by the API list, so a surface added later
 * inherits the property instead of re-hardcoding it.
 */
export const UnitControl: React.FC<{
  units: string[];
  value: string;
  testId: string;
  ariaLabel: string;
  onChange: (unit: string) => void;
}> = ({ units, value, testId, ariaLabel, onChange }) => {
  const { t } = useTranslation('lists');
  if (units.length === 0) return null;
  if (units.length === 1) {
    return (
      <span className="new-list-size-unit" data-testid={testId} data-unit={units[0]}>
        {t(`upload.size.unit.${units[0]}`)}
      </span>
    );
  }
  return (
    <select
      data-testid={testId}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t('upload.size.unitPlaceholder')}</option>
      {units.map((unit) => (
        <option key={unit} value={unit}>{t(`upload.size.unit.${unit}`)}</option>
      ))}
    </select>
  );
};

/**
 * The Area/Radius kind selector, shared by every sizing surface so the Area-or-Radius question
 * is asked one way everywhere.
 *
 * No kind is pre-selected. With one unit per kind, the kind is the only thing left for the user
 * to declare, so it is what gates entry.
 */
export const SizeKindFields: React.FC<{
  value: SizeKind | null;
  disabled: boolean;
  name: string;
  testIdPrefix: string;
  onChange: (kind: SizeKind) => void;
}> = ({ value, disabled, name, testIdPrefix, onChange }) => {
  const { t } = useTranslation('lists');
  return (
    <>
      {(['area', 'radius'] as const).map((kind) => (
        <label className="new-list-size-kind-option" key={kind}>
          <input
            type="radio"
            name={name}
            value={kind}
            data-testid={`${testIdPrefix}size-kind-${kind}`}
            checked={value === kind}
            disabled={disabled}
            onChange={() => onChange(kind)}
          />
          <span>{t(`upload.size.${kind}`)}</span>
        </label>
      ))}
    </>
  );
};

// The buffer control has ONE definition, rendered by whichever sizing surface is on screen. The
// general panel and the contextual entry edit the SAME SizingSpec and are mutually exclusive, so
// exactly one buffer control is ever live.
//
// MODULE SCOPE IS BINDING, NOT STYLE: a component defined inside the form's render body would be
// a new component type on every render, so React would remount it and the number input would
// lose focus on every keystroke.
export const BufferFields: React.FC<{
  sizing: SizingSpec;
  bufferUnits: string[];
  patchSizing: (patch: Partial<SizingSpec>) => void;
}> = ({ sizing, bufferUnits, patchSizing }) => {
  const { t } = useTranslation('lists');
  const [bufferDraft, setBufferDraft] = useState<string | null>(null);

  const parseCommittedBuffer = (raw: string, unit: string): string | null => {
    const trimmed = raw.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (unit === 'm' && !Number.isInteger(n)) return null;
    return unit === 'm' ? String(Math.trunc(n)) : String(n);
  };

  const commitBufferDraft = () => {
    const current = sizing.buffer_value;
    const source = bufferDraft ?? current;
    const committed = parseCommittedBuffer(source, sizing.buffer_unit);
    if (committed === null) {
      setBufferDraft(null);
      return;
    }
    if (committed !== current) patchSizing({ buffer_value: committed });
    setBufferDraft(null);
  };

  // The toggle is buffer's declaration. With one published unit, enabling it determines
  // the unit immediately; disabling clears the committed value and any in-flight draft.
  const onToggle = (enabled: boolean) => {
    if (!enabled) setBufferDraft(null);
    patchSizing({
      buffer_enabled: enabled,
      buffer_value: enabled ? sizing.buffer_value : '',
      buffer_unit: enabled && bufferUnits.length === 1 ? bufferUnits[0] : '',
    });
  };

  const onBufferChange = (value: string) => setBufferDraft(value);
  const shownBufferValue = bufferDraft ?? sizing.buffer_value;

  return (
    <>
      <label className="new-list-size-buffer-toggle">
        <input
          type="checkbox"
          data-testid="size-buffer-toggle"
          checked={sizing.buffer_enabled}
          disabled={bufferUnits.length === 0}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span>{t('upload.size.bufferLabel')}</span>
      </label>

      {sizing.buffer_enabled && (
        <>
          <label className="new-list-field">
            <span>{t('upload.size.bufferValueLabel')}</span>
            {bufferUnits.length === 1 ? (
              <div className="new-list-size-unit-inline">
                <input
                  type="number"
                  min={minFor(sizing.buffer_unit)}
                  step={stepFor(sizing.buffer_unit)}
                  data-testid="size-buffer-value"
                  value={shownBufferValue}
                  onChange={(e) => onBufferChange(e.target.value)}
                  onBlur={commitBufferDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitBufferDraft();
                  }}
                />
                <UnitControl
                  units={bufferUnits}
                  value={sizing.buffer_unit}
                  testId="size-buffer-unit"
                  ariaLabel={t('upload.size.unitAriaLabel')}
                  onChange={(unit) => patchSizing({ buffer_unit: unit })}
                />
              </div>
            ) : (
              <input
                type="number"
                min={minFor(sizing.buffer_unit)}
                step={stepFor(sizing.buffer_unit)}
                data-testid="size-buffer-value"
                value={shownBufferValue}
                onChange={(e) => onBufferChange(e.target.value)}
                onBlur={commitBufferDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitBufferDraft();
                }}
              />
            )}
          </label>
          {bufferUnits.length > 1 && (
            <label className="new-list-field">
              <span>{t('upload.size.bufferUnitLabel')}</span>
              <UnitControl
                units={bufferUnits}
                value={sizing.buffer_unit}
                testId="size-buffer-unit"
                ariaLabel={t('upload.size.unitAriaLabel')}
                onChange={(unit) => patchSizing({ buffer_unit: unit })}
              />
            </label>
          )}
        </>
      )}
    </>
  );
};

// The ring readback is likewise ONE definition: a buffer whose output is invisible is not
// meaningfully reachable, so both surfaces report the disc AND its ring.
export const RingReadback: React.FC<{ readback: SizeReadback }> = ({ readback }) => {
  const { t } = useTranslation('lists');
  if (readback.ring_outer_m === null) return null;
  return (
    <>
      <span data-testid="size-readback-ring">
        {t('upload.size.readbackRing', {
          inner: fixed(readback.ring_inner_m ?? 0, 1),
          outer: fixed(readback.ring_outer_m, 1),
        })}
      </span>
      <span className="new-list-size-readback-note">{t('upload.size.ringExcludesAoi')}</span>
    </>
  );
};
