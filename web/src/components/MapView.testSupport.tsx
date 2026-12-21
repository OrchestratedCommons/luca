// SPDX-License-Identifier: Apache-2.0

import { expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import MapViewRaw, { tileBoundsForCoords } from './MapView';
import type { AlertsRow, AppMeta, Post2020Row } from '../types/results';
import { MetaValueProvider, useMeta } from '../lib/meta';
import i18n from '../lib/i18n';

// The grid store is the only map path, so every mount in the MapView tests draws the composite grid: the tier
// ladder (which the request needs) is supplied once here rather than at each call site.
export const TEST_META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0,
  mixed_threshold: 0,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

// The wrapper is typed, not `any`: a renamed or removed prop would otherwise compile silently in every
// MapView mount.
export const MapView = (props: React.ComponentProps<typeof MapViewRaw>) => {
  // A mount that supplies its OWN meta keeps it; this wrapper only fills the boot window.
  const inherited = useMeta();
  return (
    <MetaValueProvider value={inherited ?? TEST_META}>
      <MapViewRaw {...props} />
    </MetaValueProvider>
  );
};

// The imagery picker lives in the Basemap & comparison sheet, where the provider list renders expanded.
// Opens the sheet only when the selector is not already on screen: the chip toggles, so a second click
// would close it.
export async function openBasemapSheet(): Promise<void> {
  if (document.querySelector('.basemap-selector')) return;
  fireEvent.click(await screen.findByRole('tab', { name: i18n.t('chips.basemap', { ns: 'map' }) }));
  await waitFor(() => expect(document.querySelector('.basemap-selector')).toBeTruthy());
}

/**
 * In the sheet the provider list is already expanded; a collapsed selector still opens.
 */
export function expandBasemapMenuIfCollapsed(): void {
  const toggle = screen.queryByRole('button', { name: /Expand basemap menu/i });
  if (toggle) fireEvent.click(toggle);
}

export const TILE_A = { z: 10, x: 341, y: 520 };
export const TILE_B = { z: 10, x: 700, y: 400 };

export function viewportForTile(coords: { z: number; x: number; y: number }) {
  const bounds = tileBoundsForCoords(coords);
  return {
    south: bounds.south + 0.01,
    west: bounds.west + 0.01,
    north: bounds.north - 0.01,
    east: bounds.east - 0.01,
  };
}

export const TILE_A_VIEWPORT = viewportForTile(TILE_A);
export const TILE_B_VIEWPORT = viewportForTile(TILE_B);

export const leafletMockState: {
  zoom: number;
  bounds: { south: number; west: number; north: number; east: number };
  center: { lat: number; lng: number };
  handlers: { zoomend?: () => void; moveend?: () => void };
  autofireTileloadOnNextHandlerCommit: boolean;
  autofireTileerrorCoordsOnNextHandlerCommit: boolean;
  onNextHandlerCommit?: () => void;
} = {
  zoom: 12,
  bounds: TILE_A_VIEWPORT,
  center: { lat: 0, lng: 0 },
  handlers: {},
  autofireTileloadOnNextHandlerCommit: false,
  autofireTileerrorCoordsOnNextHandlerCommit: false,
  onNextHandlerCommit: undefined,
};

// Captures the overlay IdentifyClickSubscriber's click handler (the overlay surface's useMapEvents
// registers `{ click }`), so tests can fire a map click.
export const overlayClickRef: { fn: ((e: any) => void) | null } = { fn: null };

// A controllable `selectBand`. The real implementation is total (never returns null/out-of-range), so
// reaching the status sheet's null-band branch requires forcing it. Default (impl null) delegates to the
// real behavior for every other test; the null-band status-sheet case sets an out-of-range return and
// restores it in a finally block.
export const selectBandOverride: { impl: null | (() => number) } = {
  impl: null,
};

export const postLoc: Post2020Row = {
  location_id: 7,
  name: 'Loc',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.6,
  centroid_lon: -74.1,
  total_area_ha: 10,
  sbtn_area_ha: 5,
  jrc_area_ha: 5,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: {},
  jrc_loss_by_year: {},
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
};

export const alertsLoc: AlertsRow = {
  location_id: 8,
  name: 'AlertLoc',
  load_order: 1,
  status: 'ok',
  error: null,
  centroid_lat: 4.61,
  centroid_lon: -74.11,
  total_area_ha: 10,
  alert_area_ha: 1,
  sbtn_alert_area_ha: 1,
  jrc_alert_area_ha: 0,
  window_start: null,
};

// The parent-window fallback the in-map time controls seed from.
export const alertsWindow = {
  start_date: '2020-01-01',
  start_mode: 'post_tcl',
  end_date: '2020-12-31',
  end_mode: 'stamp',
  floor: '2020-01-01',
  stamp: '2020-12-31',
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
