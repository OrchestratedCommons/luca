// SPDX-License-Identifier: Apache-2.0

// The manual single-location block of the new-list form: name, point or polygon entry and the
// point's size controls.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { GeometryMode, LatLonPair } from '../lib/manualGeoJson';
import type { SizeReadback, SizingSpec } from '../types/results';
import { SizeKindFields, UnitControl, minFor, stepFor, type SizeKind } from './NewListShell.sizing';
import { fixed } from '../lib/format';

export interface ManualBlockProps {
  listName: string;
  setListName: (value: string) => void;
  manualGeometry: GeometryMode | null;
  onManualGeometryChange: (g: GeometryMode) => void;
  manualLat: string;
  setManualLat: (value: string) => void;
  manualLon: string;
  setManualLon: (value: string) => void;
  manualPairs: LatLonPair[];
  setPairLat: (i: number, v: string) => void;
  setPairLon: (i: number, v: string) => void;
  addPair: () => void;
  removePair: (i: number) => void;
  sizing: SizingSpec;
  patchSizing: (patch: Partial<SizingSpec>) => void;
  sizeKind: SizeKind | null;
  onSizeKindChange: (kind: SizeKind) => void;
  unitsUnavailable: boolean;
  sizeUnits: string[];
  readback: SizeReadback | null;
  readbackFailed: boolean;
  manualBlockedReason: string | null;
  manualError: string | null;
}

export const ManualBlock: React.FC<ManualBlockProps> = ({
  listName,
  setListName,
  manualGeometry,
  onManualGeometryChange,
  manualLat,
  setManualLat,
  manualLon,
  setManualLon,
  manualPairs,
  setPairLat,
  setPairLon,
  addPair,
  removePair,
  sizing,
  patchSizing,
  sizeKind,
  onSizeKindChange,
  unitsUnavailable,
  sizeUnits,
  readback,
  readbackFailed,
  manualBlockedReason,
  manualError,
}) => {
  const { t } = useTranslation('lists');
  return (
    <section className="new-list-manual-block" data-testid="manual-block">
      <label className="new-list-field">
        <span>{t('upload.manual.nameLabel')}</span>
        <input
          type="text"
          value={listName}
          data-testid="manual-name"
          onChange={(e) => setListName(e.target.value)}
        />
      </label>

      <fieldset className="new-list-manual-geometry" data-testid="manual-geometry">
        <legend>{t('upload.manual.geometryModeLegend')}</legend>
        <label className="new-list-block-option">
          <input
            type="radio"
            name="manual-geometry"
            value="point"
            data-testid="manual-geometry-point"
            checked={manualGeometry === 'point'}
            onChange={() => onManualGeometryChange('point')}
          />
          <span>{t('upload.manual.geometryPoint')}</span>
        </label>
        <label className="new-list-block-option">
          <input
            type="radio"
            name="manual-geometry"
            value="polygon"
            data-testid="manual-geometry-polygon"
            checked={manualGeometry === 'polygon'}
            onChange={() => onManualGeometryChange('polygon')}
          />
          <span>{t('upload.manual.geometryPolygon')}</span>
        </label>
      </fieldset>

      {manualGeometry === 'point' && (
        <div className="new-list-manual-point" data-testid="manual-point">
          <p className="new-list-upload-hint">{t('upload.manual.pointTitle')}</p>
          <div className="new-list-coord-row">
            <label className="new-list-field">
              <span>{t('upload.manual.latLabel')}</span>
              <input
                type="text"
                inputMode="decimal"
                data-testid="manual-lat"
                aria-label={t('upload.manual.latAriaLabel')}
                value={manualLat}
                onChange={(e) => setManualLat(e.target.value)}
              />
            </label>
            <label className="new-list-field">
              <span>{t('upload.manual.lonLabel')}</span>
              <input
                type="text"
                inputMode="decimal"
                data-testid="manual-lon"
                aria-label={t('upload.manual.lonAriaLabel')}
                value={manualLon}
                onChange={(e) => setManualLon(e.target.value)}
              />
            </label>
          </div>

          {/* The point size reuses the Area/Radius kind control and the API-published unit
              for that kind; the frontend supplies no unit list of its own. The backend
              readback is shown too. */}
          <fieldset className="new-list-size-step" data-testid="manual-size-step">
            <legend>{t('upload.size.kindLegend')}</legend>
            <SizeKindFields
              value={sizeKind}
              disabled={unitsUnavailable}
              name="manual-size-kind"
              testIdPrefix="manual-"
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
                  data-testid="manual-size-value"
                  disabled={unitsUnavailable}
                  aria-label={t('upload.size.valueAriaLabel')}
                  onChange={(e) => patchSizing({ size_source: 'manual', size_value: e.target.value })}
                />
                <UnitControl
                  units={sizeUnits}
                  value={sizing.size_unit}
                  testId="manual-size-unit"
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
                data-testid="manual-size-value"
                disabled={sizeKind === null || unitsUnavailable}
                aria-label={t('upload.size.valueAriaLabel')}
                onChange={(e) => patchSizing({ size_source: 'manual', size_value: e.target.value })}
              />
            )}
          </fieldset>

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
        </div>
      )}

      {manualGeometry === 'polygon' && (
        <div className="new-list-manual-polygon" data-testid="manual-polygon">
          <p className="new-list-upload-hint">{t('upload.manual.polygonTitle')}</p>
          <p className="new-list-upload-hint">{t('upload.manual.polygonHelp')}</p>
          {manualPairs.map((pair, i) => (
            <div className="new-list-coord-row" key={i} data-testid={`manual-pair-${i}`}>
              <label className="new-list-field">
                <span>{t('upload.manual.pairLatLabel', { index: i + 1 })}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  data-testid={`manual-pair-${i}-lat`}
                  value={pair.lat}
                  onChange={(e) => setPairLat(i, e.target.value)}
                />
              </label>
              <label className="new-list-field">
                <span>{t('upload.manual.pairLonLabel', { index: i + 1 })}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  data-testid={`manual-pair-${i}-lon`}
                  value={pair.lon}
                  onChange={(e) => setPairLon(i, e.target.value)}
                />
              </label>
              <button
                type="button"
                className="new-list-remove-point"
                data-testid={`manual-pair-${i}-remove`}
                aria-label={t('upload.manual.removePoint', { index: i + 1 })}
                onClick={() => removePair(i)}
                disabled={manualPairs.length <= 3}
              >
                {t('upload.manual.removePoint', { index: i + 1 })}
              </button>
            </div>
          ))}
          <button type="button" className="new-list-submit" data-testid="manual-add-point" onClick={addPair}>
            {t('upload.manual.addPoint')}
          </button>
        </div>
      )}

      {manualBlockedReason && (
        <p className="new-list-size-blocked" role="alert" data-testid="manual-blocked-reason">
          {manualBlockedReason}
        </p>
      )}
      {manualError && (
        <p className="new-list-size-blocked" role="alert" data-testid="manual-error">
          {manualError}
        </p>
      )}
    </section>
  );
};
