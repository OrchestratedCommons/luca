// SPDX-License-Identifier: Apache-2.0

// The two sizing surfaces of the new-list form: the contextual size entry shown beside the field
// map when a point source needs a size, and the general (collapsible) sizing panel.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SizeReadback, SizingSpec } from '../types/results';
import { DisclosureToggle } from './DisclosureToggle';
import { fixed } from '../lib/format';
import {
  BufferFields,
  RingReadback,
  SizeKindFields,
  UnitControl,
  minFor,
  stepFor,
  type SizeKind,
} from './NewListShell.sizing';

interface SizePanelProps {
  sizing: SizingSpec;
  patchSizing: (patch: Partial<SizingSpec>) => void;
  sizeKind: SizeKind | null;
  onSizeKindChange: (kind: SizeKind) => void;
  unitsUnavailable: boolean;
  sizeUnits: string[];
  bufferUnits: string[];
  availableSizeColumns: string[];
  readback: SizeReadback | null;
  readbackFailed: boolean;
  sizingBlockedReason: string | null;
}

export const SizeEntryFieldset: React.FC<SizePanelProps> = ({
  sizing,
  patchSizing,
  sizeKind,
  onSizeKindChange,
  unitsUnavailable,
  sizeUnits,
  bufferUnits,
  availableSizeColumns,
  readback,
  readbackFailed,
  sizingBlockedReason,
}) => {
  const { t } = useTranslation('lists');
  return (
    <fieldset className="new-list-size new-list-size-entry" data-testid="size-entry">
      <legend>{t('upload.size.legend')}</legend>
      <p className="new-list-upload-hint">{t('upload.size.required')}</p>
      <p className="new-list-size-help" data-testid="size-entry-chip">ⓘ {t('upload.fieldMap.chip.sizePairing')}</p>

      <fieldset className="new-list-size-source" data-testid="size-source-toggle">
        <legend>{t('upload.size.sourceLegend')}</legend>
        <label>
          <input
            type="radio"
            name="size-entry-source"
            value="manual"
            data-testid="size-source-manual"
            checked={sizing.size_source === 'manual'}
            onChange={() => patchSizing({ size_source: 'manual', size_column: '' })}
          />
          <span>{t('upload.size.sourceManual')}</span>
        </label>
        <label>
          <input
            type="radio"
            name="size-entry-source"
            value="column"
            data-testid="size-source-column"
            checked={sizing.size_source === 'column'}
            onChange={() => patchSizing({ size_source: 'column', size_value: '' })}
          />
          <span>{t('upload.size.sourceColumn')}</span>
        </label>
      </fieldset>

      {sizing.size_source === 'manual' && (
        <fieldset className="new-list-size-step" data-testid="size-step-manual">
          <legend>{t('upload.size.kindLegend')}</legend>
          <SizeKindFields
            value={sizeKind}
            disabled={unitsUnavailable}
            name="size-kind"
            testIdPrefix=""
            onChange={onSizeKindChange}
          />

          {unitsUnavailable && (
            <p className="new-list-size-help" data-testid="size-units-unavailable">
              {t('upload.size.unitsUnavailable')}
            </p>
          )}

          {sizeKind !== null && sizeUnits.length > 0 ? (
            <div className="new-list-size-unit-inline">
              <input
                type="number"
                min={minFor(sizing.size_unit)}
                step={stepFor(sizing.size_unit)}
                value={sizing.size_value}
                data-testid="size-value"
                disabled={unitsUnavailable}
                aria-label={t('upload.size.valueAriaLabel')}
                onChange={(e) => patchSizing({ size_source: 'manual', size_value: e.target.value })}
              />
              <UnitControl
                units={sizeUnits}
                value={sizing.size_unit}
                testId="size-unit"
                ariaLabel={t('upload.size.unitAriaLabel')}
                onChange={(unit) => patchSizing({ size_unit: unit })}
              />
            </div>
          ) : (
            <input
              type="number"
              min={minFor(sizing.size_unit)}
              step={stepFor(sizing.size_unit)}
              value={sizing.size_value}
              data-testid="size-value"
              disabled={sizeKind === null || unitsUnavailable}
              aria-label={t('upload.size.valueAriaLabel')}
              onChange={(e) => patchSizing({ size_source: 'manual', size_value: e.target.value })}
            />
          )}
        </fieldset>
      )}

      {sizing.size_source === 'column' && (
        <fieldset className="new-list-size-step" data-testid="size-step-column">
          <legend>{t('upload.size.kindLegend')}</legend>
          <SizeKindFields
            value={sizeKind}
            disabled={unitsUnavailable}
            name="size-kind"
            testIdPrefix=""
            onChange={onSizeKindChange}
          />

          {unitsUnavailable && (
            <p className="new-list-size-help" data-testid="size-units-unavailable">
              {t('upload.size.unitsUnavailable')}
            </p>
          )}

          <label className="new-list-field">
            <span>{t('upload.size.columnLabel')}</span>
            {sizeKind !== null && sizeUnits.length > 0 ? (
              <div className="new-list-size-unit-inline">
                <select
                  data-testid="size-column"
                  value={sizing.size_column}
                  disabled={unitsUnavailable}
                  onChange={(e) => patchSizing({ size_source: 'column', size_column: e.target.value })}
                >
                  <option value="">{t('upload.size.columnPlaceholder')}</option>
                  {availableSizeColumns.map((column) => (
                    <option key={column} value={column}>{column}</option>
                  ))}
                </select>
                <UnitControl
                  units={sizeUnits}
                  value={sizing.size_unit}
                  testId="size-unit"
                  ariaLabel={t('upload.size.unitAriaLabel')}
                  onChange={(unit) => patchSizing({ size_unit: unit })}
                />
              </div>
            ) : (
              <select
                data-testid="size-column"
                value={sizing.size_column}
                disabled={sizeKind === null || unitsUnavailable}
                onChange={(e) => patchSizing({ size_source: 'column', size_column: e.target.value })}
              >
                <option value="">{t('upload.size.columnPlaceholder')}</option>
                {availableSizeColumns.map((column) => (
                  <option key={column} value={column}>{column}</option>
                ))}
              </select>
            )}
          </label>
        </fieldset>
      )}

      {/* The readback is fetched from the backend endpoint and rendered from its shape; the
          frontend owns no formula and no second readback. */}
      <p className="new-list-size-readback" aria-live="polite" data-testid="size-readback">
        {!readbackFailed && readback && readback.radius_m !== null && (
          <span data-testid="size-readback-radius">
            {t('upload.size.readbackRadius', {
              area: fixed(readback.area_ha ?? 0, 2),
              radius: fixed(readback.radius_m, 1),
            })}
          </span>
        )}
      </p>

      {/* The buffer belongs with the sized point, so it is carried into this surface rather
          than lost with the general panel this surface suppresses. */}
      <BufferFields sizing={sizing} bufferUnits={bufferUnits} patchSizing={patchSizing} />

      {!readbackFailed && readback && readback.ring_outer_m !== null && (
        <p className="new-list-size-readback new-list-size-readback-ring" aria-live="polite">
          <RingReadback readback={readback} />
        </p>
      )}
      {sizingBlockedReason && (
        <p className="new-list-size-blocked" role="alert" data-testid="size-blocked-reason">
          {sizingBlockedReason}
        </p>
      )}
    </fieldset>
  );
};

export const GeneralSizePanel: React.FC<SizePanelProps & {
  sizingOpen: boolean;
  onToggleOpen: () => void;
  hasSizeColumns: boolean;
}> = ({
  sizing,
  patchSizing,
  sizeKind,
  onSizeKindChange,
  unitsUnavailable,
  sizeUnits,
  bufferUnits,
  availableSizeColumns,
  readback,
  readbackFailed,
  sizingBlockedReason,
  sizingOpen,
  onToggleOpen,
  hasSizeColumns,
}) => {
  const { t } = useTranslation('lists');
  return (
    <section className="new-list-size" data-testid="size-section">
      <h2 className="new-list-size-heading">
        <DisclosureToggle
          open={sizingOpen}
          onToggle={onToggleOpen}
          controls="new-list-size-body"
          labelOpen={t('upload.size.collapse')}
          labelClosed={t('upload.size.expand')}
          className="new-list-size-toggle"
        />
        <span>{t('upload.size.sectionTitle')}</span>
      </h2>

      {sizingOpen && (
        <div id="new-list-size-body" className="new-list-size-body">
          <p className="new-list-size-help">{t('upload.size.sectionHelp')}</p>

          <fieldset className="new-list-size-source">
            <legend>{t('upload.size.sourceLegend')}</legend>
            <label>
              <input
                type="radio"
                name="size_source"
                value="manual"
                checked={sizing.size_source === 'manual'}
                onChange={() => patchSizing({ size_source: 'manual' })}
              />
              <span>{t('upload.size.sourceManual')}</span>
            </label>
            <label>
              <input
                type="radio"
                name="size_source"
                value="column"
                checked={sizing.size_source === 'column'}
                onChange={() => patchSizing({ size_source: 'column' })}
              />
              <span>{t('upload.size.sourceColumn')}</span>
            </label>
          </fieldset>

          {/* A flat ha/km/m select here would collapse to ha/km, which is the Area-or-Radius
              question. So this panel asks that question the same way the contextual entry
              does (kind radios plus inline unit rendering) instead of keeping a second,
              differently-shaped control over the same field. */}
          {sizing.size_source === 'manual' && (
            <fieldset className="new-list-size-step" data-testid="general-size-step-manual">
              <legend>{t('upload.size.legend')}</legend>
              <fieldset className="new-list-size-kind" data-testid="general-size-kind">
                <legend>{t('upload.size.kindLegend')}</legend>
                <SizeKindFields
                  value={sizeKind}
                  disabled={unitsUnavailable}
                  name="general-size-kind"
                  testIdPrefix="general-"
                  onChange={onSizeKindChange}
                />
              </fieldset>

              {unitsUnavailable && (
                <p className="new-list-size-help" data-testid="size-units-unavailable">
                  {t('upload.size.unitsUnavailable')}
                </p>
              )}

              <label className="new-list-field">
                <span>{t('upload.size.valueLabel')}</span>
                {sizeKind !== null && sizeUnits.length > 0 ? (
                  <div className="new-list-size-unit-inline">
                    <input
                      type="number"
                      min={minFor(sizing.size_unit)}
                      step={stepFor(sizing.size_unit)}
                      value={sizing.size_value}
                      aria-label={t('upload.size.valueLabel')}
                      disabled={unitsUnavailable}
                      onChange={(e) => patchSizing({ size_value: e.target.value })}
                    />
                    <UnitControl
                      units={sizeUnits}
                      value={sizing.size_unit}
                      testId="general-size-unit"
                      ariaLabel={t('upload.size.unitAriaLabel')}
                      onChange={(unit) => patchSizing({ size_unit: unit })}
                    />
                  </div>
                ) : (
                  <input
                    type="number"
                    min={minFor(sizing.size_unit)}
                    step={stepFor(sizing.size_unit)}
                    value={sizing.size_value}
                    aria-label={t('upload.size.valueLabel')}
                    disabled={sizeKind === null || unitsUnavailable}
                    onChange={(e) => patchSizing({ size_value: e.target.value })}
                  />
                )}
              </label>
            </fieldset>
          )}

          {sizing.size_source === 'column' && (
            <fieldset className="new-list-size-step" data-testid="general-size-step-column">
              <legend>{t('upload.size.legend')}</legend>
              <fieldset className="new-list-size-kind" data-testid="general-size-kind">
                <legend>{t('upload.size.kindLegend')}</legend>
                <SizeKindFields
                  value={sizeKind}
                  disabled={unitsUnavailable}
                  name="general-size-kind"
                  testIdPrefix="general-"
                  onChange={onSizeKindChange}
                />
              </fieldset>

              {unitsUnavailable && (
                <p className="new-list-size-help" data-testid="size-units-unavailable">
                  {t('upload.size.unitsUnavailable')}
                </p>
              )}

              <label className="new-list-field">
                <span>{t('upload.size.columnLabel')}</span>
                {sizeKind !== null && sizeUnits.length > 0 ? (
                  <div className="new-list-size-unit-inline">
                    <select
                      data-testid="general-size-column"
                      value={sizing.size_column}
                      disabled={unitsUnavailable || !hasSizeColumns}
                      onChange={(e) => patchSizing({ size_column: e.target.value })}
                    >
                      <option value="">
                        {hasSizeColumns
                          ? t('upload.size.columnPlaceholder')
                          : t('upload.size.columnUnavailable')}
                      </option>
                      {availableSizeColumns.map((column) => (
                        <option key={column} value={column}>{column}</option>
                      ))}
                    </select>
                    <UnitControl
                      units={sizeUnits}
                      value={sizing.size_unit}
                      testId="general-size-unit"
                      ariaLabel={t('upload.size.unitAriaLabel')}
                      onChange={(unit) => patchSizing({ size_unit: unit })}
                    />
                  </div>
                ) : (
                  <select
                    data-testid="general-size-column"
                    value={sizing.size_column}
                    disabled={sizeKind === null || unitsUnavailable || !hasSizeColumns}
                    onChange={(e) => patchSizing({ size_column: e.target.value })}
                  >
                    <option value="">
                      {hasSizeColumns
                        ? t('upload.size.columnPlaceholder')
                        : t('upload.size.columnUnavailable')}
                    </option>
                    {availableSizeColumns.map((column) => (
                      <option key={column} value={column}>{column}</option>
                    ))}
                  </select>
                )}
                <em className="new-list-size-help">
                  {hasSizeColumns ? t('upload.size.columnHelp') : t('upload.size.columnHelpUnavailable')}
                </em>
              </label>
            </fieldset>
          )}

          <div className="new-list-size-readback" aria-live="polite" data-testid="size-readback">
            {readbackFailed && (
              <span data-testid="size-readback-unavailable">{t('upload.size.readbackUnavailable')}</span>
            )}
            {!readbackFailed && readback && readback.radius_m !== null && (
              <span data-testid="size-readback-radius">
                {t('upload.size.readbackRadius', {
                  area: fixed(readback.area_ha ?? 0, 2),
                  radius: fixed(readback.radius_m, 1),
                })}
              </span>
            )}
          </div>

          <BufferFields sizing={sizing} bufferUnits={bufferUnits} patchSizing={patchSizing} />

          {!readbackFailed && readback && readback.ring_outer_m !== null && (
            <div className="new-list-size-readback new-list-size-readback-ring" aria-live="polite">
              <RingReadback readback={readback} />
            </div>
          )}

          {sizingBlockedReason && (
            <p className="new-list-size-blocked" role="alert" data-testid="size-blocked-reason">
              {sizingBlockedReason}
            </p>
          )}
        </div>
      )}
    </section>
  );
};
