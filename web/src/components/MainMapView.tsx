// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import MapView from './MapView';
import type { MapGroupId } from '../lib/mapGroups';
import type { EfLookbackProp } from './MapView.efLookback';
import type { AlertsRow, AlertsWindowMeta, EfRow, Post2020Row } from '../types/results';
import { ErrorBoundary, MapOverlayErrorFallback } from './ErrorBoundary';

/**
 * MainMapView: the single main-map entry point.
 *
 * A thin per-context wrapper over the shared MapView core for the main-map surface. Pure
 * pass-through: no hooks, no state, no i18n, no caller state. Its entire render output is a
 * single <MapView … /> element, and the nine analysis/filter props plus `parityState` and
 * `initialLayerVisibility` are forwarded unmodified, as are `efLookback` and `mapGroup` (the analysis group
 * carrier). The three callers (AlertsTab / PostTab / EfTab) each compute their own `alertsWindow` / `efLookback`
 * expression and pass `mapGroup`; this wrapper resolves nothing.
 *
 * The surface is stated explicitly: `surface="location"` is set on the rendered
 * `<MapView … />`. `surface` is optional on MapView; this wrapper is the one place the main
 * map is constructed, so stating it removes any ambiguity for this surface.
 */
export interface MainMapViewProps {
  listId: string;
  location: Post2020Row | AlertsRow | EfRow;
  isOpen: boolean;
  onClose: () => void;
  parityState?: string;
  lossYears?: number[];
  onLossYearsChange?: (years: number[]) => void;
  alertRange?: { start: string; end: string } | null;
  onAlertRangeChange?: (r: { start: string; end: string } | null) => void;
  initialLayerVisibility?: Record<string, boolean>;
  alertsWindow?: AlertsWindowMeta | null;
  efLookback?: EfLookbackProp;
  mapGroup?: MapGroupId;
  onBackToAllLocations?: () => void;
  onOpenDetails?: () => void;
}

const MainMapView: React.FC<MainMapViewProps> = ({
  listId,
  location,
  isOpen,
  onClose,
  parityState,
  lossYears,
  onLossYearsChange,
  alertRange,
  onAlertRangeChange,
  initialLayerVisibility,
  alertsWindow,
  efLookback,
  mapGroup,
  onBackToAllLocations,
  onOpenDetails,
}) => (
  // A render error in the map shows a message with Close in the overlay's place; closing clears it.
  <ErrorBoundary resetKey={isOpen} fallback={() => <MapOverlayErrorFallback onClose={onClose} />}>
    <MapView
      surface="location"
      listId={listId}
      location={location}
      isOpen={isOpen}
      onClose={onClose}
      {...(parityState !== undefined ? { parityState } : {})}
      lossYears={lossYears}
      onLossYearsChange={onLossYearsChange}
      alertRange={alertRange}
      onAlertRangeChange={onAlertRangeChange}
      {...(initialLayerVisibility !== undefined ? { initialLayerVisibility } : {})}
      alertsWindow={alertsWindow}
      {...(efLookback !== undefined ? { efLookback } : {})}
      {...(mapGroup !== undefined ? { mapGroup } : {})}
      {...(onBackToAllLocations !== undefined ? { onBackToAllLocations } : {})}
      {...(onOpenDetails !== undefined ? { onOpenDetails } : {})}
    />
  </ErrorBoundary>
);

export default MainMapView;
