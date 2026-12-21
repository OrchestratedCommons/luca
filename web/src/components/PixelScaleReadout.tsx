// SPDX-License-Identifier: Apache-2.0
//
// The chip readout panel. Props are the SERVED band (or nothing) plus the VIEW operands:
// `{ servedBand, zoom, centerLat, projectionMPerPxZ0 }`. There is exactly ONE band input: the data
// figures (cell size, N× source, effective-band caption) read ONLY `servedBand`; the view figure
// reads ONLY `zoom` + `centerLat` + `projectionMPerPxZ0`. With no separate requested-band prop, the
// mixed-source build — cell/ratio from one band, caption from another — cannot be written, which
// makes the disagreement unrepresentable rather than tested-for.
//
// The component owns NO state, NO map events, NO prefs. The figures come ONLY from the exported
// helpers in renderBands.ts (one declaration, read by every consumer, recomputed by none); there is
// no per-zoom table, no zoom-to-metres map, and no numeric literal for any band's metre size or
// ratio anywhere in this component or its styles.
//
// Four figures, each naming its subject:
//   screen m/px        — VIEW   — `screenMetresPerPixel(zoom, centerLat, projectionMPerPxZ0)`
//                        live per gesture (zoomend/moveend), cos(lat)-corrected
//                        (so NOT equator-nominal — the qualifier attaches to the cell
//                        figure only, never the pair).
//   cell size          — DATA   — `cellGroundMeters(servedBand)` — the CELLS, settled
//                        clock (served band), NEVER from mapZoom. Equator-nominal
//                        bound: qualified on the surface.
//   N× source          — DATA   — `nativeRatio(servedBand)` — the CELLS, settled clock.
//                        Unitless — NO locale km sibling. The ratio reads "N× source":
//                        the served source data may itself already be resampled from the
//                        originating zarr, so "N× native" would make a claim the app cannot
//                        know; "N× source" means the render equals the served data, which it
//                        can support. The KEY `surface.nativeRatio` and the `nativeRatio()`
//                        helper are identifiers and stay as-is.
//   effective band     — DATA   — `servedBand.agg` — the CELLS, settled clock. Names
//                        the band by aggregation factor, NO zoom operand.
//
// The VIEW figure is /px (the one figure in the panel that genuinely is metres per SCREEN pixel);
// the DATA figures are ground sizes and must never read /px — labelling a data cell size as m/px
// would be wrong.
//
// Unavailable state: when `servedBand` is null the panel renders `surface.pixelScaleDataUnavailable`
// IN THE DATA FIGURES' PLACE — visible, named, positioned where the figures would be — and NEVER
// back-fills them from a band the server did not serve. The VIEW figure still renders: it needs no
// band. Fail loud, refuse not degrade (renderBands.ts).
//
// This default export is the panel body mounted in the map's Status sheet (MapView.tsx); there is
// no second renderer of the same four figures.

import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  cellGroundMeters,
  nativeRatio,
  screenMetresPerPixel,
  type AggOnlyBand,
} from '../lib/renderBands';
import { getLocale } from '../lib/i18n';

export interface PixelScaleReadoutProps {
  /** The SERVED band — the SOLE input to every DATA figure. null ⇒ the unavailable state in the
   *  data figures' place. Typed `AggOnlyBand`: the panel reads `agg` alone, and the vizgrid path has
   *  a SERVED factor to hand it, so the narrower type makes that dependency checkable. */
  servedBand: AggOnlyBand | null;
  /** Live map zoom (gesture-tracked). VIEW operand. */
  zoom: number;
  /** Live map centre latitude (gesture-tracked). VIEW operand. */
  centerLat: number;
  /** The projection metres-per-pixel at z0, read from the surface
   *  (renderBandsSurface.projectionMPerPxZ0) — NEVER the module constant. */
  projectionMPerPxZ0: number;
}

/**
 * Round the ground size to the display precision for the chosen unit BEFORE the unit
 * test (round first, then choose the unit). This pins the 999.5
 * boundary — 999.5 m rounds to 1000 and renders ~1 km cells, never ~999.5 m cells and
 * ~1 km cells alternating across a hairline.
 */
function roundedMetres(band: AggOnlyBand): number {
  return Math.round(cellGroundMeters(band));
}

/** Locale-aware ratio label for interpolation ("4" / "65,536"), following the
 *  `toLocaleString(getLocale())` idiom in web/src/lib/format.ts. */
function ratioLabel(band: AggOnlyBand): string {
  return nativeRatio(band).toLocaleString(getLocale());
}

const PixelScaleReadout: React.FC<PixelScaleReadoutProps> = ({
  servedBand,
  zoom,
  centerLat,
  projectionMPerPxZ0,
}) => {
  const { t } = useTranslation('map');

  // ── The VIEW figure — live, per-gesture, needs no band. cos(lat)-corrected so it is NOT
  // equator-nominal; the qualifier below attaches to the cell figure only.
  const screenMPerPx = screenMetresPerPixel(zoom, centerLat, projectionMPerPxZ0);
  // Round first, then choose the unit: below one thousand metres the figure reads as
  // m/px, at or above one thousand metres it reads as km/px (max one decimal).
  const screenFigure =
    screenMPerPx < 1000
      ? t('surface.pixelScaleScreen', { metres: Math.round(screenMPerPx).toLocaleString(getLocale()) })
      : t('surface.pixelScaleScreenKm', {
          kilometres: (Math.round((screenMPerPx / 1000) * 10) / 10).toLocaleString(getLocale(), { maximumFractionDigits: 1 }),
        });

  let dataBlock: React.ReactNode;
  if (!servedBand) {
    // The unavailable state: visible, named, in the data figures' place. Never a silent
    // omission, never a tooltip, never a fallback to the requested band.
    dataBlock = <span className="map-pixel-scale-unavailable">{t('surface.pixelScaleDataUnavailable')}</span>;
  } else {
    const metres = roundedMetres(servedBand);
    const ratio = ratioLabel(servedBand);
    const cellFigure =
      metres < 1000
        ? t('surface.cellSizeMetres', { metres: metres.toLocaleString(getLocale()) })
        : t('surface.cellSizeKm', {
            kilometres: (Math.round((metres / 1000) * 10) / 10).toLocaleString(getLocale(), { maximumFractionDigits: 1 }),
          });
    // The effective-band caption names the band by aggregation factor, with NO zoom operand:
    // a `pixelScaleBand`-style zoom key is forbidden.
    const effectiveBand = t('surface.pixelScaleEffectiveBand', {
      agg: servedBand.agg.toLocaleString(getLocale()),
    });
    dataBlock = (
      <>
        <span className="map-pixel-scale-readout-cell">{cellFigure}</span>
        <span className="map-pixel-scale-readout-ratio">{t('surface.nativeRatio', { ratio })}</span>
        <span className="map-pixel-scale-readout-band">{effectiveBand}</span>
      </>
    );
  }

  return (
    <div className="map-pixel-scale-readout" data-zone4-f4a="readout">
      {/* The VIEW figure always renders — it needs no band. */}
      <span className="map-pixel-scale-readout-screen">{screenFigure}</span>
      {dataBlock}
      {/* The equator-nominal bound attaches to the CELL figure only — the
          screen figure is cos(lat)-corrected and therefore not equator-nominal. */}
      <span className="map-pixel-scale-readout-qualifier">{t('surface.pixelScaleQualifier')}</span>
    </div>
  );
};

export default PixelScaleReadout;
