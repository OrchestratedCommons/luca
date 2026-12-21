// SPDX-License-Identifier: Apache-2.0
//
// The cell-details tooltip is placed at the pointer's viewport point. When the map is dragged or
// zoomed the cell under that point changes, and on a phone no `mousemove` follows a tap to refresh
// it, so the tooltip stayed on screen describing a cell that had moved away. A drag or a zoom
// starting closes it; the next `mousemove` opens it again.

import { describe, it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useVizgridCellReadout } from './MapLayers.readout';
import type { VizgridProp } from './MapLayers.types';

function fakeMap() {
  const handlers: Record<string, Array<(e: unknown) => void>> = {};
  return {
    handlers,
    on: (name: string, fn: (e: unknown) => void) => { (handlers[name] ??= []).push(fn); },
    off: () => undefined,
    getCenter: () => ({ lat: 0, lng: 0 }),
  };
}

const vizgrid = { factor: 1, chunks: new Map() } as unknown as VizgridProp;
const t = ((key: string) => key) as never;
const move = { latlng: { lat: 0.001, lng: 0.001 }, containerPoint: { x: 40, y: 50 } };

describe('cell-details tooltip: closed by a drag or a zoom', () => {
  for (const start of ['dragstart', 'zoomstart'] as const) {
    it(`${start} closes the tooltip; the next mousemove reopens it`, () => {
      const map = fakeMap();
      const { result } = renderHook(() => useVizgridCellReadout(map, vizgrid, {}, t));

      act(() => map.handlers.mousemove.forEach((fn) => fn(move)));
      expect(result.current.vizgridHover).not.toBeNull();

      expect(map.handlers[start]).toBeDefined();
      act(() => map.handlers[start].forEach((fn) => fn({})));
      expect(result.current.vizgridHover).toBeNull();

      act(() => map.handlers.mousemove.forEach((fn) => fn(move)));
      expect(result.current.vizgridHover).not.toBeNull();
    });
  }
});
