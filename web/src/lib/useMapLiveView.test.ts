// SPDX-License-Identifier: Apache-2.0
//
// The drawer's live view registers whenReady's one-shot 'load' listener; it must remove that
// listener on cleanup. Otherwise a map that unmounted (or was replaced) before loading could later
// write zoom and latitude from a map that was no longer this mount's. The listener is extracted
// into useMapLiveView so a jsdom test can reach it, and this file pins the property on that code.

import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { Map as LeafletMap } from 'leaflet';
import { useMapLiveView } from './useMapLiveView';

function fakeMap(loaded: boolean, zoom = 7) {
  const handlers = new Map<string, Set<() => void>>();
  let z = zoom;
  const map = {
    getZoom: () => z,
    getCenter: () => ({ lat: 12.5, lng: 0 }),
    on(types: string, fn: () => void) {
      for (const t of types.split(' ')) {
        if (!handlers.has(t)) handlers.set(t, new Set());
        handlers.get(t)!.add(fn);
      }
      return map;
    },
    off(types: string, fn: () => void) {
      for (const t of types.split(' ')) handlers.get(t)?.delete(fn);
      return map;
    },
    whenReady(fn: () => void) {
      if (loaded) fn();
      else map.on('load', fn);
      return map;
    },
    fire(t: string) {
      for (const fn of Array.from(handlers.get(t) ?? [])) fn();
    },
    count(t: string) {
      return handlers.get(t)?.size ?? 0;
    },
    setZoom(next: number) {
      z = next;
    },
  };
  return map;
}

const asMap = (m: ReturnType<typeof fakeMap>) => m as unknown as LeafletMap;

describe('useMapLiveView', () => {
  it('reads zoom and centre latitude from a loaded map, and follows zoomend', () => {
    const map = fakeMap(true);
    const { result } = renderHook(() => useMapLiveView(asMap(map)));
    expect(result.current).toEqual({ zoom: 7, centerLat: 12.5 });
    map.setZoom(9);
    act(() => map.fire('zoomend'));
    expect(result.current.zoom).toBe(9);
  });

  it('unmounting before the map loads removes the one-shot load listener with the others', () => {
    const map = fakeMap(false);
    const { result, unmount } = renderHook(() => useMapLiveView(asMap(map)));
    expect(map.count('load'), 'POSITIVE CONTROL: whenReady registered a load listener on the unloaded map').toBe(1);
    expect(result.current.zoom).toBeNull();
    unmount();
    expect(map.count('load'), 'the load listener leaves with the effect').toBe(0);
    expect(map.count('zoomend') + map.count('moveend')).toBe(0);
  });

  it("replacing the map removes the first map's load listener, so its late load cannot overwrite the second map's view", () => {
    const first = fakeMap(false, 7);
    const second = fakeMap(true, 3);
    const { result, rerender } = renderHook(({ m }) => useMapLiveView(asMap(m)), { initialProps: { m: first } });
    rerender({ m: second });
    expect(result.current.zoom).toBe(3);
    expect(first.count('load')).toBe(0);
    act(() => first.fire('load'));
    expect(result.current.zoom, "the first map's late load wrote nothing").toBe(3);
  });

  it('no map, no zoom', () => {
    const { result } = renderHook(() => useMapLiveView(null));
    expect(result.current.zoom).toBeNull();
  });
});
