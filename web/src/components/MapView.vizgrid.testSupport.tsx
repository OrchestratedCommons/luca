// SPDX-License-Identifier: Apache-2.0

import { expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import i18n from '../lib/i18n';
import MapView from './MapView';
import type { AlertsRow, AppMeta, Post2020Row } from '../types/results';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { syntheticChunkAt, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

// The MapLayers recorder: the assertions are on the prop the map is handed, and a prop is not visible in
// the DOM. The wrapper delegates to the real component, so nothing is stubbed out.
export const mapLayersProps: any[] = [];

/**
 * The ratio the mocked display reports; a case that needs DPR 2 sets it before rendering, and
 * `beforeEach` puts it back to 1.
 */
export const dprState = { value: 1 };

export const leafletMockState: {
  zoom: number;
  bounds: { south: number; west: number; north: number; east: number };
  center: { lat: number; lng: number };
  handlers: { zoomend?: () => void; moveend?: () => void };
} = {
  zoom: 12,
  bounds: { south: 4.5, west: -74.2, north: 4.7, east: -74.0 },
  center: { lat: 4.6, lng: -74.1 },
  handlers: {},
};

export const TILE_B_VIEWPORT = { south: 4.4, west: -74.3, north: 4.6, east: -74.1 };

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

/**
 * The Location's own outline: a square whose bbox is what the request is snapped out from.
 */
export const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.18, 4.52],
    [-74.02, 4.52],
    [-74.02, 4.68],
    [-74.18, 4.68],
    [-74.18, 4.52],
  ]],
};

export const LOCATION_BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];

export const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };

export const baseMeta = (viz: AppMeta['viz']): AppMeta => ({
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  ...(viz ? { viz } : {}),
});

export const META_ON = baseMeta(VIZ);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function lastMapLayersProps(): any {
  return mapLayersProps[mapLayersProps.length - 1];
}

export function renderMap(
  meta: AppMeta | null,
  opts: { location?: Post2020Row | AlertsRow; lossYears?: number[]; open?: boolean } = {},
) {
  return render(
    <MetaValueProvider value={meta}>
      <MapView
        listId="demo"
        location={opts.location ?? postLoc}
        isOpen={opts.open ?? true}
        onClose={() => {}}
        lossYears={opts.lossYears ?? [2021]}
      />
    </MetaValueProvider>,
  );
}

export async function openTimeSheet(): Promise<void> {
  fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.time', { ns: 'map' }) }));
}

export async function openLayersSheet(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('tab', { name: i18n.t('chips.layers', { ns: 'map' }) }));
  await waitFor(() => expect(screen.getByRole('tabpanel').querySelector('.map-key-sheet--layers')).toBeTruthy());
  return screen.getByRole('tabpanel');
}

/**
 * The factors the hook has asked for, in order (the ensure carries the tier as its third argument).
 */
export function requestedFactors(): number[] {
  return vi.mocked(postVizEnsure).mock.calls.map((c) => c[2]);
}

/** The factors the cells route has been asked for, in order. */
export function cellsFactors(): number[] {
  return vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor);
}

/** Move the mock map's zoom and let the settled (350 ms debounced) request go out. */
export async function settleZoom(zoom: number): Promise<void> {
  leafletMockState.zoom = zoom;
  leafletMockState.handlers.zoomend?.();
  await sleep(450);
}

/** One served response at whatever factor was requested, with one positive tcl cell. */
export function servedAtRequested() {
  return vi.fn(async (_listId: string, q: { factor: number }) =>
    syntheticResponse({
      requested_factor: q.factor,
      served_factor: q.factor,
      job_state: 'ready',
      layers: [
        syntheticLayer({
          id: 'tcl',
          chunks: [syntheticChunkAt(q.factor, 1, 1, 1, 1, [wireWord(5, 40)])],
        }),
      ],
    }) as never,
  );
}

// "Max resolution" means native cells are drawn; a merged view is "Auto resolution" and says why. A merged
// cell cannot claim "Max resolution" and must switch to "Auto resolution" with the least coarse cell size
// that can be represented at screen resolution. A screen pixel is one physical device pixel (CSS px x DPR).
//
// The threshold arithmetic is asserted where it is used (the ladder is the shipped [1, 8, 16, 64], so at DPR 1
// the native 1x cell is 0.29 CSS px at z12, 0.58 at z13, 1.17 at z14, 2.33 at z15; at DPR 2 z13's 1x cell is 1.17
// device px), never restated as a literal the implementation could drift from.

/** The chip's composed label for a resolution and a served factor. */
export function chipLabelFor(detail: string): string {
  return i18n.t('chips.withDetail', {
    ns: 'map',
    name: i18n.t('chips.cellDetail', { ns: 'map' }),
    detail,
  });
}

export const SUB_PIXEL_REASON = () => i18n.t('chips.cellDetailForcedSubPixel', { ns: 'map' });
export const ENVELOPE_REASON = () => i18n.t('chips.cellDetailForcedEnvelope', { ns: 'map' });

/**
 * Every visible or accessible string on the page except the forced reason statements themselves.
 *
 * No surface may claim Max while merged, and the reason statement ("Zoom in for Max resolution.")
 * necessarily names Max as the thing to zoom in for. The exclusion is mechanical (the statement's own
 * elements), so a chip, key or legend that actually claimed Max would still be caught. The statement sits
 * behind the warning triangle, so it has two elements: the popup and the triangle's own accessible name
 * (which is the reason, deliberately: a control that says nothing about why Max is unavailable leaves the
 * state unexplained). Both are excluded by the same mechanical rule.
 */
export function visibleAndAccessibleText(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.cell-detail-forced-reason').forEach((el) => el.remove());
  const labels = Array.from(clone.querySelectorAll('[aria-label]'))
    .filter((el) => !el.matches('[data-cell-detail-warning]'))
    .map((el) => el.getAttribute('aria-label') ?? '')
    .join(' | ');
  return `${clone.textContent ?? ''} | ${labels}`;
}
