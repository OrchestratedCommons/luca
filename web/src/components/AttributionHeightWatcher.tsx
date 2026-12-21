// SPDX-License-Identifier: Apache-2.0

import { useEffect } from 'react';
import { useMap } from '../lib/rleaflet';
import { MAP_TOKEN_HOST_SELECTOR } from '../lib/blStack';

// Publishes the Leaflet attribution bar's measured height as --luc-attribution-height on the
// enclosing token host (.map-content, or the drawer's .map-token-host; the token ancestor for the
// bottom-left lane stack and bottom-right zone). Leaflet creates the attribution node when the
// TileLayer mounts, so it may not exist yet: watch the container until it appears, then attach a
// ResizeObserver so the height stays a live layout input (the bar grows as credits wrap, so the
// offset must follow rather than be a constant).
export default function AttributionHeightWatcher() {
  const map = useMap();

  useEffect(() => {
    // The watcher is only meaningful against a REAL Leaflet map. In the jsdom suite
    // (and any non-map host) useMap() is a stub without getContainer — return early so
    // the component is inert rather than crashing the whole surface.
    if (!map || typeof (map as { getContainer?: unknown }).getContainer !== 'function') return;
    const container = map.getContainer();
    if (!container) return;

    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let observedBar: HTMLElement | null = null;
    let tokenAncestor: HTMLElement | null = null;

    const PROP = '--luc-attribution-height';

    // One measurement, one box model: read the BORDER box from the element on every publish.
    // `entry.contentRect` is the CONTENT box, which excludes the `padding: 4px 8px` added to the
    // bar, so mixing it with the initial getBoundingClientRect() publish would make the token jump
    // 8px between first paint and first resize and leave the +8px lanes flush against the credits.
    const measure = (el: HTMLElement) => el.getBoundingClientRect().height || el.clientHeight;

    const publish = (height: number) => {
      // Guarded, not silently dropped: with no token ancestor there is nowhere to publish,
      // and pretending otherwise is how a lane silently falls back to 0px.
      tokenAncestor?.style.setProperty(PROP, `${Math.max(0, Math.ceil(height))}px`);
    };

    /**
     * Bind to whatever attribution bar is currently in the DOM, re-binding if Leaflet has
     * REPLACED it.
     *
     * The MutationObserver stays alive for the map's lifetime. Disconnecting it after the first
     * success would leave the ResizeObserver bound to a DETACHED node if Leaflet destroyed and
     * recreated the attribution control, and the token would freeze at a stale height with no
     * error.
     *
     * Because the observer stays alive it fires on Leaflet's tile churn, so the FAST PATH
     * matters: if the bar we already observe is still the one in the DOM and is still connected,
     * this returns after a single querySelector and does no other work. MutationObserver batches
     * records, so this is per-batch, not per-tile.
     */
    const sync = () => {
      const el = container.querySelector<HTMLElement>('.leaflet-control-attribution');

      if (el && el === observedBar && el.isConnected) return; // fast path: nothing changed

      resizeObserver?.disconnect();
      resizeObserver = null;

      if (!el) {
        // The bar is gone. Clear the property rather than leaving a phantom bar height
        // behind: a stale offset with nothing on screen to justify it.
        tokenAncestor?.style.removeProperty(PROP);
        observedBar = null;
        return;
      }

      observedBar = el;
      tokenAncestor = el.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR);
      if (!tokenAncestor) return; // this surface has no token host; publish nothing

      resizeObserver = new ResizeObserver(() => publish(measure(el)));
      resizeObserver.observe(el);
      publish(measure(el));
    };

    mutationObserver = new MutationObserver(sync);
    mutationObserver.observe(container, { childList: true, subtree: true });
    sync();

    return () => {
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      // Unmount must not leave a measurement of a bar that is no longer rendered.
      tokenAncestor?.style.removeProperty(PROP);
    };
  }, [map]);

  return null;
}
