// SPDX-License-Identifier: Apache-2.0

import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nearDataHue } from '../lib/palette';
import { BOUNDARY_WIDTHS, HALO_OPACITIES, HALO_WIDTHS, type StrokeStyle } from '../lib/mapStrokeStyles';

/** One style object's colour: its value, and where a change goes. */
export interface StrokeColour {
  color: string;
  onColorChange: (hex: string) => void;
}

interface StrokeStyleControlsProps {
  /** Present when the surface draws a polygon boundary (the parcels layer). */
  boundary?: StrokeColour;
  /** Present when the surface draws a selection halo (the selection layer). */
  halo?: StrokeColour;
  stroke: StrokeStyle;
  onStrokeChange: (next: StrokeStyle) => void;
  themePack: readonly string[];
  onThemePackChange: (next: string[]) => void;
}

interface ColourFieldProps {
  title: string;
  colour: StrokeColour;
  themePack: readonly string[];
  onThemePackChange: (next: string[]) => void;
}

/**
 * A free colour input, the shared quick-pick theme pack, and a warning when the colour sits near a data-layer hue.
 * Tapping a pick applies it. "Edit quick picks" switches the row so that a tap replaces that slot with the current colour
 * (a button, not a long-press: discoverable and keyboard-reachable). Each pick is named with its slot and colour.
 */
const ColourField: React.FC<ColourFieldProps> = ({ title, colour, themePack, onThemePackChange }) => {
  const { t } = useTranslation('map');
  const [editing, setEditing] = useState(false);
  const current = colour.color.toLowerCase();
  const near = nearDataHue(current);
  return (
    <>
      <div className="map-style-field map-style-field--colour">
        <label className="map-style-custom">
          <input
            type="color"
            className="map-style-colour"
            value={current}
            onChange={(event) => colour.onColorChange(event.target.value.toLowerCase())}
            aria-label={t('key.style.colourAria', { label: title })}
          />
          <span className="map-style-custom-caption" aria-hidden="true">{t('key.style.customColour')}</span>
        </label>
        <div className="map-style-picks" role="group" aria-label={t('key.style.quickPicks')}>
          {themePack.map((hex, i) => {
            const selected = !editing && hex.toLowerCase() === current;
            return (
              <button
                key={`${i}-${hex}`}
                type="button"
                className={`map-style-pick${selected ? ' map-style-pick--selected' : ''}${editing ? ' map-style-pick--editing' : ''}`}
                style={{ backgroundColor: hex }}
                aria-pressed={editing ? undefined : selected}
                aria-label={editing ? t('key.style.replacePick', { n: i + 1, hex }) : t('key.style.applyPick', { n: i + 1, hex })}
                onClick={() => {
                  if (editing) {
                    const next = [...themePack];
                    next[i] = current;
                    onThemePackChange(next);
                  } else {
                    colour.onColorChange(hex.toLowerCase());
                  }
                }}
              />
            );
          })}
          <button
            type="button"
            className="map-style-picks-edit"
            aria-pressed={editing}
            onClick={() => setEditing((open) => !open)}
          >
            {editing ? t('key.style.donePicks') : t('key.style.editPicks')}
          </button>
        </div>
      </div>
      {near && (
        <p className="map-style-warning" role="status">
          {t('key.style.nearDataHue')}
        </p>
      )}
    </>
  );
};

/**
 * The Style sheet's boundary line and selection halo: two independent style objects (see mapStrokeStyles.ts). The
 * boundary has a colour and a flat width, with opacity fixed at 100% (flat, so the PDF capture keeps it). The halo
 * has a colour, a zoom-relative width and an opacity.
 */
const StrokeStyleControls: React.FC<StrokeStyleControlsProps> = ({
  boundary,
  halo,
  stroke,
  onStrokeChange,
  themePack,
  onThemePackChange,
}) => {
  const { t } = useTranslation('map');
  const uid = useId();
  return (
    <div className="map-style-controls">
      {boundary && (
        <fieldset className="map-style-group map-style-group--boundary">
          <legend className="map-style-legend">{t('key.style.boundaryTitle')}</legend>
          <ColourField title={t('key.style.boundaryTitle')} colour={boundary} themePack={themePack} onThemePackChange={onThemePackChange} />
          <div className="map-style-field">
            <label className="map-style-field-label" htmlFor={`${uid}-boundary-width`}>
              {t('key.style.width')}
            </label>
            <select
              id={`${uid}-boundary-width`}
              value={String(stroke.boundaryWidth)}
              onChange={(event) => onStrokeChange({ ...stroke, boundaryWidth: Number(event.target.value) })}
            >
              {BOUNDARY_WIDTHS.map((w) => (
                <option key={w} value={String(w)}>
                  {t('key.style.widthOption', { n: w })}
                </option>
              ))}
            </select>
          </div>
          <p className="map-style-note">{t('key.style.boundaryOpacityNote')}</p>
        </fieldset>
      )}
      {halo && (
        <fieldset className="map-style-group map-style-group--halo">
          <legend className="map-style-legend">{t('key.style.haloTitle')}</legend>
          <ColourField title={t('key.style.haloTitle')} colour={halo} themePack={themePack} onThemePackChange={onThemePackChange} />
          <div className="map-style-row">
          <div className="map-style-field">
            <label className="map-style-field-label" htmlFor={`${uid}-halo-width`}>
              {t('key.style.width')}
            </label>
            <select
              id={`${uid}-halo-width`}
              value={String(stroke.haloWidth)}
              onChange={(event) => onStrokeChange({ ...stroke, haloWidth: Number(event.target.value) })}
            >
              {HALO_WIDTHS.map((w) => (
                <option key={w} value={String(w)}>
                  {t('key.style.widthOption', { n: w })}
                </option>
              ))}
            </select>
          </div>
          <div className="map-style-field">
            <label className="map-style-field-label" htmlFor={`${uid}-halo-opacity`}>
              {t('key.style.opacity')}
            </label>
            <select
              id={`${uid}-halo-opacity`}
              value={String(stroke.haloOpacity)}
              onChange={(event) => onStrokeChange({ ...stroke, haloOpacity: Number(event.target.value) })}
            >
              {HALO_OPACITIES.map((o) => (
                <option key={o} value={String(o)}>
                  {t('key.style.opacityOption', { n: Math.round(o * 100) })}
                </option>
              ))}
            </select>
          </div>
          </div>
          <p className="map-style-note">{t('key.style.haloWidthNote')}</p>
        </fieldset>
      )}
    </div>
  );
};

export default StrokeStyleControls;
