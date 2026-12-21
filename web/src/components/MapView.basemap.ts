// SPDX-License-Identifier: Apache-2.0

import { useRef } from 'react';
import {
  clampYmToRange,
  clampYearToBounds,
  getAvailableBasemapOptions,
  getProviderTemporal,
  normalizeTemporalBounds,
  resolveEffectiveBasemap,
  defaultDatesWindow,
  providerMinDate,
  resolveRenderBasemap,
  type NormalizedMapsLoaderConfig,
} from '../lib/basemaps';
import type { MapLayer } from '../lib/prefs';
import { asOfInRange, effectiveAsOf, periodForGranularity, todayIso } from '../lib/temporalGranularity';

/**
 * The single basemap resolution for the location and list surfaces: the effective layer, the render basemap,
 * its temporal metadata and the tile URLs, for time A and time B.
 */
export function useBasemapResolution({
  layer,
  mapsConfig,
  imageryYm,
  imageryYear,
  imageryAsOf,
  imageryYmB,
  imageryYearB,
  imageryAsOfB,
}: {
  layer: MapLayer;
  mapsConfig: NormalizedMapsLoaderConfig;
  imageryYm: string | null;
  imageryYear: string | null;
  imageryAsOf: string;
  imageryYmB: string | null;
  imageryYearB: string | null;
  imageryAsOfB: string | null;
}) {
  // Overlay-scoped basemap resolution, mirroring OverlayMapView's `'all'` scope so the overlay surface offers
  // the same provider set.
  const overlayEffectiveLayer: MapLayer = resolveEffectiveBasemap(layer, mapsConfig, false, 'all');
  const effectiveLayer: MapLayer = resolveEffectiveBasemap(layer, mapsConfig, false, 'single-location');
  const imageryFloorYm = mapsConfig.basemapImageryFloorYm ?? '2016-01';
  const effectiveRange = normalizeTemporalBounds(null, imageryFloorYm, new Date());
  const imageryYmSafe = clampYmToRange(imageryYm, effectiveRange);
  // ONE resolution feeds both the selector's active id and the TileLayer url; the temporal URL and picker
  // metadata derive from that single resolution, never a second lookup. resolved.id is the effective
  // (post-substitution) id, so the selector never disagrees with what renders. The provider id is the tile
  // layer's identity: a basemap switch always remakes the request.
  // The date clamp is off the keystroke path: `imageryAsOf` holds raw typed input so the date control stays
  // usable, and the request is composed from the last value the server would accept. Retyping a year fires a
  // complete change event per keystroke (e.g. '2026-02-11', '', '2026-02-02', '0006-02-02'), and clamping each
  // rewrote the controlled input under the cursor. Last-good rather than clamped, so the map keeps showing what
  // it was showing instead of flashing 2015 imagery on the way to 2026.
  const lastGoodAsOf = useRef(todayIso());
  const asOfFloor = providerMinDate(effectiveLayer, mapsConfig);
  if (asOfInRange(imageryAsOf, asOfFloor)) lastGoodAsOf.current = imageryAsOf;
  const asOfForRequest = effectiveAsOf(imageryAsOf, lastGoodAsOf.current, asOfFloor);
  const imageryDates = defaultDatesWindow(
    new Date(`${asOfForRequest}T00:00:00Z`),
    undefined,
    asOfFloor,
  );
  const resolved = resolveRenderBasemap(effectiveLayer, mapsConfig, 'single-location', imageryYmSafe ?? undefined, imageryYear ?? undefined, imageryDates);
  const availableBasemapOptions = getAvailableBasemapOptions(mapsConfig, 'single-location');
  // Temporal metadata is keyed on the single resolution id: the lookup yields granularity/values/range only,
  // never a URL or an id, so it cannot re-open the select/render join. Keeping it on getProviderTemporal also
  // honours the async-config key-change path: when config arrives the temporalValues change, rekeying the
  // tile-status context so stale visits stay inert. The URL and id come exclusively from `resolved`.
  const activeProvider = getProviderTemporal(resolved.id, mapsConfig);
  const imageryYearSafe = clampYearToBounds(imageryYear, activeProvider.temporalValues);
  // The temporal URL is the single resolution's URL (carries {year}/{ym}), null when no period is picked. It is
  // consumed by the tile-status probe / TileContext. The period axis has three values (year, day, month): a
  // two-way year-vs-ym branch would send a day provider into the `ym` arm, where `imageryYmSafe` is null by
  // construction, and the gate would silently refuse the provider (no error, no layer, a grey map).
  const temporalPeriodPicked =
    activeProvider.temporalGranularity === 'year'
      ? imageryYearSafe
      : activeProvider.temporalGranularity === 'day'
        ? imageryDates
        : imageryYmSafe;
  const temporalTileUrl = activeProvider.temporal && temporalPeriodPicked ? resolved.url : null;
  // The B side resolves like A: one resolution feeds its url, from its own period, through the one granularity
  // derivation. A day B date must already be one the server accepts (no last-good for a date nobody has chosen
  // yet).
  const imageryYmBSafe = clampYmToRange(imageryYmB, effectiveRange);
  const imageryYearBSafe = clampYearToBounds(imageryYearB, activeProvider.temporalValues);
  const imageryDatesB = imageryAsOfB && asOfInRange(imageryAsOfB, asOfFloor)
    ? defaultDatesWindow(new Date(`${imageryAsOfB}T00:00:00Z`), undefined, asOfFloor)
    : null;
  const resolvedB = resolveRenderBasemap(effectiveLayer, mapsConfig, 'single-location', imageryYmBSafe ?? undefined, imageryYearBSafe ?? undefined, imageryDatesB ?? undefined);
  const periodPickedB = periodForGranularity(activeProvider.temporalGranularity, { year: imageryYearBSafe, ym: imageryYmBSafe, asOf: imageryDatesB });

  // Overlay single resolution, the twin of the location one: one resolution feeds the overlay selector and its
  // TileLayer url.
  const overlayResolved = resolveRenderBasemap(overlayEffectiveLayer, mapsConfig, 'all', imageryYmSafe ?? undefined, imageryYear ?? undefined, imageryDates);
  const overlayAvailableBasemapOptions = getAvailableBasemapOptions(mapsConfig, 'all');
  const overlayProvider = getProviderTemporal(overlayResolved.id, mapsConfig);
  const overlayImageryYearSafe = clampYearToBounds(imageryYear, overlayProvider.temporalValues);
  // The overlay gate has the same three-way shape.
  const overlayTileUrl = !overlayResolved.temporal
    ? overlayResolved.url
    : (overlayResolved.temporalGranularity === 'year'
        ? (overlayImageryYearSafe ? overlayResolved.url : null)
        : overlayResolved.temporalGranularity === 'day'
          ? (imageryDates ? overlayResolved.url : null)
          : (imageryYmSafe ? overlayResolved.url : null));

  return {
    effectiveLayer,
    imageryFloorYm,
    effectiveRange,
    imageryYmSafe,
    asOfFloor,
    asOfForRequest,
    resolved,
    availableBasemapOptions,
    activeProvider,
    imageryYearSafe,
    temporalPeriodPicked,
    temporalTileUrl,
    imageryYmBSafe,
    imageryYearBSafe,
    resolvedB,
    periodPickedB,
    overlayResolved,
    overlayAvailableBasemapOptions,
    overlayProvider,
    overlayImageryYearSafe,
    overlayTileUrl,
  };
}
