// SPDX-License-Identifier: Apache-2.0
//
// The Details drawer's map group: the group of the tab that raised it and the EF look-back request that group carries. New logic lives here so LocationDetailDrawer.tsx only threads values.

import { useEffect, useState } from 'react';
import { DEFAULT_MAP_GROUP, type MapGroupId } from '../lib/mapGroups';
import { useEfLookbackRange } from './MapView.efLookback';
import type { EfLookbackProp } from './MapView.efLookback';

export interface DrawerMapGroup {
  /** The group the drawer's map shows. Starts as the raising tab's group; a later unit switches it. */
  shownGroup: MapGroupId;
  setShownGroup: (group: MapGroupId) => void;
  /** The `efLookback` input of `useVizgridMap` (both loops): only for the EF group. */
  efLookback: { years: number[] } | undefined;
  /** MapLayers' `efShownYears`: only for the EF group. */
  efShownYears: number[] | undefined;
  /** The drawer's EF look-back range (the PDF's EF legend states it), whatever group shows. */
  efRange: number[];
}

export function useDrawerMapGroup(
  mapGroup: MapGroupId | undefined,
  efLookbackProp: EfLookbackProp | undefined,
  isOpen: boolean,
  locationId: number,
): DrawerMapGroup {
  const raised = mapGroup ?? DEFAULT_MAP_GROUP;
  const [shownGroup, setShownGroup] = useState<MapGroupId>(raised);
  useEffect(() => setShownGroup(raised), [raised]);
  const range = useEfLookbackRange(efLookbackProp, isOpen, locationId);
  const ef = shownGroup === 'ef' && efLookbackProp != null;
  return {
    shownGroup,
    setShownGroup,
    efLookback: ef ? { years: range.years } : undefined,
    efShownYears: ef ? range.years : undefined,
    efRange: range.years,
  };
}

/**
 * The ONE map-mount predicate, read by the drawer's map and the header's readiness gate: mounted when the location has
 * geometry and either post2020 is measured (whatever group a report switches to, so the capture root is never dropped)
 * or the shown group is EF and the EF analysis is finished (F-1: never a map for an unfinished analysis).
 */
export function drawerMapMounted(i: {
  post2020Measured: boolean;
  hasGeometry: boolean;
  shownGroup: MapGroupId;
  efMeasured: boolean;
}): boolean {
  return i.hasGeometry && (i.post2020Measured || (i.shownGroup === 'ef' && i.efMeasured));
}
