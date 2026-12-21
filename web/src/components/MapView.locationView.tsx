// SPDX-License-Identifier: Apache-2.0

import type { TFunction } from 'i18next';
import TemporalBasemapPicker from './TemporalBasemapPicker';
import { applyPeriodChange, asOfInRange, periodForGranularity } from '../lib/temporalGranularity';
import { clampYearToBounds, clampYmToRange } from '../lib/basemaps';
import { cellWindowForBounds } from '../lib/renderBands';
import { hasLatestUnrecorded } from '../lib/datasetVersions';
import type { MapLayer } from '../lib/prefs';
import type { TemplateExtras } from '../lib/mapKeyTemplate';
import type { useVizgridMap } from '../hooks/useVizgridMap';
import type { useBasemapResolution } from './MapView.basemap';
import type { ImageryState } from './MapView.imageryState';

/**
 * The values the location surface derives for its map and chips from the basemap resolution, the imagery period
 * and the grid read: the date pickers, the comparison state, the saved-configuration extras and the chip details.
 */
export function deriveLocationView({
  t,
  layer,
  basemap,
  imagery,
  localLossYears,
  localAlertRange,
  mapZoom,
  vizgrid,
  vizgridOn,
  vizgridViewWindow,
  configChipDetail,
}: {
  t: TFunction;
  layer: MapLayer;
  basemap: ReturnType<typeof useBasemapResolution>;
  imagery: ImageryState;
  localLossYears: number[];
  localAlertRange: { start: string; end: string } | null;
  mapZoom: number;
  vizgrid: ReturnType<typeof useVizgridMap>;
  vizgridOn: boolean;
  vizgridViewWindow: ReturnType<typeof cellWindowForBounds> | null;
  configChipDetail: string | null | undefined;
}) {
  const {
    imageryFloorYm, imageryYmSafe, asOfFloor, asOfForRequest, activeProvider, imageryYearSafe, temporalPeriodPicked,
    imageryYmBSafe, imageryYearBSafe, periodPickedB, effectiveRange,
  } = basemap;
  const {
    imageryAsOf, imageryAsOfB, imageryYm, imageryYear, imageryYmB, imageryYearB, compareOn, pendingA, pendingB,
    setImageryYear, setImageryYm, setImageryAsOf, setCompareOn, setPendingA, setPendingB,
    setImageryYearB, setImageryYmB, setImageryAsOfB,
  } = imagery;
  const gran = activeProvider.temporalGranularity;

  const vizgridProp = vizgridOn && (vizgrid.veil != null || vizgrid.requestedFactor != null)
    ? {
        factor: vizgrid.servedFactor ?? vizgrid.requestedFactor ?? 1,
        // The factor the chip may name: the served one, withheld while a refresh supersedes it.
        servedFactor: vizgrid.refreshing ? null : vizgrid.servedFactor,
        // The hook's stamped claim travels with the prop, so the PDF legend's resolution line reads the same
        // claim the chip reads for the cells actually drawn, instead of deriving a second answer from the live
        // zoom. `merged` true means no surface may claim Max resolution; `forcedReason` is why, or null.
        merged: vizgrid.merged,
        forcedReason: vizgrid.forcedReason,
        chunks: vizgrid.chunks,
        // 'Show density' is MapLayers' own pref-backed state (omitted here), so the key's toggle and the paint
        // read one value and cannot disagree.
        veil: vizgrid.veil,
        layers: vizgrid.response?.layers ?? [],
        view: vizgridViewWindow,
        // The substituted disclosure reads this boolean: `response.state` is the one place the server says it
        // coarsened the answer, and `servedFactor` is the number it states.
        substituted: vizgrid.response?.state === 'substituted',
      }
    : undefined;

  // The chip reports the served tier factor, withheld while a refresh supersedes it: a superseded factor is
  // never asserted as current.
  const vizgridChipRatio = vizgrid.refreshing ? null : vizgrid.servedFactor;

  // The Live-zoom panel's figures are all functions of the band's `agg`, which for this tier is the served
  // vizgrid factor. The panel's input type carries only that field, so it cannot be handed invented zoom bounds.
  const vizgridServedBand = vizgridOn && vizgrid.servedFactor != null
    ? { agg: vizgrid.servedFactor }
    : null;

  // The imagery date control, hosted by the Basemap & comparison sheet beside the provider list.
  // A year provider that declares no years has nothing to pick.
  const locationHasPeriod = activeProvider.temporal
    && !(activeProvider.temporalGranularity === 'year' && !activeProvider.temporalValues?.length);
  // While Compare is on, both pickers edit the PENDING pair; Apply commits it. With Compare off, the one picker
  // writes the applied period at once.
  const compareActive = compareOn && locationHasPeriod;
  const appliedA = periodForGranularity(gran, { year: imageryYear, ym: imageryYm, asOf: imageryAsOf });
  const appliedB = periodForGranularity(gran, { year: imageryYearB, ym: imageryYmB, asOf: imageryAsOfB });
  const pendingASetters = { setYear: setPendingA, setYm: setPendingA, setAsOf: setPendingA };
  const pendingBSetters = { setYear: setPendingB, setYm: setPendingB, setAsOf: setPendingB };
  const locationImageryPicker = (
    <TemporalBasemapPicker
      temporal={activeProvider.temporal}
      range={activeProvider.temporalRange}
      value={compareActive
        ? (pendingA ?? periodForGranularity(gran, { year: imageryYearSafe, ym: imageryYmSafe, asOf: imageryAsOf }))
        : periodForGranularity(gran, {
            year: imageryYearSafe,
            ym: imageryYmSafe,
            asOf: imageryAsOf,
          })}
      onChange={(next) =>
        applyPeriodChange(gran, next, compareActive ? pendingASetters : {
          setYear: setImageryYear,
          setYm: setImageryYm,
          setAsOf: setImageryAsOf,
        })
      }
      granularity={activeProvider.temporalGranularity}
      temporalValues={activeProvider.temporalValues}
      minDate={asOfFloor}
      floorYm={imageryFloorYm}
    />
  );
  // Time B: the same control on the B period.
  const locationImageryPickerB = (
    <TemporalBasemapPicker
      temporal={activeProvider.temporal}
      range={activeProvider.temporalRange}
      value={pendingB ?? periodForGranularity(gran, {
        year: imageryYearBSafe,
        ym: imageryYmBSafe,
        asOf: imageryAsOfB,
      })}
      onChange={(next) => applyPeriodChange(gran, next, pendingBSetters)}
      granularity={activeProvider.temporalGranularity}
      temporalValues={activeProvider.temporalValues}
      minDate={asOfFloor}
      floorYm={imageryFloorYm}
      idPrefix="temporal-basemap-b"
    />
  );
  // The divider opens on an applied pair: both periods set, which only Apply or a loaded configuration does.
  const swipeOpen = compareActive && !!temporalPeriodPicked && !!periodPickedB;
  // Apply commits the pending pair. A date is valid by the rules that gate the request: a day inside the
  // provider's window, a month clamped into range, a year the provider lists.
  const validPeriod = (v: string | null) => !!v && (gran === 'day'
    ? asOfInRange(v, asOfFloor)
    : gran === 'year' ? !!clampYearToBounds(v, activeProvider.temporalValues) : !!clampYmToRange(v, effectiveRange));
  const nextA = pendingA ?? appliedA;
  const nextB = pendingB ?? appliedB;
  const canApplyCompare = !!compareActive && validPeriod(nextA) && validPeriod(nextB)
    && !(swipeOpen && nextA === appliedA && nextB === appliedB);
  const resetPending = () => { setPendingA(null); setPendingB(null); };
  const onApplyCompare = () => {
    if (!canApplyCompare || nextA == null || nextB == null) return;
    applyPeriodChange(gran, nextA, { setYear: setImageryYear, setYm: setImageryYm, setAsOf: setImageryAsOf });
    applyPeriodChange(gran, nextB, { setYear: setImageryYearB, setYm: setImageryYmB, setAsOf: setImageryAsOfB });
    resetPending();
  };
  // Either way the toggle forgets B and the pending pair, so the divider reopens only on Apply.
  const onToggleCompare = () => {
    setImageryYearB(null);
    setImageryYmB(null);
    setImageryAsOfB(null);
    resetPending();
    setCompareOn((on) => !on);
  };
  const locationPeriodB = swipeOpen
    ? periodForGranularity(activeProvider.temporalGranularity, { year: imageryYearBSafe, ym: imageryYmBSafe, asOf: imageryAsOfB })
    : null;
  // A saved configuration also captures the imagery period, tagged with its granularity, and the zoom. The day
  // value is the last date the server would accept, not raw typing.
  const locationPeriod = periodForGranularity(activeProvider.temporalGranularity, {
    year: imageryYearSafe,
    ym: imageryYmSafe,
    asOf: asOfForRequest,
  });
  const templateExtras: TemplateExtras = {
    basemap: layer,
    lossYears: localLossYears,
    alertRange: localAlertRange,
    imagery: activeProvider.temporal && locationPeriod
      ? { granularity: activeProvider.temporalGranularity, value: locationPeriod }
      : undefined,
    // The second date is captured only while the comparison is open with both dates.
    imageryB: locationPeriodB ? { granularity: activeProvider.temporalGranularity, value: locationPeriodB } : undefined,
    zoom: mapZoom,
  };
  // The imagery date lives on the Basemap & comparison chip only: one date, or A | B while the swipe is open.
  // It is in the chip's accessible name (so glyph-only mode speaks it) and always in the sheet header.
  const basemapChipDetail = activeProvider.temporal && locationPeriod
    ? { basemap: locationPeriodB ? t('compare.pair', { a: locationPeriod, b: locationPeriodB }) : locationPeriod }
    : undefined;
  // The Datasets chip's signal, from the one predicate (`hasLatestUnrecorded`) `MapLayers` also composes its
  // panel lines with. `chipMark` makes the same word visible in glyph mode, where the chip text is clipped.
  const datasetsLatest = hasLatestUnrecorded(vizgrid.response?.layers);
  const datasetsChipDetail = datasetsLatest ? t('vizgrid.latestDetail') : undefined;
  const locationChipDetail = {
    ...basemapChipDetail,
    ...(configChipDetail != null ? { config: configChipDetail } : {}),
    ...(datasetsChipDetail != null ? { datasets: datasetsChipDetail } : {}),
  };

  return {
    vizgridProp,
    vizgridChipRatio,
    vizgridServedBand,
    locationImageryPicker,
    locationImageryPickerB,
    locationHasPeriod,
    compareActive,
    swipeOpen,
    locationPeriod,
    locationPeriodB,
    templateExtras,
    datasetsChipDetail,
    locationChipDetail,
    onToggleCompare,
    onApplyCompare,
    canApplyCompare,
  };
}
