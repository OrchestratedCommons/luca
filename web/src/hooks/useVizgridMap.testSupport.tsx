// SPDX-License-Identifier: Apache-2.0
//
// Shared fixtures and helpers for the useVizgridMap test files: app metadata, a view and
// Location bounds, a harness component that exposes the hook state, and a native-response
// builder.

import React from 'react';
import { vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import { useVizgridMap, type VizgridMapInput, type VizgridMapState } from './useVizgridMap';
import type { AppMeta } from '../types/results';
import { syntheticChunkAt, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

export const META: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 },
};

// A view over the same polygon MapView's tests use (TILE_A's neighbourhood), and the
// Location's own bbox. The tier for zoom 12 is 16; zoom 16 is native.
export const VIEW: [number, number, number, number] = [-74.2, 4.5, -74.0, 4.7];
export const LOCATION_BOUNDS: [number, number, number, number] = [-74.18, 4.52, -74.02, 4.68];

export const latest: { state: VizgridMapState | null } = { state: null };

export const Harness: React.FC<{ input: VizgridMapInput }> = ({ input }) => {
  const state = useVizgridMap(input);
  latest.state = state;
  return <div data-testid="vizgrid-status">{state.status}</div>;
};

export function baseInput(overrides: Partial<VizgridMapInput> = {}): VizgridMapInput {
  return {
    enabled: true,
    listId: 'demo',
    locationId: 7,
    locationBounds: LOCATION_BOUNDS,
    zoom: 12,
    view: VIEW,
    selection: null,
    readiness: false,
    ...overrides,
  };
}

/** Flush the promise chain and any pending timers. */
export async function tick(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export function renderHarness(input: VizgridMapInput, meta: AppMeta = META) {
  let current = input;
  const view = render(
    <MetaValueProvider value={meta}>
      <Harness input={current} />
    </MetaValueProvider>,
  );
  return {
    ...view,
    async set(patch: Partial<VizgridMapInput>) {
      current = { ...current, ...patch };
      view.rerender(
        <MetaValueProvider value={meta}>
          <Harness input={current} />
        </MetaValueProvider>,
      );
      await tick();
    },
  };
}

/** A native (factor 1) response with one 2 x 2 chunk at store chunk (1, 1). */
export function nativeResponse(overrides: Parameters<typeof syntheticResponse>[0] = {}) {
  return syntheticResponse({
    requested_factor: 1,
    served_factor: 1,
    layers: [
      syntheticLayer({
        id: 'tcl',
        chunks: [syntheticChunkAt(1, 1, 1, 2, 2, [wireWord(0), wireWord(2), wireWord(5), wireWord(1)])],
      }),
    ],
    ...overrides,
  });
}
