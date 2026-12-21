// SPDX-License-Identifier: Apache-2.0
//
// The B imagery of the A/B swipe lives in its own Leaflet pane, clipped at the seam. A Leaflet pane
// moves with the map pane on every pan, so a clip written once in the pane's own coordinates slides
// with the imagery and the seam drifts off its grip. The clip must be recomputed in container space:
// its left edge maps to the seam pixel and it spans the whole container, after a pan and after a
// zoom. Real Chromium, real Leaflet; the negative control proves a stale clip is caught.

import { describe, it, expect } from 'vitest';
import * as L from 'leaflet';
import '../../node_modules/leaflet/dist/leaflet.css';
import { applySwipeClip } from './swipeClip';

const RECT = /rect\(\s*(-?[\d.]+)px\s*,?\s*(-?[\d.]+)px\s*,?\s*(-?[\d.]+)px\s*,?\s*(-?[\d.]+)px\s*\)/;

function clipRect(pane: HTMLElement): { top: number; right: number; bottom: number; left: number } {
  const m = pane.style.clip.match(RECT);
  expect(m, `pane clip must be a px rect, got "${pane.style.clip}"`).toBeTruthy();
  const [top, right, bottom, left] = m!.slice(1).map(Number);
  return { top, right, bottom, left };
}

describe('the B pane clip follows the seam in container space', () => {
  it('after a pan and a zoom the clip still starts at the seam pixel and covers the container; a clip computed before a pan is wrong after it', () => {
    const el = document.createElement('div');
    Object.assign(el.style, { width: '400px', height: '300px', position: 'fixed', left: '0', top: '0' });
    document.body.appendChild(el);
    const map = L.map(el, { center: [0, 0], zoom: 3, zoomAnimation: false, fadeAnimation: false, inertia: false });
    try {
      const pane = map.createPane('luc-swipe-b');
      const expectAtSeam = (fraction: number) => {
        applySwipeClip(map, pane, fraction);
        const r = clipRect(pane);
        const tl = map.layerPointToContainerPoint([r.left, r.top]);
        const br = map.layerPointToContainerPoint([r.right, r.bottom]);
        expect(tl.x).toBeCloseTo(400 * fraction, 0);
        expect(tl.y).toBeCloseTo(0, 0);
        expect(br.x).toBeCloseTo(400, 0);
        expect(br.y).toBeCloseTo(300, 0);
      };
      expectAtSeam(0.5);
      map.panBy([120, -40], { animate: false });
      expectAtSeam(0.5);
      map.setZoom(5, { animate: false });
      expectAtSeam(0.3);

      // Negative control: the same check on a clip that was NOT recomputed after a pan must fail by the pan distance.
      applySwipeClip(map, pane, 0.5);
      const stale = clipRect(pane);
      map.panBy([80, 0], { animate: false });
      const drift = Math.abs(map.layerPointToContainerPoint([stale.left, stale.top]).x - 200);
      expect(drift, 'a stale clip drifts with the pan').toBeGreaterThan(40);
    } finally {
      map.remove();
      el.remove();
    }
  });

  it('a map without a size API (the jsdom mock) is a no-op, not a throw', () => {
    const pane = document.createElement('div');
    expect(() => applySwipeClip({} as unknown as L.Map, pane, 0.5)).not.toThrow();
    expect(pane.style.clip).toBe('');
  });
});
