// SPDX-License-Identifier: Apache-2.0
//
// Clip the B imagery pane of the A/B swipe at the seam.
// A Leaflet pane lives inside the map pane, which is translated on every pan, so a clip written once in the pane's own coordinates slides
// with the imagery and the seam drifts off its grip. The clip is therefore recomputed from CONTAINER space on every view change: the
// container's corners are mapped to layer points, and the visible B region is [seam, right edge] x [top, bottom]. `clip: rect()` (not
// clip-path) because a Leaflet pane is a zero-size absolutely positioned box; rect() coordinates are relative to its origin, not its size.

import type * as L from 'leaflet';

export function applySwipeClip(map: L.Map, pane: HTMLElement | null | undefined, fraction: number): void {
  const m = map as unknown as { getSize?: unknown; containerPointToLayerPoint?: unknown };
  if (!pane || typeof m.getSize !== 'function' || typeof m.containerPointToLayerPoint !== 'function') return;
  const size = map.getSize();
  const nw = map.containerPointToLayerPoint([0, 0]);
  const se = map.containerPointToLayerPoint(size);
  const f = Math.min(1, Math.max(0, fraction));
  const left = nw.x + size.x * f;
  pane.style.clip = `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${left}px)`;
}
