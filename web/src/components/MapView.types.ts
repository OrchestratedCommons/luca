// SPDX-License-Identifier: Apache-2.0

import type { MapGroupId } from '../lib/mapGroups';
import type { EfLookbackProp } from './MapView.efLookback';
import type { Post2020Row, AlertsRow, EfRow, AlertsWindowMeta } from '../types/results';
import type { OverlayJump, AllLocationsView } from '../hooks/useAllLocationsJump';

export type MapViewLocation = Post2020Row | AlertsRow | EfRow;

export interface MapViewCommon {
  listId: string;
  isOpen: boolean;
  onClose: () => void;
  parityState?: string;
}

/**
 * MapView's props are a discriminated union on `surface`. The location arm is the default; the overlay arm
 * carries no `location`, so `location` is possibly undefined inside the body.
 */
export type MapViewProps =
  | (MapViewCommon & {
      surface?: 'location';
      location: MapViewLocation;
      lossYears?: number[];
      onLossYearsChange?: (years: number[]) => void;
      alertRange?: { start: string; end: string } | null;
      onAlertRangeChange?: (r: { start: string; end: string } | null) => void;
      initialLayerVisibility?: Record<string, boolean>;
      alertsWindow?: AlertsWindowMeta | null;
      /** The EF tab only: draws the EF look-back layer with its own year range. Absent everywhere else. */
      efLookback?: EfLookbackProp;
      /** The analysis group this map belongs to. Absent = the default group. */
      mapGroup?: MapGroupId;
      /** Present only when this map was reached from the all-locations map: the way back to it. */
      onBackToAllLocations?: () => void;
      /** Shown beside the way back: opens this location's details. */
      onOpenDetails?: () => void;
    })
  | (MapViewCommon & {
      surface: 'overlay';
      kind: 'polygons';
      selectedLocationId?: number | null;
      /** The view to open on instead of the whole list's extent (a return from a Location Map). */
      initialView?: AllLocationsView | null;
      /** From a location's name card: open that location's map / its details. Absent = no such button. */
      onOpenLocationMap?: OverlayJump;
      onOpenLocationDetails?: OverlayJump;
    });

/** Reads the members that exist on only one arm of the props union (`'<key>' in props` narrows at runtime). */
export function readMapViewProps(props: MapViewProps) {
  return {
    location: 'location' in props ? props.location : undefined,
    kind: 'kind' in props ? props.kind : undefined,
    selectedLocationId: 'selectedLocationId' in props ? props.selectedLocationId : undefined,
    lossYears: 'lossYears' in props ? props.lossYears : undefined,
    onLossYearsChange: 'onLossYearsChange' in props ? props.onLossYearsChange : undefined,
    alertRange: 'alertRange' in props ? props.alertRange : undefined,
    onAlertRangeChange: 'onAlertRangeChange' in props ? props.onAlertRangeChange : undefined,
    initialLayerVisibility: 'initialLayerVisibility' in props ? props.initialLayerVisibility : undefined,
    alertsWindow: 'alertsWindow' in props ? props.alertsWindow : undefined,
    efLookback: 'efLookback' in props ? props.efLookback : undefined,
    mapGroup: 'mapGroup' in props ? props.mapGroup : undefined,
    onBackToAllLocations: 'onBackToAllLocations' in props ? props.onBackToAllLocations : undefined,
    onOpenDetails: 'onOpenDetails' in props ? props.onOpenDetails : undefined,
    initialView: 'initialView' in props ? props.initialView : undefined,
    onOpenLocationMap: 'onOpenLocationMap' in props ? props.onOpenLocationMap : undefined,
    onOpenLocationDetails: 'onOpenLocationDetails' in props ? props.onOpenLocationDetails : undefined,
  };
}
