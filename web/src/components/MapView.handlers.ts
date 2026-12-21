// SPDX-License-Identifier: Apache-2.0

import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type * as L from 'leaflet';
import type { MapGroupId } from '../lib/mapGroups';
import { setMapLayer, type MapLayer } from '../lib/prefs';
import { applyPeriodChange } from '../lib/temporalGranularity';
import type { TemplateExtras } from '../lib/mapKeyTemplate';
import type { AlertsWindowMeta } from '../types/results';
import { configAlertRangeOrListDefault } from './MapView.hooks';
import type { ImageryState } from './MapView.imageryState';

type AlertRange = { start: string; end: string };

/** The state-changing callbacks the location surface hands to its controls. */
export function createMapHandlers({
  layer,
  imagery,
  userTouchedRef,
  setLocalLossYears,
  setLocalAlertRange,
  setConfigRangeInUse,
  setConfigYearsInUse,
  listAlertRange,
  effectiveAlertsWindow,
  leafletMap,
  group,
}: {
  group?: MapGroupId;
  layer: MapLayer;
  /** Accepted and unused: the shown basemap is derived from the prefs this handler writes (MapView.mapsConfig.ts). */
  setLayerState?: (layer: MapLayer) => void;
  imagery: ImageryState;
  userTouchedRef: MutableRefObject<boolean>;
  setLocalLossYears: Dispatch<SetStateAction<number[]>>;
  setLocalAlertRange: Dispatch<SetStateAction<AlertRange | null>>;
  /** The Date periods panel's "this range came from a configuration" flag: a hand-picked range drops the label. */
  setConfigRangeInUse: (fromConfig: boolean) => void;
  /** The same flag for the loss years: a hand-picked year set (or the list default) drops the label. */
  setConfigYearsInUse: (fromConfig: boolean) => void;
  /** The list's own alert-range default (the alerts tab's), so a configuration that cannot apply falls back to it. */
  listAlertRange: AlertRange | null | undefined;
  effectiveAlertsWindow: AlertsWindowMeta | null | undefined;
  leafletMap: L.Map | null;
}) {
  const handleSelectLayer = (next: MapLayer) => {
    // Switching basemap ends the comparison and forgets Time B, so coming back to a basemap with dates never
    // reopens the divider on dates picked for another visit. A loaded configuration applies its basemap first
    // and its Time B after (handleTemplateExtras), so a saved comparison still reopens.
    if (next !== layer) {
      imagery.setCompareOn(false);
      imagery.setImageryYmB(null);
      imagery.setImageryYearB(null);
      imagery.setImageryAsOfB(null);
      imagery.setPendingA(null);
      imagery.setPendingB(null);
    }
    setMapLayer(next, group);
  };

  const handleMapLossYearsChange = (years: number[]) => {
    userTouchedRef.current = true;
    setLocalLossYears(years);
    // A year set the user picked is theirs: the configuration it may have replaced is no longer the source.
    setConfigYearsInUse(false);
  };

  const handleMapAlertRangeChange = (range: AlertRange) => {
    userTouchedRef.current = true;
    setLocalAlertRange(range);
    // A range the user picked is theirs: the configuration it may have replaced is no longer the source.
    setConfigRangeInUse(false);
  };

  // A freshly loaded template's dimensions are applied through the same setters as a manual edit: the basemap
  // through handleSelectLayer (which persists it), the temporal values through the raw setters. A template
  // application is a seed, not a touch, so a later user edit still wins for the current location.
  const handleTemplateExtras = (extras: TemplateExtras) => {
    if (extras.basemap !== undefined) handleSelectLayer(extras.basemap);
    // `lossYears: []` is a real answer (all years) and is applied and labelled; only `undefined` means the
    // configuration says nothing about years, which leaves them in play but no longer attributable to it.
    if (extras.lossYears !== undefined) {
      setLocalLossYears(extras.lossYears);
      setConfigYearsInUse(true);
    } else {
      setConfigYearsInUse(false);
    }
    // `null` is an explicit 'no range' a template can carry and is applied; only `undefined` means no instruction.
    // A configuration's range is clamped to THIS list's window, the same clamp the date chip applies to a
    // hand-picked range, and it is labelled as the configuration's until the user changes it. A range that clamps
    // to nothing falls back to the list default through the SAME helper `resolveTemporalSeed` uses, so the two
    // paths cannot drift, and no source is claimed for a range that was not applied.
    if (extras.alertRange !== undefined) {
      const { range, fromConfig } = configAlertRangeOrListDefault(
        true, extras.alertRange, listAlertRange, effectiveAlertsWindow,
      );
      setLocalAlertRange(range);
      setConfigRangeInUse(fromConfig);
    } else {
      // A configuration that carries no alert range leaves the range in play untouched — but it is no longer
      // attributable to the configuration now applied, so the label is dropped rather than misattributed.
      setConfigRangeInUse(false);
    }
    // The period lands in the value its granularity names, and the zoom goes to the live map, which clamps it.
    if (extras.imagery) {
      applyPeriodChange(extras.imagery.granularity, extras.imagery.value, {
        setYear: imagery.setImageryYear,
        setYm: imagery.setImageryYm,
        setAsOf: imagery.setImageryAsOf,
      });
    }
    if (extras.zoom !== undefined) leafletMap?.setZoom(extras.zoom);
    // A configuration saved in comparison reopens it with its second date.
    if (extras.imageryB) {
      applyPeriodChange(extras.imageryB.granularity, extras.imageryB.value, {
        setYear: imagery.setImageryYearB,
        setYm: imagery.setImageryYmB,
        setAsOf: imagery.setImageryAsOfB,
      });
      imagery.setPendingA(null);
      imagery.setPendingB(null);
      imagery.setCompareOn(true);
    }
  };

  return { handleSelectLayer, handleMapLossYearsChange, handleMapAlertRangeChange, handleTemplateExtras };
}
