// SPDX-License-Identifier: Apache-2.0
//
// Shared harness for the browser-lane composite-grid suites: `paintCount`, `mountMap`,
// `MapProbe` and the `wait` / `waitFor` helpers live here so every browser suite
// (tierParity, renderBands.uniformity, trueGeometry, pdfExportDisclosure,
// mountMap.cleanupAsync) imports the same instrument instead of carrying a private copy.
//
// The pixel-buffer readers (`bufferOf`, `buffersEqual`) live here too — they read the same
// canvas through the same trap as `paintCount`. `mountMap` takes an optional `opts.opacity`
// knob (written through the same `setLayerOpacity` pref the product reads).
//
// Why `.tsx` and why `web/src/lib/`: `MapProbe` is JSX, and
// `vitest.browser.config.ts` (`include: ['src/**/*.browser.test.{ts,tsx}']`)
// matches only `*.browser.test.*` — so a helper module at this path is importable
// but never collected as a suite: no config change, and no empty-suite failure.
//
// Instrument trap: `.map-composite-cell`
// counts ZERO at every zoom under the canvas renderer, so DOM-node counting and class
// assertions are inadmissible. The observable is canvas pixels on
// `.leaflet-luc-composite-grid-pane canvas` (paintCount below).
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as L from 'leaflet';
import { expect } from 'vitest';
import { MapContainer, useMap } from './rleaflet';
import { setLayerOpacity } from './prefs';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn: () => boolean, timeout = 20000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

// The localStorage key setLayerOpacity writes (prefs.ts LAYER_OPACITY_KEY).
// Mounted here, in the test-lane helper, so cleanup() can revert exactly the
// opacity prefs a mount wrote without touching the product
// prefs module.
const LAYER_OPACITY_KEY = 'lucanalytics.layerOpacity';

/**
 * Remove exactly the layer-opacity ids THIS mount wrote, so a
 * later test that does not clear the pref cannot inherit this mount's value
 * (order-dependent outcomes). If the object becomes empty the key is dropped.
 * Read-modify-write mirrors setLayerOpacity's own merge; corrupt/absent storage
 * is a no-op (never throws).
 */
function clearLayerOpacityPrefs(ids: string[]): void {
  if (ids.length === 0) return;
  try {
    const raw = localStorage.getItem(LAYER_OPACITY_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;
    let changed = false;
    for (const id of ids) {
      if (id in rec) {
        delete rec[id];
        changed = true;
      }
    }
    if (!changed) return;
    if (Object.keys(rec).length === 0) localStorage.removeItem(LAYER_OPACITY_KEY);
    else localStorage.setItem(LAYER_OPACITY_KEY, JSON.stringify(rec));
  } catch {
    /* non-fatal */
  }
}

/** Non-zero-alpha pixel count on the composite pane's canvas. The observable. */
export function paintCount(container: HTMLElement): number {
  const pane = container.querySelector('.leaflet-luc-composite-grid-pane');
  if (!pane) return 0;
  const canvas = pane.querySelector('canvas');
  if (!canvas) return 0;
  const ctx = (canvas as HTMLCanvasElement).getContext('2d');
  if (!ctx) return 0;
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, (canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height).data;
  } catch {
    return 0;
  }
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) n++;
  }
  return n;
}

/**
 * The raw pixel buffer of the composite pane's canvas
 * (reads the same canvas through the same trap as `paintCount`).
 */
export function bufferOf(container: HTMLElement): Uint8ClampedArray | null {
  const pane = container.querySelector('.leaflet-luc-composite-grid-pane');
  if (!pane) return null;
  const canvas = pane.querySelector('canvas');
  if (!canvas) return null;
  const ctx = (canvas as HTMLCanvasElement).getContext('2d');
  if (!ctx) return null;
  try {
    return ctx.getImageData(0, 0, (canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height).data;
  } catch {
    return null;
  }
}

/** Byte-identity of two composite-pane buffers. */
export function buffersEqual(a: Uint8ClampedArray | null, b: Uint8ClampedArray | null): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface MapHandle {
  container: HTMLElement;
  reactRoot: Root;
  map: L.Map;
  // Cleanup is ASYNC — it awaits two requestAnimationFrame ticks
  // before unmount/remove — so its type is `() => Promise<void>` and every call site
  // must await it. A bare un-awaited `cleanup()` leaves the map/container/root alive
  // past the test body and turns deferred unmount errors into unhandled rejections
  // blamed on later tests.
  cleanup: () => Promise<void>;
}

/** Optional knobs for the shared mount. */
export interface MountMapOpts {
  /** Layer-opacity prefs applied before render (read back at MapLayers init). */
  opacity?: Record<string, number>;
}

/** Probe that hands the live Leaflet map out of the tree (read-back, never assumed). */
export function MapProbe({ onMap }: { onMap: (m: L.Map) => void }) {
  const map = useMap();
  React.useEffect(() => {
    onMap(map);
  }, [map, onMap]);
  return null;
}

/** Mount a real MapContainer and hand back the live map handle. */
export async function mountMap(
  center: [number, number],
  zoom: number,
  render: (onMap: (m: L.Map) => void) => React.ReactNode,
  opts: MountMapOpts = {},
): Promise<MapHandle> {
  // The crossing moves with DPR. Assert deviceScaleFactor is 1 up front so a
  // DPR-2 runner fails loudly rather than passing z13 for the wrong reason.
  expect(window.devicePixelRatio, 'the browser lane must run at devicePixelRatio 1').toBe(1);

  // The authored-opacity knob is a
  // localStorage pref read at MapLayers init, so it must be written before render.
  // The ids written here are captured so cleanup() can revert
  // exactly them — a mount must not leak its opacity pref to a later test.
  const opacityIds = opts.opacity ? Object.keys(opts.opacity) : [];
  if (opts.opacity) {
    for (const [id, value] of Object.entries(opts.opacity)) setLayerOpacity(id, value);
  }

  const container = document.createElement('div');
  container.style.width = '600px';
  container.style.height = '400px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);

  let resolveMap: (m: L.Map) => void = () => {};
  const mapPromise = new Promise<L.Map>((res) => { resolveMap = res; });

  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(
      MapContainer,
      { center, zoom, maxZoom: 18, style: { height: '100%', width: '100%' } },
      render(resolveMap),
    ),
  );

  const map = await mapPromise;
  // Read the zoom back from the map, never assume the setView landed at `zoom`.
  if (map.getZoom() !== zoom) {
    try {
      map.setView(center, zoom, { animate: false });
      await wait(300);
    } catch {
      /* best-effort */
    }
  }
  const ok = await waitFor(() => !!container.querySelector('.leaflet-map-pane'));
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('map did not settle (no .leaflet-map-pane)');
  }

  return {
    container,
    reactRoot,
    map,
    // Leaflet's canvas renderer schedules
    // redraws via requestAnimationFrame; unmounting while one is pending fires `_clear`
    // AFTER `map.remove()` has nulled `_ctx`, throwing `reading 'save'` of undefined as
    // an UNHANDLED error. Flush a couple of animation frames BEFORE unmount so any
    // pending redraw runs while the map/context is still alive, then tear down cleanly.
    // The return is `Promise<void>` and every call site awaits it.
    cleanup: async () => {
      try {
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        reactRoot.unmount();
      } finally {
        container.remove();
        // Revert exactly the opacity prefs this mount wrote so a
        // later test cannot inherit them (order-independence). In `finally` so the
        // pref can never leak even if unmount throws.
        clearLayerOpacityPrefs(opacityIds);
      }
    },
  };
}
